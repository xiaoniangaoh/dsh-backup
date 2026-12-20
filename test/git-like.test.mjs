/**
 * dsh-backup — git-like tar.gz tests.
 */
import assert from 'node:assert'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import {
  createTarGz, listTarEntries, readTarEntry, extractTarGz, ArchiveError,
  sha256Hex, sha256File,
} from '../host/git-like.js'

function tmp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-ghb-git-'))
}

async function assertRejects(fn, messageIncludes) {
  try {
    const result = fn()
    if (result && typeof result.then === 'function') {
      await result
      throw new Error('Expected rejection but resolved')
    }
    throw new Error('Expected rejection but no throw/promise')
  } catch (err) {
    assert.ok(messageIncludes === undefined || String(err.message).includes(messageIncludes),
      `message ${JSON.stringify(err.message)}`)
  }
}

// --- createTarGz basics ---

{
  const dir = tmp()
  const file = path.join(dir, 'a.txt')
  fs.writeFileSync(file, 'hello')
  const manifest = { version: 1, entries: [{ rel: 'a.txt', sha256: 'x' }] }
  const gz = await createTarGz([{ rel: 'a.txt', abs: file }], manifest)
  assert.ok(gz instanceof Buffer)
  assert.ok(gz[0] === 0x1f && gz[1] === 0x8b, 'gzip magic')

  const entries = listTarEntries(gz)
  assert.strictEqual(entries.length, 2, 'manifest + a.txt')
  assert.strictEqual(entries[0].name, 'backup-manifest.json')
  const manifestData = JSON.parse(readTarEntry(gz, 'backup-manifest.json').toString('utf8'))
  assert.deepStrictEqual(manifestData, manifest)
  assert.strictEqual(entries[1].data.toString('utf8'), 'hello')

  // Round trip extract.
  const dest = path.join(dir, 'out')
  fs.mkdirSync(dest, { recursive: true })
  const extracted = extractTarGz(gz, dest)
  assert.strictEqual(extracted.length, 1)
  assert.strictEqual(fs.readFileSync(path.join(dest, 'a.txt'), 'utf8'), 'hello')
  fs.rmSync(dir, { recursive: true, force: true })
}

// --- reserved name / duplicate / unsafe names ---

{
  const manifest = { version: 1 }
  await assertRejects(() => createTarGz([{ rel: 'backup-manifest.json', data: Buffer.from('x') }], manifest), 'reserved entry name')
  await assertRejects(() => createTarGz([{ rel: 'a.txt', data: Buffer.from('1') }, { rel: 'a.txt', data: Buffer.from('2') }], manifest), 'duplicate archive entry')
  for (const bad of ['../escape', '/abs', 'a\\b', 'a/../b', '.hidden/..']) {
    await assertRejects(() => createTarGz([{ rel: bad, data: Buffer.from('x') }], manifest), 'Archive entry name')
  }
}

// --- corrupt archive ---

{
  const garbage = Buffer.from('not a gzip at all')
  await assertRejects(() => listTarEntries(garbage), 'not gzip')
  const good = await createTarGz([{ rel: 'a.txt', data: Buffer.from('hi') }], { version: 1 })
  const tampered = Buffer.from(good)
  tampered[tampered.length - 1] ^= 0xff
  await assertRejects(() => listTarEntries(tampered), '')
}

// --- sha256 ---

{
  const buf = Buffer.from('abc')
  const hex = sha256Hex(buf)
  assert.strictEqual(hex, 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
  const dir = tmp()
  const f = path.join(dir, 'x')
  fs.writeFileSync(f, 'abc')
  assert.strictEqual(sha256File(f), hex)
  fs.rmSync(dir, { recursive: true, force: true })
}

// --- readTarEntry returns null for missing ---

{
  const gz = await createTarGz([{ rel: 'a.txt', data: Buffer.from('x') }], {})
  assert.strictEqual(readTarEntry(gz, 'missing.txt'), null)
}

console.log('git-like tests passed')
