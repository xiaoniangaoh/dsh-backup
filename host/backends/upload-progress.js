/**
 * dsh-backup — upload progress accounting and streaming upload helper.
 *
 * The archive is built in memory as a Buffer. When a caller passes an
 * upload-progress callback the backends hand that Buffer to the transport as a
 * readable stream instead of a Buffer, so every chunk produced is counted and
 * a throughput figure can be reported. Without a callback the original Buffer
 * body is used unchanged, which keeps existing callers and tests byte-identical.
 *
 * The counter measures the rate at which bytes are handed to the transport (the
 * staging/throughput path). It is not a link-level throughput measurement:
 * Node's fetch does not expose how many bytes have reached the peer, and the
 * archive is buffered in memory before upload starts.
 */

import { Readable } from 'node:stream'

export const REDACTED = '[REDACTED]'

/** Format bytes with a binary unit (1024-based), e.g. 1.5 MB. */
export function formatBytes(bytes) {
  const value = Number(bytes)
  if (!Number.isFinite(value) || value <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  const index = Math.min(units.length - 1, Math.floor(Math.log(value) / Math.log(1024)))
  const scaled = value / Math.pow(1024, index)
  const digits = scaled >= 100 || index === 0 ? 0 : scaled >= 10 ? 1 : 2
  return `${scaled.toFixed(digits)} ${units[index]}`
}

/** Format bytes per second using the same unit selection as formatBytes. */
export function formatSpeed(bytesPerSecond) {
  const value = Number(bytesPerSecond)
  if (!Number.isFinite(value) || value <= 0) return '—'
  return `${formatBytes(value)}/s`
}

/** Clamp a percentage into 0..100, mapping non-finite input to 0. */
export function clampPercent(percent) {
  const value = Number(percent)
  if (!Number.isFinite(value)) return 0
  return Math.max(0, Math.min(100, value))
}

const DEFAULT_CHUNK_SIZE = 64 * 1024

/**
 * Convert a Buffer into a readable stream yielding fixed-size slices, so the
 * progress callback observes real chunk boundaries instead of one final chunk.
 * `onChunk` is called with the byte length before the slice is handed over.
 */
export function bufferToStream(buffer, onChunk, chunkSize = DEFAULT_CHUNK_SIZE) {
  const data = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer)
  const size = Math.max(1, Number(chunkSize) || DEFAULT_CHUNK_SIZE)
  let offset = 0
  async function* iterable() {
    while (offset < data.length) {
      const end = Math.min(data.length, offset + size)
      const chunk = data.subarray(offset, end)
      offset = end
      if (typeof onChunk === 'function') onChunk(chunk.length)
      yield chunk
    }
  }
  return Readable.from(iterable())
}

/**
 * Body/init pair for a fetch upload. Without a callback the Buffer body is
 * returned untouched (identical request bytes); with one the buffer is streamed
 * and `duplex: 'half'` is set for runtimes that require it.
 */
export function uploadBody(buffer, onUploadProgress) {
  if (typeof onUploadProgress !== 'function') return { body: buffer, init: {} }
  return { body: bufferToStream(buffer, onUploadProgress), init: { duplex: 'half' } }
}

/**
 * GitHub's contents API wants a JSON document with a base64 `content` field.
 * Build it as an async iterable so the base64 is sliced off the wire instead of
 * assembled into one huge string; the final count is corrected by the caller.
 */
export function githubJsonStream(buffer, { message, branch, onChunk, chunkSize = DEFAULT_CHUNK_SIZE } = {}) {
  const data = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer)
  const base64 = data.toString('base64')
  const prefix = `{"message":${JSON.stringify(message)},"content":"`
  const suffix = `","branch":${JSON.stringify(branch)}}`
  const size = Math.max(1, Number(chunkSize) || DEFAULT_CHUNK_SIZE)
  let index = 0
  let prefixDone = false
  const padding = base64.length - base64.replace(/=+$/, '').length
  async function* iterable() {
    if (!prefixDone) {
      prefixDone = true
      yield prefix
    }
    let decoded = 0
    while (index < base64.length) {
      const end = Math.min(base64.length, index + size)
      const piece = base64.slice(index, end)
      index = end
      decoded += Math.floor(piece.length / 4) * 3 - (index === base64.length ? padding : 0)
      if (typeof onChunk === 'function') onChunk(decoded)
      yield piece
    }
    yield suffix
  }
  return iterable()
}

const PHASE_WEIGHTS = {
  starting: 0,
  collecting: 0,
  packing: 10,
  compressing: 15,
  uploading: 15,
  retention: 96,
  done: 100,
  skipped: 100,
}

function safeNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function percentFor(phase, filesDone, filesTotal, uploadedBytes, uploadTotalBytes) {
  if (phase === 'done' || phase === 'skipped') return 100
  if (phase === 'uploading' && uploadTotalBytes > 0) {
    return 15 + 80 * clampPercent((uploadedBytes / uploadTotalBytes) * 100) / 100
  }
  if (phase === 'retention') return 96
  if (phase === 'compressing') return 15
  if (phase === 'packing') return 10 + (filesTotal > 0 ? (filesDone / filesTotal) * 5 : 0)
  if (phase === 'collecting') return filesTotal > 0 ? (filesDone / filesTotal) * 10 : 0
  return PHASE_WEIGHTS[phase] || 0
}

