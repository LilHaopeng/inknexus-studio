import fs from 'fs'
import { describe, expect, it } from 'vitest'
import {
  computeContextRingState,
  formatWorkBuddyAutocompactArg,
  resolveContextWindow,
  resolveLiveTelemetryOnSessionsReplace,
  shouldAcceptStreamTelemetry,
  shouldSyncTelemetryOnSessionUpsert
} from '../src/shared/context-window'
import {
  buildCliCommandArgs,
  extractEventPayloadFromJson,
  formatFriendlyCliError
} from '../src/main/bridge/cli-adapters'
import type { AgentBackendInfo } from '../src/shared/types'
import type { AgentExecutionRequest } from '../src/main/bridge/types'

const baseReq: AgentExecutionRequest = {
  requestId: 'req_1',
  selection: { backendId: 'agy-cli', model: 'gemini-4-neon-low', reasoning: 'high' },
  systemPrompt: 'System',
  userPrompt: 'Hello',
  projectRoot: 'C:\\Temp',
  permissionMode: 'diff-review',
  onEvent: () => {}
}

describe('Multi-harness Context Window Resolution & CLI Invocation Fixes', () => {
  it('infers accurate context windows across AGY, Claude, Codex, WorkBuddy, DSH and respects overrides', () => {
    expect(resolveContextWindow('agy-cli', 'gemini-4-neon-low')).toBe(1_000_000)
    expect(resolveContextWindow('agy-cli', '')).toBe(1_000_000)
    expect(resolveContextWindow('agy-cli', 'claude-opus-5-5-medium')).toBe(200_000)
    expect(resolveContextWindow('agy-cli', 'gpt-oss-120b-medium')).toBe(128_000)
    expect(resolveContextWindow('codex-cli', 'gpt-5-codex')).toBe(400_000)
    expect(resolveContextWindow('workbuddy-cn-cli', 'auto')).toBe(200_000)
    expect(resolveContextWindow('agy-cli', 'gemini-4-neon-low', 500_000)).toBe(500_000)
    expect(formatWorkBuddyAutocompactArg(400_000)).toBe('400000')
    expect(formatWorkBuddyAutocompactArg(undefined)).toBe('auto')
  })

  it('builds AGY CLI invocation without passing --output-format as -p prompt', () => {
    const agyBackend: AgentBackendInfo = {
      id: 'agy-cli',
      kind: 'acp',
      name: 'AGY',
      description: '',
      status: 'available',
      executablePath: 'C:\\Tools\\agy.exe',
      models: ['gemini-4-neon-low'],
      supportedReasoning: ['low', 'medium', 'high', 'max'],
      supportsStreamingThinking: true
    }

    const built = buildCliCommandArgs({
      backend: agyBackend,
      req: baseReq,
      combinedPrompt: '测试提示词',
      mappedNativeReasoning: 'high'
    })

    expect(built.promptDeliveredViaArg).toBe(true)
    expect(built.args[0]).toBe('--output-format')
    expect(built.args[1]).toBe('stream-json')
    expect(built.args).not.toContain('-p')
    expect(built.args.some((a) => a === '-p=测试提示词')).toBe(true)
  })

  it('passes --autocompact to WorkBuddy CLI when contextWindowOverride is set', () => {
    const wbBackend: AgentBackendInfo = {
      id: 'workbuddy-cn-cli',
      kind: 'cli',
      name: 'WorkBuddy',
      description: '',
      status: 'available',
      executablePath: 'C:\\WorkBuddy\\codebuddy-lite-wb.mjs',
      models: ['auto'],
      supportedReasoning: ['off', 'low', 'medium', 'high', 'max'],
      supportsStreamingThinking: true
    }

    const built = buildCliCommandArgs({
      backend: wbBackend,
      req: {
        ...baseReq,
        selection: {
          backendId: 'workbuddy-cn-cli',
          model: 'auto',
          reasoning: 'high',
          contextWindowOverride: 400_000
        }
      },
      combinedPrompt: '测试',
      mappedNativeReasoning: 'high'
    })

    expect(built.args).toContain('--autocompact')
    expect(built.args).toContain('400000')
  })

  it('parses real AGY stream-json deltas and exact usage telemetry', () => {
    const step = extractEventPayloadFromJson({
      event: 'step_update',
      step_update: {
        conversation_id: 'conv_123',
        text_delta: '你好世界',
        duration_seconds: 2.0,
        usage: {
          input_tokens: 17743,
          output_tokens: 40,
          cache_read_tokens: 12000,
          total_tokens: 17783
        }
      }
    })
    expect(step.sessionId).toBe('conv_123')
    expect(step.text).toBe('你好世界')
    expect(step.usage?.inputTokens).toBe(17743)
    expect(step.usage?.outputTokens).toBe(40)
    expect(step.usage?.cacheReadTokens).toBe(12000)
    expect(step.usage?.durationMs).toBe(2000)

    const resultEv = extractEventPayloadFromJson({
      event: 'result',
      result: {
        conversation_id: 'conv_123',
        response: '最终完整文本',
        usage: { input_tokens: 18000, output_tokens: 55 }
      }
    })
    expect(resultEv.finalResponse).toBe('最终完整文本')
    expect(resultEv.usage?.outputTokens).toBe(55)
  })

  it('recomputes context ring dynamically on user override and backend/model switches', () => {
    const agyTelemetry = {
      backendId: 'agy-cli',
      model: 'gemini-4-neon-low',
      contextUsedTokens: 100_000,
      contextWindowTokens: 1_000_000,
      contextUsageRatio: 0.1,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      inputTokens: 99_000,
      outputTokens: 1_000,
      tokensPerSecond: 42.5,
      isEstimated: false,
      sourceLabel: 'AGY 真实返回',
      updatedAt: Date.now()
    }

    // 1. User changes 上下文长度 from 1M to 400k -> windowMax & ratio update immediately
    const overridden = computeContextRingState({
      telemetry: agyTelemetry,
      selection: {
        backendId: 'agy-cli',
        model: 'gemini-4-neon-low',
        reasoning: 'high',
        contextWindowOverride: 400_000
      }
    })
    expect(overridden.windowMax).toBe(400_000)
    expect(overridden.used).toBe(100_000)
    expect(overridden.usedPct).toBe(25)
    expect(overridden.remainPct).toBe(75)

    // 2. Switching to a different model resets stale usage and picks up new model window
    const switchedModel = computeContextRingState({
      telemetry: agyTelemetry,
      selection: {
        backendId: 'agy-cli',
        model: 'claude-opus-5-5-medium',
        reasoning: 'high'
      }
    })
    expect(switchedModel.telemetryMatchesSelection).toBe(false)
    expect(switchedModel.windowMax).toBe(200_000)
    expect(switchedModel.used).toBe(0)
    expect(switchedModel.usedPct).toBe(0)

    // 3. Config-level cliContextWindows applies even when telemetry is null
    const fromConfigOnly = computeContextRingState({
      telemetry: null,
      selection: {
        backendId: 'workbuddy-cn-cli',
        model: 'auto',
        reasoning: 'high'
      },
      cliContextWindows: { 'workbuddy-cn-cli': 1_000_000 }
    })
    expect(fromConfigOnly.windowMax).toBe(1_000_000)

    // 4. Null telemetry (no session yet) immediately reacts to model switch & custom 512000 override
    const noSessGemini = computeContextRingState({
      telemetry: null,
      selection: { backendId: 'agy-cli', model: 'gemini-4-neon-high', reasoning: 'high' }
    })
    expect(noSessGemini.windowMax).toBe(1_000_000)

    const noSessClaude = computeContextRingState({
      telemetry: null,
      selection: { backendId: 'agy-cli', model: 'claude-sonnet-4-6', reasoning: 'high' }
    })
    expect(noSessClaude.windowMax).toBe(200_000)

    const noSessDeepseek = computeContextRingState({
      telemetry: null,
      selection: { backendId: 'agy-cli', model: 'deepseek', reasoning: 'high' }
    })
    expect(noSessDeepseek.windowMax).toBe(128_000)

    const noSessCustom512k = computeContextRingState({
      telemetry: null,
      selection: {
        backendId: 'agy-cli',
        model: 'gemini-4-neon-high',
        reasoning: 'high',
        contextWindowOverride: 512_000
      }
    })
    expect(noSessCustom512k.windowMax).toBe(512_000)
    expect(noSessCustom512k.used).toBe(0)

    // 5. Active session with gemini-4-neon-high telemetry resets used & recomputes window on claude-sonnet-4-6 / deepseek switch
    const switchToClaude = computeContextRingState({
      telemetry: { ...agyTelemetry, model: 'gemini-4-neon-high' },
      selection: { backendId: 'agy-cli', model: 'claude-sonnet-4-6', reasoning: 'high' }
    })
    expect(switchToClaude.telemetryMatchesSelection).toBe(false)
    expect(switchToClaude.windowMax).toBe(200_000)
    expect(switchToClaude.used).toBe(0)

    const switchToDeepseek = computeContextRingState({
      telemetry: { ...agyTelemetry, model: 'gemini-4-neon-high' },
      selection: { backendId: 'agy-cli', model: 'deepseek', reasoning: 'high' }
    })
    expect(switchToDeepseek.telemetryMatchesSelection).toBe(false)
    expect(switchToDeepseek.windowMax).toBe(128_000)
    expect(switchToDeepseek.used).toBe(0)
  })

  it('parses real captured agy.exe stream-json NDJSON lines into exact usage telemetry', () => {
    const realAgyLines = [
      '{"event":"init","conversation_id":"ea808a74-b73c-4edd-9aa9-4b53bafd8671","init":{"model":"gemini-4-neon-low","permission_mode":"request-review"}}',
      '{"event":"step_update","step_update":{"conversation_id":"ea808a74-b73c-4edd-9aa9-4b53bafd8671","step_index":0,"state":"DONE","step_type":"user_input"}}',
      '{"event":"step_update","step_update":{"conversation_id":"ea808a74-b73c-4edd-9aa9-4b53bafd8671","step_index":1,"state":"ACTIVE","step_type":"agent_response","text_delta":"OK"}}',
      '{"event":"step_update","step_update":{"conversation_id":"ea808a74-b73c-4edd-9aa9-4b53bafd8671","step_index":1,"state":"DONE","step_type":"agent_response","text_delta":"\\n","duration_seconds":3.0050425,"usage":{"input_tokens":17738,"output_tokens":17,"thinking_tokens":15,"cache_read_tokens":0,"total_tokens":17755}}}',
      '{"event":"result","result":{"conversation_id":"ea808a74-b73c-4edd-9aa9-4b53bafd8671","status":"SUCCESS","response":"OK\\n","duration_seconds":5.0640142,"num_turns":1,"usage":{"input_tokens":17738,"output_tokens":17,"thinking_tokens":15,"cache_read_tokens":0,"total_tokens":17755}}}'
    ]

    const parsed = realAgyLines.map((line) => extractEventPayloadFromJson(JSON.parse(line)))
    expect(parsed[0].model).toBe('gemini-4-neon-low')
    expect(parsed[0].sessionId).toBe('ea808a74-b73c-4edd-9aa9-4b53bafd8671')
    expect(parsed[2].text).toBe('OK')
    expect(parsed[3].usage?.inputTokens).toBe(17738)
    expect(parsed[3].usage?.outputTokens).toBe(17)
    expect(parsed[3].usage?.cacheReadTokens).toBe(0)
    expect(parsed[3].usage?.durationMs).toBeCloseTo(3005.0425, 2)
    expect(parsed[4].finalResponse).toBe('OK\n')
    expect(parsed[4].usage?.inputTokens).toBe(17738)
    expect(parsed[4].usage?.outputTokens).toBe(17)
    expect(parsed[4].usage?.durationMs).toBeCloseTo(5064.0142, 2)
  })

  it('guards against cross-session telemetry leakage and estimated overwrites over exact snapshots', () => {
    const telA = {
      backendId: 'agy-cli',
      model: 'gemini-4-neon-high',
      contextUsedTokens: 50_000,
      contextWindowTokens: 1_000_000,
      contextUsageRatio: 0.05,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      inputTokens: 48_000,
      outputTokens: 2_000,
      tokensPerSecond: 40,
      isEstimated: false,
      sourceLabel: 'AGY 真实返回',
      updatedAt: 2000
    }

    // Replacing sessions without sess_a clears stale liveTelemetry instead of keeping sess_a's telemetry
    expect(
      resolveLiveTelemetryOnSessionsReplace({
        prevActiveId: 'sess_a',
        nextActiveId: 'sess_b',
        nextActiveTelemetry: null,
        currentLive: telA
      })
    ).toBeNull()

    // Older session.telemetry must not overwrite newer liveTelemetry on the active session
    expect(
      shouldSyncTelemetryOnSessionUpsert({
        activeSessionId: 'sess_a',
        upsertedSessionId: 'sess_a',
        upsertedTelemetry: { ...telA, updatedAt: 2000 },
        currentLive: { ...telA, contextUsedTokens: 60_000, updatedAt: 3000 }
      })
    ).toBe(false)

    // Stream telemetry: reject events from a different swarmSessionId, and never let isEstimated:true overwrite isEstimated:false
    const exactIds = new Set<string>()
    expect(
      shouldAcceptStreamTelemetry({
        eventSwarmSessionId: 'sess_a',
        activeSessionId: 'sess_b',
        requestId: 'req_1',
        telemetry: telA,
        exactRequestIds: exactIds
      })
    ).toBe(false)

    expect(
      shouldAcceptStreamTelemetry({
        eventSwarmSessionId: 'sess_a',
        activeSessionId: 'sess_a',
        requestId: 'req_1',
        telemetry: telA,
        exactRequestIds: exactIds
      })
    ).toBe(true)

    expect(
      shouldAcceptStreamTelemetry({
        eventSwarmSessionId: 'sess_a',
        activeSessionId: 'sess_a',
        requestId: 'req_1',
        telemetry: { ...telA, isEstimated: true, contextUsedTokens: 1234 },
        exactRequestIds: exactIds
      })
    ).toBe(false)
  })

  it('builds compatible CLI args for Qoder, Claude, DSH, Codex, and WorkBuddy without breaking flags', () => {
    const qoder = buildCliCommandArgs({
      backend: {
        id: 'qoder-cn-cli',
        kind: 'cli',
        name: 'Qoder CN CLI',
        description: '',
        status: 'available',
        executablePath: 'C:\\npm\\qoderclicn.cmd',
        models: ['Auto'],
        supportedReasoning: ['off', 'low', 'medium', 'high'],
        supportsStreamingThinking: true
      },
      req: {
        ...baseReq,
        selection: {
          backendId: 'qoder-cn-cli',
          model: 'Auto',
          reasoning: 'medium',
          contextWindowOverride: 200_000
        }
      },
      combinedPrompt: 'Hello Qoder',
      mappedNativeReasoning: 'medium'
    })
    expect(qoder.args).toContain('--thinking')
    expect(qoder.args).toContain('adaptive')
    expect(qoder.args).not.toContain('enabled')
    expect(qoder.args).toContain('--reasoning-effort')
    expect(qoder.args).toContain('--context-window')
    expect(qoder.args).toContain('200000')

    const claude = buildCliCommandArgs({
      backend: {
        id: 'claude-cli',
        kind: 'cli',
        name: 'Claude Code CLI',
        description: '',
        status: 'available',
        executablePath: 'C:\\npm\\claude.cmd',
        models: ['default', 'sonnet'],
        supportedReasoning: ['off', 'low', 'medium', 'high'],
        supportsStreamingThinking: true
      },
      req: {
        ...baseReq,
        selection: { backendId: 'claude-cli', model: 'default', reasoning: 'high' }
      },
      combinedPrompt: 'Hello Claude',
      mappedNativeReasoning: 'high'
    })
    expect(claude.args).toContain('--verbose')
    expect(claude.args).toContain('--output-format')
    expect(claude.args).toContain('stream-json')
    expect(claude.args).not.toContain('--model')

    const dsh = buildCliCommandArgs({
      backend: {
        id: 'dsh-cli',
        kind: 'cli',
        name: 'DSH',
        description: '',
        status: 'available',
        executablePath: 'C:\\DSH\\dsh.cmd',
        models: ['deepseek-flash'],
        supportedReasoning: ['off', 'low', 'medium', 'high', 'max'],
        supportsStreamingThinking: true
      },
      req: {
        ...baseReq,
        selection: { backendId: 'dsh-cli', model: 'deepseek-flash', reasoning: 'high' }
      },
      combinedPrompt: 'Hello DSH',
      mappedNativeReasoning: 'high'
    })
    expect(dsh.args).toContain('--patch')
    expect(dsh.args).toContain('--approval-policy')
    expect(dsh.args).toContain('never')
    expect(dsh.tempFiles?.length).toBe(1)
    for (const f of dsh.tempFiles ?? []) {
      if (fs.existsSync(f)) fs.unlinkSync(f)
    }

    const workbuddyErr = extractEventPayloadFromJson({
      type: 'result',
      is_error: true,
      errors: ['Authentication required. Please use /login command to sign in to your account']
    })
    expect(workbuddyErr.error).toContain('Authentication required')
    expect(formatFriendlyCliError('workbuddy-cn-cli', workbuddyErr.error || '')).toContain('/login')

    const dshErr = extractEventPayloadFromJson({
      type: 'final',
      reason: { kind: 'error', error: { code: 'ACCOUNT_SIGN_IN_REQUIRED', message: 'Sign in to DeepSeek' } },
      text: ''
    })
    expect(dshErr.error).toContain('Sign in to DeepSeek')
    expect(formatFriendlyCliError('dsh-cli', dshErr.error || '')).toContain('DeepSeek')

    const codexErr = extractEventPayloadFromJson({
      type: 'turn.failed',
      error: { message: 'You’ve hit your usage limit.' }
    })
    expect(codexErr.error).toContain('usage limit')
    expect(formatFriendlyCliError('codex-cli', codexErr.error || '')).toContain('额度')

    const claudeNestedErr = extractEventPayloadFromJson({
      type: 'error',
      error: { type: 'authentication_error', message: 'Invalid API key · Fix external API key' }
    })
    expect(claudeNestedErr.error).toContain('Invalid API key')
    expect(formatFriendlyCliError('claude-cli', claudeNestedErr.error || '')).toContain('Claude Code CLI')

    expect(
      formatFriendlyCliError('claude-cli', 'API Error: Unable to connect to API (Connection error)')
    ).toContain('连接模型服务失败')
  })
})
