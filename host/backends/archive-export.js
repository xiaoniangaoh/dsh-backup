/**
 * dsh-github-backend — Local archive export.
 *
 * Generates a tar.gz archive to a local path without any upload. Intended for
 * "export to compressed package" downloads: the caller chooses the output path
 * and the archive is produced purely from `packed` files + manifest.
 */

import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import crypto from 'node:crypto'
import { createTarGz } from '../git-like.js'

function fail(code, message) {
  const err = new Error(message)
  err.code = code
  return err
}

/**
 * Generate a `.tar.gz` archive at `outputPath` from packed files.
 *
 * packed: [{rel, abs, size, redacted}] as produced by runBackup's collection pass.
 * scopes: scope array stored in the manifest.
 * manifestOverride: optional manifest already built by the caller (with per-file
 * sha256). When given it is written verbatim, so the archive manifest and the
 * caller's manifestSha / archive file name stay consistent.
 *
 * Returns { outputPath, packageSha, fileCount, totalSize, manifestSha }.
 */
export async function exportArchive(packed, scopes, outputPath, manifestOverride, options = {}) {
  if (!packed || !Array.isArray(packed)) throw fail('invalid_config', 'packed files must be an array.')
  const manifest = manifestOverride || buildManifest(packed, scopes)
  const manifestSha = crypto.createHash('sha256').update(Buffer.from(JSON.stringify(manifest, null, 2), 'utf8')).digest('hex')
  const gz = await createTarGz(packed, manifest)
  const abs = path.resolve(outputPath)
  fs.mkdirSync(path.dirname(abs), { recursive: true })
  if (typeof options.onProgress === 'function') {
    // createTarGz is fully synchronous; report completion once the archive is
    // written so the caller can advance the progress bar.
    fs.writeFileSync(abs, gz)
    options.onProgress(gz.length, gz.length)
  } else {
    fs.writeFileSync(abs, gz)
  }
  const packageSha = crypto.createHash('sha256').update(gz).digest('hex')
  const totalSize = packed.reduce((sum, f) => sum + (f.size || 0), 0)
  return {
    outputPath: abs,
    packageSha,
    manifestSha,
    fileCount: packed.length,
    totalSize,
  }
}

function buildManifest(files, scopes) {
  const entries = files.map((file) => {
    let sha256 = file.sha256 || null
    if (!sha256 && file.abs) {
      try { sha256 = crypto.createHash('sha256').update(fs.readFileSync(file.abs)).digest('hex') } catch { sha256 = null }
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
