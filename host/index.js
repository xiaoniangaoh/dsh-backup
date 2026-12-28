/**
 * dsh-backup — Host half.
 *
 * Registers a Typert remote service (`dshBackup`) exposing backup /
 * listVersions / restore / state / schedule / setConfig. Computes backup
 * scopes, packages with git-like.js, uploads/downloads via the GitHub REST
 * API, runs a cron scheduler while DSH is running, and persists only
 * non-secret config to ~/.dsh/.dsh-github-backup/config.json.
 *
 * Tokens are never stored in the plugin config and never packed. On success
 * methods return raw payloads; on failure they throw typed Errors with a
 * `.code`, which the gateway turns into `{ok:false,error:{code,message}}`.
 */

import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'

import { normalizeConfig, publicConfig, isValidRepo, ConfigError, PUBLIC_CONFIG_FIELDS } from './config.js'
import { computeBackupRoots, collectFiles, scopeHash } from './scope.js'
import { createTarGz, sha256Hex, sha256File, readTarEntry, listTarEntries, extractTarGz } from './git-like.js'
import { CronScheduler, parseCron } from './scheduler.js'
import { redactText } from './redact.js'
import { createGithubBackend } from './backends/github.js'
import { createBackend } from './backends/index.js'
import { exportArchive } from './backends/archive-export.js'
import { createProgressReporter, progressSnapshotToJson } from './backends/upload-progress.js'

const PLUGIN_ID = 'dsh-backup'
const REMOTE_SERVICE = 'dshBackup'
const REMOTE_NAMESPACE = 'dshBackup'
const BACKUP_DIR = 'backups'
const MANIFEST_NAME = 'backup-manifest.json'

const CONFIG_FILENAME = 'config.json'
const HISTORY_MAX_VERSIONS = 200

// Gateway-injected fetch is not available here; callers pass fetchImpl.
const globalFetch = typeof fetch === 'function' ? fetch : undefined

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

/** ------------------------------------------------------------------ */
/* Filesystem helpers                                                 */
/** ------------------------------------------------------------------ */

function dshHome(env = process.env) {
  // DSH_HOME already *is* the DSH data root (e.g. ~/.dsh); only fall back to
  // ~/.dsh when it is not set.
  const explicit = typeof env.DSH_HOME === 'string' ? env.DSH_HOME.trim() : ''
  if (explicit !== '') return explicit
  const home = env.HOME || env.USERPROFILE || os.homedir()
  return path.join(home, '.dsh')
}

function backupHomeDir(home) {
  return path.join(home, '.dsh-github-backup')
}

function authPath(home) {
  return path.join(backupHomeDir(home), 'auth.json')
}

function connectAuthPath(home) {
  return path.join(home, '.dsh-github-connect', 'auth.json')
}

function configPath(home) {
  return path.join(backupHomeDir(home), CONFIG_FILENAME)
}

function historyPath(home) {
  return path.join(backupHomeDir(home), 'history.json')
}

function readJsonFile(file, fallback) {
  try {
    if (!fs.existsSync(file)) return fallback
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return fallback
  }
}

function writeJsonFile(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify(value, null, 2), 'utf8')
}

/** ------------------------------------------------------------------ */
/* Credentials                                                        */
/** ------------------------------------------------------------------ */

function resolveTokenRef(reference) {
  // Environment-variable style names only, e.g. GH_PAT.
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(reference) && reference.length <= 128
}

