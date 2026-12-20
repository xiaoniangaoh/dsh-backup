/**
 * dsh-backup — backup scope resolution.
 *
 * Defines which data scopes can be backed up, where they live under ~/.dsh,
 * and which paths are hard-denied regardless of configuration. All collection
 * is read-only; no file is ever modified or deleted by collection.
 */

import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'

/** Default excludes plus any user-supplied patterns. Exported for tests and the client UI. */
export const DEFAULT_EXCLUDES = Object.freeze([
  'memory/runtime/**',
  'memory/models/**',
  '**/*.log',
])

/** Always applied, even when the user adds none. */
export const HARD_DENY = Object.freeze([
  // This plugin's own auth/history/config must never back itself up or touch live auth.
  '.dsh-github-backup',
  '.dsh-github-backup/**',
  '.dsh-github-connect',
  '.dsh-github-connect/**',
  // Live credentials and auth tokens.
  '.credentials.yaml',
  'relay.json',
  'relay-device-credentials.json',
  '**/auth.json',
  '.env',
  '.env.*',
  '**/*.pem',
  '**/*.key',
  '**/id_rsa*',
  '**/.DS_Store',
  '**/Thumbs.db',
  // Runtime/usage caches, never part of a backup.
  'our-free-model/stats.json',
  'our-free-model/tmp/**',
  'cua_permissions_*',
  '**/session_projcache/**',
  'free-search-payloads.json',
  'free-search-activity.json',
  // Generic state under the our-free-model UI layer only.
  'our-free-model/state.json',
])

/** Scope display metadata (free text only; matched keys come from SCOPE_KEYS in config.js). */
export const SCOPE_DEFS = Object.freeze([
  {
    key: 'memory',
    title: 'Memory',
    description: 'memory/ — notes, records, scenes (runtime models & caches excluded)',
    rootRelative: 'memory',
    include: ['**'],
  },
  {
    key: 'config',
    title: 'Plugin configuration',
    description: 'profile cordis.patch.yml — plugin settings (secrets are redacted in the archive)',
    rootRelative: 'profiles/desktop',
    include: ['cordis.patch.yml'],
  },
  {
    key: 'plugins',
    title: 'Installed plugins',
    description: 'profile package.json + lockfile — reinstall manifest, not the installed plugin code',
    rootRelative: 'profiles/desktop',
    include: ['package.json', 'package-lock.json', 'pnpm-lock.yaml', 'yarn.lock'],
  },
  {
    key: 'settings',
    title: 'DSH settings',
    description: 'known settings files under ~/.dsh (not credentials)',
    rootRelative: '',
    include: [
      'dsh-windows-mcp.settings.json',
      'dsh-windows-mcp.versions.json',
      'read-receipts.json',
      'our-free-model/settings.json',
      'storages/remote_config/snapshots/current.json',
      'storages/workspace.json',
      'storages/session_auto_resume.json',
    ],
  },
])

export const SCOPE_KEYS = Object.freeze(SCOPE_DEFS.map((d) => d.key))

/** Resolve the DSH data root: DSH_HOME when set (it already is ~/.dsh), else ~/.dsh. */
export function resolveDshHome(env = process.env) {
  const explicit = typeof env.DSH_HOME === 'string' ? env.DSH_HOME.trim() : ''
  if (explicit !== '') return explicit
  const home = env.HOME || env.USERPROFILE || os.homedir()
  return path.join(home, '.dsh')
}

/** Compute per-scope root/desc/marker from a normalized config. */
export function computeBackupRoots(config, dshHome = resolveDshHome()) {
  const profile = config && typeof config === 'object' && config.profile ? String(config.profile)
    : (process.env.DSH_PROFILE || 'desktop')
  const profileDir = path.join(dshHome, 'profiles', profile)
  const wantedScopes = Array.isArray(config && config.scopes) ? config.scopes : null
  const roots = []
  const byKey = {}
  for (const def of SCOPE_DEFS) {
    if (wantedScopes && !wantedScopes.includes(def.key)) continue
    // rootRelative is relative to ~/.dsh (e.g. "memory", "profiles/desktop").
    const rel = def.rootRelative === 'profiles/desktop' ? path.join('profiles', profile) : def.rootRelative
    const root = rel ? path.join(dshHome, rel) : dshHome
    roots.push({
      scope: def.key,
      root,
      include: def.include,
      title: def.title,
      description: def.description,
    })
    byKey[def.key] = roots[roots.length - 1]
  }
  return { roots, byKey, profileDir, profile, dshHome }
}

/** Compile one glob pattern into a regex; results are cached per pattern string. */
const PATTERN_CACHE = new Map()

function escapeRegExp(str) {
  return str.replace(/[.+^${}()|[\]\\*?-]/g, '\\$&')
}

