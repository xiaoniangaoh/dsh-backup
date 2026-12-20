/**
 * dsh-backup — scope resolution regression tests.
 *
 * Guards the bugs fixed after the 1.0 rewrite: scope roots must be computed
 * from the DSH home (~/.dsh/memory, ~/.dsh/profiles/desktop/...), include
 * globs are matched per scope root, and default/hard excludes actually apply.
 */
import assert from 'node:assert'
import fs from 'node:fs'
import path from 'node:path'
import { makeTmpHome, removeTmpHome } from './helpers.test.mjs'
import { computeBackupRoots, collectFiles, makeMatcher, scopeHash } from '../host/scope.js'
import { normalizeConfig } from '../host/config.js'

async function main() {
  // --- matcher basics ---
  assert.ok(makeMatcher('memory/runtime/**').test('memory/runtime/a/b.json'))
  assert.ok(!makeMatcher('memory/runtime/**').test('memory/runtimeish.json'))
  assert.ok(makeMatcher('**/*.log').test('memory/memory.log'))
  assert.ok(makeMatcher('**/*.log').test('memory.log'))
  assert.ok(makeMatcher('**').test('anything/at/all.txt'))
  assert.ok(makeMatcher('*.json').test('a.json'))
  assert.ok(!makeMatcher('*.json').test('sub/a.json'))

  const { home } = makeTmpHome([], {
    'memory/notes.md': 'note',
    'memory/audit/audit.json': '{}',
    'memory/runtime/cache.json': '{}',
    'memory/models/model.bin': 'x',
    'memory/memory.log': 'log',
    '.credentials.yaml': 'secret',
    'profiles/desktop/cordis.patch.yml': 'patch: []',
    'profiles/desktop/package.json': '{}',
    'profiles/desktop/node_modules/x/index.js': 'x',
    'dsh-windows-mcp.settings.json': '{}',
    'storages/remote_config/snapshots/current.json': '{}',
  })

  const all = normalizeConfig({})
  const roots = computeBackupRoots(all, home)
  const byKey = Object.fromEntries(roots.roots.map((r) => [r.scope, r.root]))
  assert.strictEqual(byKey.memory, path.join(home, 'memory'), 'memory root is ~/.dsh/memory')
  assert.strictEqual(byKey.config, path.join(home, 'profiles', 'desktop'))
  assert.strictEqual(byKey.plugins, path.join(home, 'profiles', 'desktop'))
  assert.strictEqual(byKey.settings, path.join(home))

  const files = collectFiles(roots.roots, all.excludePatterns, home, all.includePatterns)
  const rels = files.map((f) => f.rel).sort()
  assert.deepStrictEqual(rels, [
    'dsh-windows-mcp.settings.json',
    'memory/audit/audit.json',
    'memory/notes.md',
    'profiles/desktop/cordis.patch.yml',
    'profiles/desktop/package.json',
    'storages/remote_config/snapshots/current.json',
  ].sort())
  assert.ok(rels.every((rel) => !rel.startsWith('/') && !rel.includes('\\')), 'rels are home-relative POSIX')

  // --- scope filter: only requested scopes ---
  const memOnly = computeBackupRoots(normalizeConfig({ scopes: ['memory'] }), home)
  assert.deepStrictEqual(memOnly.roots.map((r) => r.scope), ['memory'])

  // --- explicit includePatterns (home-relative or root-relative) override ---
  const inc = collectFiles(memOnly.roots, [], home, ['memory/notes.md'])
  assert.deepStrictEqual(inc.map((f) => f.rel), ['memory/notes.md'])
  const inc2 = collectFiles(memOnly.roots, [], home, ['notes.md'])
  assert.deepStrictEqual(inc2.map((f) => f.rel), ['memory/notes.md'])

  // --- scopeHash is order-insensitive ---
  assert.strictEqual(scopeHash(['plugins', 'memory']), scopeHash(['memory', 'plugins']))

  removeTmpHome(home)
  console.log('scope tests passed')
}

main().catch((err) => { console.error(err); process.exit(1) })
