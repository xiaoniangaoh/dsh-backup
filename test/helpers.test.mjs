/**
 * dsh-backup — shared test helpers.
 *
 * Builds a fake DSH home with a tiny file tree, a no-op fetchImpl, and a
 * minimal ctx that satisfies the Host service's inject surface.
 */

import assert from 'node:assert'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'

export function makeTmpHome(subdirs = [], files = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-ghb-test-'))
  const home = path.join(root, '.dsh')
  fs.mkdirSync(home, { recursive: true })
  for (const rel of subdirs) fs.mkdirSync(path.join(home, rel), { recursive: true })
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(home, rel)
    fs.mkdirSync(path.dirname(abs), { recursive: true })
    fs.writeFileSync(abs, content, 'utf8')
  }
  return { root, home }
}

export function removeTmpHome(dir) {
  try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* best effort */ }
}

export function makeCtx(options = {}) {
  const { configEditor, get = () => undefined } = options
  const injectHandlers = []
  const disposes = []
  let disposed = false
  const ctx = {
    inject(services, handler) {
      injectHandlers.push({ services, handler })
      if (Array.isArray(services) && services.includes('configEditor') && configEditor) {
        handler({ configEditor })
      }
      return ctx
    },
    on(event, handler) {
      if (event === 'dispose') disposes.push(handler)
      return ctx
    },
    get,
    disposed() { return disposed },
    dispose() {
      disposed = true
      for (const h of disposes) try { h() } catch { /* best effort */ }
    },
  }
  return { ctx, injectHandlers, disposes }
}

export function assertThrowsAsync(fn, code, messageContains) {
  return assert.rejects(fn, (err) => {
    assert.strictEqual(err.code, code)
    if (messageContains !== undefined) {
      assert.ok(String(err.message).includes(messageContains),
        `expected message to include ${JSON.stringify(messageContains)}, got ${err.message}`)
    }
    return true
  })
}

export function assertDeepEqual(actual, expected, message) {
  assert.deepStrictEqual(actual, expected, message)
}

export function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}

export function nowFixed() {
  return new Date('2026-12-19T03:00:00.000Z')
}

export const DEFAULT_NOW = nowFixed()
