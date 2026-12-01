import type { ApiProviderPreset, ReasoningLevel } from './types'

export const REASONING_ORDER: ReasoningLevel[] = ['off', 'low', 'medium', 'high', 'xhigh', 'max']

export const REASONING_LABELS: Record<ReasoningLevel, string> = {
  off: '关闭',
  low: '轻度',
  medium: '标准',
  high: '深度',
  xhigh: '极深',
  max: '极限'
}

export const REASONING_SHORT_LABELS: Record<ReasoningLevel, string> = {
  off: 'Off',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'XHigh',
  max: 'Max'
}

export interface ModelFamily {
  baseId: string
  supportedLevels: ReasoningLevel[]
  rawVariants: Partial<Record<ReasoningLevel, string>>
}

const EFFORT_SUFFIX_RE = /^(.+?)-(off|low|medium|high|xhigh|thinking)$/i

export function parseModelEffortVariant(modelId: string): { baseId: string; effort?: ReasoningLevel } {
  const m = modelId.trim().match(EFFORT_SUFFIX_RE)
  if (!m) return { baseId: modelId.trim() }
  const suffix = m[2].toLowerCase()
  let effort: ReasoningLevel = 'medium'
  if (suffix === 'off') effort = 'off'
  else if (suffix === 'low') effort = 'low'
  else if (suffix === 'medium') effort = 'medium'
  else if (suffix === 'high' || suffix === 'thinking') effort = 'high'
  else if (suffix === 'xhigh') effort = 'xhigh'
  return { baseId: m[1], effort }
}

export function sortReasoningLevels(levels: ReasoningLevel[]): ReasoningLevel[] {
  const valid = new Set<ReasoningLevel>(REASONING_ORDER)
  const dedup = Array.from(new Set(levels.filter((l) => valid.has(l))))
  return dedup.sort((a, b) => REASONING_ORDER.indexOf(a) - REASONING_ORDER.indexOf(b))
}

export function inferDefaultReasoningLevels(
  backendId: string,
  modelId: string,
  presetThinkingSupport?: ApiProviderPreset['thinkingSupport']
): ReasoningLevel[] {
  const b = (backendId || '').toLowerCase()
  const base = parseModelEffortVariant(modelId || '').baseId.toLowerCase()
  const shortName = base.includes('/') ? base.split('/').pop() || base : base

  if (shortName.startsWith('gemini-pro-orchestrator')) return ['medium']
  if (shortName.startsWith('gemini-4-neon') || shortName.startsWith('gemini-4-hydrogen')) {
    return ['low', 'medium', 'high', 'xhigh']
  }
  if (
    shortName.startsWith('gemini-4-carbon') ||
    shortName.startsWith('gemini-4-argon') ||
    shortName.startsWith('gemini-3.8-flash')
  ) {
    return ['low', 'medium', 'high']
  }
  if (shortName.startsWith('gemini-2.5-pro')) return ['low', 'medium', 'high', 'max']
  if (shortName.startsWith('gemini-2.5-flash')) return ['off', 'low', 'medium', 'high']

  if (shortName.startsWith('gpt-oss-120b')) return ['medium']
  if (shortName.startsWith('gpt-6') || shortName.startsWith('gpt-5.6')) {
    return b.startsWith('codex')
      ? ['low', 'medium', 'high', 'xhigh', 'max']
      : ['off', 'low', 'medium', 'high', 'xhigh', 'max']
  }
  if (shortName.startsWith('gpt-5')) return ['off', 'low', 'medium', 'high']
  if (/^o[134]($|-)/.test(shortName)) return ['low', 'medium', 'high']
  if (shortName.startsWith('gpt-4o') || shortName.startsWith('gpt-4-turbo') || shortName.startsWith('gpt-3.5')) {
    return ['off']
  }

  if (shortName.startsWith('claude-opus-5') || shortName.startsWith('claude-sonnet-5')) {
    return b.startsWith('agy')
      ? ['low', 'medium', 'high']
      : ['off', 'low', 'medium', 'high', 'max']
  }
  if (
    shortName.startsWith('claude-haiku') ||
    shortName.startsWith('claude-sonnet-4') ||
    shortName.startsWith('claude-opus-4')
  ) {
    return ['off', 'low', 'medium', 'high', 'max']
  }

  if (shortName.startsWith('glm-5.3') || shortName.startsWith('glm-5.4')) {
    return ['low', 'high', 'max']
  }
  if (shortName.startsWith('glm-4.5') || shortName.startsWith('glm-5')) {
    return ['off', 'low', 'medium', 'high']
  }

  if (shortName === 'deepseek-chat') return ['off', 'high']
  if (
    shortName === 'deepseek-reasoner' ||
    shortName.startsWith('deepseek-r1') ||
    shortName === 'deepseek-pro' ||
    shortName === 'deepseek-v4-pro'
  ) {
    return ['low', 'medium', 'high']
  }
  if (shortName === 'deepseek-flash' || shortName.startsWith('deepseek-v4')) {
    return ['off', 'low', 'medium', 'high']
  }

  if (shortName.startsWith('doubao-seed')) return ['off', 'low', 'medium', 'high']
  if (
    shortName.startsWith('qwen4') ||
    shortName.startsWith('qwen3') ||
    shortName === 'qwen-max' ||
    shortName === 'qwen-plus'
  ) {
    return ['off', 'low', 'medium', 'high', 'max']
  }
  if (shortName.startsWith('kimi-k3') || shortName.startsWith('kimi-k2.5') || shortName.startsWith('kimi-k2')) {
    return ['off', 'low', 'medium', 'high']
  }
  if (shortName.startsWith('minimax-m3') || shortName.startsWith('minimax-m2') || shortName.startsWith('minimax-m1')) {
    return ['off', 'high']
  }
  if (shortName.startsWith('spark-x2.6')) return ['off', 'low', 'high']
  if (shortName.startsWith('spark-x2')) return ['off', 'high']
  if (shortName.startsWith('moonshot-v1') || shortName === 'minimax-text-01') return ['off']

  switch (presetThinkingSupport) {
    case 'none':
      return ['off']
    case 'toggle':
    case 'model-switch':
      return ['off', 'high']
    case 'effort':
      return ['off', 'low', 'medium', 'high', 'xhigh']
    case 'budget':
      return ['off', 'low', 'medium', 'high', 'max']
    default:
      return ['off', 'low', 'medium', 'high']
  }
}

