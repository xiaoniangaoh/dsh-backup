/**
 * dsh-backup — in-progress backup UI test.
 *
 * Covers the polled state().progress panel: exact formatBytes/formatSpeed
 * strings (matching host/backends/upload-progress.js), en/zh dictionary
 * symmetry, cloud vs local rendering differences, and the doBackup polling
 * loop driving the UI from an intermediate phase to done while clearing its
 * interval so the test process exits.
 *
 * Run with: node --test test/client-progress.test.mjs
 */
import assert from 'node:assert'
import test from 'node:test'

// ---------- mini React with persistent hook state + effects ----------
// Same harness shape as client-form-sync.test.mjs: hook state is keyed by the
// component path so Root survives re-renders.
let currentInst = null
let pendingEffects = []
const cleanupFns = []
let needsRender = false
const instances = new Map()
// In-flight async operations the test can await (the mini-React harness has no
// real scheduler, so component callbacks that fire-and-forget promises are
// tracked here so the test can drain them before asserting).
const inflight = new Set()
const settleInflight = async () => {
  // Drain until no new promises appear (doBackup's finally fires readProgress,
  // which may itself schedule another microtask).
  let guard = 0
  while (inflight.size > 0 && guard < 50) {
    await Promise.allSettled([...inflight])
    guard += 1
  }
}

function renderNode(node, path) {
  if (node === null || node === undefined || typeof node === 'boolean') return null
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map((c, i) => renderNode(c, path + ':' + i))
  if (typeof node === 'object' && typeof node.type === 'function') {
    let inst = instances.get(path)
    if (!inst) { inst = { slots: [], i: 0 }; instances.set(path, inst) }
    inst.i = 0
    const prev = currentInst
    currentInst = inst
    let out
    try { out = node.type(node.props) } finally { currentInst = prev }
    return renderNode(out, path + '>')
  }
  return { type: node.type, props: node.props, children: (node.children || []).map((c, i) => renderNode(c, path + ':' + i)) }
}

function slotOf(init) {
  const inst = currentInst
  const idx = inst.i++
  let slot = inst.slots[idx]
  if (!slot) { slot = { ...init }; inst.slots[idx] = slot }
  return slot
}

const React = {
  createElement(type, props, ...children) { return { type, props: props || {}, children } },
  useState(initial) {
    const s = slotOf({ kind: 'state', value: typeof initial === 'function' ? initial() : initial })
    const set = (updater) => {
      const next = typeof updater === 'function' ? updater(s.value) : updater
      if (!Object.is(next, s.value)) { s.value = next; needsRender = true }
    }
    return [s.value, set]
  },
  useEffect(fn, deps) {
    const s = slotOf({ kind: 'effect', deps: null, cleanup: null })
    const changed = s.deps === null || deps === undefined || deps.length !== s.deps.length || deps.some((d, k) => !Object.is(d, s.deps[k]))
    if (changed) {
      if (s.cleanup) cleanupFns.push(s.cleanup)
      s.deps = deps
      s.cleanup = null
      const result = fn()
      if (typeof result === 'function') s.cleanup = result
      pendingEffects.push(() => {})
    }
  },
  useCallback(fn, deps) {
    const s = slotOf({ kind: 'callback', fn: null, deps: null })
    const changed = s.fn === null || deps === undefined || s.deps === null || deps.length !== s.deps.length || deps.some((d, k) => !Object.is(d, s.deps[k]))
    if (changed) { s.fn = fn; s.deps = deps }
    return s.fn
  },
  useMemo(fn, deps) {
    const s = slotOf({ kind: 'memo', value: null, deps: null })
    const changed = s.deps === null || deps === undefined || deps.length !== s.deps.length || deps.some((d, k) => !Object.is(d, s.deps[k]))
    if (changed) { s.value = fn(); s.deps = deps }
    return s.value
  },
  useRef(initial) {
    const s = slotOf({ kind: 'ref', value: { current: initial } })
    return s.value
  },
}