async function resolveToken(ctx, config, env = process.env, homeOverride) {
  const tokenRef = String(config.tokenRef || '').trim()

  if (tokenRef !== '') {
    if (!resolveTokenRef(tokenRef)) {
      throw fail('token_missing', `Invalid credential reference: ${tokenRef}. Use an environment-variable style name such as GH_PAT.`)
    }
    const credentials = ctx && typeof ctx.get === 'function' ? ctx.get('credentials') : undefined
    if (!credentials || typeof credentials.resolve !== 'function') {
      throw fail('token_missing', `Credential reference "${tokenRef}" is configured but no credentials service is available.`)
    }
    let resolved
    try { resolved = await credentials.resolve(tokenRef) } catch (err) {
      throw fail('token_missing', `Credential reference "${tokenRef}" could not be resolved: ${safeMessage(err, undefined)}`)
    }
    if (resolved && resolved.value && typeof resolved.value === 'string' && resolved.value.trim() !== '') {
      return { token: resolved.value.trim(), source: 'credentials' }
    }
    throw fail('token_missing', `Credential reference "${tokenRef}" is not configured. Set it in the credentials manager or clear tokenRef to fall back to local auth.`)
  }

  // No explicit reference: local auth file, then dsh-github-connect reuse.
  // The auth files follow the service's resolved DSH home (options.home) when
  // given, so an injected home never reads the real user's credential files.
  const authHome = typeof homeOverride === 'string' && homeOverride !== '' ? homeOverride : dshHome(env)
  const localAuth = readJsonFile(authPath(authHome), null)
  let token
  if (localAuth && typeof localAuth === 'object') {
    if (typeof localAuth.token === 'string' && localAuth.token.trim() !== '') token = localAuth.token.trim()
    else if (typeof localAuth === 'string' && localAuth.trim() !== '') token = localAuth.trim()
  }
  if (token) return { token, source: 'local auth file' }

  const connectAuth = readJsonFile(connectAuthPath(authHome), null)
  if (connectAuth && typeof connectAuth === 'object' && typeof connectAuth.token === 'string' && connectAuth.token.trim() !== '') {
    return { token: connectAuth.token.trim(), source: 'dsh-github-connect' }
  }

  throw fail('token_missing', 'No GitHub token found. Set tokenRef to a credentials reference, or write a token to ~/.dsh/.dsh-github-backup/auth.json as { "token": "..." }.')
}

/**
 * Secret fields per optional backend and the backendConfig reference field
 * that supplies each one. backendConfig only stores the reference *name*;
 * the value is resolved through the DSH credentials service at use time and
 * never written back to config or returned by state().
 */
const BACKEND_CREDENTIAL_FIELDS = Object.freeze({
  webdav: { password: 'passwordRef' },
  s3: { accessKeyId: 'accessKeyIdRef', secretAccessKey: 'secretAccessKeyRef' },
  onedrive: { token: 'tokenRef' },
  openlist: { token: 'tokenRef' },
})

async function resolveCredentialValue(ctx, refName, fieldLabel) {
  const credentials = ctx && typeof ctx.get === 'function' ? ctx.get('credentials') : undefined
  if (!credentials || typeof credentials.resolve !== 'function') {
    throw fail('token_missing', `Credential reference "${refName}" is configured but no credentials service is available.`)
  }
  let resolved
  try { resolved = await credentials.resolve(refName) } catch (err) {
    throw fail('token_missing', `Credential reference "${refName}" could not be resolved: ${safeMessage(err, undefined)}`)
  }
  const value = resolved && typeof resolved === 'object' ? resolved.value : resolved
  if (typeof value !== 'string' || value.trim() === '') {
    throw fail('token_missing', `Credential reference "${refName}" (${fieldLabel}) is not configured. Set it in the credentials manager.`)
  }
  return value.trim()
}

/**
 * Resolve the secret fields of a backend's config from credential references
 * (backendConfig.<field>Ref) before constructing the backend.
 */
async function resolveBackendSecrets(ctx, backendId, backendConfig) {
  const mapping = BACKEND_CREDENTIAL_FIELDS[backendId]
  if (!mapping) return backendConfig
  const out = { ...(backendConfig || {}) }
  for (const [field, refField] of Object.entries(mapping)) {
    if (out[field] !== undefined && out[field] !== '') continue
    const ref = out[refField]
    if (ref === undefined || ref === null || ref === '') continue
    if (typeof ref !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(ref.trim())) {
      throw fail('invalid_config', `backendConfig.${refField} must be a credential reference name such as ${refField.toUpperCase()}.`)
    }
    out[field] = await resolveCredentialValue(ctx, ref.trim(), field)
  }
  return out
}