export function clampReasoningLevel(level: ReasoningLevel, supportedLevels: ReasoningLevel[]): ReasoningLevel {
  if (supportedLevels.length === 0) return level
  if (supportedLevels.includes(level)) return level
  const targetIdx = REASONING_ORDER.indexOf(level)
  let best = supportedLevels[0]
  let bestDist = Infinity
  for (const cand of supportedLevels) {
    const d = Math.abs(REASONING_ORDER.indexOf(cand) - targetIdx)
    if (d < bestDist) {
      bestDist = d
      best = cand
    }
  }
  return best
}

/**
 * Steps down one supported reasoning tier lower than `current` for retry fallback,
 * returning `null` if `current` is already at or below the lowest supported level.
 */
export function stepDownReasoningLevel(
  current: ReasoningLevel,
  supportedLevels: ReasoningLevel[]
): ReasoningLevel | null {
  const ordered =
    supportedLevels.length > 0 ? sortReasoningLevels(supportedLevels) : [...REASONING_ORDER]
  const curRank = REASONING_ORDER.indexOf(current)
  for (let i = ordered.length - 1; i >= 0; i--) {
    const cand = ordered[i]
    if (REASONING_ORDER.indexOf(cand) < curRank) {
      return cand
    }
  }
  return null
}

export interface GroupModelsOptions {
  backendId?: string
  modelReasoningMap?: Record<string, ReasoningLevel[]>
  userOverrides?: Record<string, ReasoningLevel[]>
  presetThinkingSupport?: ApiProviderPreset['thinkingSupport']
  providerCustomReasoning?: ReasoningLevel[]
}

export function groupModelsByFamily(
  rawModels: string[],
  fallbackLevels?: ReasoningLevel[],
  options?: GroupModelsOptions
): ModelFamily[] {
  const fallback =
    fallbackLevels && fallbackLevels.length > 0
      ? sortReasoningLevels(fallbackLevels)
      : [...REASONING_ORDER]

  const map = new Map<string, { order: number; variants: Partial<Record<ReasoningLevel, string>>; unsuffixed: boolean }>()
  let idx = 0

  for (const raw of rawModels) {
    const clean = raw.trim()
    if (!clean) continue
    const parsed = parseModelEffortVariant(clean)
    let entry = map.get(parsed.baseId)
    if (!entry) {
      entry = { order: idx++, variants: {}, unsuffixed: false }
      map.set(parsed.baseId, entry)
    }
    if (parsed.effort) {
      entry.variants[parsed.effort] = clean
    } else {
      entry.unsuffixed = true
    }
  }

  return Array.from(map.entries())
    .sort((a, b) => a[1].order - b[1].order)
    .map(([baseId, data]) => {
      const detected = (Object.keys(data.variants) as ReasoningLevel[]).sort(
        (a, b) => REASONING_ORDER.indexOf(a) - REASONING_ORDER.indexOf(b)
      )
      const overrideKey = options?.backendId ? `${options.backendId}::${baseId}` : ''
      const userOverride = overrideKey ? options?.userOverrides?.[overrideKey] : undefined
      const mapped = options?.modelReasoningMap?.[baseId]
      const providerCustom = options?.providerCustomReasoning

      let supportedLevels: ReasoningLevel[]
      if (userOverride && userOverride.length > 0) {
        supportedLevels = sortReasoningLevels(userOverride)
      } else if (mapped && mapped.length > 0) {
        supportedLevels = sortReasoningLevels(mapped)
      } else if (detected.length > 0 && !data.unsuffixed) {
        supportedLevels = detected
      } else if (providerCustom && providerCustom.length > 0) {
        supportedLevels = sortReasoningLevels(providerCustom)
      } else if (options?.backendId) {
        supportedLevels = inferDefaultReasoningLevels(options.backendId, baseId, options.presetThinkingSupport)
      } else {
        supportedLevels = fallback
      }

      return {
        baseId,
        supportedLevels,
        rawVariants: data.variants
      }
    })
}

