import type {
  AgentBackendInfo,
  AgentSelection,
  AgentTelemetrySnapshot,
  ApiProviderConfig
} from './types'
import type { ContextWindowPreset } from './context-window-types'

export type { ContextWindowPreset }

export const CONTEXT_WINDOW_PRESETS: Array<{ label: string; value: number }> = [
  { label: '自动', value: 0 },
  { label: '128k', value: 128_000 },
  { label: '200k', value: 200_000 },
  { label: '400k', value: 400_000 },
  { label: '1M', value: 1_000_000 }
]

export const WORKBUDDY_CONTEXT_PRESETS: Array<{ label: string; value: number }> = [
  { label: '自动', value: 0 },
  { label: '200k', value: 200_000 },
  { label: '400k', value: 400_000 },
  { label: '1M', value: 1_000_000 }
]

/**
 * Single source of truth for context-window resolution across all local CLI harnesses and API providers.
 * Explicit runtime telemetry or user overrides always win over inferred defaults.
 */
export function resolveContextWindow(
  backendId: string,
  model: string,
  customContextWindowTokens?: number
): number {
  if (
    typeof customContextWindowTokens === 'number' &&
    Number.isFinite(customContextWindowTokens) &&
    customContextWindowTokens > 0
  ) {
    return Math.round(customContextWindowTokens)
  }

  const b = (backendId || '').toLowerCase()
  const m = (model || '').toLowerCase()

  // Explicit model family rules first (because AGY hosts Gemini, Claude, and GPT-OSS models)
  if (m.includes('gpt-oss-120b')) {
    return 128_000
  }
  if (m.includes('gpt-4')) {
    return 128_000
  }
  if (m.includes('gemini') || m.includes('orchestrator')) {
    return 1_000_000
  }
  if (m.includes('claude')) {
    return 200_000
  }
  if (m.includes('gpt-6') || m.includes('gpt-5')) {
    return 400_000
  }
  if (m.startsWith('o1') || m.startsWith('o3') || m.startsWith('o4')) {
    return 200_000
  }
  if (m.includes('kimi-k3') || m.includes('minimax-m3')) {
    return 1_000_000
  }
  if (m.includes('kimi') || m.includes('minimax')) {
    return 200_000
  }
  if (m.includes('deepseek')) {
    if (m.includes('flash') || m.includes('v4.1')) {
      return 1_000_000
    }
    if (
      m.includes('v4') ||
      m.includes('v3.1') ||
      m.includes('v3.2') ||
      m.includes('pro')
    ) {
      return 128_000
    }
    if (m.includes('chat') || m.includes('coder') || m.includes('reasoner') || m.includes('r1')) {
      return 64_000
    }
    return 128_000
  }
  if (m.includes('spark-x2.6') || m.includes('qwen4') || m.includes('qwen3.7')) {
    return 1_000_000
  }
  if (m.includes('doubao-seed-2')) {
    return 256_000
  }
  if (m.includes('glm-5')) {
    return 200_000
  }
  if (m.includes('qwen') || m.includes('doubao') || m.includes('glm') || m.includes('spark')) {
    return 128_000
  }

  // Backend-level defaults when model ID is still empty or generic (e.g. "auto", "fast-model")
  if (b.startsWith('agy') || b.includes('gemini') || b.includes('google')) {
    return 1_000_000
  }
  if (b.startsWith('claude') || b.includes('anthropic') || b.includes('kimi') || b.includes('minimax')) {
    return 200_000
  }
  if (b.startsWith('codex') || b.includes('openai')) {
    return 400_000
  }
  if (b.startsWith('workbuddy')) {
    return 200_000
  }
  if (b.startsWith('dsh') || b.includes('deepseek')) {
    return 128_000
  }
  if (b.startsWith('qoder') || b.includes('spark')) {
    return 128_000
  }

  return 128_000
}

export function formatContextWindowShort(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) return '128k'
  if (tokens >= 1_000_000) {
    const val = tokens / 1_000_000
    return Number.isInteger(val) ? `${val}M` : `${Number(val.toFixed(1))}M`
  }
  return `${Math.round(tokens / 1000)}k`
}

export function formatWorkBuddyAutocompactArg(tokens?: number): string {
  if (typeof tokens === 'number' && Number.isFinite(tokens) && tokens >= 100_000) {
    return String(Math.min(1_000_000, Math.round(tokens)))
  }
  return 'auto'
}

export interface ContextRingState {
  effectiveModel: string
  windowMax: number
  used: number
  ratio: number
  usedPct: number
  remainPct: number
  telemetryMatchesSelection: boolean
}

