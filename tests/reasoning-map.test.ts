import { describe, expect, it } from 'vitest'
import { mapReasoningLevel } from '../src/main/bridge/reasoning-map'
import { createOpenAICompatibleBodyPatchFetch } from '../src/main/bridge/api-agent-adapter'
import { parseWorkBuddyHelpModels } from '../src/main/bridge/discovery'

describe('Reasoning mapping across local CLIs and preset APIs', () => {
  it('maps 6-level reasoning depths cleanly', () => {
    expect(mapReasoningLevel('agy-cli', 'xhigh').nativeValue).toBe('xhigh')
    expect(mapReasoningLevel('agy-cli', 'max').nativeValue).toBe('xhigh')
    expect(mapReasoningLevel('agy-cli', 'off').nativeValue).toBe('low')
    expect(mapReasoningLevel('codex-cli', 'xhigh').nativeValue).toBe('xhigh')
    expect(mapReasoningLevel('codex-cli', 'max').nativeValue).toBe('max')
    expect(mapReasoningLevel('qoder-cn-cli', 'off').nativeValue).toBe('disabled')
    expect(mapReasoningLevel('qoder-cn-cli', 'high').nativeValue).toBe('high')
    expect(mapReasoningLevel('workbuddy-cn-cli', 'off').nativeValue).toBe('minimal')
    expect(mapReasoningLevel('workbuddy-intl-cli', 'max').nativeValue).toBe('max')
    expect(mapReasoningLevel('api-deepseek', 'off').nativeValue).toBe('deepseek-chat')
    expect(mapReasoningLevel('api-deepseek', 'high').nativeValue).toBe('deepseek-reasoner')
    expect(mapReasoningLevel('api-deepseek', 'high', 'deepseek-flash').nativeValue).toEqual({
      thinking: { type: 'enabled' },
      reasoning_effort: 'high'
    })
    expect(mapReasoningLevel('api-zhipu', 'off', 'glm-5.4').nativeValue).toEqual({
      thinking: { type: 'enabled' },
      reasoning_effort: 'low'
    })
    expect(mapReasoningLevel('api-kimi', 'high', 'kimi-k3.1-pro').nativeValue).toEqual({
      thinking: { type: 'enabled' },
      reasoning_effort: 'high'
    })
    expect(mapReasoningLevel('api-anthropic', 'medium').nativeValue).toEqual({
      type: 'enabled',
      budgetTokens: 8192
    })
    expect(mapReasoningLevel('api-spark', 'low', 'spark-x2.6-4b').nativeValue).toEqual({
      enable_thinking: true,
      reasoning_effort: 'low'
    })
    expect(mapReasoningLevel('api-spark', 'high', 'spark-x2.6-4b').nativeValue).toEqual({
      enable_thinking: true,
      reasoning_effort: 'high'
    })
    expect(mapReasoningLevel('api-spark', 'off', 'spark-x2.6-4b').nativeValue).toEqual({
      enable_thinking: false
    })
  })

  it('injects extra_body thinking parameters into OpenAI-compatible POST payloads', async () => {
    let capturedBody = ''
    const mockFetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      capturedBody = String(init?.body ?? '')
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      })
    }) as typeof fetch

    const wrapped = createOpenAICompatibleBodyPatchFetch(
      { thinking: { type: 'enabled' }, reasoning_effort: 'high' },
      mockFetch
    )
    await wrapped('https://example.com/v1/chat/completions', {
      method: 'POST',
      body: JSON.stringify({ model: 'glm-5.4', messages: [{ role: 'user', content: 'hi' }] })
    })

    const parsed = JSON.parse(capturedBody) as Record<string, unknown>
    expect(parsed.model).toBe('glm-5.4')
    expect(parsed.thinking).toEqual({ type: 'enabled' })
    expect(parsed.reasoning_effort).toBe('high')
  })

  it('parses WorkBuddy supported models from CLI --help text', () => {
    const sample =
      '--model <model>   Model for the current session. Currently supported: (auto, glm-5v-turbo, glm-5.1, kimi-k2.5)'
    expect(parseWorkBuddyHelpModels(sample)).toEqual(['auto', 'glm-5v-turbo', 'glm-5.1', 'kimi-k2.5'])
  })
})
