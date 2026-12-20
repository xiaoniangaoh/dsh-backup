/**
 * dsh-backup — Typert descriptor contract tests.
 *
 * Mirrors the validators in the installed DSH (read from the shipped sources):
 *  - dsh-api-gateway validateContribution: groups descriptors by namespace /
 *    method; rejects duplicate namespace+method; all parameter codecs strict.
 *  - dsh-typert-registry validateInvocation / validateCodec: id / service /
 *    namespace / method must be valid; result codec needs mode:'strict',
 *    typeSymbol and a create() factory; invocation.kind must exist.
 *
 * The previous descriptors omitted id/service/namespace/method and the codec
 * create() factory, so the gateway rejected the contribution and the namespace
 * was never mounted (state/listVersions/backup/... unavailable).
 */
import assert from 'node:assert'

// ---- load the real client module and get CONTRIBUTION ----
let definition
globalThis.window = { __ModuleLoader__: { load(d) { definition = d } } }
await import('../client/index.js')
const stubReact = {
  createElement: () => null,
  useState: (v) => [v, () => {}],
  useEffect() {},
  useCallback: (f) => f,
  useRef: (v) => ({ current: v }),
}
const mod = definition.factory((name) => {
  if (name === 'react') return stubReact
  throw new Error('unexpected require ' + name)
})
const { CONTRIBUTION, jsonParam, remoteDescriptor } = mod.__test

const { INVOCATIONS, GithubBackupService } = await import('../host/index.js')
const { normalizeConfig } = await import('../host/config.js')

const WIRE = /^[A-Za-z0-9_$.-]+$/

// ---- replica of dsh-typert-registry validateCodec ----
function validateCodec(codec, subject) {
  assert.ok(codec && typeof codec === 'object', `${subject}: codec missing`)
  if (codec.mode === 'src-json') return
  assert.strictEqual(codec.mode, 'strict', `${subject}: mode must be strict`)
  assert.ok(typeof codec.typeSymbol === 'string' && codec.typeSymbol.length > 0, `${subject}: typeSymbol nonempty`)
  assert.strictEqual(typeof codec.create, 'function', `${subject}: strict codec has no create() factory`)
  const product = codec.create()
  assert.strictEqual(typeof product.parse, 'function', `${subject}: create().parse missing`)
}

// ---- replica of dsh-typert-registry validateInvocation ----
function validateInvocation(d) {
  assert.ok(typeof d.id === 'string' && d.id.length > 0, 'invocation id nonempty')
  assert.ok(typeof d.service === 'string' && d.service.length > 0 && !d.service.includes('#'), 'invocation service key')
  assert.ok(typeof d.namespace === 'string' && WIRE.test(d.namespace), `invalid invocation namespace ${JSON.stringify(d.namespace)}`)
  assert.ok(typeof d.method === 'string' && WIRE.test(d.method), `invalid invocation method ${JSON.stringify(d.method)}`)
  assert.ok(d.invocation && typeof d.invocation === 'object', `${d.id}: invocation object missing`)
  assert.strictEqual(d.invocation.kind, 'direct', `${d.id}: invocation.kind`)
  validateCodec(d.result, `${d.id} result`)
  for (const p of d.parameters) {
    assert.ok(typeof p.name === 'string' && WIRE.test(p.name), `${d.id}: parameter name`)
    assert.ok(typeof p.wire === 'string' && WIRE.test(p.wire), `${d.id}: parameter wire`)
    assert.strictEqual(p.source, 'json', `${d.id}: parameter source`)
    validateCodec(p.codec, `${d.id} parameter ${p.name}`)
  }
}

// ---- replica of dsh-api-gateway validateContribution (mount grouping) ----
function groupContribution(contribution) {
  const direct = new Map()
  for (const d of contribution.descriptors) {
    assert.strictEqual(d.invocation.kind, 'direct')
    for (const p of d.parameters) assert.strictEqual(p.codec.mode, 'strict', `${d.method}: strict parameter codec`)
    assert.ok(typeof d.namespace === 'string' && d.namespace !== '', 'descriptor.namespace must be a string')
    assert.ok(typeof d.method === 'string' && d.method !== '', 'descriptor.method must be a string')
    let methods = direct.get(d.namespace)
    if (methods === undefined) { methods = new Set(); direct.set(d.namespace, methods) }
    assert.ok(!methods.has(d.method), `client api: contribution repeats direct method ${d.namespace}/${d.method}`)
    methods.add(d.method)
  }
  return direct
}

