/**
 * dsh-github-backend — Local filesystem backend.
 *
 * Stores backup archives as files under a local directory (default:
 * ~/.dsh/.dsh-github-backup/backups). No network is involved; tests inject a
 * temporary home via `makeTmpHome`.
 */

import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import os from 'node:os'

function fail(code, message) {
  const err = new Error(message)
  err.code = code
  return err
}

/** Default backups directory: ~/.dsh/.dsh-github-backup/backups */
export const DEFAULT_BACKUP_DIR = 'backups'

function dshHome(env = process.env) {
  const explicit = typeof env.DSH_HOME === 'string' ? env.DSH_HOME.trim() : ''
  if (explicit !== '') return explicit
  const home = env.HOME || env.USERPROFILE || os.homedir()
  return path.join(home, '.dsh')
}

/**
 * Resolve the backend root from backendConfig.localDir. The default lives
 * under ~/.dsh/.dsh-github-backup/backups, which the scope collector hard-excludes
 * so local backups are never packed back into the next backup.
 */
export function resolveLocalRoot(backendConfig = {}, env = process.env) {
  const dir = backendConfig && typeof backendConfig === 'object' && backendConfig.localDir
    ? String(backendConfig.localDir)
    : path.join(dshHome(env), '.dsh-github-backup', DEFAULT_BACKUP_DIR)
  return path.resolve(dir)
}

/** Ensure the backend root exists. */
export function ensureLocalRoot(root) {
  fs.mkdirSync(root, { recursive: true })
}

/** List `.tar.gz` archive names under root, newest first (by mtime then name). */
export function listLocalVersions(root) {
  ensureLocalRoot(root)
  let entries
  try { entries = fs.readdirSync(root, { withFileTypes: true }) } catch { return [] }
  const versions = []
  for (const entry of entries) {
    if (!entry.isFile()) continue
    const name = entry.name
    if (!name.endsWith('.tar.gz')) continue
    const abs = path.join(root, name)
    let stat
    try { stat = fs.statSync(abs) } catch { continue }
    versions.push({ name, path: name, size: stat.size, mtimeMs: stat.mtimeMs, downloadUrl: null, updatedAt: stat.mtime ? stat.mtime.toISOString() : null })
  }
  versions.sort((a, b) => {
    if (a.mtimeMs !== b.mtimeMs) return b.mtimeMs - a.mtimeMs
    return b.name > a.name ? -1 : b.name < a.name ? 1 : 0
  })
  return versions
}

/** Read archive bytes from root/relPath. */
export function readLocalFile(root, relPath) {
  const abs = path.resolve(root, relPath)
  if (!abs.startsWith(path.resolve(root) + path.sep) && abs !== path.resolve(root)) {
    throw fail('invalid_archive', `Local path escapes backend root: ${relPath}`)
  }
  return fs.readFileSync(abs)
}

/** Write archive bytes to root/relPath. */
export function putLocalFile(root, relPath, buf) {
  const abs = path.resolve(root, relPath)
  const rootResolved = path.resolve(root)
  if (abs !== rootResolved && !abs.startsWith(rootResolved + path.sep)) {
    throw fail('invalid_archive', `Local path escapes backend root: ${relPath}`)
  }
  fs.mkdirSync(path.dirname(abs), { recursive: true })
  fs.writeFileSync(abs, buf)
}

/** Delete archive at root/relPath. */
export function deleteLocalFile(root, relPath) {
  const abs = path.resolve(root, relPath)
  const rootResolved = path.resolve(root)
  if (abs !== rootResolved && !abs.startsWith(rootResolved + path.sep)) {
    throw fail('invalid_archive', `Local path escapes backend root: ${relPath}`)
  }
  try { fs.unlinkSync(abs) } catch (err) {
    if (err.code === 'ENOENT') return
    throw err
  }
}