/**
 * Computes live Context Ring metrics ensuring user overrides and model changes
 * always reflect immediately instead of staying pinned to stale telemetry snapshots.
 */
export function computeContextRingState(params: {
  telemetry: AgentTelemetrySnapshot | null
  selection: AgentSelection
  cliContextWindows?: Record<string, number>
  apiContextWindowTokens?: number
  localBackendModels?: string[]
}): ContextRingState {
  const { telemetry, selection, cliContextWindows, apiContextWindowTokens, localBackendModels } = params
  const effectiveModel = selection.model || telemetry?.model || localBackendModels?.[0] || ''

  const rawOverride =
    selection.contextWindowOverride ||
    (selection.backendId ? cliContextWindows?.[selection.backendId] : undefined) ||
    apiContextWindowTokens
  const explicitOverride =
    typeof rawOverride === 'number' && Number.isFinite(rawOverride) && rawOverride > 0
      ? Math.round(rawOverride)
      : undefined

  const selBackend = (selection.backendId || '').toLowerCase()
  const telBackend = (telemetry?.backendId || '').toLowerCase()
  const backendMatches = !selBackend || !telBackend || selBackend === telBackend

  const selModel = (selection.model || '').toLowerCase()
  const telModel = (telemetry?.model || '').toLowerCase()
  const modelMatches =
    !selModel ||
    !telModel ||
    telModel === selModel ||
    telModel.startsWith(selModel) ||
    selModel.startsWith(telModel)

  const telemetryMatchesSelection = Boolean(telemetry && backendMatches && modelMatches)

  const windowMax = explicitOverride
    ? explicitOverride
    : telemetryMatchesSelection &&
        typeof telemetry?.contextWindowTokens === 'number' &&
        telemetry.contextWindowTokens > 0
      ? telemetry.contextWindowTokens
      : resolveContextWindow(selection.backendId, effectiveModel)

  const used = telemetryMatchesSelection ? Math.max(0, telemetry?.contextUsedTokens ?? 0) : 0
  const ratio = windowMax > 0 ? Math.max(0, Math.min(1, used / windowMax)) : 0
  const usedPct = Math.round(ratio * 100)
  const remainPct = Math.max(0, 100 - usedPct)

  return {
    effectiveModel,
    windowMax,
    used,
    ratio,
    usedPct,
    remainPct,
    telemetryMatchesSelection
  }
}

export function resolveLiveTelemetryOnSessionsReplace(params: {
  prevActiveId: string | null
  nextActiveId: string | null
  nextActiveTelemetry: AgentTelemetrySnapshot | null
  currentLive: AgentTelemetrySnapshot | null
}): AgentTelemetrySnapshot | null {
  if (params.nextActiveId === params.prevActiveId) {
    return params.nextActiveTelemetry ?? params.currentLive
  }
  return params.nextActiveTelemetry ?? null
}

export function shouldSyncTelemetryOnSessionUpsert(params: {
  activeSessionId: string | null
  upsertedSessionId: string
  upsertedTelemetry: AgentTelemetrySnapshot | null
  currentLive: AgentTelemetrySnapshot | null
}): boolean {
  if (params.activeSessionId !== params.upsertedSessionId) return false
  if (!params.upsertedTelemetry) return false
  return !params.currentLive || params.upsertedTelemetry.updatedAt >= params.currentLive.updatedAt
}

export function shouldAcceptStreamTelemetry(params: {
  eventSwarmSessionId?: string
  activeSessionId: string | null
  requestId: string
  telemetry: AgentTelemetrySnapshot
  exactRequestIds: Set<string>
}): boolean {
  if (
    params.eventSwarmSessionId &&
    params.activeSessionId &&
    params.eventSwarmSessionId !== params.activeSessionId
  ) {
    return false
  }
  if (!params.telemetry.isEstimated) {
    params.exactRequestIds.add(params.requestId)
    return true
  }
  return !params.exactRequestIds.has(params.requestId)
}

export function resolveRememberedSessionSelection(
  saved: AgentSelection | undefined,
  localAgents: AgentBackendInfo[],
  apiConfigs: ApiProviderConfig[],
  fallback: AgentSelection
): AgentSelection {
  if (!saved?.backendId || !saved?.model) return fallback
  if (localAgents.length === 0 && apiConfigs.length === 0) return { ...saved }
  const localReady = localAgents.some(
    (a) =>
      a.id === saved.backendId && (a.status === 'available' || a.status === 'configured')
  )
  const apiReady = apiConfigs.some(
    (c) => c.presetId === saved.backendId && c.enabled && c.hasApiKey
  )
  return localReady || apiReady ? { ...saved } : fallback
}
