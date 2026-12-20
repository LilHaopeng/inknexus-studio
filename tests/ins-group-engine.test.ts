import fs from 'fs'
import os from 'os'
import path from 'path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  InsGroupEngine,
  computeSessionTitle,
  type InsGroupRunAgentParams
} from '@main/harness/ins-group-engine'
import { createNovelCordisKernel } from '@main/harness/cordis-kernel'
import { registerNovelToolsPlugin } from '@main/harness/novel-tools-plugin'
import { registerTokenMeterPlugin } from '@main/harness/token-meter-plugin'
import { registerWorkspaceGuardPlugin } from '@main/harness/workspace-guard-plugin'
import { AppDataStore, ensureContentsStructure } from '@main/storage/appdata-store'
import { ProjectManager } from '@main/workspace/project-manager'

const tempDirs: string[] = []

function createEngineFixture(
  runAgent: (params: InsGroupRunAgentParams) => Promise<string>
) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'inknexus-ins-group-'))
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
    runAgent
  })

  return { base, workspaceRoot, store, projectManager, kernel, guard, tools, engine }
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('InsGroupEngine', () => {
  it('computes auto-titles for 0, 1, and N projects and preserves customTitle across updates', async () => {
    expect(computeSessionTitle({ projectRoots: [] })).toBe('新创作会话')
    expect(
      computeSessionTitle({ projectRoots: ['C:\\Contents\\长文小说\\山海录'] })
    ).toBe('《山海录》的创作')
    expect(
      computeSessionTitle({
        projectRoots: ['C:\\Contents\\长文小说\\山海录', 'C:\\Contents\\短篇网文\\雾城']
      })
    ).toBe('一共 2 部作品的创作')
    expect(
      computeSessionTitle({
        customTitle: '我的年度主打企划',
        projectRoots: ['C:\\Contents\\长文小说\\山海录', 'C:\\Contents\\短篇网文\\雾城']
      })
    ).toBe('我的年度主打企划')

    const { engine, kernel } = createEngineFixture(async ({ member, userPrompt }) => {
      if (member.role === 'coordinator') {
        const title = userPrompt.includes('霜月行')
          ? '霜月行'
          : userPrompt.includes('烬火渡')
            ? '烬火渡'
            : '雾港钟声'
        return `建议书名《${title}》，采用双线悬疑结构。\n<inknexus_confirm_plan>{"title":"${title}","mode":"short-webnovel","summary":"双线悬疑方案"}</inknexus_confirm_plan>`
      }
      return '# 第一节\n\n雾港钟声在午夜敲响。'
    })

    const session = engine.createSession({
      creationParams: { mode: 'short-webnovel', reviewMode: 'self' }
    })
    expect(session.title).toBe('新创作会话')

    // Plan + confirm creates project 1 -> auto-title becomes 《雾港钟声》的创作
    const plan1 = await engine.runCoordinatorTurn({
      sessionId: session.id,
      userMessage: '写一部《雾港钟声》悬疑短篇'
    })
    const after1 = await engine.confirmPlanAndDispatch({
      sessionId: session.id,
      confirmCardId: plan1.confirmCard!.id
    })
    expect(after1.projectRoots).toHaveLength(1)
    expect(after1.title).toBe('《雾港钟声》的创作')

    // Plan + confirm creates project 2 -> auto-title becomes 一共 2 部作品的创作
    const plan2 = await engine.runCoordinatorTurn({
      sessionId: session.id,
      userMessage: '再开一部新短篇《烬火渡》'
    })
    const after2 = await engine.confirmPlanAndDispatch({
      sessionId: session.id,
      confirmCardId: plan2.confirmCard!.id,
      overrides: { title: '烬火渡', createNewProject: true }
    })
    expect(after2.projectRoots).toHaveLength(2)
    expect(after2.title).toBe('一共 2 部作品的创作')

    // User renames session -> customTitle persists across reload & subsequent project creation
    const renamed = engine.renameSession(session.id, '秋季短篇冲刺合集')
    expect(renamed.title).toBe('秋季短篇冲刺合集')
    expect(engine.getSession(session.id)?.customTitle).toBe('秋季短篇冲刺合集')

    const plan3 = await engine.runCoordinatorTurn({
      sessionId: session.id,
      userMessage: '再加一部《霜月行》'
    })
    const after3 = await engine.confirmPlanAndDispatch({
      sessionId: session.id,
      confirmCardId: plan3.confirmCard!.id,
      overrides: { title: '霜月行', createNewProject: true }
    })
    expect(after3.projectRoots).toHaveLength(3)
    expect(after3.title).toBe('秋季短篇冲刺合集')

    await kernel.dispose()
  })

  it('chats naturally without a confirm card during brainstorming and pops a rich confirm card once Agent emits <inknexus_confirm_plan>', async () => {
    const promptsSeen: string[] = []
    let turnIndex = 0
    const { engine, projectManager, workspaceRoot, kernel } = createEngineFixture(
      async ({ member, userPrompt }) => {
        if (member.role === 'coordinator') {
          promptsSeen.push(userPrompt)
          turnIndex += 1
          if (turnIndex === 1) {
            // Turn 1: open-ended brainstorming without confirm card tag
            return '给你 3 个反差超短篇点子：1. 深夜地铁失物招领；2. 典当记忆的当铺；3. 全城停电的最后十分钟。你喜欢哪个？'
          }
          // Turn 2: user agrees -> Coordinator emits confirm plan directive reflecting discussed parameters
          return '收到！就按我们聊定的方案立项：\n<inknexus_confirm_plan>{"title":"午夜失物处","mode":"short-webnovel","subTemplate":"short-flash","targetWordCount":18000,"wordCountToleranceMode":"pm-10","writingStyle":"cold-sketch","reviewMode":"single","summary":"围绕深夜地铁失物招领处的 1.8 万字冷硬白描反转短篇"}</inknexus_confirm_plan>'
        }
        return 'OK'
      }
    )

    const session = engine.createSession({ creationParams: { mode: 'long-novel' } })

    // Turn 1: conversational brainstorming — NO confirm card yet!
    const t1 = await engine.runCoordinatorTurn({
      sessionId: session.id,
      userMessage: '我想写一篇超短篇，给我几个开放点子。'
    })
    expect(t1.confirmCard).toBeUndefined()
    expect(t1.assistantMessage.kind).toBe('text')
    expect(projectManager.scanWorkspaceProjects(workspaceRoot)).toHaveLength(0)

    // Turn 2: user picks idea -> Agent receives history context and manually emits confirm card
    const t2 = await engine.runCoordinatorTurn({
      sessionId: session.id,
      userMessage: '就选第一个失物招领点子，用冷硬白描定 1.8 万字！'
    })
    expect(promptsSeen[1]).toContain('过往对话上下文')
    expect(promptsSeen[1]).toContain('深夜地铁失物招领')
    expect(t2.confirmCard).toBeDefined()
    expect(t2.confirmCard?.suggestedTitle).toBe('午夜失物处')
    expect(t2.confirmCard?.mode).toBe('short-webnovel')
    expect(t2.confirmCard?.targetWordCount).toBe(18000)
    expect(t2.confirmCard?.writingStyle).toBe('cold-sketch')
    expect(t2.assistantMessage.kind).toBe('plan-proposal')
    expect(t2.assistantMessage.content).not.toContain('<inknexus_confirm_plan>')
    expect(projectManager.scanWorkspaceProjects(workspaceRoot)).toHaveLength(0)

    await kernel.dispose()
  })

  it('strictly enforces confirm-before-dispatch gate even when reviewMode is advanced', async () => {
    const calledRoles: string[] = []
    const { engine, projectManager, workspaceRoot, kernel } = createEngineFixture(async ({ member }) => {
      calledRoles.push(member.role)
      return '我建议新书命名为《天枢棋局》，并安排作者+双审查团队协作，请确认后启动。\n<inknexus_confirm_plan>{"title":"天枢棋局","mode":"long-novel","subTemplate":"long-standard","targetWordCount":200000,"reviewMode":"advanced","summary":"古风权谋长篇双审方案"}</inknexus_confirm_plan>'
    })

    const session = engine.createSession({
      creationParams: {
        mode: 'long-novel',
        subTemplate: 'long-standard',
        reviewMode: 'advanced',
        targetWordCount: 200000
      }
    })

    const turn = await engine.runCoordinatorTurn({
      sessionId: session.id,
      userMessage: '帮我立项一部二十万字古风权谋长篇，走高级双审模式。'
    })

    // Only coordinator ran — NO writer/reviewer spawned and NO project created on disk!
    expect(calledRoles).toEqual(['coordinator'])
    expect(turn.confirmCard?.status).toBe('pending')
    expect(turn.confirmCard?.reviewMode).toBe('advanced')
    expect(turn.confirmCard?.suggestedTitle).toBe('天枢棋局')
    expect(turn.session.members.map((m) => m.role)).toEqual(['coordinator'])
    expect(turn.session.projectRoots).toHaveLength(0)
    expect(projectManager.scanWorkspaceProjects(workspaceRoot)).toHaveLength(0)

    await kernel.dispose()
  })

  it('runs persistent multi-round writer <-> reviewer1 rework loop then reviewer2 pass', async () => {
    const sequence: string[] = []
    let r1Calls = 0

    const { engine, store, kernel } = createEngineFixture(async ({ member, userPrompt }) => {
      sequence.push(member.role)

      if (member.role === 'coordinator') {
        return '规划方案：创作《青灯断案录》，先写第一章序幕，再经一审、二审把关。\n<inknexus_confirm_plan>{"title":"青灯断案录","mode":"long-novel","reviewMode":"advanced","summary":"青灯断案录"}</inknexus_confirm_plan>'
      }
      if (member.role === 'writer') {
        if (userPrompt.includes('打回返修')) {
          return '# 第001章 序幕\n\n（修订版）青灯映照案卷，主角精准指出证词时间差，伏笔严丝合缝。'
        }
        return '# 第001章 序幕\n\n（初稿）青灯初亮，凶案突发。'
      }
      if (member.role === 'reviewer1') {
        r1Calls++
        if (r1Calls === 1) {
          return '```json\n{"verdict":"REVISE","summary":"时间线证词缺少因果锚点","issues":["补足证词时间差"]}\n```'
        }
        return '```json\n{"verdict":"PASS","summary":"逻辑闭环与悬念已达标","issues":[]}\n```'
      }
      if (member.role === 'reviewer2') {
        return '```json\n{"verdict":"PASS","summary":"声口古雅自然，节奏紧实","issues":[]}\n```'
      }
      return 'OK'
    })

    const session = engine.createSession({
      creationParams: {
        mode: 'long-novel',
        reviewMode: 'advanced'
      },
      coordinatorSelection: {
        backendId: 'api-deepseek',
        model: 'deepseek-v4-pro',
        reasoning: 'high'
      }
    })

    const plan = await engine.runCoordinatorTurn({
      sessionId: session.id,
      userMessage: '开一部古风悬疑《青灯断案录》'
    })

    const doneSession = await engine.confirmPlanAndDispatch({
      sessionId: session.id,
      confirmCardId: plan.confirmCard!.id
    })

    // Exact multi-round flow: coordinator -> writer(draft) -> reviewer1(REVISE) -> writer(revise) -> reviewer1(PASS) -> reviewer2(PASS)
    expect(sequence).toEqual([
      'coordinator',
      'writer',
      'reviewer1',
      'writer',
      'reviewer1',
      'reviewer2'
    ])

    // Project created & auto-granted
    expect(doneSession.activeProjectRoot).toBeTruthy()
    expect(doneSession.permission.autoGrantedProjectRoots).toContain(doneSession.activeProjectRoot)

    // Persistent resident members spawned, inherit selection, keep transcripts, and return to waiting
    const writer = doneSession.members.find((m) => m.role === 'writer')!
    const reviewer1 = doneSession.members.find((m) => m.role === 'reviewer1')!
    const reviewer2 = doneSession.members.find((m) => m.role === 'reviewer2')!
    expect(writer.state).toBe('waiting')
    expect(writer.roundCount).toBe(2)
    expect(writer.transcript).toHaveLength(4) // 2 user prompts + 2 assistant drafts
    expect(writer.selection.model).toBe('deepseek-v4-pro')
    expect(reviewer1.roundCount).toBe(2)
    expect(reviewer2.roundCount).toBe(1)

    // Real board messages & task nodes logged
    expect(doneSession.boardMessages.some((m) => m.kind === 'review-revise')).toBe(true)
    expect(doneSession.boardMessages.some((m) => m.kind === 'review-pass')).toBe(true)
    const draftTask = doneSession.tasks.find((t) => t.ownerRole === 'writer')!
    expect(draftTask.revisionCount).toBe(1)
    expect(draftTask.status).toBe('completed')

    // Snapshots created when writer overwrote draft on revision
    const snaps = store.listSnapshots(doneSession.activeProjectRoot!)
    expect(snaps.length).toBeGreaterThanOrEqual(2)

    // Persisted cleanly in AppDataStore
    const reloaded = store.getAgentSession(session.id)
    expect(reloaded?.id).toBe(session.id)
    expect(reloaded?.members.length).toBe(4)

    await kernel.dispose()
  })

  it('switchMemberModel preserves transcript and sendMessageToMember continues multi-turn memory', async () => {
    const seenCalls: Array<{ model: string; prompt: string }> = []
    const { engine, kernel } = createEngineFixture(async ({ member, selection, userPrompt }) => {
      seenCalls.push({ model: selection.model, prompt: userPrompt })
      if (member.role === 'coordinator') {
        return '计划创作《寒江剑》。\n<inknexus_confirm_plan>{"title":"寒江剑","mode":"short-webnovel","reviewMode":"self"}</inknexus_confirm_plan>'
      }
      return `由 ${selection.model} 输出的回复。`
    })

    const session = engine.createSession({
      creationParams: { mode: 'short-webnovel', reviewMode: 'self' },
      coordinatorSelection: {
        backendId: 'api-deepseek',
        model: 'deepseek-v4-pro',
        reasoning: 'medium'
      }
    })

    const plan = await engine.runCoordinatorTurn({
      sessionId: session.id,
      userMessage: '写《寒江剑》'
    })
    const dispatched = await engine.confirmPlanAndDispatch({
      sessionId: session.id,
      confirmCardId: plan.confirmCard!.id
    })

    const writerBefore = dispatched.members.find((m) => m.role === 'writer')!
    const transcriptLenBefore = writerBefore.transcript.length
    expect(transcriptLenBefore).toBe(2)

    // Switch writer to Claude while preserving transcript
    const switched = engine.switchMemberModel(session.id, writerBefore.id, {
      backendId: 'api-anthropic',
      model: 'claude-sonnet-5-5',
      reasoning: 'high'
    })
    const writerAfterSwitch = switched.members.find((m) => m.id === writerBefore.id)!
    expect(writerAfterSwitch.selection.backendId).toBe('api-anthropic')
    expect(writerAfterSwitch.selection.model).toBe('claude-sonnet-5-5')
    expect(writerAfterSwitch.transcript).toHaveLength(transcriptLenBefore)

    // Direct message to writer uses the new model and carries prior transcript context
    const direct = await engine.sendMessageToMember({
      sessionId: session.id,
      memberId: writerBefore.id,
      message: '把结尾再补一句冷冽收束。'
    })
    expect(direct.reply).toContain('claude-sonnet-5-5')
    expect(direct.member.transcript).toHaveLength(transcriptLenBefore + 2)
    const lastCall = seenCalls[seenCalls.length - 1]
    expect(lastCall.model).toBe('claude-sonnet-5-5')
    expect(lastCall.prompt).toContain('历史工作记忆')

    // Interrupt & kill checks
    const stopped = engine.interruptMember(session.id, writerBefore.id)
    expect(stopped.members.find((m) => m.id === writerBefore.id)?.state).toBe('stopped')

    const killed = engine.killMember(session.id, writerBefore.id)
    expect(killed.members.find((m) => m.id === writerBefore.id)?.state).toBe('killed')

    const coordinator = killed.members.find((m) => m.role === 'coordinator')!
    expect(() => engine.killMember(session.id, coordinator.id)).toThrow(/不可终止/)

    await kernel.dispose()
  })

  it('always enables Swarm crew dispatch even if legacy teamEnabled=false is passed', async () => {
    const calledRoles: string[] = []
    const { engine, projectManager, kernel } = createEngineFixture(async ({ member }) => {
      calledRoles.push(member.role)
      if (member.role === 'coordinator') {
        return '建议书名《孤舟夜泊》，已按创作组多角色协同规划完成。\n<inknexus_confirm_plan>{"title":"孤舟夜泊","mode":"short-webnovel","reviewMode":"single"}</inknexus_confirm_plan>'
      }
      if (member.role === 'writer') {
        return '# 第一节\n孤舟夜泊江心，雾色沉沉。'
      }
      return '{"verdict": "PASS", "summary": "一审通过", "issues": []}'
    })

    const session = engine.createSession({
      creationParams: {
        mode: 'short-webnovel',
        reviewMode: 'single',
        deliveryBatchMode: 'custom-chapters',
        deliveryChapterCount: 1,
        teamEnabled: false
      }
    })
    expect(session.creationParams.teamEnabled).toBe(true)

    const plan = await engine.runCoordinatorTurn({
      sessionId: session.id,
      userMessage: '写一个短篇《孤舟夜泊》'
    })
    const dispatched = await engine.confirmPlanAndDispatch({
      sessionId: session.id,
      confirmCardId: plan.confirmCard!.id
    })

    expect(calledRoles).toContain('coordinator')
    expect(calledRoles).toContain('writer')
    expect(calledRoles).toContain('reviewer1')
    expect(dispatched.members.some((m) => m.role === 'writer')).toBe(true)
    expect(dispatched.activeProjectRoot).toBeTruthy()
    const written = projectManager.readFile(dispatched.activeProjectRoot!, '正文/01_第一节_开篇.md')
    expect(written.content).toContain('孤舟夜泊')

    await kernel.dispose()
  })

  it('forks and isolates duplicated sessions with (2)/(3) naming and resets working members to waiting', async () => {
    const { engine, store, kernel } = createEngineFixture(async () => '建议书名《夜航船》。')
    const src = engine.createSession({
      customTitle: '夜航船主线',
      creationParams: {
        mode: 'long-novel',
        wordCountToleranceMode: 'at-most',
        targetWordCount: 80000
      }
    })
    await engine.runCoordinatorTurn({
      sessionId: src.id,
      userMessage: '开局从江边渡口写起'
    })
    // Simulate a working member on source session before forking
    const raw = engine.getSession(src.id)!
    raw.members[0].state = 'working'
    store.saveAgentSession(raw)

    const fork2 = engine.duplicateSession(src.id)
    expect(fork2.id).not.toBe(src.id)
    expect(fork2.title).toBe('夜航船主线(2)')
    expect(fork2.messages).toHaveLength(2)
    expect(fork2.members[0].state).toBe('waiting')

    const fork3 = engine.duplicateSession(src.id)
    expect(fork3.title).toBe('夜航船主线(3)')

    // Mutating fork2 must not leak back to src
    engine.renameSession(fork2.id, '分支A_改结局')
    expect(engine.getSession(src.id)?.title).toBe('夜航船主线')

    await kernel.dispose()
  })
})
