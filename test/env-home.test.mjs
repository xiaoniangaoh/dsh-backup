/**
 * dsh-backup — DSH_HOME environment-level path tests.
 *
 * No options.home is given: the default service must resolve the DSH data root
 * from DSH_HOME (which already IS ~/.dsh) and never append another `.dsh`.
 * Covers: resolveDshHome / default service home / default local backup dir /
 * end-to-end default local backup with only env set.
 */
import assert from 'node:assert'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { normalizeConfig } from '../host/config.js'
import { GithubBackupService } from '../host/index.js'
import { resolveDshHome, computeBackupRoots, collectFiles } from '../host/scope.js'
import { resolveLocalRoot } from '../host/backends/local.js'

async function main() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-ghb-env-'))
  const fakeDsh = path.join(root, '.dsh') // simulate DSH_HOME pointing at the DSH data root
  fs.mkdirSync(path.join(fakeDsh, 'memory'), { recursive: true })
  fs.writeFileSync(path.join(fakeDsh, 'memory', 'note.md'), 'env test note')
  fs.mkdirSync(path.join(fakeDsh, 'profiles', 'desktop'), { recursive: true })
  fs.writeFileSync(path.join(fakeDsh, 'profiles', 'desktop', 'cordis.patch.yml'), '[]')

  const oldDshHome = process.env.DSH_HOME
  process.env.DSH_HOME = fakeDsh

  try {
    // 1) direct resolution: DSH_HOME is used as-is
    assert.strictEqual(resolveDshHome(), fakeDsh, 'DSH_HOME is used as-is (already the DSH root)')
    assert.strictEqual(
      path.resolve(resolveLocalRoot({})),
      path.resolve(path.join(fakeDsh, '.dsh-github-backup', 'backups')),
      'default local backup dir is DSH_HOME/.dsh-github-backup/backups',
    )

    // 2) default-service home (no options.home)
    const cfg = normalizeConfig({ scopes: ['memory', 'config'], excludePatterns: [] })
    const svc = new GithubBackupService({}, cfg) // no options.home
    assert.strictEqual(svc.home, fakeDsh, 'default service home resolves from DSH_HOME, not DSH_HOME/.dsh')

    const roots = computeBackupRoots(cfg)
    assert.strictEqual(roots.dshHome, fakeDsh)
    assert.strictEqual(roots.roots[0].root, path.join(fakeDsh, 'memory'))
    const files = collectFiles(roots.roots, cfg.excludePatterns, fakeDsh, cfg.includePatterns)
    assert.deepStrictEqual(files.map((f) => f.rel).sort(), ['memory/note.md', 'profiles/desktop/cordis.patch.yml'].sort())

    // 3) end-to-end default local backup with only env set (no home/localDir options)
    const result = await svc.backup()
    assert.strictEqual(result.fileCount, 2, 'default local backup actually collects files (was 0)')
    const defaultDir = path.join(fakeDsh, '.dsh-github-backup', 'backups')
    assert.ok(fs.existsSync(path.join(defaultDir, result.version)), 'archive written under DSH_HOME/.dsh-github-backup/backups')
    assert.ok(!fs.existsSync(path.join(fakeDsh, '.dsh')), 'no nested .dsh directory created')

    // 4) list + restore work with the same default service
    const listed = await svc.listVersions()
    assert.ok(listed.versions.some((v) => v.name === result.version))
    fs.rmSync(path.join(fakeDsh, 'memory', 'note.md'))
    const restored = await svc.restore(result.version)
    assert.strictEqual(restored.fileCount, 2)
    assert.strictEqual(fs.readFileSync(path.join(fakeDsh, 'memory', 'note.md'), 'utf8'), 'env test note')

    // 5) without DSH_HOME, fall back to <user home>/.dsh
    delete process.env.DSH_HOME
    assert.strictEqual(resolveDshHome({ HOME: 'C:/fake/home' }), path.join('C:/fake/home', '.dsh'))
    assert.strictEqual(resolveDshHome({ USERPROFILE: 'C:/fake/profile' }), path.join('C:/fake/profile', '.dsh'))
    assert.strictEqual(resolveDshHome({ DSH_HOME: '  ' , USERPROFILE: 'C:/fake/profile' }), path.join('C:/fake/profile', '.dsh'), 'blank DSH_HOME falls back')
  } finally {
    if (oldDshHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = oldDshHome
    fs.rmSync(root, { recursive: true, force: true })
  }

  console.log('env-home tests passed')
}

main().catch((err) => { console.error(err); process.exit(1) })
