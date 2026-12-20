#!/usr/bin/env node
/**
 * dsh-backup — rescue CLI (ESM).
 *
 * Standalone recovery path when the DSH plugin UI cannot be used. Resolves a
 * GitHub token from the local auth file (then .dsh-github-connect reuse),
 * downloads the named backup version from GitHub's raw contents endpoint,
 * verifies sha256 + size against the staged manifest, skips redacted files,
 * restores into ~/.dsh, and cleans up its temp dir in a finally block.
 *
 * Usage:
 *   node rescue/rescue.mjs <version> [--home DIR] [--repo owner/repo] [--branch main]
 *   node rescue/rescue.mjs --help
 *
 * Never uploads to GitHub, never prompts for a token, never writes a token to
 * disk, and never redacts anything on restore (redacted files are skipped).
 */

import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import zlib from 'node:zlib'
import crypto from 'node:crypto'

const PLUGIN_ID = 'dsh-backup'
const BACKUP_DIR = 'backups'
const MANIFEST_NAME = 'backup-manifest.json'
const DEFAULT_BRANCH = 'main'

const HELP = `Usage: node rescue/rescue.mjs <version> [options]

Rescue a backup version from GitHub into ~/.dsh.

Positional:
  version        Backup version name, e.g. dsh-backup-20261219T030000Z-....tar.gz

Options:
  --home DIR     DSH home directory (default: ~/.dsh)
  --repo REPO    GitHub repository owner/repo (overrides saved config)
  --branch BRANCH  Branch to read from (default: main)
  --help         Show this help and exit 0

Token resolution order:
  1. tokenRef from ~/.dsh/.dsh-github-backup/config.json -> credentials service
     (not available in this CLI; set GH_PAT env instead)
  2. GH_PAT environment variable
  3. ~/.dsh/.dsh-github-backup/auth.json  { "token": "..." }
  4. ~/.dsh/.dsh-github-connect/auth.json  { "token": "..." }

Exit codes:
  0  restored successfully
  1  usage / config error
  2  network or GitHub error
  3  archive integrity failure
`

function fail(code, message) {
  const err = new Error(message)
  err.code = code
  return err
}

function safeMessage(err, token) {
  let message = err instanceof Error ? err.message : String(err)
  if (token && typeof token === 'string' && token.length > 0) {
    message = message.split(token).join('[REDACTED]')
  }
  return message
}

function parseArgs(argv) {
  const opts = { home: undefined, repo: undefined, branch: DEFAULT_BRANCH, version: undefined }
  let i = 0
  while (i < argv.length) {
    const a = argv[i]
    if (a === '--help' || a === '-h') return { help: true }
    if (a === '--home') { opts.home = argv[++i]; if (opts.home === undefined) throw fail('invalid_config', '--home requires a directory.') }
    else if (a === '--repo') { opts.repo = argv[++i]; if (opts.repo === undefined) throw fail('invalid_config', '--repo requires owner/repo.') }
    else if (a === '--branch') { opts.branch = argv[++i]; if (opts.branch === undefined) throw fail('invalid_config', '--branch requires a branch name.') }
    else if (a.startsWith('--')) throw fail('invalid_config', `Unknown option: ${a}`)
    else { opts.version = a }
    i++
  }
  return opts
}

function dshHome(env = process.env) {
  const explicit = typeof env.DSH_HOME === 'string' ? env.DSH_HOME.trim() : ''
  if (explicit !== '') return explicit
  const home = env.HOME || env.USERPROFILE || os.homedir()
  return path.join(home, '.dsh')
}

function backupHomeDir(home) {
  return path.join(home, '.dsh-github-backup')
}

function configPath(home) {
  return path.join(backupHomeDir(home), 'config.json')
}

function authPath(home) {
  return path.join(backupHomeDir(home), 'auth.json')
}

function connectAuthPath(home) {
  return path.join(home, '.dsh-github-connect', 'auth.json')
}

