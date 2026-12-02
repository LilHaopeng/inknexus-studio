import fs from 'fs'
import path from 'path'
import { extractReasoningMiddleware, streamText, tool, wrapLanguageModel, type CoreMessage, type LanguageModelV1 } from 'ai'
import { createOpenAI } from '@ai-sdk/openai'
import { createOpenAICompatible } from '@ai-sdk/openai-compatible'
import { createAnthropic } from '@ai-sdk/anthropic'
import { createGoogleGenerativeAI } from '@ai-sdk/google'
import { createDeepSeek } from '@ai-sdk/deepseek'
import { z } from 'zod'
import { StreamingThinkingTagParser } from '@shared/agent-markup-filter'
import type { ChatImageAttachment, ChatToolLogItem, DiffProposal, DiscoveredApiModel } from '@shared/types'
import { extractCacheTokensFromMetadata, TokenMeterService } from '../harness/token-meter-plugin'
import { AppDataStore } from '../storage/appdata-store'
import { ProjectManager } from '../workspace/project-manager'
import { API_PROVIDER_PRESETS } from './api-presets'
import { mapReasoningLevel } from './reasoning-map'
import { fetchWebpageSafe, searchWeb } from './web-search'
import type { AgentExecutionRequest, AgentExecutionResult } from './types'

const ANTHROPIC_EPHEMERAL_CACHE_CONTROL = {
  anthropic: {
    cacheControl: { type: 'ephemeral' }
  }
} as const

/**
 * Builds the Vercel AI SDK `streamText` prompt/messages payload optimized for Prompt Caching:
 * - When structured `historyMessages` are provided (or on `api-anthropic`), emits a standard
 *   multi-turn `messages[]` array (`system` -> stable append-only history -> latest `user` delta).
 * - On `api-anthropic`, attaches explicit `cacheControl: { type: 'ephemeral' }` breakpoints to
 *   the static `system` message and the final historical turn so Anthropic caches both the system
 *   prompt and the stable multi-turn conversation prefix.
 */
export function buildApiStreamPayload(
  req: Pick<
    AgentExecutionRequest,
    'selection' | 'systemPrompt' | 'userPrompt' | 'historyMessages' | 'deltaUserPrompt'
  >,
  validImages: ChatImageAttachment[] = [],
  readImageBuffer: (localPath: string) => Buffer = (p) => fs.readFileSync(p)
): { system?: string; prompt?: string; messages?: CoreMessage[] } {
  const isAnthropic = req.selection.backendId === 'api-anthropic'
  const history = (req.historyMessages ?? []).filter((m) => m.content.trim().length > 0)
  const hasHistory = history.length > 0
  const currentUserText =
    hasHistory && req.deltaUserPrompt !== undefined ? req.deltaUserPrompt : req.userPrompt

  const buildUserContent = (text: string): CoreMessage['content'] => {
    if (validImages.length === 0) return text
    return [
      { type: 'text' as const, text },
      ...validImages.map((img) => ({
        type: 'image' as const,
        image: readImageBuffer(img.localPath),
        mimeType: img.mediaType
      }))
    ]
  }

  if (hasHistory || isAnthropic) {
    const messages: CoreMessage[] = []
    if ((req.systemPrompt || '').trim()) {
      messages.push({
        role: 'system',
        content: req.systemPrompt,
        ...(isAnthropic ? { providerOptions: ANTHROPIC_EPHEMERAL_CACHE_CONTROL } : {})
      })
    }
    history.forEach((turn, idx) => {
      const isLastHistory = idx === history.length - 1
      messages.push({
        role: turn.role,
        content: turn.content,
        ...(isAnthropic && isLastHistory
          ? { providerOptions: ANTHROPIC_EPHEMERAL_CACHE_CONTROL }
          : {})
      })
    })
    messages.push({
      role: 'user',
      content: buildUserContent(currentUserText)
    } as CoreMessage)
    return { messages }
  }

  if (validImages.length > 0) {
    return {
      system: req.systemPrompt,
      messages: [
        {
          role: 'user',
          content: buildUserContent(req.userPrompt)
        } as CoreMessage
      ]
    }
  }

  return {
    system: req.systemPrompt,
    prompt: req.userPrompt
  }
}

/**
 * Wraps `fetch` for OpenAI-compatible endpoints so `delta.reasoning_content` /
 * `delta.reasoning` in SSE chunks is converted inline into `<think>...</think>`
 * inside `delta.content`, allowing AI SDK's `extractReasoningMiddleware` to
 * emit standard `reasoning` stream parts alongside `text-delta`.
 */
