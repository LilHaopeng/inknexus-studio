import fs from 'fs'
import os from 'os'
import path from 'path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  buildCliCommandArgs,
  extractEventPayloadFromJson,
  mergeStreamOrSnapshotChunk
} from '../src/main/bridge/cli-adapters'
import { createReasoningCompatibleFetch } from '../src/main/bridge/api-agent-adapter'
import { assertSafePublicHttpUrl, isBlockedIpAddress, searchWeb } from '../src/main/bridge/web-search'
import type { AgentExecutionRequest } from '../src/main/bridge/types'
import { InsGroupEngine } from '../src/main/harness/ins-group-engine'
import { createNovelCordisKernel } from '../src/main/harness/cordis-kernel'
import { registerNovelToolsPlugin } from '../src/main/harness/novel-tools-plugin'
import { registerTokenMeterPlugin } from '../src/main/harness/token-meter-plugin'
import { registerWorkspaceGuardPlugin } from '../src/main/harness/workspace-guard-plugin'
import { AppDataStore, ensureContentsStructure } from '../src/main/storage/appdata-store'
import { ProjectManager } from '../src/main/workspace/project-manager'
import {
  parseAgentStepDirectives,
  parseAgentTimerDirectives,
  stripAgentMarkupPreservingMarkdown
} from '../src/shared/agent-markup-filter'
import { resolveComposerEnterAction } from '../src/shared/composer-shortcuts'
import { formatCompactElapsed } from '../src/shared/format-duration'
import type { AgentBackendInfo } from '../src/shared/types'

const tempDirs: string[] = []
const activeEngines: InsGroupEngine[] = []

function mkTemp(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  while (activeEngines.length > 0) {
    activeEngines.pop()!.dispose()
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 50 })
    } catch {
      // ignore
    }
  }
})

