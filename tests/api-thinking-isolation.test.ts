import fs from 'fs'
import os from 'os'
import path from 'path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  ApiAgentRunner,
  createReasoningCompatibleFetch
} from '../src/main/bridge/api-agent-adapter'
import { TokenMeterService } from '../src/main/harness/token-meter-plugin'
import { AppDataStore, ensureContentsStructure } from '../src/main/storage/appdata-store'
import { ProjectManager } from '../src/main/workspace/project-manager'

const tempDirs: string[] = []

function createApiFixture(fetchImpl: typeof fetch) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'inknexus-api-think-'))
  tempDirs.push(base)
  const appDataDir = path.join(base, 'appdata')
  const workspaceRoot = path.join(base, 'Contents')
  ensureContentsStructure(workspaceRoot)

  const store = new AppDataStore({ rootDir: appDataDir })
  store.saveConfig({ workspaceRoot })
  const projectManager = new ProjectManager(store)
  const tokenMeter = new TokenMeterService()
  const runner = new ApiAgentRunner(store, projectManager, tokenMeter, fetchImpl)

  return { store, runner, workspaceRoot }
}

function makeSseResponse(chunks: string[]): Response {
  const encoder = new TextEncoder()
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk))
      }
      controller.close()
    }
  })
  return new Response(stream, {
    status: 200,
    headers: { 'content-type': 'text/event-stream; charset=utf-8' }
  })
}

