import type { Context } from '@deepseek-ai/cordis'
import type { AgentTelemetrySnapshot } from '@shared/types'
import { resolveContextWindow } from '@shared/context-window'
import type { NovelCordisKernel } from './cordis-kernel'

export { resolveContextWindow }

declare module '@deepseek-ai/cordis' {
  interface Context {
    novelTokenMeter: TokenMeterService
  }
}

export interface ExactUsageInput {
  backendId: string
  model: string
  contextWindowTokens?: number
  promptTokens?: number
  completionTokens?: number
  inputTokens?: number
  outputTokens?: number
  cacheReadTokens?: number
  cacheWriteTokens?: number
  providerMetadata?: unknown
  durationMs?: number
  sessionId?: string
  sourceLabel?: string
}

export interface EstimatedUsageInput {
  backendId: string
  model: string
  contextWindowTokens?: number
  promptText?: string
  outputText?: string
  thinkingText?: string
  promptTokensEstimate?: number
  outputTokensEstimate?: number
  durationMs?: number
  sessionId?: string
  sourceLabel?: string
}

export interface StreamTelemetryTracker {
  onDelta: (delta: string, kind?: 'text' | 'thinking') => AgentTelemetrySnapshot
  getSnapshot: () => AgentTelemetrySnapshot
  finalizeExact: (params: {
    promptTokens?: number
    completionTokens?: number
    cacheReadTokens?: number
    cacheWriteTokens?: number
    providerMetadata?: unknown
    sourceLabel?: string
  }) => AgentTelemetrySnapshot
}

/**
 * Context window lookup re-exported from @shared/context-window.
 */

function countTokenChars(text: string): {
  cjk: number
  nonCjk: number
  hasNonWhitespace: boolean
} {
  let cjk = 0
  let nonCjk = 0
  let hasNonWhitespace = false

  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if (
      (code >= 0x4e00 && code <= 0x9fff) ||
      (code >= 0x3400 && code <= 0x4dbf) ||
      (code >= 0x3000 && code <= 0x303f) ||
      (code >= 0xff00 && code <= 0xffef)
    ) {
      cjk++
      hasNonWhitespace = true
    } else if (code > 32) {
      nonCjk++
      hasNonWhitespace = true
    }
  }
  return { cjk, nonCjk, hasNonWhitespace }
}

/**
 * Honest CJK + Latin heuristic token estimator for streaming/CLI backends without native usage reports.
 */
export function estimateCjkTokens(text: string): number {
  if (!text) return 0
  const { cjk, nonCjk, hasNonWhitespace } = countTokenChars(text)
  // CJK characters average ~0.75 tokens/char across modern BPE tokenizers; Latin/code ~0.28 tokens/char
  const estimated = Math.ceil(cjk * 0.75 + nonCjk * 0.28)
  return Math.max(estimated, hasNonWhitespace ? 1 : 0)
}

function readNumericField(obj: unknown, paths: string[][]): number {
  for (const keyPath of paths) {
    let cur: unknown = obj
    for (const key of keyPath) {
      if (!cur || typeof cur !== 'object') {
        cur = undefined
        break
      }
      cur = (cur as Record<string, unknown>)[key]
    }
    if (typeof cur === 'number' && Number.isFinite(cur) && cur >= 0) {
      return cur
    }
  }
  return 0
}

/**
 * Extract prompt-cache read/write token counts across DeepSeek, Anthropic, OpenAI, and Google provider metadata.
 */
export function extractCacheTokensFromMetadata(providerMetadata?: unknown): {
  cacheReadTokens: number
  cacheWriteTokens: number
} {
  if (!providerMetadata || typeof providerMetadata !== 'object') {
    return { cacheReadTokens: 0, cacheWriteTokens: 0 }
  }

  const cacheReadTokens = readNumericField(providerMetadata, [
    ['deepseek', 'promptCacheHitTokens'],
    ['deepseek', 'prompt_cache_hit_tokens'],
    ['deepseek', 'cachedTokens'],
    ['anthropic', 'cacheReadInputTokens'],
    ['anthropic', 'cache_read_input_tokens'],
    ['openai', 'cachedPromptTokens'],
    ['openai', 'cached_tokens'],
    ['openai', 'promptTokensDetails', 'cachedTokens'],
    ['openai', 'prompt_tokens_details', 'cached_tokens'],
    ['google', 'cachedContentTokenCount'],
    ['google', 'usageMetadata', 'cachedContentTokenCount'],
    ['cacheReadInputTokens'],
    ['cachedPromptTokens'],
    ['promptCacheHitTokens'],
    ['prompt_cache_hit_tokens']
  ])

  const cacheWriteTokens = readNumericField(providerMetadata, [
    ['anthropic', 'cacheCreationInputTokens'],
    ['anthropic', 'cache_creation_input_tokens'],
    ['deepseek', 'promptCacheMissTokens'],
    ['deepseek', 'prompt_cache_miss_tokens'],
    ['cacheCreationInputTokens'],
    ['cacheWriteTokens']
  ])

  return { cacheReadTokens, cacheWriteTokens }
}

