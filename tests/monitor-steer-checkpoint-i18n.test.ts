import fs from 'fs'
import os from 'os'
import path from 'path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  MemberWatchdog,
  detectRepetitionLoop,
  resolveAdaptiveThinkingOverflowLimit,
  type MonitorAnomalyEvent
} from '../src/main/harness/swarm-monitor'
import { AppDataStore, ensureContentsStructure } from '../src/main/storage/appdata-store'
import { ProjectManager } from '../src/main/workspace/project-manager'
import { createNovelCordisKernel } from '../src/main/harness/cordis-kernel'
import { registerNovelToolsPlugin } from '../src/main/harness/novel-tools-plugin'
import { registerTokenMeterPlugin } from '../src/main/harness/token-meter-plugin'
import { registerWorkspaceGuardPlugin } from '../src/main/harness/workspace-guard-plugin'
import { InsGroupEngine } from '../src/main/harness/ins-group-engine'
import { SkillLoader } from '../src/main/orchestrator/skill-loader'
import { SkillUpdaterService } from '../src/main/updater/skill-updater'
import { parseAgentCrewActions, parseAgentConfirmPlanBlock } from '../src/shared/agent-markup-filter'
import { resolveRememberedSessionSelection } from '../src/shared/context-window'
import { getAllLocaleKeys, hasTranslationKey, translate } from '../src/shared/i18n'

const tempRoots: string[] = []
const activeEngines: InsGroupEngine[] = []

function makeEnv() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'inknexus-v7-'))
  tempRoots.push(root)
  const appDataDir = path.join(root, 'appdata')
  const workspaceRoot = path.join(root, 'Contents')
  ensureContentsStructure(workspaceRoot)
  const store = new AppDataStore({ rootDir: appDataDir })
  store.saveConfig({ workspaceRoot })
  const pm = new ProjectManager(store)
  const kernel = createNovelCordisKernel()
  const guard = registerWorkspaceGuardPlugin(kernel, () => store.getConfig().workspaceRoot)
  const tools = registerNovelToolsPlugin(kernel, { store, projectManager: pm, guard })
  const tokenMeter = registerTokenMeterPlugin(kernel)
  return { root, appDataDir, workspaceRoot, store, pm, kernel, guard, tools, tokenMeter }
}

afterEach(async () => {
  while (activeEngines.length > 0) {
    activeEngines.pop()!.dispose()
  }
  while (tempRoots.length > 0) {
    fs.rmSync(tempRoots.pop()!, { recursive: true, force: true })
  }
})