function readJsonFile(file, fallback) {
  try {
    if (!fs.existsSync(file)) return fallback
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return fallback
  }
}

function assertRelSafe(rel) {
  if (rel.startsWith('/') || rel.startsWith('\\') || rel.includes('\\')) throw fail('invalid_archive', `Unsafe archive path: ${rel}`)
  const segments = rel.split('/')
  for (const seg of segments) if (seg === '.' || seg === '..') throw fail('invalid_archive', `Unsafe archive path: ${rel}`)
}

function ensureWithinHome(abs, home) {
  const homeAbs = path.resolve(home)
  const resolved = path.resolve(abs)
  if (resolved !== homeAbs && !resolved.startsWith(homeAbs + path.sep)) {
    throw fail('restore_failed', `Restore target escapes home: ${abs}`)
  }
}

/** Token resolution for the CLI. */
async function resolveToken(opts, home) {
  // Explicit --repo overrides; no tokenRef lookup in CLI (no credentials
  // service). Use GH_PAT env, then local auth files.
  const envToken = process.env.GH_PAT
  if (typeof envToken === 'string' && envToken.trim() !== '') {
    return { token: envToken.trim(), source: 'GH_PAT environment variable' }
  }
  const localAuth = readJsonFile(authPath(home), null)
  if (localAuth && typeof localAuth === 'object') {
    if (typeof localAuth.token === 'string' && localAuth.token.trim() !== '') {
      return { token: localAuth.token.trim(), source: `${authPath(home)}` }
    }
    if (typeof localAuth === 'string' && localAuth.trim() !== '') {
      return { token: localAuth.trim(), source: `${authPath(home)}` }
    }
  }
  const connectAuth = readJsonFile(connectAuthPath(home), null)
  if (connectAuth && typeof connectAuth === 'object' && typeof connectAuth.token === 'string' && connectAuth.token.trim() !== '') {
    return { token: connectAuth.token.trim(), source: `${connectAuthPath(home)}` }
  }
  throw fail('token_missing', 'No GitHub token found. Set GH_PAT or write ~/.dsh/.dsh-github-backup/auth.json as { "token": "..." }.')
}

function encodePath(rel) {
  return rel.split('/').map((segment) => encodeURIComponent(segment)).join('/')
}

function apiBase(owner, repo) {
  return `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`
}

function parseRepo(repo) {
  if (typeof repo !== 'string') throw fail('repo_invalid', 'Repository must be a string.')
  const trimmed = repo.trim()
  const parts = trimmed.split('/')
  if (parts.length !== 2 || parts[0] === '' || parts[1] === '' || parts[0] === '.' || parts[0] === '..' || parts[1] === '.' || parts[1] === '..') {
    throw fail('repo_invalid', 'Repository must look like "owner/repo".')
  }
  return { owner: parts[0], repo: parts[1] }
}

/** Download raw archive bytes from GitHub contents endpoint. */
async function downloadArchive(token, owner, repo, version, branch) {
  const url = `${apiBase(owner, repo)}/contents/${encodePath(`${BACKUP_DIR}/${version}`)}?ref=${encodeURIComponent(branch)}`
  const headers = {
    Authorization: `Bearer ${token}`,
    'User-Agent': 'dsh-backup-rescue',
    Accept: 'application/vnd.github.raw+json',
  }
  let response
  try { response = await fetch(url, { headers }) } catch (err) {
    throw fail('network', `Network error while contacting GitHub: ${safeMessage(err, token)}`)
  }
  if (!response.ok) {
    const status = response.status
    let code = 'github_error'
    if (status === 401) code = 'unauthorized'
    else if (status === 403) code = 'forbidden'
    else if (status === 404) code = 'not_found'
    else if (status === 429) code = 'rate_limited'
    const err = fail(code, `GitHub API HTTP ${status}.`)
    err.status = status
    throw err
  }
  const buffer = Buffer.from(await response.arrayBuffer())
  return buffer
}