let rootComponent = null
let rootProps = null
function renderTree() {
  let tree = null
  let rounds = 0
  do {
    needsRender = false
    pendingEffects = []
    tree = renderNode(React.createElement(rootComponent, rootProps), 'root')
    const effects = pendingEffects
    pendingEffects = []
    for (const fn of effects) fn()
    rounds += 1
  } while (needsRender && rounds < 80)
  return tree
}

function unmountTree() {
  // Run the latest cleanup of every mounted effect, as React would on unmount.
  for (const inst of instances.values()) {
    for (const s of inst.slots) {
      if (s && s.kind === 'effect' && typeof s.cleanup === 'function') {
        const fn = s.cleanup
        s.cleanup = null
        fn()
      }
    }
  }
}

function walk(node, out = []) {
  if (node === null || node === undefined) return out
  if (Array.isArray(node)) { for (const c of node) walk(c, out); return out }
  if (typeof node === 'object') {
    if (node.type) out.push(node)
    for (const c of (node.children || [])) walk(c, out)
  }
  return out
}

function textOf(node) {
  if (node === null || node === undefined) return ''
  if (typeof node === 'string') return node
  if (Array.isArray(node)) return node.map(textOf).join('')
  return (node.children || []).map(textOf).join('')
}

const tick = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms))

// ---------- load the real client module ----------
let definition
globalThis.window = { __ModuleLoader__: { load(d) { definition = d } }, confirm: () => true }
await import('../client/index.js')
const mod = definition.factory((name) => {
  if (name === 'react') return React
  throw new Error('unexpected require ' + name)
})
const { DICT, formatBytes, formatSpeed, clampPercent, BackupProgress } = mod.__test

// ---------- 1. exact byte / speed strings (match host expectations) ----------
test('formatBytes uses 1024-based units', () => {
  assert.strictEqual(formatBytes(0), '0 B')
  assert.strictEqual(formatBytes(-5), '0 B')
  assert.strictEqual(formatBytes(null), '0 B')
  assert.strictEqual(formatBytes(512), '512 B')
  assert.strictEqual(formatBytes(1024), '1.00 KB')
  assert.strictEqual(formatBytes(1536), '1.50 KB')
  assert.strictEqual(formatBytes(1048576), '1.00 MB')
  assert.strictEqual(formatBytes(5 * 1024 * 1024), '5.00 MB')
})

test('formatSpeed renders bytes per second, em dash when zero', () => {
  assert.strictEqual(formatSpeed(0), '—')
  assert.strictEqual(formatSpeed(1024), '1.00 KB/s')
  assert.strictEqual(formatSpeed(1536), '1.50 KB/s')
  assert.strictEqual(formatSpeed(1048576), '1.00 MB/s')
})

test('clampPercent maps junk to 0 and clamps to 0..100', () => {
  assert.strictEqual(clampPercent(NaN), 0)
  assert.strictEqual(clampPercent(-3), 0)
  assert.strictEqual(clampPercent(140), 100)
  assert.strictEqual(clampPercent(62.4), 62.4)
})

// ---------- 2. en / zh dictionary key symmetry ----------
test('DICT.en and DICT.zh have identical key sets', () => {
  const enKeys = Object.keys(DICT.en).sort()
  const zhKeys = Object.keys(DICT.zh).sort()
  const onlyEn = enKeys.filter((k) => !zhKeys.includes(k))
  const onlyZh = zhKeys.filter((k) => !enKeys.includes(k))
  assert.deepStrictEqual(onlyEn, [], `keys missing from zh: ${onlyEn.join(', ') || 'none'}`)
  assert.deepStrictEqual(onlyZh, [], `keys missing from en: ${onlyZh.join(', ') || 'none'}`)
  assert.strictEqual(enKeys.length, zhKeys.length)
})

