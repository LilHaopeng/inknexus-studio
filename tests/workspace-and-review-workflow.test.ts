import fs from 'fs'
import os from 'os'
import path from 'path'
import { afterEach, describe, expect, it } from 'vitest'
import { InsGroupEngine, ROLE_DISPLAY_NAMES, type InsGroupRunAgentParams } from '@main/harness/ins-group-engine'
import { createNovelCordisKernel } from '@main/harness/cordis-kernel'
import { registerNovelToolsPlugin } from '@main/harness/novel-tools-plugin'
import { registerTokenMeterPlugin } from '@main/harness/token-meter-plugin'
import { registerWorkspaceGuardPlugin } from '@main/harness/workspace-guard-plugin'
import { SkillLoader } from '@main/orchestrator/skill-loader'
import { AppDataStore, ensureContentsStructure } from '@main/storage/appdata-store'
import { ProjectManager } from '@main/workspace/project-manager'
import {
  parseAgentConfirmPlanBlock,
  parseAgentDispatchDirective,
  parseAgentPeerMessages,
  stripAgentMarkupPreservingMarkdown
} from '@shared/agent-markup-filter'
import {
  buildChapterDeliveryDirective,
  buildStageDeliveryDirective,
  computeChapterAllocationSummary
} from '@shared/creation-spec'
import {
  deriveActiveWorksFromSessions,
  getProjectLiveWork,
  isProjectBeingEditedByAgent
} from '@shared/workspace-activity'
import type { AgentSessionRecord, ProjectSummary } from '@shared/types'

const tempDirs: string[] = []

function createFixture(runAgent: (params: InsGroupRunAgentParams) => Promise<string>) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'inknexus-wf-test-'))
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
  const skillLoader = new SkillLoader()

  const engine = new InsGroupEngine({
    store,
    projectManager,
    guard,
    tools,
    tokenMeter,
    kernel,
    loadReviewStandards: (m, sub) => skillLoader.loadReviewStandardsMarkdown(m, sub),
    runAgent
  })

  return { base, workspaceRoot, store, projectManager, engine, skillLoader }
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 80 })
    } catch {
      // ignore transient lock
    }
  }
})

describe('Workspace Activity Sync & Foolproof Agent Editing Lock', () => {
  it('captures live collaboration across short-webnovel and long-novel sessions & projects', () => {
    const shortRoot = 'C:\\Contents\\短篇网文\\深夜失物招领'
    const session: AgentSessionRecord = {
      id: 'sess_short_1',
      title: '《深夜失物招领》的创作',
      projectRoots: [shortRoot],
      activeProjectRoot: shortRoot,
      permission: { scopeMode: 'selected', allowedProjectRoots: [shortRoot], autoGrantedProjectRoots: [] },
      creationParams: {
        mode: 'short-webnovel',
        subTemplate: 'short-flash',
        targetWordCount: 15000,
        reviewMode: 'single',
        projectTitle: '深夜失物招领'
      },
      coordinatorSelection: { backendId: 'dsh-cli', model: 'DeepSeek-V4.1-Flash', reasoning: 'high' },
      messages: [],
      members: [
        {
          id: 'm_writer',
          role: 'writer',
          displayName: '作者',
          avatarId: 'writer-m1',
          state: 'working',
          selection: { backendId: 'dsh-cli', model: 'DeepSeek-V4.1-Flash', reasoning: 'high' },
          roundCount: 1,
          currentTaskTitle: '作者规划写作第 1 章',
          transcript: [],
          updatedAt: Date.now()
        }
      ],
      boardMessages: [],
      tasks: [],
      telemetry: null,
      createdAt: Date.now() - 5000,
      updatedAt: Date.now()
    }
    const projects: ProjectSummary[] = [
      {
        id: 'p_short',
        title: '深夜失物招领',
        rootPath: shortRoot,
        mode: 'short-webnovel',
        category: 'short-webnovel',
        tags: [],
        wordCount: 3200,
        chapterCount: 1,
        lastModified: Date.now()
      }
    ]

    const list = deriveActiveWorksFromSessions([session], projects, {})
    expect(list.length).toBe(1)
    expect(list[0].stage).toBe('writing')
    expect(list[0].activeRole).toBe('writer')

    const shelfEntry = getProjectLiveWork(shortRoot + '/', [session], {})
    expect(shelfEntry?.stage).toBe('writing')

    const lock = isProjectBeingEditedByAgent(shortRoot, [session], {}, [])
    expect(lock.locked).toBe(true)
    expect(lock.actorName).toBe('作者')

    // Idle coordinator only should NOT lock editor
    session.members[0].state = 'waiting'
    const unlocked = isProjectBeingEditedByAgent(shortRoot, [session], {}, [])
    expect(unlocked.locked).toBe(false)

    // Stopped / paused session or stale in_progress task without workflowStartedAt must report idle
    session.tasks.push({
      id: 'task_stale_1',
      title: '作者规划写作',
      description: 'stale task left after stop',
      status: 'in_progress',
      ownerRole: 'writer',
      ownerName: '作者',
      blockedBy: [],
      revisionCount: 0,
      updatedAt: Date.now()
    })
    session.members[0].state = 'stopped'
    const staleList = deriveActiveWorksFromSessions([session], projects, {})
    expect(staleList.find((w) => w.sessionId === session.id)?.stage).toBe('idle')

    session.pausedWorkflow = {
      id: 'pause_1',
      pausedAt: Date.now(),
      pausedStage: 'draft',
      pausedMemberId: 'm_writer',
      pausedMemberRole: 'writer',
      pausedMemberName: '作者',
      reason: '手动暂停',
      status: 'paused',
      resumeConfig: {
        title: '深夜失物招领',
        mode: 'short-webnovel',
        subTemplate: 'short-flash',
        reviewMode: 'single',
        projectRoot: shortRoot,
        entryRelPath: '正文/01_第一节_开篇.md',
        executePrompt: 'test',
        needsWorldArchitect: false,
        needsOutlineArchitect: false,
        runWriter: true,
        runReview: true,
        maxRevisions: 2
      }
    }
    const pausedList = deriveActiveWorksFromSessions([session], projects, {})
    expect(pausedList.find((w) => w.sessionId === session.id)?.stage).toBe('idle')
  })
})