/** ------------------------------------------------------------------ */
/* History                                                            */
/** ------------------------------------------------------------------ */

function loadHistory(home) {
  return readJsonFile(historyPath(home), { versions: [], lastBackup: null, lastRestore: null })
}

function saveHistory(home, history) {
  writeJsonFile(historyPath(home), history)
}

/** ------------------------------------------------------------------ */
/* Service                                                            */
/** ------------------------------------------------------------------ */

export class GithubBackupService {
  constructor(ctx, config, options = {}) {
    this.ctx = ctx
    this.config = normalizeConfig(config || {})
    this.fetchImpl = options.fetchImpl || globalFetch
    this.home = options.home || dshHome()
    this.now = options.now || (() => new Date())
    this.statusInfo = {
      status: 'idle',
      lastBackup: null,
      lastRestore: null,
      lastError: null,
    }
    this.busy = false
    this.configEditor = null
    this.scheduler = null
    this._disposed = false
    this.progress = null
  }

  dispose() {
    this._disposed = true
    this.stopScheduler()
  }

  attachConfigEditor(editor) {
    this.configEditor = editor
  }

  /**
   * Find this plugin's config row. DSH 0.4 ConfigEditor exposes the active
   * loader entries through entries(); older releases expose configuration()
   * rows. Support both so the settings form keeps working across upgrades.
   */
  findEntry() {
    const editor = this.configEditor
    if (!editor) return null
    let entries
    if (typeof editor.entries === 'function') {
      try { entries = editor.entries() } catch { return null }
    } else if (typeof editor.configuration === 'function') {
      let rows
      try { rows = editor.configuration() } catch { return null }
      if (!Array.isArray(rows)) return null
      entries = rows.map((row) => row && row.entry).filter(Boolean)
    } else {
      return null
    }
    if (!Array.isArray(entries)) return null
    for (const entry of entries) {
      if (!entry) continue
      const id = String(entry.id || (entry.options && entry.options.id) || '')
      const name = String(entry.options && entry.options.name || '')
      if (id === PLUGIN_ID || name === PLUGIN_ID || id.includes(PLUGIN_ID)) return entry
    }
    return null
  }

  /** ------------------------------------------------------------------ */
  /* Remote methods                                                     */
  /** ------------------------------------------------------------------ */

  async backup() {
    if (this.busy) throw fail('busy', 'Another backup or restore is already running.')
    this.busy = true
    this.statusInfo.status = 'backingUp'
    this.statusInfo.lastError = null
    try {
      const result = await runBackup(this.ctx, this.config, {
        fetchImpl: this.fetchImpl,
        home: this.home,
        now: this.now,
        onProgress: (snapshot) => {
          this.progress = progressSnapshotToJson(snapshot)
        },
      })
      this.progress = progressSnapshotToJson({ ...this.progress, phase: 'done', percent: 100, uploadedBytes: this.progress && this.progress.uploadTotalBytes })
      this.statusInfo.status = 'idle'
      this.statusInfo.lastBackup = result
      this.statusInfo.lastError = null
      appendHistory(this.home, 'lastBackup', result)
      return result
    } catch (err) {
      this.progress = progressSnapshotToJson({ phase: 'failed', percent: 0, message: safeMessage(err, undefined) })
      this.statusInfo.status = 'failed'
      this.statusInfo.lastError = safeMessage(err, undefined)
      throw err
    } finally {
      this.busy = false
    }
  }

  async listVersions() {
    const { backend } = await createBackendForConfig(this.ctx, this.config, { fetchImpl: this.fetchImpl, home: this.home })
    if (!backend.capabilities || !backend.capabilities.list) {
      // Backends without a version list (archive export) simply report none,
      // so the settings page never shows an error just for calling this.
      return { versions: [] }
    }
    const versions = await backend.list()
    return { versions }
  }