export function createReasoningCompatibleFetch(baseFetch: typeof fetch = fetch): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const response = await baseFetch(input, init)
    const contentType = (response.headers.get('content-type') || '').toLowerCase()
    if (!contentType.includes('text/event-stream') || !response.body) {
      return response
    }

    const reader = response.body.getReader()
    const decoder = new TextDecoder('utf-8')
    const encoder = new TextEncoder()
    let buffer = ''
    let inThinking = false

    const makeSseLine = (templateObj: Record<string, unknown>, contentChunk: string): string => {
      const cloned: Record<string, unknown> = {
        ...templateObj,
        choices: Array.isArray(templateObj.choices)
          ? templateObj.choices.map((c, idx) => {
              if (idx !== 0 || !c || typeof c !== 'object') return c
              const choice = c as Record<string, unknown>
              return {
                ...choice,
                finish_reason: null,
                delta: { content: contentChunk }
              }
            })
          : [{ index: 0, delta: { content: contentChunk }, finish_reason: null }]
      }
      return `data: ${JSON.stringify(cloned)}\n`
    }

    const transformDataLine = (line: string): string[] => {
      const trimmed = line.trim()
      if (!trimmed.startsWith('data:')) {
        return [line]
      }
      const payload = trimmed.slice(5).trim()
      if (!payload) return [line]
      if (payload === '[DONE]') {
        if (inThinking) {
          inThinking = false
          return [
            makeSseLine({ id: 'ink_think_close', object: 'chat.completion.chunk' }, '</think>'),
            line
          ]
        }
        return [line]
      }

      try {
        const parsed = JSON.parse(payload) as Record<string, unknown>
        const choices = Array.isArray(parsed.choices) ? parsed.choices : null
        const first = choices?.[0] as Record<string, unknown> | undefined
        const delta = (first?.delta as Record<string, unknown> | undefined) ?? undefined
        if (!delta || typeof delta !== 'object') {
          return [line]
        }

        const reasoningDetailsText = Array.isArray(delta.reasoning_details)
          ? delta.reasoning_details
              .map((item) =>
                item && typeof item === 'object' && typeof (item as { text?: unknown }).text === 'string'
                  ? (item as { text: string }).text
                  : ''
              )
              .join('')
          : ''
        const reasoningVal =
          typeof delta.reasoning_content === 'string'
            ? delta.reasoning_content
            : typeof delta.reasoning === 'string'
              ? delta.reasoning
              : reasoningDetailsText
        const textVal = typeof delta.content === 'string' ? delta.content : ''
        const hasFinish = first?.finish_reason !== undefined && first?.finish_reason !== null

        if (!reasoningVal && !inThinking) {
          return [line]
        }

        const nextDelta: Record<string, unknown> = { ...delta }
        delete nextDelta.reasoning_content
        delete nextDelta.reasoning
        if (reasoningDetailsText) {
          delete nextDelta.reasoning_details
        }

        let injectedContent = ''
        if (reasoningVal) {
          if (!inThinking) {
            inThinking = true
            injectedContent += '<think>'
          }
          injectedContent += reasoningVal
        }
        if (textVal.length > 0 || (hasFinish && inThinking)) {
          if (inThinking) {
            inThinking = false
            injectedContent += '</think>'
          }
          injectedContent += textVal
        }

        if (injectedContent) {
          nextDelta.content = injectedContent
        } else if (reasoningVal === '' && textVal === '') {
          // Keep metadata/usage chunks intact
        }

        const nextParsed: Record<string, unknown> = {
          ...parsed,
          choices: choices!.map((c, idx) =>
            idx === 0 && c && typeof c === 'object' ? { ...(c as Record<string, unknown>), delta: nextDelta } : c
          )
        }
        return [`data: ${JSON.stringify(nextParsed)}`]
      } catch {
        return [line]
      }
    }

    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        let abortedBySignal = false
        const onAbort = () => {
          abortedBySignal = true
          void reader.cancel(init?.signal?.reason).catch(() => {})
          try {
            controller.error(init?.signal?.reason ?? new DOMException('Aborted', 'AbortError'))
          } catch {
            // controller already closed/errored
          }
        }
        if (init?.signal) {
          if (init.signal.aborted) {
            onAbort()
            reader.releaseLock()
            return
          }
          init.signal.addEventListener('abort', onAbort, { once: true })
        }
        try {
          while (!abortedBySignal) {
            if (init?.signal?.aborted) {
              abortedBySignal = true
              await reader.cancel(init.signal.reason).catch(() => {})
              break
            }
            const { value, done } = await reader.read()
            if (done || abortedBySignal) break
            buffer += decoder.decode(value, { stream: true })
            const lines = buffer.split('\n')
            buffer = lines.pop() ?? ''
            const outLines: string[] = []
            for (const rawLine of lines) {
              const stripped = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine
              const transformed = transformDataLine(stripped)
              for (const t of transformed) {
                outLines.push(t + '\n')
              }
            }
            if (outLines.length > 0) {
              controller.enqueue(encoder.encode(outLines.join('')))
            }
          }
          if (!abortedBySignal) {
            buffer += decoder.decode()
            if (buffer.length > 0) {
              const transformed = transformDataLine(buffer.replace(/\r$/, ''))
              controller.enqueue(encoder.encode(transformed.join('\n') + '\n'))
            }
            if (inThinking) {
              inThinking = false
              controller.enqueue(
                encoder.encode(
                  makeSseLine({ id: 'ink_think_close', object: 'chat.completion.chunk' }, '</think>') + '\n'
                )
              )
            }
            controller.close()
          }
        } catch (err) {
          if (!abortedBySignal) {
            controller.error(err)
          }
        } finally {
          init?.signal?.removeEventListener('abort', onAbort)
          reader.releaseLock()
        }
      },
      async cancel(reason) {
        await reader.cancel(reason).catch(() => {})
      }
    })

    const headers = new Headers(response.headers)
    headers.delete('content-length')
    return new Response(stream, {
      status: response.status,
      statusText: response.statusText,
      headers
    })
  }) as typeof fetch
}