describe('SwarmMonitor, Disk Plan Handoff, Checkpoints, Preemptive Steer & i18n', () => {
  it('detects Spark-style thinking repetition loops without false-positives on normal prose', () => {
    const normal = [
      '夜雾从港口东侧缓慢漫过石阶，林砚攥紧铜牌站在铁门外。',
      '远处钟楼敲响十一点，货栈二楼的百叶窗忽然动了一下。',
      '他深吸一口潮湿的盐风，低声核对暗号顺序并推门而入。'
    ].join('')
    expect(detectRepetitionLoop(normal).looped).toBe(false)

    const sparkLoop = Array.from(
      { length: 4 },
      () => '但是等等，我们需要再确认一遍第3集卡点和主角动机是不是完全闭环，不过让我先重新梳理一遍时间线'
    ).join('。')
    const check = detectRepetitionLoop(sparkLoop)
    expect(check.looped).toBe(true)
    expect(check.reason).toBeTruthy()
  })

  it('never truncates legitimate long thinking (>25k chars) by length and only catches excessive exact-overlap loops', () => {
    expect(resolveAdaptiveThinkingOverflowLimit('off')).toBe(0)
    expect(resolveAdaptiveThinkingOverflowLimit('low')).toBe(0)
    expect(resolveAdaptiveThinkingOverflowLimit('medium')).toBe(0)
    expect(resolveAdaptiveThinkingOverflowLimit('high')).toBe(0)
    expect(resolveAdaptiveThinkingOverflowLimit('max')).toBe(0)

    const anomalies: MonitorAnomalyEvent[] = []
    const wd = new MemberWatchdog({
      idleTimeoutMs: 0,
      onAnomaly: (a) => anomalies.push(a)
    })

    // Simulate >28,000 chars of structured DeepSeek long reasoning reviewing multiple chapters & 7 dimensions
    for (let i = 1; i <= 500; i++) {
      wd.feedThinking(
        `第${i}处核查：检查第${(i % 12) + 1}章第${(i % 30) + 1}段的动作因果、盐税账册数字 ${100 + i} 与角色视线落点，目前该处没有硬伤。`
      )
    }
    expect(anomalies).toHaveLength(0)

    // Now inject an actual excessive verbatim dead loop -> must trigger thinking-loop
    for (let i = 0; i < 6; i++) {
      wd.feedThinking('等等我还是不确定这里要不要让主角推门进入仓库，让我重新从头把整段动机推演一遍。')
    }
    expect(anomalies).toHaveLength(1)
    expect(anomalies[0].kind).toBe('thinking-loop')
    wd.stop()
  })

  it('writes plan.md / worldplan.md / outlineplan.md cleanly, enforces milestone stopAfterStage & resumes via continueFromCheckpoint', async () => {
    const { store, pm, kernel, guard, tools, tokenMeter } = makeEnv()
    const seenPrompts: Array<{ role: string; userPrompt: string }> = []

    const engine = new InsGroupEngine({
      store,
      projectManager: pm,
      guard,
      tools,
      tokenMeter,
      kernel,
      runAgent: async (p) => {
        seenPrompts.push({ role: p.member.role, userPrompt: p.userPrompt })
        if (p.member.role === 'coordinator') {
          return {
            fullText:
              '企划已对齐，确认交由世界观工程师、大纲工程师协作。\n<inknexus_confirm_plan>{"title":"废土纯净者","mode":"drama-script","subTemplate":"drama-comic","targetWordCount":30000,"needsWorldArchitect":true,"needsOutlineArchitect":true,"stopAfterStage":"world","reviewMode":"single","summary":"末世净土与伪人甄别强冲突设定"}</inknexus_confirm_plan>'
          }
        }
        if (p.member.role === 'world-architect') {
          return { fullText: '### 硬规则\n1. 纯净检测仪三秒判生死。\n2. 污染者体温低于三十五度。' }
        }
        if (p.member.role === 'outline-architect') {
          return { fullText: '### 第1-3集大纲\n第1集开场夺仪验血，第2集真假纯净者反转。' }
        }
        if (p.member.role === 'reviewer1') {
          return { fullText: '```json\n{"verdict":"PASS","summary":"逻辑闭环","issues":[]}\n```' }
        }
        return { fullText: '# 第1集\n**【场景：1号闸口】**\n警报嘶鸣，林澄把检测仪按在手腕上。' }
      }
    })
    activeEngines.push(engine)

    const sess = engine.createSession({ creationParams: { mode: 'drama-script', subTemplate: 'drama-comic' } })
    const turn1 = await engine.runCoordinatorTurn({
      sessionId: sess.id,
      userMessage: '我想做废土漫剧《废土纯净者》，请先做世界观后让我验收。'
    })
    expect(turn1.confirmCard?.stopAfterStage).toBe('world')

    const pausedSess = await engine.confirmPlanAndDispatch({
      sessionId: sess.id,
      confirmCardId: turn1.confirmCard!.id
    })

    const projRoot = pausedSess.activeProjectRoot!
    expect(fs.existsSync(path.join(projRoot, '规划', 'plan.md'))).toBe(true)
    expect(fs.existsSync(path.join(projRoot, '规划', 'worldplan.md'))).toBe(true)
    expect(fs.existsSync(path.join(projRoot, '规划', 'outlineplan.md'))).toBe(false)

    const chkMsg = pausedSess.messages.find((m) => m.checkpointCard)
    expect(chkMsg?.checkpointCard?.stage).toBe('world')
    expect(chkMsg?.checkpointCard?.status).toBe('pending')

    // Continue from world checkpoint -> runs outline, writer, reviewer1
    const finished = await engine.continueFromCheckpoint({
      sessionId: sess.id,
      checkpointId: chkMsg!.checkpointCard!.id,
      decision: 'continue'
    })
    expect(fs.existsSync(path.join(projRoot, '规划', 'outlineplan.md'))).toBe(true)
    expect(fs.existsSync(path.join(projRoot, '剧本', '第001集_开篇.md'))).toBe(true)
    expect(
      seenPrompts.find((x) => x.role === 'outline-architect')?.userPrompt.includes('worldplan.md')
    ).toBe(true)
    expect(finished.messages.find((m) => m.checkpointCard)?.checkpointCard?.status).toBe('continued')

    await kernel.dispose()
  })

  it('aborts repetition-looping worker via Swarm Monitor Watchdog, marks step failed & wakes Coordinator once', async () => {
    const { store, pm, kernel, guard, tools, tokenMeter } = makeEnv()
    let coordCalls = 0

    const engine = new InsGroupEngine({
      store,
      projectManager: pm,
      guard,
      tools,
      tokenMeter,
      kernel,
      monitorConfig: { idleTimeoutMs: 5000, maxThinkingCharsWithoutText: 10000, checkIntervalMs: 30 },
      runAgent: async (p) => {
        if (p.member.role === 'coordinator') {
          coordCalls++
          if (coordCalls === 1) {
            return {
              fullText:
                '<inknexus_confirm_plan>{"title":"循环测试","mode":"short-webnovel","subTemplate":"short-flash","needsOutlineArchitect":true,"reviewMode":"self"}</inknexus_confirm_plan>'
            }
          }
          // Coordinator receives Monitor alert and issues crew action to swap model or interrupt
          return {
            fullText:
              '已收到监察哨告警，大纲工程师出现思考死循环，我已为你切换模型准备重跑。\n<inknexus_crew_action>{"action":"replace_model","targetRole":"outline-architect","backendId":"api-deepseek","model":"deepseek-chat","reason":"避开死循环模型"}</inknexus_crew_action>'
          }
        }
        if (p.member.role === 'outline-architect') {
          // Simulate Spark-style infinite thinking repetition until aborted
          return await new Promise<string>((resolve, reject) => {
            const iv = setInterval(() => {
              if (p.signal.aborted) {
                clearInterval(iv)
                reject(new Error('Aborted by Monitor'))
                return
              }
              p.onEvent?.({
                requestId: 'req_loop',
                type: 'thinking_delta',
                delta: '重新检查这个反转是不是不够惊艳所以再重写十遍第一段结构。'
              })
            }, 15)
            setTimeout(() => {
              clearInterval(iv)
              resolve('never reached')
            }, 2500)
          })
        }
        return { fullText: '正文' }
      }
    })
    activeEngines.push(engine)

    const sess = engine.createSession()
    const t1 = await engine.runCoordinatorTurn({ sessionId: sess.id, userMessage: '立项吧' })
    const afterAbort = await engine.confirmPlanAndDispatch({
      sessionId: sess.id,
      confirmCardId: t1.confirmCard!.id
    })

    expect(coordCalls).toBe(2)
    expect(afterAbort.boardMessages.some((bm) => bm.fromRole === 'monitor' && bm.content.includes('监察哨告警'))).toBe(
      true
    )
    const outlineMember = afterAbort.members.find((m) => m.role === 'outline-architect')
    expect(outlineMember?.selection.model).toBe('deepseek-chat')

    await kernel.dispose()
  })

  it('preempts running worker on injectSteeringMessage without steeringNotes banner and lets Coordinator reply directly', async () => {
    const { store, pm, kernel, guard, tools, tokenMeter } = makeEnv()
    let writerAborted = false
    let resolveWriterStarted: (() => void) | null = null
    const writerStartedPromise = new Promise<void>((r) => {
      resolveWriterStarted = r
    })

    const engine = new InsGroupEngine({
      store,
      projectManager: pm,
      guard,
      tools,
      tokenMeter,
      kernel,
      runAgent: async (p) => {
        if (p.member.role === 'coordinator') {
          if (p.userPrompt.includes('卡住了')) {
            return {
              fullText: '明白，我已暂停作者当前写作并按你的新方向接管调整。'
            }
          }
          return {
            fullText:
              '<inknexus_confirm_plan>{"title":"插话接管","mode":"short-webnovel","subTemplate":"short-flash","reviewMode":"self"}</inknexus_confirm_plan>'
          }
        }
        if (p.member.role === 'writer') {
          resolveWriterStarted?.()
          return await new Promise<string>((resolve) => {
            p.signal.addEventListener(
              'abort',
              () => {
                writerAborted = true
                resolve('')
              },
              { once: true }
            )
          })
        }
        return { fullText: 'done' }
      }
    })
    activeEngines.push(engine)

    const sess = engine.createSession()
    const t1 = await engine.runCoordinatorTurn({ sessionId: sess.id, userMessage: '立项' })
    const dispatchPromise = engine.confirmPlanAndDispatch({
      sessionId: sess.id,
      confirmCardId: t1.confirmCard!.id
    })

    await writerStartedPromise
    const afterSteer = await engine.injectSteeringMessage({
      sessionId: sess.id,
      content: '你们好像卡住了，先把开场改成雨夜潜入！'
    })
    await dispatchPromise

    expect(writerAborted).toBe(true)
    expect(afterSteer.steeringNotes ?? []).toHaveLength(0)
    expect(afterSteer.messages.some((m) => m.role === 'user' && m.content.includes('卡住了'))).toBe(true)
    expect(
      afterSteer.messages.some((m) => m.role === 'assistant' && m.content.includes('我已暂停作者'))
    ).toBe(true)

    await kernel.dispose()
  })

  it('parses <inknexus_crew_action> and stopAfterStage accurately', () => {
    const acts = parseAgentCrewActions(
      '好的\n<inknexus_crew_action>{"action":"kill","targetRole":"大纲工程师","reason":"停用"}</inknexus_crew_action>'
    )
    expect(acts).toHaveLength(1)
    expect(acts[0]).toMatchObject({ action: 'kill', targetRole: 'outline-architect', reason: '停用' })

    const plan = parseAgentConfirmPlanBlock(
      '<inknexus_confirm_plan>{"title":"测试","stopAfterStage":"outline"}</inknexus_confirm_plan>'
    )
    expect(plan?.stopAfterStage).toBe('outline')
  })

  it('handles SkillUpdaterService fallback when raw.githubusercontent resets & SkillLoader upgrades older builtin versions', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'inknexus-skill-sync-'))
    tempRoots.push(tmp)
    const appDataSkillsDir = path.join(tmp, 'app-skills')
    const bundledSkillsDir = path.join(tmp, 'bundled-skills')
    const store = new AppDataStore({ rootDir: path.join(tmp, 'appdata') })
    store.saveConfig({ workspaceRoot: path.join(tmp, 'ws') })

    // Seed old local version 1.0.0 and newer bundled 1.4.1
    fs.mkdirSync(path.join(appDataSkillsDir, 'story-world-architect'), { recursive: true })
    fs.writeFileSync(
      path.join(appDataSkillsDir, 'story-world-architect', 'SKILL.md'),
      '---\nname: story-world-architect\nmetadata:\n  version: "1.0.0"\n---\nOLD',
      'utf8'
    )
    fs.mkdirSync(path.join(bundledSkillsDir, 'story-world-architect'), { recursive: true })
    fs.writeFileSync(
      path.join(bundledSkillsDir, 'story-world-architect', 'SKILL.md'),
      '---\nname: story-world-architect\nmetadata:\n  version: "1.4.1"\n---\nNEW_BUNDLED',
      'utf8'
    )

    const loader = new SkillLoader({ appDataSkillsDir, bundledSkillsDir })
    expect(loader.loadSkill('story-world-architect')?.version).toBe('1.4.1')
    expect(loader.loadSkill('story-world-architect')?.skillSummary).toContain('NEW_BUNDLED')

    // Mock fetch where raw.githubusercontent fails with ECONNRESET, while api.github.com/contents succeeds
    const mockFetch = vi.fn(async (url: string | URL | Request) => {
      const u = String(url)
      if (u.includes('raw.githubusercontent.com')) {
        throw new Error('read ECONNRESET')
      }
      if (u.includes('/commits/main')) {
        return new Response(JSON.stringify({ sha: 'abcdef123456' }), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        })
      }
      if (u.includes('/contents/SKILL.md')) {
        const md = '---\nname: story-world-architect\nmetadata:\n  version: "1.5.0"\n---\nREMOTE'
        return new Response(
          JSON.stringify({ encoding: 'base64', content: Buffer.from(md, 'utf8').toString('base64') }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
      }
      return new Response('not found', { status: 404 })
    }) as unknown as typeof fetch

    const updater = new SkillUpdaterService(loader, store, mockFetch)
    const checked = await updater.checkSkillUpdate('story-world-architect')
    expect(checked.hasUpdate).toBe(true)
    expect(checked.remoteVersion).toBe('1.5.0')
    expect(checked.remoteSha).toBe('abcdef12')
  })

  it('translates all i18n keys cleanly across zh-CN, zh-TW, and en-US', () => {
    const keys = getAllLocaleKeys()
    expect(keys.length).toBeGreaterThan(20)
    for (const loc of ['zh-CN', 'zh-TW', 'en-US'] as const) {
      for (const k of keys) {
        expect(hasTranslationKey(loc, k)).toBe(true)
      }
    }
    expect(translate('zh-CN', 'nav.projects')).toBe('项目')
    expect(translate('zh-TW', 'nav.projects')).toBe('專案')
    expect(translate('en-US', 'nav.projects')).toBe('Projects')
  })

  it('auto steps down Spark-X2.6-4B reasoning from high -> low when thinking loops with no output, then succeeds', async () => {
    const { store, pm, kernel, guard, tools, tokenMeter } = makeEnv()
    const seenReasonings: string[] = []

    const engine = new InsGroupEngine({
      store,
      projectManager: pm,
      guard,
      tools,
      tokenMeter,
      kernel,
      monitorConfig: { idleTimeoutMs: 5000, maxThinkingCharsWithoutText: 10000, checkIntervalMs: 25 },
      runAgent: async (p) => {
        if (p.member.role === 'coordinator') {
          return {
            fullText:
              '<inknexus_confirm_plan>{"title":"霓虹失控降档测试","mode":"drama-script","subTemplate":"drama-comic","needsWorldArchitect":true,"needsOutlineArchitect":false,"reviewMode":"self"}</inknexus_confirm_plan>'
          }
        }
        if (p.member.role === 'world-architect') {
          seenReasonings.push(p.selection.reasoning)
          if (p.selection.reasoning === 'high') {
            return await new Promise<string>((resolve, reject) => {
              const iv = setInterval(() => {
                if (p.signal.aborted) {
                  clearInterval(iv)
                  reject(new Error('Aborted for step-down'))
                  return
                }
                p.onEvent?.({
                  requestId: 'req_spark_loop',
                  type: 'thinking_delta',
                  delta: '再仔细推演一遍核心设定与城市霓虹能源规则是不是足够有冲击力'
                })
              }, 12)
              setTimeout(() => {
                clearInterval(iv)
                resolve('should not reach')
              }, 2000)
            })
          }
          return {
            fullText: '### 世界观规则定稿\n1. 霓虹残片可被修复师重新校准。'
          }
        }
        return { fullText: '# 第1集\n霓虹暴雨倾盆而下，林澄开启校准仪。' }
      }
    })
    activeEngines.push(engine)

    const sess = engine.createSession({
      coordinatorSelection: { backendId: 'api-spark', model: 'spark-x2.6-4b', reasoning: 'high' }
    })
    const t1 = await engine.runCoordinatorTurn({ sessionId: sess.id, userMessage: '直接立项' })
    const finished = await engine.confirmPlanAndDispatch({
      sessionId: sess.id,
      confirmCardId: t1.confirmCard!.id
    })

    expect(seenReasonings).toEqual(['high', 'low'])
    expect(
      finished.boardMessages.some(
        (bm) => bm.fromRole === 'monitor' && bm.content.includes('监察哨降档重试')
      )
    ).toBe(true)
    const worldArch = finished.members.find((m) => m.role === 'world-architect')
    expect(worldArch?.state).toBe('waiting')
    expect(worldArch?.selection.reasoning).toBe('low')
    expect(finished.liveWorkflowSteps).toBeUndefined()
    expect(finished.workflowStartedAt).toBeUndefined()
    expect(finished.messages.some((m) => m.kind === 'recovery-card')).toBe(false)

    await kernel.dispose()
  })

  it('auto steps down reasoning when model completes with empty output text', async () => {
    const { store, pm, kernel, guard, tools, tokenMeter } = makeEnv()
    const seenReasonings: string[] = []

    const engine = new InsGroupEngine({
      store,
      projectManager: pm,
      guard,
      tools,
      tokenMeter,
      kernel,
      runAgent: async (p) => {
        if (p.member.role === 'coordinator') {
          return {
            fullText:
              '<inknexus_confirm_plan>{"title":"空输出降档","mode":"short-webnovel","subTemplate":"short-flash","needsWorldArchitect":true,"needsOutlineArchitect":false,"reviewMode":"self"}</inknexus_confirm_plan>'
          }
        }
        if (p.member.role === 'world-architect') {
          seenReasonings.push(p.selection.reasoning)
          if (p.selection.reasoning === 'high') {
            return { fullText: '', thinkingText: '仅思考未输出正文' }
          }
          return { fullText: '### 世界观定稿\n一切情绪都以琥珀晶块结算。' }
        }
        return { fullText: '第1节 正文内容' }
      }
    })
    activeEngines.push(engine)

    const sess = engine.createSession({
      coordinatorSelection: { backendId: 'api-spark', model: 'spark-x2.6-4b', reasoning: 'high' }
    })
    const t1 = await engine.runCoordinatorTurn({ sessionId: sess.id, userMessage: '立项吧' })
    const done = await engine.confirmPlanAndDispatch({
      sessionId: sess.id,
      confirmCardId: t1.confirmCard!.id
    })

    expect(seenReasonings).toEqual(['high', 'low'])
    expect(done.members.find((m) => m.role === 'world-architect')?.selection.reasoning).toBe('low')

    await kernel.dispose()
  })

  it('emits recoveryCard with cleared liveWorkflowSteps on unrecoverable abort and resumes cleanly from failed stage', async () => {
    const { store, pm, kernel, guard, tools, tokenMeter } = makeEnv()
    let failWorld = true

    const engine = new InsGroupEngine({
      store,
      projectManager: pm,
      guard,
      tools,
      tokenMeter,
      kernel,
      monitorConfig: { idleTimeoutMs: 5000, maxThinkingCharsWithoutText: 10000, checkIntervalMs: 20 },
      runAgent: async (p) => {
        if (p.member.role === 'coordinator') {
          if (p.userPrompt.includes('系统监察哨异常通报')) {
            return { fullText: '世界观工程师触发熔断，请通过下方恢复卡片切换模型后继续。' }
          }
          return {
            fullText:
              '<inknexus_confirm_plan>{"title":"断点续跑验证","mode":"drama-script","subTemplate":"drama-comic","needsWorldArchitect":true,"needsOutlineArchitect":false,"reviewMode":"self"}</inknexus_confirm_plan>'
          }
        }
        if (p.member.role === 'world-architect' && failWorld) {
          return await new Promise<string>((resolve, reject) => {
            const iv = setInterval(() => {
              if (p.signal.aborted) {
                clearInterval(iv)
                reject(new Error('Aborted by Monitor'))
                return
              }
              p.onEvent?.({
                requestId: 'req_fail_all',
                type: 'thinking_delta',
                delta: '持续循环同一思考段落直到彻底耗尽所有思考降档重试机会。'
              })
            }, 12)
            setTimeout(() => {
              clearInterval(iv)
              resolve('never')
            }, 2000)
          })
        }
        if (p.member.role === 'world-architect') {
          return { fullText: '### 世界观补全\n已切换模型成功落盘。' }
        }
        return { fullText: '# 第1集\n恢复续跑后顺利完成的正文内容。' }
      }
    })
    activeEngines.push(engine)

    const sess = engine.createSession({
      coordinatorSelection: { backendId: 'api-spark', model: 'spark-x2.6-4b', reasoning: 'high' }
    })
    const t1 = await engine.runCoordinatorTurn({ sessionId: sess.id, userMessage: '立项吧' })
    const paused = await engine.confirmPlanAndDispatch({
      sessionId: sess.id,
      confirmCardId: t1.confirmCard!.id
    })

    expect(paused.liveWorkflowSteps).toBeUndefined()
    expect(paused.workflowStartedAt).toBeUndefined()
    const recMsg = paused.messages.find((m) => m.recoveryCard)
    expect(recMsg?.recoveryCard?.status).toBe('pending')
    expect(recMsg?.recoveryCard?.failedStage).toBe('world')
    expect(recMsg?.recoveryCard?.attemptedReasoningLevels).toEqual(['high', 'low', 'off'])

    failWorld = false
    const resumed = await engine.resumeFromMonitorRecovery({
      sessionId: sess.id,
      recoveryId: recMsg!.recoveryCard!.id,
      action: 'switch-model-and-resume',
      selection: { backendId: 'api-deepseek', model: 'deepseek-chat', reasoning: 'off' }
    })

    expect(resumed.messages.find((m) => m.recoveryCard)?.recoveryCard?.status).toBe('resumed')
    expect(resumed.members.find((m) => m.role === 'world-architect')?.selection.model).toBe(
      'deepseek-chat'
    )
    expect(resumed.liveWorkflowSteps).toBeUndefined()
    expect(
      fs.existsSync(path.join(resumed.activeProjectRoot!, '规划', 'worldplan.md'))
    ).toBe(true)
    expect(
      fs.existsSync(path.join(resumed.activeProjectRoot!, '剧本', '第001集_开篇.md'))
    ).toBe(true)

    await kernel.dispose()
  })

  it('runs world/outline review loops with rework and emits coordinator receipts per handoff', async () => {
    const { store, pm, kernel, guard, tools, tokenMeter } = makeEnv()
    let worldReviewCount = 0
    let outlineReviewCount = 0

    const engine = new InsGroupEngine({
      store,
      projectManager: pm,
      guard,
      tools,
      tokenMeter,
      kernel,
      runAgent: async (p) => {
        if (p.member.role === 'coordinator') {
          return {
            fullText:
              '<inknexus_confirm_plan>{"title":"分步审查与回执","mode":"drama-script","subTemplate":"drama-comic","targetWordCount":10000,"deliveryBatchMode":"custom-chapters","deliveryChapterCount":3,"chapterAllocationMode":"by-chapter-count","plannedChapterCount":10,"needsWorldArchitect":true,"needsOutlineArchitect":true,"reviewMode":"single","workflowSteps":["搭建情绪都市世界观与资产表","拆解10集分集秒级卡点大纲","暂停验收世界观与大纲","撰写黄金前3集视听剧本","审查1定稿校验"]}</inknexus_confirm_plan>'
          }
        }
        if (p.member.role === 'world-architect') {
          const updated = p.userPrompt.includes('提出修订意见')
          return {
            fullText: updated
              ? '### 世界观定稿 v2\n补齐情绪交易违约惩罚与核心视觉锚点。'
              : '### 世界观初稿 v1\n近未来情绪以液态霓虹瓶封装流通。'
          }
        }
        if (p.member.role === 'outline-architect') {
          const updated = p.userPrompt.includes('提出修订意见')
          return {
            fullText: updated
              ? '### 分集大纲 v2\n第1集钩子强化；第2集高潮反转；第3集停在悬念卡点。'
              : '### 分集大纲 v1\n第1集到第3集大纲。'
          }
        }
        if (p.member.role === 'reviewer1') {
          if (p.systemPrompt.includes('世界观审查编辑')) {
            worldReviewCount += 1
            return {
              fullText:
                worldReviewCount === 1
                  ? 'REVISE\n世界观缺少情绪交易违约后果，请返修补充。'
                  : 'PASS\n世界观规则与资产表完整且自洽。'
            }
          }
          if (p.systemPrompt.includes('大纲审查编辑')) {
            outlineReviewCount += 1
            return {
              fullText:
                outlineReviewCount === 1
                  ? 'REVISE\n第1集结尾卡点不够强，请返修强化。'
                  : 'PASS\n大纲结构与体量分配清晰可写。'
            }
          }
          return { fullText: 'PASS\n正文节奏与格式符合规范。' }
        }
        return {
          fullText: '### 第1集：霓虹缺口\n第1集正文内容。'
        }
      }
    })
    activeEngines.push(engine)

    const sess = engine.createSession()
    const t1 = await engine.runCoordinatorTurn({ sessionId: sess.id, userMessage: '开新漫剧' })
    const done = await engine.confirmPlanAndDispatch({
      sessionId: sess.id,
      confirmCardId: t1.confirmCard!.id
    })

    expect(worldReviewCount).toBe(2)
    expect(outlineReviewCount).toBe(2)

    const worldPlan = fs.readFileSync(
      path.join(done.activeProjectRoot!, '规划', 'worldplan.md'),
      'utf8'
    )
    const outlinePlan = fs.readFileSync(
      path.join(done.activeProjectRoot!, '规划', 'outlineplan.md'),
      'utf8'
    )
    expect(worldPlan).toContain('世界观定稿 v2')
    expect(outlinePlan).toContain('分集大纲 v2')

    const assistantTexts = done.messages
      .filter((m) => m.role === 'assistant')
      .map((m) => m.content)
      .join('\n')
    expect(assistantTexts).toContain('已完成世界观撰写')
    expect(assistantTexts).toContain('世界观审查需返修')
    expect(assistantTexts).toContain('已完成世界观审查（PASS），交由「大纲工程师」处理。')
    expect(assistantTexts).toContain('已完成大纲规划')
    expect(assistantTexts).toContain('大纲审查需返修')
    expect(assistantTexts).toContain('已完成大纲审查（PASS），交由「作者」开始撰写正文。')
    expect(assistantTexts).toContain('已完成正文撰写')
    expect(assistantTexts).toContain('已完成正文审查（PASS）')

    // Pseudo-step "暂停验收世界观与大纲" must not shift writer / reviewer1 task titles off by one
    const writerTask = done.tasks.find((t) => t.ownerRole === 'writer')
    expect(writerTask?.title).toBe('撰写黄金前3集视听剧本')
    const proseReviewTask = done.tasks.find(
      (t) => t.ownerRole === 'reviewer1' && t.targetRelPath?.includes('第001集')
    )
    expect(proseReviewTask?.title).toBe('审查1定稿校验')

    await kernel.dispose()
  })

  it('persists per-conversation model selections and resolves remembered selection cleanly', async () => {
    const { store, pm, kernel, guard, tools, tokenMeter } = makeEnv()
    const engine = new InsGroupEngine({
      store,
      projectManager: pm,
      guard,
      tools,
      tokenMeter,
      kernel,
      runAgent: async () => ({ fullText: 'ok' })
    })
    activeEngines.push(engine)

    const sessA = engine.createSession({
      coordinatorSelection: { backendId: 'deepseek', model: 'deepseek-chat', reasoning: 'low' }
    })
    const sessB = engine.createSession({
      coordinatorSelection: { backendId: 'openai', model: 'gpt-5.4', reasoning: 'high' }
    })

    engine.updateCoordinatorSelection(sessA.id, {
      backendId: 'deepseek',
      model: 'deepseek-reasoner',
      reasoning: 'high'
    })

    const listed = engine.listSessions()
    const reloadedA = listed.find((s) => s.id === sessA.id)
    const reloadedB = listed.find((s) => s.id === sessB.id)
    expect(reloadedA?.coordinatorSelection.model).toBe('deepseek-reasoner')
    expect(reloadedB?.coordinatorSelection.model).toBe('gpt-5.4')

    const fallback = { backendId: 'dsh-cli', model: 'DeepSeek-V4.1-Flash', reasoning: 'low' as const }
    const readyLocals = [
      {
        id: 'dsh-cli',
        kind: 'cli' as const,
        name: 'DSH',
        description: 'DSH CLI',
        status: 'available' as const,
        models: ['DeepSeek-V4.1-Flash'],
        supportedReasoning: ['low' as const, 'high' as const],
        supportsStreamingThinking: true
      }
    ]
    const readyApis = [
      {
        presetId: 'deepseek',
        name: 'DeepSeek',
        baseUrl: 'https://api.deepseek.com',
        protocol: 'openai' as const,
        models: ['deepseek-reasoner'],
        enabled: true,
        hasApiKey: true
      }
    ]
    expect(
      resolveRememberedSessionSelection(
        reloadedA?.coordinatorSelection,
        readyLocals,
        readyApis,
        fallback
      )
    ).toEqual({
      backendId: 'deepseek',
      model: 'deepseek-reasoner',
      reasoning: 'high'
    })
    // Unavailable backend gracefully falls back
    expect(
      resolveRememberedSessionSelection(
        reloadedB?.coordinatorSelection,
        readyLocals,
        readyApis,
        fallback
      )
    ).toEqual(fallback)

    await kernel.dispose()
  })

  it('captures paused workflow on stopAllSessionWork and resumes via resumePausedWorkflow and "继续"', async () => {
    const { store, pm, kernel, guard, tools, tokenMeter } = makeEnv()
    let worldCalls = 0
    let outlineCalls = 0
    let pauseOnOutline = true
    let pauseOnWriter = false
    let writerCalls = 0
    let engineRef: InsGroupEngine | null = null

    const engine = new InsGroupEngine({
      store,
      projectManager: pm,
      guard,
      tools,
      tokenMeter,
      kernel,
      runAgent: async (p) => {
        if (p.member.role === 'coordinator') {
          return {
            fullText:
              '<inknexus_confirm_plan>{"title":"断点暂停续跑测试","mode":"short-webnovel","subTemplate":"short-flash","targetWordCount":8000,"needsWorldArchitect":true,"needsOutlineArchitect":true,"reviewMode":"single"}</inknexus_confirm_plan>'
          }
        }
        if (p.member.role === 'world-architect') {
          worldCalls += 1
          return { fullText: '### 世界观定稿\n世界观核心设定。' }
        }
        if (p.member.role === 'outline-architect') {
          outlineCalls += 1
          if (pauseOnOutline) {
            pauseOnOutline = false
            return await new Promise<never>((_resolve, reject) => {
              p.signal.addEventListener('abort', () => reject(new Error('aborted by pause')))
              queueMicrotask(() => {
                engineRef?.stopAllSessionWork(p.sessionId)
              })
            })
          }
          return { fullText: '### 大纲定稿\n起承转合大纲。' }
        }
        if (p.member.role === 'writer') {
          writerCalls += 1
          if (pauseOnWriter) {
            pauseOnWriter = false
            return await new Promise<never>((_resolve, reject) => {
              p.signal.addEventListener('abort', () => reject(new Error('aborted by pause 2')))
              queueMicrotask(() => {
                engineRef?.stopAllSessionWork(p.sessionId)
              })
            })
          }
          return { fullText: '第1章 暂停后成功续写并定稿的正文内容。' }
        }
        return { fullText: 'PASS\n符合要求，审核通过。' }
      }
    })
    engineRef = engine
    activeEngines.push(engine)

    const sess = engine.createSession()
    const t1 = await engine.runCoordinatorTurn({ sessionId: sess.id, userMessage: '立项吧' })
    const pausedSess = await engine.confirmPlanAndDispatch({
      sessionId: sess.id,
      confirmCardId: t1.confirmCard!.id
    })

    expect(worldCalls).toBe(1)
    expect(outlineCalls).toBe(1)
    expect(writerCalls).toBe(0)
    expect(pausedSess.pausedWorkflow?.status).toBe('paused')
    expect(pausedSess.pausedWorkflow?.pausedStage).toBe('outline')
    expect(pausedSess.tasks.some((t) => t.status === 'in_progress')).toBe(false)
    const pauseCardMsg = pausedSess.messages.find((m) => m.pausedWorkflowCard)
    expect(pauseCardMsg?.kind).toBe('paused-workflow')
    expect(pauseCardMsg?.pausedWorkflowCard?.status).toBe('paused')

    // Now trigger another pause during writer when resuming outline -> wait, let's test direct resume to completion first!
    const resumedSess = await engine.resumePausedWorkflow({
      sessionId: sess.id,
      pausedId: pausedSess.pausedWorkflow!.id,
      action: 'resume'
    })

    // World stage must NOT be re-run because world was already completed before pause in outline stage
    expect(worldCalls).toBe(1)
    expect(outlineCalls).toBe(2)
    expect(writerCalls).toBe(1)
    expect(resumedSess.pausedWorkflow).toBeUndefined()
    expect(
      resumedSess.messages.find((m) => m.pausedWorkflowCard)?.pausedWorkflowCard?.status
    ).toBe('resumed')
    expect(
      fs.existsSync(path.join(resumedSess.activeProjectRoot!, '正文', '01_第一节_开篇.md'))
    ).toBe(true)

    // Verify typing "继续" wakes up a paused workflow directly in runCoordinatorTurn
    pauseOnWriter = true
    const t2 = await engine.runCoordinatorTurn({ sessionId: sess.id, userMessage: '再开一轮写一章' })
    // Re-test clean confirm -> pause at writer -> wake with "继续"
    const sess2 = engine.createSession()
    const c2 = await engine.runCoordinatorTurn({ sessionId: sess2.id, userMessage: '立项2' })
    pauseOnOutline = false
    pauseOnWriter = true
    const worldBefore = worldCalls
    const paused2 = await engine.confirmPlanAndDispatch({
      sessionId: sess2.id,
      confirmCardId: c2.confirmCard!.id
    })
    expect(t2.assistantMessage).toBeDefined()
    expect(paused2.pausedWorkflow?.status).toBe('paused')
    expect(paused2.pausedWorkflow?.pausedStage).toBe('draft')

    const wakeTurn = await engine.runCoordinatorTurn({
      sessionId: sess2.id,
      userMessage: '继续'
    })
    expect(worldCalls).toBe(worldBefore + 1)
    expect(wakeTurn.session.pausedWorkflow).toBeUndefined()
    expect(
      fs.existsSync(path.join(wakeTurn.session.activeProjectRoot!, '正文', '01_第一节_开篇.md'))
    ).toBe(true)

    await kernel.dispose()
  })

  it('normalizes stale working members and in_progress tasks on engine startup', async () => {
    const { store, pm, kernel, guard, tools, tokenMeter } = makeEnv()
    const engine1 = new InsGroupEngine({
      store,
      projectManager: pm,
      guard,
      tools,
      tokenMeter,
      kernel,
      runAgent: async () => ({ fullText: 'ok' })
    })
    activeEngines.push(engine1)

    const sess = engine1.createSession()
    sess.workflowStartedAt = Date.now()
    sess.liveWorkflowSteps = [
      { id: 'st_1', title: '残留在途步骤', status: 'in_progress', ownerRole: 'writer' }
    ]
    sess.tasks.push({
      id: 'task_orphan',
      title: '作者写作中',
      description: 'left open when app closed',
      status: 'in_progress',
      ownerRole: 'writer',
      ownerName: '作者',
      blockedBy: [],
      revisionCount: 0,
      updatedAt: Date.now()
    })
    sess.members.push({
      id: 'm_writer_orphan',
      role: 'writer',
      displayName: '作者',
      avatarId: 'writer-1',
      state: 'working',
      selection: { backendId: 'dsh-cli', model: 'DeepSeek-V4.1-Flash', reasoning: 'low' },
      roundCount: 1,
      currentTaskTitle: '写第1章',
      transcript: [],
      updatedAt: Date.now()
    })
    store.saveAgentSession(sess)

    const engine2 = new InsGroupEngine({
      store,
      projectManager: pm,
      guard,
      tools,
      tokenMeter,
      kernel,
      runAgent: async () => ({ fullText: 'ok' })
    })
    activeEngines.push(engine2)

    const cleaned = engine2.getSession(sess.id)!
    expect(cleaned.workflowStartedAt).toBeUndefined()
    expect(cleaned.liveWorkflowSteps).toBeUndefined()
    expect(cleaned.members.find((m) => m.role === 'writer')?.state).toBe('waiting')
    expect(cleaned.tasks.some((t) => t.status === 'in_progress')).toBe(false)

    await kernel.dispose()
  })
})