describe('Full Streaming, Web Search SSRF, Dynamic Workflow Steps, Timers & Shortcuts', () => {
  it('unwraps stream_event thinking/text/tool_use & deduplicates trailing assistant/result snapshots', () => {
    const evMsgStart = extractEventPayloadFromJson({
      type: 'stream_event',
      event: { type: 'message_start', message: { id: 'm1', model: 'qwen-max' } }
    })
    expect(evMsgStart.isMessageStart).toBe(true)
    expect(evMsgStart.messageId).toBe('m1')

    const evThink = extractEventPayloadFromJson({
      type: 'stream_event',
      event: { type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: '先理顺冲突。' } }
    })
    expect(evThink.thinking).toBe('先理顺冲突。')
    expect(evThink.isSnapshot).toBe(false)

    const evText = extractEventPayloadFromJson({
      type: 'stream_event',
      event: { type: 'content_block_delta', delta: { type: 'text_delta', text: '这是第一段正文。' } }
    })
    expect(evText.text).toBe('这是第一段正文。')
    expect(evText.isSnapshot).toBe(false)

    const evToolStart = extractEventPayloadFromJson({
      type: 'stream_event',
      event: {
        type: 'content_block_start',
        content_block: { type: 'tool_use', id: 'tu_1', name: 'WebSearch', input: { query: '雾港潮汐资料' } }
      }
    })
    expect(evToolStart.toolCallId).toBe('tu_1')
    expect(evToolStart.toolName).toBe('WebSearch')
    expect(evToolStart.toolArgs).toContain('雾港潮汐资料')

    const evToolResult = extractEventPayloadFromJson({
      type: 'user',
      message: {
        content: [{ type: 'tool_result', tool_use_id: 'tu_1', content: '检索成功 3 条', is_error: false }]
      }
    })
    expect(evToolResult.toolResultId).toBe('tu_1')
    expect(evToolResult.toolResultSummary).toContain('检索成功')
    expect(evToolResult.toolResultError).toBe(false)

    // Snapshot deduplication after streamed deltas
    const step1 = mergeStreamOrSnapshotChunk({
      turnBuf: '',
      globalBuf: '',
      incoming: '这是第一段正文。',
      isSnapshot: false
    })
    const step2 = mergeStreamOrSnapshotChunk({
      turnBuf: step1.nextTurnBuf,
      globalBuf: step1.nextGlobalBuf,
      incoming: '这是第一段正文。',
      isSnapshot: true
    })
    expect(step2.append).toBe('')
    expect(step2.nextGlobalBuf).toBe('这是第一段正文。')

    // Multi-turn streaming (after reset of turnBuf) appends second turn cleanly
    const step3 = mergeStreamOrSnapshotChunk({
      turnBuf: '',
      globalBuf: step2.nextGlobalBuf,
      incoming: '这是第二段结论。',
      isSnapshot: false
    })
    expect(step3.nextGlobalBuf).toBe('这是第一段正文。这是第二段结论。')
  })

  it('passes --include-partial-messages without --verbose for Qoder and toggles --tools WebSearch,WebFetch', () => {
    const tmpDir = mkTemp('ink-cli-web-')
    const baseReq: AgentExecutionRequest = {
      requestId: 'req_q_web',
      selection: { backendId: 'qoder-cn-cli', model: 'Auto', reasoning: 'high' },
      systemPrompt: '你是墨枢创作总管',
      userPrompt: '搜索海港风俗资料',
      pureDialogue: true,
      webSearchEnabled: true,
      projectRoot: tmpDir,
      permissionMode: 'diff-review',
      onEvent: () => {}
    }

    const qBackend: AgentBackendInfo = {
      id: 'qoder-cn-cli',
      kind: 'cli',
      name: 'Qoder CN',
      description: '',
      status: 'available',
      executablePath: 'C:\\Tools\\qoderclicn.exe',
      models: ['Auto'],
      supportedReasoning: ['off', 'low', 'medium', 'high'],
      supportsStreamingThinking: true
    }

    const enabledBuilt = buildCliCommandArgs({
      backend: qBackend,
      req: baseReq,
      combinedPrompt: '搜索海港风俗资料',
      mappedNativeReasoning: 'high',
      tmpDir
    })
    expect(enabledBuilt.args).toContain('--include-partial-messages')
    expect(enabledBuilt.args).not.toContain('--verbose')
    expect(enabledBuilt.args[enabledBuilt.args.indexOf('--tools') + 1]).toBe('WebSearch,WebFetch')

    const disabledBuilt = buildCliCommandArgs({
      backend: qBackend,
      req: { ...baseReq, webSearchEnabled: false },
      combinedPrompt: '纯离线聊大纲',
      mappedNativeReasoning: 'high',
      tmpDir
    })
    expect(disabledBuilt.args[disabledBuilt.args.indexOf('--tools') + 1]).toBe('')

    const wbBuilt = buildCliCommandArgs({
      backend: { ...qBackend, id: 'workbuddy-cn-cli', executablePath: 'C:\\Tools\\wb.exe' },
      req: baseReq,
      combinedPrompt: '搜索海港风俗资料',
      mappedNativeReasoning: 'high',
      tmpDir
    })
    expect(wbBuilt.args[wbBuilt.args.indexOf('--tools') + 1]).toBe('WebSearch,WebFetch')

    const claudeBuilt = buildCliCommandArgs({
      backend: { ...qBackend, id: 'claude-cli', executablePath: 'C:\\Tools\\claude.exe' },
      req: baseReq,
      combinedPrompt: '搜索海港风俗资料',
      mappedNativeReasoning: 'high',
      tmpDir
    })
    expect(claudeBuilt.args[claudeBuilt.args.indexOf('--tools') + 1]).toBe('WebSearch,WebFetch')
  })

  it('converts OpenAI-compatible reasoning_content SSE chunks into <think>...</think> inline stream', async () => {
    const encoder = new TextEncoder()
    const sseChunks = [
      'data: {"id":"1","choices":[{"index":0,"delta":{"reasoning_content":"先梳理人物动机"}}]}\n\n',
      'data: {"id":"1","choices":[{"index":0,"delta":{"reasoning_content":"再定卡点。"}}]}\n\n',
      'data: {"id":"1","choices":[{"index":0,"delta":{"content":"第一章开始。"},"finish_reason":null}]}\n\n',
      'data: [DONE]\n\n'
    ]
    const fakeStream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const c of sseChunks) controller.enqueue(encoder.encode(c))
        controller.close()
      }
    })
    const wrappedFetch = createReasoningCompatibleFetch(async () => {
      return new Response(fakeStream, {
        status: 200,
        headers: { 'content-type': 'text/event-stream; charset=utf-8' }
      })
    })
    const res = await wrappedFetch('https://api.example.com/v1/chat/completions')
    const outText = await res.text()
    expect(outText).toContain('<think>先梳理人物动机')
    expect(outText).toContain('</think>第一章开始。')
    expect(outText).not.toContain('reasoning_content')
  })

  it('enforces strict SSRF protection and falls back to keyless search when no API keys are stored', async () => {
    expect(isBlockedIpAddress('127.0.0.1')).toBe(true)
    expect(isBlockedIpAddress('10.20.30.40')).toBe(true)
    expect(isBlockedIpAddress('192.168.1.1')).toBe(true)
    expect(isBlockedIpAddress('169.254.169.254')).toBe(true)
    expect(isBlockedIpAddress('::1')).toBe(true)
    expect(isBlockedIpAddress('0:0:0:0:0:0:0:1')).toBe(true)
    expect(isBlockedIpAddress('0:0:0:0:0:ffff:127.0.0.1')).toBe(true)
    expect(isBlockedIpAddress('::ffff:0:127.0.0.1')).toBe(true)
    expect(isBlockedIpAddress('::127.0.0.1')).toBe(true)
    expect(isBlockedIpAddress('64:ff9b::127.0.0.1')).toBe(true)
    expect(isBlockedIpAddress('8.8.8.8')).toBe(false)

    await expect(assertSafePublicHttpUrl('file:///C:/Windows/win.ini')).rejects.toThrow()
    await expect(assertSafePublicHttpUrl('http://localhost:8080/admin')).rejects.toThrow()
    await expect(assertSafePublicHttpUrl('http://localhost./admin')).rejects.toThrow()
    await expect(assertSafePublicHttpUrl('http://127.0.0.1/secret')).rejects.toThrow()
    await expect(assertSafePublicHttpUrl('http://2130706433/secret')).rejects.toThrow()
    await expect(assertSafePublicHttpUrl('http://0x7f000001/secret')).rejects.toThrow()
    await expect(assertSafePublicHttpUrl('http://[::127.0.0.1]/secret')).rejects.toThrow()
    await expect(assertSafePublicHttpUrl('http://[0:0:0:0:0:ffff:127.0.0.1]/secret')).rejects.toThrow()
    await expect(assertSafePublicHttpUrl('http://[64:ff9b::127.0.0.1]/secret')).rejects.toThrow()
    await expect(assertSafePublicHttpUrl('http://169.254.169.254/latest/meta-data')).rejects.toThrow()
    await expect(
      assertSafePublicHttpUrl('https://rebind.example.com/test', async () => [
        { address: '192.168.0.10', family: 4 }
      ])
    ).rejects.toThrow()

    const safe = await assertSafePublicHttpUrl('https://docs.example.org/story', async () => [
      { address: '93.184.216.34', family: 4 }
    ])
    expect(safe.hostname).toBe('docs.example.org')

    const keylessRes = await searchWeb('海上贸易历史', {
      provider: 'auto',
      keys: {},
      fetchFn: (async () =>
        new Response(
          '<rss><channel><item><title>古代海商制度考</title><link>https://example.org/trade</link><description>记载了沿海货栈条例。</description></item></channel></rss>',
          { status: 200 }
        )) as typeof fetch
    })
    expect(keylessRes.providerUsed).toContain('Bing RSS')
    expect(keylessRes.results[0].title).toContain('古代海商制度考')

    const tavilyRes = await searchWeb('悬疑叙事节奏', {
      provider: 'tavily',
      keys: { tavily: 'tvly-test-token' },
      fetchFn: (async () =>
        new Response(
          JSON.stringify({
            results: [{ title: '节拍设计法', url: 'https://example.org/pacing', content: '三幕卡点结构。' }]
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )) as typeof fetch
    })
    expect(tavilyRes.providerUsed).toBe('Tavily')
    expect(tavilyRes.results[0].title).toBe('节拍设计法')
  })

  it('formats compact durations, parses & strips <inknexus_step> / <inknexus_timer>, and persists dynamic workflow steps + rejection revision nodes', async () => {
    expect(formatCompactElapsed(800)).toBe('1s')
    expect(formatCompactElapsed(18_400)).toBe('18s')
    expect(formatCompactElapsed(72_000)).toBe('1m 12s')

    const stepParsed = parseAgentStepDirectives(
      '好的\n<inknexus_step>{"action":"update","title":"补全港务律例"}</inknexus_step>'
    )
    expect(stepParsed).toHaveLength(1)
    expect(stepParsed[0].title).toBe('补全港务律例')

    const timerParsed = parseAgentTimerDirectives(
      '稍后复核\n<inknexus_timer>{"delaySeconds":15,"reason":"复核定稿","prompt":"检查细节","mode":"once"}</inknexus_timer>'
    )
    expect(timerParsed).toHaveLength(1)
    expect(timerParsed[0].delayMs).toBe(15000)

    const cleanMd = stripAgentMarkupPreservingMarkdown(
      '已完成规划。\n<inknexus_step>{"action":"add","title":"隐藏节点"}</inknexus_step>\n<inknexus_timer>{"delaySeconds":10,"prompt":"check"}</inknexus_timer>'
    )
    expect(cleanMd).toBe('已完成规划。')

    const root = mkTemp('ink-wf-engine-')
    const workspaceRoot = path.join(root, 'Contents')
    ensureContentsStructure(workspaceRoot)
    const store = new AppDataStore({ rootDir: path.join(root, 'appdata') })
    store.saveConfig({ workspaceRoot })
    const pm = new ProjectManager(store)
    const kernel = createNovelCordisKernel()
    const guard = registerWorkspaceGuardPlugin(kernel, () => store.getConfig().workspaceRoot)
    const tools = registerNovelToolsPlugin(kernel, { store, projectManager: pm, guard })
    const tokenMeter = registerTokenMeterPlugin(kernel)

    let rev1Call = 0
    const seenPrompts: string[] = []
    const engine = new InsGroupEngine({
      store,
      projectManager: pm,
      guard,
      tools,
      tokenMeter,
      kernel,
      minTimerDelayMs: 25,
      maxAutoWakeupsPerMember: 2,
      runAgent: async (p) => {
        seenPrompts.push(p.userPrompt)
        if (p.member.role === 'coordinator') {
          p.onEvent?.({
            requestId: 'r_c',
            type: 'tool_call',
            toolCallId: 'tc_ws_1',
            toolName: 'web_search',
            argsPreview: '雾港民俗'
          })
          p.onEvent?.({
            requestId: 'r_c',
            type: 'tool_result',
            toolCallId: 'tc_ws_1',
            toolName: 'web_search',
            summary: '3 条结果'
          })
          return {
            fullText:
              '为您整理企划方案！<inknexus_confirm_plan>{"title":"雾港契约","mode":"long-novel","subTemplate":"long-webnovel","targetWordCount":100000,"reviewMode":"single","summary":"港务暗账对决"}</inknexus_confirm_plan>',
            thinkingText: '先检索资料再出方案',
            durationMs: 4200
          }
        }
        if (p.member.role === 'reviewer1') {
          rev1Call += 1
          if (rev1Call === 1) {
            return {
              fullText: '```json\n{"verdict":"REVISE","summary":"开头压迫感不足","issues":["补足夜雾描写"]}\n```',
              thinkingText: '逻辑检查打回'
            }
          }
          return {
            fullText: '```json\n{"verdict":"PASS","summary":"已达标","issues":[]}\n```',
            thinkingText: '复审通过'
          }
        }
        return {
          fullText: '# 第一章\n夜雾压境，林砚攥紧铜牌推开货栈大门。<inknexus_step>{"action":"update","title":"作者定制首章收尾"}</inknexus_step>',
          thinkingText: '构建环境氛围'
        }
      }
    })
    activeEngines.push(engine)

    const s = engine.createSession()
    const turn1 = await engine.runCoordinatorTurn({
      sessionId: s.id,
      userMessage: '帮我准备《雾港契约》开篇',
      webSearchEnabled: true
    })
    expect(turn1.assistantMessage.toolLogs?.[0].toolName).toBe('web_search')
    expect(turn1.assistantMessage.elapsedMs).toBeGreaterThanOrEqual(4200)
    expect(turn1.assistantMessage.workflowSteps?.some((w) => w.title.includes('联网检索'))).toBe(true)

    const confirmId = turn1.confirmCard!.id
    const afterConfirm = await engine.confirmPlanAndDispatch({
      sessionId: s.id,
      confirmCardId: confirmId,
      overrides: { deliveryBatchMode: 'custom-chapters', deliveryChapterCount: 1 }
    })
    const deliveryMsg = afterConfirm.messages[afterConfirm.messages.length - 1]
    expect(deliveryMsg.workflowSteps?.some((w) => w.status === 'revise')).toBe(true)
    expect(deliveryMsg.workflowSteps?.some((w) => w.title.includes('作者') && w.title.includes('修改'))).toBe(true)
    expect(deliveryMsg.workflowSteps?.some((w) => w.title.includes('一审复审中'))).toBe(true)
    expect(deliveryMsg.workflowSteps?.some((w) => w.title === '作者定制首章收尾')).toBe(true)
    expect(deliveryMsg.elapsedMs).toBeGreaterThan(0)

    // Queue + Steer + Timer wakeup & guardrails
    const qSess1 = engine.enqueueUserMessage(s.id, { content: '第一条排队消息' })
    const qSess2 = engine.enqueueUserMessage(s.id, { content: '第二条排队消息' })
    expect(qSess2.queuedMessages).toHaveLength(2)
    const promoted = engine.promoteQueuedMessage(s.id, qSess2.queuedMessages![1].id)
    expect(promoted.queuedMessages![0].content).toBe('第二条排队消息')
    const consumed = engine.consumeNextQueuedMessage(s.id)
    expect(consumed.item?.content).toBe('第二条排队消息')
    expect(consumed.session.queuedMessages).toHaveLength(1)

    await engine.injectSteeringMessage({ sessionId: s.id, content: '下一轮多写动作细节' })
    const coord = afterConfirm.members.find((m) => m.role === 'coordinator')!
    const timerRec = engine.scheduleMemberTimer({
      sessionId: s.id,
      memberId: coord.id,
      delayMs: 30,
      reason: '延时复核',
      prompt: '检查交付成果是否齐全',
      mode: 'once'
    })
    expect(engine.getSession(s.id)?.activeTimers).toHaveLength(1)

    // Wait for autonomous wakeup to fire once
    await new Promise((r) => setTimeout(r, 120))
    expect(seenPrompts.some((p) => p.includes('下一轮多写动作细节'))).toBe(true)
    expect(seenPrompts.some((p) => p.includes('检查交付成果是否齐全'))).toBe(true)
    expect(engine.getSession(s.id)?.activeTimers ?? []).toHaveLength(0)

    // Cancel & stopAll / stopMember clean up scheduled timers immediately
    engine.scheduleMemberTimer({
      sessionId: s.id,
      memberId: coord.id,
      delayMs: 5000,
      reason: '待停止成员计时器',
      prompt: '不应触发'
    })
    expect(engine.getSession(s.id)?.activeTimers).toHaveLength(1)
    const stoppedMemberSess = engine.interruptMember(s.id, coord.id)
    expect(stoppedMemberSess.activeTimers ?? []).toHaveLength(0)
    expect(engine.getSession(s.id)?.activeTimers ?? []).toHaveLength(0)

    engine.scheduleMemberTimer({
      sessionId: s.id,
      memberId: coord.id,
      delayMs: 5000,
      reason: '待取消计时器',
      prompt: '不应触发'
    })
    expect(engine.getSession(s.id)?.activeTimers).toHaveLength(1)
    const stopped = engine.stopAllSessionWork(s.id)
    expect(stopped.activeTimers).toHaveLength(0)

    await kernel.dispose()
  })

  it('resolves Enter / Shift+Enter / Ctrl+Enter and protects IME composition', () => {
    expect(
      resolveComposerEnterAction({
        event: { key: 'Enter', isComposing: true },
        isBusy: false,
        defaultBusyMode: 'queue'
      })
    ).toEqual({ type: 'none' })

    expect(
      resolveComposerEnterAction({
        event: { key: 'Enter', keyCode: 229 },
        isBusy: false,
        defaultBusyMode: 'queue'
      })
    ).toEqual({ type: 'none' })

    expect(
      resolveComposerEnterAction({
        event: { key: 'Enter', shiftKey: true },
        isBusy: false,
        defaultBusyMode: 'queue'
      })
    ).toEqual({ type: 'none' })

    expect(
      resolveComposerEnterAction({
        event: { key: 'Enter' },
        isBusy: false,
        defaultBusyMode: 'queue'
      })
    ).toEqual({ type: 'send', effectiveBusyMode: 'normal' })

    expect(
      resolveComposerEnterAction({
        event: { key: 'Enter' },
        isBusy: true,
        defaultBusyMode: 'queue'
      })
    ).toEqual({ type: 'send', effectiveBusyMode: 'queue' })

    expect(
      resolveComposerEnterAction({
        event: { key: 'Enter', ctrlKey: true },
        isBusy: true,
        defaultBusyMode: 'queue'
      })
    ).toEqual({ type: 'send', effectiveBusyMode: 'steer' })

    expect(
      resolveComposerEnterAction({
        event: { key: 'Enter', ctrlKey: true },
        isBusy: true,
        defaultBusyMode: 'steer'
      })
    ).toEqual({ type: 'send', effectiveBusyMode: 'queue' })
  })
})
