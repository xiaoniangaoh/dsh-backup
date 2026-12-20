/**
 * dsh-backup — git-like tar.gz packaging.
 *
 * Pure Node zlib + manual ustar parsing. Entry names are validated strictly:
 * relative, POSIX, no traversal, no absolute roots, no backslashes, no NUL,
 * length limited to ustar prefix(155)+name(100). Nothing is truncated.
 */

import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import crypto from 'node:crypto'

const BLOCK = 512
const USTAR_PREFIX = 155
const USTAR_NAME = 100
const MAGIC_OFFSET = 257
const MAGIC_LEN = 6
const CHKSUM_OFFSET = 148
const CHKSUM_LEN = 8
const SIZE_OFFSET = 124
const SIZE_LEN = 12
const TYPEFLAG_OFFSET = 156
const NAME_OFFSET = 0
const PREFIX_OFFSET = 345

const TYPE_FILE = '0'
const TYPE_DIR = '5'

export class ArchiveError extends Error {
  constructor(message) {
    super(message)
    this.name = 'ArchiveError'
    this.code = 'invalid_archive'
  }
}

function assertNameSafe(rel) {
  if (typeof rel !== 'string' || rel === '') {
    throw new ArchiveError('Archive entry name must be a non-empty string.')
  }
  if (rel.includes('\0')) throw new ArchiveError('Archive entry name contains NUL.')
  if (rel.startsWith('/') || rel.startsWith('\\')) {
    throw new ArchiveError(`Archive entry name is absolute: ${rel}`)
  }
  if (rel.includes('\\')) throw new ArchiveError(`Archive entry name uses backslash: ${rel}`)
  const segments = rel.split('/')
  for (const seg of segments) {
    if (seg === '.' || seg === '..') {
      throw new ArchiveError(`Archive entry name traverses: ${rel}`)
    }
  }
  if (/^[A-Za-z]:/.test(rel)) throw new ArchiveError(`Archive entry name has a drive letter: ${rel}`)
}

function nameLengthBytes(rel) {
  return Buffer.byteLength(rel, 'utf8')
}

function fitsUstar(rel) {
  const bytes = nameLengthBytes(rel)
  const segments = rel.split('/')
  const base = segments[segments.length - 1]
  const prefix = segments.slice(0, -1).join('/')
  if (bytes <= USTAR_NAME) return true
  if (prefix.length > 0 && base.length > 0 && Buffer.byteLength(prefix, 'utf8') <= USTAR_PREFIX && bytes <= USTAR_PREFIX + 1 + USTAR_NAME) return true
  return false
}

export function sha256Hex(buf) {
  if (globalThis.crypto && globalThis.crypto.subtle && globalThis.crypto.subtle.digestSync) {
    const hash = globalThis.crypto.subtle.digestSync('SHA-256', buf)
    return Buffer.from(hash).toString('hex')
  }
  // Node fallback (Web Crypto may expose digestSync as undefined even when present).
  return crypto.createHash('sha256').update(buf).digest('hex')
}

export function sha256File(filePath) {
  const data = fs.readFileSync(filePath)
  return sha256Hex(data)
}

function octalField(value, width) {
  const str = value.toString(8)
  if (str.length > width) throw new Error(`value ${value} does not fit in ${width} octal digits`)
  return str.padStart(width, '0').slice(-width)
}

