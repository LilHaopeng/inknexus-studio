import { app } from 'electron'
import fs from 'fs'
import path from 'path'
import os from 'os'
import { spawn } from 'child_process'
import type { AppUpdateInfo, PendingAppUpdate } from '@shared/types'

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

  constructor(appDataRoot?: string) {
    this.appDataRoot =
      appDataRoot ??
      path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'InkNexusStudio')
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
    const res = await fetch(`https://api.github.com/repos/${APP_GITHUB_OWNER}/${APP_GITHUB_REPO}/releases/latest`, {
      headers: {
        'User-Agent': 'InkNexus-Studio-Updater',
        Accept: 'application/vnd.github+json'
      }
    })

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
    const existing = this.getPendingUpdate()
    if (existing && existing.version === params.version.replace(/^v/i, '')) {
      onProgress(100, `v${existing.version} 安装包已就绪`)
      return existing
    }

    const updateDir = this.getUpdatesDir()
    fs.mkdirSync(updateDir, { recursive: true })
    const safeName = path.basename(params.assetName || 'InkNexus-Setup.exe')
    const destExe = path.join(updateDir, safeName)
    const partExe = `${destExe}.part`

    onProgress(5, '正在连接 GitHub Release 下载安装包...')
    const res = await fetch(params.downloadUrl, { headers: { 'User-Agent': 'InkNexus-Studio-Updater' } })
    if (!res.ok || !res.body) {
      throw new Error(`下载安装包失败（HTTP ${res.status}）`)
    }

    const total = Number(res.headers.get('content-length') || 0)
    const reader = res.body.getReader()
    const chunks: Buffer[] = []
    let received = 0

    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      const buf = Buffer.from(value)
      chunks.push(buf)
      received += buf.length
      if (total > 0) {
        const pct = Math.min(95, Math.round((received / total) * 90) + 5)
        onProgress(
          pct,
          `正在下载新版本 (${(received / 1024 / 1024).toFixed(1)} MB / ${(total / 1024 / 1024).toFixed(1)} MB)`
        )
      }
    }

    fs.writeFileSync(partExe, Buffer.concat(chunks))
    if (fs.existsSync(destExe)) {
      try {
        fs.unlinkSync(destExe)
      } catch {
        // ignore overwrite lock
      }
    }
    fs.renameSync(partExe, destExe)

    const pending: PendingAppUpdate = {
      version: params.version.replace(/^v/i, ''),
      installerPath: destExe,
      assetName: safeName,
      downloadedAt: Date.now()
    }
    fs.mkdirSync(this.appDataRoot, { recursive: true })
    fs.writeFileSync(this.getPendingMetaPath(), JSON.stringify(pending, null, 2), 'utf8')
    onProgress(100, `v${pending.version} 已下载完成，可点击重启安装或下次打开自动安装`)
    return pending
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
