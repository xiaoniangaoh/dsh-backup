/**
 * dsh-backup — browser half.
 *
 * Config form on the plugin's Plugins page, a versions table with radio
 * selection, backup / restore actions, schedule controls, and a status panel.
 * Talks to the Host half through the Typert remote registered in host/index.js.
 * UI copy follows DSH's language through the Client locale service (zh / en).
 */

window.__ModuleLoader__.load({
  id: 'dsh-backup',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const useState = React.useState
    const useEffect = React.useEffect
    const useCallback = React.useCallback
    const useRef = React.useRef

    const PACKAGE = 'dsh-backup'
    const REMOTE_SERVICE = 'dshBackup'
    const REMOTE_NAMESPACE = 'dshBackup'
    const NS = 'dshBackup'
    const DEFAULT_RETENTION = 30

    const DICT = {
      en: {
        'meta.title': 'DSH Backup',
        'meta.description': 'Backs up DSH memory, plugin configuration, installed plugins, and settings. Local folder is the default; GitHub upload, WebDAV, S3, OneDrive and OpenList are optional extra targets.',
        'config.title': 'DSH Backup settings',
        'config.repo': 'Repository',
        'config.repoPlaceholder': 'owner/private-repo',
        'config.repoDesc': 'Private GitHub repository where backup archives are uploaded, e.g. owner/private-repo.',
        'config.branch': 'Branch',
        'config.branchPlaceholder': 'main',
        'config.branchDesc': 'Branch inside the repository (default main).',
        'config.tokenRef': 'Token reference',
        'config.tokenRefPlaceholder': 'GH_PAT',
        'config.tokenRefDesc': 'Credential reference name resolved at backup time by DSH credentials (e.g. GH_PAT). Leave empty to fall back to a local auth file. Never enter a raw token here.',
        'config.scopes': 'Backup scopes',
        'config.scopesDesc': 'Which data scopes to include: memory, config, plugins, settings.',
        'config.schedule': 'Cron schedule',
        'config.schedulePlaceholder': '0 3 * * *',
        'config.scheduleDesc': '5-field cron in local time, e.g. 0 3 * * * runs daily at 03:00. Leave empty to disable automatic backups.',
        'config.retention': 'Retention (versions)',
        'config.retentionPlaceholder': '30',
        'config.retentionDesc': 'Keep at most this many recent backup versions in the repository. 0 keeps every version.',
        'config.redactSecrets': 'Redact secrets',
        'config.redactSecretsDesc': 'Best-effort redaction of secret-looking values inside backed-up text snapshots.',
        'config.excludePatterns': 'Exclude patterns',
        'config.excludePatternsDesc': 'Glob patterns (one per line) relative to ~/.dsh, e.g. memory/runtime/**.',
        'config.save': 'Save',
        'config.saving': 'Saving…',
        'config.saved': 'Saved',
        'config.saveFailed': 'Save failed',
        'config.note': 'Tokens are never stored in the plugin configuration. The first backup may take a while.',
        'action.backup': 'Backup now',
        'action.backup.label': 'Back up',
        'action.backup.running': 'Backing up…',
        'action.restore': 'Restore',
        'action.restore.label': 'Restore from version',
        'action.version': 'Version',
        'action.version.placeholder': 'Select a backup version',
        'action.restore.confirm': 'Restore will overwrite existing files in ~/.dsh. Redacted files are skipped. Continue?',
        'action.restore.restart': 'Some changes only take effect after DSH restarts.',
        'action.state': 'Status',
        'action.schedule': 'Schedule',
        'action.schedule.enable': 'Enable schedule',
        'action.schedule.disable': 'Disable schedule',
        'action.schedule.status': 'Schedule status',
        'action.schedule.enabled': 'Enabled',
        'action.schedule.disabled': 'Disabled',
        'action.schedule.nextRun': 'Next run',
        'action.schedule.never': 'Never',
        'status.idle': 'Idle',
        'status.backingUp': 'Backing up',
        'status.restoring': 'Restoring',
        'status.failed': 'Failed',
        'status.lastBackup': 'Last backup',
        'status.lastRestore': 'Last restore',
        'status.lastError': 'Last error',
        'status.none': 'None yet',
        'error.tokenMissing': 'No GitHub token configured.',
        'error.repoInvalid': 'Repository must look like owner/repo.',
        'error.unauthorized': 'GitHub token is invalid or lacks repository access.',
        'error.forbidden': 'GitHub access forbidden.',
        'error.rateLimited': 'GitHub API rate limit reached. Try again later.',
        'error.network': 'Network error contacting GitHub.',
        'error.notFound': 'Repository or backup not found.',
        'error.backupFailed': 'Backup failed: {message}.',
        'error.restoreFailed': 'Restore failed: {message}.',
        'error.versionNotFound': 'Backup version not found: {version}.',
        'error.archiveInvalid': 'Downloaded backup archive is invalid.',
        'error.busy': 'A backup or restore is already running.',
        'error.configUnavailable': 'Configuration editor is not available.',
        'version.table': 'Backup versions',
        'version.name': 'Version',
        'version.empty': 'No backup versions found.',
        'version.fileCount': 'Files',
        'version.totalSize': 'Size',
        'version.uploadedAt': 'Uploaded',
        'version.restore': 'Restore',
        'version.restoring': 'Restoring…',
        'version.restored': 'Restored {fileCount} file(s).',
        'backup.done': 'Backup complete: {fileCount} file(s), {totalSize} bytes.',
        'backup.skipped': 'Backup skipped: identical version already exists.',
        'backup.started': 'Backup started.',
        'progress.title': 'Backup progress',
        'progress.phase.starting': 'Starting',
        'progress.phase.collecting': 'Collecting',
        'progress.phase.packing': 'Packing',
        'progress.phase.compressing': 'Compressing',
        'progress.phase.uploading': 'Uploading',
        'progress.phase.retention': 'Retention',
        'progress.phase.done': 'Done',
        'progress.phase.skipped': 'Skipped',
        'progress.phase.failed': 'Failed',
        'progress.files': '{done} / {total} files',
        'progress.packageSize': 'Package: {size}',
        'progress.uploaded': 'Uploaded {uploaded} of {total}',
        'progress.speed': '{speed}/s',
        'redaction.skipped': '{count} redacted file(s) will be skipped on restore.',
        'redaction.bestEffort': 'Redaction is best-effort. Review the archive before uploading to a shared repository.',
        'form.unsaved': 'Unsaved changes',
        'action.refreshVersions': 'Refresh versions',
        'schedule.noScheduleHint': 'Set a cron schedule in the config above to enable automatic backups.',
        'version.restoreAria': 'Restore {version}',
        'error.invalidConfig': 'Configuration invalid.',
        'error.nothingToBackup': 'No files matched the selected scopes. Check the backup scopes / include patterns.',
        'config.includePatterns': 'Include patterns',
        'config.includePatternsDesc': 'Glob patterns (one per line) relative to ~/.dsh. When non-empty, only matching files are included across all scopes (then HARD_DENY + user excludes still apply). Leave empty to use each scope\'s own includes.',
        'config.backend': 'Backup location',
        'config.backendDesc': 'Where backup archives are stored. Local directory is the default and needs no account. GitHub upload is an optional extra target (requires a repo + token); WebDAV / S3 / OneDrive / OpenList are optional targets configured in backendConfig; Archive exports a .tar.gz without uploading.',
        'config.backendConfig': 'Backend config (non-secret)',
        'config.backendConfigDesc': 'Non-secret backend settings as JSON, e.g. {"localDir": "D:/backups/dsh"}. Never put raw secrets here — use credential reference fields instead: webdav passwordRef; s3 accessKeyIdRef + secretAccessKeyRef; onedrive / openlist tokenRef. The referenced values are resolved by DSH credentials at use time.',
        'config.githubSection': 'GitHub upload (optional add-on)',
        'backend.local': 'Local folder',
        'backend.archive': 'Export archive',
        'backend.webdav': 'WebDAV',
        'backend.s3': 'Amazon S3',
        'backend.onedrive': 'OneDrive',
        'backend.openlist': 'OpenList',
        'backend.github': 'GitHub upload (optional)',
        'config.pluginName': 'Plugin display name',
        'config.pluginNameDesc': 'Reserved config field (currently unused).',
        'config.lfsEnabled': 'Git LFS for large files',
        'config.lfsEnabledDesc': 'Store files larger than the LFS threshold as Git LFS pointers instead of raw bytes (offline helper only; real LFS upload is a future step).',
        'config.lfsThreshold': 'LFS threshold (bytes)',
        'config.lfsThresholdPlaceholder': '5242880',
        'config.lfsThresholdDesc': 'Files larger than this many bytes are handled via LFS pointers. Default 5242880 (5 MiB).',
        'section.title': 'DSH Backup',
        'section.desc': 'Back up DSH data locally by default. GitHub upload is an optional extra target; WebDAV, S3, OneDrive and OpenList are also supported. Schedule cron backups with retention and optional redaction.',
        'settings.open': 'Open settings',
      },
      zh: {
        'meta.title': 'DSH 备份',
        'meta.description': '备份 DSH 记忆、插件配置、已安装插件与设置。默认备份到本地目录；GitHub 上传为可选附加功能，另支持 WebDAV、S3、OneDrive、OpenList 与导出压缩包。',
        'config.title': 'DSH 备份设置',
        'config.repo': '仓库',
        'config.repoPlaceholder': 'owner/private-repo',
        'config.repoDesc': '用于上传备份归档的私有 GitHub 仓库，例如 owner/private-repo。',
        'config.branch': '分支',
        'config.branchPlaceholder': 'main',
        'config.branchDesc': '仓库中的分支（默认 main）。',
        'config.tokenRef': '令牌引用',
        'config.tokenRefPlaceholder': 'GH_PAT',
        'config.tokenRefDesc': '由 DSH 凭据在备份时解析的凭据引用名称（例如 GH_PAT）。留空则回退到本地 auth 文件。请勿在此处填写原始令牌。',
        'config.scopes': '备份范围',
        'config.scopesDesc': '要包含的数据范围：memory、config、plugins、settings。',
        'config.schedule': 'Cron 计划',
        'config.schedulePlaceholder': '0 3 * * *',
        'config.scheduleDesc': '5 字段 Cron 表达式，按本地时间，例如 0 3 * * * 每天凌晨 3:00 执行。留空禁用自动备份。',
        'config.retention': '保留版本数',
        'config.retentionPlaceholder': '30',
        'config.retentionDesc': '仓库中保留的最新备份版本数量。0 表示保留全部版本。',
        'config.redactSecrets': '脱敏密文',
        'config.redactSecretsDesc': '对支持的文本快照中的疑似密文做尽力脱敏。',
        'config.excludePatterns': '排除模式',
        'config.excludePatternsDesc': '相对于 ~/.dsh 的 Glob 模式，每行一个，例如 memory/runtime/**。',
        'config.save': '保存',
        'config.saving': '保存中…',
        'config.saved': '已保存',
        'config.saveFailed': '保存失败',
        'config.note': '令牌从不保存在插件配置中。首次备份可能需要较长时间。',
        'action.backup': '立即备份',
        'action.backup.label': '备份',
        'action.backup.running': '备份中…',
        'action.restore': '恢复',
        'action.restore.label': '从版本恢复',
        'action.version': '版本',
        'action.version.placeholder': '选择备份版本',
        'action.restore.confirm': '恢复将覆盖 ~/.dsh 中的现有文件。脱敏的文件会被跳过。继续？',
        'action.restore.restart': '部分更改需重启 DSH 后生效。',
        'action.state': '状态',
        'action.schedule': '计划任务',
        'action.schedule.enable': '启用计划',
        'action.schedule.disable': '禁用计划',
        'action.schedule.status': '计划状态',
        'action.schedule.enabled': '已启用',
        'action.schedule.disabled': '已禁用',
        'action.schedule.nextRun': '下次运行',
        'action.schedule.never': '从未',
        'status.idle': '空闲',
        'status.backingUp': '备份中',
        'status.restoring': '恢复中',
        'status.failed': '失败',
        'status.lastBackup': '上次备份',
        'status.lastRestore': '上次恢复',
        'status.lastError': '上次错误',
        'status.none': '暂无',
        'error.tokenMissing': '未配置 GitHub 令牌。',
        'error.repoInvalid': '仓库必须是 owner/repo 形式。',
        'error.unauthorized': 'GitHub 令牌无效或缺少仓库访问权限。',
        'error.forbidden': 'GitHub 访问被拒绝。',
        'error.rateLimited': '已达到 GitHub API 速率限制。稍后再试。',
        'error.network': '联系 GitHub 时发生网络错误。',
        'error.notFound': '未找到仓库或备份。',
        'error.backupFailed': '备份失败：{message}。',
        'error.restoreFailed': '恢复失败：{message}。',
        'error.versionNotFound': '未找到备份版本：{version}。',
        'error.archiveInvalid': '下载的备份归档无效。',
        'error.busy': '备份或恢复正在进行中。',
        'error.configUnavailable': '配置编辑器不可用。',
        'version.table': '备份版本',
        'version.name': '版本',
        'version.empty': '未找到备份版本。',
        'version.fileCount': '文件',
        'version.totalSize': '大小',
        'version.uploadedAt': '上传时间',
        'version.restore': '恢复',
        'version.restoring': '恢复中…',
        'version.restored': '已恢复 {fileCount} 个文件。',
        'backup.done': '备份完成：{fileCount} 个文件，{totalSize} 字节。',
        'backup.skipped': '已跳过：相同版本已存在。',
        'backup.started': '已开始备份。',
        'progress.title': '备份进度',
        'progress.phase.starting': '准备',
        'progress.phase.collecting': '收集',
        'progress.phase.packing': '打包',
        'progress.phase.compressing': '压缩',
        'progress.phase.uploading': '上传',
        'progress.phase.retention': '清理旧版本',
        'progress.phase.done': '完成',
        'progress.phase.skipped': '已跳过',
        'progress.phase.failed': '失败',
        'progress.files': '{done} / {total} 个文件',
        'progress.packageSize': '包：{size}',
        'progress.uploaded': '已上传 {uploaded} / {total}',
        'progress.speed': '{speed}/s',
        'redaction.skipped': '{count} 个脱敏文件在恢复时被跳过。',
        'redaction.bestEffort': '脱敏尽力而为。上传到共享仓库前请先检查归档。',
        'form.unsaved': '有未保存的更改',
        'action.refreshVersions': '刷新版本',
        'schedule.noScheduleHint': '在上方配置中设置 Cron 计划以启用自动备份。',
        'version.restoreAria': '恢复 {version}',
        'error.invalidConfig': '配置无效。',
        'error.nothingToBackup': '所选范围没有匹配到任何文件，请检查备份范围或包含模式。',
        'config.includePatterns': '包含模式',
        'config.includePatternsDesc': '相对于 ~/.dsh 的 Glob 模式，每行一个。非空时，仅包含匹配的文件（随后仍应用 HARD_DENY 与用户排除模式）。留空表示使用每个范围的默认包含模式。',
        'config.backend': '备份位置',
        'config.backendDesc': '备份归档的存放位置。默认本地目录，无需任何账号；GitHub 上传是可选附加功能（需仓库与令牌）；WebDAV / S3 / OneDrive / OpenList 也是可选目标（设置在 backendConfig 中配置）；Archive 导出 .tar.gz 而不上传。',
        'config.backendConfig': '后端配置（非密文）',
        'config.backendConfigDesc': '非密文后端设置，JSON 格式，例如 {"localDir": "D:/backups/dsh"}。请勿在此写入原始密钥，改用凭据引用字段：webdav 填 passwordRef；s3 填 accessKeyIdRef 与 secretAccessKeyRef；onedrive / openlist 填 tokenRef。引用指向的值由 DSH 凭据在使用时解析，不会写回配置。',
        'config.githubSection': 'GitHub 上传（可选附加功能）',
        'backend.local': '本地目录',
        'backend.archive': '导出压缩包',
        'backend.webdav': 'WebDAV',
        'backend.s3': 'Amazon S3',
        'backend.onedrive': 'OneDrive',
        'backend.openlist': 'OpenList',
        'backend.github': 'GitHub 上传（可选）',
        'config.pluginName': '插件显示名称',
        'config.pluginNameDesc': '保留字段（当前未使用）。',
        'config.lfsEnabled': 'Git LFS 大文件',
        'config.lfsEnabledDesc': '将大于 LFS 阈值的文件存储为 Git LFS 指针而非原始字节（离线辅助；真实 LFS 上传为后续步骤）。',
        'config.lfsThreshold': 'LFS 阈值（字节）',
        'config.lfsThresholdPlaceholder': '5242880',
        'config.lfsThresholdDesc': '大于此字节数的文件将通过 LFS 指针处理。默认 5242880（5 MiB）。',
        'section.title': 'DSH 备份',
        'section.desc': '默认本地备份 DSH 数据；GitHub 上传为可选附加功能，另支持 WebDAV、S3、OneDrive、OpenList。支持定时 Cron 备份、保留策略与可选脱敏。',
        'settings.open': '打开设置',
      },
    }

    const SCOPE_KEYS = ['memory', 'config', 'plugins', 'settings']
    const SCOPE_LABELS = {
      memory: 'Memory',
      config: 'Plugin configuration',
      plugins: 'Installed plugins',
      settings: 'DSH settings',
    }

    /** Localized message with simple {token} interpolation. */
    const tpl = (message, values) => String(message).replace(/\{([^{}]+)\}/g, (_, key) => {
      const v = values && Object.prototype.hasOwnProperty.call(values, key) ? values[key] : ''
      return v === undefined || v === null ? '' : String(v)
    })

    /** Module-level localized lookup; set once the locale service is ready. */
    let t = (key, values) => tpl((DICT.en && DICT.en[key]) || key, values)

    /**
     * Inline style map shared by every component. Colors follow the host's
     * --dsw-alias-* theme tokens so light/dark themes keep working.
     */
    const styles = {
      root: { display: 'flex', flexDirection: 'column', gap: '12px', fontSize: '13px', color: 'inherit' },
      panel: {
        display: 'flex', flexDirection: 'column', gap: '10px', padding: '12px',
        border: '1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.3))',
        borderRadius: '10px',
      },
      sectionTitle: { fontWeight: 600, fontSize: '13px', color: 'inherit' },
      meta: { fontSize: '12px', color: 'var(--dsw-alias-label-secondary, rgba(128,128,128,0.9))' },
      field: { display: 'flex', flexDirection: 'column', gap: '4px', marginTop: '8px' },
      input: {
        width: '100%', boxSizing: 'border-box', padding: '6px 8px', borderRadius: '6px',
        border: '1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.35))',
        background: 'var(--dsw-alias-bg-layer-1, transparent)', color: 'inherit', font: 'inherit',
      },
      textarea: {
        width: '100%', boxSizing: 'border-box', padding: '6px 8px', borderRadius: '6px', minHeight: '70px',
        border: '1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.35))',
        background: 'var(--dsw-alias-bg-layer-1, transparent)', color: 'inherit', font: 'inherit',
      },
      hint: { fontSize: '11px', color: 'var(--dsw-alias-label-tertiary, rgba(128,128,128,0.75))', lineHeight: 1.4 },
      chips: { display: 'flex', flexWrap: 'wrap', gap: '10px' },
      chip: { display: 'inline-flex', alignItems: 'center', gap: '4px', fontSize: '12px' },
      button: {
        padding: '6px 12px', borderRadius: '6px', cursor: 'pointer', fontWeight: 500,
        border: '1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.35))',
        background: 'var(--dsw-alias-button-primary-fill, #3b82f6)',
        // Pair with brand-primary: on-color is always white, which vanishes on a
        // white (dark-theme) fill. primary-foreground flips with the theme.
        color: 'var(--dsw-alias-label-primary-foreground, #fff)',
      },
      buttonOutline: {
        padding: '6px 12px', borderRadius: '6px', cursor: 'pointer', fontWeight: 500,
        border: '1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.35))',
        background: 'transparent', color: 'inherit',
      },
      buttonRestore: {
        padding: '4px 8px', borderRadius: '6px', cursor: 'pointer', fontSize: '12px',
        border: '1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.35))',
        background: 'transparent', color: 'inherit',
      },
      buttonRestoring: {
        padding: '4px 8px', borderRadius: '6px', cursor: 'default', fontSize: '12px', opacity: 0.6,
        border: '1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.35))',
        background: 'transparent', color: 'inherit',
      },
      table: { width: '100%', borderCollapse: 'collapse', fontSize: '12px' },
      th: { textAlign: 'left', padding: '4px 6px', color: 'var(--dsw-alias-label-secondary, rgba(128,128,128,0.9))', fontWeight: 500 },
      tr: { borderTop: '1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.2))' },
      td: { padding: '4px 6px', verticalAlign: 'middle' },
      progress: {
        display: 'flex', flexDirection: 'column', gap: '8px', padding: '10px 12px',
        border: '1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.3))',
        borderRadius: '10px',
      },
      progressHead: { display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: '8px' },
      progressBar: {
        height: '6px', borderRadius: '999px', overflow: 'hidden',
        background: 'var(--dsw-alias-border-l2, rgba(128,128,128,0.25))',
      },
      progressFill: {
        height: '100%', borderRadius: '999px', transition: 'width 0.2s ease',
        background: 'var(--dsw-alias-button-primary-fill, #3b82f6)',
      },
      progressMeta: { display: 'flex', flexWrap: 'wrap', gap: '10px', fontSize: '12px', color: 'var(--dsw-alias-label-secondary, rgba(128,128,128,0.9))' },
      progressError: { fontSize: '12px', color: 'var(--dsw-alias-danger, #d66)' },
    }

    /** Format bytes with a binary unit (1024-based), mirroring host/upload-progress. */
    function formatBytes(bytes) {
      const value = Number(bytes)
      if (!Number.isFinite(value) || value <= 0) return '0 B'
      const units = ['B', 'KB', 'MB', 'GB', 'TB']
      const index = Math.min(units.length - 1, Math.floor(Math.log(value) / Math.log(1024)))
      const scaled = value / Math.pow(1024, index)
      const digits = scaled >= 100 || index === 0 ? 0 : scaled >= 10 ? 1 : 2
      return `${scaled.toFixed(digits)} ${units[index]}`
    }

    /** Format bytes per second using the same unit selection as formatBytes. */
    function formatSpeed(bytesPerSecond) {
      const value = Number(bytesPerSecond)
      if (!Number.isFinite(value) || value <= 0) return '—'
      return `${formatBytes(value)}/s`
    }

    /** Clamp a progress percentage into 0..100, mapping non-finite input to 0. */
    function clampPercent(percent) {
      const value = Number(percent)
      if (!Number.isFinite(value)) return 0
      return Math.max(0, Math.min(100, value))
    }

    /** Map gateway error codes / statuses to localized user messages. */
    function describeError(err) {
      if (!err) return t('error.network')
      const code = err.code || err.errorCode || ''
      const status = err.status || 0
      const message = err.message || String(err)
      switch (code) {
        case 'token_missing': return t('error.tokenMissing')
        case 'repo_invalid': return t('error.repoInvalid')
        case 'unauthorized': return t('error.unauthorized')
        case 'forbidden': return t('error.forbidden')
        case 'rate_limited': return status === 429 || code === 'rate_limited' ? t('error.rateLimited') : t('error.forbidden')
        case 'not_found': return t('error.notFound')
        case 'network': return t('error.network')
        case 'invalid_archive': return t('error.archiveInvalid')
        case 'version_not_found': return t('error.versionNotFound', { version: message })
        case 'busy': return t('error.busy')
        case 'config_unavailable': return t('error.configUnavailable')
        case 'invalid_config': return t('error.invalidConfig')
        case 'nothing_to_backup': return t('error.nothingToBackup')
        case 'backup_failed': return t('error.backupFailed', { message })
        case 'restore_failed': return t('error.restoreFailed', { message })
        default:
          if (code) return `${code}: ${message}`
          return message || t('error.network')
      }
    }

    /** Default editable form. excludePatterns stored as a newline-joined string. */
    const DEFAULT_FORM = {
      repo: '',
      branch: 'main',
      tokenRef: '',
      scopes: [],
      schedule: '',
      retention: String(DEFAULT_RETENTION),
      redactSecrets: true,
      excludePatterns: '',
      includePatterns: '',
      backend: 'local',
      backendConfig: '{}',
      pluginName: '',
      lfsEnabled: false,
      lfsThreshold: '5242880',
    }

    const BACKEND_OPTIONS = ['local', 'archive', 'webdav', 's3', 'onedrive', 'openlist', 'github']
    /** DICT keys for the backend option labels (localized through t). */
    const BACKEND_LABEL_KEYS = {
      local: 'backend.local', archive: 'backend.archive', webdav: 'backend.webdav', s3: 'backend.s3', onedrive: 'backend.onedrive', openlist: 'backend.openlist', github: 'backend.github',
    }

    function formFromConfig(config) {
      const scopes = Array.isArray(config && config.scopes) ? [...config.scopes] : []
      const bc = config && config.backendConfig && typeof config.backendConfig === 'object' && !Array.isArray(config.backendConfig)
        ? config.backendConfig : {}
      return {
        repo: config && typeof config.repo === 'string' ? config.repo : '',
        branch: config && typeof config.branch === 'string' && config.branch !== '' ? config.branch : 'main',
        tokenRef: config && typeof config.tokenRef === 'string' ? config.tokenRef : '',
        scopes,
        schedule: config && typeof config.schedule === 'string' ? config.schedule : '',
        retention: config && typeof config.retention === 'number' ? String(config.retention) : String(DEFAULT_RETENTION),
        redactSecrets: config && typeof config.redactSecrets === 'boolean' ? config.redactSecrets : true,
        excludePatterns: Array.isArray(config && config.excludePatterns) ? (config.excludePatterns.join('\n') || '') : '',
        includePatterns: Array.isArray(config && config.includePatterns) ? (config.includePatterns.join('\n') || '') : '',
        backend: config && typeof config.backend === 'string' && config.backend ? config.backend : 'local',
        backendConfig: JSON.stringify(bc, null, 2),
        pluginName: config && typeof config.pluginName === 'string' ? config.pluginName : '',
        lfsEnabled: !!(config && config.lfs && config.lfs.enabled),
        lfsThreshold: config && config.lfs && typeof config.lfs.threshold === 'number' ? String(config.lfs.threshold) : '5242880',
      }
    }

    function buildPatch(form) {
      const scopes = Array.isArray(form.scopes) ? form.scopes.filter((s) => typeof s === 'string' && s !== '') : []
      const excludePatterns = typeof form.excludePatterns === 'string'
        ? form.excludePatterns.split('\n').map((p) => p.trim()).filter((p) => p !== '')
        : []
      const includePatterns = typeof form.includePatterns === 'string'
        ? form.includePatterns.split('\n').map((p) => p.trim()).filter((p) => p !== '')
        : []
      const retention = Number(form.retention)
      const lfsThreshold = Number(form.lfsThreshold)
      let backendConfig = {}
      try {
        const parsed = JSON.parse(typeof form.backendConfig === 'string' ? form.backendConfig : '{}')
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) backendConfig = parsed
      } catch { /* keep empty */ }
      return {
        repo: typeof form.repo === 'string' ? form.repo.trim() : '',
        branch: typeof form.branch === 'string' && form.branch.trim() !== '' ? form.branch.trim() : 'main',
        tokenRef: typeof form.tokenRef === 'string' ? form.tokenRef.trim() : '',
        scopes,
        schedule: typeof form.schedule === 'string' ? form.schedule.trim() : '',
        retention: Number.isFinite(retention) && retention >= 0 ? retention : DEFAULT_RETENTION,
        redactSecrets: !!form.redactSecrets,
        excludePatterns,
        includePatterns,
        backend: typeof form.backend === 'string' && form.backend ? form.backend : 'local',
        backendConfig,
        pluginName: typeof form.pluginName === 'string' ? form.pluginName.trim() : '',
        lfs: {
          enabled: !!form.lfsEnabled,
          threshold: Number.isFinite(lfsThreshold) && lfsThreshold > 0 ? Math.floor(lfsThreshold) : 5242880,
        },
      }
    }

    function formEqual(a, b) {
      return JSON.stringify(formPatchSorted(a)) === JSON.stringify(formPatchSorted(b))
    }

    function formPatchSorted(form) {
      const p = (v) => {
        if (typeof v === 'string') return v.split('\n').map((x) => x.trim()).filter(Boolean)
        if (Array.isArray(v)) return v.map((x) => String(x).trim()).filter(Boolean)
        return []
      }
      let bc = {}
      try {
        const parsed = JSON.parse(typeof form.backendConfig === 'string' ? form.backendConfig : '{}')
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) bc = parsed
      } catch { /* */ }
      return {
        repo: form.repo, branch: form.branch, tokenRef: form.tokenRef,
        scopes: [...(form.scopes || [])].sort(),
        schedule: form.schedule,
        retention: Number(form.retention) || 0,
        redactSecrets: !!form.redactSecrets,
        excludePatterns: p(form.excludePatterns).sort(),
        includePatterns: p(form.includePatterns).sort(),
        backend: form.backend || 'local',
        backendConfig: bc,
        pluginName: form.pluginName || '',
        lfsEnabled: !!form.lfsEnabled,
        lfsThreshold: Number(form.lfsThreshold) || 5242880,
      }
    }

    const encodable = (typeSymbol) => ({
      mode: 'strict',
      typeSymbol: `${PACKAGE}#${typeSymbol}`,
      create: () => ({ parse: (value) => value }),
    })

    const jsonParam = (name, typeSymbol, acceptsUndefined) => ({
      name,
      wire: name,
      source: 'json',
      codec: encodable(typeSymbol),
      acceptsUndefined,
    })

    const remoteDescriptor = (method, parameters, resultType) => ({
      id: `${PACKAGE}#${REMOTE_NAMESPACE}/${method}`,
      service: REMOTE_SERVICE,
      namespace: REMOTE_NAMESPACE,
      method,
      invocation: { kind: 'direct' },
      parameters,
      result: encodable(resultType),
    })

    const CONTRIBUTION = {
      package: PACKAGE,
      descriptors: [
        remoteDescriptor('backup', [], 'BackupResult'),
        remoteDescriptor('listVersions', [], 'ListVersionsResult'),
        remoteDescriptor('restore', [jsonParam('version', 'string', true)], 'RestoreResult'),
        remoteDescriptor('state', [], 'State'),
        remoteDescriptor('schedule', [jsonParam('action', 'string', true)], 'ScheduleResult'),
        remoteDescriptor('setConfig', [jsonParam('patch', 'ConfigPatch', false)], 'ConfigView'),
      ],
    }

    /** ------------------------------------------------------------------ */
    /* Components                                                         */
    /** ------------------------------------------------------------------ */

    /** Phase keys published by the host progress reporter. */
    const PHASE_KEYS = ['starting', 'collecting', 'packing', 'compressing', 'uploading', 'retention', 'done', 'skipped', 'failed']

    /**
     * In-progress backup panel driven by the polled state().progress snapshot.
     * Cloud uploads additionally show uploaded-vs-total bytes and throughput;
     * local backends never show upload totals or a speed.
     */
    function BackupProgress({ progress }) {
      if (!progress || typeof progress !== 'object') return null
      const phase = PHASE_KEYS.includes(progress.phase) ? progress.phase : 'starting'
      const percent = clampPercent(progress.percent)
      const filesTotal = Number(progress.filesTotal) || 0
      const filesDone = Number(progress.filesDone) || 0
      const cloud = progress.cloud === true
      const uploading = cloud && progress.phase === 'uploading'
      const uploadTotal = Number(progress.uploadTotalBytes) || 0
      const speed = uploading ? formatSpeed(progress.uploadSpeedBps) : null
      return h('div', { style: styles.progress, 'aria-live': 'polite' },
        h('div', { style: styles.progressHead },
          h('div', { style: styles.sectionTitle }, t('progress.title')),
          h('div', { style: styles.meta }, t(`progress.phase.${phase}`)),
        ),
        h('div', {
          role: 'progressbar',
          style: styles.progressBar,
          'aria-valuenow': Math.round(percent),
          'aria-valuemin': '0',
          'aria-valuemax': '100',
          'aria-label': t('progress.title'),
        },
          h('div', { style: { ...styles.progressFill, width: `${percent}%` } }),
        ),
        h('div', { style: styles.progressMeta },
          filesTotal > 0
            ? h('span', null, t('progress.files', { done: filesDone, total: filesTotal }))
            : null,
          typeof progress.packageSize === 'number' && Number.isFinite(progress.packageSize)
            ? h('span', null, t('progress.packageSize', { size: formatBytes(progress.packageSize) }))
            : null,
          uploading && uploadTotal > 0
            ? h('span', null, t('progress.uploaded', { uploaded: formatBytes(progress.uploadedBytes), total: formatBytes(uploadTotal) }))
            : null,
          uploading && speed && speed !== '—'
            ? h('span', null, t('progress.speed', { speed }))
            : null,
        ),
        progress.phase === 'failed' && progress.message
          ? h('div', { style: styles.progressError, role: 'alert' }, String(progress.message))
          : null,
      )
    }

    function StatusPanel({ state }) {
      const statusLabel = {
        idle: t('status.idle'),
        backingUp: t('status.backingUp'),
        restoring: t('status.restoring'),
        failed: t('status.failed'),
      }[state.status] || t('status.idle')
      return h('div', { style: styles.panel },
        h('div', { style: styles.sectionTitle }, t('action.state')),
        h('div', { style: { fontSize: '12px', opacity: 0.8 } }, statusLabel),
        state.lastBackup ? h('div', { style: styles.meta }, `${t('status.lastBackup')}: ${new Date(state.lastBackup.uploadedAt || state.lastBackup.restoredAt).toLocaleString()}`) : null,
        state.lastRestore ? h('div', { style: styles.meta }, `${t('status.lastRestore')}: ${new Date(state.lastRestore.restoredAt).toLocaleString()}`) : null,
        state.lastError ? h('div', { style: { fontSize: '12px', color: 'var(--dsw-alias-danger, #d66)', marginTop: '6px' } },
          `${t('status.lastError')}: ${state.lastError}`
        ) : null,
      )
    }

    function SchedulePanel({ namespace, schedule, enabled, nextRun, onEnable, onDisable, backupBusy, restoreBusy }) {
      const busy = backupBusy || restoreBusy
      return h('div', { style: styles.panel },
        h('div', { style: styles.sectionTitle }, t('action.schedule')),
        h('div', { style: { fontSize: '12px', opacity: 0.8 } },
          `${t('action.schedule.status')}: ${enabled ? t('action.schedule.enabled') : t('action.schedule.disabled')}`
        ),
        nextRun ? h('div', { style: styles.meta }, `${t('action.schedule.nextRun')}: ${new Date(nextRun).toLocaleString()}`)
          : h('div', { style: styles.meta }, `${t('action.schedule.nextRun')}: ${t('action.schedule.never')}`),
        h('div', { style: { display: 'flex', gap: '8px', marginTop: '8px' } },
          h('button', {
            style: styles.button,
            disabled: busy || !schedule || enabled,
            onClick: () => void onEnable(),
            'aria-label': t('action.schedule.enable'),
          }, t('action.schedule.enable')),
          h('button', {
            style: styles.button,
            disabled: busy || !schedule || !enabled,
            onClick: () => void onDisable(),
            'aria-label': t('action.schedule.disable'),
          }, t('action.schedule.disable')),
        ),
        !schedule && h('div', { style: { fontSize: '11px', opacity: 0.6, marginTop: '6px' } },
          t('schedule.noScheduleHint')
        ),
      )
    }

    function VersionsTable({ versions, selectedVersion, onSelect, onRestore, restoringVersion }) {
      const rows = (versions || []).slice().sort((a, b) => {
        const ta = a.updatedAt || a.uploadedAt || ''
        const tb = b.updatedAt || b.uploadedAt || ''
        if (tb > ta) return -1
        if (tb < ta) return 1
        return 0
      })
      // Backends return { name, size, updatedAt } (local, S3, ...) or GitHub's
      // { size, updatedAt }. fileCount/totalSize are not part of the list
      // contract, so fall back to size when present and never print a fake 0.
      const sizeOf = (v) => {
        const size = typeof v.size === 'number' ? v.size : (typeof v.totalSize === 'number' ? v.totalSize : null)
        return size === null ? '—' : String(size)
      }
      const whenOf = (v) => {
        const when = v.updatedAt || v.uploadedAt || ''
        if (!when) return '—'
        const date = new Date(when)
        return Number.isNaN(date.getTime()) ? '—' : date.toLocaleString()
      }
      return h('div', { style: styles.panel },
        h('div', { style: styles.sectionTitle }, t('version.table')),
        rows.length === 0
          ? h('div', { style: { fontSize: '12px', opacity: 0.6 } }, t('version.empty'))
          : h('table', { style: styles.table },
              h('thead', null,
                h('tr', null,
                  h('th', { style: styles.th }, ''),
                  h('th', { style: styles.th }, t('version.name')),
                  h('th', { style: styles.th }, t('version.totalSize')),
                  h('th', { style: styles.th }, t('version.uploadedAt')),
                  h('th', { style: styles.th }, t('version.restore')),
                ),
              ),
              h('tbody', null,
                rows.map((version) => {
                  const checked = selectedVersion === version.name
                  const restoring = restoringVersion === version.name
                  return h('tr', { key: version.name, style: styles.tr },
                    h('td', { style: styles.td },
                      h('input', {
                        type: 'radio',
                        name: 'backup-version',
                        checked,
                        onChange: () => void onSelect(version.name),
                        'aria-label': t('version.restoreAria', { version: version.name }),
                      }),
                    ),
                    h('td', { style: styles.td }, version.name),
                    h('td', { style: styles.td }, sizeOf(version)),
                    h('td', { style: styles.td }, whenOf(version)),
                    h('td', { style: styles.td },
                      h('button', {
                        style: restoring ? styles.buttonRestoring : styles.buttonRestore,
                        disabled: restoring,
                        onClick: () => void onRestore(version.name),
                        'aria-label': t('version.restore'),
                      }, restoring ? t('version.restoring') : t('version.restore')),
                    ),
                  )
                }),
              ),
            ),
      )
    }

    function ConfigForm({ namespace, config, onSave, onSaveError, busy }) {
      const [form, setForm] = useState(() => formFromConfig(config))
      const syncedConfigRef = useRef(null)
      // The host state arrives asynchronously after the first paint. Re-sync
      // the form whenever a new server config lands so the form never keeps
      // showing (and later saving) the empty first-render defaults.
      useEffect(() => {
        const next = JSON.stringify(config || {})
        if (syncedConfigRef.current === null) { syncedConfigRef.current = next; return }
        if (syncedConfigRef.current !== next) {
          syncedConfigRef.current = next
          setForm(formFromConfig(config || {}))
        }
      }, [config])
      // Derived during render (not in a ref) so the Save button and dirty
      // hint always match the current form immediately after a sync.
      const dirty = !formEqual(form, formFromConfig(config || {}))
      const handleChange = useCallback((field, value) => {
        setForm((prev) => ({ ...prev, [field]: value }))
      }, [])
      const handleToggleScope = useCallback((key) => {
        setForm((prev) => {
          const scopes = new Set(prev.scopes)
          if (scopes.has(key)) scopes.delete(key)
          else scopes.add(key)
          return { ...prev, scopes: [...scopes] }
        })
      }, [])
      const handleSave = useCallback(async () => {
        if (!namespace) return
        const patch = buildPatch(form)
        try {
          const response = await namespace.setConfig(patch)
          if (!(response && response.ok === true)) throw new Error(describeError(response.error || {}))
          onSave(buildPatch(form))
        } catch (err) {
          if (onSaveError) onSaveError(describeError(err))
        }
      }, [namespace, form, onSave, onSaveError])
      return h('div', { style: styles.panel },
        h('div', { style: styles.sectionTitle }, t('config.title')),
        h('div', { style: styles.field },
          h('label', null, t('config.scopes')),
          h('div', { style: styles.chips },
            SCOPE_KEYS.map((key) => h('label', { key, style: styles.chip },
              h('input', {
                type: 'checkbox',
                checked: form.scopes.includes(key),
                onChange: () => handleToggleScope(key),
              }),
              h('span', null, SCOPE_LABELS[key]),
            )),
          ),
          h('div', { style: styles.hint }, t('config.scopesDesc')),
        ),
        h('div', { style: styles.field },
          h('label', null, t('config.schedule')),
          h('input', {
            style: styles.input,
            placeholder: t('config.schedulePlaceholder'),
            value: form.schedule,
            onChange: (e) => handleChange('schedule', e.target.value),
            'aria-label': t('config.schedule'),
          }),
          h('div', { style: styles.hint }, t('config.scheduleDesc')),
        ),
        h('div', { style: styles.field },
          h('label', null, t('config.retention')),
          h('input', {
            style: styles.input,
            placeholder: t('config.retentionPlaceholder'),
            value: form.retention,
            onChange: (e) => handleChange('retention', e.target.value),
            'aria-label': t('config.retention'),
            type: 'number',
            min: '0',
          }),
          h('div', { style: styles.hint }, t('config.retentionDesc')),
        ),
        h('div', { style: styles.field },
          h('label', null, t('config.redactSecrets')),
          h('input', {
            style: styles.input,
            type: 'checkbox',
            checked: !!form.redactSecrets,
            onChange: (e) => handleChange('redactSecrets', e.target.checked),
            'aria-label': t('config.redactSecrets'),
          }),
          h('div', { style: styles.hint }, t('config.redactSecretsDesc')),
        ),
        h('div', { style: styles.field },
          h('label', null, t('config.excludePatterns')),
          h('textarea', {
            style: styles.textarea,
            placeholder: 'memory/runtime/**\n*.log',
            value: form.excludePatterns,
            onChange: (e) => handleChange('excludePatterns', e.target.value),
            'aria-label': t('config.excludePatterns'),
          }),
          h('div', { style: styles.hint }, t('config.excludePatternsDesc')),
        ),
        h('div', { style: styles.field },
          h('label', null, t('config.includePatterns')),
          h('textarea', {
            style: styles.textarea,
            placeholder: 'memory/**\nconfig/**',
            value: form.includePatterns,
            onChange: (e) => handleChange('includePatterns', e.target.value),
            'aria-label': t('config.includePatterns'),
          }),
          h('div', { style: styles.hint }, t('config.includePatternsDesc')),
        ),
        h('div', { style: styles.field },
          h('label', null, t('config.backend')),
          h('select', {
            style: styles.input,
            value: form.backend,
            onChange: (e) => handleChange('backend', e.target.value),
            'aria-label': t('config.backend'),
          }, BACKEND_OPTIONS.map((b) => h('option', { key: b, value: b }, t(BACKEND_LABEL_KEYS[b] || b)))),
          h('div', { style: styles.hint }, t('config.backendDesc')),
        ),
        form.backend === 'github'
          ? h('div', { style: styles.panel },
              h('div', { style: styles.sectionTitle }, t('config.githubSection')),
              h('div', { style: styles.field },
                h('label', null, t('config.repo')),
                h('input', { style: styles.input, placeholder: t('config.repoPlaceholder'), value: form.repo, onChange: (e) => handleChange('repo', e.target.value), 'aria-label': t('config.repo') }),
                h('div', { style: styles.hint }, t('config.repoDesc')),
              ),
              h('div', { style: styles.field },
                h('label', null, t('config.branch')),
                h('input', { style: styles.input, placeholder: t('config.branchPlaceholder'), value: form.branch, onChange: (e) => handleChange('branch', e.target.value), 'aria-label': t('config.branch') }),
                h('div', { style: styles.hint }, t('config.branchDesc')),
              ),
              h('div', { style: styles.field },
                h('label', null, t('config.tokenRef')),
                h('input', { style: styles.input, placeholder: t('config.tokenRefPlaceholder'), value: form.tokenRef, onChange: (e) => handleChange('tokenRef', e.target.value), 'aria-label': t('config.tokenRef'), type: 'password' }),
                h('div', { style: styles.hint }, t('config.tokenRefDesc')),
              ),
            )
          : null,
        h('div', { style: styles.field },
          h('label', null, t('config.backendConfig')),
          h('textarea', {
            style: { ...styles.textarea, fontFamily: 'monospace' },
            placeholder: '{"localDir": "D:/backups/dsh"}',
            value: form.backendConfig,
            onChange: (e) => handleChange('backendConfig', e.target.value),
            'aria-label': t('config.backendConfig'),
          }),
          h('div', { style: styles.hint }, t('config.backendConfigDesc')),
        ),
        h('div', { style: styles.field },
          h('label', null, t('config.lfsEnabled')),
          h('input', {
            style: styles.input,
            type: 'checkbox',
            checked: !!form.lfsEnabled,
            onChange: (e) => handleChange('lfsEnabled', e.target.checked),
            'aria-label': t('config.lfsEnabled'),
          }),
          h('div', { style: styles.hint }, t('config.lfsEnabledDesc')),
          h('label', null, t('config.lfsThreshold')),
          h('input', {
            style: styles.input,
            placeholder: t('config.lfsThresholdPlaceholder'),
            value: form.lfsThreshold,
            onChange: (e) => handleChange('lfsThreshold', e.target.value),
            'aria-label': t('config.lfsThreshold'),
            type: 'number',
            min: '0',
          }),
          h('div', { style: styles.hint }, t('config.lfsThresholdDesc')),
        ),
        h('div', { style: { display: 'flex', gap: '8px', marginTop: '12px' } },
          h('button', {
            style: styles.button,
            disabled: busy || !dirty,
            onClick: () => void handleSave(),
            'aria-label': t('config.save'),
          }, busy ? t('config.saving') : t('config.save')),
          dirty ? h('span', { style: { fontSize: '11px', opacity: 0.6, color: 'var(--dsw-alias-success, #0a0)' } }, t('form.unsaved')) : null,
        ),
        h('div', { style: styles.hint }, t('config.note')),
      )
    }

    /** ------------------------------------------------------------------ */
    /* Main plugin view                                                   */
    /** ------------------------------------------------------------------ */

    function apply(ctx) {
      let namespace = null
      let cancelled = false
      let unmount = null

      // Localize UI copy through the Client locale service.
      ctx.inject(['locale'], (localeCtx) => {
        const locale = localeCtx && localeCtx.locale
        if (!locale || typeof locale.register !== 'function' || typeof locale.bind !== 'function') return
        localeCtx.effect(() => locale.register(NS, { zh: DICT.zh, en: DICT.en }), `${PACKAGE}: dictionary`)
        t = locale.bind(NS)
        localeCtx.effect(() => {
          const unsubscribe = locale.subscribe(() => { /* components read module-level t */ })
          return () => { try { unsubscribe() } catch { } }
        }, `${PACKAGE}: locale subscription`)
      })

      // Mount the Typert remote. Mirror the token-gist mount/cancelled/unmount pattern.
      ctx.effect(() => {
        cancelled = false
        ctx.remote
          .$mount(CONTRIBUTION)
          .then((dispose) => {
            if (cancelled) {
              dispose()
              return
            }
            unmount = dispose
            ctx.inject([`remote:${REMOTE_NAMESPACE}`], (namespaceCtx) => {
              namespace = namespaceCtx.remote[REMOTE_NAMESPACE]
              namespaceCtx.effect(() => () => { namespace = undefined }, `${PACKAGE}: namespace`)
            })
          })
          .catch((error) => {
            console.error(`[${PACKAGE}] could not mount remote:`, error)
          })
        return () => {
          cancelled = true
          if (unmount) unmount()
        }
      }, `${PACKAGE}: remote`)

      const Root = ({ close } = {}) => {
        const [config, setConfig] = useState(null)
        const [state, setState] = useState({ status: 'idle', config: {} })
        const [versions, setVersions] = useState([])
        const [selectedVersion, setSelectedVersion] = useState(null)
        const [backupBusy, setBackupBusy] = useState(false)
        const [restoreBusy, setRestoreBusy] = useState(false)
        const [restoringVersion, setRestoringVersion] = useState(null)
        const [statusMessage, setStatusMessage] = useState(null)
        const [error, setError] = useState(null)
        // Polled state().progress snapshot while a backup runs; null when idle.
        const [progress, setProgress] = useState(null)
        // Identity of the live progress run, so a late response from a superseded
        // or unmounted run can never repaint the panel.
        const progressRunRef = useRef(null)
        useEffect(() => () => {
          const run = progressRunRef.current
          if (run) {
            run.cancelled = true
            if (run.timer !== null) clearInterval(run.timer)
            run.timer = null
          }
          progressRunRef.current = null
        }, [])

        const loadState = useCallback(async () => {
          if (!namespace) return
          try {
            const response = await namespace.state()
            if (response && response.ok === true) {
              setState(response.value)
              setConfig(response.value.config || {})
            } else setError(describeError(response.error || {}))
          } catch (err) { setError(describeError(err)) }
        }, [namespace])

        const loadVersions = useCallback(async () => {
          if (!namespace) return
          try {
            const response = await namespace.listVersions()
            if (response && response.ok === true) setVersions(response.value.versions || [])
            else setError(describeError(response.error || {}))
          } catch (err) { setError(describeError(err)) }
        }, [namespace])

        useEffect(() => {
          void loadState()
          void loadVersions()
        }, [loadState, loadVersions])

        const doBackup = useCallback(async () => {
          setError(null)
          setStatusMessage(null)
          setProgress(null)
          setBackupBusy(true)
          // One live progress run. Its timer is a local handle, never a
          // module-level interval, so the Node test runner still exits.
          const run = { cancelled: false, timer: null }
          progressRunRef.current = run
          const readProgress = async () => {
            if (run.cancelled || progressRunRef.current !== run || !namespace) return
            try {
              const response = await namespace.state()
              if (run.cancelled || progressRunRef.current !== run) return
              if (response && response.ok === true && response.value && response.value.progress) setProgress(response.value.progress)
            } catch { /* a failed poll keeps the last snapshot */ }
          }
          // Start polling BEFORE awaiting backup() so early phases are seen.
          void readProgress()
          run.timer = setInterval(() => void readProgress(), 200)
          try {
            const response = await namespace.backup()
            if (!(response && response.ok === true)) throw new Error(describeError(response.error || {}))
            const result = response.value
            setStatusMessage(result.skipped ? t('backup.skipped') : t('backup.done', { fileCount: result.fileCount, totalSize: result.totalSize }))
            if (result.warnings && result.warnings.length) setStatusMessage(prev => prev + ' · ' + result.warnings.join('; '))
            void loadState()
            void loadVersions()
          } catch (err) {
            setError(describeError(err))
          } finally {
            // Capture the final phase (done / skipped / failed), then stop.
            await readProgress()
            run.cancelled = true
            if (run.timer !== null) clearInterval(run.timer)
            run.timer = null
            setBackupBusy(false)
          }
        }, [namespace, t, loadState, loadVersions])

        const doRestore = useCallback(async (version) => {
          if (!window.confirm(t('action.restore.confirm'))) return
          setError(null)
          setRestoreBusy(true)
          setRestoringVersion(version)
          try {
            const response = await namespace.restore({ version })
            if (!(response && response.ok === true)) throw new Error(describeError(response.error || {}))
            const result = response.value
            setStatusMessage(t('version.restored', { fileCount: result.fileCount }))
            void loadState()
            void loadVersions()
          } catch (err) {
            setError(describeError(err))
          } finally {
            setRestoreBusy(false)
            setRestoringVersion(null)
          }
        }, [namespace, t, loadState, loadVersions])

        const doSchedule = useCallback(async (action) => {
          setError(null)
          try {
            const response = await namespace.schedule(action === 'enable' || action === 'disable' ? { action } : undefined)
            if (!(response && response.ok === true)) throw new Error(describeError(response.error || {}))
            setStatusMessage(action === 'enable' ? t('action.schedule.enabled') : t('action.schedule.disabled'))
            void loadState()
          } catch (err) {
            setError(describeError(err))
          }
        }, [namespace, t, loadState])

        return h('div', { style: styles.root },
          h('h2', null, t('config.title')),
          h(ConfigForm, { namespace, config: state.config || {}, onSave: (patch) => { setConfig(patch); void loadState() }, onSaveError: (msg) => setError(msg), busy: backupBusy || restoreBusy }),
          h('div', { style: { display: 'flex', gap: '8px', marginTop: '12px' } },
            h('button', {
              style: styles.button,
              disabled: backupBusy,
              onClick: () => void doBackup(),
              'aria-label': t('action.backup.label'),
            }, backupBusy ? t('action.backup.running') : t('action.backup.label')),
            h('button', {
              style: styles.buttonOutline,
              disabled: backupBusy || !state.config || ((state.config.backend || 'local') === 'github' && !state.config.repo),
              onClick: () => void loadVersions(),
            }, t('action.refreshVersions')),
          ),
          statusMessage ? h('div', { style: { fontSize: '12px', opacity: 0.8, marginTop: '6px' }, 'aria-live': 'polite' }, statusMessage) : null,
          error ? h('div', { style: { fontSize: '12px', color: 'var(--dsw-alias-danger, #d66)', marginTop: '6px' }, role: 'alert' }, error) : null,
          h(BackupProgress, { progress, busy: backupBusy }),
          h(StatusPanel, { state }),
          h(SchedulePanel, {
            namespace,
            schedule: state.config && state.config.schedule ? state.config.schedule : '',
            enabled: state.scheduler && state.scheduler.enabled,
            nextRun: state.scheduler && state.scheduler.nextRun,
            onEnable: () => void doSchedule('enable'),
            onDisable: () => void doSchedule('disable'),
            backupBusy,
            restoreBusy,
          }),
          h(VersionsTable, {
            versions,
            selectedVersion,
            onSelect: setSelectedVersion,
            onRestore: doRestore,
            restoringVersion,
          }),
          state.config && state.config.redactSecrets
            ? h('div', { style: { fontSize: '11px', opacity: 0.6, marginTop: '8px' } }, t('redaction.bestEffort'))
            : null,
        )
      }

      // Plugins page settings section (kept for backwards compatibility).
      ctx.slots.inject('plugins.bundle.config', () =>
        ctx.slots.register({ name: 'plugins.bundle.config', key: PACKAGE }, Root),
      )
      // Settings navigation section with optional shell-provided close handler.
      ctx.slots.inject('settings.section', () =>
        ctx.slots.register({ name: 'settings.section', id: PACKAGE, order: 0, label: () => t('section.title') }, Root),
      )
    }

    return {
      inject: ['slots', 'remote'],
      apply,
      // Exported for unit tests.
      __test: { DICT, describeError, formFromConfig, buildPatch, formEqual, tpl, jsonParam, remoteDescriptor, CONTRIBUTION, formatBytes, formatSpeed, clampPercent, BackupProgress },
    }
  },
})
