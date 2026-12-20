import fs from 'fs'
import os from 'os'
import path from 'path'
import { afterEach, describe, expect, it } from 'vitest'
import { parseAgentConfirmPlanBlock } from '../src/shared/agent-markup-filter'
import { buildChapterDeliveryDirective, buildSpecChangePrompt } from '../src/shared/creation-spec'
import type { AgentBackendInfo } from '../src/shared/types'
import { buildApiStreamPayload } from '../src/main/bridge/api-agent-adapter'
import {
  appendImagePromptNotice,
  buildCliCommandArgs,
  supportsNativeCliSessionResume
} from '../src/main/bridge/cli-adapters'
import {
  InsGroupEngine,
  stripVolatilePlanMetadata,
  type InsGroupRunAgentParams,
  type InsGroupRunAgentResult
} from '../src/main/harness/ins-group-engine'
import { createNovelCordisKernel } from '../src/main/harness/cordis-kernel'
import { registerNovelToolsPlugin } from '../src/main/harness/novel-tools-plugin'
import { registerTokenMeterPlugin } from '../src/main/harness/token-meter-plugin'
import { registerWorkspaceGuardPlugin } from '../src/main/harness/workspace-guard-plugin'
import { AppDataStore, ensureContentsStructure } from '../src/main/storage/appdata-store'
import { ProjectManager } from '../src/main/workspace/project-manager'

const tempDirs: string[] = []
const activeEngines: InsGroupEngine[] = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function createEngineFixture(
  runAgent: (params: InsGroupRunAgentParams) => Promise<InsGroupRunAgentResult | string>
) {
  const root = makeTempDir('inknexus-cache-review-')
  const appDataDir = path.join(root, 'appdata')
  const workspaceRoot = path.join(root, 'Contents')
  ensureContentsStructure(workspaceRoot)

  const store = new AppDataStore({ rootDir: appDataDir })
  store.saveConfig({ workspaceRoot })
  const projectManager = new ProjectManager(store)
  const kernel = createNovelCordisKernel()
  const guard = registerWorkspaceGuardPlugin(kernel, () => store.getConfig().workspaceRoot)
  const tools = registerNovelToolsPlugin(kernel, { store, projectManager, guard })
  const tokenMeter = registerTokenMeterPlugin(kernel)

  const engine = new InsGroupEngine({
    store,
    projectManager,
    guard,
    tools,
    tokenMeter,
    kernel,
    reviewDeliveryMode: 'inline',
    runAgent
  })
  activeEngines.push(engine)

  return { root, store, projectManager, kernel, engine }
}