export function makeMatcher(pattern) {
  const cached = PATTERN_CACHE.get(pattern)
  if (cached !== undefined) return cached

  const raw = pattern.trim()
  const dirStyle = raw.endsWith('/')
  const normalized = (dirStyle ? raw.slice(0, -1) : raw).split(path.sep).join('/')

  // Glob -> RegExp: ** matches across separators (including a whole '**/' run),
  // * and ? stay within one path segment. Anchored at both ends.
  let regex = '^'
  for (let i = 0; i < normalized.length; i++) {
    const ch = normalized[i]
    if (ch === '*') {
      if (normalized[i + 1] === '*') {
        if (normalized[i + 2] === '/') {
          regex += '(?:.*/)?'
          i += 2
        } else {
          regex += '.*'
          i += 1
        }
      } else {
        regex += '[^/]*'
      }
    } else if (ch === '?') {
      regex += '[^/]'
    } else if ('\\^$+?.()|{}[]'.includes(ch)) {
      regex += '\\' + ch
    } else {
      regex += ch
    }
  }
  regex += '$'

  const compiled = new RegExp(regex)
  const matcher = {
    pattern,
    regex: compiled,
    anchorsAnyDepth: false,
    dirStyle,
    test: (relPosix) => compiled.test(relPosix),
  }
  PATTERN_CACHE.set(pattern, matcher)
  return matcher
}

function matcherFor(patterns) {
  return patterns.map((pattern) => makeMatcher(pattern))
}

/** True when a home-relative POSIX path matches any pattern. */
export function matchesAny(relPath, patterns) {
  const matchers = matcherFor(patterns)
  const normalized = String(relPath).split(path.sep).join('/')
  for (const matcher of matchers) {
    if (matcher.test(normalized)) return true
  }
  return false
}

export function matchesMatcher(relPath, matcher) {
  const normalized = String(relPath).split(path.sep).join('/')
  return matcher.test(normalized)
}

/** Validate that a home-relative path stays inside home. */
function isSafeRel(rel) {
  if (typeof rel !== 'string' || rel === '') return false
  if (rel.startsWith('/') || rel.startsWith('\\') || rel.startsWith('.')) return false
  return true
}

/**
 * Collect files to back up.
 *
 * roots: [{scope, root, relPrefix, include, ...}] as produced by
 * computeBackupRoots. excludePatterns: home-relative glob patterns.
 * base: absolute home directory used to compute home-relative paths.
 *
 * Returns [{scope, abs, rel}] where rel is home-relative POSIX, sorted by rel,
 * deduplicated (first match wins). Missing roots and unreadable directories
   are skipped silently.
 */
export function collectFiles(roots, excludePatterns = [], base = resolveDshHome(), includePatterns = []) {
  const defaultMatchers = matcherFor(DEFAULT_EXCLUDES)
  const hardMatchers = matcherFor(HARD_DENY)
  const userMatchers = matcherFor(excludePatterns)
  const explicitIncludeMatchers = includePatterns.length ? matcherFor(includePatterns) : null

  function excluded(relPosix) {
    for (const m of defaultMatchers) if (m.test(relPosix)) return true
    for (const m of hardMatchers) if (m.test(relPosix)) return true
    for (const m of userMatchers) if (m.test(relPosix)) return true
    return false
  }

  const result = []
  const seen = new Set()

  for (const root of roots) {
    try {
      if (!fs.existsSync(root.root)) continue
      // Include semantics: explicit includePatterns override per-scope includes when non-empty.
      const rootIncludeMatchers = explicitIncludeMatchers || matcherFor(root.include || [])
      collectDirectory(root.root, root.root, base, root.scope, rootIncludeMatchers, !!explicitIncludeMatchers, seen, excluded, result)
    } catch {
      // Unreadable root: skip silently.
      continue
    }
  }

  result.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0))
  return result
}

function collectDirectory(abs, rootAbs, base, scope, includeMatchers, explicitIncludes, seen, excluded, result) {
  let entries
  try { entries = fs.readdirSync(abs, { withFileTypes: true }) } catch { return }
  for (const entry of entries) {
    const absChild = path.join(abs, entry.name)
    // Never follow symlinks — a symlinked directory could escape home.
    if (entry.isSymbolicLink()) continue
    // relHome is relative to ~/.dsh (the archive root); rootRel is relative to
    // the scope root (what per-scope include globs are written against).
    const relHome = path.relative(base, absChild).split(path.sep).join('/')
    if (!isSafeRel(relHome)) continue
    if (excluded(relHome)) continue
    if (entry.isDirectory()) {
      collectDirectory(absChild, rootAbs, base, scope, includeMatchers, explicitIncludes, seen, excluded, result)
      continue
    }
    if (!entry.isFile()) continue
    if (seen.has(relHome)) continue
    const rootRel = path.relative(rootAbs, absChild).split(path.sep).join('/')
    // Include when any include matcher matches the root-relative path. '**' matches all.
    // User-written explicit includePatterns may also be written home-relative.
    let included = false
    for (const m of includeMatchers) {
      if (m.pattern === '**' || m.test(rootRel) || (explicitIncludes && m.test(relHome))) { included = true; break }
    }
    if (!included) continue
    seen.add(relHome)
    const stat = fs.statSync(absChild, { throwIfNoEntry: false })
    result.push({ scope, abs: absChild, rel: relHome, size: stat && stat.isFile() ? stat.size : 0 })
  }
}

/** Scope hash for deduping identical scope sets across runs. */
export function scopeHash(scopes) {
  if (!Array.isArray(scopes)) return 'none'
  const order = SCOPE_KEYS.filter((key) => scopes.includes(key))
  return Buffer.from(order.join(',')).toString('hex')
}