function buildHeader(name, type, size) {
  const header = Buffer.alloc(BLOCK, 0)
  let nameField = name
  let prefix = ''
  if (nameLengthBytes(name) > USTAR_NAME) {
    const segments = name.split('/')
    const base = segments[segments.length - 1]
    prefix = segments.slice(0, -1).join('/')
    if (prefix.length === 0 || base.length === 0 || Buffer.byteLength(prefix, 'utf8') > USTAR_PREFIX || nameLengthBytes(base) > USTAR_NAME) {
      throw new Error(`Archive entry name too long: ${name}`)
    }
    nameField = base
  }
  header.write(nameField, NAME_OFFSET, 'utf8')
  if (prefix) header.write(prefix, PREFIX_OFFSET, 'utf8')
  header.write(octalField(size, SIZE_LEN), SIZE_OFFSET, 'utf8')
  header.write(TYPEFLAG_OFFSET < header.length ? '' : '', TYPEFLAG_OFFSET, 'utf8')
  header.write(type, TYPEFLAG_OFFSET, 1)
  header.write('ustar\u0000', MAGIC_OFFSET, MAGIC_LEN)
  let checksum = 0
  for (let i = 0; i < BLOCK; i++) checksum += i >= CHKSUM_OFFSET && i < CHKSUM_OFFSET + CHKSUM_LEN ? 32 : header[i]
  const chk = octalField(checksum, 6) + '\u0000 '
  header.write(chk, CHKSUM_OFFSET, CHKSUM_LEN, 'ascii')
  return header
}

function padBlock(data) {
  const remainder = data.length % BLOCK
  if (remainder === 0) return data
  return Buffer.concat([data, Buffer.alloc(BLOCK - remainder)])
}

export async function createTarGz(files, manifest) {
  if (!Array.isArray(files)) throw new Error('createTarGz: files must be an array')
  const seen = new Set()
  const headers = []
  const dataChunks = []

  for (const file of files) {
    const rel = String(file.rel || file.name || file.path || '')
    assertNameSafe(rel)
    if (rel === 'backup-manifest.json') throw new Error(`createTarGz: reserved entry name not allowed: ${rel}`)
    if (seen.has(rel)) throw new Error(`createTarGz: duplicate archive entry: ${rel}`)
    if (!fitsUstar(rel)) throw new Error(`Archive entry name too long: ${rel}`)
    seen.add(rel)
    let data
    if (file.data !== undefined) {
      if (!(file.data instanceof Buffer || file.data instanceof Uint8Array)) {
        throw new Error(`createTarGz: data for ${rel} must be a Buffer`)
      }
      data = Buffer.from(file.data)
    } else if (file.abs) {
      try { data = fs.readFileSync(file.abs) } catch (err) { throw new Error(`createTarGz: cannot read ${rel}: ${err.message}`) }
    } else {
      throw new Error(`createTarGz: no data or abs path for ${rel}`)
    }
    const type = file.isDir ? TYPE_DIR : TYPE_FILE
    headers.push(buildHeader(rel, type, data.length))
    dataChunks.push(padBlock(data))
  }

  // Manifest is written first so restore can verify it before trusting anything.
  const manifestObj = manifest && typeof manifest === 'object' ? manifest : {}
  try { JSON.stringify(manifestObj) } catch (err) { throw new Error(`createTarGz: manifest is not JSON-serializable: ${err.message}`) }
  const manifestData = Buffer.from(JSON.stringify(manifestObj, null, 2), 'utf8')
  headers.unshift(buildHeader('backup-manifest.json', TYPE_FILE, manifestData.length))
  dataChunks.unshift(padBlock(manifestData))

  const tar = Buffer.concat([...headers.flatMap((h, i) => [h, dataChunks[i]]), Buffer.alloc(BLOCK * 2)])
  return zlib.gzipSync(tar)
}

