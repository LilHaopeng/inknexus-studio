import { parseModelEffortVariant } from './model-families'
import type {
  AgentBackendInfo,
  AgentBridgePaths,
  AgentSelection,
  ApiProviderConfig,
  AppConfig
} from './types'

/**
 * Selects the best default engine when launching or switching machines:
 * 1) User's saved defaultAgentId (if available and NOT known to need login)
 * 2) First locally authenticated CLI backend
 * 3) First configured & enabled API provider
 * 4) Any available CLI with unknown auth state (desktop profile fallback)
 * 5) Remaining available CLI (even if needs-login, so user can trigger login prompt cleanly)
 */
export function selectPreferredBackend(params: {
  locals: AgentBackendInfo[]
  readyApis: ApiProviderConfig[]
  config: Pick<AppConfig, 'defaultAgentId' | 'defaultModel' | 'defaultReasoning' | 'cliContextWindows'>
}): AgentSelection | null {
  const { locals, readyApis, config } = params
  const reasoning = config.defaultReasoning ?? 'high'
  const availableLocals = locals.filter((a) => a.status === 'available')
  const activeApis = readyApis.filter((a) => a.hasApiKey && a.enabled)

  const buildLocalSelection = (local: AgentBackendInfo): AgentSelection => {
    const firstModel = parseModelEffortVariant(local.models[0] || '').baseId
    const validSaved =
      config.defaultAgentId === local.id &&
      config.defaultModel &&
      local.models.some((m) => parseModelEffortVariant(m).baseId === config.defaultModel)
    return {
      backendId: local.id,
      model: validSaved ? config.defaultModel : firstModel,
      reasoning,
      contextWindowOverride: config.cliContextWindows?.[local.id]
    }
  }

  const buildApiSelection = (api: ApiProviderConfig): AgentSelection => {
    const validSaved =
      config.defaultAgentId === api.presetId &&
      config.defaultModel &&
      api.models.includes(config.defaultModel)
    return {
      backendId: api.presetId,
      model: validSaved ? config.defaultModel : api.models[0] || '',
      reasoning,
      contextWindowOverride: config.cliContextWindows?.[api.presetId]
    }
  }

  // 1. Saved preference (if healthy)
  if (config.defaultAgentId) {
    const savedLocal = availableLocals.find((a) => a.id === config.defaultAgentId)
    if (savedLocal && savedLocal.authState !== 'needs-login') {
      return buildLocalSelection(savedLocal)
    }
    const savedApi = activeApis.find((a) => a.presetId === config.defaultAgentId)
    if (savedApi) {
      return buildApiSelection(savedApi)
    }
  }

  // 2. Authenticated local CLIs first
  const authenticatedLocal = availableLocals.find((a) => a.authState === 'authenticated')
  if (authenticatedLocal) {
    return buildLocalSelection(authenticatedLocal)
  }

  // 3. Enabled API providers
  if (activeApis[0]) {
    return buildApiSelection(activeApis[0])
  }

  // 4. Unknown auth state local CLIs (may work via OS session/proxy)
  const unknownLocal = availableLocals.find((a) => a.authState !== 'needs-login')
  if (unknownLocal) {
    return buildLocalSelection(unknownLocal)
  }

  // 5. Fallback to remaining installed CLI or saved needs-login CLI
  if (availableLocals[0]) {
    return buildLocalSelection(availableLocals[0])
  }

  return null
}

/**
 * Returns true if the current machine has at least one ready-to-chat engine
 * (either an authenticated local CLI or a configured API provider with key).
 */
export function hasReadyEngine(
  locals: AgentBackendInfo[],
  apis: ApiProviderConfig[]
): boolean {
  const hasAuthedLocal = locals.some(
    (a) => a.status === 'available' && a.authState === 'authenticated'
  )
  const hasApi = apis.some((a) => a.enabled && a.hasApiKey)
  return hasAuthedLocal || hasApi
}

export function getAuthStateBadgeMeta(backend: AgentBackendInfo): {
  label: string
  tone: 'success' | 'warning' | 'info' | 'muted'
} {
  if (backend.status !== 'available') {
    return { label: '未安装', tone: 'muted' }
  }
  if (backend.authState === 'authenticated') {
    return { label: '已登录可用', tone: 'success' }
  }
  if (backend.authState === 'needs-login') {
    return { label: '需先登录', tone: 'warning' }
  }
  return { label: '待验证', tone: 'info' }
}

export function shouldAutoOpenOnboarding(params: {
  onboardingCompleted?: boolean
  isSmoke?: boolean
}): boolean {
  return !params.onboardingCompleted && !params.isSmoke
}

export function groupLocalAgentsForOnboarding(agents: AgentBackendInfo[]): {
  authenticated: AgentBackendInfo[]
  needsLogin: AgentBackendInfo[]
  unknown: AgentBackendInfo[]
  notInstalled: AgentBackendInfo[]
} {
  const authenticated: AgentBackendInfo[] = []
  const needsLogin: AgentBackendInfo[] = []
  const unknown: AgentBackendInfo[] = []
  const notInstalled: AgentBackendInfo[] = []

  for (const agent of agents) {
    if (agent.status !== 'available') {
      notInstalled.push(agent)
    } else if (agent.authState === 'authenticated') {
      authenticated.push(agent)
    } else if (agent.authState === 'needs-login') {
      needsLogin.push(agent)
    } else {
      unknown.push(agent)
    }
  }

  return { authenticated, needsLogin, unknown, notInstalled }
}

export function buildAgentBridgeRepairPrompt(bridgePaths?: Partial<AgentBridgePaths> | null): string {
  const autoConfigPath = bridgePaths?.autoConfigPath || 'AGENT_AUTO_CONFIG.md'
  const readmePath = bridgePaths?.readmePath || 'AGENT_BRIDGE_README.md'
  const cfgPath = bridgePaths?.configPath || '%APPDATA%\\InkNexusStudio\\custom-agents.json'
  return [
    `请帮我将你（以及本机安装的 CLI / API 模型供应商）自动探测并配置接入到「墨枢 InkNexus Studio」：`,
    `1. 请优先完整阅读自动化配置手册：${autoConfigPath}（以及补充桥接说明：${readmePath}）；`,
    `2. 请实测本机可用 CLI 的真实可执行文件路径、登录状态、环境变量与最新模型 ID 列表，同时扫描并校验你或本机环境变量中可用的 API Key 与 Base URL；`,
    `3. 请严格按手册规范写入或更新配置文件：${cfgPath}（支持同时写入 agents 本地 CLI 与 apiProviders / apiKeyEnv 供应商配置，软件会在加载时自动加密密钥并清除明文）；`,
    `4. 完成后告知我，我会在软件内点击「重新探测本机 CLI」或刷新 API 列表立即生效。`
  ].join('\n')
}

export function getDefaultLoginCommandLabel(backendId: string): string | undefined {
  switch (backendId) {
    case 'agy-cli':
      return 'agy login'
    case 'qoder-cn-cli':
      return 'qoderclicn /login'
    case 'qoder-cli':
      return 'qodercli /login'
    case 'codex-cli':
      return 'codex login'
    case 'claude-cli':
      return 'claude /login'
    case 'dsh-cli':
      return 'dsh web (登录 DeepSeek 或填 API Key)'
    case 'workbuddy-cn-cli':
    case 'workbuddy-intl-cli':
      return '在交互终端执行 /login'
    case 'gemini-cli':
      return 'gemini (OAuth 登录或设 GEMINI_API_KEY)'
    default:
      return undefined
  }
}
