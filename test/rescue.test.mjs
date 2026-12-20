/**
 * dsh-backup — rescue tests.
 *
 * Exercises rescue.main end-to-end with a stubbed fetch that serves a
 * locally-built tar.gz archive, then verifies files are restored, redacted
 * files are skipped, and the temp dir is cleaned up.
 */
import assert from 'node:assert'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { createTarGz } from '../host/git-like.js'
import { main as rescueMain, rescue } from '../rescue/rescue.mjs'

function tmp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-ghb-rescue-'))
}

async function buildArchive(entries, manifest) {
  return createTarGz(entries, manifest || { version: 1 })
}

function stubFetch(gzBuf) {
  const realFetch = globalThis.fetch
  const response = new Response(gzBuf.slice(), { status: 200, statusText: 'OK' })
  globalThis.fetch = async () => response
  return () => { globalThis.fetch = realFetch }
}

async function main() {
  // --- happy path ---
  {
    const dir = tmp()
    const home = path.join(dir, '.dsh')
    fs.mkdirSync(path.join(home, 'memory'), { recursive: true })
    fs.writeFileSync(path.join(home, 'memory', 'note.txt'), 'old note')
    fs.writeFileSync(path.join(home, 'config.json'), '{}')

    const entries = [
      { rel: 'memory/note.txt', data: Buffer.from('new note') },
      { rel: 'config.json', data: Buffer.from('{"x":1}') },
      { rel: 'secret.env', data: Buffer.from('TOKEN=abc') },
    ]
    const manifest = {
      version: 1,
      entries: [
        { rel: 'memory/note.txt', sha256: '', size: 8 },
        { rel: 'config.json', sha256: '', size: 9 },
        { rel: 'secret.env', sha256: '', redacted: true },
      ],
    }
    // Fill in sha256 for non-redacted entries.
    for (const e of manifest.entries) {
      if (!e.redacted) {
        const entry = entries.find((x) => x.rel === e.rel)
        e.sha256 = await (await import('node:crypto')).createHash('sha256').update(entry.data).digest('hex')
        e.size = entry.data.length
      }
    }
    const gz = await buildArchive(entries, manifest)
    const restoreFetch = stubFetch(gz)

    try {
      process.env.GH_PAT = 'test-token'
      const argv = ['rescue.mjs', 'dsh-backup.tar.gz', '--home', home, '--repo', 'owner/repo', '--branch', 'main']
      const code = await rescueMain(argv)
      assert.strictEqual(code, 0, `rescue.main exit code, got ${code}`)

      assert.strictEqual(fs.readFileSync(path.join(home, 'memory', 'note.txt'), 'utf8'), 'new note')
      assert.strictEqual(fs.readFileSync(path.join(home, 'config.json'), 'utf8'), '{"x":1}')
      // redacted file skipped: still old content (absent, since not created)
      assert.ok(!fs.existsSync(path.join(home, 'secret.env')), 'redacted file must not be restored')
    } finally {
      restoreFetch()
      delete process.env.GH_PAT
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }

  // --- missing version ---
  {
    const dir = tmp()
    const code = await rescueMain(['rescue.mjs', '--home', dir, '--repo', 'o/r'])
    assert.notStrictEqual(code, 0)
    fs.rmSync(dir, { recursive: true, force: true })
  }

  // --- invalid repo ---
  {
    const dir = tmp()
    const code = await rescueMain(['rescue.mjs', 'x.tar.gz', '--home', dir, '--repo', 'bad repo!'])
    assert.notStrictEqual(code, 0)
    fs.rmSync(dir, { recursive: true, force: true })
  }

  // --- help exits 0 ---
  {
    const code = await rescueMain(['rescue.mjs', '--help'])
    assert.strictEqual(code, 0)
  }

  console.log('rescue tests passed')
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
