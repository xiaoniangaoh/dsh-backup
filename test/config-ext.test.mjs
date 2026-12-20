/**
 * dsh-backup — configuration extension tests.
 *
 * Exercises normalizeConfig additions for includePatterns / backend /
 * backendConfig / pluginName / lfs, publicConfig field parity, and
 * unknown-field ignoring. No network, no tokens.
 */
import assert from 'node:assert'
import { normalizeConfig, publicConfig, PUBLIC_CONFIG_FIELDS, DEFAULT_CONFIG } from '../host/config.js'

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
  // --- defaults round trip ---
  {
    const cfg = normalizeConfig({})
    assert.deepStrictEqual(cfg, DEFAULT_CONFIG)
  }

  // --- new scalar fields ---
  {
    const cfg = normalizeConfig({
      repo: 'owner/repo',
      branch: 'dev',
      pluginName: 'My Backup',
    })
    assert.strictEqual(cfg.pluginName, 'My Backup')
    assert.strictEqual(cfg.backend, 'local', 'default backend is local (GitHub upload is optional)')
  }

  // --- includePatterns ---
  {
    const cfg = normalizeConfig({ includePatterns: ['memory/**', 'config/**'] })
    assert.deepStrictEqual(cfg.includePatterns, ['memory/**', 'config/**'])
  }
  {
    const cfg = normalizeConfig({ includePatterns: [] })
    assert.deepStrictEqual(cfg.includePatterns, [])
  }
  {
    const cfg = normalizeConfig({ includePatterns: ['   ', 'memory/**', '   '] })
    assert.deepStrictEqual(cfg.includePatterns, ['memory/**'])
  }

  // --- backend + backendConfig ---
  {
    const cfg = normalizeConfig({
      backend: 'local',
      backendConfig: { localDir: 'D:/backups/dsh' },
    })
    assert.strictEqual(cfg.backend, 'local')
    assert.deepStrictEqual(cfg.backendConfig, { localDir: 'D:/backups/dsh' })
  }
  {
    const cfg = normalizeConfig({ backend: 'archive' })
    assert.strictEqual(cfg.backend, 'archive')
    assert.deepStrictEqual(cfg.backendConfig, {})
  }
  // invalid backend -> unknown backend
  assertThrowsWithCode(() => normalizeConfig({ backend: 'nope' }), 'invalid_config', 'unknown backend')

  // --- lfs ---
  {
    const cfg = normalizeConfig({ lfs: { enabled: true, threshold: 1024 } })
    assert.deepStrictEqual(cfg.lfs, { enabled: true, threshold: 1024 })
  }
  {
    const cfg = normalizeConfig({ lfs: { enabled: true } })
    assert.strictEqual(cfg.lfs.enabled, true)
    assert.strictEqual(cfg.lfs.threshold, 5 * 1024 * 1024)
  }
  {
    const cfg = normalizeConfig({ lfs: { enabled: false } })
    assert.strictEqual(cfg.lfs.enabled, false)
    assert.strictEqual(cfg.lfs.threshold, 5 * 1024 * 1024)
  }

  // --- unknown fields ignored ---
  {
    const cfg = normalizeConfig({ repo: 'o/r', nope: 123, also_unknown: { x: 1 } })
    assert.strictEqual(cfg.nope, undefined)
    assert.strictEqual(cfg.also_unknown, undefined)
  }

  // --- publicConfig includes all new fields ---
  {
    const full = normalizeConfig({
      repo: 'o/r', branch: 'main', tokenRef: 'GH_PAT', scopes: ['memory'],
      schedule: '', retention: 30, redactSecrets: true, excludePatterns: [],
      includePatterns: ['a/**'], backend: 'local', backendConfig: { d: 1 },
      pluginName: 'PN', lfs: { enabled: true, threshold: 100 },
    })
    const pub = publicConfig(full)
    for (const field of PUBLIC_CONFIG_FIELDS) {
      assert.ok(field in pub, `publicConfig missing field: ${field}`)
    }
    assert.deepStrictEqual(pub.includePatterns, ['a/**'])
    assert.deepStrictEqual(pub.backendConfig, { d: 1 })
    assert.deepStrictEqual(pub.lfs, { enabled: true, threshold: 100 })
  }
  // publicConfig deep copies arrays
  {
    const full = normalizeConfig({ includePatterns: ['x'] })
    const pub = publicConfig(full)
    pub.includePatterns.push('y')
    assert.deepStrictEqual(full.includePatterns, ['x'])
  }

  console.log('config-ext tests passed')
}

main().catch((err) => { console.error(err); process.exit(1) })
