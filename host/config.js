/**
 * dsh-backup — configuration model.
 *
 * Only non-secret settings live here. Tokens are never stored in the plugin
 * configuration: `tokenRef` is merely the name of a credential reference.
 */

import { parseCron } from './scheduler.js'

export const SCOPE_KEYS = Object.freeze(['memory', 'config', 'plugins', 'settings'])
export const DEFAULT_EXCLUDES = Object.freeze(['memory/runtime/**', 'memory/models/**', '*.log'])
export const DEFAULT_RETENTION = 30
export const MAX_RETENTION = 3650

export const DEFAULT_CONFIG = Object.freeze({
  repo: '',
  branch: 'main',
  tokenRef: '',
  scopes: SCOPE_KEYS,
  schedule: '',
  retention: DEFAULT_RETENTION,
  redactSecrets: true,
  excludePatterns: DEFAULT_EXCLUDES,
  includePatterns: [],
  backend: 'local',
  backendConfig: {},
  pluginName: '',
  lfs: { enabled: false, threshold: 5 * 1024 * 1024 },
})

/** Backup backend ids recognized by the plugin. Kept in sync with host/backends/index.js. */
export const BACKEND_IDS = Object.freeze([
  'github', 'local', 'webdav', 's3', 'onedrive', 'openlist', 'archive',
])

/** Every field here is safe to persist, display, and send over the RPC. */
export const PUBLIC_CONFIG_FIELDS = Object.freeze([
  'repo', 'branch', 'tokenRef', 'scopes', 'schedule', 'retention', 'redactSecrets', 'excludePatterns',
  'includePatterns', 'backend', 'backendConfig', 'pluginName', 'lfs',
])

const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/
// Environment-variable style credential names, e.g. GH_PAT. `secret://…` is not a valid reference.
const TOKEN_REF_RE = /^[A-Za-z_][A-Za-z0-9_]*$/

export class ConfigError extends Error {
  constructor(message, field) {
    super(message)
    this.name = 'ConfigError'
    this.code = 'invalid_config'
    this.field = field
  }
}

function invalid(field, message) {
  return new ConfigError(`${field}: ${message}`, field)
}

export function isValidRepo(repo) {
  if (typeof repo !== 'string') return false
  const value = repo.trim()
  if (!REPO_RE.test(value)) return false
  const [owner, name] = value.split('/')
  return owner !== '.' && owner !== '..' && name !== '.' && name !== '..'
}

export function isValidTokenRef(ref) {
  return typeof ref === 'string' && TOKEN_REF_RE.test(ref) && ref.length <= 128
}

function normalizeRepo(value) {
  if (value === undefined) return DEFAULT_CONFIG.repo
  if (typeof value !== 'string') throw invalid('repo', 'must be a string such as "owner/private-repo".')
  const repo = value.trim()
  if (repo === '') return ''
  if (!isValidRepo(repo)) throw invalid('repo', 'must look like "owner/repo" using letters, digits, ".", "_" or "-".')
  return repo
}

function normalizeBranch(value) {
  if (value === undefined) return DEFAULT_CONFIG.branch
  if (typeof value !== 'string') throw invalid('branch', 'must be a string.')
  const branch = value.trim()
  if (branch === '') return 'main'
  if (branch.length > 255 || /[\s~^:?*[\]\\]/.test(branch) || branch.includes('..') || branch.startsWith('/') || branch.endsWith('/') || branch.includes('//') || branch === '@') {
    throw invalid('branch', 'is not a valid Git branch name.')
  }
  return branch
}

function normalizeTokenRef(value) {
  if (value === undefined) return DEFAULT_CONFIG.tokenRef
  if (typeof value !== 'string') throw invalid('tokenRef', 'must be a credential reference name such as "GH_PAT".')
  const ref = value.trim()
  if (ref === '') return ''
  if (!isValidTokenRef(ref)) throw invalid('tokenRef', 'must be an environment-variable style name such as "GH_PAT" (letters, digits, underscore).')
  return ref
}

function normalizeScopes(value) {
  if (value === undefined) return [...SCOPE_KEYS]
  if (!Array.isArray(value)) throw invalid('scopes', 'must be an array of scope names.')
  const wanted = new Set()
  for (const item of value) {
    if (typeof item !== 'string' || !SCOPE_KEYS.includes(item)) {
      throw invalid('scopes', `unknown scope ${JSON.stringify(item)}. Allowed: ${SCOPE_KEYS.join(', ')}.`)
    }
    wanted.add(item)
  }
  return SCOPE_KEYS.filter((key) => wanted.has(key))
}

function normalizeSchedule(value) {
  if (value === undefined) return DEFAULT_CONFIG.schedule
  if (typeof value !== 'string') throw invalid('schedule', 'must be a cron expression string.')
  const schedule = value.trim()
  if (schedule === '') return ''
  if (parseCron(schedule) === null) throw invalid('schedule', 'is not a valid 5-field cron expression (minute hour day-of-month month day-of-week).')
  return schedule
}