describe('Chapter Allocation, Delivery Batch & Control Tag Directives', () => {
  it('computes mutual-exclusion allocation summaries and directives cleanly', () => {
    const byCount = computeChapterAllocationSummary({
      targetWordCount: 30000,
      chapterAllocationMode: 'by-chapter-count',
      plannedChapterCount: 10
    })
    expect(byCount.chapterCount).toBe(10)
    expect(byCount.wordsPerChapter).toBe(3000)

    const byWords = computeChapterAllocationSummary({
      targetWordCount: 30000,
      chapterAllocationMode: 'by-words-per-chapter',
      wordsPerChapter: 2500
    })
    expect(byWords.chapterCount).toBe(12)
    expect(byWords.wordsPerChapter).toBe(2500)

    const directive = buildChapterDeliveryDirective({
      targetWordCount: 30000,
      deliveryBatchMode: 'custom-chapters',
      deliveryChapterCount: 3,
      chapterAllocationMode: 'by-chapter-count',
      plannedChapterCount: 10
    })
    expect(directive).toContain('前 3 章')
    expect(directive).toContain('总计 10 章')
    expect(directive).toContain('3,000 字')
  })

  it('parses and strips confirm_plan, dispatch, and peer directives while preserving markdown', () => {
    const raw = [
      '### 协同回复\n请查看大纲安排。\n',
      '<inknexus_confirm_plan>{"title":"灰雾之海","mode":"short-webnovel","deliveryBatchMode":"custom-chapters","deliveryChapterCount":2,"chapterAllocationMode":"by-words-per-chapter","wordsPerChapter":2500,"needsWorldArchitect":true,"needsOutlineArchitect":false}</inknexus_confirm_plan>',
      '<inknexus_dispatch>{"goal":"写第2章","needsWorldArchitect":false,"needsOutlineArchitect":false,"needsWriter":true,"needsReview":true}</inknexus_dispatch>',
      '<inknexus_peer>{"to":"world-architect","message":"确认盐税规则上限"}</inknexus_peer>'
    ].join('\n')

    const plan = parseAgentConfirmPlanBlock(raw)
    expect(plan?.deliveryBatchMode).toBe('custom-chapters')
    expect(plan?.deliveryChapterCount).toBe(2)
    expect(plan?.chapterAllocationMode).toBe('by-words-per-chapter')
    expect(plan?.wordsPerChapter).toBe(2500)
    expect(plan?.needsWorldArchitect).toBe(true)
    expect(plan?.needsOutlineArchitect).toBe(false)

    const dispatch = parseAgentDispatchDirective(raw)
    expect(dispatch?.taskSummary).toBe('写第2章')
    expect(dispatch?.needsWriter).toBe(true)

    const peers = parseAgentPeerMessages(raw)
    expect(peers).toEqual([{ to: 'world-architect', message: '确认盐税规则上限' }])

    const clean = stripAgentMarkupPreservingMarkdown(raw)
    expect(clean).toContain('### 协同回复')
    expect(clean).not.toContain('inknexus_dispatch')
    expect(clean).not.toContain('inknexus_peer')
  })
})

