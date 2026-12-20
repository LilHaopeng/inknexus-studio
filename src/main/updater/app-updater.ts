import { app } from 'electron'
import fs from 'fs'
import path from 'path'
import os from 'os'
import { createRequire } from 'module'
import { spawn } from 'child_process'
import type { AppUpdateInfo, PendingAppUpdate } from '@shared/types'
import { APP_VERSION } from '@shared/app-version'

const require = createRequire(import.meta.url)

function resolveDefaultFetch(): typeof fetch {
  try {
    const electronMod = require('electron') as { net?: { fetch?: typeof fetch } } | undefined
    if (electronMod?.net && typeof electronMod.net.fetch === 'function') {
      return electronMod.net.fetch.bind(electronMod.net)
    }
  } catch {
    // Fallback to global fetch outside Electron runtime (e.g. Vitest)
  }
  return globalThis.fetch.bind(globalThis)
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
}

function extractReleaseNotesFromHtml(html: string): string {
  const match = html.match(/<div[^>]*class="[^"]*markdown-body[^"]*"[^>]*>([\s\S]*?)<\/div>/i)
  if (!match?.[1]) return ''
  const cleaned = match[1]
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|h[1-6]|div|blockquote)>/gi, '\n')
    .replace(/<li[^>]*>/gi, '- ')
    .replace(/<\/li>/gi, '\n')
    .replace(/<[^>]+>/g, '')
  return decodeHtmlEntities(cleaned)
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

function parseHumanSizeToBytes(raw: string): number | undefined {
  const m = raw.match(/(\d+(?:\.\d+)?)\s*(GB|MB|KB|Bytes|B)\b/i)
  if (!m) return undefined
  const num = Number(m[1])
  if (!Number.isFinite(num) || num <= 0) return undefined
  const unit = m[2].toUpperCase()
  if (unit === 'GB') return Math.round(num * 1024 * 1024 * 1024)
  if (unit === 'MB') return Math.round(num * 1024 * 1024)
  if (unit === 'KB') return Math.round(num * 1024)
  return Math.round(num)
}

function formatFetchError(err: unknown): string {
  if (!(err instanceof Error)) return String(err)
  const cause = (err as Error & { cause?: unknown }).cause
  let detail = ''
  if (cause && typeof cause === 'object') {
    const rec = cause as { code?: unknown; message?: unknown }
    const parts = [
      typeof rec.code === 'string' ? rec.code : '',
      typeof rec.message === 'string' ? rec.message : ''
    ].filter(Boolean)
    detail = parts.join(' - ')
  } else if (typeof cause === 'string') {
    detail = cause
  }
  if (err.name === 'AbortError' || /abort|timeout|超时/i.test(err.message)) {
    return detail ? `下载或连接超时（${detail}）` : '下载或连接超时，请检查网络或系统代理'
  }
  if (/fetch failed/i.test(err.message)) {
    return detail
      ? `网络请求失败（${detail}）`
      : '网络请求失败（无法连接 GitHub 下载节点，请检查系统代理或改用浏览器手动下载）'
  }
  return detail ? `${err.message}（${detail}）` : err.message
}

