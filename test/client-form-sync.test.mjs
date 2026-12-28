/**
 * dsh-backup — ConfigForm async sync regression test.
 *
 * Uses the real client module with a tiny hook-aware renderer (persistent
 * hook state + effects) to reproduce the "state() loads after first paint"
 * flow: the form must pick up the loaded config, must not stay on empty
 * defaults, and Save must only send the loaded (or user-edited) config.
 */
import assert from 'node:assert'

// ---------- mini React with persistent hook state + effects ----------
let currentInst = null
let pendingEffects = []
let needsRender = false
const instances = new Map()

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
    const s = slotOf({ kind: 'effect', deps: null })
    const changed = s.deps === null || deps === undefined || deps.length !== s.deps.length || deps.some((d, k) => !Object.is(d, s.deps[k]))
    if (changed) { s.deps = deps; pendingEffects.push(fn) }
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

const tick = () => new Promise((resolve) => setTimeout(resolve, 0))

// ---------- load the real client module ----------
let definition
globalThis.window = { __ModuleLoader__: { load(d) { definition = d } }, confirm: () => true }
await import('../client/index.js')
const mod = definition.factory((name) => {
  if (name === 'react') return React
  throw new Error('unexpected require ' + name)
})
assert.ok(mod && typeof mod.apply === 'function')

const sampleConfig = {
  repo: '', branch: 'main', tokenRef: '',
  scopes: ['memory', 'config', 'plugins', 'settings'],
  schedule: '', retention: 7, redactSecrets: true,
  excludePatterns: ['memory/runtime/**', 'memory/models/**', '*.log'],
  includePatterns: [], backend: 'github', backendConfig: {},
  pluginName: '', lfs: { enabled: false, threshold: 5242880 },
}

const patches = []
let stateCalls = 0
const sampleVersion = {
  name: 'dsh-backup-20261220T060000Z-6d656d6f7279-abcdef012345.tar.gz',
  path: 'dsh-backup-20261220T060000Z-6d656d6f7279-abcdef012345.tar.gz',
  size: 1234, mtimeMs: 1797746400000, downloadUrl: null, updatedAt: '2026-12-20T06:00:00.000Z',
}
const namespace = {
  async state() { stateCalls += 1; return { ok: true, value: { status: 'idle', lastBackup: null, lastRestore: null, lastError: null, config: JSON.parse(JSON.stringify(sampleConfig)), scheduler: { enabled: false, nextRun: null, schedule: '' } } } },
  async listVersions() { return { ok: true, value: { versions: [sampleVersion] } } },
  async setConfig(patch) { patches.push(JSON.parse(JSON.stringify(patch))); return { ok: true, value: { config: { ...sampleConfig, ...patch } } } },
  async backup() { return { ok: true, value: { version: 'x', fileCount: 0, totalSize: 0 } } },
  async restore() { return { ok: true, value: { version: 'x', fileCount: 0 } } },
  async schedule() { return { ok: true, value: { enabled: false } } },
}

const registered = []
const fakeCtx = {
  inject(deps, cb) {
    if (Array.isArray(deps) && (deps.includes('remote:dshBackup') || deps.includes('remote.dshBackup'))) {
      return cb({ effect() {}, remote: { dshBackup: namespace } })
    }
    return cb({ effect() {}, locale: undefined })
  },
  effect(fn) { try { return fn() } catch { return undefined } },
  remote: { $mount: async () => () => {} },
  slots: {
    inject(_name, cb) { return cb() },
    register(options, component) { registered.push({ options, component }); return () => {} },
  },
}
mod.apply(fakeCtx)
await tick() // let $mount().then(...) set the namespace
const section = registered.find((r) => r.options.name === 'settings.section')
assert.ok(section)

rootComponent = section.component
rootProps = { close() {} }

// ---------- first paint (state() still pending) ----------
let tree = renderTree()
assert.ok(stateCalls >= 1, 'state() requested on mount')
await tick(); await tick()
tree = renderTree()
assert.ok(stateCalls >= 1)

// ---------- collect form controls from the rendered tree ----------
function walk(node, out = []) {
  if (node === null || node === undefined) return out
  if (Array.isArray(node)) { for (const c of node) walk(c, out); return out }
  if (typeof node === 'object') {
    if (node.props) out.push(node)
    for (const c of (node.children || [])) walk(c, out)
  }
  return out
}
const els = walk(tree)
const inputs = els.filter((e) => e.type === 'input' || e.type === 'textarea' || e.type === 'select')
const byLabel = (label) => inputs.find((e) => e.props['aria-label'] === label)