  async restore(version) {
    if (version && typeof version === 'object') version = version.version
    if (typeof version !== 'string' || version === '') {
      throw fail('invalid_config', 'A backup version name is required for restore.')
    }
    if (this.busy) throw fail('busy', 'Another backup or restore is already running.')
    this.busy = true
    this.statusInfo.status = 'restoring'
    this.statusInfo.lastError = null
    try {
      const result = await runRestore(this.ctx, this.config, version, {
        fetchImpl: this.fetchImpl,
        home: this.home,
        now: this.now,
      })
      this.statusInfo.status = 'idle'
      this.statusInfo.lastRestore = result
      this.statusInfo.lastError = null
      appendHistory(this.home, 'lastRestore', result)
      return result
    } catch (err) {
      this.statusInfo.status = 'failed'
      this.statusInfo.lastError = safeMessage(err, undefined)
      throw err
    } finally {
      this.busy = false
    }
  }

  state() {
    const schedulerInfo = this.scheduler
      ? { enabled: this.scheduler.isEnabled(), nextRun: this.scheduler.getNextRun(), schedule: this.config.schedule || '' }
      : { enabled: false, nextRun: null, schedule: this.config.schedule || '' }
    return {
      status: this.statusInfo.status,
      lastBackup: this.statusInfo.lastBackup,
      lastRestore: this.statusInfo.lastRestore,
      lastError: this.statusInfo.lastError,
      config: publicConfig(this.config),
      scheduler: schedulerInfo,
      progress: this.progress || null,
    }
  }

  async schedule(action) {
    if (action && typeof action === 'object') action = action.action
    if (action === undefined || action === null || action === 'status') {
      return {
        enabled: this.scheduler ? this.scheduler.isEnabled() : false,
        schedule: this.config.schedule || '',
        nextRun: this.scheduler ? this.scheduler.getNextRun() : null,
      }
    }
    if (action === 'enable') {
      if (!this.config.schedule) throw fail('invalid_config', 'No schedule is configured. Set a cron expression first.')
      this.startScheduler()
      return {
        enabled: true,
        schedule: this.config.schedule,
        nextRun: this.scheduler ? this.scheduler.getNextRun() : null,
      }
    }
    if (action === 'disable') {
      this.stopScheduler()
      return { enabled: false, schedule: this.config.schedule || '', nextRun: null }
    }
    throw fail('invalid_config', `Unknown schedule action: ${JSON.stringify(action)}. Use 'enable', 'disable', or 'status'.`)
  }

  async setConfig(patch) {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
      throw fail('invalid_config', 'Configuration patch must be an object.')
    }
    if (!this.configEditor) throw fail('config_unavailable', 'Configuration editor is not available.')
    const entry = this.findEntry()
    if (!entry) throw fail('config_unavailable', `Could not find the configuration row for ${PLUGIN_ID}.`)
    const filtered = {}
    for (const field of PUBLIC_CONFIG_FIELDS) {
      if (Object.hasOwn(patch, field)) filtered[field] = patch[field]
    }
    let candidate
    try { candidate = normalizeConfig({ ...this.config, ...filtered }) } catch (err) {
      throw fail('invalid_config', err instanceof Error ? err.message : String(err))
    }
    try {
      await this.configEditor.edit(entry, (current) => ({ ...current, ...candidate }))
    } catch (err) {
      throw fail('config_unavailable', `Failed to save configuration: ${safeMessage(err, undefined)}`)
    }
    this.config = candidate
    try { writeJsonFile(configPath(this.home), publicConfig(this.config)) } catch { /* best effort */ }
    this.restartScheduler()
    return { config: publicConfig(this.config) }
  }

  /** ------------------------------------------------------------------ */
  /* Scheduler                                                          */
  /** ------------------------------------------------------------------ */

  startScheduler() {
    this.stopScheduler()
    if (!this.config.schedule) return
    let parsed
    try { parsed = parseCron(this.config.schedule) } catch { return }
    if (!parsed) return
    this.scheduler = new CronScheduler(this.config.schedule, () => this.runScheduledBackup(), {
      now: this.now,
      unref: true,
    })
    try { this.scheduler.start() } catch { /* invalid schedule; leave disabled */ }
  }

  stopScheduler() {
    if (this.scheduler) { this.scheduler.stop(); this.scheduler = null }
  }

  restartScheduler() {
    this.stopScheduler()
    if (this.config.schedule) this.startScheduler()
  }

  async runScheduledBackup() {
    try {
      await this.backup()
    } catch (err) {
      // Never throw from a timer tick; record and continue.
      this.statusInfo.status = 'failed'
      this.statusInfo.lastError = safeMessage(err, undefined)
    }
  }
}

