# DSH 备份（dsh-backup）

[English](README.en.md) | **简体中文**

DSH 插件，用于备份记忆、插件配置、已安装插件与 DSH 设置。**默认备份到本地目录**；导出压缩包、WebDAV、S3、OneDrive、OpenList 与 GitHub 上传都是可选的附加目标。内置定时 Cron 备份、敏感信息脱敏、保留版本策略与救援 CLI。

> **GitHub 上传是可选功能。** 仅当你希望额外上传到 GitHub 时，才需要配置 `backend: "github"`（以及 `repo`、`branch`、`tokenRef`）。本地备份不需要任何账号或令牌。

> **警告：** 请只备份到你本人可控、且视为私有的仓库。备份归档可能包含笔记与设置。上传到任何共享仓库前，请先检查归档内容。

## 备份范围

| 范围 | 内容 | 位置（`~/.dsh` 下） |
|------|------|---------------------|
| `memory` | 笔记、记录、场景 | `memory/`（排除运行时模型与缓存） |
| `config` | 插件配置 | `profiles/desktop/cordis.patch.yml` |
| `plugins` | 已安装插件清单 | `profiles/desktop/package.json`、`package-lock.json`、`pnpm-lock.yaml`、`yarn.lock` |
| `settings` | DSH 设置文件 | `storages/` 下已知的设置快照与点文件 |

## 永不备份的内容

- `.credentials.yaml`、`relay.json`、`relay-device-credentials.json`
- `.dsh-github-backup/**`（本插件自己的授权/历史/配置）
- `.dsh-github-connect/**`
- `**/auth.json`（任意位置）
- `.env`、`.env.*`、`*.pem`、`*.key`、`id_rsa*`
- 运行时/用量文件、日志、记忆数据库的 `wal`/`shm`
- 匹配用户 `excludePatterns` 的任何内容

## 配置字段

| 字段 | 默认值 | 含义 |
|------|--------|------|
| `repo` | `""` | 可选的 GitHub 上传目标（`backend: "github"`），形如 `owner/private-repo`。其他后端不使用。 |
| `branch` | `"main"` | 仓库内分支（仅 GitHub 上传）。 |
| `tokenRef` | `""` | 由 DSH 凭据解析的引用名称（例如 `GH_PAT`，仅 GitHub 上传）。留空则回退到本地 auth 文件。令牌从不保存在配置里。 |
| `scopes` | `["memory","config","plugins","settings"]` | 要包含的范围。 |
| `schedule` | `""` | 5 字段 Cron 表达式，按本地时间，例如 `0 3 * * *`。留空禁用自动备份。 |
| `retention` | `30` | 最多保留最近多少个版本。`0` 表示全部保留。 |
| `redactSecrets` | `true` | 对文本快照中疑似密钥的值做尽力脱敏。 |
| `excludePatterns` | `memory/runtime/**`、`memory/models/**`、`*.log` | 相对 `~/.dsh` 的 Glob 模式，匹配的文件永不备份。 |
| `includePatterns` | `[]` | 可选的白名单：非空时，只考虑相对 `~/.dsh` 匹配这些 Glob 的路径（在应用 `excludePatterns` 之后）。 |
| `backend` | `"local"` | 备份位置：`local`（默认）、`archive`（导出 .tar.gz）、`webdav`、`s3`、`onedrive`、`openlist` 或 `github`（可选上传）。 |
| `backendConfig` | `{}` | 非密文的后端选项（例如 `localDir`、`baseUrl`、`bucket`、`driveId`）。密文放在 `*Ref` 凭据引用字段里，见下文。 |
| `pluginName` | `""` | 保留的配置字段，当前未使用（界面无对应控件；为配置兼容而保留）。 |
| `lfsEnabled` | `false` | 为 true 时，大于 `lfsThreshold` 的文件以 Git LFS 指针形式存储，而非内联内容。 |
| `lfsThreshold` | `5242880`（5 MiB） | 启用 `lfsEnabled` 时，超过该字节数的文件按 Git LFS 处理。 |

备份时的凭据优先级：`tokenRef` → 凭据服务 → 本地 `~/.dsh/.dsh-github-backup/auth.json` → `~/.dsh/.dsh-github-connect/auth.json`。

### 可选后端的凭据引用

`backendConfig` 绝不能包含原始密文。需要凭据的后端，请在对应的 `*Ref` 字段里填写凭据引用名称（即保存在 DSH 凭据管理器里的名称，类似环境变量名，例如 `S3_SECRET_ACCESS_KEY`）。主机端在使用时通过 DSH 凭据服务解析该值，绝不会把值写回配置或 `state()`。

| 后端 | 非密文字段 | 凭据引用字段 |
|------|-----------|--------------|
| `webdav` | `baseUrl`、`username`、`pathPrefix` | `passwordRef` |
| `s3` | `endpoint`、`region`、`bucket`、`prefix` | `accessKeyIdRef`、`secretAccessKeyRef` |
| `onedrive` | `driveId`、`itemPath`、`baseUrl` | `tokenRef` |
| `openlist` | `baseUrl`、`pathPrefix` | `tokenRef` |