export function createOpenAICompatibleBodyPatchFetch(
  extraBody?: Record<string, unknown>,
  baseFetch: typeof fetch = fetch
): typeof fetch {
  const sseFetch = createReasoningCompatibleFetch(baseFetch)
  if (!extraBody || Object.keys(extraBody).length === 0) {
    return sseFetch
  }
  return (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const method = (init?.method || 'GET').toUpperCase()
    if (method === 'POST' && typeof init?.body === 'string') {
      try {
        const parsed = JSON.parse(init.body) as Record<string, unknown>
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          const merged: Record<string, unknown> = { ...extraBody, ...parsed }
          // Ensure extraBody keys apply without clobbering core chat payload keys
          for (const [k, v] of Object.entries(extraBody)) {
            if (k === 'model' || k === 'messages' || k === 'stream') continue
            merged[k] = v
          }
          return sseFetch(input, { ...init, body: JSON.stringify(merged) })
        }
      } catch {
        // Fall through to unmodified request body
      }
    }
    return sseFetch(input, init)
  }) as typeof fetch
}

export class ApiAgentRunner {
  private readonly tokenMeter: TokenMeterService

  constructor(
    private readonly store: AppDataStore,
    private readonly projectManager: ProjectManager,
    tokenMeter?: TokenMeterService,
    private readonly fetchImpl: typeof fetch = fetch
  ) {
    this.tokenMeter = tokenMeter ?? new TokenMeterService()
  }

  private buildModel(
    backendId: string,
    requestedModel: string,
    extraBody?: Record<string, unknown>
  ): {
    model: LanguageModelV1
    providerOptions?: Record<string, unknown>
    resolvedModelId: string
  } {
    const preset = API_PROVIDER_PRESETS.find((p) => p.id === backendId)
    if (!preset) throw new Error(`未知 API 供应商：${backendId}`)

    const secrets = this.store.getApiSecrets()[backendId]
    const apiKey = secrets?.apiKey || (backendId === 'api-ollama' ? 'ollama' : '')
    if (!apiKey) {
      throw new Error(`请先在「设置 → API 供应商」中为 ${preset.name} 填写 API Key`)
    }

    const baseUrl = secrets?.baseUrl || preset.baseUrl
    const ep = secrets?.endpointId?.trim()
    const cleanReq = (requestedModel || '').trim()
    const modelId =
      backendId === 'api-doubao' && ep && (!cleanReq || cleanReq === 'default' || cleanReq === ep)
        ? ep
        : cleanReq || preset.defaultModels[0]

    const wrapModel = (raw: LanguageModelV1): LanguageModelV1 =>
      wrapLanguageModel({
        model: raw,
        middleware: extractReasoningMiddleware({ tagName: 'think' })
      })
    const customFetchOpt = this.fetchImpl !== fetch ? { fetch: this.fetchImpl } : {}

    if (preset.protocol === 'anthropic') {
      const anthropic = createAnthropic({ apiKey, baseURL: baseUrl || undefined, ...customFetchOpt })
      return { model: wrapModel(anthropic(modelId)), resolvedModelId: modelId }
    }
    if (preset.protocol === 'google') {
      const google = createGoogleGenerativeAI({ apiKey, baseURL: baseUrl || undefined, ...customFetchOpt })
      return { model: wrapModel(google(modelId)), resolvedModelId: modelId }
    }
    if (preset.protocol === 'deepseek') {
      const deepseek = createDeepSeek({
        apiKey,
        baseURL: baseUrl || undefined,
        fetch: createOpenAICompatibleBodyPatchFetch(extraBody, this.fetchImpl)
      })
      return { model: wrapModel(deepseek(modelId)), resolvedModelId: modelId }
    }
    if (preset.protocol === 'openai') {
      const openai = createOpenAI({
        apiKey,
        baseURL: baseUrl || undefined,
        fetch: createReasoningCompatibleFetch(this.fetchImpl)
      })
      return { model: wrapModel(openai(modelId)), resolvedModelId: modelId }
    }

    const compatible = createOpenAICompatible({
      name: preset.id,
      apiKey,
      baseURL: baseUrl,
      fetch: createOpenAICompatibleBodyPatchFetch(extraBody, this.fetchImpl)
    })
    return { model: wrapModel(compatible(modelId)), resolvedModelId: modelId }
  }