test('progress DICT keys exist and interpolate in both languages', () => {
  const keys = [
    'progress.title',
    'progress.phase.starting', 'progress.phase.collecting', 'progress.phase.packing',
    'progress.phase.compressing', 'progress.phase.uploading', 'progress.phase.retention',
    'progress.phase.done', 'progress.phase.skipped', 'progress.phase.failed',
    'progress.files', 'progress.packageSize', 'progress.uploaded', 'progress.speed',
  ]
  for (const key of keys) {
    assert.ok(DICT.en[key], `en has ${key}`)
    assert.ok(DICT.zh[key], `zh has ${key}`)
  }
  assert.ok(DICT.en['progress.files'].includes('{done}') && DICT.en['progress.files'].includes('{total}'))
  assert.ok(DICT.zh['progress.uploaded'].includes('{uploaded}') && DICT.zh['progress.uploaded'].includes('{total}'))
})

test('tpl interpolation for progress strings', () => {
  const tpl = mod.__test.tpl
  assert.strictEqual(tpl(DICT.en['progress.files'], { done: 3, total: 9 }), '3 / 9 files')
  assert.strictEqual(tpl(DICT.zh['progress.files'], { done: 3, total: 9 }), '3 / 9 个文件')
  assert.strictEqual(tpl(DICT.en['progress.packageSize'], { size: '1.50 MB' }), 'Package: 1.50 MB')
  assert.strictEqual(tpl(DICT.en['progress.uploaded'], { uploaded: '1.00 MB', total: '2.00 MB' }), 'Uploaded 1.00 MB of 2.00 MB')
  assert.strictEqual(tpl(DICT.en['progress.speed'], { speed: '1.00 KB/s' }), '1.00 KB/s')
})

// ---------- 3. BackupProgress rendering: cloud vs local ----------
const cloudProgress = {
  phase: 'uploading', percent: 55, filesDone: 4, filesTotal: 9,
  bytesDone: 1536, bytesTotal: 2048, packageSize: 1048576,
  uploadedBytes: 524288, uploadTotalBytes: 1048576, uploadSpeedBps: 1024,
  backend: 'github', cloud: true, message: null, updatedAt: '2026-12-28T04:00:00.000Z',
}
const localProgress = {
  phase: 'compressing', percent: 15, filesDone: 9, filesTotal: 9,
  bytesDone: 2048, bytesTotal: 2048, packageSize: 2048,
  uploadedBytes: 0, uploadTotalBytes: 1048576, uploadSpeedBps: 4096,
  backend: 'local', cloud: false, message: null, updatedAt: '2026-12-28T04:00:00.000Z',
}

test('cloud uploading progress shows uploaded/total, speed and a progressbar', () => {
  const node = BackupProgress({ progress: cloudProgress, busy: true })
  const text = textOf(node)
  const els = walk(node)
  assert.ok(text.includes('Backup progress'), 'panel title rendered')
  assert.ok(text.includes('Uploaded'), 'uploaded label rendered')
  assert.ok(text.includes('512 KB'), 'uploaded bytes formatted: ' + text)
  assert.ok(text.includes('1.00 MB'), 'upload total formatted: ' + text)
  assert.ok(text.includes('1.00 KB/s'), 'speed rendered: ' + text)
  assert.ok(text.includes('4 / 9 files'), 'file counter rendered')
  assert.ok(text.includes('Package: 1.00 MB'), 'package size rendered')
  const bar = els.find((e) => e.type === 'div' && e.props && e.props.role === 'progressbar')
  assert.ok(bar, 'a progressbar element exists')
  const now = Number(bar.props['aria-valuenow'])
  assert.ok(now >= 0 && now <= 100, `aria-valuenow in range, got ${now}`)
  assert.strictEqual(now, 55)
  assert.strictEqual(bar.props['aria-valuemin'], '0')
  assert.strictEqual(bar.props['aria-valuemax'], '100')
  const fill = bar.children[0]
  assert.strictEqual(fill.props.style.width, '55%', 'fill width matches percent')
})

test('local progress never shows upload totals or speed', () => {
  const text = textOf(BackupProgress({ progress: localProgress, busy: true }))
  assert.ok(text.includes('Compressing'), 'phase label rendered')
  assert.ok(text.includes('9 / 9 files'), 'file counter rendered')
  assert.ok(text.includes('Package: 2.00 KB'), 'package size rendered')
  assert.ok(!text.includes('KB/s'), 'no speed for a local backup: ' + text)
  assert.ok(!text.includes('/s'), 'no "/s" for a local backup: ' + text)
  assert.ok(!text.includes('Uploaded'), 'no uploaded-vs-total for a local backup: ' + text)
})

