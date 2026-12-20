/**
 * dsh-backup — host service tests.
 *
 * Exercises GithubBackupService remote methods with a stubbed fetchImpl and a
 * fake ctx/configEditor. No real GitHub is contacted; no tokens are used.
 */
import assert from 'node:assert'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { makeTmpHome, removeTmpHome, makeCtx, assertThrowsAsync } from './helpers.test.mjs'
import { GithubBackupService } from '../host/index.js'
import { normalizeConfig } from '../host/config.js'

async function stubHome({ repo = 'owner/repo', branch = 'main', tokenRef = 'GH_PAT', ...overrides } = {}) {
  const { home } = makeTmpHome()
  const config = normalizeConfig({ repo, branch, tokenRef, backend: 'github', ...overrides })
  const ctx = makeCtx({ get: (name) => name === 'credentials' ? { resolve: async () => ({ value: 'stub-token' }) } : undefined })
  return { home, config, ctx }
}

async function main() {
  // --- constructor / state ---
  {
    const { home, config, ctx } = await stubHome()
    const service = new GithubBackupService(ctx.ctx, config, { home, fetchImpl: async () => null })
    assert.strictEqual(service.state().status, 'idle')
    assert.strictEqual(service.busy, false)
    ctx.ctx.dispose()
  }

  // --- backup: repo_invalid ---
  {
    const { home, config, ctx } = await stubHome({ repo: '' })
    const service = new GithubBackupService(ctx.ctx, config, { home })
    await assertThrowsAsync(() => service.backup(), 'repo_invalid', 'No repository configured')
    ctx.ctx.dispose()
    removeTmpHome(home)
  }

  // --- backup: token_missing (no token ref, no auth file) ---
  {
    const { home, config, ctx } = await stubHome({ tokenRef: '' })
    const service = new GithubBackupService(ctx.ctx, config, { home })
    await assertThrowsAsync(() => service.backup(), 'token_missing')
    ctx.ctx.dispose()
    removeTmpHome(home)
  }

  // --- backup: invalid tokenRef rejects at construction ---
  {
    const { home, config, ctx } = await stubHome()
    try {
      new GithubBackupService(ctx.ctx, { ...config, tokenRef: 'bad ref!' }, { home })
      assert.fail('should have thrown')
    } catch (err) {
      assert.strictEqual(err.code, 'invalid_config')
    }
    ctx.ctx.dispose()
    removeTmpHome(home)
  }

  // --- backup: credentials service missing with tokenRef ---
  {
    const { home, config, ctx } = await stubHome({ tokenRef: 'GH_PAT' })
    // Force credentials service to be missing.
    ctx.ctx._injectHandlers = []
    ctx.ctx.get = () => undefined
    const service = new GithubBackupService(ctx.ctx, config, { home })
    await assertThrowsAsync(() => service.backup(), 'token_missing', 'no credentials service is available')
    ctx.ctx.dispose()
    removeTmpHome(home)
  }

  // --- backup happy path with stub fetch that returns no existing versions ---
  {
    const { home, config, ctx } = await stubHome({ repo: 'owner/repo' })
    // the zero-file guard requires at least one collected file
    fs.mkdirSync(path.join(home, 'memory'), { recursive: true })
    fs.writeFileSync(path.join(home, 'memory', 'note.md'), 'hello backup')
    const calls = []
    let putCalled = false
    const fetchImpl = async (url, init) => {
      calls.push({ url, method: init.method })
      if (String(url).includes(`/contents/backups?`)) {
        return { ok: true, text: async () => '[]', json: async () => [], headers: new Map() }
      }
      // PUT content create -> success
      putCalled = true
      return { ok: true, status: 201, text: async () => '{}', json: async () => {}, headers: new Map() }
    }
    const service = new GithubBackupService(ctx.ctx, config, { home, fetchImpl })
    const result = await service.backup()
    assert.strictEqual(result.skipped, false, 'no existing version => upload')
    assert.ok(putCalled, 'PUT to contents endpoint was called')
    assert.strictEqual(service.state().status, 'idle')
    assert.ok(result.version.startsWith('dsh-backup-'))
    ctx.ctx.dispose()
    removeTmpHome(home)
  }

  // --- listVersions / restore without repo ---
  {
    const { home, config, ctx } = await stubHome({ repo: '' })
    const service = new GithubBackupService(ctx.ctx, config, { home })
    await assertThrowsAsync(() => service.listVersions(), 'repo_invalid')
    await assertThrowsAsync(() => service.restore('x.tar.gz'), 'repo_invalid')
    await assertThrowsAsync(() => service.restore(''), 'invalid_config')
    ctx.ctx.dispose()
    removeTmpHome(home)
  }

  // --- schedule enable/disable/status ---
  {
    const { home, config, ctx } = await stubHome({ schedule: '0 3 * * *' })
    const service = new GithubBackupService(ctx.ctx, config, { home })
    const status = await service.schedule('status')
    assert.strictEqual(status.enabled, false)
    const enabled = await service.schedule('enable')
    assert.strictEqual(enabled.enabled, true)
    assert.ok(service.scheduler)
    assert.ok(service.scheduler.isEnabled())
    const disabled = await service.schedule('disable')
    assert.strictEqual(disabled.enabled, false)
    assert.ok(!service.scheduler)
    await assertThrowsAsync(() => service.schedule('bogus'), 'invalid_config')
    ctx.ctx.dispose()
    removeTmpHome(home)
  }

  // --- setConfig without configEditor ---
  {
    const { home, config, ctx } = await stubHome()
    const service = new GithubBackupService(ctx.ctx, config, { home })
    await assertThrowsAsync(() => service.setConfig({ repo: 'o/r' }), 'config_unavailable')
    ctx.ctx.dispose()
    removeTmpHome(home)
  }

  // --- normalizeConfig ignores unknown mode/encryptLocal ---
  {
    const normalized = normalizeConfig({ repo: 'o/r', mode: 'encrypted', encryptLocal: true, retention: 7 })
    assert.strictEqual(normalized.repo, 'o/r')
    assert.strictEqual(normalized.retention, 7)
    assert.ok(normalized.mode === undefined)
    assert.ok(normalized.encryptLocal === undefined)
  }

  console.log('host tests passed')
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
