/**
 * dsh-backup — backend adapter tests.
 *
 * Exercises createBackend factory and individual backends using stubbed fetch.
 * No real cloud credentials, no real GitHub, no real network.
 */
import assert from 'node:assert'
import { createBackend } from '../host/backends/index.js'
import { createGithubBackend } from '../host/backends/github.js'
import { exportArchive } from '../host/backends/archive-export.js'
import { createWebDavBackend } from '../host/backends/webdav.js'
import { createS3Backend } from '../host/backends/s3.js'
import { createOneDriveBackend } from '../host/backends/onedrive.js'
import { createOpenListBackend } from '../host/backends/openlist.js'

function stubOk(body) {
  return async () => ({ ok: true, status: 200, headers: { get: () => null }, text: async () => JSON.stringify(body || null), arrayBuffer: async () => new ArrayBuffer(0) })
}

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
  // --- BACKEND_IDS / factory consistency ---
  assert.ok(createBackend({ backend: 'github' }, { fetchImpl: stubOk }) !== undefined, 'github created')
  assert.ok(createBackend({ backend: 'local', backendConfig: {} }, { fetchImpl: stubOk }) !== undefined, 'local created')
  assert.ok(createBackend({ backend: 'archive' }, { fetchImpl: stubOk }) !== undefined, 'archive created')
  assertThrowsWithCode(() => createBackend({ backend: 'nope' }, { fetchImpl: stubOk }), 'invalid_config', 'Unknown backup backend')

  // --- github backend structure ---
  {
    const b = createGithubBackend({ token: 't', owner: 'o', repo: 'r', branch: 'main' }, { fetchImpl: stubOk })
    assert.strictEqual(b.id, 'github')
    assert.strictEqual(b.label, 'GitHub')
    assert.ok(typeof b.put === 'function' && typeof b.list === 'function' && typeof b.get === 'function' && typeof b.delete === 'function')
  }

  // --- local backend structure (via factory) ---
  {
    const b = createBackend({ backend: 'local', backendConfig: { localDir: 'D:/backups/dsh' } }, { fetchImpl: stubOk })
    assert.strictEqual(b.id, 'local')
    assert.strictEqual(b.label, '本地目录')
    assert.ok(typeof b.put === 'function' && typeof b.list === 'function' && typeof b.get === 'function' && typeof b.delete === 'function')
  }

  // --- archive-export exports a tar.gz ---
  {
    const fs = await import('node:fs')
    const path = await import('node:path')
    const os = await import('node:os')
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-ghb-archive-'))
    const abs = path.join(dir, 'README.md')
    fs.writeFileSync(abs, 'hello')
    const output = path.join(dir, 'out.tar.gz')
    const packed = [{ rel: 'README.md', abs, size: 5, redacted: false }]
    await exportArchive(packed, ['memory'], output)
    assert.ok(fs.existsSync(output))
    const stat = fs.statSync(output)
    assert.ok(stat.size > 0)
    fs.rmSync(dir, { recursive: true, force: true })
  }

  // --- webdav backend shape ---
  {
    const b = createWebDavBackend({ baseUrl: 'https://example.com/dav', username: 'u', password: 'p', pathPrefix: '/backups' }, stubOk())
    assert.strictEqual(b.id, 'webdav')
    assert.strictEqual(b.label, 'WebDAV')
    assert.ok(typeof b.put === 'function' && typeof b.list === 'function' && typeof b.get === 'function' && typeof b.delete === 'function')
  }

  // --- s3 backend shape ---
  {
    const b = createS3Backend({ endpoint: 'https://s3.example.com', region: 'us-east-1', bucket: 'b', prefix: 'p', accessKeyId: 'k', secretAccessKey: 's' }, stubOk())
    assert.strictEqual(b.id, 's3')
    assert.strictEqual(b.label, 'Amazon S3')
    assert.ok(typeof b.put === 'function' && typeof b.list === 'function' && typeof b.get === 'function' && typeof b.delete === 'function')
  }

  // --- onedrive backend shape ---
  {
    const b = createOneDriveBackend({ baseUrl: 'https://graph.microsoft.com/v1.0', driveId: 'd', itemPath: '/backups', token: 'tok' }, stubOk())
    assert.strictEqual(b.id, 'onedrive')
    assert.strictEqual(b.label, 'OneDrive')
    assert.ok(typeof b.put === 'function' && typeof b.list === 'function' && typeof b.get === 'function' && typeof b.delete === 'function')
  }

  // --- openlist backend shape ---
  {
    const b = createOpenListBackend({ baseUrl: 'https://ol.example.com', token: 'tok', pathPrefix: '/backups' }, stubOk())
    assert.strictEqual(b.id, 'openlist')
    assert.strictEqual(b.label, 'OpenList')
    assert.ok(typeof b.put === 'function' && typeof b.list === 'function' && typeof b.get === 'function' && typeof b.delete === 'function')
  }

  console.log('backends tests passed')
}

main().catch((err) => { console.error(err); process.exit(1) })