/** ------------------------------------------------------------------ */
/* Backup flow                                                        */
/** ------------------------------------------------------------------ */

async function runBackup(ctx, config, options = {}) {
  const normalized = normalizeConfig(config || {})
  if (!Array.isArray(normalized.scopes) || normalized.scopes.length === 0) {
    throw fail('invalid_config', 'No backup scopes selected. Select at least one of memory, config, plugins, settings.')
  }
  const backendId = normalized.backend || 'local'
  const home = options.home || dshHome()
  const roots = computeBackupRoots(normalized, home)
  const fetchImpl = options.fetchImpl || globalFetch
  const now = options.now || (() => new Date())

  const { backend, token } = await createBackendForConfig(ctx, normalized, { fetchImpl, home })

  const isCloud = backendId !== 'local' && backendId !== 'archive'
  const progress = createProgressReporter({
    onProgress: options.onProgress,
    now: now,
    backend: backendId,
    cloud: isCloud,
    filesTotal: 0,
    bytesTotal: 0,
  })
  progress.setTotals(0, 0)
  if (options.onProgress) progress.setPhase('starting')

  const files = collectFiles(roots.roots, normalized.excludePatterns, home, normalized.includePatterns)
  if (files.length === 0) {
    if (options.onProgress) progress.setPhase('failed', 'No files matched the selected scopes.')
    throw fail('nothing_to_backup', 'No files matched the selected scopes. Check the backup scopes / include patterns before backing up.')
  }
  if (options.onProgress) progress.setTotals(files.length, files.reduce((sum, file) => sum + (file.size || 0), 0))
  if (options.onProgress) progress.setPhase('collecting')
  let tempDir = null
  try {
    // Redaction pass: produce a safe on-disk copy for redacted text files.
    const packed = []
    for (const file of files) {
      if (options.onProgress) progress.setFiles(packed.length, packed.reduce((sum, item) => sum + (item.size || 0), 0))
      let abs = file.abs
      let redacted = false
      if (normalized.redactSecrets && /[\.](?:yml|yaml|json|txt|md|ini|conf|toml|cfg)$/i.test(file.rel)) {
        let raw
        try { raw = fs.readFileSync(file.abs, 'utf8') } catch { raw = undefined }
        if (raw !== undefined) {
          const redactedText = redactText(raw)
          if (redactedText !== raw) {
            if (!tempDir) tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-backup-redact-'))
            const safeName = file.rel.replace(/[^A-Za-z0-9._-]/g, '_')
            abs = path.join(tempDir, safeName)
            fs.mkdirSync(path.dirname(abs), { recursive: true })
            fs.writeFileSync(abs, redactedText, 'utf8')
            redacted = true
          }
        }
      }
      packed.push({ ...file, abs, redacted })
    }
    if (options.onProgress) progress.setFiles(packed.length, packed.reduce((sum, item) => sum + (item.size || 0), 0))
    if (options.onProgress) progress.setPhase('packing')
    const manifest = buildManifest(packed, normalized.scopes)
    if (options.onProgress) progress.setPhase('compressing')
    const manifestSha = sha256Hex(Buffer.from(JSON.stringify(manifest, null, 2), 'utf8'))
    const hashSuffix = manifestSha.slice(0, 12)
    const scopeSuffix = scopeHash(normalized.scopes)
    const iso = now().toISOString().replace(/[-:.]/g, '')
    const packageName = `dsh-backup-${iso}-${scopeSuffix}-${hashSuffix}.tar.gz`

    if (backendId === 'archive') {
      const bc = normalized.backendConfig || {}
      const outDir = typeof bc.archiveDir === 'string' && bc.archiveDir
        ? bc.archiveDir
        : typeof bc.localDir === 'string' && bc.localDir
          ? bc.localDir
          : path.join(backupHomeDir(home), 'exports')
      if (options.onProgress) progress.setPackageSize(0)
      const exported = await exportArchive(packed, normalized.scopes, path.join(outDir, packageName), manifest, {
        onProgress: (bytes, total) => {
          if (options.onProgress) progress.setPackageSize(total)
        },
      })
      if (options.onProgress) progress.done({ skipped: false })
      return {
        version: packageName,
        sha256: exported.packageSha,
        manifestSha,
        fileCount: exported.fileCount,
        totalSize: exported.totalSize,
        scopes: normalized.scopes,
        skipped: false,
        uploadedAt: now().toISOString(),
        exportedTo: exported.outputPath,
      }
    }

    const existing = await tryListVersions(backend)
    const latest = existing.length > 0 ? existing[0] : null

    let skipped = false
    let uploadedAt = latest ? (latest.updatedAt || null) : null
    let packageSha = null

    if (latest && latest.name === packageName) {
      skipped = true
      packageSha = latest.sha || null
      if (options.onProgress) progress.done({ skipped: true })
    } else {
      if (options.onProgress) progress.setPhase('compressing')
      const gz = await createTarGz(packed, manifest)
      packageSha = sha256Hex(gz)
      if (options.onProgress) progress.setPackageSize(gz.length)
      if (options.onProgress && backendId !== 'local') {
        progress.startUpload(gz.length)
        await backend.put(packageName, gz, (snapshot) => {
          if (!options.onProgress) return
          const bytes = typeof snapshot.bytesDone === 'number' ? snapshot.bytesDone : (snapshot.uploadedBytes || 0)
          if (options.onProgress) progress.chunk(bytes)
        })
        if (options.onProgress) progress.finishUpload(gz.length)
      } else {
        // Local writes are disk copies, not transfers: keep upload totals null
        // so the UI shows no speed/total for local backups.
        await backend.put(packageName, gz)
      }
      uploadedAt = now().toISOString()
    }

    // Retention cleanup.
    const warnings = []
    if (normalized.retention && normalized.retention > 0) {
      try {
        const all = await backend.list()
        const toDelete = all.slice(normalized.retention).filter((v) => v.name !== packageName)
        for (const victim of toDelete) {
          try { await backend.delete(victim.name) } catch (err) {
            warnings.push(`Retention cleanup failed for ${victim.name}: ${safeMessage(err, token)}`)
          }
        }
      } catch (err) {
        warnings.push(`Retention listing failed: ${safeMessage(err, token)}`)
      }
    }
    if (options.onProgress) progress.done({ skipped })

    return {
      version: packageName,
      sha256: packageSha,
      manifestSha,
      fileCount: packed.length,
      totalSize: manifest.totalSize,
      scopes: normalized.scopes,
      skipped,
      uploadedAt,
      ...(warnings.length > 0 ? { warnings } : {}),
    }
  } finally {
    if (tempDir) {
      try { fs.rmSync(tempDir, { recursive: true, force: true }) } catch { /* best effort */ }
    }
  }
}

