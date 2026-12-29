/**
 * dsh-github-backend — GitHub REST backend (pure, offline-testable).
 *
 * Extracted from host/index.js. All network calls go through an injected
 * `fetchImpl` (stubbed in tests). No credentials are stored here; the caller
 * passes the resolved GitHub token.
 */

import { githubJsonStream } from './upload-progress.js'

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

/** Percent-encode each path segment. */
export function encodePath(rel) {
  return rel.split('/').map((segment) => encodeURIComponent(segment)).join('/')
}

function apiBase(owner, repo, options = {}) {
  const base = options.githubBase || 'https://api.github.com'
  return `${base}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`
}

/**
 * GitHub REST request. Returns parsed JSON, null for empty bodies, or raw
 * text when the body is not JSON. Network failures throw {code:'network'}.
 * Non-ok responses map to typed errors: unauthorized / forbidden /
 * rate_limited / not_found / github_error, each carrying `.status`.
 */
export async function githubRequest(token, method, url, body, options = {}) {
  const fetchImpl = options.fetchImpl || (typeof fetch === 'function' ? fetch : undefined)
  if (typeof fetchImpl !== 'function') throw fail('network', 'fetch is not available in this runtime.')
  const headers = {
    Authorization: `Bearer ${token}`,
    'User-Agent': 'dsh-backup',
    Accept: 'application/vnd.github+json',
    ...(options.headers || {}),
  }
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  const init = { method, headers }
  if (body !== undefined) init.body = JSON.stringify(body)
  let responseText
  let response
  try { response = await fetchImpl(url, init) } catch (err) {
    throw fail('network', `Network error while contacting GitHub: ${safeMessage(err, token)}`)
  }
  try { responseText = await response.text() } catch (err) {
    throw fail('network', `Failed to read GitHub response: ${safeMessage(err, token)}`)
  }
  if (!response.ok) {
    const status = response.status
    let code = 'github_error'
    if (status === 401) code = 'unauthorized'
    else if (status === 403) {
      const remaining = response.headers && response.headers.get('x-ratelimit-remaining')
      code = remaining === '0' ? 'rate_limited' : 'forbidden'
    } else if (status === 404) code = 'not_found'
    else if (status === 429) code = 'rate_limited'
    const err = fail(code, `GitHub API HTTP ${status}.`)
    err.status = status
    throw err
  }
  if (!responseText || responseText.trim() === '') return null
  try { return JSON.parse(responseText) } catch { return responseText }
}

/** List `.tar.gz` files under the backups directory, newest first. */
export async function listBackupVersions(token, owner, repo, branch, options = {}) {
  const fetchImpl = options.fetchImpl || (typeof fetch === 'function' ? fetch : undefined)
  const url = `${apiBase(owner, repo, { fetchImpl })}/contents/${encodePath(`backups`)}?ref=${encodeURIComponent(branch)}`
  const data = await githubRequest(token, 'GET', url, undefined, { fetchImpl })
  if (!data) return []
  if (!Array.isArray(data)) return []
  const versions = []
  for (const item of data) {
    if (!item || item.type !== 'file') continue
    const name = String(item.name || '')
    if (!name.endsWith('.tar.gz')) continue
    versions.push({
      name,
      path: item.path || `backups/${name}`,
      sha: item.sha || null,
      size: typeof item.size === 'number' ? item.size : null,
      downloadUrl: item.download_url || null,
      updatedAt: item.updated_at || null,
    })
  }
  versions.sort((a, b) => {
    if (a.updatedAt && b.updatedAt) {
      if (a.updatedAt > b.updatedAt) return -1
      if (a.updatedAt < b.updatedAt) return 1
    }
    return b.name > a.name ? -1 : b.name < a.name ? 1 : 0
  })
  return versions
}

/** Delete a file from a repository (GET sha, then DELETE). */
export async function deleteFile(token, owner, repo, filePath, branch, options = {}) {
  const fetchImpl = options.fetchImpl || (typeof fetch === 'function' ? fetch : undefined)
  const existing = await githubRequest(token, 'GET', `${apiBase(owner, repo, { fetchImpl })}/contents/${encodePath(filePath)}?ref=${encodeURIComponent(branch)}`, undefined, { fetchImpl })
  const sha = existing && existing.sha ? existing.sha : null
  await githubRequest(token, 'DELETE', `${apiBase(owner, repo, { fetchImpl })}/contents/${encodePath(filePath)}`, {
    message: `chore(dsh-backup): delete ${filePath}`,
    branch,
    ...(sha ? { sha } : {}),
  }, { fetchImpl })
}