  async fetchAvailableModels(
    presetId: string,
    fetchFn: typeof fetch = fetch
  ): Promise<{ ok: boolean; models: DiscoveredApiModel[]; message?: string }> {
    const preset = API_PROVIDER_PRESETS.find((p) => p.id === presetId)
    if (!preset) {
      return { ok: false, models: [], message: `未知 API 供应商：${presetId}` }
    }
    const secrets = this.store.getApiSecrets()[presetId]
    const apiKey = secrets?.apiKey || (presetId === 'api-ollama' ? 'ollama' : '')
    const baseUrl = (secrets?.baseUrl || preset.baseUrl || '').replace(/\/+$/, '')
    if (!baseUrl) {
      return { ok: false, models: [], message: '未配置 Base URL，无法自动拉取模型列表' }
    }
    if (!apiKey) {
      return { ok: false, models: [], message: '未填写 API Key，无法自动拉取模型列表' }
    }

    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 8000)
    try {
      let url = `${baseUrl}/models`
      const headers: Record<string, string> = { Accept: 'application/json' }
      if (preset.protocol === 'anthropic') {
        headers['x-api-key'] = apiKey
        headers['anthropic-version'] = '2023-06-01'
      } else if (preset.protocol === 'google') {
        const sep = url.includes('?') ? '&' : '?'
        url = `${url}${sep}key=${encodeURIComponent(apiKey)}`
      } else {
        headers.Authorization = `Bearer ${apiKey}`
      }

      const resp = await fetchFn(url, { method: 'GET', headers, signal: controller.signal })
      if (!resp.ok) {
        return { ok: false, models: [], message: `模型列表接口返回 HTTP ${resp.status}` }
      }
      const payload = (await resp.json()) as {
        data?: Array<{
          id?: string
          name?: string
          display_name?: string
          context_length?: number
          context_window?: number
        }>
        models?: Array<{
          name?: string
          id?: string
          displayName?: string
          inputTokenLimit?: number
        }>
      }

      const rawList: DiscoveredApiModel[] = []
      const seen = new Set<string>()

      for (const item of payload.data ?? []) {
        const id = (item.id || item.name || '').trim()
        if (!id || seen.has(id)) continue
        seen.add(id)
        const ctx = item.context_window ?? item.context_length
        rawList.push({
          id,
          label: item.display_name || undefined,
          contextWindow: typeof ctx === 'number' && ctx > 0 ? ctx : undefined
        })
      }

      for (const item of payload.models ?? []) {
        const rawName = (item.id || item.name || '').trim()
        const id = rawName.startsWith('models/') ? rawName.slice('models/'.length) : rawName
        if (!id || seen.has(id)) continue
        seen.add(id)
        rawList.push({
          id,
          label: item.displayName || undefined,
          contextWindow:
            typeof item.inputTokenLimit === 'number' && item.inputTokenLimit > 0
              ? item.inputTokenLimit
              : undefined
        })
      }

      return {
        ok: rawList.length > 0,
        models: rawList.slice(0, 60),
        message: rawList.length > 0 ? `已拉取 ${rawList.length} 个可用模型` : '接口未返回模型列表，可手动添加'
      }
    } catch (err) {
      return {
        ok: false,
        models: [],
        message: `拉取模型列表失败：${err instanceof Error ? err.message : String(err)}`
      }
    } finally {
      clearTimeout(timer)
    }
  }

  async testPreset(
    presetId: string,
    modelId?: string
  ): Promise<{ ok: boolean; message: string; discoveredModels?: DiscoveredApiModel[] }> {
    try {
      const { model, resolvedModelId } = this.buildModel(presetId, modelId || '')
      const result = await streamText({
        model,
        prompt: '请只回复“OK”两个字母。',
        maxTokens: 16
      })
      let out = ''
      for await (const part of result.textStream) {
        out += part
      }
      const fetched = await this.fetchAvailableModels(presetId).catch(() => ({
        ok: false,
        models: [] as DiscoveredApiModel[]
      }))
      const discovered = fetched.ok && fetched.models.length > 0 ? fetched.models : undefined
      return {
        ok: true,
        message: `连接成功（${resolvedModelId}）：${out.trim().slice(0, 40) || 'OK'}${
          discovered ? `（并识别到 ${discovered.length} 个模型）` : ''
        }`,
        ...(discovered ? { discoveredModels: discovered } : {})
      }
    } catch (err) {
      return { ok: false, message: err instanceof Error ? err.message : String(err) }
    }
  }

  async run(req: AgentExecutionRequest): Promise<AgentExecutionResult> {
    const startedAt = Date.now()
    const mapped = mapReasoningLevel(req.selection.backendId, req.selection.reasoning, req.selection.model)
    const effectiveModel =
      req.selection.backendId === 'api-deepseek' && typeof mapped.nativeValue === 'string'
        ? mapped.nativeValue
        : req.selection.model

    const extraBody =
      mapped.nativeValue && typeof mapped.nativeValue === 'object' && !Array.isArray(mapped.nativeValue)
        ? (mapped.nativeValue as Record<string, unknown>)
        : undefined
    const { model, resolvedModelId } = this.buildModel(req.selection.backendId, effectiveModel, extraBody)
    if (mapped.mappedNote) {
      req.onEvent({ requestId: req.requestId, type: 'status', status: mapped.mappedNote })
    }

    const toolLogs: ChatToolLogItem[] = []
    let toolSeq = 0

    const recordToolStart = (toolName: string, detail: string, statusText: string): string => {
      toolSeq += 1
      const toolCallId = `api_tool_${startedAt}_${toolSeq}`
      toolLogs.push({
        id: toolCallId,
        toolName,
        detail,
        status: 'running',
        startedAt: Date.now()
      })
      req.onEvent({ requestId: req.requestId, type: 'status', status: statusText })
      req.onEvent({
        requestId: req.requestId,
        type: 'tool_call',
        toolCallId,
        toolName,
        argsPreview: detail
      })
      return toolCallId
    }

    const recordToolEnd = (
      toolCallId: string,
      toolName: string,
      summary: string,
      isError = false
    ) => {
      const now = Date.now()
      const entry = toolLogs.find((t) => t.id === toolCallId)
      if (entry) {
        entry.status = isError ? 'error' : 'done'
        entry.finishedAt = now
        if (summary && !entry.detail) entry.detail = summary
      }
      req.onEvent({
        requestId: req.requestId,
        type: 'tool_result',
        toolCallId,
        toolName,
        summary,
        isError
      })
    }

    const toolMap: NonNullable<Parameters<typeof streamText>[0]['tools']> = {}

    if (!req.pureDialogue && req.projectRoot && fs.existsSync(req.projectRoot)) {
      toolMap.list_project_files = tool({
        description: '列出当前作品目录（或指定子目录）下的文件结构与各文件字数',
        parameters: z.object({
          subDir: z.string().optional().describe('可选，相对于作品根目录的子目录（如 正文、剧本、规划、设定、大纲）')
        }),
        execute: async ({ subDir }) => {
          const scopeLabel = subDir?.trim() || '作品目录'
          const cid = recordToolStart('list_project_files', scopeLabel, `正在查阅 ${scopeLabel}…`)
          try {
            const targetRoot = subDir?.trim()
              ? this.projectManager.assertInsideProject(req.projectRoot, subDir.trim())
              : req.projectRoot
            if (!fs.existsSync(targetRoot)) {
              const msg = `目录不存在：${scopeLabel}`
              recordToolEnd(cid, 'list_project_files', msg, true)
              return msg
            }
            const tree = this.projectManager.listAssets(req.projectRoot)
            const normPrefix = subDir?.trim()
              ? `${subDir.trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')}/`
              : ''
            const flat: string[] = []
            const walk = (nodes: typeof tree) => {
              for (const n of nodes) {
                if (n.isDirectory && n.children) {
                  walk(n.children)
                } else if (!n.isDirectory) {
                  const normRel = n.relPath.replace(/\\/g, '/')
                  if (normPrefix && !normRel.startsWith(normPrefix)) continue
                  const wc = typeof n.wordCount === 'number' && n.wordCount > 0 ? `（约 ${n.wordCount} 字）` : ''
                  flat.push(`${normRel}${wc}`)
                }
              }
            }
            walk(tree)
            recordToolEnd(cid, 'list_project_files', `共 ${flat.length} 个文件`)
            return flat.slice(0, 120)
          } catch (err) {
            const msg = `列出目录失败：${err instanceof Error ? err.message : String(err)}`
            recordToolEnd(cid, 'list_project_files', msg, true)
            return msg
          }
        }
      })

      toolMap.read_project_file = tool({
        description: '读取当前作品目录内指定相对路径的设定、大纲、规划或章节 Markdown 文本（支持分段翻页）',
        parameters: z.object({
          relPath: z.string().describe('相对于作品根目录的路径，例如 正文/第001章_开篇.md 或 规划/worldplan.md'),
          startChar: z.number().int().min(0).optional().describe('可选，起始字符偏移（默认 0）'),
          maxChars: z.number().int().min(1000).max(40000).optional().describe('可选，单次读取最大字符数（默认 24000）')
        }),
        execute: async ({ relPath, startChar, maxChars }) => {
          const offset = typeof startChar === 'number' && startChar > 0 ? startChar : 0
          const limit = typeof maxChars === 'number' && maxChars > 0 ? Math.min(40000, maxChars) : 24000
          const cid = recordToolStart('read_project_file', relPath, `正在读取 ${relPath}…`)
          try {
            const { content } = this.projectManager.readFile(req.projectRoot, relPath)
            const slice = content.slice(offset, offset + limit)
            const endPos = offset + slice.length
            const truncatedNote =
              endPos < content.length
                ? `\n\n[文件分段提示：当前已读 ${offset}–${endPos} / 共 ${content.length} 字符；如需继续阅读后文请传入 startChar=${endPos}]`
                : ''
            recordToolEnd(
              cid,
              'read_project_file',
              `已读取 ${relPath}（${slice.length}/${content.length} 字符）`
            )
            return `${slice}${truncatedNote}`
          } catch (err) {
            const msg = `读取失败：${err instanceof Error ? err.message : String(err)}`
            recordToolEnd(cid, 'read_project_file', msg, true)
            return msg
          }
        }
      })

      if (!req.readOnlyTools) {
        toolMap.propose_file_edit = tool({
          description: '提交对作品内指定文件的修改建议（安全协作模式会转为红绿 Diff 待用户确认）',
          parameters: z.object({
            relPath: z.string(),
            newContent: z.string(),
            summary: z.string()
          }),
          execute: async ({ relPath, newContent, summary }) => {
            const cid = recordToolStart('propose_file_edit', relPath, `正在撰写/修订 ${relPath}…`)
            let originalText = ''
            const abs = this.projectManager.assertInsideProject(req.projectRoot, relPath)
            if (fs.existsSync(abs)) {
              originalText = fs.readFileSync(abs, 'utf8')
            }
            if (req.permissionMode === 'auto-write') {
              if (originalText) {
                this.store.createSnapshot(
                  req.projectRoot,
                  abs,
                  originalText,
                  'ai-before-apply',
                  `AI 自动写入前快照：${summary}`
                )
              }
              fs.mkdirSync(path.dirname(abs), { recursive: true })
              this.projectManager.writeFile(req.projectRoot, relPath, newContent)
              recordToolEnd(cid, 'propose_file_edit', `已写入 ${relPath}`)
              return `已写入文件 ${relPath}（已自动保存前置快照）。`
            }

            const proposal: DiffProposal = {
              id: `diff_${Date.now()}`,
              filePath: relPath,
              originalText,
              proposedText: newContent,
              summary,
              status: 'pending',
              createdAt: Date.now()
            }
            req.onEvent({ requestId: req.requestId, type: 'diff_proposal', proposal })
            recordToolEnd(cid, 'propose_file_edit', `已生成修订 Diff：${relPath}`)
            return `已生成针对 ${relPath} 的红绿修订对比，等待作者在编辑器内确认。`
          }
        })
      }
    }

    if (req.webSearchEnabled === true) {
      toolMap.web_search = tool({
        description: '联网搜索公开资料、题材参考、历史/设定考据与实时资讯（只读）',
        parameters: z.object({
          query: z.string().describe('搜索关键词'),
          maxResults: z.number().min(1).max(8).optional()
        }),
        execute: async ({ query, maxResults }) => {
          const cid = recordToolStart('web_search', query, `正在搜索相关资料 (${query.slice(0, 24)})…`)
          try {
            const cfg = this.store.getConfig()
            const keys = this.store.getWebSearchKeys()
            const res = await searchWeb(query, {
              provider: cfg.webSearchProvider ?? 'auto',
              keys,
              maxResults: maxResults ?? 5,
              signal: req.signal
            })
            recordToolEnd(cid, 'web_search', `${res.providerUsed} · ${res.results.length} 条结果`)
            return res.summaryText
          } catch (err) {
            const msg = `搜索失败：${err instanceof Error ? err.message : String(err)}`
            recordToolEnd(cid, 'web_search', msg, true)
            return msg
          }
        }
      })

      toolMap.fetch_webpage = tool({
        description: '安全读取公开网页正文（只读，含内网与非 HTTP/HTTPS 协议 SSRF 拦截）',
        parameters: z.object({
          url: z.string().describe('以 http:// 或 https:// 开头的公开网页 URL')
        }),
        execute: async ({ url }) => {
          const cid = recordToolStart('fetch_webpage', url, `正在查阅网页 (${url.slice(0, 28)})…`)
          try {
            const page = await fetchWebpageSafe(url, { signal: req.signal })
            recordToolEnd(cid, 'fetch_webpage', page.title || page.url)
            return `${page.title ? `标题：${page.title}\n` : ''}链接：${page.url}\n\n${page.content}`
          } catch (err) {
            const msg = `抓取网页失败：${err instanceof Error ? err.message : String(err)}`
            recordToolEnd(cid, 'fetch_webpage', msg, true)
            return msg
          }
        }
      })
    }

    const tools = Object.keys(toolMap).length > 0 ? toolMap : undefined

    req.onEvent({ requestId: req.requestId, type: 'status', status: '正在流式生成...' })

    const providerOptions: Record<string, Record<string, unknown>> = {}
    if (req.selection.backendId === 'api-anthropic' && typeof mapped.nativeValue === 'object') {
      providerOptions.anthropic = { thinking: mapped.nativeValue }
    } else if (req.selection.backendId === 'api-google' && typeof mapped.nativeValue === 'object') {
      providerOptions.google = { thinkingConfig: mapped.nativeValue }
    } else if (
      req.selection.backendId === 'api-openai' &&
      typeof mapped.nativeValue === 'string' &&
      mapped.nativeValue !== 'none'
    ) {
      providerOptions.openai = { reasoningEffort: mapped.nativeValue }
    }

    const validImages = (req.imageAttachments ?? []).filter(
      (img) => Boolean(img.localPath) && fs.existsSync(img.localPath)
    )
    const streamPayload = buildApiStreamPayload(req, validImages)
    const trackerPromptText = [
      req.systemPrompt,
      ...(req.historyMessages ?? []).map((m) => m.content),
      req.historyMessages && req.historyMessages.length > 0 && req.deltaUserPrompt !== undefined
        ? req.deltaUserPrompt
        : req.userPrompt
    ]
      .filter(Boolean)
      .join('\n')

    const customContextWindowTokens =
      req.selection.contextWindowOverride ??
      this.store.getApiSecrets()[req.selection.backendId]?.contextWindowTokens
    const tracker = this.tokenMeter.createStreamTracker({
      backendId: req.selection.backendId,
      model: resolvedModelId,
      contextWindowTokens: customContextWindowTokens,
      promptText: trackerPromptText,
      sessionId: req.sessionId,
      sourceLabel: `${req.selection.backendId} 实时流式估算`
    })

    let fullText = ''
    let thinkingText = ''
    let lastTelemetryEmitAt = 0
    let hasExactTelemetry = false
    let promptTokens = 0
    let completionTokens = 0
    let cacheReadTokens = 0
    let cacheWriteTokens = 0
    let lastProviderMetadata: unknown
    let thinkSplitter = new StreamingThinkingTagParser()

    const emitTelemetryDelta = (delta: string, kind: 'thinking' | 'text') => {
      const snap = tracker.onDelta(delta, kind)
      const now = Date.now()
      if (!hasExactTelemetry && now - lastTelemetryEmitAt >= 350) {
        lastTelemetryEmitAt = now
        req.onEvent({ requestId: req.requestId, type: 'telemetry', telemetry: snap })
      }
    }

    const emitThinkingDelta = (delta: string) => {
      if (!delta) return
      if (!thinkingText) {
        req.onEvent({ requestId: req.requestId, type: 'status', status: '正在思考…' })
      }
      thinkingText += delta
      req.onEvent({ requestId: req.requestId, type: 'thinking_delta', delta })
      emitTelemetryDelta(delta, 'thinking')
    }

    const emitTextDelta = (delta: string) => {
      if (!delta) return
      if (!fullText) {
        req.onEvent({ requestId: req.requestId, type: 'status', status: '正在撰写回复…' })
      }
      fullText += delta
      req.onEvent({ requestId: req.requestId, type: 'text_delta', delta })
      emitTelemetryDelta(delta, 'text')
    }

    const routeParsedChunks = (chunks: ReturnType<StreamingThinkingTagParser['push']>) => {
      for (const parsedChunk of chunks) {
        if (parsedChunk.kind === 'thinking') {
          emitThinkingDelta(parsedChunk.delta)
        } else {
          emitTextDelta(parsedChunk.delta)
        }
      }
    }

    const consumeStream = async (activeTools: typeof tools) => {
      const result = await streamText({
        model,
        ...(streamPayload.system !== undefined ? { system: streamPayload.system } : {}),
        ...(streamPayload.messages
          ? { messages: streamPayload.messages }
          : { prompt: streamPayload.prompt ?? req.userPrompt }),
        tools: activeTools,
        maxSteps: req.readOnlyTools ? 12 : 8,
        abortSignal: req.signal,
        providerOptions: Object.keys(providerOptions).length > 0 ? (providerOptions as never) : undefined
      })

      for await (const part of result.fullStream) {
        if (req.signal?.aborted) {
          throw req.signal.reason ?? new DOMException('Aborted', 'AbortError')
        }
        if (part.type === 'reasoning') {
          emitThinkingDelta(part.textDelta)
        } else if (part.type === 'text-delta') {
          routeParsedChunks(thinkSplitter.push(part.textDelta))
        } else if (part.type === 'step-finish') {
          if (part.usage) {
            if (typeof part.usage.promptTokens === 'number' && Number.isFinite(part.usage.promptTokens)) {
              promptTokens = part.usage.promptTokens
            }
            if (typeof part.usage.completionTokens === 'number' && Number.isFinite(part.usage.completionTokens)) {
              completionTokens += part.usage.completionTokens
            }
          }
          const meta = part.providerMetadata ?? part.experimental_providerMetadata
          if (meta) {
            lastProviderMetadata = meta
            const stepCache = extractCacheTokensFromMetadata(meta)
            cacheReadTokens = Math.max(cacheReadTokens, stepCache.cacheReadTokens)
            cacheWriteTokens = Math.max(cacheWriteTokens, stepCache.cacheWriteTokens)
          }
          const stepTelemetry = tracker.finalizeExact({
            promptTokens,
            completionTokens,
            cacheReadTokens: cacheReadTokens > 0 ? cacheReadTokens : undefined,
            cacheWriteTokens: cacheWriteTokens > 0 ? cacheWriteTokens : undefined,
            providerMetadata: lastProviderMetadata,
            sourceLabel: `${req.selection.backendId} API 精确统计`
          })
          if (!stepTelemetry.isEstimated) {
            hasExactTelemetry = true
          }
          lastTelemetryEmitAt = Date.now()
          if (!hasExactTelemetry || !stepTelemetry.isEstimated) {
            req.onEvent({ requestId: req.requestId, type: 'telemetry', telemetry: stepTelemetry })
          }
        } else if (part.type === 'finish') {
          if (part.usage) {
            if (typeof part.usage.promptTokens === 'number' && Number.isFinite(part.usage.promptTokens)) {
              promptTokens = part.usage.promptTokens
            }
            if (typeof part.usage.completionTokens === 'number' && Number.isFinite(part.usage.completionTokens)) {
              completionTokens = Math.max(completionTokens, part.usage.completionTokens)
            }
          }
          const finishMeta =
            (part as { providerMetadata?: unknown; experimental_providerMetadata?: unknown }).providerMetadata ??
            (part as { experimental_providerMetadata?: unknown }).experimental_providerMetadata
          if (finishMeta) {
            lastProviderMetadata = finishMeta
            const finishCache = extractCacheTokensFromMetadata(finishMeta)
            cacheReadTokens = Math.max(cacheReadTokens, finishCache.cacheReadTokens)
            cacheWriteTokens = Math.max(cacheWriteTokens, finishCache.cacheWriteTokens)
          }
        } else if (part.type === 'error') {
          throw part.error instanceof Error ? part.error : new Error(String(part.error))
        }
      }

      routeParsedChunks(thinkSplitter.flush())
      return result
    }

    let result: Awaited<ReturnType<typeof consumeStream>>
    try {
      result = await consumeStream(tools)
    } catch (streamErr) {
      const errMsg = streamErr instanceof Error ? streamErr.message : String(streamErr)
      const isToolUnsupported =
        Boolean(tools) &&
        !fullText &&
        !req.signal?.aborted &&
        /(?:tools?|function.?call(?:ing)?).{0,24}(?:not supported|unsupported|invalid|not available)|does not support (?:tools?|function)/i.test(
          errMsg
        )
      if (!isToolUnsupported) {
        throw streamErr
      }
      thinkSplitter = new StreamingThinkingTagParser()
      req.onEvent({
        requestId: req.requestId,
        type: 'status',
        status: '当前模型端点不支持工具调用，自动切回纯文本通道继续…'
      })
      result = await consumeStream(undefined)
    }

    if (!lastProviderMetadata) {
      try {
        const awaitedMeta = await result.providerMetadata
        if (awaitedMeta) {
          lastProviderMetadata = awaitedMeta
          const resolvedCache = extractCacheTokensFromMetadata(awaitedMeta)
          cacheReadTokens = Math.max(cacheReadTokens, resolvedCache.cacheReadTokens)
          cacheWriteTokens = Math.max(cacheWriteTokens, resolvedCache.cacheWriteTokens)
        }
      } catch {
        // Ignore if providerMetadata promise is unavailable
      }
    }

    const finalTelemetry = tracker.finalizeExact({
      promptTokens: promptTokens > 0 ? promptTokens : undefined,
      completionTokens: completionTokens > 0 ? completionTokens : undefined,
      cacheReadTokens: cacheReadTokens > 0 ? cacheReadTokens : undefined,
      cacheWriteTokens: cacheWriteTokens > 0 ? cacheWriteTokens : undefined,
      providerMetadata: lastProviderMetadata,
      sourceLabel:
        promptTokens > 0 || completionTokens > 0
          ? `${req.selection.backendId} API 精确统计`
          : `${req.selection.backendId} 实时流式估算`
    })
    req.onEvent({ requestId: req.requestId, type: 'telemetry', telemetry: finalTelemetry })

    const durationMs = Math.max(Date.now() - startedAt, 1)
    req.onEvent({ requestId: req.requestId, type: 'done', fullText, thinkingText })
    return { fullText, thinkingText, toolLogs, durationMs }
  }
}
