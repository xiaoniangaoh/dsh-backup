/**
 * dsh-github-backend — Microsoft OneDrive backend (Microsoft Graph).
 *
 * Uses Microsoft Graph driveItem paths:
 *   folder item:    {base}/drives/{driveId}/root:/{itemPath}:
 *   folder children:{base}/drives/{driveId}/root:/{itemPath}:/children
 *   item content:   {base}/drives/{driveId}/root:/{itemPath}/{name}:/content
 * Without a driveId the `/me/drive` shorthand is used; without an itemPath the
 * `/root` item is addressed directly.
 *
 * Auth is via a Bearer access token resolved by the caller (never stored in
 * plugin config). Only the base URL (default https://graph.microsoft.com/v1.0),
 * drive id, item path, and token live in backendConfig.
 *
 * All network calls go through an injected `fetchImpl`.
 */

import { uploadBody } from './upload-progress.js'

function fail(code, message) {
  const err = new Error(message)
  err.code = code
  return err
}

/** OneDrive backend factory. */
export function createOneDriveBackend({ baseUrl = 'https://graph.microsoft.com/v1.0', driveId, itemPath = '', token } = {}, fetchImpl) {
  if (!token) throw fail('invalid_config', 'OneDrive access token is required.')

  const base = String(baseUrl).replace(/\/$/, '')
  const auth = `Bearer ${token}`
  const driveSegment = driveId ? `/drives/${encodeURIComponent(String(driveId))}` : '/me/drive'
  const folderPath = String(itemPath || '').replace(/^\/+/, '').replace(/\/+$/, '')

  /** Percent-encode every path segment (keep separators). */
  const encodePath = (value) => String(value).split('/').filter((part) => part !== '').map(encodeURIComponent).join('/')

  /** Address of the configured folder item (root item when itemPath is empty). */
  const folderItem = folderPath
    ? `${base}${driveSegment}/root:/${encodePath(folderPath)}`
    : `${base}${driveSegment}/root`
  const childrenUrl = folderPath ? `${folderItem}:/children` : `${folderItem}/children`

  /** Graph item URL for a file name relative to the configured folder. */
  function itemUrl(relPath) {
    const full = folderPath ? `${folderPath}/${relPath}` : String(relPath)
    return `${base}${driveSegment}/root:/${encodePath(full)}`
  }

  async function jsonOrThrow(response, label) {
    if (!response.ok) {
      const err = fail('network', `${label} failed: HTTP ${response.status}`)
      err.status = response.status
      throw err
    }
    if (typeof response.json === 'function') return await response.json()
    const text = typeof response.text === 'function' ? await response.text() : ''
    return text ? JSON.parse(text) : null
  }

  return {
    id: 'onedrive',
    label: 'OneDrive',
    capabilities: { list: true, get: true, delete: true, publicUrl: false },

    /** List archive children of the configured folder, newest first by name. */
    async list() {
      const response = await fetchImpl(`${childrenUrl}?$select=name,size,lastModifiedDateTime,file`, {
        method: 'GET',
        headers: { Authorization: auth },
      })
      const data = await jsonOrThrow(response, 'OneDrive list')
      const items = data && Array.isArray(data.value) ? data.value : []
      const names = []
      for (const item of items) {
        if (!item || !item.file) continue
        const name = String(item.name || '')
        if (!name.endsWith('.tar.gz')) continue
        names.push({
          name,
          path: name,
          size: typeof item.size === 'number' ? item.size : null,
          mtimeMs: item.lastModifiedDateTime ? new Date(item.lastModifiedDateTime).getTime() : null,
          downloadUrl: null,
          updatedAt: item.lastModifiedDateTime || null,
        })
      }
      return names.sort((a, b) => (b.name > a.name ? -1 : b.name < a.name ? 1 : 0))
    },

    /** Download archive bytes (binary; never decode as text). */
    async get(relPath) {
      const response = await fetchImpl(`${itemUrl(relPath)}:/content`, {
        method: 'GET',
        headers: { Authorization: auth },
      })
      if (!response.ok) {
        const err = fail('network', `OneDrive GET ${relPath} failed: HTTP ${response.status}`)
        err.status = response.status
        throw err
      }
      return Buffer.from(await response.arrayBuffer())
    },

    /** Upload archive bytes via simple PUT to the item content endpoint. */
    async put(relPath, buf, onProgress) {
      const { body, init } = uploadBody(buf, onProgress)
      const response = await fetchImpl(`${itemUrl(relPath)}:/content`, {
        method: 'PUT',
        headers: { Authorization: auth, 'Content-Type': 'application/octet-stream', '@microsoft.graph.conflictBehavior': 'replace' },
        body,
        // fetch-level options (duplex) must sit beside headers, not inside it.
        ...init,
      })
      if (!response.ok) {
        const err = fail('network', `OneDrive PUT ${relPath} failed: HTTP ${response.status}`)
        err.status = response.status
        throw err
      }
    },

    /** Delete archive. */
    async delete(relPath) {
      const response = await fetchImpl(`${itemUrl(relPath)}`, {
        method: 'DELETE',
        headers: { Authorization: auth },
      })
      if (!response.ok) {
        const err = fail('network', `OneDrive DELETE ${relPath} failed: HTTP ${response.status}`)
        err.status = response.status
        throw err
      }
    },
  }
}