test('failed progress shows the message; no progress renders nothing', () => {
  const failed = { ...cloudProgress, phase: 'failed', percent: 0, cloud: false, message: 'disk full' }
  const text = textOf(BackupProgress({ progress: failed, busy: false }))
  assert.ok(text.includes('disk full'), 'failure message surfaced')
  assert.strictEqual(BackupProgress({ progress: null }), null, 'null progress renders nothing')
  assert.strictEqual(BackupProgress({}), null, 'missing progress renders nothing')
})

// ---------- 4. doBackup polls state() and clears its timer ----------
const sampleConfig = {
  repo: '', branch: 'main', tokenRef: '',
  scopes: ['memory'], schedule: '', retention: 7, redactSecrets: true,
  excludePatterns: [], includePatterns: [], backend: 'local', backendConfig: {},
  pluginName: '', lfs: { enabled: false, threshold: 5242880 },
}

function makeCtx(namespace) {
  const registered = []
  return {
    registered,
    inject(deps, cb) {
      if (Array.isArray(deps) && deps.includes('remote:dshBackup')) return cb({ effect() {}, remote: { dshBackup: namespace } })
      return cb({ effect() {}, locale: undefined })
    },
    effect(fn) { try { return fn() } catch { return undefined } },
    remote: { $mount: async () => () => {} },
    slots: {
      inject(_name, cb) { return cb() },
      register(options, component) { registered.push({ options, component }); return () => {} },
    },
  }
}

test('doBackup polls state() for progress, shows an intermediate phase, then done', async () => {
  // Progress advances on successive polls, mirroring the host reporter.
  const frames = [
    { ...localProgress, phase: 'collecting', percent: 5, filesDone: 1, filesTotal: 9 },
    { ...localProgress, phase: 'compressing', percent: 15, filesDone: 9, filesTotal: 9 },
    { ...localProgress, phase: 'uploading', percent: 60, filesDone: 9, filesTotal: 9 },
    { ...localProgress, phase: 'done', percent: 100, filesDone: 9, filesTotal: 9, packageSize: 2048 },
    { ...localProgress, phase: 'done', percent: 100, filesDone: 9, filesTotal: 9, packageSize: 2048 },
  ]
  let poll = 0
  let backupCalls = 0
  // The test advances the phase explicitly so polls are deterministic even
  // though state() is also called by the mount-time loadState().
  let phaseIndex = 0
  let releaseBackup = null
  let backupPromise = null
  const backupGate = new Promise((resolve) => { releaseBackup = resolve })
  const ns = {
    async state() {
      poll += 1
      const progress = frames[Math.min(phaseIndex, frames.length - 1)]
      return { ok: true, value: { status: phaseIndex > 0 ? 'backingUp' : 'idle', config: { ...sampleConfig }, scheduler: { enabled: false, nextRun: null, schedule: '' }, progress } }
    },
    async listVersions() { return { ok: true, value: { versions: [] } } },
    async setConfig() { return { ok: true, value: { config: { ...sampleConfig } } } },
    async backup() {
      backupCalls += 1
      await backupGate
      return { ok: true, value: { version: 'x', fileCount: 9, totalSize: 2048 } }
    },
    async restore() { return { ok: true, value: { version: 'x', fileCount: 9 } } },
    async schedule() { return { ok: true, value: { enabled: false } } },
  }
  // Wrap backup() so the test can drain the in-flight promise after release.
  const rawBackup = ns.backup
  ns.backup = (...args) => { backupPromise = rawBackup(...args); inflight.add(backupPromise); return backupPromise }

  const ctx = makeCtx(ns)
  mod.apply(ctx)
  await tick()
  const section = ctx.registered.find((r) => r.options.name === 'settings.section')
  assert.ok(section, 'settings section registered')
  rootComponent = section.component
  rootProps = { close() {} }
  instances.clear()

  let tree = renderTree()
  assert.ok(!textOf(tree).includes('Backup progress'), 'no progress panel before a backup')

  const backupButton = walk(tree).find((e) => e.type === 'button' && e.props['aria-label'] === 'Back up')
  assert.ok(backupButton, 'backup button rendered')

  // onClick is `() => void doBackup()`, which returns undefined, so the test
  // cannot await the click. Instead the wrapped ns.backup() records its promise
  // in `inflight`; settleInflight() drains it (plus doBackup's finally chain)
  // before we assert the rendered state.
  backupButton.props.onClick()
  assert.strictEqual(backupCalls, 1, 'backup() started')

  // First poll reads phase 0 (collecting) almost immediately.
  await tick(20)
  tree = renderTree()
  assert.ok(textOf(tree).includes('Collecting'), 'collecting shown while running: ' + textOf(tree).slice(0, 160))

  // The 200ms interval sees the next phase.
  phaseIndex = 1
  await tick(240)
  tree = renderTree()
  assert.ok(textOf(tree).includes('Compressing'), 'compressing shown on an interval poll')

  // Release the backup; the finally block reads the final frame before stopping.
  phaseIndex = 3
  releaseBackup()
  await settleInflight()
  await tick()
  tree = renderTree()
  const text = textOf(tree)
  assert.ok(text.includes('Done'), 'final phase rendered: ' + text.slice(0, 160))
  assert.ok(text.includes('Backup complete'), 'done message rendered')
  assert.ok(poll >= 4, `state() polled multiple times (calls=${poll})`)
  assert.ok(phaseIndex === 3)

  // No leaked interval: give the old 200ms slot plenty of time to fire.
  const pollsAfter = poll
  await tick(700)
  assert.strictEqual(poll, pollsAfter, 'polling stopped after backup finished (timer cleared)')
  assert.strictEqual(needsRender, false, 'no pending re-render from a stray timer')
})

