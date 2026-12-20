/**
 * dsh-backup — credential-reference chain for optional (non-GitHub) backends.
 *
 * backendConfig is non-secret: it may only name credential references
 * (passwordRef / accessKeyIdRef / secretAccessKeyRef / tokenRef). The host
 * resolves those names through ctx credentials at use time; resolved secrets
 * never enter config or state().
 */
import assert from 'node:assert'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { normalizeConfig } from '../host/config.js'
import { GithubBackupService } from '../host/index.js'

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-ghb-creds-'))

function ctxWith(creds) {
  return {
    get(name) {
      if (name !== 'credentials') return undefined
      return { resolve: async (ref) => (creds[ref] ? { value: creds[ref] } : undefined) }
    },
  }
}

const okJson = (body, contentType = 'application/json') => ({
  ok: true, status: 200,
  headers: { get: (name) => (String(name).toLowerCase() === 'content-type' ? contentType : null) },
  json: async () => body,
  text: async () => JSON.stringify(body),
})

async function main() {
  // --- S3: only *Ref fields in backendConfig; values come from credentials ---
  {
    const cfg = normalizeConfig({
      scopes: ['memory'], backend: 's3',
      backendConfig: {
        endpoint: 'https://s3.example.com', region: 'us-east-1', bucket: 'buck', prefix: 'p',
        accessKeyIdRef: 'S3_ACCESS_KEY_ID', secretAccessKeyRef: 'S3_SECRET_ACCESS_KEY',
      },
    })
    assert.ok(!JSON.stringify(cfg).includes('stub-secret'), 'no raw secret in config')
    let seenAuth = null
    const svc = new GithubBackupService(ctxWith({ S3_ACCESS_KEY_ID: 'AKIAEXAMPLE', S3_SECRET_ACCESS_KEY: 'stub-secret' }), cfg, {
      home,
      fetchImpl: async (url, init) => {
        seenAuth = init.headers.Authorization
        return { ok: true, status: 200, headers: { get: () => null }, text: async () => '<ListBucketResult></ListBucketResult>', json: async () => ({}) }
      },
    })
    const out = await svc.listVersions()
    assert.deepStrictEqual(out, { versions: [] })
    assert.ok(seenAuth && seenAuth.includes('Credential=AKIAEXAMPLE/'), 'S3 signing uses the resolved access key id')
    assert.ok(seenAuth.includes('AWS4-HMAC-SHA256'), 'request is SigV4 signed (secret resolved)')
    assert.ok(JSON.stringify(svc.state()).includes('S3_ACCESS_KEY_ID'), 'reference name stays in state')
    assert.ok(!JSON.stringify(svc.state()).includes('stub-secret'), 'state() never exposes the resolved secret')
  }

  // --- OneDrive: tokenRef resolves to Bearer token ---
  {
    const cfg = normalizeConfig({
      scopes: ['memory'], backend: 'onedrive',
      backendConfig: { driveId: 'drive-1', itemPath: '/backups', tokenRef: 'ONEDRIVE_TOKEN' },
    })
    let seenAuth = null
    const svc = new GithubBackupService(ctxWith({ ONEDRIVE_TOKEN: 'stub-onedrive-token' }), cfg, {
      home,
      fetchImpl: async (url, init) => { seenAuth = init.headers.Authorization; return okJson({ value: [] }) },
    })
    assert.deepStrictEqual(await svc.listVersions(), { versions: [] })
    assert.strictEqual(seenAuth, 'Bearer stub-onedrive-token')
    assert.ok(!JSON.stringify(svc.state()).includes('stub-onedrive-token'), 'state() hides the resolved token')
  }

  // --- OpenList: tokenRef resolves to Bearer token ---
  {
    const cfg = normalizeConfig({
      scopes: ['memory'], backend: 'openlist',
      backendConfig: { baseUrl: 'https://openlist.example.com', pathPrefix: '/backups', tokenRef: 'OPENLIST_TOKEN' },
    })
    let seenAuth = null
    const svc = new GithubBackupService(ctxWith({ OPENLIST_TOKEN: 'stub-openlist-token' }), cfg, {
      home,
      fetchImpl: async (url, init) => { seenAuth = init.headers.Authorization; return okJson({ data: [] }) },
    })
    assert.deepStrictEqual(await svc.listVersions(), { versions: [] })
    assert.strictEqual(seenAuth, 'Bearer stub-openlist-token')
    assert.ok(!JSON.stringify(svc.state()).includes('stub-openlist-token'), 'state() hides the resolved token')
  }

  // --- WebDAV: passwordRef resolves for Basic auth ---
  {
    const cfg = normalizeConfig({
      scopes: ['memory'], backend: 'webdav',
      backendConfig: { baseUrl: 'https://dav.example.com', username: 'alice', pathPrefix: '/backups', passwordRef: 'WEBDAV_PASSWORD' },
    })
    let seenAuth = null
    const svc = new GithubBackupService(ctxWith({ WEBDAV_PASSWORD: 'stub-webdav-pass' }), cfg, {
      home,
      fetchImpl: async (url, init) => {
        if (init.method === 'PROPFIND') seenAuth = init.headers.Authorization
        return { ok: true, status: 200, headers: { get: () => null }, text: async () => '<d:multistatus xmlns:d="DAV:"></d:multistatus>' }
      },
    })
    assert.deepStrictEqual(await svc.listVersions(), { versions: [] })
    const expected = 'Basic ' + Buffer.from('alice:stub-webdav-pass').toString('base64')
    assert.strictEqual(seenAuth, expected, 'Basic auth uses the resolved passwordRef value')
    assert.ok(!JSON.stringify(svc.state()).includes('stub-webdav-pass'), 'state() hides the resolved password')
  }

  // --- missing credential value -> clear token_missing error ---
  {
    const cfg = normalizeConfig({
      scopes: ['memory'], backend: 'openlist',
      backendConfig: { baseUrl: 'https://openlist.example.com', tokenRef: 'MISSING_TOKEN' },
    })
    const svc = new GithubBackupService(ctxWith({}), cfg, { home, fetchImpl: async () => okJson({ data: [] }) })
    await assert.rejects(() => svc.listVersions(), (err) => err.code === 'token_missing' && err.message.includes('MISSING_TOKEN'))
  }

  // --- missing credentials service -> token_missing, not a crash ---
  {
    const cfg = normalizeConfig({
      scopes: ['memory'], backend: 'openlist',
      backendConfig: { baseUrl: 'https://openlist.example.com', tokenRef: 'OPENLIST_TOKEN' },
    })
    const svc = new GithubBackupService({}, cfg, { home, fetchImpl: async () => okJson({ data: [] }) })
    await assert.rejects(() => svc.listVersions(), (err) => err.code === 'token_missing' && err.message.includes('no credentials service'))
  }

  // --- invalid reference name is rejected early ---
  {
    const cfg = normalizeConfig({
      scopes: ['memory'], backend: 'openlist',
      backendConfig: { baseUrl: 'https://openlist.example.com', tokenRef: 'not a ref!' },
    })
    const svc = new GithubBackupService(ctxWith({}), cfg, { home, fetchImpl: async () => okJson({ data: [] }) })
    await assert.rejects(() => svc.listVersions(), (err) => err.code === 'invalid_config' && err.message.includes('tokenRef'))
  }

  fs.rmSync(home, { recursive: true, force: true })
  console.log('backend-credentials tests passed')
}

main().catch((err) => { console.error(err); process.exit(1) })