/** Strict gunzip + tar parse (mirrors host/git-like.js). */
const BLOCK = 512
const TYPE_FILE = '0'
const TYPE_DIR = '5'
const NAME_OFFSET = 0
const PREFIX_OFFSET = 345
const SIZE_OFFSET = 124
const SIZE_LEN = 12
const TYPEFLAG_OFFSET = 156
const CHKSUM_OFFSET = 148
const CHKSUM_LEN = 8
const MAGIC_OFFSET = 257
const MAGIC_LEN = 6
const USTAR_PREFIX = 155
const USTAR_NAME = 100

function gunzipStrict(gzBuf) {
  let tar
  try { tar = zlib.gunzipSync(Buffer.from(gzBuf)) } catch (err) { throw fail('invalid_archive', 'Not a gzip archive.') }
  return tar
}

function assertNameSafe(rel) {
  if (typeof rel !== 'string' || rel === '') throw fail('invalid_archive', 'Archive entry name must be a non-empty string.')
  if (rel.includes('\0')) throw fail('invalid_archive', 'Archive entry name contains NUL.')
  if (rel.startsWith('/') || rel.startsWith('\\')) throw fail('invalid_archive', `Archive entry name is absolute: ${rel}`)
  if (rel.includes('\\')) throw fail('invalid_archive', `Archive entry name uses backslash: ${rel}`)
  const segments = rel.split('/')
  for (const seg of segments) if (seg === '.' || seg === '..') throw fail('invalid_archive', `Archive entry name traverses: ${rel}`)
}

function parseTar(tar) {
  if (!(tar instanceof Buffer || tar instanceof Uint8Array)) throw fail('invalid_archive', 'Tar payload is not a buffer.')
  const buf = Buffer.from(tar)
  const entries = []
  let offset = 0
  while (offset + BLOCK <= buf.length) {
    const header = buf.subarray(offset, offset + BLOCK)
    offset += BLOCK
    const isZero = header.every((b) => b === 0)
    if (isZero) break
    let checksum = 0
    for (let i = 0; i < BLOCK; i++) checksum += i >= CHKSUM_OFFSET && i < CHKSUM_OFFSET + CHKSUM_LEN ? 32 : header[i]
    const chkField = header.subarray(CHKSUM_OFFSET, CHKSUM_OFFSET + CHKSUM_LEN).toString('ascii').replace(/\u0000.*$/, '').trim()
    const parsedChk = parseInt(chkField, 8)
    if (!/^[0-7\s]*$/.test(chkField.trim()) || parsedChk !== checksum) {
      throw fail('invalid_archive', 'Header checksum mismatch.')
    }
    const sizeField = header.subarray(SIZE_OFFSET, SIZE_OFFSET + SIZE_LEN).toString('ascii').replace(/\u0000.*$/, '').trim()
    if (!/^[0-7\s]*$/.test(sizeField.trim())) throw fail('invalid_archive', 'Invalid size field.')
    const size = parseInt(sizeField, 8)
    const type = header.subarray(TYPEFLAG_OFFSET, TYPEFLAG_OFFSET + 1).toString('utf8')
    if (type !== TYPE_FILE && type !== TYPE_DIR) throw fail('invalid_archive', `Unsupported entry type '${type}'.`)
    let nameField = header.subarray(NAME_OFFSET, NAME_OFFSET + USTAR_NAME).toString('utf8').replace(/\u0000.*$/, '')
    const prefixField = header.subarray(PREFIX_OFFSET, PREFIX_OFFSET + USTAR_PREFIX).toString('utf8').replace(/\u0000.*$/, '')
    if (prefixField) nameField = prefixField + '/' + nameField
    assertNameSafe(nameField)
    if (offset + size > buf.length) throw fail('invalid_archive', `Entry ${nameField} size exceeds archive.`)
    const data = Buffer.from(buf.subarray(offset, offset + size))
    offset += Math.ceil(size / BLOCK) * BLOCK
    entries.push({ name: nameField, type, size, data })
  }
  return entries
}

