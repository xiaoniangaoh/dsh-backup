/**
 * dsh-github-backend — backend factory and registry.
 *
 * Unified interface every backend implements:
 *
 *   { id, label, capabilities: {list,get,delete,publicUrl},
 *     put(relPath, buf), list(), get(relPath), delete(relPath) }
 *
 * `createBackend(config, options)` builds the right backend from
 * `config.backend`. Options: { fetchImpl }.
 */

import path from 'node:path'
import { createWebDavBackend } from './webdav.js'
import { createS3Backend } from './s3.js'
import { createOpenListBackend } from './openlist.js'
import { createOneDriveBackend } from './onedrive.js'
import { resolveLocalRoot, ensureLocalRoot, listLocalVersions, readLocalFile, putLocalFile, deleteLocalFile } from './local.js'

/** Known backend ids. */
export const BACKEND_IDS = Object.freeze([
  'github', 'local', 'webdav', 's3', 'onedrive', 'openlist', 'archive',
])

/** Human-readable labels for display. */
export const BACKEND_LABELS = {
  github: 'GitHub',
  local: '本地目录',
  webdav: 'WebDAV',
  s3: 'Amazon S3',
  onedrive: 'OneDrive',
  openlist: 'OpenList',
  archive: '导出压缩包',
}

/** Validate backend id. */
export function isValidBackend(backend) {
  return typeof backend === 'string' && BACKEND_IDS.includes(backend)
}

/** Build a backend instance from config + options. Unknown backend -> invalid_config. */
export function createBackend(config = {}, options = {}) {
  const backend = String(config.backend || 'github')
  const backendConfig = config.backendConfig && typeof config.backendConfig === 'object' ? config.backendConfig : {}

  switch (backend) {
    case 'github':
      return { id: 'github', label: BACKEND_LABELS.github, capabilities: { list: true, get: true, delete: true, publicUrl: false } }
    case 'local': {
      const localConfig = { ...backendConfig }
      if (!localConfig.localDir && options.home) {
        localConfig.localDir = path.join(options.home, '.dsh-github-backup', 'backups')
      }
      const root = resolveLocalRoot(localConfig)
      ensureLocalRoot(root)
      return {
        id: 'local',
        label: BACKEND_LABELS.local,
        capabilities: { list: true, get: true, delete: true, publicUrl: false },
        list: () => listLocalVersions(root),
        get: (relPath) => readLocalFile(root, relPath),
        put: (relPath, buf) => putLocalFile(root, relPath, buf),
        delete: (relPath) => deleteLocalFile(root, relPath),
      }
    }
    case 'webdav':
      return createWebDavBackend(backendConfig, options.fetchImpl)
    case 's3':
      return createS3Backend(backendConfig, options.fetchImpl)
    case 'onedrive':
      return createOneDriveBackend(backendConfig, options.fetchImpl)
    case 'openlist':
      return createOpenListBackend(backendConfig, options.fetchImpl)
    case 'archive':
      return { id: 'archive', label: BACKEND_LABELS.archive, capabilities: { list: false, get: false, delete: false, publicUrl: false } }
    default: {
      const err = new Error(`Unknown backup backend: ${backend}`)
      err.code = 'invalid_config'
      err.field = 'backend'
      throw err
    }
  }
}
