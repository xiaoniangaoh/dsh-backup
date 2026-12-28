# DSH Backup (dsh-backup)

**English** | [简体中文](README.md)

A DSH plugin that backs up memory, plugin configuration, installed plugins, and DSH settings. **Local directory is the default target**; exporting an archive, WebDAV, S3, OneDrive, OpenList and GitHub upload are optional extra targets. Includes scheduled cron backups, secret redaction, retention, and a rescue CLI.

> **GitHub upload is optional.** Configure `backend: "github"` (plus `repo`, `branch`, `tokenRef`) only if you want the additional GitHub upload. A local backup needs no account or token.

> **Warning:** Only back up to a repository you control and treat as private. Backup archives can contain notes and settings. Review the archive before uploading to any shared repository.

## What it backs up

| Scope | What | Where (under `~/.dsh`) |
|-------|------|------------------------|
| `memory` | Notes, records, scenes | `memory/` (runtime models and caches excluded) |
| `config` | Plugin configuration | `profiles/desktop/cordis.patch.yml` |
| `plugins` | Installed plugin manifests | `profiles/desktop/package.json`, `package-lock.json`, `pnpm-lock.yaml`, `yarn.lock` |
| `settings` | DSH settings files | Known settings snapshots under `storages/` and dotfiles |

## What is never backed up

