/**
 * dsh-backup — best-effort secret redaction for text snapshots.
 *
 * Redaction keys off structured content (JSON trees or `key: value` lines),
 * never off substrings, so keys like `path`, `backfillPaths`,
 * `defaultMaxTokens`, and `tokenSaver` are left untouched.
 */

export const REDACTED = '[REDACTED]'

// Exact normalized keys (lowercase, non-alphanumerics stripped) that are secret.
const SECRET_KEYS = new Set([
  'token', 'tokens', 'accesstoken', 'refreshtoken', 'authtoken', 'idtoken', 'bearertoken',
  'gisttoken', 'apitoken', 'githubtoken', 'ghtoken', 'apikey', 'apikeys', 'apikeyvalue',
  'secret', 'secrets', 'clientsecret', 'clientsecrets', 'secretkey', 'password', 'passwords',
  'passwd', 'pwd', 'passphrase', 'passcode', 'pin', 'credentials', 'credential',
  'authorization', 'authheader', 'cookie', 'cookies', 'setcookie', 'webhook', 'webhookurl',
  'webhooksecret', 'privatekey', 'privatekeys', 'accesskey', 'accesskeyid',
  'signingkey', 'signingkeys', 'connectionstring', 'dsn', 'sshkey', 'gpgkey', 'pgpkey',
  'encryptionkey', 'masterkey', 'pat', 'pats', 'sessiontoken', 'accesstokenvalue',
])

// Keys that must never be redacted even though a word looks secret.
const NEVER_KEYS = new Set([
  'path', 'paths', 'backfillpaths', 'defaultmaxtokens', 'maxtokens', 'tokentype', 'tokenname',
  'tokenprefix', 'tokenlimit', 'tokencount', 'tokencount', 'tokenref', 'tokenrefvalue',
  'tokensaver', 'tokenizer', 'tokenizerpath', 'passwordref', 'passwordpath', 'keyname', 'keyid',
  'keytype', 'keypath', 'publickey', 'publickeys', 'publickeypath', 'author', 'authors',
  'authority', 'authmode', 'authtype', 'secretname', 'secretref', 'secretpath', 'keyword',
  'keywords', 'name', 'id', 'type', 'count', 'total', 'totalcount',
])

// Keys whose every child value is redacted.
const SECRET_CONTAINERS = new Set([
  'secrets', 'secret', 'credentials', 'credential', 'tokens', 'keys', 'auth', 'authorization',
  'headers', 'cookies', 'env', 'environment',
])

function normalizeKey(key) {
  return String(key).trim().toLowerCase().replace(/[^a-z0-9]/g, '')
}

/** True when the key names a secret value (not a reference, path, or counter). */
export function isSecretKey(key) {
  if (typeof key !== 'string' || key.trim() === '') return false
  const normalized = normalizeKey(key)
  if (NEVER_KEYS.has(normalized)) return false
  if (SECRET_KEYS.has(normalized)) return true
  // Compound: contains a secret token word but is not in the exception list.
  // e.g. `openaiApiKey`, `githubToken`, `clientSecret`, `authToken`.
  const last = [...normalized].slice(-7)
  void last
  const camelMatch = /([a-z])([A-Z])/
  if (camelMatch.test(key)) {
    const parts = key.split(/(?=[A-Z])/).filter(Boolean)
    const lastWord = parts[parts.length - 1] || ''
    const joined = normalizeKey(lastWord)
    if (joined === 'token' || joined === 'secret' || joined === 'password' || joined === 'passwd'
      || joined === 'pwd' || joined === 'apikey' || joined === 'passphrase' || joined === 'passcode') {
      return true
    }
  }
  return false
}

/** True when every string/number beneath this key should be redacted. */
export function isSecretContainer(key) {
  if (typeof key !== 'string') return false
  const normalized = normalizeKey(key)
  return SECRET_CONTAINERS.has(normalized)
}

function redactValue(value, key, containerForce) {
  if (typeof value === 'string') {
    if ((containerForce || isSecretKey(key)) && value.trim() !== '') return REDACTED
    return value
  }
  if (typeof value === 'number') {
    if ((containerForce || isSecretKey(key)) && Number.isFinite(value)) return REDACTED
    return value
  }
  if (typeof value === 'boolean' || value === null || value === undefined) return value
  return value
}

function redactTree(node, key, containerForce) {
  if (node === null || node === undefined) return { value: node, changed: false }
  if (typeof node !== 'object') {
    const redacted = redactValue(node, key, containerForce)
    if (redacted === node) return { value: node, changed: false }
    return { value: redacted, changed: true }
  }
  if (Array.isArray(node)) {
    const force = containerForce || isSecretKey(key)
    let changed = false
    const out = node.map((item) => {
      const result = redactTree(item, key, force)
      if (result.changed) changed = true
      return result.value
    })
    return { value: changed ? out : node, changed }
  }
  const force = containerForce || isSecretKey(key)
  let changed = false
  const out = {}
  for (const [childKey, childValue] of Object.entries(node)) {
    const result = redactTree(childValue, childKey, force || isSecretContainer(key))
    if (result.changed) changed = true
    out[childKey] = result.value
  }
  if (!changed) return { value: node, changed: false }
  return { value: out, changed: true }
}

function tryRedactJsonText(text) {
  const trimmed = text.trim()
  if (!trimmed || (trimmed[0] !== '{' && trimmed[0] !== '[')) return null
  let parsed
  try { parsed = JSON.parse(text) } catch { return null }
  const result = redactTree(parsed, '', false)
  if (!result.changed) return null
  return JSON.stringify(result.value, null, 2)
}

const KEY_VALUE_RE = /^(\s*(?:-\s+)?)(["']?)([A-Za-z0-9_.\-$]+)\2(\s*[:=]\s*)([\s\S]*)$/
const COMMENT_RE = /^\s*(#|$)/

/**
 * Redact secret-looking values from a YAML-ish or JSON-ish text snapshot.
 * Returns the input unchanged when nothing was redacted.
 */
export function redactText(text) {
  if (typeof text !== 'string' || text === '') return text
  const json = tryRedactJsonText(text)
  if (json !== null) return json
  return redactLines(text)
}

function redactLines(text) {
  const lines = text.split('\n')
  let changed = false
  const out = lines.map((line) => {
    if (COMMENT_RE.test(line)) return line
    const match = line.match(KEY_VALUE_RE)
    if (!match) return line
    const [, indent, , key, separator, rawValue] = match
    if (!isSecretKey(key) && !isSecretContainer(key)) return line
    const value = rawValue.trim()
    if (value === '' || value === '~' || value === 'null' || value === '""' || value === "''") return line
    // Quoted strings: replace the whole value with a quoted redaction.
    changed = true
    return `${indent}"${key}"${separator}"${REDACTED}"`
  })
  return changed ? out.join('\n') : text
}