// ---- client contribution ----
assert.strictEqual(CONTRIBUTION.descriptors.length, 6)
const groups = groupContribution(CONTRIBUTION)
assert.deepStrictEqual([...groups.keys()], ['dshBackup'], 'one namespace, dshBackup')
assert.deepStrictEqual([...groups.get('dshBackup')].sort(), ['backup', 'listVersions', 'restore', 'schedule', 'setConfig', 'state'])
const clientIds = new Set(CONTRIBUTION.descriptors.map((d) => d.id))
assert.strictEqual(clientIds.size, 6, 'descriptor ids are unique')

for (const d of CONTRIBUTION.descriptors) {
  assert.strictEqual(d.id, `dsh-backup#dshBackup/${d.method}`)
  assert.strictEqual(d.service, 'dshBackup')
  assert.strictEqual(d.namespace, 'dshBackup')
  assert.ok(d.result.typeSymbol.startsWith('dsh-backup#'), 'typeSymbol is package-qualified')
  const codecProduct = d.result.create()
  assert.strictEqual(typeof codecProduct.parse, 'function')
  assert.deepStrictEqual(codecProduct.parse({ any: 1 }), { any: 1 }, 'identity parse works')
}
// json parameter codecs must also carry create()
const restoreDesc = CONTRIBUTION.descriptors.find((d) => d.method === 'restore')
assert.strictEqual(restoreDesc.parameters[0].codec.mode, 'strict')
assert.strictEqual(restoreDesc.parameters[0].codec.typeSymbol, 'dsh-backup#string')
assert.strictEqual(typeof restoreDesc.parameters[0].codec.create, 'function')

// the old (broken) shape must be rejected by the replica validator
assert.throws(() => groupContribution({ package: 'x', descriptors: [{ invocation: { kind: 'direct' }, parameters: [], result: { mode: 'strict', typeSymbol: 'X' } }] }))
assert.throws(() => validateCodec({ mode: 'strict', typeSymbol: 'X' }, 'probe'))

// ---- host invocations ----
assert.strictEqual(INVOCATIONS.length, 6)
const hostMethods = new Set()
for (const d of INVOCATIONS) {
  validateInvocation(d)
  assert.ok(!hostMethods.has(d.method), `duplicate host method ${d.method}`)
  hostMethods.add(d.method)
  assert.strictEqual(d.service, 'dshBackup')
  assert.strictEqual(d.namespace, 'dshBackup')
  assert.ok(d.result.typeSymbol.startsWith('dsh-backup#'), 'host result typeSymbol package-qualified')
  assert.strictEqual(typeof d.result.create().parse, 'function')
}
assert.deepStrictEqual([...hostMethods].sort(), [...groups.get('dshBackup')].sort(), 'client and host expose the same methods')

// every host invocation method must be a callable method on the real service
const service = new GithubBackupService({}, normalizeConfig({}))
for (const d of INVOCATIONS) {
  assert.strictEqual(typeof service[d.method], 'function', `service.${d.method} must be callable`)
}
assert.strictEqual(typeof service.state, 'function', 'state() is not shadowed by a state property')
assert.strictEqual(service.state().status, 'idle')

// ---- client jsonParam / remoteDescriptor helper shapes (used by tests) ----
const p = jsonParam('version', 'string', true)
assert.strictEqual(p.codec.typeSymbol, 'dsh-backup#string')
assert.strictEqual(typeof p.codec.create, 'function')
const dd = remoteDescriptor('restore', [p], 'RestoreResult')
assert.strictEqual(dd.id, 'dsh-backup#dshBackup/restore')
assert.strictEqual(dd.namespace, 'dshBackup')
assert.strictEqual(dd.method, 'restore')
assert.strictEqual(dd.service, 'dshBackup')

console.log('typert-contract tests passed')