function buildManifest(files, scopes) {
  const entries = files.map((file) => {
    let sha256 = file.sha256 || null
    if (!sha256 && file.abs) {
      try { sha256 = sha256File(file.abs) } catch { sha256 = null }
    }
    return {
      rel: file.rel,
      scope: file.scope,
      size: file.size || 0,
      sha256,
      redacted: !!file.redacted,
    }
  })
  const totalSize = entries.reduce((sum, e) => sum + (e.size || 0), 0)
  return {
    version: 1,
    createdAt: new Date().toISOString(),
    scopes: [...scopes],
    totalFiles: entries.length,
    totalSize,
    entries,
  }
}

async function tryListVersions(backend) {
  try { return await backend.list() } catch { return [] }
}

/**
 * Build the configured storage backend. GitHub upload stays an optional
 * target; every other backend comes from the shared factory.
 */
async function createBackendForConfig(ctx, config, options = {}) {
  const fetchImpl = options.fetchImpl || globalFetch
  const backendId = config.backend || 'local'
  if (backendId === 'github') {
    if (!config.repo) throw fail('repo_invalid', 'No repository configured. Set repo to "owner/private-repo".')
    const { owner, repo } = parseRepo(config.repo)
    const tokenCtx = await resolveToken(ctx, config, process.env, options.home)
    return {
      backend: createGithubBackend({ token: tokenCtx.token, owner, repo, branch: config.branch || 'main' }, { fetchImpl }),
      token: tokenCtx.token,
    }
  }
  const backendConfig = await resolveBackendSecrets(ctx, backendId, config.backendConfig)
  return { backend: createBackend({ ...config, backendConfig }, { fetchImpl, home: options.home }), token: undefined }
}

