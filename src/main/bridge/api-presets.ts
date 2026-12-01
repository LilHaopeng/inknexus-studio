import type { ApiProviderConfig, ApiProviderPreset, ReasoningLevel } from '@shared/types'
import { AppDataStore } from '../storage/appdata-store'

export const API_PROVIDER_PRESETS: ApiProviderPreset[] = [
  {
    id: 'api-doubao',
    name: '火山方舟 · 豆包',
    vendor: '字节跳动',
    baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
    protocol: 'openai-compatible',
    defaultModels: ['doubao-seed-2.1-pro', 'doubao-seed-2.1-turbo', 'doubao-seed-2.1-lite'],
    defaultSupportedReasoning: ['off', 'low', 'medium', 'high'],
    requiresEndpointId: true,
    thinkingSupport: 'effort',
    docHint: '填入火山方舟 API Key；支持 Doubao Seed 2.1 Pro / Turbo / Lite（thinking + reasoning_effort），亦可填入 Endpoint ID (ep-...)'
  },
  {
    id: 'api-deepseek',
    name: 'DeepSeek 官方',
    vendor: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    protocol: 'deepseek',
    defaultModels: ['deepseek-flash', 'deepseek-pro', 'deepseek-reasoner', 'deepseek-chat'],
    defaultSupportedReasoning: ['off', 'low', 'medium', 'high'],
    thinkingSupport: 'model-switch',
    docHint: '支持 DeepSeek-Flash (V4.1-Flash 1M) / DeepSeek-Pro 与经典 deepseek-chat / deepseek-reasoner 思考切换'
  },
  {
    id: 'api-openai',
    name: 'OpenAI',
    vendor: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    protocol: 'openai',
    defaultModels: ['gpt-6.2-sol', 'gpt-6.2-astra', 'gpt-6.1-terra', 'gpt-5.6-sol'],
    defaultSupportedReasoning: ['off', 'low', 'medium', 'high', 'xhigh', 'max'],
    thinkingSupport: 'effort',
    docHint: '支持 GPT-6.2 Sol / Astra、GPT-6.1 Terra 与 reasoning_effort（none / low / medium / high / xhigh / max）6 档调节'
  },
  {
    id: 'api-anthropic',
    name: 'Anthropic Claude',
    vendor: 'Anthropic',
    baseUrl: 'https://api.anthropic.com/v1',
    protocol: 'anthropic',
    defaultModels: ['claude-sonnet-5-5', 'claude-opus-5-5', 'claude-haiku-5-5'],
    defaultSupportedReasoning: ['off', 'low', 'medium', 'high', 'max'],
    thinkingSupport: 'budget',
    docHint: '支持 Claude Sonnet 5.5 / Opus 5.5 / Haiku 5.5 Adaptive & Extended Thinking 按档位分配 thinkingBudget'
  },
  {
    id: 'api-google',
    name: 'Google Gemini API',
    vendor: 'Google',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    protocol: 'google',
    defaultModels: ['gemini-4-neon', 'gemini-4-carbon', 'gemini-4-argon', 'gemini-3.8-flash'],
    defaultSupportedReasoning: ['low', 'medium', 'high', 'xhigh'],
    modelReasoningMap: {
      'gemini-4-neon': ['low', 'medium', 'high', 'xhigh'],
      'gemini-4-carbon': ['low', 'medium', 'high'],
      'gemini-4-argon': ['low', 'medium', 'high'],
      'gemini-3.8-flash': ['low', 'medium', 'high']
    },
    thinkingSupport: 'effort',
    docHint: '支持 Gemini 4 Neon (4档) / Carbon / Argon / 3.8 Flash (3档) 思考深度控制与自定义代理 Base URL'
  },
  {
    id: 'api-qwen',
    name: '阿里百炼 · 通义千问',
    vendor: '阿里云',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    protocol: 'openai-compatible',
    defaultModels: ['qwen4-max', 'qwen3.7-plus', 'qwen-plus'],
    defaultSupportedReasoning: ['off', 'low', 'medium', 'high', 'max'],
    thinkingSupport: 'budget',
    docHint: 'OpenAI 兼容端点，支持 Qwen4-Max / Qwen3.7-Plus（enable_thinking + thinking_budget）'
  },
  {
    id: 'api-kimi',
    name: '月之暗面 · Kimi',
    vendor: 'Moonshot AI',
    baseUrl: 'https://api.moonshot.cn/v1',
    protocol: 'openai-compatible',
    defaultModels: ['kimi-k3.1-pro', 'kimi-k3', 'kimi-k2.5'],
    defaultSupportedReasoning: ['off', 'low', 'medium', 'high'],
    thinkingSupport: 'effort',
    docHint: 'Kimi K3.1 Pro / K3 支持 1M 超长上下文与深度思考（thinking + reasoning_effort）'
  },
  {
    id: 'api-zhipu',
    name: '智谱 GLM',
    vendor: '智谱 AI',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    protocol: 'openai-compatible',
    defaultModels: ['glm-5.4', 'glm-5.3', 'glm-4.5'],
    defaultSupportedReasoning: ['low', 'high', 'max'],
    modelReasoningMap: {
      'glm-5.4': ['low', 'high', 'max'],
      'glm-5.3': ['low', 'high', 'max'],
      'glm-4.5': ['off', 'low', 'medium', 'high']
    },
    thinkingSupport: 'effort',
    docHint: '支持 GLM-5.4 / GLM-5.3（强制开启思考，支持 low / high / max 3 档）与 GLM-4.5'
  },
  {
    id: 'api-minimax',
    name: 'MiniMax',
    vendor: 'MiniMax',
    baseUrl: 'https://api.minimax.chat/v1',
    protocol: 'openai-compatible',
    defaultModels: ['minimax-m3', 'minimax-m3.1-flash', 'minimax-m2.7'],
    defaultSupportedReasoning: ['off', 'high'],
    thinkingSupport: 'toggle',
    docHint: 'MiniMax M3 / M3.1-Flash 支持 1M 上下文、自适应 thinking 与中文短剧角色对白'
  },
  {
    id: 'api-spark',
    name: '讯飞星火 · 星辰 MaaS',
    vendor: '科大讯飞',
    baseUrl: 'https://maas-api.cn-huabei-1.xf-yun.com/v2',
    protocol: 'openai-compatible',
    defaultModels: ['spark-x2.6', 'spark-x2.6-4b', 'spark-x2.5', 'spark-x2.5-4b'],
    defaultSupportedReasoning: ['off', 'low', 'high'],
    modelReasoningMap: {
      'spark-x2.6': ['off', 'low', 'high'],
      'spark-x2.6-4b': ['off', 'low', 'high'],
      'spark-x2.5': ['off', 'high'],
      'spark-x2.5-4b': ['off', 'high']
    },
    thinkingSupport: 'effort',
    docHint:
      '填入讯飞星辰 MaaS 平台 API Key（通常以 ak- 开头）及控制台对应 Model ID（支持 Spark-X2.6 / Spark-X2.6-4B 三档推理 off / low / high 与 1M 上下文）；存量 v1 服务可将 Base URL 改为 /v1',
    docUrl:
      'https://maas.xfyun.cn/doc-viewer?url=https://maas.xfyun.cn/document/guide/1%E3%80%81%E5%BF%AB%E9%80%9F%E5%BC%80%E5%A7%8B/1.1%20API%E6%8E%A5%E5%85%A5.html'
  },
  {
    id: 'api-siliconflow',
    name: '硅基流动 SiliconFlow',
    vendor: 'SiliconFlow',
    baseUrl: 'https://api.siliconflow.cn/v1',
    protocol: 'openai-compatible',
    defaultModels: ['deepseek-ai/DeepSeek-V4', 'deepseek-ai/DeepSeek-R1', 'Qwen/Qwen3.7-Plus'],
    defaultSupportedReasoning: ['off', 'high'],
    thinkingSupport: 'toggle',
    docHint: '聚合主流国产大模型，支持 enable_thinking 开关与自定义模型列表'
  },
  {
    id: 'api-openrouter',
    name: 'OpenRouter',
    vendor: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    protocol: 'openai-compatible',
    defaultModels: ['anthropic/claude-sonnet-5.5', 'google/gemini-4-neon', 'openai/gpt-6.2-sol'],
    defaultSupportedReasoning: ['off', 'low', 'medium', 'high', 'xhigh'],
    thinkingSupport: 'effort',
    docHint: '单个 Key 路由全球多款前沿模型，支持统一 reasoning.effort 控制'
  },
  {
    id: 'api-ollama',
    name: '本地 Ollama',
    vendor: 'Local',
    baseUrl: 'http://localhost:11434/v1',
    protocol: 'openai-compatible',
    defaultModels: ['qwen3:14b', 'deepseek-r1:14b', 'gpt-oss:20b'],
    defaultSupportedReasoning: ['off', 'high'],
    thinkingSupport: 'toggle',
    docHint: '本机离线推理，API Key 填 ollama 即可'
  },
  {
    id: 'api-custom',
    name: '自定义 OpenAI 兼容端点',
    vendor: 'Custom',
    baseUrl: '',
    protocol: 'openai-compatible',
    defaultModels: ['custom-model'],
    defaultSupportedReasoning: ['off', 'low', 'medium', 'high'],
    thinkingSupport: 'effort',
    docHint: '适用于团队自建网关或第三方中转站，可在设置内自由修改模型名与思考强度档位'
  }
]