async function writeBodyStreamToFile(
  body: ReadableStream<Uint8Array>,
  partPath: string,
  totalBytes: number,
  resetStallTimer: () => void,
  emitProgress: (percent: number, label: string) => void
): Promise<void> {
  const reader = body.getReader()
  const ws = fs.createWriteStream(partPath)
  let streamError: unknown = null
  const onWsError = (err: Error) => {
    streamError = err
  }
  ws.on('error', onWsError)

  let received = 0
  let lastPercent = -1
  let lastEmitAt = 0

  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (streamError) throw streamError
      resetStallTimer()
      const buf = Buffer.from(value)
      if (!ws.write(buf)) {
        await new Promise<void>((resolve, reject) => {
          const cleanup = () => {
            ws.off('drain', onDrain)
            ws.off('error', onErr)
            ws.off('close', onClose)
          }
          const onDrain = () => {
            cleanup()
            resolve()
          }
          const onErr = (err: Error) => {
            cleanup()
            reject(err)
          }
          const onClose = () => {
            cleanup()
            resolve()
          }
          ws.once('drain', onDrain)
          ws.once('error', onErr)
          ws.once('close', onClose)
        })
      }
      received += buf.length
      const now = Date.now()
      const pct =
        totalBytes > 0
          ? Math.min(95, Math.round((received / totalBytes) * 90) + 5)
          : Math.min(92, 8 + Math.floor(received / (2 * 1024 * 1024)) * 5)
      if (pct !== lastPercent || now - lastEmitAt >= 150) {
        lastPercent = pct
        lastEmitAt = now
        const label =
          totalBytes > 0
            ? `正在下载新版本 (${(received / 1024 / 1024).toFixed(1)} MB / ${(totalBytes / 1024 / 1024).toFixed(1)} MB)`
            : `正在下载新版本 (${(received / 1024 / 1024).toFixed(1)} MB)`
        emitProgress(pct, label)
      }
    }

    await new Promise<void>((resolve, reject) => {
      if (streamError) {
        reject(streamError)
        return
      }
      ws.off('error', onWsError)
      const onFinishErr = (err: Error) => reject(err)
      ws.once('error', onFinishErr)
      ws.end(() => {
        ws.off('error', onFinishErr)
        resolve()
      })
    })
  } catch (err) {
    try {
      await reader.cancel(err).catch(() => {})
    } catch {
      // ignore reader cancel failure
    }
    await new Promise<void>((resolve) => {
      if (ws.closed) {
        resolve()
        return
      }
      ws.once('close', () => resolve())
      ws.destroy()
    })
    throw err
  } finally {
    try {
      reader.releaseLock()
    } catch {
      // ignore lock release failure
    }
  }
}

export const APP_GITHUB_OWNER = 'LilHaopeng'
export const APP_GITHUB_REPO = 'inknexus-studio'

export function isNewerSemver(latest: string, current: string): boolean {
  const a = latest.replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0)
  const b = current.replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0)
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const va = a[i] ?? 0
    const vb = b[i] ?? 0
    if (va !== vb) return va > vb
  }
  return false
}

export function buildSilentInstallerScriptLines(params: {
  installerPath: string
  relaunchExe: string
  metaPath: string
  installDir?: string
}): string[] {
  const isPortable = /portable/i.test(params.installerPath)
  if (isPortable) {
    return [
      '@echo off',
      'chcp 65001 >nul',
      'timeout /t 2 /nobreak >nul',
      `start "" "${params.installerPath}"`
    ]
  }
  const targetInstallDir = params.installDir || path.dirname(params.relaunchExe)
  const updatesDir = path.dirname(params.installerPath)
  return [
    '@echo off',
    'chcp 65001 >nul',
    'timeout /t 2 /nobreak >nul',
    `"${params.installerPath}" /S /INSTALLDIR="${targetInstallDir}"`,
    'if %errorlevel% equ 0 (',
    `  if exist "${params.metaPath}" del /f /q "${params.metaPath}" >nul 2>nul`,
    `  if exist "${params.installerPath}" del /f /q "${params.installerPath}" >nul 2>nul`,
    `  del /f /q "${path.join(updatesDir, '*.part')}" >nul 2>nul`,
    ')',
    `if exist "${params.relaunchExe}" (start "" "${params.relaunchExe}")`
  ]
}

export class AppUpdaterService {
  private readonly appDataRoot: string
  private readonly retryDelayMs: number
  private readonly requestTimeoutMs: number
  private readonly inFlightDownloads = new Map<string, Promise<PendingAppUpdate>>()
  private readonly inFlightListeners = new Map<string, Set<(percent: number, label: string) => void>>()