export function resolveExecutableModelId(
  rawModels: string[],
  selectedModel: string,
  reasoning: ReasoningLevel
): string {
  const { baseId } = parseModelEffortVariant(selectedModel || rawModels[0] || '')
  const families = groupModelsByFamily(rawModels)
  const family = families.find((f) => f.baseId === baseId) ?? families[0]
  if (!family) return selectedModel
  const variantKeys = Object.keys(family.rawVariants) as ReasoningLevel[]
  if (variantKeys.length === 0) {
    return family.baseId
  }
  const best = clampReasoningLevel(reasoning, variantKeys)
  return family.rawVariants[best] ?? family.baseId
}

const KNOWN_MODEL_DISPLAY_NAMES: Record<string, string> = {
  'deepseek-v4.1-flash': 'DeepSeek-V4.1-Flash',
  'deepseek-flash': 'DeepSeek-Flash',
  'deepseek-pro': 'DeepSeek-Pro',
  'deepseek-v4-pro': 'DeepSeek-V4-Pro',
  'deepseek-chat': 'DeepSeek-Chat',
  'deepseek-reasoner': 'DeepSeek-Reasoner',
  'deepseek-r1': 'DeepSeek-R1',
  'deepseek-v3': 'DeepSeek-V3',
  'claude-sonnet-4-5': 'Claude Sonnet 4.5',
  'claude-sonnet-4.5': 'Claude Sonnet 4.5',
  'claude-opus-4-5': 'Claude Opus 4.5',
  'claude-opus-4.5': 'Claude Opus 4.5',
  'claude-opus-5-5': 'Claude Opus 5.5',
  'claude-sonnet-5-5': 'Claude Sonnet 5.5',
  'claude-haiku-5-5': 'Claude Haiku 5.5',
  'gemini-4-neon': 'Gemini 4 Neon',
  'gemini-4-carbon': 'Gemini 4 Carbon',
  'gemini-4-argon': 'Gemini 4 Argon',
  'gemini-4-hydrogen': 'Gemini 4 Hydrogen',
  'gemini-2.5-pro': 'Gemini 2.5 Pro',
  'gemini-2.5-flash': 'Gemini 2.5 Flash',
  'gemini-3.8-flash': 'Gemini 3.8 Flash',
  'gpt-6.2-sol': 'GPT-6.2-Sol',
  'gpt-6.2-astra': 'GPT-6.2-Astra',
  'gpt-6.1-terra': 'GPT-6.1 Terra',
  'gpt-6.1-sol': 'GPT-6.1-Sol',
  'gpt-6-astra': 'GPT-6-Astra',
  'gpt-6-sol': 'GPT-6-Sol',
  'gpt-6-luna': 'GPT-6-Luna',
  'gpt-5.6-sol': 'GPT-5.6-Sol',
  'gpt-5.6-terra': 'GPT-5.6-Terra',
  'gpt-5.6-luna': 'GPT-5.6-Luna',
  'gpt-5-codex': 'GPT-5 Codex',
  'gpt-5-mini': 'GPT-5 Mini',
  'gpt-5': 'GPT-5',
  'gpt-5.2': 'GPT-5.2',
  'gpt-5.2-codex': 'GPT-5.2 Codex',
  o3: 'o3',
  'doubao-seed-2.1-pro': 'Doubao Seed 2.1 Pro',
  'doubao-seed-2.1-turbo': 'Doubao Seed 2.1 Turbo',
  'doubao-seed-2.1-lite': 'Doubao Seed 2.1 Lite',
  'qwen4-max': 'Qwen4-Max',
  'qwen3.7-plus': 'Qwen3.7-Plus',
  'qwen-max': 'Qwen-Max',
  'qwen-plus': 'Qwen-Plus',
  'glm-5.4': 'GLM-5.4',
  'glm-5.3': 'GLM-5.3',
  'glm-4.5': 'GLM-4.5',
  'glm-4.5-air': 'GLM-4.5-Air',
  'kimi-k3.1-pro': 'Kimi K3.1 Pro',
  'kimi-k3': 'Kimi K3',
  'kimi-k2.5': 'Kimi K2.5',
  'kimi-k2-0711-preview': 'Kimi K2',
  'kimi-k2': 'Kimi K2',
  'minimax-m3': 'MiniMax-M3',
  'minimax-m3.1-flash': 'MiniMax-M3.1-Flash',
  'minimax-m2.7': 'MiniMax-M2.7',
  'minimax-m1': 'MiniMax-M1',
  'spark-x2.5': 'Spark-X2.5',
  'spark-x2.6': 'Spark-X2.6',
  'spark-x2.6-4b': 'Spark-X2.6-4B',
  'spark-x2.5-4b': 'Spark-X2.5-4B',
  auto: 'Auto',
  fast: 'Fast'
}