S3 示例：`{"endpoint":"https://s3.example.com","region":"us-east-1","bucket":"my-backups","accessKeyIdRef":"S3_ACCESS_KEY_ID","secretAccessKeyRef":"S3_SECRET_ACCESS_KEY"}`。

`DSH_HOME`（已设置时）直接作为 DSH 数据根目录（本身已是 `~/.dsh`）；未设置时插件回退到 `<用户主目录>/.dsh`。

## 备份格式

归档命名规则：

```
backups/dsh-backup-<UTC>-<scopehash>-<manifesthash>.tar.gz
```

- `<UTC>` — 备份开始时间，`YYYYMMDDTHHMMSSZ`
- `<scopehash>` — 范围集合的十六进制摘要（相同范围会去重）
- `<manifesthash>` — 清单 sha256 的前 12 位十六进制字符

每个 `.tar.gz` 的第一项是 `backup-manifest.json`，随后每个文件一个条目，附带 `sha256` 与 `size`。恢复时会在写入任何内容之前先校验清单。

## 行为说明

- **幂等跳过：** 如果最新的归档已同名（相同时间、范围与清单哈希），则跳过本次备份并报告已有版本。
- **保留策略：** 每次备份后，超出 `retention` 的版本会从仓库中删除。
- **Cron：** 只在 DSH 运行期间执行；定时器已 unref，不会阻止进程退出。
- **恢复：** 会覆盖 `~/.dsh` 中已有文件。被脱敏的文件会被跳过。符号链接与目录目标不可被替换。恢复的文件在复制前会按清单做 sha256 校验。
- **SQLite WAL 提示：** 如果 DSH 有以 WAL 模式打开的 SQLite 数据库，`memory/` 快照可能捕获到检查点中途的状态。恢复后文件仍是一致的，但建议在 DSH 停止或空闲时恢复。
- **脱敏：** 尽力而为、按结构键名判断。`path`、`backfillPaths`、`defaultMaxTokens`、`tokenSaver` 及类似字段不会被脱敏。

## 备份进度

备份执行时，`runBackup()` 按阶段上报进度，快照通过远程 `state()` 的 `progress` 字段暴露：

```
starting → collecting → packing → compressing → uploading → retention → done / failed
```

快照字段：

| 字段 | 含义 |
|------|------|
| `phase` | 当前阶段：starting、collecting、packing、compressing、uploading、retention、done、failed |
| `percent` | 完成百分比（0..100） |
| `filesDone` / `filesTotal` | 已收集 / 总文件数 |
| `packageSize` | 归档包大小（字节） |
| `uploadedBytes` / `uploadTotalBytes` | 已上传 / 总上传字节；本地后端为 null |
| `uploadSpeedBps` | 每秒字节数 |
| `backend` / `cloud` | 后端 id 与是否为云后端 |
| `message` | 提示信息（失败时为错误信息） |

**诚实说明：**

- 速率衡量的是交给传输层的字节数（暂存路径），不是链路级吞吐量；Node 的 fetch 不会暴露已到达对端的字节数。
- 归档在上传开始前已全部缓存在内存中。
- 本地后端不显示上传总量与速度（`uploadTotalBytes` 为 null），云后端（GitHub、WebDAV、OneDrive、OpenList）会显示。
- 归档导出后端（archive）是单点上报，因为 `createTarGz` 是同步的。

**流式上传：** GitHub 把 JSON 体作为流发送（base64 内容，contents API）；WebDAV、OneDrive、OpenList 流式发送归档体。不传 `onProgress` 回调时，原 Buffer 体保持不变。

## 远程 API（Typert）

| 方法 | 参数 | 结果 |
|------|------|------|
| `backup` | 无 | `BackupResult` |
| `listVersions` | 无 | `ListVersionsResult` |
| `restore` | `{ version }`（可选） | `RestoreResult` |
| `state` | 无 | `State` |
| `schedule` | `{ action }` 可选（`status`\|`enable`\|`disable`） | `ScheduleResult` |
| `setConfig` | `{ patch }`（必填） | `ConfigView` |

调用 ID：`dsh-backup#dshBackup/<method>`。

## 救援 CLI

当插件界面不可用时，`rescue/rescue.mjs` 可以直接下载并校验备份版本：

```
node rescue/rescue.mjs dsh-backup-20261219T030000Z-....tar.gz --repo owner/repo --branch main
```

令牌解析顺序：`GH_PAT` 环境变量 → `~/.dsh/.dsh-github-backup/auth.json` → `~/.dsh/.dsh-github-connect/auth.json`。从不上传、从不交互提示、从不写入令牌。

## 已移除 / 未实现的功能

- 不做本地加密（`mode`、`encryptLocal` 已移除）。请依靠仓库的私有性保护数据。
- 离线验证不执行真实的 GitHub 上传/恢复；运行时插件访问 `api.github.com`。
- 不支持 webhook、邮件或 Slack 通知。

## 安装

通过本地插件包安装（目标 `dsh-backup`），然后在需要时启用插件。确认 `cordis.patch.yml` 中该插件只有一行。

## 许可证

MIT
