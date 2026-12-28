/**
 * dsh-backup — OneDrive (Microsoft Graph) backend tests.
 *
 * Regression: paths missed the required `/root` segment, list() lacked
 * `/children` and expected data.value from an item response, and get()
 * decoded gzip bytes through text()+UTF-8 (corrupting binary data).
 */
import assert from 'node:assert'
import { makeTmpHome, removeTmpHome, makeCtx } from './helpers.test.mjs'
import { GithubBackupService } from '../host/index.js'
import { normalizeConfig } from '../host/config.js'
import { createOneDriveBackend } from '../host/backends/onedrive.js'

const GZ = Buffer.from([0x1f, 0x8b, 0x08, 0xff, 0x00, 0x01, 0x02])

async function main() {
  // --- URL shapes, list shape, binary download, upload/delete ---
  {
    const calls = []
    const backend = createOneDriveBackend({ driveId: 'drive-1', itemPath: '/backups', token: 'tok-1' }, async (url, init) => {
      const u = String(url)
      calls.push({ url: u, method: init.method, auth: init.headers && init.headers.Authorization })
      if (init.method === 'GET' && u.includes('/children')) {
        return {
          ok: true, status: 200, headers: { get: (k) => (String(k).toLowerCase() === 'content-type' ? 'application/json' : null) },
          json: async () => ({ value: [
            { name: 'a.tar.gz', size: 7, lastModifiedDateTime: '2026-12-20T00:00:00Z', file: {} },
            { name: 'note.txt', file: {} },
          ] }),
        }
      }
      if (init.method === 'GET' && u.endsWith(':/content')) {
        return { ok: true, status: 200, headers: { get: () => null }, arrayBuffer: async () => GZ.buffer.slice(GZ.byteOffset, GZ.byteOffset + GZ.byteLength) }
      }
      return { ok: true, status: 201, headers: { get: () => null }, json: async () => ({}), text: async () => '' }
    })

    const list = await backend.list()
    assert.strictEqual(calls[0].url, 'https://graph.microsoft.com/v1.0/drives/drive-1/root:/backups:/children?$select=name,size,lastModifiedDateTime,file', 'list uses /root:/<path>:/children')
    assert.strictEqual(list.length, 1)
    assert.strictEqual(list[0].name, 'a.tar.gz')
    assert.strictEqual(list[0].size, 7)
    assert.strictEqual(list[0].updatedAt, '2026-12-20T00:00:00Z')
    assert.strictEqual(calls[0].auth, 'Bearer tok-1')

    const got = await backend.get('a.tar.gz')
    assert.ok(Buffer.isBuffer(got), 'get returns a Buffer')
    assert.deepStrictEqual([...got], [...GZ], 'binary bytes survive unchanged')
    assert.strictEqual(calls[1].url, 'https://graph.microsoft.com/v1.0/drives/drive-1/root:/backups/a.tar.gz:/content')

    await backend.put('x.tar.gz', GZ)
    assert.strictEqual(calls[2].method, 'PUT')
    assert.strictEqual(calls[2].url, 'https://graph.microsoft.com/v1.0/drives/drive-1/root:/backups/x.tar.gz:/content')
    await backend.delete('x.tar.gz')
    assert.strictEqual(calls[3].method, 'DELETE')
    assert.strictEqual(calls[3].url, 'https://graph.microsoft.com/v1.0/drives/drive-1/root:/backups/x.tar.gz')

    // space/unicode must be percent-encoded per segment, not break the path
    await backend.delete('a b ü.tar.gz')
    assert.ok(calls[4].url.endsWith('/root:/backups/a%20b%20%C3%BC.tar.gz'), `encoded url: ${calls[4].url}`)
  }

  // --- without driveId / itemPath: /me/drive root shorthand ---
  {
    const calls = []
    const backend = createOneDriveBackend({ token: 't' }, async (url, init) => {
      calls.push(String(url))
      if (String(url).includes('/children')) return { ok: true, headers: { get: () => null }, json: async () => ({ value: [] }) }
      return { ok: true, status: 200, arrayBuffer: async () => new ArrayBuffer(0) }
    })
    await backend.list()
    assert.strictEqual(calls[0], 'https://graph.microsoft.com/v1.0/me/drive/root/children?$select=name,size,lastModifiedDateTime,file')
    await backend.get('a.tar.gz')
    assert.strictEqual(calls[1], 'https://graph.microsoft.com/v1.0/me/drive/root:/a.tar.gz:/content')
  }

  // --- failed PUT/GET must not resolve silently ---
  {
    const backend = createOneDriveBackend({ driveId: 'd', token: 't' }, async () => ({ ok: false, status: 500, headers: { get: () => null }, text: async () => 'err' }))
    await assert.rejects(() => backend.put('a.tar.gz', GZ), (err) => err.code === 'network' && err.message.includes('HTTP 500'))
    await assert.rejects(() => backend.get('a.tar.gz'), (err) => err.code === 'network' && err.message.includes('HTTP 500'))
  }

  // --- end-to-end: OneDrive backup -> listVersions -> restore through a stateful Graph stub ---
  {
    const store = new Map()
    const nameFromUrl = (u) => decodeURIComponent(u.split('/root:/')[1].split(':/content')[0].split('/').pop())
    const fetchImpl = async (url, init) => {
      const u = String(url)
      if (init.method === 'PUT' && u.endsWith(':/content')) {
        // Body may be a stream when upload progress is enabled; collect it first.
        const body = init.body && typeof init.body[Symbol.asyncIterator] === 'function'
          ? Buffer.concat(await collectStream(init.body))
          : init.body
        store.set(nameFromUrl(u), Buffer.from(body))
        return { ok: true, status: 201, headers: { get: () => null }, json: async () => ({}) }
      }
      if (init.method === 'GET' && u.includes('/children')) {
        return {
          ok: true, status: 200, headers: { get: (k) => (String(k).toLowerCase() === 'content-type' ? 'application/json' : null) },
          json: async () => ({ value: [...store].map(([name, buf]) => ({ name, size: buf.length, lastModifiedDateTime: '2026-12-20T01:00:00Z', file: {} })) }),
        }
      }
      if (init.method === 'GET' && u.endsWith(':/content')) {
        const buf = store.get(nameFromUrl(u))
        if (!buf) return { ok: false, status: 404, headers: { get: () => null } }
        return { ok: true, status: 200, headers: { get: () => null }, arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) }
      }
      if (init.method === 'DELETE') { store.delete(nameFromUrl(u)); return { ok: true, status: 204, headers: { get: () => null } } }
      return { ok: false, status: 404, headers: { get: () => null }, text: async () => 'unexpected' }
    }

    const { home, root } = makeTmpHome([], { 'memory/note.md': 'onedrive roundtrip' })
    const cfg = normalizeConfig({
      scopes: ['memory'], excludePatterns: [], backend: 'onedrive',
      backendConfig: { driveId: 'drive-1', itemPath: '/backups', tokenRef: 'ONEDRIVE_TOKEN' },
    })
    const ctx = makeCtx({ get: (n) => (n === 'credentials' ? { resolve: async () => ({ value: 'tok-resolved' }) } : undefined) })
    const svc = new GithubBackupService(ctx.ctx, cfg, { home, fetchImpl })

    const result = await svc.backup()
    assert.ok(result.version.startsWith('dsh-backup-'))
    assert.ok(store.has(result.version), 'archive stored in the OneDrive stub')
    const listed = await svc.listVersions()
    assert.ok(listed.versions.some((v) => v.name === result.version), 'listVersions sees the uploaded archive')
    fsRemove(home, 'memory/note.md')
    const restored = await svc.restore(result.version)
    assert.strictEqual(restored.fileCount, 1)
    ctx.ctx.dispose()
    removeTmpHome(root)
  }

  console.log('onedrive-backend tests passed')
}

async function collectStream(stream) {
  const chunks = []
  for await (const chunk of stream) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
  return chunks
}

import fs from 'node:fs'
import path from 'node:path'
function fsRemove(home, rel) { fs.rmSync(path.join(home, rel)) }

main().catch((err) => { console.error(err); process.exit(1) })
