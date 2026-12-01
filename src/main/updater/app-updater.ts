import { app } from 'electron'
import fs from 'fs'
import path from 'path'
import os from 'os'
import { createRequire } from 'module'
import { spawn } from 'child_process'
import type { AppUpdateInfo, PendingAppUpdate } from '@shared/types'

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
      return app.getVersion() || '2.0.0'
    } catch {
      return '2.0.0'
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

  async checkForUpdates(): Promise<AppUpdateInfo> {
    const currentVersion = this.getCurrentVersion()
    const releaseUrl = `https://github.com/${APP_GITHUB_OWNER}/${APP_GITHUB_REPO}/releases`
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(new Error('检查更新超时')), 20_000)
    let res: Response
    try {
      res = await this.getFetch()(
        `https://api.github.com/repos/${APP_GITHUB_OWNER}/${APP_GITHUB_REPO}/releases/latest`,
        {
          headers: {
            'User-Agent': 'InkNexus-Studio-Updater',
            Accept: 'application/vnd.github+json'
          },
          redirect: 'follow',
          signal: controller.signal
        }
      )
    } catch (err) {
      throw new Error(`检查 GitHub 更新失败：${formatFetchError(err)}`)
    } finally {
      clearTimeout(timer)
    }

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

    if (!res.ok) {
      throw new Error(`检查 GitHub 更新失败（HTTP ${res.status}）`)
    }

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

  private spawnSilentInstallerScript(pending: PendingAppUpdate, relaunchExe: string): void {
    const updateDir = this.getUpdatesDir()
    fs.mkdirSync(updateDir, { recursive: true })
    const batPath = path.join(updateDir, 'install_and_relaunch.cmd')
    const metaPath = this.getPendingMetaPath()
    const isPortable = /portable/i.test(pending.installerPath)

    const scriptLines = isPortable
      ? ['@echo off', 'timeout /t 2 /nobreak >nul', `start "" "${pending.installerPath}"`]
      : [
          '@echo off',
          'timeout /t 2 /nobreak >nul',
          `"${pending.installerPath}" /S`,
          `if exist "${metaPath}" del /f /q "${metaPath}" >nul 2>nul`,
          `if exist "${relaunchExe}" (start "" "${relaunchExe}")`
        ]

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
    this.spawnSilentInstallerScript(pending, process.execPath)
    setTimeout(() => {
      app.quit()
    }, 450)
    return true
  }

  applyPendingUpdateOnLaunchIfNeeded(): boolean {
    const pending = this.getPendingUpdate()
    if (!pending) return false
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