describe('On-Demand Engineers, Peer Consultation, Follow-up Dispatch & Disk Review Priority', () => {
  it('uses 世界观工程师/大纲工程师, peer comms, disk .md priority, and follow-up dispatch', async () => {
    expect(ROLE_DISPLAY_NAMES['world-architect']).toBe('世界观工程师')
    expect(ROLE_DISPLAY_NAMES['outline-architect']).toBe('大纲工程师')

    const calls: Array<{
      role: string
      systemPrompt: string
      userPrompt: string
      readOnlyTools?: boolean
    }> = []
    let outlineAskCount = 0

    const { engine } = createFixture(async (p) => {
      calls.push({
        role: p.member.role,
        systemPrompt: p.systemPrompt,
        userPrompt: p.userPrompt,
        readOnlyTools: p.readOnlyTools
      })
      if (p.member.role === 'coordinator') {
        if (p.userPrompt.includes('继续写第2章')) {
          return '收到，立即安排作者撰写第 2 章并组织审查。\n<inknexus_dispatch>{"goal":"续写第2章核心冲突","needsWorldArchitect":false,"needsOutlineArchitect":false,"needsWriter":true,"needsReview":true}</inknexus_dispatch>'
        }
        return '好的，方案如下：\n<inknexus_confirm_plan>{"title":"盐港暗潮","mode":"short-webnovel","subTemplate":"short-flash","reviewMode":"single","targetWordCount":20000,"deliveryBatchMode":"custom-chapters","deliveryChapterCount":1,"chapterAllocationMode":"by-chapter-count","plannedChapterCount":8,"needsWorldArchitect":true,"needsOutlineArchitect":true,"summary":"盐港暗潮企划"}</inknexus_confirm_plan>'
      }
      if (p.member.role === 'world-architect') {
        return '核心规则：盐引不可伪造，潮汐每六小时封港。'
      }
      if (p.member.role === 'outline-architect') {
        outlineAskCount += 1
        if (outlineAskCount === 1) {
          return '第1章：夜间查仓；第2章：账册反杀。\n<inknexus_peer>{"to":"world-architect","message":"潮汐封港时盐仓水闸能否开启？"}</inknexus_peer>'
        }
        return '收到，封港时仅应急泄洪闸可开。'
      }
      if (p.member.role === 'writer') {
        return '# 第1章 暗潮\n码头灯笼在海风里晃了三晃，账房先生把盐引拍在湿漉漉的石阶上。\nDISK_MARKER_PROSE'
      }
      if (p.member.role === 'reviewer1') {
        return '```json\n{"verdict":"PASS","summary":"磁盘文件与大纲一致","issues":[]}\n```'
      }
      return 'OK'
    })

    const sess = engine.createSession({ creationParams: { mode: 'short-webnovel' } })
    const turn1 = await engine.runCoordinatorTurn({
      sessionId: sess.id,
      userMessage: '开写盐港短篇'
    })
    expect(turn1.confirmCard?.needsWorldArchitect).toBe(true)
    expect(turn1.confirmCard?.needsOutlineArchitect).toBe(true)

    const confirmed = await engine.confirmPlanAndDispatch({
      sessionId: sess.id,
      confirmCardId: turn1.confirmCard!.id,
      overrides: { reviewMode: 'single' }
    })

    const roleSeq = calls.map((c) => c.role)
    // coordinator -> world-architect -> reviewer1 (world) -> outline-architect -> peer(world-architect) -> reviewer1 (outline) -> writer -> reviewer1 (prose)
    expect(roleSeq).toEqual([
      'coordinator',
      'world-architect',
      'reviewer1',
      'outline-architect',
      'world-architect',
      'reviewer1',
      'writer',
      'reviewer1'
    ])

    const reviewerCalls = calls.filter((c) => c.role === 'reviewer1')
    expect(reviewerCalls).toHaveLength(3)
    const proseReviewerCall = reviewerCalls.at(-1)!
    expect(proseReviewerCall.readOnlyTools).toBe(true)
    expect(proseReviewerCall.systemPrompt).toContain('单独审查')
    expect(proseReviewerCall.systemPrompt).toContain('统一审查规范')
    // Review the staged version, even if a local file is stale or inaccessible.
    expect(proseReviewerCall.userPrompt).toContain('待审目标目录与磁盘 .md 文件清单')
    expect(proseReviewerCall.userPrompt).toContain('正文/')
    expect(proseReviewerCall.userPrompt).toContain('正文/01_第一节_开篇.md')
    expect(proseReviewerCall.userPrompt).toContain('DISK_MARKER_PROSE')

    // Writing completion auto-delivers a valid .docx card in the final delivery message
    const delivMsg = [...confirmed.messages].reverse().find((m) => m.docxDeliverable)
    expect(delivMsg?.docxDeliverable).toBeTruthy()
    expect(delivMsg?.docxDeliverable?.fileName).toMatch(/盐港暗潮.*\.docx$/)
    expect(fs.existsSync(delivMsg!.docxDeliverable!.filePath)).toBe(true)
    const docxBytes = fs.readFileSync(delivMsg!.docxDeliverable!.filePath)
    expect(docxBytes.slice(0, 2).toString('ascii')).toBe('PK')
    expect(delivMsg!.docxDeliverable!.wordCount).toBeGreaterThan(0)

    // World & outline prompts must stay scoped to their own stage without leaked chapter delivery commands
    const worldCall = calls.find((c) => c.role === 'world-architect')!
    const outlineCall = calls.find((c) => c.role === 'outline-architect')!
    expect(worldCall.userPrompt).not.toContain('先撰写并落盘前')
    expect(outlineCall.userPrompt).not.toContain('请开始撰写正文')

    // Follow-up turn must dispatch writer + reviewer1 without Coordinator writing prose
    const first = path.join(confirmed.activeProjectRoot!, '正文/01_第一节_开篇.md')
    const original = fs.readFileSync(first, 'utf8')
    const preLen = calls.length
    const followUp = await engine.runCoordinatorTurn({
      sessionId: sess.id,
      userMessage: '继续写第2章'
    })
    const followSeq = calls.slice(preLen).map((c) => c.role)
    expect(followSeq).toEqual(['coordinator', 'writer', 'reviewer1'])
    expect(fs.readFileSync(first, 'utf8')).toBe(original)
    expect(fs.readFileSync(path.join(confirmed.activeProjectRoot!, '正文/第002章.md'), 'utf8')).toContain('DISK_MARKER_PROSE')
    expect(followUp.assistantMessage.content).not.toContain('inknexus_dispatch')
    expect(confirmed.members.some((m) => m.displayName === '世界观工程师')).toBe(true)
  })

  it('scopes buildStageDeliveryDirective accurately across world, outline, and writer stages', () => {
    const params = {
      targetWordCount: 10000,
      deliveryBatchMode: 'custom-chapters' as const,
      deliveryChapterCount: 3,
      chapterAllocationMode: 'by-chapter-count' as const,
      plannedChapterCount: 10
    }
    const worldDir = buildStageDeliveryDirective(params, 'world')
    expect(worldDir).toContain('总目标体量约 10,000 字')
    expect(worldDir).toContain('严禁编写分章/分集剧情大纲')
    expect(worldDir).not.toContain('先撰写并落盘前')

    const outlineDir = buildStageDeliveryDirective(params, 'outline')
    expect(outlineDir).toContain('前 3 章')
    expect(outlineDir).toContain('严禁代写完整正文或具体对白稿')
    expect(outlineDir).not.toContain('先撰写并落盘前')

    const writerDir = buildStageDeliveryDirective(params, 'writer')
    expect(writerDir).toContain('本轮先撰写并落盘前 3 章')
    expect(writerDir).toContain('约 1,000 字')
  })
})

