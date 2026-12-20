/**
 * dsh-backup — WebDAV backup failure/success path tests.
 *
 * Regression: WebDAV put() used to ignore non-2xx responses, so runBackup
 * reported success after a failed upload (and could proceed to retention).
 */
import assert from 'node:assert'
import path from 'node:path'
import { makeTmpHome, removeTmpHome, makeCtx } from './helpers.test.mjs'
import { GithubBackupService } from '../host/index.js'
import { normalizeConfig } from '../host/config.js'
import { createWebDavBackend } from '../host/backends/webdav.js'

const xmlOk = (body) => ({ ok: true, status: 207, headers: { get: () => null }, text: async () => body })

async function main() {
  // --- direct backend: PUT 500 must reject ---
  {
    const backend = createWebDavBackend(
      { baseUrl: 'https://dav.example.com', username: 'u', password: 'p' },
      async () => ({ ok: false, status: 500, headers: { get: () => null }, text: async () => 'boom' }),
    )
    await assert.rejects(() => backend.put('x.tar.gz', Buffer.from('x')), (err) => {
      assert.strictEqual(err.code, 'network')
      assert.ok(err.message.includes('PUT x.tar.gz'))
      assert.ok(err.message.includes('HTTP 500'))
      assert.strictEqual(err.status, 500)
      return true
    })
  }

  // --- end-to-end runBackup with WebDAV: failed PUT must fail the backup ---
  {
    const { home, root } = makeTmpHome([], { 'memory/note.md': 'webdav content' })
    const cfg = normalizeConfig({
      scopes: ['memory'], excludePatterns: [], backend: 'webdav', retention: 0,
      backendConfig: { baseUrl: 'https://dav.example.com', username: 'u', password: 'p', pathPrefix: '/backups' },
    })
    let putCount = 0
    let failPut = true
    const calls = []
    const fetchImpl = async (url, init) => {
      calls.push({ url: String(url), method: init.method })
      if (init.method === 'PROPFIND') return xmlOk('<d:multistatus xmlns:d="DAV:"></d:multistatus>')
      if (init.method === 'PUT') {
        putCount += 1
        if (failPut) return { ok: false, status: 500, headers: { get: () => null }, text: async () => 'server error' }
        return { ok: true, status: 201, headers: { get: () => null }, text: async () => '' }
      }
      return { ok: true, status: 200, headers: { get: () => null }, text: async () => '' }
    }
    const ctx = makeCtx()
    const svc = new GithubBackupService(ctx.ctx, cfg, { home, fetchImpl })

    await assert.rejects(() => svc.backup(), (err) => {
      assert.strictEqual(err.code, 'network')
      assert.ok(err.message.includes('HTTP 500'))
      return true
    })
    assert.strictEqual(putCount, 1, 'PUT attempted once')
    assert.strictEqual(svc.state().status, 'failed', 'failed upload leaves the service in failed state')
    assert.ok(String(svc.state().lastError).includes('500'), 'lastError records the failure')
    assert.ok(calls.some((c) => c.method === 'PUT'), 'PUT request was made')

    // Second attempt with a working endpoint succeeds.
    failPut = false
    const result = await svc.backup()
    assert.ok(result.version.startsWith('dsh-backup-'))
    assert.strictEqual(result.skipped, false)
    assert.strictEqual(svc.state().status, 'idle')
    assert.strictEqual(putCount, 2)
    // archive bytes were sent in the request body
    ctx.ctx.dispose()
    removeTmpHome(root)
  }

  // --- success path: PUT 2xx accepted; URL carries pathPrefix + file name ---
  {
    const seen = []
    const backend = createWebDavBackend(
      { baseUrl: 'https://dav.example.com/', username: 'u', password: 'p', pathPrefix: '/backups' },
      async (url, init) => { seen.push({ url: String(url), method: init.method }); return { ok: true, status: 201, headers: { get: () => null }, text: async () => '' } },
    )
    await backend.put('a b.tar.gz', Buffer.from('x'))
    assert.strictEqual(seen[0].method, 'PUT')
    assert.ok(seen[0].url.startsWith('https://dav.example.com/backups/'), `url prefix ok: ${seen[0].url}`)
    assert.ok(seen[0].url.includes('a%20b.tar.gz'), 'segment encoded')
  }

  console.log('webdav-backup tests passed')
}

main().catch((err) => { console.error(err); process.exit(1) })