// After the async state() load the form must reflect the loaded config.
const retention = byLabel('Retention (versions)')
assert.ok(retention, 'retention input rendered')
assert.strictEqual(retention.props.value, '7', 'retention synced from async state()')
const backend = byLabel('Backup location')
assert.strictEqual(backend.props.value, 'github', 'backend synced from async state()')
const excludes = byLabel('Exclude patterns')
assert.strictEqual(excludes.props.value, 'memory/runtime/**\nmemory/models/**\n*.log', 'excludePatterns synced')
const includes = byLabel('Include patterns')
assert.strictEqual(includes.props.value, '', 'includePatterns synced (empty)')
const repo = byLabel('Repository')
assert.ok(repo, 'GitHub fields appear when backend is github')

const scopeBoxes = inputs.filter((e) => e.props.type === 'checkbox' && !e.props['aria-label'])
assert.strictEqual(scopeBoxes.length, 4, 'four scope checkboxes')
assert.ok(scopeBoxes.every((b) => b.props.checked === true), 'all four scopes checked from loaded config')

// ---------- VersionsTable: local-shaped rows render real values ----------
function textOf(node) {
  if (node === null || node === undefined) return ''
  if (typeof node === 'string') return node
  if (Array.isArray(node)) return node.map(textOf).join('')
  return (node.children || []).map(textOf).join('')
}
const ths = walk(tree).filter((e) => e.type === 'th')
assert.strictEqual(ths.length, 5, 'version table header has 5 columns')
const trs = walk(tree).filter((e) => e.type === 'tr')
assert.ok(trs.length >= 2, 'version table has a header row and one data row')
const dataCells = walk(trs[trs.length - 1]).filter((e) => e.type === 'td')
assert.strictEqual(dataCells.length, ths.length, 'data row cell count equals header column count')
const cellTexts = dataCells.map(textOf)
assert.ok(cellTexts.some((t) => t.includes(sampleVersion.name)), 'version name shown')
assert.ok(cellTexts.includes('1234'), 'size shows the real local version size (not 0)')
assert.ok(cellTexts.includes(new Date(sampleVersion.updatedAt).toLocaleString()), 'date shows the real updatedAt (not empty)')
assert.ok(!cellTexts.includes('0'), 'no fabricated zero cells')

// No dirty change => Save is disabled.
const findButton = (label) => walk(tree).find((e) => e.type === 'button' && e.props['aria-label'] === label)
let save = findButton('Save')
assert.ok(save, 'save button rendered')
assert.strictEqual(save.props.disabled, true, 'Save disabled right after sync (no change)')

// Force a save anyway: the patch must be the loaded config, never empty defaults.
await save.props.onClick()
await tick(); await tick()
tree = renderTree()
assert.strictEqual(patches.length, 1, 'one setConfig call')
assert.deepStrictEqual(patches[0], {
  repo: '', branch: 'main', tokenRef: '',
  scopes: ['memory', 'config', 'plugins', 'settings'],
  schedule: '', retention: 7, redactSecrets: true,
  excludePatterns: ['memory/runtime/**', 'memory/models/**', '*.log'],
  includePatterns: [], backend: 'github', backendConfig: {},
  pluginName: '', lfs: { enabled: false, threshold: 5242880 },
}, 'saved patch equals loaded config, not empty defaults')

// ---------- a user edit becomes dirty and Save then sends the edit ----------
const scopeBoxes2 = walk(tree).filter((e) => (e.type === 'input') && e.props.type === 'checkbox' && !e.props['aria-label'])
scopeBoxes2[0].props.onChange()
tree = renderTree()
save = findButton('Save')
assert.strictEqual(save.props.disabled, false, 'Save enabled after a user edit')
await save.props.onClick()
await tick(); await tick()
tree = renderTree()
assert.strictEqual(patches.length, 2)
assert.strictEqual(patches[1].scopes.length, 3, 'edited scope list sent')
assert.ok(!patches[1].scopes.includes('memory'), 'removed scope not sent')

console.log('client-form-sync tests passed')
