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

import { AppUpdaterService, isNewerSemver } from '../src/main/updater/app-updater'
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
})