function sseLine(payload: unknown): string {
  return `data: ${JSON.stringify(payload)}\n\n`
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('API Reasoning & Thinking Isolation', () => {
  it('routes DeepSeek Flash reasoning_content strictly into thinkingText and never leaks <think> into public chat text', async () => {
    const capturedBodies: Array<Record<string, unknown>> = []
    const mockFetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      capturedBodies.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>)
      return makeSseResponse([
        sseLine({
          id: 'ds_1',
          object: 'chat.completion.chunk',
          created: 1700000000,
          model: 'deepseek-flash',
          choices: [{ index: 0, delta: { role: 'assistant', reasoning_content: '先拆解悬念切入点，' }, finish_reason: null }]
        }),
        sseLine({
          id: 'ds_1',
          object: 'chat.completion.chunk',
          created: 1700000000,
          model: 'deepseek-flash',
          choices: [{ index: 0, delta: { reasoning_content: '再对比三层反转张力。' }, finish_reason: null }]
        }),
        sseLine({
          id: 'ds_1',
          object: 'chat.completion.chunk',
          created: 1700000000,
          model: 'deepseek-flash',
          choices: [{ index: 0, delta: { content: '先给你五个“一句话就能钩住人”的方向。' }, finish_reason: null }]
        }),
        sseLine({
          id: 'ds_1',
          object: 'chat.completion.chunk',
          created: 1700000000,
          model: 'deepseek-flash',
          choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
          usage: { prompt_tokens: 120, completion_tokens: 45, total_tokens: 165 }
        }),
        'data: [DONE]\n\n'
      ])
    }) as typeof fetch

    const { store, runner, workspaceRoot } = createApiFixture(mockFetch)
    store.saveApiSecret('api-deepseek', { apiKey: 'test-deepseek-fixture-key', enabled: true })

    const thinkingEvents: string[] = []
    const textEvents: string[] = []

    const res = await runner.run({
      requestId: 'req_ds_flash',
      selection: { backendId: 'api-deepseek', model: 'deepseek-flash', reasoning: 'high' },
      systemPrompt: '你是小说合作主编。',
      userPrompt: '给我几个悬念切入点。',
      pureDialogue: true,
      projectRoot: workspaceRoot,
      permissionMode: 'diff-review',
      onEvent: (ev) => {
        if (ev.type === 'thinking_delta') thinkingEvents.push(ev.delta)
        if (ev.type === 'text_delta') textEvents.push(ev.delta)
      }
    })

    expect(capturedBodies[0]?.thinking).toEqual({ type: 'enabled' })
    expect(capturedBodies[0]?.reasoning_effort).toBe('high')
    expect(res.thinkingText).toBe('先拆解悬念切入点，再对比三层反转张力。')
    expect(thinkingEvents.join('')).toBe('先拆解悬念切入点，再对比三层反转张力。')
    expect(res.fullText).toBe('先给你五个“一句话就能钩住人”的方向。')
    expect(textEvents.join('')).toBe('先给你五个“一句话就能钩住人”的方向。')
    expect(res.fullText).not.toContain('<think')
    expect(textEvents.join('')).not.toContain('悬念切入点')
  })

  it('isolates inline <think> and <thinking> tags split across DeepSeek stream chunks', async () => {
    const mockFetch = (async () =>
      makeSseResponse([
        sseLine({
          id: 'ds_2',
          object: 'chat.completion.chunk',
          created: 1700000001,
          model: 'deepseek-reasoner',
          choices: [{ index: 0, delta: { role: 'assistant', content: '<th' }, finish_reason: null }]
        }),
        sseLine({
          id: 'ds_2',
          object: 'chat.completion.chunk',
          created: 1700000001,
          model: 'deepseek-reasoner',
          choices: [{ index: 0, delta: { content: 'ink>一轮思考：避开老套重生。</th' }, finish_reason: null }]
        }),
        sseLine({
          id: 'ds_2',
          object: 'chat.completion.chunk',
          created: 1700000001,
          model: 'deepseek-reasoner',
          choices: [{ index: 0, delta: { content: 'ink>\n\n<thinking>二轮校验节奏。</thinking>\n\n' }, finish_reason: null }]
        }),
        sseLine({
          id: 'ds_2',
          object: 'chat.completion.chunk',
          created: 1700000001,
          model: 'deepseek-reasoner',
          choices: [{ index: 0, delta: { content: '推荐三个冷峻悬疑书名。' }, finish_reason: null }]
        }),
        sseLine({
          id: 'ds_2',
          object: 'chat.completion.chunk',
          created: 1700000001,
          model: 'deepseek-reasoner',
          choices: [{ index: 0, delta: {}, finish_reason: 'stop' }]
        }),
        'data: [DONE]\n\n'
      ])) as typeof fetch

    const { store, runner, workspaceRoot } = createApiFixture(mockFetch)
    store.saveApiSecret('api-deepseek', { apiKey: 'test-deepseek-fixture-key', enabled: true })

    const thinkingEvents: string[] = []
    const textEvents: string[] = []

    const res = await runner.run({
      requestId: 'req_ds_inline',
      selection: { backendId: 'api-deepseek', model: 'deepseek-reasoner', reasoning: 'high' },
      systemPrompt: '你是小说合作主编。',
      userPrompt: '给几个书名。',
      pureDialogue: true,
      projectRoot: workspaceRoot,
      permissionMode: 'diff-review',
      onEvent: (ev) => {
        if (ev.type === 'thinking_delta') thinkingEvents.push(ev.delta)
        if (ev.type === 'text_delta') textEvents.push(ev.delta)
      }
    })

    expect(res.thinkingText).toContain('一轮思考：避开老套重生。')
    expect(res.thinkingText).toContain('二轮校验节奏。')
    expect(thinkingEvents.join('')).toContain('一轮思考：避开老套重生。')
    expect(res.fullText).toBe('推荐三个冷峻悬疑书名。')
    expect(textEvents.join('')).toBe('推荐三个冷峻悬疑书名。')
  })

  it('isolates reasoning_content and inline <thought> tags on OpenAI protocol endpoints', async () => {
    const mockFetch = (async () =>
      makeSseResponse([
        sseLine({
          id: 'oa_1',
          object: 'chat.completion.chunk',
          created: 1700000002,
          model: 'gpt-6.2-sol',
          choices: [{ index: 0, delta: { role: 'assistant', reasoning_content: '中转站推理前置思考。' }, finish_reason: null }]
        }),
        sseLine({
          id: 'oa_1',
          object: 'chat.completion.chunk',
          created: 1700000002,
          model: 'gpt-6.2-sol',
          choices: [{ index: 0, delta: { content: '<thought>补充人物对照。</thought>\n\n已整理完成。' }, finish_reason: null }]
        }),
        sseLine({
          id: 'oa_1',
          object: 'chat.completion.chunk',
          created: 1700000002,
          model: 'gpt-6.2-sol',
          choices: [{ index: 0, delta: {}, finish_reason: 'stop' }]
        }),
        'data: [DONE]\n\n'
      ])) as typeof fetch

    const { store, runner, workspaceRoot } = createApiFixture(mockFetch)
    store.saveApiSecret('api-openai', { apiKey: 'test-openai-fixture-key', enabled: true })

    const textEvents: string[] = []
    const res = await runner.run({
      requestId: 'req_oa',
      selection: { backendId: 'api-openai', model: 'gpt-6.2-sol', reasoning: 'high' },
      systemPrompt: '你是小说合作主编。',
      userPrompt: '继续。',
      pureDialogue: true,
      projectRoot: workspaceRoot,
      permissionMode: 'diff-review',
      onEvent: (ev) => {
        if (ev.type === 'text_delta') textEvents.push(ev.delta)
      }
    })

    expect(res.thinkingText).toContain('中转站推理前置思考。')
    expect(res.thinkingText).toContain('补充人物对照。')
    expect(res.fullText).toBe('已整理完成。')
    expect(textEvents.join('')).toBe('已整理完成。')
  })

  it('closes </think> on unterminated SSE trailing lines and normalizes reasoning_details', async () => {
    const wrapped = createReasoningCompatibleFetch(async () =>
      makeSseResponse([
        `data: ${JSON.stringify({
          id: 'rd_1',
          object: 'chat.completion.chunk',
          choices: [{ index: 0, delta: { reasoning_details: [{ type: 'reasoning.text', text: '细节思考' }] }, finish_reason: null }]
        })}`
      ])
    )

    const response = await wrapped('https://api.example.com/v1/chat/completions')
    const rawSse = await response.text()
    expect(rawSse).toContain('<think>细节思考')
    expect(rawSse).toContain('</think>')
    expect(rawSse).not.toContain('reasoning_details')
  })
})
