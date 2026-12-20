/**
 * dsh-backup — Git LFS pointer tests.
 *
 * Pure pointer format helpers; no network, no real Git LFS server.
 */
import assert from 'node:assert'
import {
  lfsPointer, parseLfsPointer, lfsBatchBody, gitAttributesFragment,
  shouldUseLfs, verifyLfsPointer, DEFAULT_LFS_THRESHOLD,
} from '../host/lfs.js'

function assertThrowsWithCode(fn, code, messageContains) {
  return assert.throws(fn, (err) => {
    assert.strictEqual(err.code, code)
    if (messageContains !== undefined) {
      assert.ok(String(err.message).includes(messageContains),
        `expected message to include ${JSON.stringify(messageContains)}, got ${err.message}`)
    }
    return true
  })
}

async function main() {
  // --- lfsPointer ---
  const ptr = lfsPointer('a'.repeat(64), 1234)
  assert.strictEqual(typeof ptr, 'string')
  assert.ok(ptr.includes('version https://git-lfs.github.com/spec/v1'))
  assert.ok(ptr.includes('oid sha256:' + 'a'.repeat(64)))
  assert.ok(ptr.includes('size 1234'))

  // invalid sha256
  assert.throws(() => lfsPointer('not-hex', 1), /64-hex sha256/)
  // bad size
  assert.throws(() => lfsPointer('a'.repeat(64), -1), /non-negative size/)

  // --- parseLfsPointer ---
  const parsed = parseLfsPointer(ptr)
  assert.strictEqual(parsed.version, 'https://git-lfs.github.com/spec/v1')
  assert.strictEqual(parsed.oid.algorithm, 'sha256')
  assert.strictEqual(parsed.oid.hash, 'a'.repeat(64))
  assert.strictEqual(parsed.size, 1234)

  assert.throws(() => parseLfsPointer('garbage'), /Malformed Git LFS pointer/)
  assert.throws(() => parseLfsPointer('version x\n'), /Malformed Git LFS pointer/)

  // --- verifyLfsPointer ---
  const checked = verifyLfsPointer(ptr)
  assert.strictEqual(checked.oid, 'a'.repeat(64))
  assert.strictEqual(checked.size, 1234)
  assert.throws(() => verifyLfsPointer('version x\noid sha256:not64\nsize 1\n'), /is not a sha256 digest/)

  // --- lfsBatchBody ---
  const body = lfsBatchBody('o', 'r', ['x', 'y'])
  assert.strictEqual(body.operation, 'upload')
  assert.deepStrictEqual(body.objects, [{ oid: 'x', size: undefined }, { oid: 'y', size: undefined }])
  assert.strictEqual(body.href_templated, false)
  assertThrowsWithCode(() => lfsBatchBody('', 'r', ['x']), 'invalid_config', 'owner/repo')
  assertThrowsWithCode(() => lfsBatchBody('o', 'r', []), 'invalid_config', 'at least one oid')

  // --- gitAttributesFragment ---
  const attrs = gitAttributesFragment(['*.zip', '*.tar.gz'])
  assert.ok(attrs.includes('*.zip filter=lfs diff=lfs merge=lfs -text'))
  assert.ok(attrs.includes('*.tar.gz filter=lfs diff=lfs merge=lfs -text'))
  assert.strictEqual(gitAttributesFragment([]), '')

  // --- shouldUseLfs ---
  assert.strictEqual(shouldUseLfs({ lfs: { enabled: true, threshold: 100 } }, 200), true)
  assert.strictEqual(shouldUseLfs({ lfs: { enabled: true, threshold: 100 } }, 100), false)
  assert.strictEqual(shouldUseLfs({ lfs: { enabled: false, threshold: 100 } }, 9999), false)
  assert.strictEqual(shouldUseLfs({}, 9999), false)
  assert.strictEqual(shouldUseLfs({ lfs: { enabled: true } }, 9999), false) // default threshold: 9999 < 5 MiB

  // --- default threshold constant ---
  assert.strictEqual(DEFAULT_LFS_THRESHOLD, 5 * 1024 * 1024)

  console.log('lfs tests passed')
}

main().catch((err) => { console.error(err); process.exit(1) })
