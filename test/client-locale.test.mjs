/**
 * dsh-backup — client / locale tests.
 *
 * Exercises the exported __test helpers: tpl, describeError, formFromConfig,
 * buildPatch, formEqual, jsonParam, remoteDescriptor, CONTRIBUTION, DICT key
 * parity between en and zh.
 *
 * client/index.js registers itself via window.__ModuleLoader__, so we stub
 * window before dynamically importing it.
 */
import assert from 'node:assert'

const captured = {}
globalThis.window = {
  __ModuleLoader__: {
    load({ factory }) {
      const react = {
        createElement: () => null,
        useState: () => [null, () => {}],
        useEffect: () => {},
        useCallback: (f) => f,
        useRef: () => ({ current: null }),
      }
      captured.plugin = factory((name) => {
        if (name === 'react') return react
        throw new Error('no require ' + name)
      })
    },
  },
}

async function main() {
  await import('../client/index.js')
  const { __test } = captured.plugin

  const { DICT, describeError, formFromConfig, buildPatch, formEqual, tpl, jsonParam, remoteDescriptor, CONTRIBUTION } = __test

  function keySet(dict) {
    return new Set(Object.keys(dict))
  }

  // --- tpl interpolation ---
  assert.strictEqual(tpl('Hello {name}', { name: 'world' }), 'Hello world')
  assert.strictEqual(tpl('count {n}', { n: 3 }), 'count 3')
  assert.strictEqual(tpl('missing {absent}'), 'missing ')
  assert.strictEqual(tpl('plain'), 'plain')

  // --- describeError mapping ---
  assert.strictEqual(describeError({ code: 'token_missing' }), DICT.en['error.tokenMissing'])
  assert.strictEqual(describeError({ code: 'repo_invalid' }), DICT.en['error.repoInvalid'])
  assert.strictEqual(describeError({ code: 'rate_limited', status: 429 }), DICT.en['error.rateLimited'])
  assert.strictEqual(describeError({ code: 'rate_limited', status: 403 }), DICT.en['error.rateLimited'])
  assert.strictEqual(describeError({ code: 'version_not_found', message: 'x.tar.gz' }), DICT.en['error.versionNotFound'].replace('{version}', 'x.tar.gz'))
  assert.strictEqual(describeError({ code: 'backup_failed', message: 'boom' }), DICT.en['error.backupFailed'].replace('{message}', 'boom'))
  assert.strictEqual(describeError(null), DICT.en['error.network'])
  assert.strictEqual(describeError({ code: 'unknown_code', message: 'x' }), 'unknown_code: x')

  // --- formFromConfig / buildPatch round trip ---
  const fullConfig = {
    repo: 'owner/repo', branch: 'main', tokenRef: 'GH_PAT', scopes: ['memory', 'config'],
    schedule: '0 3 * * *', retention: 30, redactSecrets: true, excludePatterns: ['a/**', 'b.log'],
  }
  const form = formFromConfig(fullConfig)
  assert.strictEqual(form.repo, 'owner/repo')
  assert.strictEqual(form.branch, 'main')
  assert.strictEqual(form.tokenRef, 'GH_PAT')
  assert.deepStrictEqual(form.scopes, ['memory', 'config'])
  assert.strictEqual(form.schedule, '0 3 * * *')
  assert.strictEqual(form.retention, '30')
  assert.strictEqual(form.redactSecrets, true)
  assert.strictEqual(form.excludePatterns, 'a/**\nb.log')

  // defaults for partial config
  const partial = formFromConfig({})
  assert.strictEqual(partial.repo, '')
  assert.strictEqual(partial.branch, 'main')
  assert.strictEqual(partial.tokenRef, '')
  assert.deepStrictEqual(partial.scopes, [])
  assert.strictEqual(partial.schedule, '')
  assert.strictEqual(partial.retention, '30')
  assert.strictEqual(partial.redactSecrets, true)
  assert.strictEqual(partial.excludePatterns, '')

  // buildPatch returns normalized patch
  const patch = buildPatch(form)
  assert.strictEqual(patch.repo, 'owner/repo')
  assert.strictEqual(patch.branch, 'main')
  assert.deepStrictEqual(patch.scopes, ['memory', 'config'])
  assert.strictEqual(patch.retention, 30)
  assert.deepStrictEqual(patch.excludePatterns, ['a/**', 'b.log'])

  // empty retention string -> Number('') === 0 (kept as-is)
  const emptyRet = buildPatch({ ...form, retention: '' })
  assert.strictEqual(emptyRet.retention, 0)

  // --- formEqual ---
  assert.strictEqual(formEqual(form, form), true)
  assert.strictEqual(formEqual(form, { ...form, repo: 'other/repo' }), false)

  // --- jsonParam / remoteDescriptor ---
  const param = jsonParam('patch', 'ConfigPatch', false)
  assert.strictEqual(param.name, 'patch')
  assert.strictEqual(param.acceptsUndefined, false)
  const optional = jsonParam('version', 'string', true)
  assert.strictEqual(optional.acceptsUndefined, true)
  const desc = remoteDescriptor('restore', [optional], 'RestoreResult')
  assert.strictEqual(desc.invocation.kind, 'direct')
  assert.strictEqual(desc.result.typeSymbol, 'dsh-backup#RestoreResult')
  assert.strictEqual(desc.namespace, 'dshBackup')
  assert.strictEqual(desc.method, 'restore')
  assert.strictEqual(desc.service, 'dshBackup')
  assert.strictEqual(desc.id, 'dsh-backup#dshBackup/restore')

  // --- CONTRIBUTION ---
  assert.ok(CONTRIBUTION.package === 'dsh-backup')
  assert.strictEqual(CONTRIBUTION.descriptors.length, 6)
  const results = CONTRIBUTION.descriptors.map((d) => d.result.typeSymbol)
  assert.ok(results.includes('dsh-backup#BackupResult'))
  assert.ok(results.includes('dsh-backup#ListVersionsResult'))
  assert.ok(results.includes('dsh-backup#RestoreResult'))
  assert.ok(results.includes('dsh-backup#State'))
  assert.ok(results.includes('dsh-backup#ScheduleResult'))
  assert.ok(results.includes('dsh-backup#ConfigView'))

  // --- DICT key parity en/zh ---
  const enKeys = keySet(DICT.en)
  const zhKeys = keySet(DICT.zh)
  for (const k of enKeys) assert.ok(zhKeys.has(k), `zh missing key: ${k}`)
  for (const k of zhKeys) assert.ok(enKeys.has(k), `en missing key: ${k}`)

  // meta present
  assert.strictEqual(typeof DICT.en['meta.title'], 'string')
  assert.strictEqual(typeof DICT.zh['meta.title'], 'string')

  console.log('client-locale tests passed')
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
