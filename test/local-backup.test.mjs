/**
 * dsh-backup — local-first backup flow tests.
 *
 * Proves the plugin is usable as "DSH 备份" without GitHub: default backend is
 * local, backup writes an archive to the local directory, listVersions reads
 * it and restore restores it — all with a fetchImpl that throws, i.e. no
 * network is involved. Also covers the archive-export target.
 */
import assert from 'node:assert'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { makeTmpHome, removeTmpHome, makeCtx } from './helpers.test.mjs'
import { GithubBackupService } from '../host/index.js'
import { normalizeConfig } from '../host/config.js'
import { createBackend } from '../host/backends/index.js'

async function main() {
  // default backend is local (GitHub upload is optional)
  assert.strictEqual(normalizeConfig({}).backend, 'local')

  // --- local backup: backup -> listVersions -> restore, no network ---
  {
    const { home, root } = makeTmpHome([], {
      'memory/notes.md': 'hello local backup',
      'memory/deep/scene.md': 'second file',
    })
    const backupsDir = path.join(root, 'local-backups')
    const config = normalizeConfig({
      scopes: ['memory'],
      excludePatterns: [],
      backend: 'local',
      backendConfig: { localDir: backupsDir },
      retention: 0,
    })
    const ctx = makeCtx()
    let fetchCalls = 0
    const service = new GithubBackupService(ctx.ctx, config, {
      home,
      fetchImpl: async () => { fetchCalls += 1; throw new Error('local backend must not call fetch') },
    })

    const result = await service.backup()
    assert.strictEqual(fetchCalls, 0, 'local backup never calls fetch')
    assert.ok(result.version.startsWith('dsh-backup-'), 'archive name is dsh-backup-...')
    assert.ok(fs.existsSync(path.join(backupsDir, result.version)), 'archive written to localDir')

    const listed = await service.listVersions()
    assert.ok(listed.versions.some((v) => v.name === result.version), 'listVersions sees the local archive')

    // delete the source file, then restore it from the local archive
    fs.rmSync(path.join(home, 'memory', 'notes.md'))
    const restored = await service.restore(result.version)
    assert.strictEqual(restored.fileCount, 2)
    assert.strictEqual(fs.readFileSync(path.join(home, 'memory', 'notes.md'), 'utf8'), 'hello local backup')
    assert.strictEqual(fetchCalls, 0, 'local restore never calls fetch')

    ctx.ctx.dispose()
    removeTmpHome(root)
  }

  // --- archive export target: writes tar.gz without upload ---
  {
    const { home, root } = makeTmpHome([], { 'memory/notes.md': 'archive me' })
    const archiveDir = path.join(root, 'exports')
    const config = normalizeConfig({
      scopes: ['memory'],
      excludePatterns: [],
      backend: 'archive',
      backendConfig: { archiveDir },
      retention: 0,
    })
    const ctx = makeCtx()
    const service = new GithubBackupService(ctx.ctx, config, { home, fetchImpl: async () => { throw new Error('no fetch') } })
    const result = await service.backup()
    assert.ok(result.exportedTo && fs.existsSync(result.exportedTo), 'exported archive exists')
    assert.ok(result.exportedTo.startsWith(archiveDir), 'exported into archiveDir')
    assert.ok(result.sha256 && result.sha256.length === 64, 'sha256 returned')
    // manifest embedded in the archive must carry real sha256 and match the
    // returned manifestSha / file name (they used to be computed separately)
    const { readTarEntry } = await import('../host/git-like.js')
    const crypto = await import('node:crypto')
    const manifestBuf = readTarEntry(fs.readFileSync(result.exportedTo), 'backup-manifest.json')
    assert.ok(manifestBuf, 'archive contains backup-manifest.json')
    const manifest = JSON.parse(manifestBuf.toString('utf8'))
    assert.strictEqual(manifest.entries.length, 1)
    for (const entry of manifest.entries) {
      assert.ok(/^[0-9a-f]{64}$/.test(entry.sha256 || ''), `entry ${entry.rel} has a real sha256`)
    }
    const manifestSha = crypto.createHash('sha256').update(Buffer.from(JSON.stringify(manifest, null, 2), 'utf8')).digest('hex')
    assert.strictEqual(result.manifestSha, manifestSha, 'returned manifestSha equals the embedded manifest')
    assert.ok(result.version.includes(manifestSha.slice(0, 12)), 'archive name carries the same manifest hash')

    // archive backend lists no versions (no error), and cannot restore itself
    const listed = await service.listVersions()
    assert.deepStrictEqual(listed, { versions: [] }, 'archive backend reports no version list without an error')
    await assert.rejects(() => service.restore(result.version), (err) => err.code === 'invalid_config')

    // the exported archive can be restored when put in a local backend directory
    const localCtx = makeCtx()
    const localService = new GithubBackupService(localCtx.ctx, normalizeConfig({
      scopes: ['memory'], excludePatterns: [], backend: 'local', backendConfig: { localDir: archiveDir },
    }), { home, fetchImpl: async () => { throw new Error('no fetch') } })
    const restored = await localService.restore(result.version)
    assert.strictEqual(restored.fileCount, 1, 'exported archive passes restore integrity checks')
    localCtx.ctx.dispose()
    ctx.ctx.dispose()
    removeTmpHome(root)
  }

  // --- local backend via factory uses options.home default dir ---
  {
    const { home, root } = makeTmpHome()
    const backend = createBackend({ backend: 'local', backendConfig: {} }, { fetchImpl: async () => null, home })
    assert.strictEqual(backend.id, 'local')
    const listed = await backend.list()
    assert.deepStrictEqual(listed, [])
    assert.ok(fs.existsSync(path.join(home, '.dsh-github-backup', 'backups')))
    removeTmpHome(root)
  }

  // --- github backend still selected when backend: 'github' ---
  {
    assert.strictEqual(normalizeConfig({ backend: 'github' }).backend, 'github')
  }

  // --- empty scope selection is rejected instead of silently backing up 0 files ---
  {
    const { home, root } = makeTmpHome([], { 'memory/notes.md': 'x' })
    const ctx = makeCtx()
    const svc = new GithubBackupService(ctx.ctx, normalizeConfig({
      scopes: [], excludePatterns: [], backend: 'local', backendConfig: { localDir: path.join(root, 'b') },
    }), { home })
    await assert.rejects(() => svc.backup(), (err) => err.code === 'invalid_config' && err.message.includes('scope'))
    ctx.ctx.dispose()
    removeTmpHome(root)
  }

  // --- zero collected files is an explicit error, not a manifest-only "success" ---
  {
    const { home, root } = makeTmpHome() // empty scope roots, no files at all
    const ctx = makeCtx()
    const svc = new GithubBackupService(ctx.ctx, normalizeConfig({
      scopes: ['memory'], excludePatterns: [], backend: 'local', backendConfig: { localDir: path.join(root, 'b') },
    }), { home })
    await assert.rejects(() => svc.backup(), (err) => err.code === 'nothing_to_backup')
    ctx.ctx.dispose()
    removeTmpHome(root)
  }

  console.log('local-backup tests passed')
}

main().catch((err) => { console.error(err); process.exit(1) })
