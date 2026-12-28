/**
 * dsh-github-backend — WebDAV backend.
 *
 * Minimal WebDAV client: PROPFIND to list, PUT to upload, GET to download,
 * DELETE to remove, MKCOL to ensure collections. Credentials use HTTP Basic
 * auth (username/password stored as a credential reference resolved by the
 * caller; this backend only receives the resolved secret).
 *
 * All network calls go through an injected `fetchImpl`.
 */

import { uploadBody } from './upload-progress.js'

function fail(code, message) {
  const err = new Error(message)
  err.code = code
  return err
}

/** Ensure the base URL has no trailing slash. */
export function normalizeBase(base) {
  if (typeof base !== 'string') throw fail('invalid_config', 'WebDAV base URL must be a string.')
  let b = base.trim()
  if (b === '') throw fail('invalid_config', 'WebDAV base URL is required.')
  while (b.endsWith('/')) b = b.slice(0, -1)
  return b
}

/** Build Basic auth header from username/password. */
export function basicAuthHeader(username, password) {
  const token = Buffer.from(`${username}:${password || ''}`).toString('base64')
  return `Basic ${token}`
}

/** Percent-encode a single path segment for a WebDAV URL. */
export function encodeSegment(segment) {
  return encodeURIComponent(String(segment))
}

/** Parse a simple WebDAV multistatus PROPFIND response into {href, isDir} entries. */
export function parsePropfind(xml) {
  const entries = []
  const hrefRegex = /<d:href>([\s\S]*?)<\/d:href>/gi
  let match
  while ((match = hrefRegex.exec(xml)) !== null) {
    let href = match[1]
    try { href = decodeURIComponent(href) } catch { /* keep raw */ }
    // Skip the collection root itself.
    if (href === '/' || href === '') continue
    const isDir = xml.slice(match.index, match.index + 400).includes('<d:collection') || /<d:resourcetype>\s*<d:collection\s*\/?>/i.test(xml.slice(match.index - 200, match.index + 400))
    entries.push({ href, isDir })
  }
  return entries
}

/** WebDAV backend object factory. Returns { id, label, capabilities, put, list, get, delete }. */
export function createWebDavBackend({ baseUrl, username, password, pathPrefix = '' } = {}, fetchImpl) {
  const base = normalizeBase(baseUrl)
  const prefix = String(pathPrefix || '').replace(/^\/+/, '').replace(/\/+$/, '')
  const auth = basicAuthHeader(username, password)

  function urlFor(relPath) {
    return `${base}/${prefix ? prefix + '/' : ''}${encodeSegment(relPath)}`
  }

  function request(method, relPath, body, headers = {}, initExtras) {
    const init = { method, headers: { Authorization: auth, ...headers } }
    if (body !== undefined) init.body = body
    if (initExtras) Object.assign(init, initExtras)
    return fetchImpl(urlFor(relPath), init)
  }

  async function okOrThrow(response, label) {
    if (!response.ok) {
      const err = fail('network', `${label} failed: HTTP ${response.status}`)
      err.status = response.status
      throw err
    }
    return response
  }

  return {
    id: 'webdav',
    label: 'WebDAV',
    capabilities: { list: true, get: true, delete: true, publicUrl: false },

    /** List archive names under the prefix (newest first by name). */
    async list() {
      const depthHeader = prefix ? { Depth: '1' } : { Depth: '1' }
      const response = await okOrThrow(await request('PROPFIND', '', undefined, depthHeader), 'PROPFIND')
      const xml = await response.text()
      const names = []
      for (const entry of parsePropfind(xml)) {
        const name = entry.href.split('/').pop()
        if (!name || !name.endsWith('.tar.gz')) continue
        names.push(name)
      }
      return names.map((name) => ({ name, path: name, size: null, mtimeMs: null, downloadUrl: null, updatedAt: null })).sort((a, b) => b.name > a.name ? -1 : b.name < a.name ? 1 : 0)
    },

    /** Download archive bytes. */
    async get(relPath) {
      const response = await okOrThrow(await request('GET', relPath), `GET ${relPath}`)
      return Buffer.from(await response.arrayBuffer())
    },

    /** Upload archive bytes. */
    async put(relPath, buf, onProgress) {
      const { body, init } = uploadBody(buf, onProgress)
      // `init` carries fetch-level options (duplex), not headers: they must be
      // passed to fetchImpl directly or the stream body is rejected.
      const response = await request('PUT', relPath, body,
        { 'Content-Type': 'application/octet-stream' }, init)
      await okOrThrow(response, `PUT ${relPath}`)
    },

    /** Delete archive. */
    async delete(relPath) {
      await okOrThrow(await request('DELETE', relPath), `DELETE ${relPath}`)
    },
  }
}
