import fs from 'fs'
import os from 'os'
import path from 'path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  InsGroupEngine,
  type InsGroupRunAgentParams
} from '@main/harness/ins-group-engine'
import {
  buildRoleCompactionPrompts,
  computeDiskContextCharBudget,
  microPruneTurnContent,
  parseCompactSlashCommand,
  selectCompactionReasoning,
  shouldAutoCompact
} from '@main/harness/context-compactor'
import { createNovelCordisKernel } from '@main/harness/cordis-kernel'
import { registerNovelToolsPlugin } from '@main/harness/novel-tools-plugin'
import { registerTokenMeterPlugin } from '@main/harness/token-meter-plugin'
import { registerWorkspaceGuardPlugin } from '@main/harness/workspace-guard-plugin'
import { AppDataStore, ensureContentsStructure } from '@main/storage/appdata-store'
import { ProjectManager } from '@main/workspace/project-manager'
import type { ReasoningLevel } from '@shared/types'

const tempDirs: string[] = []
const activeEngines: InsGroupEngine[] = []

function createFixture(
  runAgent: (params: InsGroupRunAgentParams) => Promise<string>,
  autoCompactThreshold = 0.8
) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'inknexus-compact-'))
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

  const engine = new InsGroupEngine({
    store,
    projectManager,
    guard,
    tools,
    tokenMeter,
    kernel,
    autoCompactThreshold,
    runAgent
  })
  activeEngines.push(engine)

  return { base, store, projectManager, kernel, engine }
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

describe('Context Compactor Helpers', () => {
  it('parses /compact slash commands with optional @role targets and focus notes', () => {
    expect(parseCompactSlashCommand('正常聊聊大纲')).toBeNull()
    expect(parseCompactSlashCommand('  /compact  ')).toEqual({})
    expect(parseCompactSlashCommand('/compact 保留主角林彻与黑潮设定')).toEqual({
      focusInstructions: '保留主角林彻与黑潮设定'
    })
    expect(parseCompactSlashCommand('/compact @作者 保留前两章冷峻声口')).toEqual({
      targetRole: 'writer',
      focusInstructions: '保留前两章冷峻声口'
    })
    expect(parseCompactSlashCommand('/compact @世界观工程师 保留核心法则')).toEqual({
      targetRole: 'world-architect',
      focusInstructions: '保留核心法则'
    })
    expect(parseCompactSlashCommand('/compact @all')).toEqual({
      targetRole: 'all'
    })
  })

  it('prunes hidden markup and oversized disk blocks and triggers at >= 80% threshold', () => {
    const hugeDisk = `前期确认。\n【当前项目磁盘 .md 文件实存内容】\n${'设定条文'.repeat(220)}\n【补充说明】保留结尾`
    const pruned = microPruneTurnContent(
      `${hugeDisk}\n<inknexus_step>{"title":"hidden"}</inknexus_step>`,
      900
    )
    expect(pruned).not.toContain('<inknexus_step>')
    expect(pruned).toContain('已省略磁盘原文引用')
    expect(pruned).toContain('保留结尾')

    expect(
      shouldAutoCompact({
        projectedPromptTokens: 790,
        contextWindowTokens: 1000,
        compactableItemCount: 4
      })
    ).toBe(false)
    expect(
      shouldAutoCompact({
        projectedPromptTokens: 800,
        contextWindowTokens: 1000,
        compactableItemCount: 4
      })
    ).toBe(true)
    expect(
      shouldAutoCompact({
        projectedPromptTokens: 900,
        contextWindowTokens: 1000,
        compactableItemCount: 1
      })
    ).toBe(false)
    expect(
      shouldAutoCompact({
        projectedPromptTokens: 400,
        lastReportedRatio: 0.82,
        contextWindowTokens: 1000,
        compactableItemCount: 3
      })
    ).toBe(true)

    expect(selectCompactionReasoning(['high', 'low', 'off'])).toBe('off')
    expect(selectCompactionReasoning(['high', 'medium', 'low'])).toBe('low')
    expect(computeDiskContextCharBudget(2000, 14000)).toBe(1800)

    const p = buildRoleCompactionPrompts({
      role: 'outline-architect',
      displayName: '大纲工程师',
      turnsText: '[指令] 拆10章',
      projectTitle: '烬海潮汐',
      focusInstructions: '保留第5章反转'
    })
    expect(p.userPrompt).toContain('全书主线弧线')
    expect(p.userPrompt).toContain('保留第5章反转')
  })
})