describe('Bundled Creative Skills Review Standards & Sync Cleanliness', () => {
  it('ships lightweight review-standards.md without collab-workflow.md or personal/InkNexus-only leaks', () => {
    const skillsRoot = path.resolve(__dirname, '../resources/skills')
    const proseSkills = [
      'story-prose-writer',
      'webnovel-short-studio',
      'webnovel-long-studio',
      'ai-drama-script-studio'
    ]
    const allSix = ['story-world-architect', 'story-outline-architect', ...proseSkills]

    const leakPattern = new RegExp(`C:\\\\Users|${'D'}${'backup'}|InkNexus|侧边栏`, 'i')
    for (const sk of proseSkills) {
      const p = path.join(skillsRoot, sk, 'references', 'review-standards.md')
      expect(fs.existsSync(p)).toBe(true)
      const content = fs.readFileSync(p, 'utf8')
      expect(content).toContain('逻辑性')
      expect(content).toContain('遵循度')
      expect(content).not.toMatch(leakPattern)
      expect(content).not.toMatch(/@作者|@审查/)
    }

    for (const sk of allSix) {
      const collab = path.join(skillsRoot, sk, 'references', 'collab-workflow.md')
      expect(fs.existsSync(collab)).toBe(false)
      const skillMd = fs.readFileSync(path.join(skillsRoot, sk, 'SKILL.md'), 'utf8')
      expect(skillMd).not.toContain('多智能体协同与统一审查规范')
      expect(skillMd).not.toMatch(leakPattern)
    }
  })

  it('supplies the staged text up front and retries without disk references on missing file access', async () => {
    const reviewerPrompts: string[] = []
    let reviewCalls = 0

    const { engine } = createFixture(async (p) => {
      if (p.member.role === 'coordinator') {
        return '<inknexus_confirm_plan>{"title":"无工具回退验证","mode":"short-webnovel","subTemplate":"short-flash","reviewMode":"single","needsWorldArchitect":false,"needsOutlineArchitect":false}</inknexus_confirm_plan>'
      }
      if (p.member.role === 'writer') {
        return '# 第一章 雨夜\n霓虹灯倒映在积水里，林砚翻开沾血的账簿。\nINLINE_FALLBACK_TOKEN'
      }
      if (p.member.role === 'reviewer1') {
        reviewCalls += 1
        reviewerPrompts.push(p.userPrompt)
        if (reviewCalls === 1) {
          return '抱歉，当前模型无法直接读取本地磁盘文件，请提供待审稿件内容。'
        }
        return '```json\n{"status":"PASS","summary":"逻辑闭环，无硬伤","blocking_issues":[]}\n```'
      }
      return 'OK'
    })

    const sess = engine.createSession({ creationParams: { mode: 'short-webnovel' } })
    const t1 = await engine.runCoordinatorTurn({ sessionId: sess.id, userMessage: '开写短篇' })
    const done = await engine.confirmPlanAndDispatch({
      sessionId: sess.id,
      confirmCardId: t1.confirmCard!.id,
      overrides: { reviewMode: 'single', deliveryBatchMode: 'custom-chapters', deliveryChapterCount: 1 }
    })

    expect(reviewCalls).toBe(2)
    expect(reviewerPrompts[0]).toContain('待审目标目录与磁盘 .md 文件清单')
    expect(reviewerPrompts[0]).toContain('INLINE_FALLBACK_TOKEN')
    expect(reviewerPrompts[1]).not.toContain('待审目标目录与磁盘 .md 文件清单')
    expect(reviewerPrompts[1]).toContain('INLINE_FALLBACK_TOKEN')
    expect(done.messages.some((m) => Boolean(m.docxDeliverable))).toBe(true)
  })

  it('loads unified stage review standards across world, outline, and draft & parses both verdict/status JSON schemas', async () => {
    const loader = new SkillLoader()
    const worldStd = loader.loadStageReviewStandardsMarkdown('world', 'long-novel', 'long-standard')
    const outlineStd = loader.loadStageReviewStandardsMarkdown('outline', 'long-novel', 'long-standard')
    const draftStd = loader.loadStageReviewStandardsMarkdown('draft', 'short-webnovel', 'short-flash')

    expect(worldStd.content).toContain('S0')
    expect(outlineStd.content).toContain('S0')
    expect(draftStd.content).toContain('七大核心审查维度')

    const { parseReviewOutput } = await import('@main/swarm/swarm-coordinator')
    const stdJsonParsed = parseReviewOutput(
      '```json\n{"status":"REVISE","summary":"存在时间线漏洞","blocking_issues":[{"severity":"S0","dimension":"1","file":"正文/第001章.md","location":"第3段","issue":"未卜先知","fix_instruction":"删去提前获知情报句"}]}\n```'
    )
    expect(stdJsonParsed.verdict).toBe('REVISE')
    expect(stdJsonParsed.issues[0]).toContain('S0')
    expect(stdJsonParsed.issues[0]).toContain('正文/第001章.md')
    expect(stdJsonParsed.issues[0]).toContain('未卜先知')

    const passWithNegation = parseReviewOutput('PASS\n全文逻辑通顺，无硬伤，不存在问题，可直接交付。')
    expect(passWithNegation.verdict).toBe('PASS')
  })
})