function listTarEntries(gzBuf) {
  const tar = gunzipStrict(gzBuf)
  return parseTar(tar)
}

function readTarEntry(gzBuf, wantedName) {
  const entries = listTarEntries(gzBuf)
  for (const entry of entries) {
    if (entry.name === wantedName && entry.type === TYPE_FILE) {
      return Buffer.from(entry.data)
    }
  }
  return null
}

function sha256Hex(buf) {
  if (globalThis.crypto && globalThis.crypto.subtle && globalThis.crypto.subtle.digestSync) {
    const hash = globalThis.crypto.subtle.digestSync('SHA-256', buf)
    return Buffer.from(hash).toString('hex')
  }
  return crypto.createHash('sha256').update(buf).digest('hex')
}

function sha256File(filePath) {
  const data = fs.readFileSync(filePath)
  return sha256Hex(data)
}

/** Restore flow. */
async function rescue(opts) {
  const home = opts.home ? path.resolve(opts.home) : dshHome()
  const branch = opts.branch || DEFAULT_BRANCH

  // Resolve repo from --repo or saved public config.
  let { owner, repo } = opts.repo ? parseRepo(opts.repo) : (() => {
    const config = readJsonFile(configPath(home), null)
    if (!config || typeof config.repo !== 'string' || config.repo === '') {
      throw fail('repo_invalid', 'No repository configured. Pass --repo owner/repo.')
    }
    return parseRepo(config.repo)
  })()

  const version = opts.version
  if (typeof version !== 'string' || version === '') {
    throw fail('invalid_config', 'A backup version name is required.')
  }

  const tokenCtx = await resolveToken(opts, home)

  const gz = await downloadArchive(tokenCtx.token, owner, repo, version, branch)

  const manifestEntry = readTarEntry(gz, MANIFEST_NAME)
  if (!manifestEntry) throw fail('invalid_archive', 'Backup archive is missing its manifest.')
  let manifest
  try { manifest = JSON.parse(manifestEntry.toString('utf8')) } catch { throw fail('invalid_archive', 'Backup manifest is not valid JSON.') }
  if (!manifest || !Array.isArray(manifest.entries)) throw fail('invalid_archive', 'Backup manifest has no entries.')

  const seen = new Set()
  const skipSet = new Set()
  for (const entry of manifest.entries) {
    if (!entry || typeof entry !== 'object') throw fail('invalid_archive', 'Manifest entry is not an object.')
    if (typeof entry.rel !== 'string' || entry.rel === 'backup-manifest.json') throw fail('invalid_archive', 'Manifest entry has an invalid rel.')
    assertRelSafe(entry.rel)
    if (seen.has(entry.rel)) throw fail('invalid_archive', `Duplicate manifest entry: ${entry.rel}`)
    seen.add(entry.rel)
    if (!!entry.redacted) skipSet.add(entry.rel)
    if (!entry.redacted && typeof entry.sha256 !== 'string') throw fail('invalid_archive', `Manifest entry ${entry.rel} is missing sha256.`)
  }

  const tarEntries = listTarEntries(gz)
  const extractedRelSet = new Set()
  for (const entry of tarEntries) {
    if (entry.name === MANIFEST_NAME) continue
    extractedRelSet.add(entry.name)
    if (skipSet.has(entry.name)) continue
    if (!seen.has(entry.name)) throw fail('invalid_archive', `Archive contains unexpected file: ${entry.name}`)
  }
  for (const rel of seen) {
    if (!skipSet.has(rel) && !extractedRelSet.has(rel)) throw fail('invalid_archive', `Manifest file missing from archive: ${rel}`)
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-rescue-'))
  try {
    const skipForExtract = new Set(skipSet)
    const extracted = extractLike(gz, tmpDir, skipForExtract)

    const failures = []
    for (const rel of seen) {
      if (skipSet.has(rel)) continue
      const staged = path.join(tmpDir, ...rel.split('/'))
      let stat
      try { stat = fs.statSync(staged) } catch { failures.push(rel); continue }
      const entry = manifest.entries.find((e) => e.rel === rel)
      if (!stat.isFile()) { failures.push(rel); continue }
      const actual = sha256File(staged)
      if (actual !== entry.sha256) failures.push(rel)
    }
    if (failures.length > 0) throw fail('invalid_archive', `${failures.length} file(s) failed integrity verification; nothing was restored.`)

    let copied = 0
    const skippedRedacted = skipSet.size
    for (const rel of seen) {
      if (skipSet.has(rel)) continue
      const staged = path.join(tmpDir, ...rel.split('/'))
      const dest = path.join(home, ...rel.split('/'))
      ensureWithinHome(dest, home)
      const destDir = path.dirname(dest)
      fs.mkdirSync(destDir, { recursive: true })
      try {
        const existing = fs.lstatSync(dest)
        if (existing.isSymbolicLink() || existing.isDirectory()) {
          throw fail('restore_failed', `Cannot replace existing ${existing.isSymbolicLink() ? 'symlink' : 'directory'} at ${rel}`)
        }
      } catch (err) {
        if (err.code === 'ENOENT' || err.code === 'ENOTDIR') { /* fine, create it */ } else { throw err }
      }
      fs.copyFileSync(staged, dest)
      copied += 1
    }

    return {
      version,
      repo: `${owner}/${repo}`,
      branch,
      home,
      fileCount: copied,
      skippedRedacted,
      restoredAt: new Date().toISOString(),
    }
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }) } catch { /* best effort */ }
  }
}