function computeCacheHitRate(
  backendId: string,
  inputTokens: number,
  cacheReadTokens: number,
  cacheWriteTokens: number
): number | undefined {
  if (cacheReadTokens <= 0 && cacheWriteTokens <= 0) return undefined
  const isAnthropic = backendId.toLowerCase().includes('anthropic')
  // Anthropic's inputTokens excludes cached reads; DeepSeek/OpenAI/Google promptTokens usually includes them
  const totalInput =
    isAnthropic || cacheReadTokens > inputTokens
      ? inputTokens + cacheReadTokens + cacheWriteTokens
      : Math.max(inputTokens, cacheReadTokens)
  if (totalInput <= 0) return undefined
  const rate = Math.min(1, Math.max(0, cacheReadTokens / totalInput))
  return Number(rate.toFixed(4))
}

function computeTokensPerSecond(outputTokens: number, durationMs?: number): number {
  if (!durationMs || durationMs <= 0 || outputTokens <= 0) return 0
  const seconds = Math.max(durationMs / 1000, 0.05)
  return Number((outputTokens / seconds).toFixed(1))
}

export class TokenMeterService {
  private readonly kernel?: NovelCordisKernel
  private readonly ctx?: Context
  private readonly latestBySession = new Map<string, AgentTelemetrySnapshot>()

  constructor(options?: { kernel?: NovelCordisKernel; ctx?: Context }) {
    this.kernel = options?.kernel
    this.ctx = options?.ctx ?? options?.kernel?.ctx
  }

  getLatest(sessionId: string): AgentTelemetrySnapshot | null {
    return this.latestBySession.get(sessionId) ?? null
  }

  recordExactUsage(input: ExactUsageInput): AgentTelemetrySnapshot {
    const contextWindowTokens = resolveContextWindow(input.backendId, input.model, input.contextWindowTokens)
    const inputTokens = Math.max(0, Math.round(input.promptTokens ?? input.inputTokens ?? 0))
    const outputTokens = Math.max(0, Math.round(input.completionTokens ?? input.outputTokens ?? 0))
    const metaCache = extractCacheTokensFromMetadata(input.providerMetadata)
    const cacheReadTokens = Math.max(0, Math.round(input.cacheReadTokens ?? metaCache.cacheReadTokens))
    const cacheWriteTokens = Math.max(0, Math.round(input.cacheWriteTokens ?? metaCache.cacheWriteTokens))

    const contextUsedTokens = inputTokens + outputTokens
    const contextUsageRatio = Number(
      Math.min(1, contextWindowTokens > 0 ? contextUsedTokens / contextWindowTokens : 0).toFixed(4)
    )
    const cacheHitRate = computeCacheHitRate(input.backendId, inputTokens, cacheReadTokens, cacheWriteTokens)
    const tokensPerSecond = computeTokensPerSecond(outputTokens, input.durationMs)

    const snapshot: AgentTelemetrySnapshot = {
      backendId: input.backendId,
      model: input.model,
      contextUsedTokens,
      contextWindowTokens,
      contextUsageRatio,
      cacheReadTokens,
      cacheWriteTokens,
      inputTokens,
      outputTokens,
      cacheHitRate,
      tokensPerSecond,
      isEstimated: false,
      sourceLabel: input.sourceLabel || 'API 精确统计',
      updatedAt: Date.now()
    }

    if (input.sessionId) {
      this.publish(input.sessionId, snapshot)
    }
    return snapshot
  }

