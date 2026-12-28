/**
 * dsh-backup — upload progress accounting tests.
 *
 * Covers the pure helpers and the Host service progress snapshot during a real
 * backup run with a stubbed cloud backend. No network, no credentials.
 */
import assert from 'node:assert'
import fs from 'node:fs'
import path from 'node:path'
import { makeTmpHome, removeTmpHome, makeCtx, assertThrowsAsync } from './helpers.test.mjs'
import { GithubBackupService } from '../host/index.js'
import { normalizeConfig } from '../host/config.js'
import {
  bufferToStream,
  clampPercent,
  createProgressReporter,
  formatBytes,
  formatSpeed,
  githubJsonStream,
  progressSnapshotToJson,
} from '../host/backends/upload-progress.js'

async function main() {
  // --- formatting / clamping ---
  assert.strictEqual(formatBytes(0), '0 B')
  assert.strictEqual(formatBytes(512), '512 B')
  assert.strictEqual(formatBytes(1024), '1.00 KB')
  assert.strictEqual(formatBytes(1536), '1.50 KB')
  assert.strictEqual(formatBytes(-1), '0 B')
  assert.strictEqual(formatBytes(Number.NaN), '0 B')
  assert.strictEqual(formatSpeed(0), '—')
  assert.strictEqual(formatSpeed(1024), '1.00 KB/s')
  assert.strictEqual(clampPercent(-5), 0)
  assert.strictEqual(clampPercent(150), 100)
  assert.strictEqual(clampPercent(Number.NaN), 0)
  assert.strictEqual(clampPercent(42.5), 42.5)

  // --- bufferToStream yields fixed chunks in order ---
  {
    const sizes = []
    for await (const chunk of bufferToStream(Buffer.from('abcdefgh'), (n) => sizes.push(n), 3)) {
      void chunk
    }
    assert.deepStrictEqual(sizes, [3, 3, 2])
  }
  {
    const sizes = []
    for await (const chunk of bufferToStream(Buffer.from('abc'), (n) => sizes.push(n))) {
      void chunk
    }
    assert.deepStrictEqual(sizes, [3])
  }

  // --- githubJsonStream produces the exact JSON and counts decoded bytes ---
  {
    const buffer = Buffer.alloc(2000, 7)
    const counts = []
    const stream = githubJsonStream(buffer, { message: 'm', branch: 'main', onChunk: (n) => counts.push(n) })
    let text = ''
    for await (const piece of stream) text += piece
    assert.ok(text.includes('"content":"'), 'json prefix')
    assert.ok(text.endsWith('","branch":"main"}'), 'json suffix')
    const parsed = JSON.parse(text)
    assert.strictEqual(parsed.content, buffer.toString('base64'))
    assert.strictEqual(parsed.message, 'm')
    const reported = counts.reduce((sum, n) => sum + n, 0)
    assert.strictEqual(reported, buffer.length, 'decoded byte count matches the archive')
  }

  // --- reporter phases and JSON safety ---
  {
    const events = []
    const reporter = createProgressReporter({
      onProgress: (snapshot) => events.push(snapshot),
      filesTotal: 10,
      bytesTotal: 1000,
      backend: 'webdav',
      cloud: true,
      now: () => new Date('2026-12-28T00:00:00.000Z'),
    })
    assert.strictEqual(reporter.snapshot().phase, 'starting')
    reporter.setPhase('collecting')
    reporter.setFiles(2, 200)
    assert.strictEqual(reporter.snapshot().percent, 2)
    reporter.setPackageSize(5000)
    reporter.startUpload(5000)
    reporter.chunk(1000)
    reporter.finishUpload(5000)
    reporter.done()
    const final = reporter.snapshot()
    assert.strictEqual(final.phase, 'done')
    assert.strictEqual(final.percent, 100)
    assert.strictEqual(final.uploadedBytes, 5000)
    assert.strictEqual(final.uploadTotalBytes, 5000)
    const json = progressSnapshotToJson(final)
    assert.strictEqual(json.phase, 'done')
    assert.strictEqual(json.percent, 100)
    assert.strictEqual(json.uploadedBytes, 5000)
    assert.ok(!Number.isNaN(json.percent))
    assert.ok(!JSON.stringify(json).includes('NaN'))
  }

  // --- failure preserves the last percent ---
  {
    const reporter = createProgressReporter({ filesTotal: 4, bytesTotal: 400, backend: 'local', cloud: false })
    reporter.setPhase('collecting')
    reporter.setFiles(3, 300)
    reporter.failed(new Error('boom'))
    const snapshot = reporter.snapshot()
    assert.strictEqual(snapshot.phase, 'failed')
    assert.ok(snapshot.percent > 0 && snapshot.percent < 100)
    assert.strictEqual(snapshot.message, 'boom')
    assert.strictEqual(progressSnapshotToJson(snapshot).message, 'boom')
  }

  // --- Host service: progress advances through a real backup run ---
  {
    const { home, root } = makeTmpHome([], { 'memory/note.md': 'hello progress' })
    const ctx = makeCtx({
      get: (name) => name === 'credentials'
        ? { resolve: async () => ({ value: 'stub-token' }) }
        : undefined,
    })
    const config = normalizeConfig({ repo: 'owner/repo', branch: 'main', tokenRef: 'GH_PAT', backend: 'webdav', backendConfig: { baseUrl: 'https://dav.example.com', username: 'u', password: 'p' }, retention: 0 })
    const snapshots = []
    const fetchImpl = async (url, init) => {
      const u = String(url)
      if (init.method === 'PROPFIND') {
        return { ok: true, status: 207, headers: { get: () => null }, text: async () => '<d:multistatus><d:response><d:href>/backups/a.tar.gz</d:href><d:resourcetype><d:collection/></d:resourcetype></d:response></d:multistatus>' }
      }
      if (init.method === 'PUT') {
        // Consume a streamed body so the upload path is really exercised.
        let body = init.body
        if (body && typeof body[Symbol.asyncIterator] === 'function') {
          const pieces = []
          for await (const chunk of body) pieces.push(chunk)
          assert.ok(Buffer.concat(pieces).length > 0, 'streamed body contains bytes')
        } else {
          assert.ok(Buffer.isBuffer(body) || body instanceof Uint8Array, 'buffer body when streaming disabled')
        }
        return { ok: true, status: 201, headers: { get: () => null }, text: async () => '{}' }
      }
      if (init.method === 'GET') {
        return { ok: true, status: 200, headers: { get: () => null }, text: async () => '<ListBucketResult></ListBucketResult>', json: async () => ({}) }
      }
      throw new Error(`unexpected request ${init.method} ${u}`)
    }
    const service = new GithubBackupService(ctx.ctx, config, { home, fetchImpl, now: () => new Date('2026-12-28T00:00:00.000Z') })
    const result = await service.backup()
    assert.strictEqual(result.skipped, false)
    assert.ok(snapshots.length === 0, 'progress events captured by service.progress, not the callback')
    assert.ok(service.progress, 'service exposes a progress snapshot after backup')
    assert.strictEqual(service.progress.phase, 'done')
    assert.strictEqual(service.progress.percent, 100)
    assert.strictEqual(service.progress.filesTotal, 1)
    assert.strictEqual(service.progress.filesDone, 1)
    assert.strictEqual(service.progress.uploadTotalBytes, service.progress.packageSize)
    assert.strictEqual(service.progress.cloud, true)
    assert.strictEqual(service.progress.backend, 'webdav')
    const state = service.state()
    assert.strictEqual(state.progress.phase, 'done')
    assert.strictEqual(state.progress.percent, 100)
    assert.strictEqual(JSON.stringify(state).includes('stub-token'), false, 'state() never leaks the token')

    // A failed upload leaves a failed progress snapshot and lastError.
    const failing = new GithubBackupService(ctx.ctx, config, { home, fetchImpl: async () => { throw new Error('network down') } })
    await assert.rejects(() => failing.backup(), /network down/)
    assert.strictEqual(failing.state().status, 'failed')
    assert.strictEqual(failing.state().progress.phase, 'failed')

    ctx.ctx.dispose()
    removeTmpHome(root)
  }

  // --- local backend is not flagged as cloud and still reports done ---
  {
    const { home, root } = makeTmpHome([], { 'memory/local.md': 'local only' })
    const ctx = makeCtx({ get: () => undefined })
    const config = normalizeConfig({ backend: 'local', backendConfig: { localDir: path.join(root, 'local') }, retention: 0 })
    const service = new GithubBackupService(ctx.ctx, config, { home })
    const result = await service.backup()
    assert.strictEqual(result.skipped, false)
    assert.strictEqual(service.progress.phase, 'done')
    assert.strictEqual(service.progress.cloud, false)
    assert.strictEqual(service.progress.uploadTotalBytes, null, 'local uploads have no total size')
    ctx.ctx.dispose()
    removeTmpHome(root)
  }

  console.log('upload-progress tests passed')
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