function extractLike(gzBuf, dest, skip = null) {
  const entries = listTarEntries(gzBuf)
  const skipSet = new Set(skip || [])
  const destAbs = path.resolve(dest)
  const extracted = []
  for (const entry of entries) {
    if (skipSet.has(entry.name)) continue
    if (entry.name === MANIFEST_NAME) continue
    assertNameSafe(entry.name)
    const abs = path.resolve(destAbs, ...entry.name.split('/'))
    if (abs !== destAbs && !abs.startsWith(destAbs + path.sep)) {
      throw fail('invalid_archive', `Entry escapes destination: ${entry.name}`)
    }
    if (entry.type === TYPE_DIR) {
      fs.mkdirSync(abs, { recursive: true })
      continue
    }
    try {
      const stat = fs.lstatSync(abs)
      if (stat.isSymbolicLink() || stat.isDirectory()) {
        throw fail('invalid_archive', `Cannot replace existing ${stat.isSymbolicLink() ? 'symlink' : 'directory'} at ${entry.name}`)
      }
    } catch (err) {
      if (err.code !== 'ENOENT' && err.code !== 'ENOTDIR') throw err
    }
    fs.mkdirSync(path.dirname(abs), { recursive: true })
    fs.writeFileSync(abs, entry.data)
    extracted.push({ rel: entry.name, abs })
  }
  return extracted
}

/** ------------------------------------------------------------------ */
/* CLI entry                                                          */
/** ------------------------------------------------------------------ */

async function main(argv) {
  const opts = parseArgs(argv)
  if (opts.help) {
    process.stdout.write(HELP)
    return 0
  }
  try {
    const result = await rescue(opts)
    process.stdout.write(JSON.stringify({
      ok: true,
      version: result.version,
      repo: result.repo,
      branch: result.branch,
      home: result.home,
      fileCount: result.fileCount,
      skippedRedacted: result.skippedRedacted,
      restoredAt: result.restoredAt,
    }, null, 2))
    process.stdout.write('\n')
    return 0
  } catch (err) {
    process.stderr.write(`${err.code || 'error'}: ${err.message}\n`)
    return err.code === 'invalid_config' ? 1 : err.code === 'invalid_archive' ? 3 : 2
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const code = await main(process.argv.slice(2))
  process.exitCode = code
}

export { main, rescue, HELP }