test('cleanup on unmount clears the progress interval', async () => {
  let poll = 0
  let releaseBackup = null
  const backupGate = new Promise((resolve) => { releaseBackup = resolve })
  let backupPromise = null
  const ns = {
    async state() { poll += 1; return { ok: true, value: { status: 'backingUp', config: { ...sampleConfig }, scheduler: { enabled: false, nextRun: null, schedule: '' }, progress: { ...localProgress, phase: 'compressing', percent: 15 } } } },
    async listVersions() { return { ok: true, value: { versions: [] } } },
    async setConfig() { return { ok: true, value: { config: { ...sampleConfig } } } },
    async backup() { await backupGate; return { ok: true, value: { version: 'x', fileCount: 1, totalSize: 1 } } },
    async restore() { return { ok: true, value: { version: 'x', fileCount: 1 } } },
    async schedule() { return { ok: true, value: { enabled: false } } },
  }
  // Wrap backup() so the test can drain the in-flight promise after release.
  const rawBackup = ns.backup
  ns.backup = (...args) => { backupPromise = rawBackup(...args); inflight.add(backupPromise); return backupPromise }
  const ctx = makeCtx(ns)
  mod.apply(ctx)
  await tick()
  const section = ctx.registered.find((r) => r.options.name === 'settings.section')
  rootComponent = section.component
  rootProps = { close() {} }
  instances.clear()

  const tree = renderTree()
  const button = walk(tree).find((e) => e.type === 'button' && e.props['aria-label'] === 'Back up')
  button.props.onClick()
  await tick(50)
  // Unmount: run the live effect cleanups, including the progress-run guard.
  unmountTree()
  // Release the in-flight backup so doBackup can reach its finally; the guard
  // cancelled the run, so the finally's readProgress() bails out without
  // polling. Drain the chain before snapshotting the poll count.
  releaseBackup()
  await settleInflight()
  await tick()
  const pollsAfterSettle = poll
  await tick(700)
  assert.strictEqual(poll, pollsAfterSettle, 'unmount stopped the polling loop')
  // Drain any final state updates so the teardown sees an idle render loop.
  renderTree()
})

test.after(() => {
  // Any interval still armed would keep the runner alive; assert none are.
  assert.strictEqual(needsRender, false, 'render loop idle at teardown')
})
