/**
 * dsh-github-backend — OpenList / AList backend.
 *
 * OpenList exposes `/api/fs/{path}` endpoints: `list` (POST), `get` (GET),
 * `put` (POST multipart/form-data), `delete` (POST JSON). Auth is via a Bearer
 * token resolved by the caller (never stored in plugin config). Only the base
 * URL, token, and path prefix live in backendConfig.
 *
 * All network calls go through an injected `fetchImpl`. In unit tests `put` is
 * stubbed, so multipart construction is not exercised here.
 */

import { uploadBody } from './upload-progress.js'

function fail(code, message) {
  const err = new Error(message)
  err.code = code
  return err
}

/** OpenList backend factory. */
export function createOpenListBackend({ baseUrl, token, pathPrefix = '' } = {}, fetchImpl) {
  if (!baseUrl) throw fail('invalid_config', 'OpenList base URL is required.')
  if (!token) throw fail('invalid_config', 'OpenList token is required.')

  const base = String(baseUrl).replace(/\/$/, '')
  const pfx = String(pathPrefix || '').replace(/^\/+/, '').replace(/\/+$/, '')
  const auth = `Bearer ${token}`

  function apiPath(relPath) {
    const key = pfx ? `${pfx}/${encodeURIComponent(relPath)}` : encodeURIComponent(relPath)
    return `/api/fs/${key}`
  }

  async function jsonOrThrow(response, label) {
    if (!response.ok) {
      const err = fail('network', `${label} failed: HTTP ${response.status}`)
      err.status = response.status
      throw err
    }
    return await response.json()
  }

  return {
    id: 'openlist',
    label: 'OpenList',
    capabilities: { list: true, get: true, delete: true, publicUrl: false },

    /** List archive names under the prefix (newest first by name). */
    async list() {
      const data = await jsonOrThrow(await fetchImpl(`${base}${apiPath('')}`, {
        method: 'POST',
        headers: { Authorization: auth, 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: '/' }),
      }), 'OpenList list')
      const items = data && data.data ? data.data : []
      const names = []
      for (const item of items || []) {
        const name = String(item.name || '')
        if (!name.endsWith('.tar.gz')) continue
        names.push({ name, path: name, size: typeof item.size === 'number' ? item.size : null, mtimeMs: null, downloadUrl: null, updatedAt: null })
      }
      return names.sort((a, b) => b.name > a.name ? -1 : b.name < a.name ? 1 : 0)
    },

    /** Download archive bytes. */
    async get(relPath) {
      const response = await fetchImpl(`${base}${apiPath(relPath)}`, {
        method: 'GET',
        headers: { Authorization: auth },
      })
      if (!response.ok) {
        const err = fail('network', `OpenList GET failed: HTTP ${response.status}`)
        err.status = response.status
        throw err
      }
      return Buffer.from(await response.arrayBuffer())
    },

    /** Upload archive bytes. Real OpenList put uses multipart/form-data; here we
     * delegate to fetchImpl so tests can stub it without touching the network. */
    async put(relPath, buf, onProgress) {
      const { body, init } = uploadBody(buf, onProgress)
      const response = await fetchImpl(`${base}/api/fs/put`, {
        method: 'POST',
        headers: { Authorization: auth },
        body,
        // fetch-level options (duplex) must sit beside headers, not inside it.
        ...init,
      })
      if (!response.ok) {
        const err = fail('network', `OpenList PUT failed: HTTP ${response.status}`)
        err.status = response.status
        throw err
      }
    },

    /** Delete archive. */
    async delete(relPath) {
      const response = await fetchImpl(`${base}/api/fs/delete`, {
        method: 'POST',
        headers: { Authorization: auth, 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: pfx ? `/${pfx}/${relPath}` : `/${relPath}` }),
      })
      if (!response.ok) {
        const err = fail('network', `OpenList DELETE failed: HTTP ${response.status}`)
        err.status = response.status
        throw err
      }
    },
  }
}