/** Upload an archive to a repository path (PUT contents). */
export async function putFile(token, owner, repo, filePath, buf, branch, message, options = {}) {
  const fetchImpl = options.fetchImpl || (typeof fetch === 'function' ? fetch : undefined)
  const base64 = Buffer.isBuffer(buf) ? buf.toString('base64') : Buffer.from(buf).toString('base64')
  await githubRequest(token, 'PUT', `${apiBase(owner, repo, { fetchImpl })}/contents/${encodePath(filePath)}`, {
    message,
    content: base64,
    branch,
  }, { fetchImpl })
}

/** Download raw file bytes from a repository path (GET contents with raw accept). */
export async function getFile(token, owner, repo, filePath, branch, options = {}) {
  const fetchImpl = options.fetchImpl || (typeof fetch === 'function' ? fetch : undefined)
  const data = await githubRequest(token, 'GET', `${apiBase(owner, repo, { fetchImpl })}/contents/${encodePath(filePath)}?ref=${encodeURIComponent(branch)}`, undefined, {
    fetchImpl,
    headers: { Accept: 'application/vnd.github.raw+json' },
  })
  if (!(data instanceof Buffer || data instanceof Uint8Array)) {
    const err = fail('invalid_archive', 'Downloaded backup archive is not binary data.')
    err.status = 502
    throw err
  }
  return Buffer.from(data)
}

/**
 * GitHub backend factory. Returns the unified backend interface:
 * { id, label, capabilities, put, list, get, delete }.
 */
export function createGithubBackend({ token, owner, repo, branch } = {}, options = {}) {
  if (!token) throw fail('invalid_config', 'GitHub token is required.')
  if (!owner) throw fail('invalid_config', 'Repository owner is required.')
  if (!repo) throw fail('invalid_config', 'Repository name is required.')
  const b = String(branch || 'main')

  return {
    id: 'github',
    label: 'GitHub',
    capabilities: { list: true, get: true, delete: true, publicUrl: false },

    /** List archive versions under backups/. */
    async list() {
      return listBackupVersions(token, owner, repo, b, { fetchImpl: options.fetchImpl })
    },

    /** Get raw archive bytes at backups/<relPath>. */
    async get(relPath) {
      return getFile(token, owner, repo, `backups/${relPath}`, b, { fetchImpl: options.fetchImpl })
    },

    /** Put raw archive bytes at backups/<relPath>. */
    async put(relPath, buf, onProgress) {
      if (typeof onProgress === 'function') {
        const stream = githubJsonStream(buf, {
          message: `chore(dsh-backup): backup ${new Date().toISOString()}`,
          branch: b,
          onChunk: (bytes) => onProgress({ bytesDone: bytes, bytesTotal: null }),
        })
        const fetchImpl = options.fetchImpl || (typeof fetch === 'function' ? fetch : undefined)
        if (typeof fetchImpl !== 'function') throw fail('network', 'fetch is not available in this runtime.')
        const url = `${apiBase(owner, repo, options)}/contents/${encodePath(`backups/${relPath}`)}`
        let response
        try {
          response = await fetchImpl(url, {
            method: 'PUT',
            headers: {
              Authorization: `Bearer ${token}`,
              'User-Agent': 'dsh-backup',
              Accept: 'application/vnd.github+json',
              'Content-Type': 'application/json',
            },
            // Node's fetch requires duplex at the top level when the body is a
            // stream; putting it inside headers silently drops it and the
            // request fails with "RequestInit: duplex option is required".
            duplex: 'half',
            body: stream,
          })
        } catch (err) {
          throw fail('network', `Network error while contacting GitHub: ${safeMessage(err, token)}`)
        }
        if (!response.ok) {
          const status = response.status
          const err = fail('network', `GitHub API HTTP ${status}.`)
          err.status = status
          throw err
        }
        await response.text()
        return
      }
      return putFile(token, owner, repo, `backups/${relPath}`, buf, b, `chore(dsh-backup): backup ${new Date().toISOString()}`, { fetchImpl: options.fetchImpl })
    },

    /** Delete archive at backups/<relPath>. */
    async delete(relPath) {
      return deleteFile(token, owner, repo, `backups/${relPath}`, b, { fetchImpl: options.fetchImpl })
    },
  }
}