function normalizeRetention(value) {
  if (value === undefined) return DEFAULT_CONFIG.retention
  let number = value
  if (typeof value === 'string' && value.trim() !== '') number = Number(value.trim())
  if (typeof number !== 'number' || !Number.isInteger(number) || number < 0 || number > MAX_RETENTION) {
    throw invalid('retention', `must be a whole number from 0 to ${MAX_RETENTION} (0 keeps every version).`)
  }
  return number
}

function normalizeRedact(value) {
  if (value === undefined) return DEFAULT_CONFIG.redactSecrets
  if (typeof value !== 'boolean') throw invalid('redactSecrets', 'must be true or false.')
  return value
}

function normalizeExcludes(value) {
  if (value === undefined) return [...DEFAULT_EXCLUDES]
  if (!Array.isArray(value)) throw invalid('excludePatterns', 'must be an array of glob patterns.')
  const seen = new Set()
  for (const item of value) {
    if (typeof item !== 'string') throw invalid('excludePatterns', 'every pattern must be a string.')
    const pattern = item.trim()
    if (pattern === '') continue
    if (pattern.length > 300) throw invalid('excludePatterns', 'a pattern is longer than 300 characters.')
    seen.add(pattern)
  }
  return [...seen]
}

function normalizeIncludePatterns(value) {
  if (value === undefined) return [...DEFAULT_CONFIG.includePatterns]
  if (!Array.isArray(value)) throw invalid('includePatterns', 'must be an array of glob patterns.')
  const seen = new Set()
  for (const item of value) {
    if (typeof item !== 'string') throw invalid('includePatterns', 'every pattern must be a string.')
    const pattern = item.trim()
    if (pattern === '') continue
    if (pattern.length > 300) throw invalid('includePatterns', 'a pattern is longer than 300 characters.')
    seen.add(pattern)
  }
  return [...seen]
}

function normalizeBackend(value) {
  if (value === undefined) return DEFAULT_CONFIG.backend
  if (typeof value !== 'string') throw invalid('backend', 'must be a backend id such as "github" or "local".')
  const backend = value.trim()
  if (backend === '') return DEFAULT_CONFIG.backend
  if (!BACKEND_IDS.includes(backend)) throw invalid('backend', `unknown backend "${backend}". Allowed: ${BACKEND_IDS.join(', ')}.`)
  return backend
}

function normalizeBackendConfig(value) {
  if (value === undefined) return { ...DEFAULT_CONFIG.backendConfig }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw invalid('backendConfig', 'must be an object of backend-specific non-secret fields.')
  }
  return { ...value }
}

function normalizePluginName(value) {
  if (value === undefined) return DEFAULT_CONFIG.pluginName
  if (typeof value !== 'string') throw invalid('pluginName', 'must be a string.')
  const name = value.trim()
  if (name.length > 128) throw invalid('pluginName', 'display name is longer than 128 characters.')
  return name
}

function normalizeLfs(value) {
  if (value === undefined) return { ...DEFAULT_CONFIG.lfs }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw invalid('lfs', 'must be an object { enabled, threshold }.')
  }
  const enabled = typeof value.enabled === 'boolean' ? value.enabled : DEFAULT_CONFIG.lfs.enabled
  let threshold = value.threshold
  if (threshold === undefined) threshold = DEFAULT_CONFIG.lfs.threshold
  if (typeof threshold === 'string') threshold = Number(threshold.trim())
  if (typeof threshold !== 'number' || !Number.isInteger(threshold) || threshold < 0 || threshold > 1024 * 1024 * 1024) {
    throw invalid('lfs', 'threshold must be a whole number of bytes from 0 to 1 GiB.')
  }
  return { enabled, threshold }
}

/**
 * Validate and normalize a configuration. Unknown fields (for example legacy
 * `mode` / `encryptLocal`) are ignored. Throws ConfigError (code invalid_config).
 */
export function normalizeConfig(input) {
  if (input === undefined || input === null) input = {}
  if (typeof input !== 'object' || Array.isArray(input)) throw new ConfigError('configuration must be an object')
  return {
    repo: normalizeRepo(input.repo),
    branch: normalizeBranch(input.branch),
    tokenRef: normalizeTokenRef(input.tokenRef),
    scopes: normalizeScopes(input.scopes),
    schedule: normalizeSchedule(input.schedule),
    retention: normalizeRetention(input.retention),
    redactSecrets: normalizeRedact(input.redactSecrets),
    excludePatterns: normalizeExcludes(input.excludePatterns),
    includePatterns: normalizeIncludePatterns(input.includePatterns),
    backend: normalizeBackend(input.backend),
    backendConfig: normalizeBackendConfig(input.backendConfig),
    pluginName: normalizePluginName(input.pluginName),
    lfs: normalizeLfs(input.lfs),
  }
}

/** Pick only public fields, with fresh arrays. */
export function publicConfig(config) {
  const source = config && typeof config === 'object' ? config : {}
  const out = {}
  for (const field of PUBLIC_CONFIG_FIELDS) {
    const value = source[field]
    out[field] = Array.isArray(value) ? [...value] : value
  }
  return out
}
