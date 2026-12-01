import fs from 'fs'
import os from 'os'
import path from 'path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createNovelCordisKernel } from '@main/harness/cordis-kernel'
import { DshSidecarBridge } from '@main/harness/dsh-sidecar-bridge'
import { registerNovelToolsPlugin } from '@main/harness/novel-tools-plugin'
import {
  estimateCjkTokens,
  extractCacheTokensFromMetadata,
  registerTokenMeterPlugin,
  resolveContextWindow
} from '@main/harness/token-meter-plugin'
import {
  registerWorkspaceGuardPlugin,
  SecurityError
} from '@main/harness/workspace-guard-plugin'
import { AppDataStore, ensureContentsStructure } from '@main/storage/appdata-store'
import { ProjectManager } from '@main/workspace/project-manager'

const tempDirs: string[] = []

function makeTempEnv() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'inknexus-harness-guard-'))
  tempDirs.push(base)
  const appDataDir = path.join(base, 'appdata')
  const workspaceRoot = path.join(base, 'Contents')
  ensureContentsStructure(workspaceRoot)

  const store = new AppDataStore({ rootDir: appDataDir })
  store.saveConfig({ workspaceRoot })
  const projectManager = new ProjectManager(store)
  const kernel = createNovelCordisKernel()
  const guard = registerWorkspaceGuardPlugin(kernel, () => store.getConfig().workspaceRoot)
  const tools = registerNovelToolsPlugin(kernel, { store, projectManager, guard })
  const tokenMeter = registerTokenMeterPlugin(kernel)

  return { base, appDataDir, workspaceRoot, store, projectManager, kernel, guard, tools, tokenMeter }
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('NovelCordisKernel & NovelWorkspaceGuard', () => {
  it('blocks any OS path outside workspaceRoot regardless of selected or all-works scopeMode', async () => {
    const { base, workspaceRoot, kernel, guard } = makeTempEnv()
    const outsideFile = path.join(base, 'outside-secret.txt')
    const traversalPath = path.join(workspaceRoot, '..', 'outside-secret.txt')

    // Even in all-works mode, outside paths MUST throw SecurityError
    guard.setPolicy('sess-1', {
      scopeMode: 'all-works',
      allowedProjectRoots: [],
      autoGrantedProjectRoots: []
    })

    expect(() => guard.canAccessPath('sess-1', outsideFile, 'read')).toThrow(SecurityError)
    expect(() => guard.canAccessPath('sess-1', traversalPath, 'write')).toThrow(SecurityError)
    expect(() => guard.autoGrantProject('sess-1', path.dirname(outsideFile))).toThrow(SecurityError)
    expect(() =>
      guard.requestApproval({
        sessionId: 'sess-1',
        projectRoot: path.dirname(outsideFile),
        relPath: 'outside-secret.txt',
        operation: 'write',
        requestedBy: 'writer'
      })
    ).toThrow(SecurityError)

    await kernel.dispose()
    expect(kernel.isDisposed).toBe(true)
  })

  it('enforces selected vs all-works mode and auto-grants newly created project with zero prompt', async () => {
    const { workspaceRoot, projectManager, kernel, guard, tools } = makeTempEnv()
    const permissionEvents: Array<{ sessionId: string; count: number }> = []
    kernel.on('novel/permission-updated', (sid, policy) => {
      permissionEvents.push({ sessionId: sid, count: policy.autoGrantedProjectRoots.length })
    })

    // Pre-existing work inside workspaceRoot
    const existing = projectManager.createNewProject({
      parentDir: workspaceRoot,
      title: '旧作档案',
      mode: 'long-novel'
    })
    const existingChapter = path.join(existing.summary.rootPath, '正文', '第001章_序幕.md')

    // In default 'selected' mode, existing work is NOT accessible without whitelist/approval
    const deniedCheck = guard.canAccessPath('sess-a', existingChapter, 'write')
    expect(deniedCheck.allowed).toBe(false)
    expect(deniedCheck.requiresApproval).toBe(true)

    // Creating a new project auto-grants it immediately with ZERO prompt
    const created = tools.novel_create_project('sess-a', {
      title: '星海新篇',
      mode: 'short-webnovel',
      subTemplate: 'short-flash'
    })
    expect(created.autoGranted).toBe(true)
    expect(permissionEvents.some((e) => e.sessionId === 'sess-a' && e.count === 1)).toBe(true)

    const newDraftPath = path.join(created.summary.rootPath, '正文', '01_第一节_开篇.md')
    expect(guard.canAccessPath('sess-a', newDraftPath, 'write').allowed).toBe(true)

    // Existing work still blocked in selected mode until switched to all-works
    expect(guard.canAccessPath('sess-a', existingChapter, 'write').allowed).toBe(false)

    guard.updatePolicy('sess-a', { scopeMode: 'all-works' })
    expect(guard.canAccessPath('sess-a', existingChapter, 'write').allowed).toBe(true)

    await kernel.dispose()
  })

  it('supports approval flow: allowed-once consumes once, allowed-session persists, rejected stays blocked', async () => {
    const { workspaceRoot, projectManager, kernel, guard } = makeTempEnv()
    const approvalListener = vi.fn()
    kernel.on('novel/approval-requested', approvalListener)

    const existing = projectManager.createNewProject({
      parentDir: workspaceRoot,
      title: '旧作待批',
      mode: 'long-novel'
    })
    const targetFile = path.join(existing.summary.rootPath, '正文', '第001章_序幕.md')

    // 1. rejected
    const reqReject = guard.requestApproval({
      sessionId: 'sess-appr',
      projectRoot: existing.summary.rootPath,
      relPath: '正文/第001章_序幕.md',
      operation: 'edit',
      requestedBy: 'writer'
    })
    expect(approvalListener).toHaveBeenCalledTimes(1)
    const pReject = reqReject.waitForDecision()
    guard.resolveApproval(reqReject.card.id, 'rejected')
    expect(await pReject).toBe('rejected')
    expect(guard.canAccessPath('sess-appr', targetFile, 'edit').allowed).toBe(false)

    // 2. allowed-once: permits one access then blocks again
    const reqOnce = guard.requestApproval({
      sessionId: 'sess-appr',
      projectRoot: existing.summary.rootPath,
      relPath: '正文/第001章_序幕.md',
      operation: 'edit',
      requestedBy: 'writer'
    })
    const pOnce = reqOnce.waitForDecision()
    guard.resolveApproval(reqOnce.card.id, 'allowed-once')
    expect(await pOnce).toBe('allowed-once')

    const firstTry = guard.canAccessPath('sess-appr', targetFile, 'edit')
    expect(firstTry.allowed).toBe(true)
    expect(firstTry.grantedOnce).toBe(true)
    expect(guard.canAccessPath('sess-appr', targetFile, 'edit').allowed).toBe(false)

    // 3. allowed-session: adds projectRoot to allowedProjectRoots
    const reqSession = guard.requestApproval({
      sessionId: 'sess-appr',
      projectRoot: existing.summary.rootPath,
      relPath: '正文/第001章_序幕.md',
      operation: 'edit',
      requestedBy: 'writer'
    })
    const pSession = reqSession.waitForDecision()
    guard.resolveApproval(reqSession.card.id, 'allowed-session')
    expect(await pSession).toBe('allowed-session')

    expect(guard.canAccessPath('sess-appr', targetFile, 'edit').allowed).toBe(true)
    expect(guard.canAccessPath('sess-appr', targetFile, 'write').allowed).toBe(true)

    await kernel.dispose()
  })

  it('creates ai-before-apply snapshots and enforces canon locks in NovelToolExecutor', async () => {
    const { store, kernel, tools } = makeTempEnv()
    const created = tools.novel_create_project('sess-tools', {
      title: '快照与正典测试',
      mode: 'long-novel'
    })
    const root = created.summary.rootPath
    const rel = '正文/第001章_序幕.md'

    // Existing file overwrite -> creates ai-before-apply snapshot
    const writeRes = tools.novel_write_asset(
      'sess-tools',
      root,
      rel,
      '# 第001章 序幕\n\n夜雨落进青石巷，提灯人停在门前。',
      '写入第一章初稿',
      'writer'
    )
    expect(writeRes.snapshotted).toBe(true)
    expect(writeRes.wordCount).toBeGreaterThan(10)

    const snaps = store.listSnapshots(root)
    expect(snaps.length).toBe(1)
    expect(snaps[0].source).toBe('ai-before-apply')

    // Lock canon file -> direct overwrite rejected, diff-only returns pending proposal
    store.setCanonLock(root, rel, true)
    expect(() =>
      tools.novel_write_asset('sess-tools', root, rel, '强行覆写', '直接覆写', 'writer')
    ).toThrow(/锁定/)

    const diffRes = tools.novel_write_asset(
      'sess-tools',
      root,
      rel,
      '# 第001章 序幕\n\n修订版内容。',
      '建议修订',
      'writer',
      { mode: 'diff-only' }
    )
    expect(diffRes.diffOnly).toBe(true)
    expect(diffRes.proposal?.status).toBe('pending')

    const lint = await tools.novel_lint_chapter(root, rel, 'long-novel', 'sess-tools')
    expect(lint.status).toBe('warn') // short draft triggers warning in builtin lint
    expect(lint.metrics['字数']).toBeGreaterThan(0)

    await kernel.dispose()
  })
})