const TOKEN_CASE_MAP: Record<string, string> = {
  gpt: 'GPT',
  glm: 'GLM',
  qwen: 'Qwen',
  deepseek: 'DeepSeek',
  claude: 'Claude',
  gemini: 'Gemini',
  kimi: 'Kimi',
  minimax: 'MiniMax',
  doubao: 'Doubao',
  spark: 'Spark'
}

export function formatModelDisplayName(rawModelId: string, labelMap?: Record<string, string>): string {
  const trimmed = (rawModelId || '').trim()
  if (!trimmed) return '未选择模型'

  const { baseId } = parseModelEffortVariant(trimmed)
  const explicit = labelMap?.[baseId] || labelMap?.[trimmed]
  if (explicit && explicit.trim()) {
    return explicit.replace(/\s*\((?:Off|Low|Medium|High|XHigh|Max)\)\s*$/i, '').trim()
  }

  const withoutNamespace = baseId.includes('/') ? baseId.split('/').pop() || baseId : baseId
  const exact = KNOWN_MODEL_DISPLAY_NAMES[withoutNamespace.toLowerCase()]
  if (exact) return exact

  // Keep version tags / colon tags intact while prettifying tokens
  return withoutNamespace
    .split('-')
    .map((part) => {
      const lower = part.toLowerCase()
      if (TOKEN_CASE_MAP[lower]) return TOKEN_CASE_MAP[lower]
      if (/^(v\d|r\d|k\d|\d|m\d)/i.test(part)) return part.toUpperCase()
      if (/^[a-z]+$/.test(part)) return part.charAt(0).toUpperCase() + part.slice(1)
      return part
    })
    .join(' ')
    .replace(/\bDeepSeek\s+V/gi, 'DeepSeek-V')
    .replace(/\bDeepSeek\s+(R\d+|Chat|Reasoner)\b/gi, 'DeepSeek-$1')
    .replace(/\bQwen\s+(Max|Plus)\b/gi, 'Qwen-$1')
    .replace(/\bGLM\s+(\d)/gi, 'GLM-$1')
}

const BACKEND_SHORT_NAMES: Record<string, string> = {
  'dsh-cli': 'DSH',
  'agy-cli': 'AGY',
  'codex-cli': 'Codex',
  'claude-cli': 'Claude Code',
  'gemini-cli': 'Gemini CLI',
  'workbuddy-cn-cli': 'WorkBuddy',
  'workbuddy-intl-cli': 'WorkBuddy Intl',
  'qoder-cn-cli': 'Qoder',
  'qoder-cli': 'Qoder Intl',
  'api-deepseek': 'DeepSeek',
  'api-openai': 'OpenAI',
  'api-anthropic': 'Claude',
  'api-google': 'Gemini',
  'api-doubao': '豆包',
  'api-qwen': '通义千问',
  'api-kimi': 'Kimi',
  'api-zhipu': '智谱 GLM',
  'api-minimax': 'MiniMax',
  'api-spark': '讯飞星火',
  'api-siliconflow': '硅基流动',
  'api-openrouter': 'OpenRouter',
  'api-ollama': 'Ollama',
  'api-custom': '自定义 API'
}

export function formatBackendShortName(backendId: string, backendName?: string): string {
  const clean = (backendId || '').trim()
  if (BACKEND_SHORT_NAMES[clean]) return BACKEND_SHORT_NAMES[clean]
  if (backendName && backendName.trim()) return backendName.trim()
  return clean || '未连接'
}