  constructor(
    appDataRoot?: string,
    private readonly fetchImpl?: typeof fetch,
    options?: { retryDelayMs?: number; requestTimeoutMs?: number }
  ) {
    this.appDataRoot =
      appDataRoot ??
      path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'InkNexusStudio')
    this.retryDelayMs = options?.retryDelayMs ?? 1200
    this.requestTimeoutMs = options?.requestTimeoutMs ?? 30_000
  }

  private getFetch(): typeof fetch {
    return this.fetchImpl ?? resolveDefaultFetch()
  }

  getCurrentVersion(): string {
    try {
      return app.getVersion() || APP_VERSION
    } catch {
      return APP_VERSION
    }
  }

  private getUpdatesDir(): string {
    return path.join(this.appDataRoot, 'updates')
  }

  private getPendingMetaPath(): string {
    return path.join(this.appDataRoot, 'pending-update.json')
  }

  getPendingUpdate(): PendingAppUpdate | null {
    const metaPath = this.getPendingMetaPath()
    if (!fs.existsSync(metaPath)) return null
    try {
      const parsed = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as PendingAppUpdate
      if (!parsed?.installerPath || !parsed?.version || !fs.existsSync(parsed.installerPath)) {
        this.clearPendingUpdate()
        return null
      }
      if (!isNewerSemver(parsed.version, this.getCurrentVersion())) {
        this.clearPendingUpdate(true)
        return null
      }
      return parsed
    } catch {
      this.clearPendingUpdate()
      return null
    }
  }

  clearPendingUpdate(removeFile = false): void {
    const metaPath = this.getPendingMetaPath()
    if (removeFile && fs.existsSync(metaPath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as PendingAppUpdate
        if (parsed?.installerPath && fs.existsSync(parsed.installerPath)) {
          fs.unlinkSync(parsed.installerPath)
        }
      } catch {
        // ignore cleanup failure
      }
    }
    try {
      if (fs.existsSync(metaPath)) fs.unlinkSync(metaPath)
    } catch {
      // ignore
    }
  }

  private async checkViaGithubWeb(
    currentVersion: string,
    releaseUrl: string
  ): Promise<AppUpdateInfo> {
    const webLatestUrl = `https://github.com/${APP_GITHUB_OWNER}/${APP_GITHUB_REPO}/releases/latest`
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(new Error('检查更新超时')), 20_000)
    let latestRes: Response
    try {
      latestRes = await this.getFetch()(webLatestUrl, {
        headers: {
          'User-Agent': 'InkNexus-Studio-Updater',
          Accept: 'text/html,application/xhtml+xml'
        },
        redirect: 'follow',
        signal: controller.signal
      })
    } finally {
      clearTimeout(timer)
    }

    if (latestRes.status === 404) {
      return {
        currentVersion,
        latestVersion: currentVersion,
        hasUpdate: false,
        releaseNotes: 'GitHub 仓库尚未发布正式 Release（或当前已是最新源码版本）。',
        releaseUrl,
        checkedAt: Date.now()
      }
    }
    if (!latestRes.ok) {
      throw new Error(`HTTP ${latestRes.status}`)
    }

    const latestHtml = await latestRes.text()
    const finalUrl = latestRes.url || webLatestUrl
    const urlTagMatch = finalUrl.match(/\/releases\/tag\/([^/?#]+)/i)
    const htmlTagMatch = latestHtml.match(
      new RegExp(`/${APP_GITHUB_OWNER}/${APP_GITHUB_REPO}/releases/tag/([^"/?#]+)`, 'i')
    )
    const rawTag = decodeURIComponent(urlTagMatch?.[1] || htmlTagMatch?.[1] || '').trim()
    if (!rawTag) {
      return {
        currentVersion,
        latestVersion: currentVersion,
        hasUpdate: false,
        releaseNotes: 'GitHub 仓库尚未发布正式 Release（或当前已是最新源码版本）。',
        releaseUrl,
        checkedAt: Date.now()
      }
    }

    const latestVersion = rawTag.replace(/^v/i, '')
    const releaseNotes = extractReleaseNotesFromHtml(latestHtml) || '包含功能升级与体验优化。'
    const tagReleaseUrl = `https://github.com/${APP_GITHUB_OWNER}/${APP_GITHUB_REPO}/releases/tag/${encodeURIComponent(rawTag)}`

    let downloadUrl: string | undefined
    let assetName: string | undefined
    let assetSize: number | undefined

    try {
      const assetsCtrl = new AbortController()
      const assetsTimer = setTimeout(() => assetsCtrl.abort(new Error('获取安装包清单超时')), 15_000)
      try {
        const assetsRes = await this.getFetch()(
          `https://github.com/${APP_GITHUB_OWNER}/${APP_GITHUB_REPO}/releases/expanded_assets/${encodeURIComponent(rawTag)}`,
          {
            headers: {
              'User-Agent': 'InkNexus-Studio-Updater',
              Accept: 'text/html'
            },
            redirect: 'follow',
            signal: assetsCtrl.signal
          }
        )
        if (assetsRes.ok) {
          const assetsHtml = await assetsRes.text()
          const candidates: Array<{ href: string; name: string; size?: number }> = []
          const hrefRe = /href="([^"]*\/releases\/download\/[^"]+\.exe)"/gi
          let m: RegExpExecArray | null
          while ((m = hrefRe.exec(assetsHtml)) !== null) {
            const href = m[1]
            const name = decodeURIComponent(path.posix.basename(href))
            const nearbyChunk = assetsHtml.slice(m.index, m.index + 900)
            candidates.push({
              href,
              name,
              size: parseHumanSizeToBytes(nearbyChunk)
            })
          }
          const picked =
            candidates.find((c) => /setup.*\.exe$/i.test(c.name)) ?? candidates[0]
          if (picked) {
            downloadUrl = picked.href.startsWith('http')
              ? picked.href
              : `https://github.com${picked.href}`
            assetName = picked.name
            assetSize = picked.size
          }
        }
      } finally {
        clearTimeout(assetsTimer)
      }
    } catch {
      // Fall back to deterministic installer URL below
    }

    if (!downloadUrl) {
      assetName = `InkNexus.Studio.Setup.${latestVersion}.exe`
      downloadUrl = `https://github.com/${APP_GITHUB_OWNER}/${APP_GITHUB_REPO}/releases/download/${encodeURIComponent(rawTag)}/${assetName}`
    }

    return {
      currentVersion,
      latestVersion,
      hasUpdate: isNewerSemver(latestVersion, currentVersion),
      releaseNotes,
      releaseUrl: tagReleaseUrl,
      downloadUrl,
      assetName,
      assetSize,
      checkedAt: Date.now()
    }
  }

  async checkForUpdates(): Promise<AppUpdateInfo> {
    const currentVersion = this.getCurrentVersion()
    const releaseUrl = `https://github.com/${APP_GITHUB_OWNER}/${APP_GITHUB_REPO}/releases`
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(new Error('检查更新超时')), 20_000)

    const apiHeaders: Record<string, string> = {
      'User-Agent': 'InkNexus-Studio-Updater',
      Accept: 'application/vnd.github+json'
    }
    const ghToken = (process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '').trim()
    if (ghToken) {
      apiHeaders.Authorization = `Bearer ${ghToken}`
    }

    let apiStatus: number | undefined
    let apiErrorMsg: string | undefined

    try {
      const res = await this.getFetch()(
        `https://api.github.com/repos/${APP_GITHUB_OWNER}/${APP_GITHUB_REPO}/releases/latest`,
        {
          headers: apiHeaders,
          redirect: 'follow',
          signal: controller.signal
        }
      )

      if (res.status === 404) {
        return {
          currentVersion,
          latestVersion: currentVersion,
          hasUpdate: false,
          releaseNotes: 'GitHub 仓库尚未发布正式 Release（或当前已是最新源码版本）。',
          releaseUrl,
          checkedAt: Date.now()
        }
      }

      if (res.ok) {
        const data = (await res.json()) as {
          tag_name?: string
          body?: string
          html_url?: string
          assets?: Array<{ name: string; browser_download_url: string; size: number }>
        }

        const latestVersion = (data.tag_name || currentVersion).replace(/^v/i, '')
        const assets = data.assets ?? []
        const setupAsset =
          assets.find((a) => /setup.*\.exe$/i.test(a.name)) ??
          assets.find((a) => /\.exe$/i.test(a.name))

        return {
          currentVersion,
          latestVersion,
          hasUpdate: isNewerSemver(latestVersion, currentVersion),
          releaseNotes: data.body || '包含功能升级与体验优化。',
          releaseUrl: data.html_url || releaseUrl,
          downloadUrl: setupAsset?.browser_download_url,
          assetName: setupAsset?.name,
          assetSize: setupAsset?.size,
          checkedAt: Date.now()
        }
      }

      apiStatus = res.status
    } catch (err) {
      apiErrorMsg = formatFetchError(err)
    } finally {
      clearTimeout(timer)
    }

    // Fallback to rate-limit-free github.com/releases/latest web redirect (avoids 60/hr API HTTP 403)
    try {
      return await this.checkViaGithubWeb(currentVersion, releaseUrl)
    } catch (webErr) {
      if (apiStatus === 403 || apiStatus === 429) {
        throw new Error(
          `GitHub API 触发频率限制（HTTP ${apiStatus}），且网页通道回退失败（${formatFetchError(webErr)}），请稍后重试或点击「浏览器手动下载」。`
        )
      }
      if (apiStatus) {
        throw new Error(`检查 GitHub 更新失败（HTTP ${apiStatus}）`)
      }
      throw new Error(`检查 GitHub 更新失败：${apiErrorMsg || formatFetchError(webErr)}`)
    }
  }

  async downloadUpdate(
    params: { version: string; downloadUrl: string; assetName: string },
    onProgress: (percent: number, label: string) => void
  ): Promise<PendingAppUpdate> {
    const normalizedVersion = params.version.replace(/^v/i, '')
    const existing = this.getPendingUpdate()
    if (existing && existing.version === normalizedVersion) {
      onProgress(100, `v${existing.version} 安装包已就绪`)
      return existing
    }

    let listeners = this.inFlightListeners.get(normalizedVersion)
    if (!listeners) {
      listeners = new Set()
      this.inFlightListeners.set(normalizedVersion, listeners)
    }
    listeners.add(onProgress)

    const existingPromise = this.inFlightDownloads.get(normalizedVersion)
    if (existingPromise) {
      return existingPromise
    }

    const notifyAll = (percent: number, label: string) => {
      for (const listener of listeners ?? []) {
        try {
          listener(percent, label)
        } catch {
          // ignore listener errors
        }
      }
    }

    const downloadPromise = this.executeDownloadWithRetries(
      { ...params, normalizedVersion },
      notifyAll
    ).finally(() => {
      this.inFlightDownloads.delete(normalizedVersion)
      this.inFlightListeners.delete(normalizedVersion)
    })

    this.inFlightDownloads.set(normalizedVersion, downloadPromise)
    return downloadPromise
  }

  private async executeDownloadWithRetries(
    params: { version: string; normalizedVersion: string; downloadUrl: string; assetName: string },
    notifyProgress: (percent: number, label: string) => void
  ): Promise<PendingAppUpdate> {
    const updateDir = this.getUpdatesDir()
    fs.mkdirSync(updateDir, { recursive: true })
    const safeName = path.basename(params.assetName || 'InkNexus-Setup.exe')
    const destExe = path.join(updateDir, safeName)
    const partExe = `${destExe}.part`

    const maxAttempts = 2
    let lastError: unknown = null

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      if (attempt > 1) {
        notifyProgress(5, `网络波动，正在第 ${attempt} 次重试下载安装包...`)
        await new Promise((resolve) => setTimeout(resolve, this.retryDelayMs))
      } else {
        notifyProgress(5, '正在连接 GitHub Release 下载安装包...')
      }

      const controller = new AbortController()
      let timeoutHandle: ReturnType<typeof setTimeout> | null = null
      const resetStallTimer = () => {
        if (timeoutHandle) clearTimeout(timeoutHandle)
        timeoutHandle = setTimeout(() => {
          controller.abort(new Error('下载连接超时'))
        }, this.requestTimeoutMs)
      }
      resetStallTimer()

      try {
        const res = await this.getFetch()(params.downloadUrl, {
          headers: {
            'User-Agent': 'InkNexus-Studio-Updater',
            Accept: 'application/octet-stream'
          },
          redirect: 'follow',
          signal: controller.signal
        })
        if (!res.ok || !res.body) {
          throw new Error(`下载安装包失败（HTTP ${res.status}）`)
        }

        const total = Number(res.headers.get('content-length') || 0)
        resetStallTimer()
        await writeBodyStreamToFile(res.body, partExe, total, resetStallTimer, notifyProgress)

        if (fs.existsSync(destExe)) {
          try {
            fs.unlinkSync(destExe)
          } catch {
            // ignore overwrite lock
          }
        }
        fs.renameSync(partExe, destExe)

        const pending: PendingAppUpdate = {
          version: params.normalizedVersion,
          installerPath: destExe,
          assetName: safeName,
          downloadedAt: Date.now()
        }
        fs.mkdirSync(this.appDataRoot, { recursive: true })
        fs.writeFileSync(this.getPendingMetaPath(), JSON.stringify(pending, null, 2), 'utf8')
        this.cleanupStaleUpdateInstallers()
        notifyProgress(100, `v${pending.version} 已下载完成，可点击重启安装或下次打开自动安装`)
        return pending
      } catch (err) {
        lastError = err
        try {
          if (fs.existsSync(partExe)) fs.unlinkSync(partExe)
        } catch {
          // ignore cleanup failure
        }
      } finally {
        if (timeoutHandle) clearTimeout(timeoutHandle)
      }
    }

    throw new Error(
      `${formatFetchError(lastError)}（已重试 ${maxAttempts - 1} 次，可检查系统代理后重试或改用浏览器手动下载）`
    )
  }

  cleanupStaleUpdateInstallers(): number {
    const updateDir = this.getUpdatesDir()
    if (!fs.existsSync(updateDir)) return 0
    const pending = this.getPendingUpdate()
    const keepInstallerLower = pending?.installerPath ? path.resolve(pending.installerPath).toLowerCase() : ''
    let deleted = 0

    let entries: fs.Dirent[] = []
    try {
      entries = fs.readdirSync(updateDir, { withFileTypes: true })
    } catch {
      return 0
    }

    for (const ent of entries) {
      if (!ent.isFile()) continue
      const full = path.join(updateDir, ent.name)
      const lower = ent.name.toLowerCase()
      const resolvedLower = path.resolve(full).toLowerCase()
      if (keepInstallerLower && resolvedLower === keepInstallerLower) continue
      const isOldInstallerOrTemp =
        lower.endsWith('.exe') ||
        lower.endsWith('.part') ||
        (!pending && lower === 'install_and_relaunch.cmd')
      if (!isOldInstallerOrTemp) continue
      try {
        fs.unlinkSync(full)
        deleted += 1
      } catch {
        // ignore locked file
      }
    }
    return deleted
  }

  private spawnSilentInstallerScript(pending: PendingAppUpdate, relaunchExe: string): void {
    const updateDir = this.getUpdatesDir()
    fs.mkdirSync(updateDir, { recursive: true })
    const batPath = path.join(updateDir, 'install_and_relaunch.cmd')
    const metaPath = this.getPendingMetaPath()
    const scriptLines = buildSilentInstallerScriptLines({
      installerPath: pending.installerPath,
      relaunchExe,
      metaPath,
      installDir: path.dirname(relaunchExe)
    })

    fs.writeFileSync(batPath, scriptLines.join('\r\n'), 'utf8')
    const child = spawn('cmd.exe', ['/c', batPath], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true
    })
    child.unref()
  }

  installPendingAndRelaunch(): boolean {
    const pending = this.getPendingUpdate()
    if (!pending) return false
    if (!isNewerSemver(pending.version, this.getCurrentVersion())) {
      this.clearPendingUpdate(true)
      return false
    }
    this.spawnSilentInstallerScript(pending, process.execPath)
    setTimeout(() => {
      app.quit()
    }, 450)
    return true
  }

  applyPendingUpdateOnLaunchIfNeeded(): boolean {
    const pending = this.getPendingUpdate()
    if (!pending) return false
    if (!isNewerSemver(pending.version, this.getCurrentVersion())) {
      this.clearPendingUpdate(true)
      return false
    }
    this.spawnSilentInstallerScript(pending, process.execPath)
    return true
  }

  async downloadAndInstall(
    downloadUrl: string,
    assetName: string,
    onProgress: (percent: number, label: string) => void,
    versionHint?: string
  ): Promise<void> {
    const pending = await this.downloadUpdate(
      {
        version: versionHint || '99.0.0',
        downloadUrl,
        assetName
      },
      onProgress
    )
    onProgress(98, '下载完成，准备启动自动安装并重启...')
    this.spawnSilentInstallerScript(pending, process.execPath)
    setTimeout(() => {
      app.quit()
    }, 600)
  }
}
