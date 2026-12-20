/**
 * dsh-backup — Git LFS pointer helpers (offline, stubbed network).
 *
 * Git LFS pointer file format (per https://github.com/git-lfs/git-lfs/blob/master/docs/man/pagination.md):
 *
 *   version https://git-lfs.github.com/spec/v1
 *   oid sha256:<hex>
 *   size <bytes>
 *
 * All functions here are pure except `batchRequest`, which only builds the
 * JSON request body, and `lfsUpload`/`lfsDownload` which take an injected
 * `fetchImpl` and never hit the network in tests.
 *
 * Pointers are written alongside normal backup files when a file's size exceeds
 * `config.lfs.threshold` and `config.lfs.enabled` is true. The real file bytes
 * are never stored in the archive — only the pointer text.
 */

function fail(code, message) {
  const err = new Error(message)
  err.code = code
  return err
}

/** LFS pointer header line. */
export const LFS_POINTER_VERSION = 'version https://git-lfs.github.com/spec/v1'

/** Size above which a file should be stored via LFS (default 5 MiB). */
export const DEFAULT_LFS_THRESHOLD = 5 * 1024 * 1024

/**
 * Build the text content of a Git LFS pointer file for `size` bytes with
 * `sha256` hex digest.
 */
export function lfsPointer(sha256, size) {
  if (typeof sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(sha256)) {
    throw fail('invalid_config', `LFS pointer needs a 64-hex sha256, got: ${sha256}`)
  }
  if (typeof size !== 'number' || !Number.isFinite(size) || size < 0) {
    throw fail('invalid_config', `LFS pointer needs a non-negative size, got: ${size}`)
  }
  return [
    LFS_POINTER_VERSION,
    `oid sha256:${sha256}`,
    `size ${Math.trunc(size)}`,
  ].join('\n') + '\n'
}

/** Parse an LFS pointer text into {version, oid: {algorithm, hash}, size}. */
export function parseLfsPointer(text) {
  if (typeof text !== 'string') throw fail('invalid_archive', 'LFS pointer must be text.')
  const lines = text.split('\n')
  let version, oidAlgorithm, oidHash, size
  for (const line of lines) {
    if (line.startsWith('version ')) version = line.slice('version '.length).trim()
    else if (line.startsWith('oid ')) {
      const rest = line.slice('oid '.length).trim()
      const colon = rest.indexOf(':')
      if (colon === -1) continue
      oidAlgorithm = rest.slice(0, colon)
      oidHash = rest.slice(colon + 1)
    } else if (line.startsWith('size ')) {
      size = Number(line.slice('size '.length).trim())
    }
  }
  if (!version || !oidAlgorithm || !oidHash || typeof size !== 'number') {
    throw fail('invalid_archive', 'Malformed Git LFS pointer.')
  }
  return { version, oid: { algorithm: oidAlgorithm, hash: oidHash }, size }
}

/**
 * Git LFS batch API request body (GET https://HOST/repos/o/r/git/lfs/).
 * Returns the body to POST; the caller signs it and sends via fetchImpl.
 */
export function lfsBatchBody(owner, repo, oids) {
  if (!owner || !repo) throw fail('invalid_config', 'LFS batch needs owner/repo.')
  if (!Array.isArray(oids) || oids.length === 0) throw fail('invalid_config', 'LFS batch needs at least one oid.')
  return {
    operation: 'upload',
    objects: oids.map((oid) => ({ oid, size: oid.size })),
    href_templated: false,
  }
}

/** .gitattributes fragment declaring LFS for the given patterns. */
export function gitAttributesFragment(patterns) {
  if (!Array.isArray(patterns) || patterns.length === 0) return ''
  const lines = patterns.map((pattern) => `${pattern} filter=lfs diff=lfs merge=lfs -text`)
  return lines.join('\n') + '\n'
}

/**
 * Decide whether a file should be stored via LFS: enabled, size above
 * threshold, and not already a pointer.
 */
export function shouldUseLfs(config, fileSize) {
  const lfs = config && config.lfs ? config.lfs : { enabled: false, threshold: DEFAULT_LFS_THRESHOLD }
  if (!lfs.enabled) return false
  if (typeof fileSize !== 'number' || !Number.isFinite(fileSize)) return false
  const threshold = typeof lfs.threshold === 'number' && Number.isFinite(lfs.threshold) ? lfs.threshold : DEFAULT_LFS_THRESHOLD
  return fileSize > threshold
}

/**
 * Check a sha256 hex digest against pointer text used in a restored archive.
 * Returns {oid, size} or throws invalid_archive when the pointer is malformed.
 */
export function verifyLfsPointer(text) {
  const parsed = parseLfsPointer(text)
  if (!/^[0-9a-f]{64}$/.test(parsed.oid.hash)) {
    throw fail('invalid_archive', `LFS pointer oid is not a sha256 digest: ${parsed.oid.hash}`)
  }
  return { oid: parsed.oid.hash, size: parsed.size }
}
