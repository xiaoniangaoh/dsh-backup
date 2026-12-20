/**
 * dsh-backup — 5-field cron scheduler.
 *
 * Local-time cron with Vixie semantics: when both day-of-month and day-of-week
 * are restricted, either may fire. Timers are injected so tests can run without
 * real time passing.
 *
 * `nextRun` never throws for a valid expression; `parseCron` returns null for
 * anything invalid.
 */

const MONTH_NAMES = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6,
  jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
}
const DOW_NAMES = {
  sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6,
}

export class CronError extends Error {
  constructor(message) {
    super(message)
    this.name = 'CronError'
    this.code = 'invalid_config'
  }
}

export function parseCron(expr) {
  if (typeof expr !== 'string') return null
  const fields = expr.trim().split(/\s+/)
  if (fields.length !== 5) return null
  const spec = [
    { name: 'minute', min: 0, max: 59 },
    { name: 'hour', min: 0, max: 23 },
    { name: 'dom', min: 1, max: 31 },
    { name: 'month', min: 1, max: 12 },
    { name: 'dow', min: 0, max: 7 },
  ]
  const out = { minute: [], hour: [], dom: [], month: [], dow: [], domRestricted: false, dowRestricted: false }
  for (let i = 0; i < 5; i++) {
    const field = fields[i]
    const s = spec[i]
    const names = s.name === 'month' ? MONTH_NAMES : s.name === 'dow' ? DOW_NAMES : null
    const values = new Set()
    let restricted = true
    for (const item of field.split(',')) {
      const part = item.trim()
      if (part === '') return null
      if (part === '*') {
        restricted = false
        for (let v = s.min; v <= s.max; v++) values.add(normalizeDow(v, s))
        continue
      }
      const [rangePart, stepPart] = part.split('/')
      let step = 1
      if (stepPart !== undefined) {
        step = parseInt(stepPart, 10)
        if (!Number.isInteger(step) || step <= 0 || stepPart === '' || !/^\d+$/.test(stepPart)) return null
      }
      let lo, hi
      if (rangePart === '*') {
        lo = s.min
        hi = s.max
      } else if (rangePart.includes('-')) {
        const [a, b] = rangePart.split('-')
        if (a === '' || b === '') return null
        lo = resolveValue(a, names, s)
        hi = resolveValue(b, names, s)
        if (lo === null || hi === null) return null
      } else {
        lo = resolveValue(rangePart, names, s)
        hi = lo
        if (lo === null) return null
      }
      if (lo > hi) return null
      if (lo < s.min || hi > s.max) return null
      for (let v = lo; v <= hi; v += step) values.add(normalizeDow(v, s))
    }
    if (restricted) {
      if (s.name === 'dom') out.domRestricted = true
      if (s.name === 'dow') out.dowRestricted = true
    }
    out[s.name] = [...values].sort((a, b) => a - b)
  }
  return out
}

function resolveValue(token, names, spec) {
  if (names !== null) {
    const mapped = names[token.toLowerCase()]
    if (mapped !== undefined) return mapped
  }
  if (!/^\d+$/.test(token)) return null
  const value = parseInt(token, 10)
  if (!Number.isInteger(value)) return null
  return value
}

function normalizeDow(value, spec) {
  if (spec.name !== 'dow') return value
  return value === 7 ? 0 : value
}

export function nextRun(cron, from = new Date()) {
  if (!cron || typeof cron !== 'object') return null
  const base = new Date(from.getTime())
  base.setSeconds(0, 0)
  // Start at the next minute strictly after `from`.
  let cursor = new Date(base.getTime() + 60000)
  const limit = new Date(base.getFullYear() + 8, 0, 1)
  while (cursor < limit) {
    const y = cursor.getFullYear()
    const m = cursor.getMonth() + 1
    const d = cursor.getDate()
    const dom = d
    const dow = cursor.getDay()
    if (cron.month.includes(m)) {
      let dayAllowed
      if (cron.domRestricted && cron.dowRestricted) {
        dayAllowed = cron.dom.includes(dom) || cron.dow.includes(dow)
      } else if (cron.domRestricted) {
        dayAllowed = cron.dom.includes(dom)
      } else if (cron.dowRestricted) {
        dayAllowed = cron.dow.includes(dow)
      } else {
        dayAllowed = true
      }
      if (dayAllowed) {
        const startHour = cursor.getHours()
        const startMinute = cursor.getMinutes()
        for (const hour of cron.hour) {
          if (hour < startHour) continue
          const minuteStart = hour === startHour ? startMinute : 0
          for (const minute of cron.minute) {
            if (minute < minuteStart) continue
            return new Date(y, m - 1, d, hour, minute)
          }
        }
      }
    }
    // Advance one day safely (avoids month rollover bugs from setDate on Jan 31).
    cursor = new Date(y, m - 1, d + 1, 0, 0)
  }
  return null
}

export class CronScheduler {
  constructor(cronExpr, onTick, options = {}) {
    this.cronExpr = cronExpr
    this.onTick = onTick
    this.now = options.now || (() => new Date())
    this.setTimer = options.setTimer || setTimeout
    this.clearTimer = options.clearTimer || clearTimeout
    this.unref = options.unref !== false
    this.maxDriftMs = options.maxDriftMs ?? 2000
    this.timer = null
    this.enabled = false
    this.next = null
    this._boundFire = this._fire.bind(this)
  }

  static parse(cronExpr) {
    return parseCron(cronExpr)
  }

  start() {
    const parsed = parseCron(this.cronExpr)
    if (parsed === null) throw new Error('Invalid cron expression')
    this.stop()
    this.enabled = true
    this._scheduleFrom(this.now())
    return this
  }

  stop() {
    if (this.timer !== null) {
      this.clearTimer(this.timer)
      this.timer = null
    }
    this.enabled = false
    this.next = null
    return this
  }

  reschedule() {
    if (!this.enabled) return
    this._scheduleFrom(this.now())
  }

  isEnabled() {
    return this.enabled
  }

  getNextRun() {
    if (this.next === null) return null
    return new Date(this.next.getTime())
  }

  _scheduleFrom(from) {
    const parsed = parseCron(this.cronExpr)
    if (parsed === null) {
      this.stop()
      return
    }
    const next = nextRun(parsed, from)
    this.next = next
    if (next === null) {
      this.stop()
      return
    }
    let delay = next.getTime() - this.now().getTime()
    if (delay < 0) delay = 0
    if (this.timer !== null) this.clearTimer(this.timer)
    this.timer = this.setTimer(this._boundFire, delay)
    if (this.unref && typeof this.timer.unref === 'function') this.timer.unref()
  }

  _fire() {
    this.timer = null
    const fireTime = this.next
    if (!this.enabled) return
    Promise.resolve().then(() => {
      try { this.onTick(fireTime) } catch (err) { console.error(err) }
    }).catch((err) => console.error(err))
    if (this.enabled) this._scheduleFrom(fireTime)
  }
}