/** ------------------------------------------------------------------ */
/* Restore flow                                                       */
/** ------------------------------------------------------------------ */

async function runRestore(ctx, config, version, options = {}) {
  const normalized = normalizeConfig(config || {})
  const backendId = normalized.backend || 'local'
  if (backendId === 'archive') throw fail('invalid_config', 'The archive backend only exports archives; it cannot list or restore versions.')
  const home = options.home || dshHome()
  const fetchImpl = options.fetchImpl || globalFetch
  const now = options.now || (() => new Date())

  const { backend } = await createBackendForConfig(ctx, normalized, { fetchImpl, home })
  if (!backend.capabilities || !backend.capabilities.list || !backend.capabilities.get) {
    throw fail('invalid_config', `The ${backendId} backend does not support restoring versions.`)
  }
  const versions = await backend.list()
  const target = versions.find((v) => v.name === version)
  if (!target) throw fail('version_not_found', `Backup version not found: ${version}`)

  const gz = await backend.get(target.path || target.name)
  if (!(gz instanceof Buffer || gz instanceof Uint8Array)) {
    throw fail('invalid_archive', 'Downloaded backup archive is not binary data.')
  }

  const manifestEntry = readTarEntry(gz, MANIFEST_NAME)
  if (!manifestEntry) throw fail('invalid_archive', 'Backup archive is missing its manifest.')
  let manifest
  try { manifest = JSON.parse(manifestEntry.toString('utf8')) } catch { throw fail('invalid_archive', 'Backup manifest is not valid JSON.') }
  if (!manifest || !Array.isArray(manifest.entries)) throw fail('invalid_archive', 'Backup manifest has no entries.')

  // Validate manifest entries and collect the skip set.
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

  // Stage into a temp dir and verify before touching home.
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-restore-'))
  try {
    extractTarGz(gz, tmpDir, skipSet)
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
      version: target.name,
      fileCount: copied,
      skippedRedacted: skipSet.size,
      restoredAt: now().toISOString(),
    }
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }) } catch { /* best effort */ }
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

/** ------------------------------------------------------------------ */
/* GitHub helpers                                                     */
/** ------------------------------------------------------------------ */

function parseRepo(repo) {
  if (typeof repo !== 'string') throw fail('repo_invalid', 'Repository must be a string.')
  const trimmed = repo.trim()
  const parts = trimmed.split('/')
  if (parts.length !== 2 || parts[0] === '' || parts[1] === '' || parts[0] === '.' || parts[0] === '..' || parts[1] === '.' || parts[1] === '..') {
    throw fail('repo_invalid', 'Repository must look like "owner/repo".')
  }
  return { owner: parts[0], repo: parts[1] }
}