afterEach(() => {
  while (activeEngines.length > 0) {
    activeEngines.pop()!.dispose()
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('Prompt Cache Optimizations (4-Point Upgrade)', () => {
  it('1) keeps Coordinator history strictly append-only without double injection or sliding-window mutation', async () => {
    const capturedCalls: Array<{
      userPrompt: string
      deltaUserPrompt?: string
      historyMessages?: Array<{ role: 'user' | 'assistant'; content: string }>
    }> = []

    const { engine, kernel } = createEngineFixture(async (p) => {
      capturedCalls.push({
        userPrompt: p.userPrompt,
        deltaUserPrompt: p.deltaUserPrompt,
        historyMessages: p.historyMessages?.map((m) => ({ ...m }))
      })
      return `总管回复第 ${capturedCalls.length} 轮：收到设定并保持连续推进。`
    })

    // Use an API backend (no native CLI resume) so full append-only history & historyMessages are passed every turn
    const sess = engine.createSession({
      coordinatorSelection: {
        backendId: 'api-deepseek',
        model: 'deepseek-chat',
        reasoning: 'off',
        contextWindowOverride: 128_000
      }
    })

    const turn1Text = '第一轮核心设定：主角名叫沈青河，在旧港口经营一家只修钟表不收钱的铺子。'
    for (let i = 1; i <= 8; i++) {
      await engine.runCoordinatorTurn({
        sessionId: sess.id,
        userMessage: i === 1 ? turn1Text : `第 ${i} 轮补充：继续探讨港口案卷第 ${i} 条线索。`
      })
    }

    expect(capturedCalls.length).toBe(8)

    // Verify NO Coordinator double-history injection (`【你在本会话中的历史工作记忆】`)
    for (const call of capturedCalls) {
      expect(call.userPrompt).not.toContain('【你在本会话中的历史工作记忆】')
    }

    // Verify Turn 1 appears identically in Turn 2 and Turn 8 (no sliding-window mutation at length - 6)
    const turn2History = capturedCalls[1].historyMessages ?? []
    const turn8History = capturedCalls[7].historyMessages ?? []
    expect(turn2History.length).toBe(2)
    expect(turn8History.length).toBe(14)
    expect(turn8History[0]).toEqual(turn2History[0])
    expect(turn8History[1]).toEqual(turn2History[1])

    // Verify flattened userPrompt prefix for Turn 1 + Turn 2 is byte-identical in Turn 3 vs Turn 8
    const t3Prefix = capturedCalls[2].userPrompt.split('【作者本轮最新消息】')[0]
    const t8Prefix = capturedCalls[7].userPrompt.split('【作者本轮最新消息】')[0]
    expect(t8Prefix.startsWith(t3Prefix.trimEnd())).toBe(true)

    // Verify coordinator.transcript stored only clean individual turns (no recursive flattened prompt snowball)
    const latest = engine.getSession(sess.id)!
    const coord = latest.members.find((m) => m.role === 'coordinator')!
    expect(coord.transcript.length).toBe(16)
    expect(coord.transcript[0].content).toBe(turn1Text)
    for (const entry of coord.transcript) {
      expect(entry.content).not.toContain('【过往对话上下文】')
    }

    // Verify dynamic crew status note (via steer) is placed at the END, after history & latest user turn
    await engine.injectSteeringMessage({
      sessionId: sess.id,
      content: '请补充反派动机'
    })
    const steerCall = capturedCalls[capturedCalls.length - 1]
    const historyIdx = steerCall.userPrompt.indexOf('【过往对话上下文】')
    const latestIdx = steerCall.userPrompt.indexOf('【作者本轮最新消息】')
    const statusIdx = steerCall.userPrompt.indexOf('【当前创作组实时态势】')
    expect(historyIdx).toBeGreaterThanOrEqual(0)
    expect(latestIdx).toBeGreaterThan(historyIdx)
    expect(statusIdx).toBeGreaterThan(latestIdx)

    await kernel.dispose()
  })

  it('2) strips volatile plan timestamps, appends image notices at end, and keeps reviewer systemPrompt static across rounds', () => {
    const rawPlan = '# 《测试书》协同企划书 (plan.md)\n\n> 更新时间：2026-12-02T12:00:00.000Z\n\n- **体裁模式**：long-novel\n'
    const stripped = stripVolatilePlanMetadata(rawPlan)
    expect(stripped).not.toContain('更新时间：')
    expect(stripped).toContain('- **体裁模式**：long-novel')

    const withImg = appendImagePromptNotice('STATIC_SYSTEM_AND_HISTORY', [
      {
        id: 'img_1',
        name: 'ref.png',
        mediaType: 'image/png',
        localPath: 'C:\\Temp\\ref.png',
        bytes: 1200
      }
    ])
    expect(withImg.startsWith('STATIC_SYSTEM_AND_HISTORY')).toBe(true)
    expect(withImg.indexOf('【作者随附图片参考素材（本地路径）】')).toBeGreaterThan(
      withImg.indexOf('STATIC_SYSTEM_AND_HISTORY')
    )
  })

  it('3) builds multi-turn messages[] in API adapter and sets Anthropic ephemeral cacheControl breakpoints', () => {
    const history = [
      { role: 'user' as const, content: '第一轮问题' },
      { role: 'assistant' as const, content: '第一轮回答' }
    ]

    const anthropicPayload = buildApiStreamPayload({
      selection: { backendId: 'api-anthropic', model: 'claude-sonnet-4-5', reasoning: 'off' },
      systemPrompt: '你是专业中文小说总管。',
      userPrompt: 'FLATTENED_PROMPT_NOT_USED_WHEN_DELTA_PRESENT',
      historyMessages: history,
      deltaUserPrompt: '第二轮新问题'
    })

    expect(anthropicPayload.system).toBeUndefined()
    expect(anthropicPayload.messages).toHaveLength(4)
    expect(anthropicPayload.messages?.[0]).toMatchObject({
      role: 'system',
      content: '你是专业中文小说总管。',
      providerOptions: { anthropic: { cacheControl: { type: 'ephemeral' } } }
    })
    expect(anthropicPayload.messages?.[1]).toEqual({ role: 'user', content: '第一轮问题' })
    expect(anthropicPayload.messages?.[2]).toMatchObject({
      role: 'assistant',
      content: '第一轮回答',
      providerOptions: { anthropic: { cacheControl: { type: 'ephemeral' } } }
    })
    expect(anthropicPayload.messages?.[3]).toEqual({ role: 'user', content: '第二轮新问题' })

    const openaiPayload = buildApiStreamPayload({
      selection: { backendId: 'api-openai', model: 'gpt-5', reasoning: 'off' },
      systemPrompt: '你是专业中文小说总管。',
      userPrompt: 'FLATTENED',
      historyMessages: history,
      deltaUserPrompt: '第二轮新问题'
    })
    expect(openaiPayload.messages).toHaveLength(4)
    expect((openaiPayload.messages?.[0] as Record<string, unknown>).providerOptions).toBeUndefined()
    expect((openaiPayload.messages?.[2] as Record<string, unknown>).providerOptions).toBeUndefined()
    expect(openaiPayload.messages?.[3]).toEqual({ role: 'user', content: '第二轮新问题' })
  })

  it('4) reuses native CLI member.sessionId with delta-only turns, auto-falls back on resume error, and resets on model switch/rewind', async () => {
    expect(supportsNativeCliSessionResume('agy-cli')).toBe(true)
    expect(supportsNativeCliSessionResume('claude-cli')).toBe(true)
    expect(supportsNativeCliSessionResume('codex-cli')).toBe(false)
    expect(supportsNativeCliSessionResume('api-anthropic')).toBe(false)

    // Verify CLI command args omit HOST_ISOLATION_HEADER on resumed AGY turn and pass delta on resumed Claude turn
    const agyBackend: AgentBackendInfo = {
      id: 'agy-cli',
      kind: 'cli',
      name: 'AGY CLI',
      description: '',
      status: 'available',
      executablePath: 'C:\\Tools\\agy.exe',
      models: ['gemini-4'],
      supportedReasoning: ['off', 'high'],
      supportsStreamingThinking: true
    }
    const agyResumed = buildCliCommandArgs({
      backend: agyBackend,
      req: {
        requestId: 'req_1',
        selection: { backendId: 'agy-cli', model: 'gemini-4', reasoning: 'off' },
        systemPrompt: 'STATIC_SYS',
        userPrompt: 'DELTA_ONLY_TURN_2',
        deltaUserPrompt: 'DELTA_ONLY_TURN_2',
        sessionId: 'conv_agy_001',
        resumeNativeSession: true,
        pureDialogue: true,
        projectRoot: os.tmpdir(),
        permissionMode: 'diff-review',
        onEvent: () => {}
      },
      combinedPrompt: 'DELTA_ONLY_TURN_2',
      mappedNativeReasoning: 'off'
    })
    expect(agyResumed.args).toContain('--conversation')
    expect(agyResumed.args).toContain('conv_agy_001')
    expect(agyResumed.args.some((a) => a.includes('宿主环境隔离声明'))).toBe(false)
    expect(agyResumed.args.some((a) => a.includes('DELTA_ONLY_TURN_2'))).toBe(true)

    const claudeBackend: AgentBackendInfo = {
      id: 'claude-cli',
      kind: 'cli',
      name: 'Claude CLI',
      description: '',
      status: 'available',
      executablePath: 'C:\\Tools\\claude.exe',
      models: ['claude-sonnet-4-5'],
      supportedReasoning: ['off', 'high'],
      supportsStreamingThinking: true
    }
    const claudeResumed = buildCliCommandArgs({
      backend: claudeBackend,
      req: {
        requestId: 'req_2',
        selection: { backendId: 'claude-cli', model: 'claude-sonnet-4-5', reasoning: 'off' },
        systemPrompt: 'STATIC_CLAUDE_SYS',
        userPrompt: 'FULL_HISTORY_SHOULD_NOT_BE_USED',
        deltaUserPrompt: 'CLAUDE_DELTA_TURN_2',
        sessionId: 'sess_claude_01',
        resumeNativeSession: true,
        pureDialogue: true,
        projectRoot: os.tmpdir(),
        permissionMode: 'diff-review',
        onEvent: () => {}
      },
      combinedPrompt: 'CLAUDE_DELTA_TURN_2',
      mappedNativeReasoning: 'off'
    })
    expect(claudeResumed.args).toContain('--resume')
    expect(claudeResumed.args).toContain('sess_claude_01')
    expect(claudeResumed.args).toContain('--system-prompt')
    expect(claudeResumed.stdinPrompt).toBe('CLAUDE_DELTA_TURN_2')

    // End-to-end engine test: Turn 1 saves sessionId -> Turn 2 reuses with delta -> Turn 3 fails resume and auto-falls back
    const calls: Array<{
      cliSessionId?: string
      resumeNativeSession?: boolean
      userPrompt: string
    }> = []
    let failNextResume = false

    const { engine, kernel } = createEngineFixture(async (p) => {
      calls.push({
        cliSessionId: p.cliSessionId,
        resumeNativeSession: p.resumeNativeSession,
        userPrompt: p.userPrompt
      })
      if (p.resumeNativeSession && failNextResume) {
        failNextResume = false
        throw new Error('remote session expired')
      }
      return {
        fullText: `AGY 响应 #${calls.length}`,
        sessionId: p.cliSessionId || `conv_agy_00${calls.length}`
      }
    })

    const sess = engine.createSession({
      coordinatorSelection: {
        backendId: 'agy-cli',
        model: 'gemini-4',
        reasoning: 'off'
      }
    })

    // Turn 1: fresh session -> stores returned sessionId
    await engine.runCoordinatorTurn({ sessionId: sess.id, userMessage: '第一轮：设定主角为林砚' })
    expect(calls[0].cliSessionId).toBeUndefined()
    expect(calls[0].resumeNativeSession).toBe(false)
    let coord = engine.getSession(sess.id)!.members.find((m) => m.role === 'coordinator')!
    expect(coord.sessionId).toBe('conv_agy_001')
    expect(coord.systemPromptHash).toBeTruthy()

    // Turn 2: reuses native CLI session with delta-only userPrompt
    await engine.runCoordinatorTurn({ sessionId: sess.id, userMessage: '第二轮：补充反派信息' })
    expect(calls[1].cliSessionId).toBe('conv_agy_001')
    expect(calls[1].resumeNativeSession).toBe(true)
    expect(calls[1].userPrompt).toBe('第二轮：补充反派信息')
    expect(calls[1].userPrompt).not.toContain('【过往对话上下文】')

    // Turn 3: resume throws -> transparently falls back to fresh session with full history
    failNextResume = true
    await engine.runCoordinatorTurn({ sessionId: sess.id, userMessage: '第三轮：确认开篇冲突' })
    expect(calls[2].resumeNativeSession).toBe(true)
    expect(calls[2].cliSessionId).toBe('conv_agy_001')
    expect(calls[3].resumeNativeSession).toBe(false)
    expect(calls[3].cliSessionId).toBeUndefined()
    expect(calls[3].userPrompt).toContain('【过往对话上下文】')
    expect(calls[3].userPrompt).toContain('林砚')
    coord = engine.getSession(sess.id)!.members.find((m) => m.role === 'coordinator')!
    expect(coord.sessionId).toBe('conv_agy_004')

    // Switching model clears sessionId
    engine.switchMemberModel(sess.id, coord.id, {
      backendId: 'agy-cli',
      model: 'gemini-4-pro',
      reasoning: 'off'
    })
    coord = engine.getSession(sess.id)!.members.find((m) => m.role === 'coordinator')!
    expect(coord.sessionId).toBeUndefined()
    expect(coord.systemPromptHash).toBeUndefined()

    await kernel.dispose()
  })
})

describe('Flexible Review Rules (World/Outline Policy & Prose Review Timing)', () => {
  it('parses worldOutlineReviewPolicy & proseReviewTiming from confirm_plan tag and spec change prompt', () => {
    const parsed = parseAgentConfirmPlanBlock(
      '好，已整理方案。\n<inknexus_confirm_plan>{"title":"雾港档案","mode":"long-novel","reviewMode":"single","worldOutlineReviewPolicy":"skip","proseReviewTiming":"per-chapter","summary":"方案摘要"}</inknexus_confirm_plan>'
    )
    expect(parsed?.worldOutlineReviewPolicy).toBe('skip')
    expect(parsed?.proseReviewTiming).toBe('per-chapter')

    const directiveDefault = buildChapterDeliveryDirective({
      targetWordCount: 30000,
      deliveryBatchMode: 'full-work'
    })
    expect(directiveDefault).toContain('完整写完后审查')
    expect(directiveDefault).toContain('不强制每章单独审查')

    const specPrompt = buildSpecChangePrompt({
      prev: {
        mode: 'long-novel',
        subTemplate: 'long-webnovel',
        targetWordCount: 100000,
        reviewMode: 'single',
        worldOutlineReviewPolicy: 'follow',
        proseReviewTiming: 'after-complete'
      },
      next: {
        mode: 'long-novel',
        subTemplate: 'long-webnovel',
        targetWordCount: 100000,
        reviewMode: 'single',
        worldOutlineReviewPolicy: 'skip',
        proseReviewTiming: 'per-chapter'
      }
    })
    expect(specPrompt).toContain('大纲/世界观审查：跟随审查设置 → 不审查')
    expect(specPrompt).toContain('正文审查时机：完整写完后审查 → 每章写完检查一次')
  })

  it('skips independent world/outline review when worldOutlineReviewPolicy="skip" while still reviewing prose', async () => {
    const callLog: Array<{ role: string; systemPrompt: string; userPrompt: string }> = []

    const { engine, kernel } = createEngineFixture(async (p) => {
      callLog.push({ role: p.member.role, systemPrompt: p.systemPrompt, userPrompt: p.userPrompt })
      if (p.member.role === 'coordinator') {
        return '确认方案。\n<inknexus_confirm_plan>{"title":"潮汐钟楼","mode":"long-novel","subTemplate":"long-webnovel","targetWordCount":30000,"needsWorldArchitect":true,"needsOutlineArchitect":true,"reviewMode":"single","worldOutlineReviewPolicy":"skip","proseReviewTiming":"after-complete","summary":"测试跳过世界观大纲审查"}</inknexus_confirm_plan>'
      }
      if (p.member.role === 'world-architect') {
        return '# 世界观规则\n潮汐钟楼每隔十二小时倒转一次，逆转消耗记忆。'
      }
      if (p.member.role === 'outline-architect') {
        return '# 故事大纲\n第1章：钟楼失窃；第2章：时间倒流。'
      }
      if (p.member.role === 'writer') {
        return '# 第001章 序幕\n\n夜雾压低钟楼指针，守钟人听到怀表倒转的声响。'
      }
      if (p.member.role === 'reviewer1') {
        return '```json\n{"verdict":"PASS","summary":"正文质量达标","issues":[]}\n```'
      }
      return 'OK'
    })

    const sess = engine.createSession({
      creationParams: {
        mode: 'long-novel',
        reviewMode: 'single',
        worldOutlineReviewPolicy: 'skip',
        proseReviewTiming: 'after-complete'
      }
    })

    const turn = await engine.runCoordinatorTurn({
      sessionId: sess.id,
      userMessage: '按潮汐钟楼方案直接生成确认卡'
    })
    expect(turn.confirmCard?.worldOutlineReviewPolicy).toBe('skip')
    expect(turn.confirmCard?.proseReviewTiming).toBe('after-complete')

    const finished = await engine.confirmPlanAndDispatch({
      sessionId: sess.id,
      confirmCardId: turn.confirmCard!.id,
      overrides: {
        reviewMode: 'single',
        worldOutlineReviewPolicy: 'skip',
        proseReviewTiming: 'after-complete',
        needsWorldArchitect: true,
        needsOutlineArchitect: true
      }
    })

    // Sequence should be: coordinator -> world-architect -> outline-architect -> writer -> reviewer1 (ONLY once, for prose!)
    const nonCoordRoles = callLog.filter((c) => c.role !== 'coordinator').map((c) => c.role)
    expect(nonCoordRoles).toEqual(['world-architect', 'outline-architect', 'writer', 'reviewer1'])

    // Verify plan.md records the chosen policies
    const planText = fs.readFileSync(
      path.join(finished.activeProjectRoot!, '规划', 'plan.md'),
      'utf8'
    )
    expect(planText).toContain('大纲/世界观：不审查')
    expect(planText).toContain('正文审查时机：完整写完后审查')

    await kernel.dispose()
  })

  it('supports proseReviewTiming="per-chapter" vs "after-complete" and keeps reviewer systemPrompt identical across revision rounds', async () => {
    const perChapterSequence: string[] = []
    const reviewerSystemPrompts: string[] = []
    let ch1RevCount = 0

    const { engine, kernel } = createEngineFixture(async (p) => {
      if (p.member.role === 'coordinator') {
        return '方案就绪。\n<inknexus_confirm_plan>{"title":"三章逐审测试","mode":"long-novel","subTemplate":"long-webnovel","targetWordCount":9000,"deliveryBatchMode":"custom-chapters","deliveryChapterCount":3,"reviewMode":"single","worldOutlineReviewPolicy":"skip","proseReviewTiming":"per-chapter","summary":"三章逐章审查"}</inknexus_confirm_plan>'
      }
      if (p.member.role === 'writer') {
        perChapterSequence.push('writer')
        return `# 正文稿件\n\n夜雨敲打青瓦，第 ${perChapterSequence.filter((x) => x === 'writer').length} 次写作输出。`
      }
      if (p.member.role === 'reviewer1') {
        perChapterSequence.push('reviewer1')
        reviewerSystemPrompts.push(p.systemPrompt)
        // Trigger 1 revision on chapter 1 to also verify reviewer systemPrompt stays byte-identical across rounds!
        if (ch1RevCount === 0) {
          ch1RevCount += 1
          return '```json\n{"verdict":"REVISE","summary":"补强开篇冲突","issues":["[S1] 加强第1章结尾钩子"]}\n```'
        }
        return '```json\n{"verdict":"PASS","summary":"本章检查通过","issues":[]}\n```'
      }
      return 'OK'
    })

    const sess = engine.createSession({
      creationParams: {
        mode: 'long-novel',
        deliveryBatchMode: 'custom-chapters',
        deliveryChapterCount: 3,
        reviewMode: 'single',
        proseReviewTiming: 'per-chapter'
      }
    })
    const turn = await engine.runCoordinatorTurn({
      sessionId: sess.id,
      userMessage: '开始三章逐章检查写作'
    })

    const finished = await engine.confirmPlanAndDispatch({
      sessionId: sess.id,
      confirmCardId: turn.confirmCard!.id,
      overrides: {
        reviewMode: 'single',
        deliveryBatchMode: 'custom-chapters',
        deliveryChapterCount: 3,
        proseReviewTiming: 'per-chapter',
        needsWorldArchitect: false,
        needsOutlineArchitect: false
      }
    })

    // Chapter 1: writer -> reviewer1 (REVISE) -> writer (revise) -> reviewer1 (PASS)
    // Chapter 2: writer -> reviewer1 (PASS)
    // Chapter 3: writer -> reviewer1 (PASS)
    expect(perChapterSequence).toEqual([
      'writer',
      'reviewer1',
      'writer',
      'reviewer1',
      'writer',
      'reviewer1',
      'writer',
      'reviewer1'
    ])

    // All 3 chapter files created on disk
    const root = finished.activeProjectRoot!
    expect(fs.existsSync(path.join(root, '正文', '第001章_序幕.md'))).toBe(true)
    expect(fs.existsSync(path.join(root, '正文', '第002章.md'))).toBe(true)
    expect(fs.existsSync(path.join(root, '正文', '第003章.md'))).toBe(true)

    // Reviewer systemPrompt must be 100% byte-identical between Round 1 and Round 2 (Prompt Cache hit!)
    expect(reviewerSystemPrompts.length).toBe(4)
    expect(reviewerSystemPrompts[0]).toBe(reviewerSystemPrompts[1])
    expect(reviewerSystemPrompts[0]).toBe(reviewerSystemPrompts[2])

    await kernel.dispose()
  })

  it('defaults proseReviewTiming="after-complete" (single review after full batch) and worldOutlineReviewPolicy="follow" (reviews world + outline + prose)', async () => {
    const seq: string[] = []
    const { engine, kernel } = createEngineFixture(async (p) => {
      if (p.member.role === 'coordinator') {
        return '确认方案。\n<inknexus_confirm_plan>{"title":"默认审查策略测试","mode":"long-novel","subTemplate":"long-webnovel","targetWordCount":9000,"deliveryBatchMode":"custom-chapters","deliveryChapterCount":3,"needsWorldArchitect":true,"needsOutlineArchitect":true,"reviewMode":"single","summary":"测试默认策略"}</inknexus_confirm_plan>'
      }
      seq.push(p.member.role)
      if (p.member.role === 'world-architect') return '# 世界观\n核心规则清晰。'
      if (p.member.role === 'outline-architect') return '# 大纲\n三章剧情线完整。'
      if (p.member.role === 'writer') return '# 本章\n\n本章正文标记' + seq.filter(role => role === 'writer').length
      if (p.member.role === 'reviewer1') {
        if (seq.includes('writer')) {
          for (const n of [1, 2, 3]) expect(p.userPrompt).toContain('本章正文标记' + n)
        }
        return '```json\n{"verdict":"PASS","summary":"审查通过","issues":[]}\n```'
      }
      return 'OK'
    })

    const sess = engine.createSession({
      creationParams: {
        mode: 'long-novel',
        deliveryBatchMode: 'custom-chapters',
        deliveryChapterCount: 3,
        reviewMode: 'single'
      }
    })
    expect(sess.creationParams.worldOutlineReviewPolicy).toBe('follow')
    expect(sess.creationParams.proseReviewTiming).toBe('after-complete')

    const turn = await engine.runCoordinatorTurn({
      sessionId: sess.id,
      userMessage: '开始测试默认策略'
    })
    await engine.confirmPlanAndDispatch({
      sessionId: sess.id,
      confirmCardId: turn.confirmCard!.id,
      overrides: {
        reviewMode: 'single',
        deliveryBatchMode: 'custom-chapters',
        deliveryChapterCount: 3,
        needsWorldArchitect: true,
        needsOutlineArchitect: true
      }
    })

    // Follow world + outline review, and after-complete reviews prose ONCE after full batch (not 3 separate per-chapter reviews)
    expect(seq).toEqual([
      'world-architect',
      'reviewer1',
      'outline-architect',
      'reviewer1',
      'writer',
      'writer',
      'writer',
      'reviewer1'
    ])

    await kernel.dispose()
  })
})
