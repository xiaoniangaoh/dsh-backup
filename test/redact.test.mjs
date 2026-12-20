/**
 * dsh-backup — redaction tests.
 */
import assert from 'node:assert'
import { redactText, REDACTED, isSecretKey, isSecretContainer } from '../host/redact.js'

function check(name, input, expected) {
  const actual = redactText(input)
  assert.strictEqual(actual, expected, `redactText(${JSON.stringify(input)}): expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`)
}

check('plain unchanged', 'hello world', 'hello world')
check('empty unchanged', '', '')
check('JSON token redacted', JSON.stringify({ token: 'abc123' }), JSON.stringify({ token: REDACTED }, null, 2))
check('JSON password redacted', JSON.stringify({ password: 's3cr3t' }), JSON.stringify({ password: REDACTED }, null, 2))
check('nested secrets container', JSON.stringify({ secrets: { token: 'a', password: 'b' } }), JSON.stringify({ secrets: { token: REDACTED, password: REDACTED } }, null, 2))
check('path never redacted', JSON.stringify({ path: 'C:\\Users\\me' }), JSON.stringify({ path: 'C:\\Users\\me' }))
check('backfillPaths never redacted', JSON.stringify({ backfillPaths: 'C:\\sessions' }), JSON.stringify({ backfillPaths: 'C:\\sessions' }))
check('defaultMaxTokens never redacted', JSON.stringify({ defaultMaxTokens: 4096 }), JSON.stringify({ defaultMaxTokens: 4096 }))
check('tokenSaver never redacted', JSON.stringify({ tokenSaver: '/some/path' }), JSON.stringify({ tokenSaver: '/some/path' }))
check('camelCase githubToken redacted', JSON.stringify({ githubToken: 'abc' }), JSON.stringify({ githubToken: REDACTED }, null, 2))
check('yaml key: value', 'token: abc123\npath: C:/x\n', `"token": "${REDACTED}"\npath: C:/x\n`)
check('quoted yaml untouched', `token: ""\n`, 'token: ""\n')
check('comment untouched', '# token: abc\n', '# token: abc\n')
check('mixed object unchanged when nothing secret', JSON.stringify({ name: 'x', count: 3 }), JSON.stringify({ name: 'x', count: 3 }))

assert.strictEqual(isSecretKey('token'), true)
assert.strictEqual(isSecretKey('password'), true)
assert.strictEqual(isSecretKey('path'), false)
assert.strictEqual(isSecretKey('backfillPaths'), false)
assert.strictEqual(isSecretKey('defaultMaxTokens'), false)
assert.strictEqual(isSecretKey('tokenSaver'), false)
assert.strictEqual(isSecretKey('githubToken'), true)
assert.strictEqual(isSecretContainer('secrets'), true)
assert.strictEqual(isSecretContainer('credentials'), true)
assert.strictEqual(isSecretContainer('path'), false)

console.log('redact tests passed')