/** Parse a gunzipped tar into strict entries. Throws ArchiveError on corruption. */
function parseTar(tar) {
  if (!(tar instanceof Buffer || tar instanceof Uint8Array)) throw new ArchiveError('Invalid backup archive: tar payload is not a buffer')
  const buf = Buffer.from(tar)
  const entries = []
  let offset = 0
  while (offset + BLOCK <= buf.length) {
    const header = buf.subarray(offset, offset + BLOCK)
    offset += BLOCK
    const isZero = header.every((b) => b === 0)
    if (isZero) {
      // Allow trailing zero padding; end of archive.
      break
    }
    let checksum = 0
    for (let i = 0; i < BLOCK; i++) checksum += i >= CHKSUM_OFFSET && i < CHKSUM_OFFSET + CHKSUM_LEN ? 32 : header[i]
    const chkField = header.subarray(CHKSUM_OFFSET, CHKSUM_OFFSET + CHKSUM_LEN).toString('ascii').replace(/\u0000.*$/, '').trim()
    const parsedChk = parseInt(chkField, 8)
    if (!/^[0-7\s]*$/.test(chkField.trim()) || parsedChk !== checksum) {
      throw new ArchiveError('Invalid backup archive: header checksum mismatch.')
    }
    const sizeField = header.subarray(SIZE_OFFSET, SIZE_OFFSET + SIZE_LEN).toString('ascii').replace(/\u0000.*$/, '').trim()
    if (!/^[0-7\s]*$/.test(sizeField.trim())) throw new ArchiveError('Invalid backup archive: invalid size field.')
    const size = parseInt(sizeField, 8)
    const type = header.subarray(TYPEFLAG_OFFSET, TYPEFLAG_OFFSET + 1).toString('utf8')
    if (type !== TYPE_FILE && type !== TYPE_DIR) {
      throw new ArchiveError(`Invalid backup archive: unsupported entry type '${type}'.`)
    }
    let nameField = header.subarray(NAME_OFFSET, NAME_OFFSET + USTAR_NAME).toString('utf8').replace(/\u0000.*$/, '')
    const prefixField = header.subarray(PREFIX_OFFSET, PREFIX_OFFSET + USTAR_PREFIX).toString('utf8').replace(/\u0000.*$/, '')
    if (prefixField) nameField = prefixField + '/' + nameField
    assertNameSafe(nameField)
    if (offset + size > buf.length) throw new ArchiveError(`Invalid backup archive: entry ${nameField} size exceeds archive.`)
    const data = Buffer.from(buf.subarray(offset, offset + size))
    offset += Math.ceil(size / BLOCK) * BLOCK
    entries.push({ name: nameField, type, size, data })
  }
  return entries
}

export function listTarEntries(gzBuf) {
  const tar = gunzipStrict(gzBuf)
  return parseTar(tar)
}

export function readTarEntry(gzBuf, wantedName) {
  const entries = listTarEntries(gzBuf)
  for (const entry of entries) {
    if (entry.name === wantedName && entry.type === TYPE_FILE) {
      return Buffer.from(entry.data)
    }
  }
  return null
}

export function extractTarGz(gzBuf, dest, skip = null) {
  const entries = listTarEntries(gzBuf)
  const extracted = []
  const skipSet = new Set(skip || [])
  const destReal = fs.realpathSyncSync ? fs.realpathSyncSync(dest) : dest
  const destAbs = path.resolve(dest)
  for (const entry of entries) {
    if (skipSet.has(entry.name)) continue
    if (entry.name === 'backup-manifest.json') continue
    assertNameSafe(entry.name)
    const abs = path.resolve(destAbs, ...entry.name.split('/'))
    if (abs !== destAbs && !abs.startsWith(destAbs + path.sep)) {
      throw new ArchiveError(`Invalid backup archive: entry escapes destination: ${entry.name}`)
    }
    if (entry.type === TYPE_DIR) {
      fs.mkdirSync(abs, { recursive: true })
      continue
    }
    // Refuse to overwrite an existing symlink or directory with a file.
    try {
      const stat = fs.lstatSync(abs)
      if (stat.isSymbolicLink() || stat.isDirectory()) {
        throw new ArchiveError(`Invalid backup archive: cannot replace existing ${stat.isSymbolicLink() ? 'symlink' : 'directory'} at ${entry.name}`)
      }
    } catch (err) {
      if (err.code !== 'ENOENT' && err.code !== 'ENOTDIR') throw err
    }
    fs.mkdirSync(path.dirname(abs), { recursive: true })
    fs.writeFileSync(abs, entry.data)
    extracted.push({ rel: entry.name, abs })
  }
  return extracted
}

function gunzipStrict(gzBuf) {
  let tar
  try { tar = zlib.gunzipSync(Buffer.from(gzBuf)) } catch (err) { throw new ArchiveError('Invalid backup archive: not gzip') }
  return tar
}