  recordEstimatedUsage(input: EstimatedUsageInput): AgentTelemetrySnapshot {
    const contextWindowTokens = resolveContextWindow(input.backendId, input.model, input.contextWindowTokens)
    const inputTokens = Math.max(
      0,
      input.promptTokensEstimate ?? estimateCjkTokens(input.promptText ?? '')
    )
    const outputTokens = Math.max(
      0,
      input.outputTokensEstimate ??
        estimateCjkTokens(`${input.thinkingText ?? ''}${input.outputText ?? ''}`)
    )
    const contextUsedTokens = inputTokens + outputTokens
    const contextUsageRatio = Number(
      Math.min(1, contextWindowTokens > 0 ? contextUsedTokens / contextWindowTokens : 0).toFixed(4)
    )
    const tokensPerSecond = computeTokensPerSecond(outputTokens, input.durationMs)

    const snapshot: AgentTelemetrySnapshot = {
      backendId: input.backendId,
      model: input.model,
      contextUsedTokens,
      contextWindowTokens,
      contextUsageRatio,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      inputTokens,
      outputTokens,
      cacheHitRate: undefined,
      tokensPerSecond,
      isEstimated: true,
      sourceLabel: input.sourceLabel || '实时流式估算（CJK 启发式）',
      updatedAt: Date.now()
    }

    if (input.sessionId) {
      this.publish(input.sessionId, snapshot)
    }
    return snapshot
  }

  createStreamTracker(params: {
    backendId: string
    model: string
    contextWindowTokens?: number
    promptText?: string
    sessionId?: string
    sourceLabel?: string
    now?: () => number
  }): StreamTelemetryTracker {
    const clock = params.now ?? (() => Date.now())
    const startedAt = clock()
    let firstTokenAt: number | null = null
    // Incremental O(delta.length) counters avoid O(N^2) re-scanning of long reasoning/prose buffers
    let outputCjk = 0
    let outputNonCjk = 0
    let hasNonWhitespaceOutput = false
    const promptTokensEstimate = estimateCjkTokens(params.promptText ?? '')
    const estimatedLabel = params.sourceLabel || '实时流式估算（CJK 启发式）'

    const buildEstimated = (): AgentTelemetrySnapshot => {
      const elapsedMs = firstTokenAt !== null ? Math.max(clock() - firstTokenAt, 50) : Math.max(clock() - startedAt, 50)
      const outputTokensEstimate = hasNonWhitespaceOutput
        ? Math.max(Math.ceil(outputCjk * 0.75 + outputNonCjk * 0.28), 1)
        : 0
      return this.recordEstimatedUsage({
        backendId: params.backendId,
        model: params.model,
        contextWindowTokens: params.contextWindowTokens,
        promptTokensEstimate,
        outputTokensEstimate,
        durationMs: elapsedMs,
        sessionId: params.sessionId,
        sourceLabel: estimatedLabel
      })
    }

    let lastSnapshot = buildEstimated()

    return {
      onDelta: (delta: string, _kind: 'text' | 'thinking' = 'text') => {
        if (firstTokenAt === null && delta.length > 0) {
          firstTokenAt = clock()
        }
        if (delta.length > 0) {
          const counts = countTokenChars(delta)
          outputCjk += counts.cjk
          outputNonCjk += counts.nonCjk
          if (counts.hasNonWhitespace) hasNonWhitespaceOutput = true
        }
        lastSnapshot = buildEstimated()
        return lastSnapshot
      },
      getSnapshot: () => lastSnapshot,
      finalizeExact: (exact) => {
        const elapsedMs = firstTokenAt !== null ? Math.max(clock() - firstTokenAt, 50) : Math.max(clock() - startedAt, 50)
        const hasExactNumbers =
          (typeof exact.promptTokens === 'number' && Number.isFinite(exact.promptTokens) && exact.promptTokens > 0) ||
          (typeof exact.completionTokens === 'number' && Number.isFinite(exact.completionTokens) && exact.completionTokens > 0)

        if (!hasExactNumbers) {
          lastSnapshot = buildEstimated()
          return lastSnapshot
        }

        lastSnapshot = this.recordExactUsage({
          backendId: params.backendId,
          model: params.model,
          contextWindowTokens: params.contextWindowTokens,
          promptTokens: exact.promptTokens,
          completionTokens: exact.completionTokens,
          cacheReadTokens: exact.cacheReadTokens,
          cacheWriteTokens: exact.cacheWriteTokens,
          providerMetadata: exact.providerMetadata,
          durationMs: elapsedMs,
          sessionId: params.sessionId,
          sourceLabel: exact.sourceLabel || 'API 精确统计'
        })
        return lastSnapshot
      }
    }
  }

  private publish(sessionId: string, snapshot: AgentTelemetrySnapshot): void {
    this.latestBySession.set(sessionId, snapshot)
    if (this.kernel) {
      this.kernel.emit('novel/telemetry', sessionId, snapshot)
    } else if (this.ctx) {
      this.ctx.emit('novel/telemetry', sessionId, snapshot)
    }
  }
}

export function registerTokenMeterPlugin(kernel: NovelCordisKernel): TokenMeterService {
  const meter = new TokenMeterService({ kernel })
  kernel.provideService('novelTokenMeter', meter)
  return meter
}