/**
 * Build a JSON-safe progress reporter.
 *
 * The snapshot is a flat object with exactly the fields the UI and the remote
 * `state()` payload expose. Every numeric field is null when unknown so the
 * identity codec never sees NaN/Infinity.
 */
export function createProgressReporter(options = {}) {
  const onProgress = typeof options.onProgress === 'function' ? options.onProgress : () => {}
  const now = typeof options.now === 'function' ? options.now : () => new Date()
  const backend = options.backend || null
  const cloud = options.cloud === true
  let filesTotal = Math.max(0, Number(options.filesTotal) || 0)
  let bytesTotal = Math.max(0, Number(options.bytesTotal) || 0)

  let phase = 'starting'
  let filesDone = 0
  let bytesDone = 0
  let packageSize = null
  let uploadedBytes = 0
  let uploadTotalBytes = null
  let speedBps = 0
  let message = null
  let failedPercent = 0
  let last = null

  function snapshot() {
    let percent
    if (phase === 'failed') percent = failedPercent
    else percent = percentFor(phase, filesDone, filesTotal, uploadedBytes, uploadTotalBytes)
    return {
      phase,
      percent: Math.round(clampPercent(percent) * 100) / 100,
      filesDone,
      filesTotal,
      bytesDone,
      bytesTotal,
      packageSize,
      uploadedBytes,
      uploadTotalBytes,
      uploadSpeedBps: Math.round(speedBps),
      backend,
      cloud,
      message,
      updatedAt: now().toISOString(),
    }
  }

  function emit() {
    const snap = snapshot()
    onProgress(snap)
    return snap
  }

  return {
    snapshot,
    setTotals(totalFiles, totalBytes) {
      filesTotal = Math.max(0, Number(totalFiles) || 0)
      bytesTotal = Math.max(0, Number(totalBytes) || 0)
      return emit()
    },
    setPhase(nextPhase, nextMessage) {
      phase = nextPhase
      if (nextMessage !== undefined) message = nextMessage
      return emit()
    },
    setFiles(done, bytes) {
      filesDone = Math.max(0, Number(done) || 0)
      bytesDone = Math.max(0, Number(bytes) || 0)
      return emit()
    },
    setPackageSize(bytes) {
      packageSize = safeNumber(bytes)
      return emit()
    },
    startUpload(totalBytes) {
      uploadTotalBytes = safeNumber(totalBytes)
      uploadedBytes = 0
      speedBps = 0
      phase = 'uploading'
      message = null
      last = { at: now().getTime(), bytes: 0 }
      return emit()
    },
    chunk(bytes) {
      const size = safeNumber(bytes)
      if (size === null || size <= 0) return snapshot()
      uploadedBytes += size
      if (uploadTotalBytes !== null && uploadedBytes > uploadTotalBytes) uploadedBytes = uploadTotalBytes
      const at = now().getTime()
      if (last && at > last.at) {
        const dt = (at - last.at) / 1000
        const db = uploadedBytes - last.bytes
        if (dt > 0 && db > 0) speedBps = db / dt
      }
      last = { at, bytes: uploadedBytes }
      return emit()
    },
    finishUpload(finalBytes) {
      if (finalBytes !== undefined && finalBytes !== null) {
        const size = safeNumber(finalBytes)
        if (size !== null) uploadedBytes = size
      }
      if (uploadTotalBytes !== null && uploadedBytes > uploadTotalBytes) uploadedBytes = uploadTotalBytes
      speedBps = 0
      phase = 'uploading'
      return emit()
    },
    done(result) {
      if (result && result.skipped) {
        phase = 'skipped'
        message = 'skipped'
      } else {
        phase = 'done'
        message = null
      }
      speedBps = 0
      if (uploadTotalBytes !== null) uploadedBytes = uploadTotalBytes
      return emit()
    },
    failed(err) {
      failedPercent = percentFor(phase, filesDone, filesTotal, uploadedBytes, uploadTotalBytes)
      phase = 'failed'
      speedBps = 0
      message = err && err.message ? String(err.message) : 'Backup failed'
      return emit()
    },
  }
}

/** Convert a reporter snapshot into the minimal JSON-safe shape published by state(). */
export function progressSnapshotToJson(snapshot) {
  if (!snapshot) return null
  return {
    phase: snapshot.phase || 'starting',
    percent: safeNumber(snapshot.percent),
    filesDone: safeNumber(snapshot.filesDone),
    filesTotal: safeNumber(snapshot.filesTotal),
    bytesDone: safeNumber(snapshot.bytesDone),
    bytesTotal: safeNumber(snapshot.bytesTotal),
    packageSize: safeNumber(snapshot.packageSize),
    uploadedBytes: safeNumber(snapshot.uploadedBytes),
    uploadTotalBytes: safeNumber(snapshot.uploadTotalBytes),
    uploadSpeedBps: safeNumber(snapshot.uploadSpeedBps),
    backend: snapshot.backend || null,
    cloud: snapshot.cloud === true,
    message: snapshot.message || null,
    updatedAt: snapshot.updatedAt || null,
  }
}