export class ApiPresetService {
  constructor(private readonly store: AppDataStore) {}

  listConfigs(): ApiProviderConfig[] {
    const saved = this.store.getApiSecrets()
    return API_PROVIDER_PRESETS.map((preset) => {
      const s = saved[preset.id]
      const customReasoning =
        s?.supportedReasoning && s.supportedReasoning.length > 0 ? s.supportedReasoning : undefined
      return {
        presetId: preset.id,
        name: preset.name,
        baseUrl: s?.baseUrl || preset.baseUrl,
        protocol: preset.protocol,
        models: s?.models?.length ? s.models : preset.defaultModels,
        defaultModels: preset.defaultModels,
        thinkingSupport: preset.thinkingSupport,
        supportedReasoning: customReasoning ?? preset.defaultSupportedReasoning,
        customSupportedReasoning: customReasoning,
        modelReasoningMap: preset.modelReasoningMap,
        endpointId: s?.endpointId,
        contextWindowTokens: s?.contextWindowTokens,
        docHint: preset.docHint,
        docUrl: preset.docUrl,
        enabled: Boolean(s?.enabled && (s?.apiKey || preset.id === 'api-ollama')),
        hasApiKey: Boolean(s?.apiKey)
      }
    })
  }

  saveConfig(
    presetId: string,
    patch: {
      apiKey?: string
      endpointId?: string
      baseUrl?: string
      models?: string[]
      supportedReasoning?: ReasoningLevel[] | null
      contextWindowTokens?: number | null
      enabled?: boolean
    }
  ): ApiProviderConfig[] {
    this.store.saveApiSecret(presetId, patch)
    return this.listConfigs()
  }

  exportTeamTemplate(): string {
    const list = this.listConfigs().map((c) => ({
      presetId: c.presetId,
      name: c.name,
      baseUrl: c.baseUrl,
      models: c.models,
      supportedReasoning: c.customSupportedReasoning,
      endpointId: c.endpointId,
      contextWindowTokens: c.contextWindowTokens,
      enabled: c.enabled
    }))
    return JSON.stringify({ version: 1, note: '已脱敏导出，不包含任何 API Key', providers: list }, null, 2)
  }

  importTeamTemplate(jsonText: string): ApiProviderConfig[] {
    const parsed = JSON.parse(jsonText) as {
      providers?: Array<{
        presetId: string
        baseUrl?: string
        models?: string[]
        supportedReasoning?: ReasoningLevel[] | null
        endpointId?: string
        contextWindowTokens?: number | null
      }>
    }
    for (const p of parsed.providers ?? []) {
      this.store.saveApiSecret(p.presetId, {
        baseUrl: p.baseUrl,
        models: p.models,
        supportedReasoning: p.supportedReasoning,
        endpointId: p.endpointId,
        contextWindowTokens: p.contextWindowTokens
      })
    }
    return this.listConfigs()
  }
}
