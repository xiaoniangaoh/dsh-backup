/**
 * dsh-backup — client render smoke test.
 *
 * Loads the browser-half module with a stub React and asserts every exported
 * component can render without throwing ReferenceError (e.g. missing styles).
 */
import assert from 'node:assert'

function makeReact() {
  const React = {
    createElement(type, props, ...children) {
      return { type, props: props || {}, children }
    },
    useState(initial) { return [typeof initial === 'function' ? initial() : initial, () => {}] },
    useEffect() {},
    useCallback(fn) { return fn },
    useMemo(fn) { return fn() },
    useRef(v) { return { current: v } },
  }
  return React
}

let definition
globalThis.window = {
  __ModuleLoader__: {
    load(d) { definition = d },
  },
}

await import('../client/index.js')
assert.ok(definition, 'client module registers with window.__ModuleLoader__')

const React = makeReact()
const mod = definition.factory((name) => {
  if (name === 'react') return React
  throw new Error('unexpected require: ' + name)
})
assert.ok(mod && typeof mod.apply === 'function', 'factory returns apply')
assert.ok(mod.__test, 'factory returns __test helpers')

// --- install with a fake ctx and capture the registered components ---
const registered = []
const fakeCtx = {
  inject(deps, cb) {
    if (Array.isArray(deps) && (deps.includes('remote:dshBackup') || deps.includes('remote.dshBackup'))) {
      return cb({ effect() {}, remote: { dshBackup: {} } })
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
assert.strictEqual(registered.length, 2, 'registers plugins.bundle.config and settings.section')
const section = registered.find((r) => r.options.name === 'settings.section')
assert.ok(section, 'settings.section registered')
assert.strictEqual(section.options.id, 'dsh-backup')
assert.strictEqual(typeof section.options.label, 'function')
assert.strictEqual(section.options.label(), 'DSH Backup', 'nav label uses the new plugin name (default en dict)')

// Render the settings section component; useState returns the initial value so
// children render synchronously. A ReferenceError (missing styles) surfaces here.
const tree = section.component({ close() {} })
assert.ok(tree && typeof tree === 'object', 'settings section renders a tree')

// Expand function components once (stub hooks return initial values) so the
// actual form content can be asserted.
function expand(node) {
  if (node === null || node === undefined || typeof node === 'boolean') return null
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(expand)
  if (typeof node === 'object' && typeof node.type === 'function') return expand(node.type(node.props))
  return { ...node, children: (node.children || []).map(expand) }
}
function textOf(node) {
  if (node === null || node === undefined) return ''
  if (typeof node === 'string') return node
  if (Array.isArray(node)) return node.map(textOf).join(' ')
  return (node.children || []).map(textOf).join(' ')
}

const text = textOf(expand(tree))
assert.ok(text.includes('DSH Backup settings'), 'settings form heading is rendered')
assert.ok(text.includes('Backup location'), 'backend selector is rendered')
assert.ok(text.includes('GitHub upload (optional)'), 'GitHub upload option is labelled optional')
assert.ok(!text.includes('GitHub upload (optional add-on)'), 'GitHub repo/branch/token fields are hidden while backend is local')

// --- button colors: a filled button must never pair a theme-flipping
// background with a fixed white label. On the dark theme brand-primary is
// near-white, so on-color (always white) made the text invisible.
const buttonNodes = []
function collectButtons(node) {
  if (node === null || node === undefined || typeof node !== 'object') return
  if (Array.isArray(node)) { node.forEach(collectButtons); return }
  if (node.type === 'button' && node.props && node.props.style) buttonNodes.push(node.props.style)
  ;(node.children || []).forEach(collectButtons)
}
collectButtons(expand(tree))
assert.ok(buttonNodes.length > 0, 'the form renders at least one button')
for (const style of buttonNodes) {
  if (style.background === 'transparent') continue
  assert.strictEqual(style.color, 'var(--dsw-alias-label-primary-foreground, #fff)', 'filled button pairs with a theme-flipping label color')
  assert.ok(!String(style.color).includes('label-on-color'), 'filled button does not use the always-white on-color label')
}

// --- check the module-level DICT has the new title & description ---
const { DICT } = mod.__test
assert.strictEqual(DICT.zh['section.title'], 'DSH 备份')
assert.strictEqual(DICT.en['section.title'], 'DSH Backup')
assert.ok(DICT.zh['meta.description'].includes('备份'))

console.log('client-render tests passed')