function appendHistory(home, key, result) {
  const history = loadHistory(home)
  history[key] = { ...result, version: result.version, updatedAt: result.uploadedAt || result.restoredAt || new Date().toISOString() }
  if (key === 'lastBackup') {
    const entry = { ...result, version: result.version, uploadedAt: result.uploadedAt || new Date().toISOString() }
    history.versions = [entry, ...history.versions.filter((v) => v.version !== entry.version)].slice(0, HISTORY_MAX_VERSIONS)
  }
  try { saveHistory(home, history) } catch { /* best effort */ }
}

/** ------------------------------------------------------------------ */
/* Cordis apply                                                       */
/** ------------------------------------------------------------------ */

export function apply(ctx, config) {
  if (!ctx) return
  let normalized
  try { normalized = normalizeConfig(config || {}) } catch (err) {
    normalized = { ...DEFAULT_CONFIG_FALLBACK, ...(typeof config === 'object' && !Array.isArray(config) ? config : {}) }
    try { normalized = normalizeConfig(normalized) } catch { normalized = DEFAULT_CONFIG_FALLBACK }
  }

  const service = new GithubBackupService(ctx, normalized)

  ctx.on('dispose', () => { service.dispose() })

  ctx.inject(['typert'], (remoteCtx) => {
    if (service._disposed) return
    service.typertRemote = Object.freeze({ service, serviceKey: REMOTE_SERVICE, namespace: REMOTE_NAMESPACE })
    remoteCtx.reflect.provide(REMOTE_SERVICE, service)
    const unregister = remoteCtx.typert.register({
      package: PLUGIN_ID,
      face: 'host',
      schemas: [],
      model: { services: [], events: [], objects: [] },
      invocations: INVOCATIONS,
    })
    remoteCtx.effect(() => () => { try { unregister() } catch { } }, `${PLUGIN_ID}: remote unregister`)

    remoteCtx.inject(['configEditor'], (configCtx) => {
      if (service._disposed) return
      const editor = configCtx && configCtx.configEditor
      if (editor) service.attachConfigEditor(editor)
    })
  })

  // Persist public config and start scheduler if configured.
  try { writeJsonFile(configPath(service.home), publicConfig(normalized)) } catch { /* best effort */ }
  service.startScheduler()

  return service
}

const DEFAULT_CONFIG_FALLBACK = {
  repo: '', branch: 'main', tokenRef: '', scopes: ['memory', 'config', 'plugins', 'settings'],
  schedule: '', retention: 30, redactSecrets: true, excludePatterns: ['memory/runtime/**', 'memory/models/**', '*.log'],
}

const identityParse = (value) => value

/** Strict Typert codec: mode + typeSymbol + create() factory returning { parse }. */
const codec = (typeSymbol, parse) => ({ mode: 'strict', typeSymbol, create: () => ({ parse }) })

const jsonParameter = (name, typeSymbol, parse, acceptsUndefined) => ({
  name,
  wire: name,
  source: 'json',
  codec: codec(`${PLUGIN_ID}#${typeSymbol}`, parse),
  acceptsUndefined,
})

const invocationDescriptor = (method, parameters, typeSymbol, parse) => ({
  id: `${PLUGIN_ID}#${REMOTE_NAMESPACE}/${method}`,
  service: REMOTE_SERVICE,
  namespace: REMOTE_NAMESPACE,
  method,
  invocation: { kind: 'direct' },
  parameters,
  result: codec(`${PLUGIN_ID}#${typeSymbol}`, parse),
})

export const INVOCATIONS = [
  invocationDescriptor('backup', [], 'BackupResult', identityParse),
  invocationDescriptor('listVersions', [], 'ListVersionsResult', identityParse),
  invocationDescriptor('restore', [jsonParameter('version', 'string', identityParse, true)], 'RestoreResult', identityParse),
  invocationDescriptor('state', [], 'State', identityParse),
  invocationDescriptor('schedule', [jsonParameter('action', 'string', identityParse, true)], 'ScheduleResult', identityParse),
  invocationDescriptor('setConfig', [jsonParameter('patch', 'ConfigPatch', identityParse, false)], 'ConfigView', identityParse),
]