describe('TokenMeterService & DshSidecarBridge', () => {
  it('resolves model context windows and computes exact + cache hit rate telemetry', async () => {
    const { kernel, tokenMeter } = makeTempEnv()
    const received: number[] = []
    kernel.on('novel/telemetry', (_sid, snap) => received.push(snap.contextUsedTokens))

    expect(resolveContextWindow('api-google', 'gemini-4-neon')).toBe(1_000_000)
    expect(resolveContextWindow('api-anthropic', 'claude-sonnet-5-5')).toBe(200_000)
    expect(resolveContextWindow('api-deepseek', 'deepseek-chat')).toBe(64_000)
    expect(resolveContextWindow('api-deepseek', 'deepseek-v4-pro')).toBe(128_000)
    expect(resolveContextWindow('api-openai', 'gpt-4o')).toBe(128_000)
    expect(resolveContextWindow('api-custom', 'custom-model', 262144)).toBe(262144)
    expect(resolveContextWindow('api-custom', 'custom-model')).toBe(128_000)

    const dsSnap = tokenMeter.recordExactUsage({
      backendId: 'api-deepseek',
      model: 'deepseek-v4-pro',
      promptTokens: 10_000,
      completionTokens: 2_000,
      providerMetadata: { deepseek: { promptCacheHitTokens: 6_000, promptCacheMissTokens: 4_000 } },
      durationMs: 2_000,
      sessionId: 'sess-meter'
    })

    expect(dsSnap.isEstimated).toBe(false)
    expect(dsSnap.contextUsedTokens).toBe(12_000)
    expect(dsSnap.contextWindowTokens).toBe(128_000)
    expect(dsSnap.cacheReadTokens).toBe(6_000)
    expect(dsSnap.cacheHitRate).toBeCloseTo(0.6, 2)
    expect(dsSnap.tokensPerSecond).toBe(1000)
    expect(received).toContain(12_000)

    // Anthropic cache metadata extraction
    const claudeMeta = extractCacheTokensFromMetadata({
      anthropic: { cacheReadInputTokens: 8000, cacheCreationInputTokens: 1000 }
    })
    expect(claudeMeta.cacheReadTokens).toBe(8000)
    expect(claudeMeta.cacheWriteTokens).toBe(1000)

    await kernel.dispose()
  })

  it('tracks live streaming CJK estimated tok/s and upgrades cleanly to exact usage', async () => {
    const { kernel, tokenMeter } = makeTempEnv()
    let fakeNow = 1000
    const tracker = tokenMeter.createStreamTracker({
      backendId: 'claude-code',
      model: 'claude-opus-5-5',
      promptText: '请写一段江南夜雨开篇。',
      sessionId: 'sess-stream',
      sourceLabel: 'CLI 估算统计',
      now: () => fakeNow
    })

    fakeNow = 1100
    const s1 = tracker.onDelta('青砖巷口落着细雨，油纸伞檐滴水成线。')
    expect(s1.isEstimated).toBe(true)
    expect(s1.sourceLabel).toBe('CLI 估算统计')
    expect(s1.outputTokens).toBeGreaterThan(0)

    fakeNow = 2100
    const s2 = tracker.onDelta('他推开木门，案上那盏冷掉的茶还冒着极淡的青气。')
    expect(s2.isEstimated).toBe(true)
    expect(s2.tokensPerSecond).toBeGreaterThan(0)
    expect(estimateCjkTokens('你好世界')).toBeGreaterThan(0)

    const exact = tracker.finalizeExact({
      promptTokens: 500,
      completionTokens: 120,
      providerMetadata: { openai: { cachedPromptTokens: 250 } }
    })
    expect(exact.isEstimated).toBe(false)
    expect(exact.inputTokens).toBe(500)
    expect(exact.outputTokens).toBe(120)
    expect(exact.cacheReadTokens).toBe(250)
    expect(exact.cacheHitRate).toBeCloseTo(0.5, 2)

    await kernel.dispose()
  })

  it('degrades gracefully without crashing when dsh binary is missing', async () => {
    const { store, workspaceRoot, guard, kernel } = makeTempEnv()
    const bridge = new DshSidecarBridge({
      store,
      workspaceRoot,
      guard,
      executablePath: path.join(workspaceRoot, 'non-existent-dsh-binary.exe')
    })

    const availability = bridge.checkAvailability()
    expect(availability.dshHome).toBe(path.join(store.rootDir, 'dsh-home'))
    // On machines without dsh installed, available is false and start returns false cleanly
    if (!availability.available) {
      expect(await bridge.start()).toBe(false)
      expect(bridge.resumeSession('sess-x')).toBeNull()
    }
    await expect(bridge.dispose()).resolves.toBeUndefined()
    await kernel.dispose()
  })
})
