import fs from 'fs'
import os from 'os'
import path from 'path'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: {
    getVersion: () => '2.0.0',
    getPath: () => process.env.TEMP || 'C:\\Temp',
    quit: vi.fn()
  }
}))

import { AppUpdaterService, buildSilentInstallerScriptLines, isNewerSemver } from '../src/main/updater/app-updater'
import { SKILL_GITHUB_REGISTRY } from '../src/main/updater/skill-updater'
import { SkillLoader } from '../src/main/orchestrator/skill-loader'

const tempDirs: string[] = []

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('Semver update comparison, staged updates, Skill pinning & @LilHaopeng registry', () => {
  it('compares semantic versions accurately', () => {
    expect(isNewerSemver('v2.0.1', '2.0.0')).toBe(true)
    expect(isNewerSemver('2.2.0', '2.1.9')).toBe(true)
    expect(isNewerSemver('v2.0.0', '2.0.0')).toBe(false)
    expect(isNewerSemver('1.9.9', '2.0.0')).toBe(false)
  })

  it('binds all 6 built-in creative skills to @LilHaopeng GitHub repos', () => {
    expect(SKILL_GITHUB_REGISTRY).toHaveLength(6)
    expect(SKILL_GITHUB_REGISTRY.some((s) => s.id === 'webnovel-market-radar')).toBe(false)
    for (const sk of SKILL_GITHUB_REGISTRY) {
      expect(sk.repoOwner).toBe('LilHaopeng')
      expect(sk.repoUrl).toBe(`https://github.com/LilHaopeng/${sk.repoName}`)
    }
  })

  it('persists staged pending updates cleanly and auto-cleans stale or already-applied installers', () => {
    const tmpAppData = fs.mkdtempSync(path.join(os.tmpdir(), 'inknexus-upd-'))
    tempDirs.push(tmpAppData)
    const updatesDir = path.join(tmpAppData, 'updates')
    fs.mkdirSync(updatesDir, { recursive: true })
    const installerExe = path.join(updatesDir, 'InkNexus-2.1.0.exe')
    fs.writeFileSync(installerExe, 'stub-exe', 'utf8')

    // Newer version -> returns pending update
    fs.writeFileSync(
      path.join(tmpAppData, 'pending-update.json'),
      JSON.stringify({
        version: '2.1.0',
        installerPath: installerExe,
        assetName: 'InkNexus-2.1.0.exe',
        downloadedAt: Date.now()
      }),
      'utf8'
    )
    const updater = new AppUpdaterService(tmpAppData)
    const pending = updater.getPendingUpdate()
    expect(pending?.version).toBe('2.1.0')
    expect(pending?.installerPath).toBe(installerExe)

    // Same / already-installed version (<= 2.0.0) -> auto-cleaned & returns null
    fs.writeFileSync(
      path.join(tmpAppData, 'pending-update.json'),
      JSON.stringify({
        version: '2.0.0',
        installerPath: installerExe,
        assetName: 'InkNexus-2.0.0.exe',
        downloadedAt: Date.now()
      }),
      'utf8'
    )
    expect(updater.getPendingUpdate()).toBeNull()
    expect(fs.existsSync(path.join(tmpAppData, 'pending-update.json'))).toBe(false)
  })

  it('keeps existing sessions on pre-update Skill snapshot until app restart loads updated SKILL.md', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'inknexus-skill-pin-'))
    tempDirs.push(tmpRoot)
    const userSkillsDir = path.join(tmpRoot, 'user-skills')
    const appDataSkillsDir = path.join(tmpRoot, 'app-skills')
    const bundledSkillsDir = path.join(tmpRoot, 'bundled-skills')
    const targetSkillDir = path.join(appDataSkillsDir, 'story-world-architect')
    fs.mkdirSync(targetSkillDir, { recursive: true })

    fs.writeFileSync(
      path.join(targetSkillDir, 'SKILL.md'),
      '---\nname: story-world-architect\nmetadata:\n  version: "1.0.0"\n---\nOLD_RULE_V1',
      'utf8'
    )

    const loader = new SkillLoader({ userSkillsDir, appDataSkillsDir, bundledSkillsDir })
    expect(loader.loadSkill('story-world-architect')?.version).toBe('1.0.0')

    // Snapshot before pulling update on disk
    loader.snapshotBeforeUpdate('story-world-architect')
    fs.writeFileSync(
      path.join(targetSkillDir, 'SKILL.md'),
      '---\nname: story-world-architect\nmetadata:\n  version: "1.2.0"\n---\nNEW_RULE_V2',
      'utf8'
    )

    // Active pre-update sessions see pinned v1.0.0
    const pinned = loader.loadSkill('story-world-architect', { usePinnedSnapshot: true })
    expect(pinned?.version).toBe('1.0.0')
    expect(pinned?.skillSummary).toContain('OLD_RULE_V1')

    // New sessions (or restarted app instance) read v1.2.0 from disk
    expect(loader.loadSkill('story-world-architect', { usePinnedSnapshot: false })?.version).toBe('1.2.0')
    const restartedLoader = new SkillLoader({ userSkillsDir, appDataSkillsDir, bundledSkillsDir })
    expect(restartedLoader.loadSkill('story-world-architect')?.version).toBe('1.2.0')
    expect(restartedLoader.loadSkill('story-world-architect')?.skillSummary).toContain('NEW_RULE_V2')
  })

  it('streams installer download cleanly to disk with monotonic progress and cleanup', async () => {
    const tmpAppData = fs.mkdtempSync(path.join(os.tmpdir(), 'inknexus-upd-dl-'))
    tempDirs.push(tmpAppData)

    const part1 = Buffer.from('MZ-part1-')
    const part2 = Buffer.from('payload-part2')
    const totalLen = part1.length + part2.length
    const mockFetch = vi.fn(async () => {
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(part1)
          controller.enqueue(part2)
          controller.close()
        }
      })
      return new Response(stream, {
        status: 200,
        headers: { 'content-length': String(totalLen) }
      })
    }) as unknown as typeof fetch

    const updater = new AppUpdaterService(tmpAppData, mockFetch, { retryDelayMs: 5 })
    const events: Array<{ percent: number; label: string }> = []
    const pending = await updater.downloadUpdate(
      {
        version: 'v2.1.6',
        downloadUrl: 'https://example.com/setup.exe',
        assetName: 'InkNexus-2.1.6-Setup.exe'
      },
      (percent, label) => events.push({ percent, label })
    )

    expect(pending.version).toBe('2.1.6')
    expect(fs.readFileSync(pending.installerPath, 'utf8')).toBe('MZ-part1-payload-part2')
    expect(fs.existsSync(`${pending.installerPath}.part`)).toBe(false)
    expect(events[0]?.percent).toBe(5)
    expect(events.at(-1)?.percent).toBe(100)
    for (let i = 1; i < events.length; i++) {
      expect(events[i].percent).toBeGreaterThanOrEqual(events[i - 1].percent)
    }
  })

  it('retries after transient fetch failure, cleans up .part on terminal failure, and deduplicates concurrent downloads', async () => {
    const tmpAppData = fs.mkdtempSync(path.join(os.tmpdir(), 'inknexus-upd-retry-'))
    tempDirs.push(tmpAppData)

    let attempts = 0
    const retryFetch = vi.fn(async () => {
      attempts += 1
      if (attempts === 1) {
        const err = new TypeError('fetch failed') as TypeError & { cause?: unknown }
        err.cause = { code: 'ECONNRESET', message: 'socket reset' }
        throw err
      }
      await new Promise((r) => setTimeout(r, 25))
      const payload = Buffer.from('installer-ok')
      return new Response(
        new ReadableStream({
          start(c) {
            c.enqueue(payload)
            c.close()
          }
        }),
        { status: 200, headers: { 'content-length': String(payload.length) } }
      )
    }) as unknown as typeof fetch

    const updater = new AppUpdaterService(tmpAppData, retryFetch, { retryDelayMs: 5 })
    const eventsA: number[] = []
    const eventsB: number[] = []
    const [resA, resB] = await Promise.all([
      updater.downloadUpdate(
        { version: '2.1.7', downloadUrl: 'https://example.com/2.1.7.exe', assetName: 'Setup-2.1.7.exe' },
        (p) => eventsA.push(p)
      ),
      updater.downloadUpdate(
        { version: 'v2.1.7', downloadUrl: 'https://example.com/2.1.7.exe', assetName: 'Setup-2.1.7.exe' },
        (p) => eventsB.push(p)
      )
    ])

    expect(attempts).toBe(2)
    expect(resA.installerPath).toBe(resB.installerPath)
    expect(eventsA.at(-1)).toBe(100)
    expect(eventsB.at(-1)).toBe(100)

    const tmpFailDir = fs.mkdtempSync(path.join(os.tmpdir(), 'inknexus-upd-fail-'))
    tempDirs.push(tmpFailDir)
    const failingFetch = vi.fn(async () => {
      const err = new TypeError('fetch failed') as TypeError & { cause?: unknown }
      err.cause = { code: 'ECONNREFUSED', message: 'proxy refused' }
      throw err
    }) as unknown as typeof fetch

    const failUpdater = new AppUpdaterService(tmpFailDir, failingFetch, { retryDelayMs: 5 })
    await expect(
      failUpdater.downloadUpdate(
        { version: '2.1.8', downloadUrl: 'https://example.com/2.1.8.exe', assetName: 'Setup-2.1.8.exe' },
        () => {}
      )
    ).rejects.toThrow(/网络请求失败（ECONNREFUSED - proxy refused）/)
    expect(fs.existsSync(path.join(tmpFailDir, 'updates', 'Setup-2.1.8.exe.part'))).toBe(false)
  })

  it('falls back seamlessly to rate-limit-free github.com/releases/latest when GitHub API returns HTTP 403', async () => {
    const tmpAppData = fs.mkdtempSync(path.join(os.tmpdir(), 'inknexus-upd-403-'))
    tempDirs.push(tmpAppData)

    const rateLimitedFetch = vi.fn(async (url: string | URL | Request) => {
      const u = String(url)
      if (u.includes('api.github.com/repos/')) {
        return new Response('{"message":"API rate limit exceeded"}', { status: 403 })
      }
      if (u.endsWith('/releases/latest')) {
        const res = new Response(
          '<div class="markdown-body my-3"><h2>墨枢 v2.1.9 更新</h2><ul><li>修复 403 限流回退</li></ul></div>',
          { status: 200, headers: { 'content-type': 'text/html' } }
        )
        Object.defineProperty(res, 'url', {
          value: 'https://github.com/LilHaopeng/inknexus-studio/releases/tag/v2.1.9'
        })
        return res
      }
      if (u.includes('/releases/expanded_assets/v2.1.9')) {
        return new Response(
          '<ul><li><a href="/LilHaopeng/inknexus-studio/releases/download/v2.1.9/InkNexus.Studio.Setup.2.1.9.exe">InkNexus.Studio.Setup.2.1.9.exe</a><span>90.5 MB</span></li></ul>',
          { status: 200, headers: { 'content-type': 'text/html' } }
        )
      }
      return new Response('not found', { status: 404 })
    }) as unknown as typeof fetch

    const updater = new AppUpdaterService(tmpAppData, rateLimitedFetch)
    const info = await updater.checkForUpdates()
    expect(info.latestVersion).toBe('2.1.9')
    expect(info.hasUpdate).toBe(true)
    expect(info.assetName).toBe('InkNexus.Studio.Setup.2.1.9.exe')
    expect(info.downloadUrl).toBe(
      'https://github.com/LilHaopeng/inknexus-studio/releases/download/v2.1.9/InkNexus.Studio.Setup.2.1.9.exe'
    )
    expect(info.assetSize).toBeGreaterThan(90 * 1024 * 1024)
    expect(info.releaseNotes).toContain('修复 403 限流回退')
  })

  it('writes chcp 65001 UTF-8 codepage, passes /INSTALLDIR, and self-cleans installers on success', () => {
    const lines = buildSilentInstallerScriptLines({
      installerPath: 'C:\\Temp\\墨枢测试安装.exe',
      relaunchExe: 'D:\\软件\\墨枢\\InkNexusStudio\\墨枢 InkNexus Studio.exe',
      metaPath: 'C:\\Temp\\pending-update.json'
    })
    expect(lines[0]).toBe('@echo off')
    expect(lines[1]).toBe('chcp 65001 >nul')
    expect(
      lines.some((l) => l.includes('/S /INSTALLDIR="D:\\软件\\墨枢\\InkNexusStudio"'))
    ).toBe(true)
    expect(lines.some((l) => l.includes('del /f /q "C:\\Temp\\墨枢测试安装.exe"'))).toBe(true)
    expect(lines.some((l) => l.includes('D:\\软件\\墨枢\\InkNexusStudio\\墨枢 InkNexus Studio.exe'))).toBe(true)
  })

  it('cleanupStaleUpdateInstallers removes old installers when no newer pending update exists, keeping active newer ones', () => {
    const tmpAppData = fs.mkdtempSync(path.join(os.tmpdir(), 'inknexus-upd-clean-'))
    tempDirs.push(tmpAppData)
    const updatesDir = path.join(tmpAppData, 'updates')
    fs.mkdirSync(updatesDir, { recursive: true })

    const oldExe = path.join(updatesDir, 'InkNexus.Studio.Setup.1.9.9.exe')
    const stalePart = path.join(updatesDir, 'InkNexus.Studio.Setup.2.1.0.exe.part')
    const activeExe = path.join(updatesDir, 'InkNexus.Studio.Setup.2.2.0.exe')
    const batFile = path.join(updatesDir, 'install_and_relaunch.cmd')

    fs.writeFileSync(oldExe, 'old', 'utf8')
    fs.writeFileSync(stalePart, 'part', 'utf8')
    fs.writeFileSync(activeExe, 'new', 'utf8')
    fs.writeFileSync(batFile, '@echo off', 'utf8')
    fs.writeFileSync(
      path.join(tmpAppData, 'pending-update.json'),
      JSON.stringify({
        version: '2.2.0',
        installerPath: activeExe,
        assetName: 'InkNexus.Studio.Setup.2.2.0.exe',
        downloadedAt: Date.now()
      }),
      'utf8'
    )

    const updater = new AppUpdaterService(tmpAppData)
    const deleted1 = updater.cleanupStaleUpdateInstallers()
    expect(deleted1).toBe(2)
    expect(fs.existsSync(oldExe)).toBe(false)
    expect(fs.existsSync(stalePart)).toBe(false)
    expect(fs.existsSync(activeExe)).toBe(true)

    // Once applied / pending is cleared, even activeExe and install_and_relaunch.cmd are cleaned
    updater.clearPendingUpdate(false)
    const deleted2 = updater.cleanupStaleUpdateInstallers()
    expect(deleted2).toBe(2)
    expect(fs.existsSync(activeExe)).toBe(false)
    expect(fs.existsSync(batFile)).toBe(false)
  })
})