- `.credentials.yaml`, `relay.json`, `relay-device-credentials.json`
- `.dsh-github-backup/**` (this plugin's own auth/history/config)
- `.dsh-github-connect/**`
- `**/auth.json` (anywhere)
- `.env`, `.env.*`, `*.pem`, `*.key`, `id_rsa*`
- Runtime/usage files, logs, memory DB `wal`/`shm`
- Anything matching user `excludePatterns`

## Configuration fields

| Field | Default | Meaning |
|-------|---------|---------|
| `repo` | `""` | `owner/private-repo` for the optional GitHub upload (`backend: "github"`). Not used by other backends. |
| `branch` | `"main"` | Branch inside the repository (GitHub upload only). |
| `tokenRef` | `""` | Credential reference name resolved by DSH credentials (e.g. `GH_PAT`, GitHub upload only). Leave empty to fall back to a local auth file. Tokens are never stored in the config. |
| `scopes` | `["memory","config","plugins","settings"]` | Which scopes to include. |
| `schedule` | `""` | 5-field cron in local time, e.g. `0 3 * * *`. Empty disables automatic backups. |
| `retention` | `30` | Keep at most this many recent versions. `0` keeps every version. |
| `redactSecrets` | `true` | Best-effort redaction of secret-looking values in text snapshots. |
| `excludePatterns` | `memory/runtime/**`, `memory/models/**`, `*.log` | Glob patterns relative to `~/.dsh` that are never backed up. |
| `includePatterns` | `[]` | Optional allowlist: when non-empty, only paths matching these globs (relative to `~/.dsh`) are considered for backup (after `excludePatterns` is applied). |
| `backend` | `"local"` | Backup location: `local` (default), `archive` (export .tar.gz), `webdav`, `s3`, `onedrive`, `openlist`, or `github` (optional upload). |
| `backendConfig` | `{}` | Non-secret backend options (e.g. `localDir`, `baseUrl`, `bucket`, `driveId`). Secrets go in `*Ref` credential-reference fields — see below. |
| `pluginName` | `""` | Reserved config field, currently unused (no UI control; kept for config compatibility). |
| `lfsEnabled` | `false` | When true, files larger than `lfsThreshold` are stored via Git LFS pointers instead of inline. |
| `lfsThreshold` | `5242880` (5 MiB) | Size in bytes above which a file is stored via Git LFS when `lfsEnabled` is true. |

Credential precedence at backup time: `tokenRef` → credentials service → local `~/.dsh/.dsh-github-backup/auth.json` → `~/.dsh/.dsh-github-connect/auth.json`.

### Credential references for optional backends

`backendConfig` must never contain raw secrets. For backends that need a credential, put a credential reference name (the same names stored in the DSH credentials manager, environment-variable style such as `S3_SECRET_ACCESS_KEY`) in the matching `*Ref` field. The host resolves it through the DSH credentials service at use time and never writes the value back into config or `state()`.

| Backend | Non-secret fields | Credential reference fields |
|---------|-------------------|-----------------------------|
| `webdav` | `baseUrl`, `username`, `pathPrefix` | `passwordRef` |
| `s3` | `endpoint`, `region`, `bucket`, `prefix` | `accessKeyIdRef`, `secretAccessKeyRef` |
| `onedrive` | `driveId`, `itemPath`, `baseUrl` | `tokenRef` |
| `openlist` | `baseUrl`, `pathPrefix` | `tokenRef` |

Example S3: `{"endpoint":"https://s3.example.com","region":"us-east-1","bucket":"my-backups","accessKeyIdRef":"S3_ACCESS_KEY_ID","secretAccessKeyRef":"S3_SECRET_ACCESS_KEY"}`.

`DSH_HOME` (when set) is used directly as the DSH data root (it already is `~/.dsh`); when unset the plugin falls back to `<user home>/.dsh`.

## Backup format

Archives are named:

```
backups/dsh-backup-<UTC>-<scopehash>-<manifesthash>.tar.gz
```

- `<UTC>` — backup start time, `YYYYMMDDTHHMMSSZ`
- `<scopehash>` — hex of the scope set (identical scopes dedupe)
- `<manifesthash>` — first 12 hex of the manifest sha256

Each `.tar.gz` contains `backup-manifest.json` first, then one entry per file with `sha256` and `size`. The manifest is verified on restore before anything is written.

## Behavior

- **Idempotent skip:** If the latest archive already has the same name (same time, scopes, manifest hash), the backup is skipped and the existing version is reported.
- **Retention:** After each backup, versions beyond `retention` are deleted from the repository.
- **Cron:** Runs only while DSH is running; timers are unref'd so they do not keep the process alive.
- **Restore:** Overwrites existing files in `~/.dsh`. Redacted files are skipped. Symlink and directory targets cannot be replaced. Restored files are sha256-verified against the manifest before being copied.
- **SQLite WAL caveat:** If DSH has a SQLite database open in WAL mode, the `memory/` snapshot may capture a mid-checkpoint state. Restore is still file-consistent, but prefer restoring when DSH is stopped or idle.
- **Redaction:** Best-effort, structure-keyed. `path`, `backfillPaths`, `defaultMaxTokens`, `tokenSaver` and similar are never redacted.

## Backup progress

During a backup, `runBackup()` reports staged progress; the snapshot is exposed through the remote `state()` as the `progress` field:

```
starting → collecting → packing → compressing → uploading → retention → done / failed
```

Snapshot fields:

| Field | Meaning |
|------|---------|
| `phase` | Current phase: starting, collecting, packing, compressing, uploading, retention, done, failed |
| `percent` | Completion percentage (0..100) |
| `filesDone` / `filesTotal` | Collected / total file count |
| `packageSize` | Archive size (bytes) |
| `uploadedBytes` / `uploadTotalBytes` | Uploaded / total upload bytes; null for the local backend |
| `uploadSpeedBps` | Bytes per second |
| `backend` / `cloud` | Backend id and whether it is a cloud backend |
| `message` | Hint (error message on failure) |

**Honest semantics:**

- The rate measures bytes handed to the transport (the staging path), not link-level throughput; Node's fetch does not expose how many bytes reached the peer.
- The archive is buffered in memory before upload starts.
- The local backend shows no upload total or speed (`uploadTotalBytes` is null); cloud backends (GitHub, WebDAV, OneDrive, OpenList) do.
- The archive-export backend is a single-point report because `createTarGz` is synchronous.

**Streaming upload:** GitHub sends the JSON body as a stream with base64 content (contents API); WebDAV, OneDrive, and OpenList stream the archive body. Without an `onProgress` callback the original Buffer body is used unchanged.

## Remote API (Typert)

| Method | Parameters | Result |
|--------|------------|--------|
| `backup` | none | `BackupResult` |
| `listVersions` | none | `ListVersionsResult` |
| `restore` | `{ version }` (optional) | `RestoreResult` |
| `state` | none | `State` |
| `schedule` | `{ action }` optional (`status`\|`enable`\|`disable`) | `ScheduleResult` |
| `setConfig` | `{ patch }` (required) | `ConfigView` |

Invocation IDs: `dsh-backup#dshBackup/<method>`.

## Rescue CLI

When the plugin UI cannot be used, `rescue/rescue.mjs` downloads and verifies a backup version directly:

```
node rescue/rescue.mjs dsh-backup-20261219T030000Z-....tar.gz --repo owner/repo --branch main
```

Token resolution: `GH_PAT` env → `~/.dsh/.dsh-github-backup/auth.json` → `~/.dsh/.dsh-github-connect/auth.json`. Never uploads, never prompts, never writes a token.

## Removed / not implemented features

- No local encryption (`mode`, `encryptLocal` were removed). Rely on repository privacy instead.
- No real GitHub upload/restore is performed in offline verification; the plugin targets `api.github.com` at runtime.
- No webhook, email, or Slack notifications.

## Install

Install via the plugin bundle (target `dsh-backup`), then enable it if needed. Verify `cordis.patch.yml` has a single row for this plugin.

## License

MIT