describe('Auto-Compaction (~80%) & Manual /compact Across Coordinator and Collaborators', () => {
  it('auto-compacts Coordinator conversation above 80%, injects handoff summary, and preserves UI history', async () => {
    const compactionCalls: Array<{
      role: string
      reasoning: ReasoningLevel
      userPrompt: string
    }> = []
    const normalPrompts: string[] = []

    const { engine, kernel } = createFixture(async (p) => {
      if (p.systemPrompt.includes('上下文压缩整理专家')) {
        compactionCalls.push({
          role: p.member.role,
          reasoning: p.selection.reasoning,
          userPrompt: p.userPrompt
        })
        return '### 总管交接摘要\n- 已锁定书名《暮雪长明》，主角沈昼，禁区名为白渊。\n- 作者要求第1章保持冷硬白描，禁止系统面板。'
      }
      normalPrompts.push(p.userPrompt)
      return `已收到设定：${'详尽剧情推演与角色动机记录。'.repeat(18)}`
    }, 0.8)

    const sess = engine.createSession({
      coordinatorSelection: {
        backendId: 'dsh-cli',
        model: 'DeepSeek-V4.1-Flash',
        reasoning: 'high',
        contextWindowOverride: 1100
      }
    })
    sess.dshSessionId = 'dsh_old_session_to_reset'

    for (let i = 1; i <= 5; i++) {
      await engine.runCoordinatorTurn({
        sessionId: sess.id,
        userMessage: `第 ${i} 轮讨论：围绕《暮雪长明》主角沈昼在白渊禁区的情节规则进行详细推演。`
      })
    }

    const afterAuto = engine.getSession(sess.id)!
    expect(compactionCalls.length).toBeGreaterThanOrEqual(1)
    expect(compactionCalls[0].role).toBe('coordinator')
    expect(compactionCalls[0].reasoning).toBe('off')
    expect(afterAuto.compactedContext?.trigger).toBe('auto')
    expect(afterAuto.compactedContext?.summary).toContain('沈昼')
    expect(afterAuto.compactedContext?.afterTokens).toBeLessThan(
      afterAuto.compactedContext!.beforeTokens
    )
    expect(afterAuto.dshSessionId).toBeUndefined()
    expect(afterAuto.messages.some((m) => m.kind === 'compaction-notice')).toBe(true)

    // Subsequent Coordinator prompt must carry both the compacted summary and recent verbatim turns
    const preLen = normalPrompts.length
    await engine.runCoordinatorTurn({
      sessionId: sess.id,
      userMessage: '按上面敲定的直接推进吧'
    })
    const latestCoordPrompt = normalPrompts[preLen]
    expect(latestCoordPrompt).toContain('【已压缩的会话记忆摘要】')
    expect(latestCoordPrompt).toContain('【过往对话上下文】')
    expect(latestCoordPrompt).toContain('沈昼')

    await kernel.dispose()
  })

  it('auto-compacts collaborator transcripts at >=80% and supports deterministic fallback when LLM fails', async () => {
    const memberCompactionCalls: Array<{ role: string; prompt: string }> = []
    const writerPrompts: string[] = []
    let failCompactionLlm = false

    const { engine, store, kernel } = createFixture(async (p) => {
      if (p.systemPrompt.includes('上下文压缩整理专家')) {
        memberCompactionCalls.push({ role: p.member.role, prompt: p.userPrompt })
        if (failCompactionLlm) {
          throw new Error('temporary compaction error')
        }
        return `### 「${p.member.displayName}」记忆摘要\n- 保留核心世界规则：灵脉每次逆行需损耗十年寿命，不可违反。`
      }
      if (p.member.role === 'writer') {
        writerPrompts.push(p.userPrompt)
      }
      return `已处理请求：${'详细的设定与章节推进推演，涵盖场景细节、人物冲突与后续伏笔安排。'.repeat(16)}`
    }, 0.8)

    const sess = engine.createSession({
      coordinatorSelection: {
        backendId: 'dsh-cli',
        model: 'DeepSeek-V4.1-Flash',
        reasoning: 'low',
        contextWindowOverride: 1100
      }
    })

    // Seed an active world-architect and writer with accumulated transcripts pushing past 80% of 1100 tokens
    const now = Date.now()
    sess.members.push(
      {
        id: 'mem_world_test',
        role: 'world-architect',
        displayName: '世界观工程师',
        avatarId: 'world-architect-f1',
        state: 'waiting',
        selection: {
          backendId: 'dsh-cli',
          model: 'DeepSeek-V4.1-Flash',
          reasoning: 'low',
          contextWindowOverride: 1100
        },
        sessionId: 'cli_world_1',
        roundCount: 4,
        transcript: Array.from({ length: 6 }, (_, idx) => ({
          role: idx % 2 === 0 ? ('user' as const) : ('assistant' as const),
          content: `第${idx + 1}条世界观讨论记录：灵脉逆行代价、宗门税率与九境封印边界详述。${'补充推演条款。'.repeat(28)}`,
          timestamp: now + idx
        })),
        updatedAt: now
      },
      {
        id: 'mem_writer_test',
        role: 'writer',
        displayName: '作者',
        avatarId: 'writer-m1',
        state: 'waiting',
        selection: {
          backendId: 'dsh-cli',
          model: 'DeepSeek-V4.1-Flash',
          reasoning: 'low',
          contextWindowOverride: 1100
        },
        sessionId: 'cli_writer_1',
        roundCount: 4,
        transcript: Array.from({ length: 6 }, (_, idx) => ({
          role: idx % 2 === 0 ? ('user' as const) : ('assistant' as const),
          content: `第${idx + 1}轮写作记忆：第1章码头雨夜刺杀镜头与冷峻白描声口锁定。${'动作细节记录。'.repeat(28)}`,
          timestamp: now + idx
        })),
        updatedAt: now
      }
    )
    store.saveAgentSession(sess)

    // 1. World-architect exceeds 80% on next invocation -> auto-compacts via LLM
    await engine.sendMessageToMember({
      sessionId: sess.id,
      memberId: 'mem_world_test',
      message: '请继续核对灵脉代价细节'
    })
    const updatedSess1 = engine.getSession(sess.id)!
    const worldMember = updatedSess1.members.find((m) => m.id === 'mem_world_test')!
    expect(memberCompactionCalls.some((c) => c.role === 'world-architect')).toBe(true)
    expect(worldMember.compactedMemory?.trigger).toBe('auto')
    expect(worldMember.compactedMemory?.summary).toContain('十年寿命')
    expect(worldMember.sessionId).toBeUndefined()
    expect(updatedSess1.boardMessages.some((b) => b.content.includes('已自动压缩'))).toBe(true)

    // 2. Writer auto-compacts with deterministic fallback when compaction LLM fails
    failCompactionLlm = true
    await engine.sendMessageToMember({
      sessionId: sess.id,
      memberId: 'mem_writer_test',
      message: '请续写第2章开头'
    })
    const updatedSess2 = engine.getSession(sess.id)!
    const writerMember = updatedSess2.members.find((m) => m.id === 'mem_writer_test')!
    expect(memberCompactionCalls.some((c) => c.role === 'writer')).toBe(true)
    expect(writerMember.compactedMemory?.trigger).toBe('auto')
    expect(writerMember.compactedMemory?.summary).toContain('会话记忆交接摘要')
    expect(writerPrompts[0]).toContain('【已压缩的历史记忆摘要】')

    await kernel.dispose()
  })

  it('supports manual /compact command (all targets + @role targeted) with focus instructions', async () => {
    const compactInputs: Array<{ role: string; userPrompt: string }> = []

    const { engine, store, kernel } = createFixture(async (p) => {
      if (p.systemPrompt.includes('上下文压缩整理专家')) {
        compactInputs.push({ role: p.member.role, userPrompt: p.userPrompt })
        return `### 手动压缩摘要（${p.member.displayName}）\n- 已按指令重点保留关键设定与近期进度。`
      }
      return '正常推演回复：包含主角林彻与白银怀表的核心线索。'
    }, 0.8)

    const sess = engine.createSession()
    await engine.runCoordinatorTurn({ sessionId: sess.id, userMessage: '立项讨论：主角叫林彻，持有白银怀表。' })
    await engine.runCoordinatorTurn({ sessionId: sess.id, userMessage: '确定都市奇幻悬疑风格，共10章。' })
    await engine.runCoordinatorTurn({ sessionId: sess.id, userMessage: '第1章要在地铁站开篇。' })
    await engine.runCoordinatorTurn({ sessionId: sess.id, userMessage: '反派组织叫钟表匠。' })

    const now = Date.now()
    const latest1 = engine.getSession(sess.id)!
    latest1.members.push({
      id: 'mem_outline_man',
      role: 'outline-architect',
      displayName: '大纲工程师',
      avatarId: 'outline-architect-m1',
      state: 'waiting',
      selection: { backendId: 'dsh-cli', model: 'DeepSeek-V4.1-Flash', reasoning: 'low' },
      roundCount: 2,
      transcript: [
        { role: 'user', content: '拆解10章结构', timestamp: now },
        { role: 'assistant', content: '第1-3章地铁站事件与钟表匠登场。', timestamp: now + 1 },
        { role: 'user', content: '第4章反转', timestamp: now + 2 },
        { role: 'assistant', content: '怀表其实是时间锚点。', timestamp: now + 3 }
      ],
      updatedAt: now
    })
    store.saveAgentSession(latest1)

    // 1. Global /compact with focus instructions compacts Coordinator + active collaborators
    const resAll = await engine.runCoordinatorTurn({
      sessionId: sess.id,
      userMessage: '/compact 务必保留主角林彻、白银怀表与钟表匠组织'
    })
    const cardMsg = [...resAll.session.messages].reverse().find((m) => m.compactionCard)
    expect(cardMsg?.kind).toBe('compaction-notice')
    expect(cardMsg?.compactionCard?.trigger).toBe('manual')
    expect(cardMsg?.compactionCard?.focusInstructions).toBe('务必保留主角林彻、白银怀表与钟表匠组织')
    expect(cardMsg?.compactionCard?.targetRoles).toContain('coordinator')
    expect(cardMsg?.compactionCard?.targetRoles).toContain('outline-architect')
    expect(
      compactInputs.some((c) => c.userPrompt.includes('务必保留主角林彻、白银怀表与钟表匠组织'))
    ).toBe(true)

    // 2. Targeted /compact via sendMessageToMember only compacts that collaborator
    compactInputs.length = 0
    const latest2 = engine.getSession(sess.id)!
    latest2.members.push({
      id: 'mem_writer_man',
      role: 'writer',
      displayName: '作者',
      avatarId: 'writer-m2',
      state: 'waiting',
      selection: { backendId: 'dsh-cli', model: 'DeepSeek-V4.1-Flash', reasoning: 'low' },
      roundCount: 2,
      transcript: [
        { role: 'user', content: '写第1章', timestamp: now },
        { role: 'assistant', content: '第1章冷雨落下，林彻握紧怀表。', timestamp: now + 1 }
      ],
      updatedAt: now
    })
    store.saveAgentSession(latest2)
    const targetedRes = await engine.sendMessageToMember({
      sessionId: sess.id,
      memberId: 'mem_writer_man',
      message: '/compact 保留冷雨意象'
    })
    expect(compactInputs.map((c) => c.role)).toEqual(['writer'])
    expect(targetedRes.reply).toContain('作者')

    // 3. Targeted /compact @大纲 via main Coordinator input only targets outline-architect
    compactInputs.length = 0
    await engine.runCoordinatorTurn({
      sessionId: sess.id,
      userMessage: '/compact @大纲 保留时间锚点反转'
    })
    expect(compactInputs.map((c) => c.role)).toEqual(['outline-architect'])

    await kernel.dispose()
  })
})
