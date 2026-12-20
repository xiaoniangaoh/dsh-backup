/**
 * dsh-github-backend — Amazon S3-compatible backend (SigV4).
 *
 * Pure Node crypto SigV4 implementation modeled on dsh-token-gist/sync.js.
 * Secrets (access key id / secret access key) are never stored in the plugin
 * config: the caller passes resolved credentials. Only endpoint, region,
 * bucket, and prefix live in backendConfig.
 *
 * All network calls go through an injected `fetchImpl`.
 */

import crypto from 'node:crypto'

function fail(code, message) {
  const err = new Error(message)
  err.code = code
  return err
}

function sha256Hex(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex')
}

function hmac(key, data) {
  return crypto.createHmac('sha256', key).update(data).digest()
}

function hexEncode(buf) {
  return Buffer.from(buf).toString('hex')
}

function isoDate(date) {
  return date.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z')
}

function shortIsoDate(date) {
  return date.toISOString().slice(0, 10)
}

/** SigV4 signing for an AWS-style request. */
function signRequest({ method, host, path, query, headers, body, accessKeyId, secretAccessKey, region, service = 's3', date }) {
  const amzDate = isoDate(date)
  const dateStamp = shortIsoDate(date)
  const canonicalUri = path || '/'
  const canonicalQueryString = query || ''
  const payloadHash = sha256Hex(Buffer.isBuffer(body) ? body : Buffer.from(body || '', 'utf8'))

  const signedHeaders = Object.keys(headers).map((k) => k.toLowerCase()).sort().join(';')
  const canonicalHeaders = Object.keys(headers)
    .map((k) => `${k.toLowerCase()}:${String(headers[k]).trim()}`)
    .sort()
    .join('\n') + '\n'

  const canonicalRequest = [
    method,
    canonicalUri,
    canonicalQueryString,
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join('\n')

  const algorithm = 'AWS4-HMAC-SHA256'
  const credentialScope = `${dateStamp}/${region}/${service}/aws4_request`
  const stringToSign = [
    algorithm,
    amzDate,
    credentialScope,
    sha256Hex(Buffer.from(canonicalRequest, 'utf8')),
  ].join('\n')

  const kDate = hmac(Buffer.from(`AWS4${secretAccessKey}`, 'utf8'), dateStamp)
  const kRegion = hmac(kDate, region)
  const kService = hmac(kRegion, service)
  const kSigning = hmac(kService, 'aws4_request')
  const signature = hexEncode(hmac(kSigning, Buffer.from(stringToSign, 'utf8')))

  const authorization = [
    `${algorithm} Credential=${accessKeyId}/${credentialScope}`,
    `SignedHeaders=${signedHeaders}`,
    `Signature=${signature}`,
  ].join(', ')

  return { ...headers, Authorization: authorization, 'X-Amz-Date': amzDate, 'X-Amz-Content-Sha256': payloadHash }
}

/** Parse an S3 ListBucketResult XML into {name, size, lastModified} entries. */
function parseListBucket(xml) {
  const entries = []
  const keyRegex = /<Key>([\s\S]*?)<\/Key>/gi
  let match
  while ((match = keyRegex.exec(xml)) !== null) {
    let key = match[1]
    try { key = decodeURIComponent(key) } catch { /* keep raw */ }
    const start = match.index
    const chunk = xml.slice(start, start + 600)
    const sizeMatch = chunk.match(/<Size>(\d+)<\/Size>/)
    const dateMatch = chunk.match(/<LastModified>([\s\S]*?)<\/LastModified>/)
    entries.push({
      key,
      size: sizeMatch ? Number(sizeMatch[1]) : null,
      lastModified: dateMatch ? dateMatch[1] : null,
    })
  }
  return entries
}

/** S3 backend factory. */
export function createS3Backend({ endpoint, region, bucket, prefix = '', accessKeyId, secretAccessKey } = {}, fetchImpl) {
  if (!endpoint) throw fail('invalid_config', 'S3 endpoint is required.')
  if (!region) throw fail('invalid_config', 'S3 region is required.')
  if (!bucket) throw fail('invalid_config', 'S3 bucket is required.')
  if (!accessKeyId) throw fail('invalid_config', 'S3 access key id is required.')
  if (!secretAccessKey) throw fail('invalid_config', 'S3 secret access key is required.')

  const base = String(endpoint).replace(/\/$/, '')
  const pfx = String(prefix || '').replace(/^\/+/, '').replace(/\/+$/, '')
  const host = new URL(base).host
  const pathStyle = !base.includes(`${bucket}.`) // force path-style unless bucket is in host

  return {
    id: 's3',
    label: 'Amazon S3',
    capabilities: { list: true, get: true, delete: true, publicUrl: false },

    /** Build the object URL. */
    objectUrl(key) {
      const encodedKey = encodeURIComponent(key)
      if (pathStyle) return `${base}/${bucket}/${encodedKey}`
      return `${base}/${encodedKey}`
    },

    /** List `.tar.gz` objects under the prefix, newest first by LastModified then name. */
    async list() {
      const prefixQuery = pfx ? `?list-type=2&prefix=${encodeURIComponent(pfx)}` : '?list-type=2'
      const url = `${base}/${bucket}${prefixQuery}`
      const date = new Date()
      const signedHeaders = signRequest({
        method: 'GET', host, path: `/${bucket}${prefixQuery}`, query: prefixQuery,
        headers: { Host: host }, body: undefined,
        accessKeyId, secretAccessKey, region, date,
      })
      const response = await fetchImpl(url, { method: 'GET', headers: signedHeaders })
      if (!response.ok) {
        const err = fail('network', `S3 ListObjects failed: HTTP ${response.status}`)
        err.status = response.status
        throw err
      }
      const xml = await response.text()
      const entries = parseListBucket(xml)
      return entries
        .filter((e) => e.key.endsWith('.tar.gz'))
        .map((e) => ({ name: e.key.split('/').pop(), path: e.key, size: e.size, mtimeMs: e.lastModified ? new Date(e.lastModified).getTime() : null, downloadUrl: null, updatedAt: e.lastModified || null }))
        .sort((a, b) => {
          if (a.updatedAt && b.updatedAt) {
            if (a.updatedAt > b.updatedAt) return -1
            if (a.updatedAt < b.updatedAt) return 1
          }
          return b.name > a.name ? -1 : b.name < a.name ? 1 : 0
        })
    },

    /** Download object bytes. */
    async get(key) {
      const url = this.objectUrl(key)
      const date = new Date()
      const signedHeaders = signRequest({
        method: 'GET', host, path: `/${encodeURIComponent(key)}`, query: '',
        headers: { Host: host }, body: undefined,
        accessKeyId, secretAccessKey, region, date,
      })
      const response = await fetchImpl(url, { method: 'GET', headers: signedHeaders })
      if (!response.ok) {
        const err = fail('network', `S3 GET failed: HTTP ${response.status}`)
        err.status = response.status
        throw err
      }
      return Buffer.from(await response.arrayBuffer())
    },

    /** Upload object bytes. */
    async put(key, buf) {
      const url = this.objectUrl(key)
      const date = new Date()
      const signedHeaders = signRequest({
        method: 'PUT', host, path: `/${encodeURIComponent(key)}`, query: '',
        headers: { Host: host, 'Content-Type': 'application/octet-stream' }, body: buf,
        accessKeyId, secretAccessKey, region, date,
      })
      const response = await fetchImpl(url, { method: 'PUT', headers: signedHeaders, body: buf })
      if (!response.ok) {
        const err = fail('network', `S3 PUT failed: HTTP ${response.status}`)
        err.status = response.status
        throw err
      }
    },

    /** Delete object. */
    async delete(key) {
      const url = this.objectUrl(key)
      const date = new Date()
      const signedHeaders = signRequest({
        method: 'DELETE', host, path: `/${encodeURIComponent(key)}`, query: '',
        headers: { Host: host }, body: undefined,
        accessKeyId, secretAccessKey, region, date,
      })
      const response = await fetchImpl(url, { method: 'DELETE', headers: signedHeaders })
      if (!response.ok) {
        const err = fail('network', `S3 DELETE failed: HTTP ${response.status}`)
        err.status = response.status
        throw err
      }
    },
  }
}
