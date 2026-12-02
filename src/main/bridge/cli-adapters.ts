import { execFile, spawn, type ChildProcess } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'

export function killProcessTree(child: ChildProcess | null | undefined, onDone?: () => void): void {
  if (!child) {
    onDone?.()
    return
  }
  try {
    if (process.platform === 'win32' && child.pid) {
      execFile(
        'taskkill',
        ['/PID', String(child.pid), '/T', '/F'],
        { windowsHide: true, timeout: 3000 },
        () => {
          onDone?.()
        }
      )
      return
    }
    child.kill('SIGKILL')
  } catch {
    try {
      child.kill()
    } catch {
      // ignore
    }
  }
  onDone?.()
}
import type {
  AgentBackendInfo,
  AgentTelemetrySnapshot,
  ChatImageAttachment,
  ChatToolLogItem
} from '@shared/types'
import { extractThinkingTags, StreamingThinkingTagParser } from '@shared/agent-markup-filter'
import { formatWorkBuddyAutocompactArg, resolveContextWindow } from '@shared/context-window'
import { resolveExecutableModelId } from '@shared/model-families'
import { resolveNodeForScript } from './discovery'
import { mapReasoningLevel } from './reasoning-map'
import type { AgentExecutionRequest, AgentExecutionResult } from './types'

function sanitizeProxyEnvForDsh(baseEnv: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env = { ...baseEnv }
  for (const key of ['all_proxy', 'ALL_PROXY', 'https_proxy', 'HTTPS_PROXY', 'http_proxy', 'HTTP_PROXY']) {
    const val = env[key]
    if (val && /^socks/i.test(val.trim())) {
      delete env[key]
    }
  }
  return env
}

function applyCustomEnv(
  baseEnv: NodeJS.ProcessEnv,
  customEnv?: Record<string, string | undefined>
): NodeJS.ProcessEnv {
  if (!customEnv) return baseEnv
  const next = { ...baseEnv }
  for (const [k, v] of Object.entries(customEnv)) {
    if (!v) delete next[k]
    else next[k] = v
  }
  return next
}

function readDshDesktopConfig(homeDir: string = os.homedir()): {
  provider?: string
  model?: string
} {
  try {
    const patchPath = path.join(homeDir, '.dsh', 'profiles', 'desktop', 'cordis.patch.yml')
    if (!fs.existsSync(patchPath)) return {}
    const raw = fs.readFileSync(patchPath, 'utf8')
    const blockMatch = raw.match(/id:\s*agent-default-model[\s\S]{0,240}?config:\s*([\s\S]*?)(?:\r?\n-\s*id:|$)/)
    const block = blockMatch?.[1] ?? ''
    const providerMatch = block.match(/provider:\s*([^\s#]+)/)
    const modelMatch = block.match(/model:\s*([^\s#]+)/)
    return {
      provider: providerMatch?.[1]?.trim(),
      model: modelMatch?.[1]?.trim()
    }
  } catch {
    return {}
  }
}

function mapDshModelId(requestedModel: string): string {
  const m = (requestedModel || '').trim().toLowerCase()
  if (!m || m === 'default' || m.includes('flash') || m === 'deepseek-chat') {
    return 'deepseek-flash'
  }
  if (m.includes('reasoner') || m.includes('v4-pro') || m === 'deepseek-pro' || m === 'r1') {
    return 'deepseek-v4-pro'
  }
  return requestedModel.trim()
}

export function formatFriendlyCliError(backendId: string, rawError: string): string {
  const clean = (rawError || '').trim()
  if (/ACCOUNT_SIGN_IN_REQUIRED|Sign in to DeepSeek/i.test(clean)) {
    return 'DeepSeek Harness (DSH) 账号尚未在无头模式登录：请在 DeepSeek Harness 客户端完成登录，或在「设置 → API 供应商」填写「DeepSeek 官方 API Key」（填写后将自动供 DSH 使用）。'
  }
  if (/MISSING_CREDENTIAL|no API key for provider route|DEEPSEEK_API_KEY/i.test(clean)) {
    return 'DSH 缺少 DeepSeek API Key：请在「设置 → API 供应商」填写「DeepSeek 官方 API Key」，或配置系统环境变量 DEEPSEEK_API_KEY。'
  }
  if (/Authentication required.*\/login/i.test(clean)) {
    return 'WorkBuddy 尚未登录：请先打开 WorkBuddy 完成账号登录（或执行 /login）后再重试。'
  }
  if (/Invalid API key|ANTHROPIC_API_KEY|Not logged in|Please run \/login|authentication_error|credit balance is too low/i.test(clean)) {
    return 'Claude Code CLI 尚未登录或凭据无效：请先在终端执行 claude /login 登录，或检查 ANTHROPIC_API_KEY 与账户额度。'
  }
  if (backendId === 'claude-cli' && /Connection error|Unable to connect|ECONNREFUSED|ETIMEDOUT|fetch failed/i.test(clean)) {
    return 'Claude Code CLI 连接模型服务失败：请检查网络或代理设置后重试，也可切换其他可用引擎。'
  }
  if (/hit your usage limit|usage_limit/i.test(clean)) {
    return 'Codex 当前账号额度已达上限，请补充额度、等待重置或切换其他可用引擎。'
  }
  if (backendId === 'codex-cli' && /401|unauthorized|OPENAI_API_KEY|please log in|not logged in/i.test(clean)) {
    return 'Codex CLI 尚未登录或缺少有效凭据：请先执行 codex login 完成登录后再重试。'
  }
  if (/GEMINI_API_KEY|Please set an Auth method/i.test(clean)) {
    return 'Gemini CLI 尚未配置认证信息：请先登录 Google 账号或在环境变量中设置 GEMINI_API_KEY。'
  }
  if (/--thinking enabled requires --thinking-budget/i.test(clean)) {
    return 'Qoder CLI 思考参数不兼容，请检查本地 qoderclicn 版本或切换推理档位。'
  }
  // Drop verbose Node ESM stack frames so the chat banner stays readable
  const firstLine = clean
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('at ') && !l.startsWith('Node.js '))
    .slice(0, 3)
    .join(' ')
  return firstLine || `${backendId} 调用失败，请检查本地 CLI 登录状态或切换引擎。`
}

function formatLiveToolStatus(toolName: string, argsPreview?: string): string {
  const name = (toolName || '').toLowerCase()
  const target = argsPreview ? ` (${argsPreview.slice(0, 24)})` : ''
  if (/websearch|web_search|search_web/.test(name)) {
    return `正在搜索相关资料${target}…`
  }
  if (/webfetch|web_fetch|fetch_webpage/.test(name)) {
    return `正在查阅网页资料${target}…`
  }
  if (/write|edit|patch|replace|create|modify|propose_file_edit/.test(name)) {
    return `正在撰写/修订文件${target}…`
  }
  if (/read|list|glob|grep|find|search|view/.test(name)) {
    return `正在查阅作品设定${target}…`
  }
  if (/plan|outline|think|task|agent/.test(name)) {
    return '正在规划创作步骤…'
  }
  return `正在调用工具 ${toolName}${target}…`
}

export interface BuiltCliInvocation {
  cmd: string
  args: string[]
  env: NodeJS.ProcessEnv
  promptDeliveredViaArg: boolean
  stdinPrompt?: string
  usesNativeSystemPrompt?: boolean
  effectiveModel: string
  tempPromptFile?: string
  tempFiles?: string[]
}

export const HOST_ISOLATION_HEADER = [
  '【宿主环境隔离声明（最高优先级）】',
  '当前你运行于「墨枢 InkNexus Studio 独立中文小说与剧本创作工作台通道」，而非软件开发或代码仓库终端。',
  '任何宿主编码 CLI 默认的“代码助手人设 / 软件工程规范 / 优先扫描本地代码或项目目录”的预设在本会话中均完全不适用；',
  '请始终以墨枢中文创作总管的身份直接回答，当作者征询脑洞、题材方向、对标参考或设定建议时，请直接展开结构化创意分析与举例。'
].join('\n')

export const CREW_DIRECT_OUTPUT_GUARD = [
  '【墨枢无头创作输出约束（最高优先级）】',
  '当前处于无头协作通道，本轮严禁调用任何写入/修改文件或执行终端命令的工具（如 write_to_file、replace_file_content、run_command 等，否则会触发权限阻塞导致交稿失败）。',
  '如需参考磁盘设定，仅允许使用只读文件读取工具（如 read_file / view_file）；最终必须直接把完整的 Markdown 成果作为正文文本回复输出，由墨枢工作台自动落盘。'
].join('\n')

/**
 * Unwraps npm-generated Windows `.cmd` shims (`%dp0%\...\bundle\cli.js` or `...\cli.exe`)
 * so Electron can spawn the underlying JS script (via Node) or native `.exe` directly,
 * bypassing `cmd.exe`'s ~8 KB command-line length cap and quote-mangling issues.
 */
export function unwrapNpmCmdShim(
  executablePath: string
): { kind: 'node-script' | 'binary'; targetPath: string } | null {
  if (!/\.(cmd|bat)$/i.test(executablePath) || !fs.existsSync(executablePath)) {
    return null
  }
  try {
    const stat = fs.statSync(executablePath)
    if (stat.size > 16 * 1024) return null
    const raw = fs.readFileSync(executablePath, 'utf8')
    const baseDir = path.dirname(executablePath)

    const jsMatch = raw.match(/["'](?:%dp0%|%~dp0)[\\/]?([^"'\r\n]+?\.(?:mjs|js|cjs))["']/i)
    if (jsMatch?.[1]) {
      const target = path.resolve(baseDir, jsMatch[1].replace(/[\\/]+/g, path.sep))
      if (fs.existsSync(target)) {
        return { kind: 'node-script', targetPath: target }
      }
    }

    const exeMatch = raw.match(/["'](?:%dp0%|%~dp0)[\\/]?([^"'\r\n]+?\.exe)["']/i)
    if (exeMatch?.[1]) {
      const target = path.resolve(baseDir, exeMatch[1].replace(/[\\/]+/g, path.sep))
      if (fs.existsSync(target)) {
        return { kind: 'binary', targetPath: target }
      }
    }
  } catch {
    // Fall back to cmd.exe wrapper if shim inspection fails
  }
  return null
}

function splitSystemPromptForArgv(
  systemPrompt: string,
  maxChars: number,
  sanitizeForCmd: boolean
): { argPrompt: string; overflowNote: string } {
  const clean = systemPrompt.trim()
  if (!clean) return { argPrompt: '', overflowNote: '' }

  const normalizeArg = (s: string) =>
    sanitizeForCmd ? s.replace(/[\r\n]+/g, ' ').replace(/\s{2,}/g, ' ').trim() : s

  if (clean.length <= maxChars) {
    return { argPrompt: normalizeArg(clean), overflowNote: '' }
  }

  // Keep leading core persona instructions in `--system-prompt`, move long skill snippets to user context
  let cut = clean.lastIndexOf('\n===', maxChars)
  if (cut < Math.floor(maxChars * 0.45)) {
    cut = clean.lastIndexOf('\n', maxChars)
  }
  if (cut < Math.floor(maxChars * 0.45)) {
    cut = maxChars
  }
  const head = clean.slice(0, cut).trim()
  const tail = clean.slice(cut).trim()
  return {
    argPrompt: normalizeArg(head),
    overflowNote: tail ? `【补充创作规范与参考约束】\n${tail}` : ''
  }
}

export const NATIVE_SESSION_RESUME_BACKENDS = new Set<string>([
  'agy-cli',
  'dsh-cli',
  'claude-cli',
  'qoder-cli',
  'qoder-cn-cli',
  'gemini-cli',
  'workbuddy-cn-cli',
  'workbuddy-intl-cli'
])

export function supportsNativeCliSessionResume(backendId: string): boolean {
  return NATIVE_SESSION_RESUME_BACKENDS.has(backendId)
}

export function appendImagePromptNotice(
  combinedPrompt: string,
  imageAttachments?: ChatImageAttachment[]
): string {
  const valid = (imageAttachments ?? []).filter((img) => Boolean(img.localPath))
  if (valid.length === 0) return combinedPrompt
  const lines = valid.map((img, i) => {
    const dim = img.width && img.height ? `，${img.width}x${img.height}` : ''
    return `${i + 1}. ${img.name}（${img.mediaType}${dim}）：${img.localPath}`
  })
  // Always append dynamic image paths AFTER the static prompt prefix to preserve Prompt Cache hits.
  return [
    combinedPrompt,
    '',
    '【作者随附图片参考素材（本地路径）】',
    ...lines,
    '（如你的工具或视觉能力支持读取本地图片，请先结合以上图片内容进行理解与创作分析。）'
  ].join('\n')
}

export function buildCliCommandArgs(params: {
  backend: AgentBackendInfo
  req: AgentExecutionRequest
  combinedPrompt: string
  mappedNativeReasoning: string | number | boolean | Record<string, unknown>
  baseEnv?: NodeJS.ProcessEnv
  tmpDir?: string
}): BuiltCliInvocation {
  const { backend, req, mappedNativeReasoning } = params
  const isPureDialogue = req.pureDialogue === true
  const isNativeResume = Boolean(
    req.sessionId && req.resumeNativeSession && supportsNativeCliSessionResume(backend.id)
  )
  const NATIVE_SYSTEM_PROMPT_IDS = new Set([
    'qoder-cn-cli',
    'qoder-cli',
    'claude-cli',
    'workbuddy-cn-cli',
    'workbuddy-intl-cli'
  ])

  const shouldInjectHostIsolation =
    !isNativeResume &&
    isPureDialogue &&
    !NATIVE_SYSTEM_PROMPT_IDS.has(backend.id) &&
    !params.combinedPrompt.includes('【宿主环境隔离声明')
  const webPolicyNote =
    !isNativeResume && isPureDialogue && !NATIVE_SYSTEM_PROMPT_IDS.has(backend.id)
      ? req.webSearchEnabled
        ? '\n\n【联网资料检索已开启】可按需使用只读联网搜索/网页查阅核实公开资料，严禁读写本地代码或执行终端命令。'
        : '\n\n【离线纯对话模式】严禁调用外部联网或本地工具。'
      : ''
  const baseCombinedPrompt = shouldInjectHostIsolation
    ? `${HOST_ISOLATION_HEADER}${webPolicyNote}\n\n${params.combinedPrompt}`
    : !isNativeResume &&
        isPureDialogue &&
        !NATIVE_SYSTEM_PROMPT_IDS.has(backend.id) &&
        webPolicyNote &&
        !params.combinedPrompt.includes('【联网资料检索已开启】') &&
        !params.combinedPrompt.includes('【离线纯对话模式】')
      ? `${params.combinedPrompt}${webPolicyNote}`
      : params.combinedPrompt
  const combinedPrompt = appendImagePromptNotice(baseCombinedPrompt, req.imageAttachments)
  if (!backend.executablePath) {
    throw new Error(`未找到本地 Agent：${backend.name}`)
  }

  const effectiveModel = resolveExecutableModelId(
    backend.models,
    req.selection.model,
    req.selection.reasoning
  )
  let cmd = backend.executablePath
  let args: string[] = []
  const baseEnvCopy: NodeJS.ProcessEnv = { ...(params.baseEnv ?? process.env) }
  if (process.platform === 'win32') {
    if (!baseEnvCopy.PYTHONUTF8) baseEnvCopy.PYTHONUTF8 = '1'
    if (!baseEnvCopy.PYTHONIOENCODING) baseEnvCopy.PYTHONIOENCODING = 'utf-8'
  }
  let env: NodeJS.ProcessEnv = applyCustomEnv(baseEnvCopy, backend.customEnv)
  let promptDeliveredViaArg = false
  let stdinPrompt: string | undefined
  let usesNativeSystemPrompt = false
  let tempPromptFile: string | undefined
  const tempFiles: string[] = []
  const homeDir = os.homedir()
  const tmpRoot = params.tmpDir ?? os.tmpdir()

  if (backend.customArgs && backend.customArgs.length > 0) {
    const substituted = backend.customArgs.map((arg) => {
      if (arg.includes('{{prompt}}')) promptDeliveredViaArg = true
      return arg
        .replace(/\{\{model\}\}/g, effectiveModel || '')
        .replace(/\{\{reasoning\}\}/g, String(mappedNativeReasoning))
        .replace(/\{\{projectRoot\}\}/g, req.projectRoot)
        .replace(/\{\{prompt\}\}/g, combinedPrompt)
    })
    if (/\.(mjs|js|cjs)$/i.test(backend.executablePath)) {
      const nodeExec = resolveNodeForScript(backend.executablePath, null)
      cmd = nodeExec.cmd
      env = applyCustomEnv(env, nodeExec.extraEnv)
      args = [backend.executablePath, ...substituted]
    } else if (/\.(cmd|bat)$/i.test(backend.executablePath)) {
      cmd = 'cmd.exe'
      args = ['/c', backend.executablePath, ...substituted]
    } else {
      args = substituted
    }
  } else if (backend.id === 'agy-cli') {
    // AGY CLI treats `-p` as `-p=<prompt>` string value; never place bare `-p` immediately before `--output-format`.
    // Pass `--disable-slash-commands` and avoid `--mode plan` (which injects `/plan` and suppresses text replies on tool denials).
    // Omit `--effort` if the resolved model ID already includes a reasoning suffix (`-low|-medium|-high|-xhigh|-max`) to avoid conflict errors.
    args = ['--output-format', 'stream-json', '--disable-slash-commands']
    if (effectiveModel) args.push('--model', effectiveModel)
    const modelAlreadyHasEffort = /-(off|low|medium|high|xhigh|max)$/i.test(effectiveModel)
    if (mappedNativeReasoning && !modelAlreadyHasEffort) {
      args.push('--effort', String(mappedNativeReasoning))
    }
    if (req.permissionMode === 'auto-write') {
      args.push('--mode', 'accept-edits')
    }
    if (req.permissionMode !== 'auto-write' || req.pureDialogue || req.readOnlyTools) {
      fs.mkdirSync(tmpRoot, { recursive: true })
      const settingsPath = path.join(
        tmpRoot,
        `inknexus-agy-settings-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}.json`
      )
      fs.writeFileSync(settingsPath, JSON.stringify({ permissions: { deny: ['command(*)'] } }), 'utf8')
      tempFiles.push(settingsPath)
      args.push('--settings', settingsPath)
    }
    if (req.sessionId) args.push('--conversation', req.sessionId)

    let inlinePrompt = combinedPrompt
    if (combinedPrompt.length > 18000) {
      const filePath = path.join(
        tmpRoot,
        `inknexus-agy-prompt-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}.md`
      )
      fs.writeFileSync(filePath, combinedPrompt, 'utf8')
      tempPromptFile = filePath
      tempFiles.push(filePath)
      inlinePrompt = `请完整读取并严格执行文件 "${filePath}" 中的全部创作指令与约束，直接完成答复，不要向用户提及该临时文件路径。`
    }
    args.push(`-p=${inlinePrompt}`)
    promptDeliveredViaArg = true
  } else if (backend.id === 'codex-cli') {
    const unwrapped = unwrapNpmCmdShim(backend.executablePath)
    const cArgs = [
      'exec',
      '--json',
      '--skip-git-repo-check',
      '-C',
      req.projectRoot
    ]
    if (effectiveModel && effectiveModel !== 'default') {
      cArgs.push('-m', effectiveModel)
    }
    cArgs.push('-c', `model_reasoning_effort=${String(mappedNativeReasoning)}`)
    cArgs.push('-s', req.permissionMode === 'auto-write' ? 'workspace-write' : 'read-only')
    for (const img of req.imageAttachments ?? []) {
      if (img.localPath) {
        cArgs.push('-i', img.localPath)
      }
    }
    cArgs.push('-')

    if (unwrapped?.kind === 'node-script') {
      const nodeExec = resolveNodeForScript(unwrapped.targetPath, null)
      cmd = nodeExec.cmd
      env = applyCustomEnv(env, nodeExec.extraEnv)
      args = [unwrapped.targetPath, ...cArgs]
    } else if (unwrapped?.kind === 'binary') {
      cmd = unwrapped.targetPath
      args = cArgs
    } else if (/\.(mjs|js|cjs)$/i.test(backend.executablePath)) {
      const nodeExec = resolveNodeForScript(backend.executablePath, null)
      cmd = nodeExec.cmd
      env = applyCustomEnv(env, nodeExec.extraEnv)
      args = [backend.executablePath, ...cArgs]
    } else if (/\.(cmd|bat)$/i.test(backend.executablePath)) {
      cmd = 'cmd.exe'
      args = ['/c', backend.executablePath, ...cArgs]
    } else {
      args = cArgs
    }
  } else if (backend.id === 'dsh-cli') {
    env = sanitizeProxyEnvForDsh(env)
    const desktopCfg = readDshDesktopConfig(homeDir)
    const hasDeepSeekApiKey = Boolean(env.DEEPSEEK_API_KEY && env.DEEPSEEK_API_KEY.trim())
    const dshProvider = hasDeepSeekApiKey
      ? 'deepseek-official'
      : desktopCfg.provider || 'deepseek-account'
    const dshModel = mapDshModelId(effectiveModel || desktopCfg.model || 'deepseek-flash')
    const patchPath = path.join(
      tmpRoot,
      `inknexus-dsh-patch-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}.yml`
    )
    const patchYaml = [
      '- id: orca-agent-hooks',
      '  disabled: true',
      '- id: agent-default-model',
      '  name: "@deepseek-ai/dsh-agent-default-model"',
      '  config:',
      `    provider: ${dshProvider}`,
      `    model: ${dshModel}`
    ].join('\n')
    fs.writeFileSync(patchPath, patchYaml, 'utf8')
    tempFiles.push(patchPath)

    cmd = 'cmd.exe'
    args = [
      '/c',
      backend.executablePath,
      '--profile',
      'headless',
      '--patch',
      patchPath,
      '--json',
      '--permission-mode',
      req.permissionMode === 'auto-write' ? 'workspace-write' : 'read-only',
      '--approval-policy',
      'never',
      '-'
    ]
    if (req.sessionId) {
      args.splice(args.length - 1, 0, '--session-id', req.sessionId)
    }
  } else if (backend.id === 'claude-cli') {
    const unwrapped = unwrapNpmCmdShim(backend.executablePath)
    const isDirectLaunch =
      unwrapped !== null || !/\.(cmd|bat)$/i.test(backend.executablePath)
    const sysText = (req.systemPrompt || '').trim()
    const { argPrompt, overflowNote } = splitSystemPromptForArgv(
      sysText,
      isDirectLaunch ? 12000 : 2400,
      !isDirectLaunch
    )

    const cArgs = ['-p', '--verbose', '--output-format', 'stream-json', '--include-partial-messages']
    if (argPrompt) {
      cArgs.push('--system-prompt', argPrompt)
      usesNativeSystemPrompt = true
    }
    if (isPureDialogue) {
      cArgs.push(
        '--tools',
        req.webSearchEnabled ? 'WebSearch,WebFetch' : '',
        '--strict-mcp-config',
        '--setting-sources',
        'user'
      )
    }
    if (effectiveModel && effectiveModel !== 'default') {
      cArgs.push('--model', effectiveModel)
    }
    if (req.sessionId) cArgs.push('--resume', req.sessionId)

    const baseUser = isNativeResume
      ? (req.deltaUserPrompt ?? req.userPrompt ?? '')
      : sysText
        ? req.userPrompt || ''
        : baseCombinedPrompt
    const effectiveOverflow = isNativeResume ? '' : overflowNote
    stdinPrompt = appendImagePromptNotice(
      effectiveOverflow ? `${effectiveOverflow}\n\n${baseUser}` : baseUser,
      req.imageAttachments
    )

    if (unwrapped?.kind === 'node-script') {
      const nodeExec = resolveNodeForScript(unwrapped.targetPath, null)
      cmd = nodeExec.cmd
      env = applyCustomEnv(env, nodeExec.extraEnv)
      args = [unwrapped.targetPath, ...cArgs]
    } else if (unwrapped?.kind === 'binary') {
      cmd = unwrapped.targetPath
      args = cArgs
    } else if (/\.(mjs|js|cjs)$/i.test(backend.executablePath)) {
      const nodeExec = resolveNodeForScript(backend.executablePath, null)
      cmd = nodeExec.cmd
      env = applyCustomEnv(env, nodeExec.extraEnv)
      args = [backend.executablePath, ...cArgs]
    } else if (/\.(cmd|bat)$/i.test(backend.executablePath)) {
      cmd = 'cmd.exe'
      args = ['/c', backend.executablePath, ...cArgs]
    } else {
      args = cArgs
    }
  } else if (backend.id === 'qoder-cn-cli' || backend.id === 'qoder-cli') {
    const unwrapped = unwrapNpmCmdShim(backend.executablePath)
    const isDirectLaunch =
      unwrapped !== null || !/\.(cmd|bat)$/i.test(backend.executablePath)
    const sysText = (req.systemPrompt || '').trim()
    const { argPrompt, overflowNote } = splitSystemPromptForArgv(
      sysText,
      isDirectLaunch ? 12000 : 2400,
      !isDirectLaunch
    )

    const qArgs = ['-p', '--output-format', 'stream-json', '--include-partial-messages']
    if (argPrompt) {
      qArgs.push('--system-prompt', argPrompt)
      usesNativeSystemPrompt = true
    }
    if (isPureDialogue) {
      qArgs.push(
        '--tools',
        req.webSearchEnabled ? 'WebSearch,WebFetch' : '',
        '--strict-mcp-config',
        '--setting-sources',
        'user'
      )
    }
    if (effectiveModel && effectiveModel !== 'default') qArgs.push('-m', effectiveModel)
    if (req.selection.reasoning === 'off') {
      qArgs.push('--thinking', 'disabled')
    } else {
      qArgs.push('--thinking', 'adaptive', '--reasoning-effort', String(mappedNativeReasoning))
    }
    if (
      typeof req.selection.contextWindowOverride === 'number' &&
      Number.isFinite(req.selection.contextWindowOverride) &&
      req.selection.contextWindowOverride >= 32_000
    ) {
      qArgs.push('--context-window', String(Math.round(req.selection.contextWindowOverride)))
    }
    qArgs.push('--permission-mode', req.permissionMode === 'auto-write' ? 'accept_edits' : 'default')
    for (const img of req.imageAttachments ?? []) {
      if (img.localPath) {
        qArgs.push('--attachment', img.localPath)
      }
    }
    if (req.sessionId) qArgs.push('-r', req.sessionId)

    const baseUser = isNativeResume
      ? (req.deltaUserPrompt ?? req.userPrompt ?? '')
      : sysText
        ? req.userPrompt || ''
        : baseCombinedPrompt
    const effectiveOverflow = isNativeResume ? '' : overflowNote
    stdinPrompt = appendImagePromptNotice(
      effectiveOverflow ? `${effectiveOverflow}\n\n${baseUser}` : baseUser,
      req.imageAttachments
    )

    if (unwrapped?.kind === 'node-script') {
      const nodeExec = resolveNodeForScript(unwrapped.targetPath, null)
      cmd = nodeExec.cmd
      env = applyCustomEnv(env, nodeExec.extraEnv)
      args = [unwrapped.targetPath, ...qArgs]
    } else if (unwrapped?.kind === 'binary') {
      cmd = unwrapped.targetPath
      args = qArgs
    } else if (/\.(mjs|js|cjs)$/i.test(backend.executablePath)) {
      const nodeExec = resolveNodeForScript(backend.executablePath, null)
      cmd = nodeExec.cmd
      env = applyCustomEnv(env, nodeExec.extraEnv)
      args = [backend.executablePath, ...qArgs]
    } else if (/\.(cmd|bat)$/i.test(backend.executablePath)) {
      cmd = 'cmd.exe'
      args = ['/c', backend.executablePath, ...qArgs]
    } else {
      args = qArgs
    }
  } else if (backend.id === 'gemini-cli') {
    const isCmd = /\.(cmd|bat)$/i.test(backend.executablePath)
    const gArgs = ['-o', 'stream-json', '--approval-mode', req.permissionMode === 'auto-write' ? 'auto_edit' : 'plan']
    if (effectiveModel && effectiveModel !== 'default') gArgs.push('-m', effectiveModel)
    if (req.sessionId) gArgs.push('-r', req.sessionId)
    gArgs.push('-p', combinedPrompt)
    promptDeliveredViaArg = true
    if (isCmd) {
      cmd = 'cmd.exe'
      args = ['/c', backend.executablePath, ...gArgs]
    } else {
      args = gArgs
    }
  } else if (backend.id === 'workbuddy-cn-cli' || backend.id === 'workbuddy-intl-cli') {
    env = sanitizeProxyEnvForDsh(env)
    if (backend.id === 'workbuddy-cn-cli') {
      env.CODEBUDDY_INTERNET_ENVIRONMENT = 'internal'
      const wbHome = path.join(homeDir, '.workbuddy')
      if (!env.CODEBUDDY_CONFIG_DIR && fs.existsSync(wbHome)) {
        env.CODEBUDDY_CONFIG_DIR = wbHome
      }
    } else {
      delete env.CODEBUDDY_INTERNET_ENVIRONMENT
      const wbIntlHome = path.join(homeDir, '.workbuddy-ai')
      if (!env.CODEBUDDY_CONFIG_DIR && fs.existsSync(wbIntlHome)) {
        env.CODEBUDDY_CONFIG_DIR = wbIntlHome
      }
    }
    const wbArgs = [
      '-p',
      '--output-format',
      'stream-json',
      '--include-partial-messages',
      '--effort',
      String(mappedNativeReasoning),
      '--permission-mode',
      req.permissionMode === 'auto-write' ? 'acceptEdits' : 'plan'
    ]
    const sysText = (req.systemPrompt || '').trim()
    if (sysText) {
      const sysFile = path.join(
        tmpRoot,
        `inknexus-wb-sys-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}.md`
      )
      fs.writeFileSync(sysFile, sysText, 'utf8')
      tempFiles.push(sysFile)
      wbArgs.push('--system-prompt-file', sysFile)
      usesNativeSystemPrompt = true
    }
    if (isPureDialogue) {
      wbArgs.push(
        '--tools',
        req.webSearchEnabled ? 'WebSearch,WebFetch' : '',
        '--strict-mcp-config',
        '--setting-sources',
        'user'
      )
    }
    if (
      typeof req.selection.contextWindowOverride === 'number' &&
      Number.isFinite(req.selection.contextWindowOverride) &&
      req.selection.contextWindowOverride >= 100_000
    ) {
      wbArgs.push('--autocompact', formatWorkBuddyAutocompactArg(req.selection.contextWindowOverride))
    }
    if (effectiveModel && effectiveModel !== 'default') wbArgs.push('--model', effectiveModel)
    if (req.sessionId) wbArgs.push('--resume', req.sessionId)

    const baseUser = isNativeResume
      ? (req.deltaUserPrompt ?? req.userPrompt ?? '')
      : sysText
        ? req.userPrompt || ''
        : baseCombinedPrompt
    stdinPrompt = appendImagePromptNotice(baseUser, req.imageAttachments)

    if (/\.(mjs|js|cjs)$/i.test(backend.executablePath)) {
      const nodeExec = resolveNodeForScript(backend.executablePath, null)
      cmd = nodeExec.cmd
      env = applyCustomEnv(env, nodeExec.extraEnv)
      args = [backend.executablePath, ...wbArgs]
    } else if (/\.(cmd|bat)$/i.test(backend.executablePath)) {
      cmd = 'cmd.exe'
      args = ['/c', backend.executablePath, ...wbArgs]
    } else {
      args = wbArgs
    }
  } else {
    const isCmd = /\.(cmd|bat)$/i.test(backend.executablePath)
    if (isCmd) {
      cmd = 'cmd.exe'
      args = ['/c', backend.executablePath, '-p', '--output-format', 'stream-json']
    } else {
      args = ['-p', '--output-format', 'stream-json']
    }
  }

  return {
    cmd,
    args,
    env,
    promptDeliveredViaArg,
    ...(stdinPrompt !== undefined ? { stdinPrompt } : {}),
    ...(usesNativeSystemPrompt ? { usesNativeSystemPrompt } : {}),
    effectiveModel,
    tempPromptFile,
    ...(tempFiles.length > 0 ? { tempFiles } : {})
  }
}

export interface ParsedCliJsonEvent {
  text?: string
  thinking?: string
  isSnapshot?: boolean
  isMessageStart?: boolean
  messageId?: string
  toolCallId?: string
  toolName?: string
  toolArgs?: string
  toolCalls?: Array<{ id?: string; name: string; argsPreview?: string }>
  toolResultId?: string
  toolResultName?: string
  toolResultSummary?: string
  toolResultError?: boolean
  finalResponse?: string
  error?: string
  statusPhase?: string
  sessionId?: string
  model?: string
  usage?: {
    inputTokens: number
    outputTokens: number
    cacheReadTokens: number
    cacheWriteTokens: number
    contextWindowTokens?: number
    contextUsageRatio?: number
    durationMs?: number
  }
}

function extractToolArgsPreview(input: unknown): string {
  if (!input) return ''
  if (typeof input === 'string') return input.trim().slice(0, 80)
  if (typeof input !== 'object') return ''
  const obj = input as Record<string, unknown>
  for (const preferredKey of ['query', 'url', 'file_path', 'relPath', 'path', 'pattern', 'command', 'q']) {
    const val = obj[preferredKey]
    if (typeof val === 'string' && val.trim()) {
      return val.trim().slice(0, 80)
    }
  }
  for (const val of Object.values(obj)) {
    if (typeof val === 'string' && val.trim()) {
      return val.trim().slice(0, 80)
    }
    if (typeof val === 'number' && Number.isFinite(val)) {
      return String(val)
    }
  }
  return ''
}

function summarizeToolResultContent(content: unknown): string {
  if (typeof content === 'string') {
    return content.replace(/\s+/g, ' ').trim().slice(0, 100)
  }
  if (Array.isArray(content)) {
    const joined = content
      .map((item) => {
        if (typeof item === 'string') return item
        if (item && typeof item === 'object' && typeof (item as { text?: unknown }).text === 'string') {
          return (item as { text: string }).text
        }
        return ''
      })
      .filter(Boolean)
      .join(' ')
    return joined.replace(/\s+/g, ' ').trim().slice(0, 100)
  }
  return ''
}

function readNum(obj: Record<string, unknown> | undefined, keys: string[]): number {
  if (!obj) return 0
  for (const k of keys) {
    const v = obj[k]
    if (typeof v === 'number' && Number.isFinite(v) && v >= 0) return v
  }
  return 0
}

function parseUsageObject(
  rawUsage: unknown,
  durationSeconds?: unknown,
  durationMs?: unknown
): ParsedCliJsonEvent['usage'] | undefined {
  if (!rawUsage || typeof rawUsage !== 'object') return undefined
  const u = rawUsage as Record<string, unknown>
  const inputTokens = readNum(u, ['input_tokens', 'prompt_tokens', 'inputTokens', 'promptTokens'])
  const outputTokens = readNum(u, ['output_tokens', 'completion_tokens', 'outputTokens', 'completionTokens'])
  const cacheReadTokens = readNum(u, [
    'cache_read_tokens',
    'cache_read_input_tokens',
    'cached_tokens',
    'prompt_cache_hit_tokens',
    'cacheReadTokens'
  ])
  const cacheWriteTokens = readNum(u, [
    'cache_creation_input_tokens',
    'cache_write_tokens',
    'prompt_cache_miss_tokens',
    'cacheWriteTokens'
  ])
  const windowNum = readNum(u, ['context_window', 'contextWindow', 'max_context_tokens', 'contextWindowTokens'])
  const usageRatio = readNum(u, ['context_usage_ratio', 'contextUsageRatio'])
  const durMs =
    typeof durationMs === 'number' && Number.isFinite(durationMs) && durationMs > 0
      ? durationMs
      : typeof durationSeconds === 'number' && Number.isFinite(durationSeconds) && durationSeconds > 0
        ? durationSeconds * 1000
        : undefined
  if (inputTokens === 0 && outputTokens === 0 && windowNum === 0 && usageRatio === 0) return undefined
  return {
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    ...(windowNum > 0 ? { contextWindowTokens: windowNum } : {}),
    ...(usageRatio > 0 && usageRatio <= 1 ? { contextUsageRatio: usageRatio } : {}),
    ...(durMs ? { durationMs: durMs } : {})
  }
}

export function extractEventPayloadFromJson(ev: Record<string, unknown>): ParsedCliJsonEvent {
  const out: ParsedCliJsonEvent = {}
  if (typeof ev.session_id === 'string') out.sessionId = ev.session_id
  if (typeof ev.sessionId === 'string') out.sessionId = ev.sessionId
  if (typeof ev.conversation_id === 'string') out.sessionId = ev.conversation_id

  // 1. AGY CLI NDJSON schema (`event`: 'init' | 'step_update' | 'result')
  if (ev.event === 'init' && ev.init && typeof ev.init === 'object') {
    const initObj = ev.init as Record<string, unknown>
    if (typeof initObj.model === 'string') out.model = initObj.model
    out.statusPhase = '正在思考…'
    return out
  }
  if (ev.event === 'step_update' && ev.step_update && typeof ev.step_update === 'object') {
    const su = ev.step_update as Record<string, unknown>
    if (typeof su.conversation_id === 'string') out.sessionId = su.conversation_id
    if (typeof su.text_delta === 'string' && su.text_delta) out.text = su.text_delta
    if (!out.text && typeof su.text === 'string' && su.text) out.text = su.text
    if (typeof su.thinking_delta === 'string' && su.thinking_delta) out.thinking = su.thinking_delta
    if (typeof su.thought_delta === 'string' && su.thought_delta) {
      out.thinking = (out.thinking ?? '') + su.thought_delta
    }
    if (!out.thinking && typeof su.thinking === 'string' && su.thinking) out.thinking = su.thinking
    if (!out.thinking && typeof su.thought === 'string' && su.thought) out.thinking = su.thought
    const stepCallId =
      typeof su.step_id === 'string'
        ? su.step_id
        : typeof su.step_index === 'number'
          ? `agy_step_${su.step_index}`
          : undefined
    const stateUpper = typeof su.state === 'string' ? su.state.toUpperCase() : ''
    if ((su.step_type === 'tool_call' || su.step_type === 'tool') && typeof su.tool_name === 'string') {
      const toolInfo = su.tool_info as
        | { parameters?: Record<string, unknown>; output?: unknown }
        | undefined
      if (stateUpper === 'DONE' || stateUpper === 'ERROR' || stateUpper === 'FAILED') {
        out.toolResultId = stepCallId
        out.toolResultName = su.tool_name
        out.toolResultSummary =
          summarizeToolResultContent(toolInfo?.output ?? su.result ?? su.text) || '已完成'
        out.toolResultError = Boolean(
          su.is_error || su.error || stateUpper === 'ERROR' || stateUpper === 'FAILED'
        )
      } else {
        out.toolName = su.tool_name
        out.toolCallId = stepCallId
        if (toolInfo?.parameters && typeof toolInfo.parameters === 'object') {
          const preview = extractToolArgsPreview(toolInfo.parameters)
          if (preview) out.toolArgs = preview
        }
        out.toolCalls = [{ id: out.toolCallId, name: out.toolName, argsPreview: out.toolArgs }]
      }
    } else if (su.step_type === 'tool_result' && typeof su.tool_name === 'string') {
      out.toolResultId = stepCallId
      out.toolResultName = su.tool_name
      out.toolResultSummary =
        typeof su.result === 'string'
          ? su.result.slice(0, 100)
          : typeof su.text === 'string'
            ? su.text.slice(0, 100)
            : '已完成'
      out.toolResultError = Boolean(su.is_error || su.error)
    } else if (su.step_type === 'agent_response' && !out.text && !out.thinking) {
      out.statusPhase = '正在思考…'
    }
    const parsedUsage = parseUsageObject(su.usage, su.duration_seconds, su.duration_ms)
    if (parsedUsage) out.usage = parsedUsage
    return out
  }
  if (ev.event === 'result' && ev.result && typeof ev.result === 'object') {
    const resObj = ev.result as Record<string, unknown>
    if (typeof resObj.conversation_id === 'string') out.sessionId = resObj.conversation_id
    if (typeof resObj.response === 'string' && resObj.response) {
      out.finalResponse = resObj.response
    }
    if (typeof resObj.error === 'string' && resObj.error && !resObj.response) {
      out.error = resObj.error
    } else if (
      typeof resObj.status === 'string' &&
      !/^SUCCESS$/i.test(resObj.status) &&
      !resObj.response
    ) {
      out.error = `AGY 执行异常结束（状态：${resObj.status}）`
    }
    const parsedUsage = parseUsageObject(resObj.usage, resObj.duration_seconds, resObj.duration_ms)
    if (parsedUsage) out.usage = parsedUsage
    return out
  }

  // 2. DSH CLI NDJSON schema (`type`: 'session' | 'status' | 'delta' | 'tool_call' | 'tool_result' | 'final')
  if (ev.type === 'session') {
    out.statusPhase = '正在思考…'
    return out
  }
  if (ev.type === 'status' && typeof ev.phase === 'string') {
    const ph = ev.phase.toLowerCase()
    if (ph === 'turn_start' || ph === 'step_start') {
      out.statusPhase = '正在思考…'
    } else if (ph === 'turn_end' && ev.reason && typeof ev.reason === 'object') {
      const r = ev.reason as { kind?: string; error?: { message?: string; code?: string } }
      if (r.kind === 'error' && r.error) {
        out.error = r.error.message || r.error.code || 'DSH 运行失败'
      }
    }
    return out
  }
  if (ev.type === 'delta') {
    const channel = String(ev.channel || ev.kind || '').toLowerCase()
    const chunk =
      typeof ev.delta === 'string'
        ? ev.delta
        : typeof ev.text === 'string'
          ? ev.text
          : typeof ev.thinking === 'string'
            ? ev.thinking
            : ''
    if (channel === 'thinking' || channel === 'reasoning' || typeof ev.thinking === 'string') {
      if (chunk) {
        out.thinking = chunk
        out.isSnapshot = false
      }
    } else if (chunk) {
      out.text = chunk
      out.isSnapshot = false
    }
    return out
  }
  if ((ev.type === 'tool_call' || ev.type === 'tool_start') && typeof ev.toolName === 'string') {
    out.toolCallId = typeof ev.toolCallId === 'string' ? ev.toolCallId : typeof ev.id === 'string' ? ev.id : undefined
    out.toolName = ev.toolName
    out.toolArgs = extractToolArgsPreview(ev.args ?? ev.input ?? ev.argsPreview)
    out.toolCalls = [{ id: out.toolCallId, name: out.toolName, argsPreview: out.toolArgs }]
    return out
  }
  if ((ev.type === 'tool_result' || ev.type === 'tool_end') && (typeof ev.toolName === 'string' || typeof ev.tool_name === 'string')) {
    out.toolResultId =
      typeof ev.toolCallId === 'string'
        ? ev.toolCallId
        : typeof ev.tool_use_id === 'string'
          ? ev.tool_use_id
          : typeof ev.id === 'string'
            ? ev.id
            : undefined
    out.toolResultName = typeof ev.toolName === 'string' ? ev.toolName : (ev.tool_name as string)
    out.toolResultSummary =
      typeof ev.summary === 'string'
        ? ev.summary
        : summarizeToolResultContent(ev.result ?? ev.output ?? ev.content) || '已完成'
    out.toolResultError = Boolean(ev.isError || ev.is_error || ev.error)
    return out
  }
  if (ev.type === 'final') {
    if (ev.reason && typeof ev.reason === 'object') {
      const r = ev.reason as { kind?: string; error?: { message?: string; code?: string } }
      if (r.kind === 'error' && r.error) {
        out.error = r.error.message || r.error.code || 'DSH 运行失败'
        return out
      }
    }
    if (typeof ev.text === 'string' && ev.text) {
      out.finalResponse = ev.text
    }
    const finalUsage = parseUsageObject(ev.usage, ev.duration_seconds, ev.duration_ms)
    if (finalUsage) out.usage = finalUsage
    return out
  }

  // 3. Codex CLI & Claude/Anthropic error / turn.failed events
  if (ev.type === 'error') {
    if (typeof ev.message === 'string' && ev.message) {
      out.error = ev.message
      return out
    }
    if (ev.error && typeof ev.error === 'object') {
      const errObj = ev.error as { message?: string; type?: string }
      out.error = errObj.message || errObj.type || 'CLI 执行返回错误'
      return out
    }
  }
  if (ev.type === 'turn.failed' && ev.error && typeof ev.error === 'object') {
    const errObj = ev.error as { message?: string }
    out.error = errObj.message || 'Codex 运行失败'
    return out
  }
  if (ev.type === 'turn.started') {
    out.statusPhase = '正在思考…'
    return out
  }

  // 4. Claude / Qoder / WorkBuddy stream_event wrapper (`--include-partial-messages`)
  if (ev.type === 'stream_event' && ev.event && typeof ev.event === 'object') {
    const inner = ev.event as Record<string, unknown>
    const innerType = inner.type
    if (innerType === 'message_start' && inner.message && typeof inner.message === 'object') {
      const msg = inner.message as { id?: unknown; model?: unknown; usage?: unknown }
      out.isMessageStart = true
      if (typeof msg.id === 'string') out.messageId = msg.id
      if (typeof msg.model === 'string') out.model = msg.model
      out.statusPhase = '正在思考…'
      const msgUsage = parseUsageObject(msg.usage)
      if (msgUsage) out.usage = msgUsage
      return out
    }
    if (innerType === 'content_block_start' && inner.content_block && typeof inner.content_block === 'object') {
      const cb = inner.content_block as Record<string, unknown>
      if (cb.type === 'thinking') {
        out.statusPhase = '正在思考…'
        if (typeof cb.thinking === 'string' && cb.thinking) {
          out.thinking = cb.thinking
          out.isSnapshot = false
        }
      } else if (cb.type === 'text') {
        out.statusPhase = '正在撰写回复…'
        if (typeof cb.text === 'string' && cb.text) {
          out.text = cb.text
          out.isSnapshot = false
        }
      } else if (cb.type === 'tool_use' && typeof cb.name === 'string') {
        const toolCallId = typeof cb.id === 'string' ? cb.id : undefined
        const argsPreview = extractToolArgsPreview(cb.input)
        out.toolCallId = toolCallId
        out.toolName = cb.name
        if (argsPreview) out.toolArgs = argsPreview
        out.toolCalls = [{ id: toolCallId, name: cb.name, argsPreview }]
      }
      return out
    }
    if (innerType === 'content_block_delta' && inner.delta && typeof inner.delta === 'object') {
      const d = inner.delta as { type?: string; text?: string; thinking?: string }
      if (d.type === 'thinking_delta' && d.thinking) {
        out.thinking = d.thinking
        out.isSnapshot = false
      } else if (d.type === 'text_delta' && d.text) {
        out.text = d.text
        out.isSnapshot = false
      }
      // input_json_delta is ignored here; tool input preview arrives in assistant snapshot
      return out
    }
    if (innerType === 'message_delta') {
      const parsedUsage = parseUsageObject(inner.usage)
      if (parsedUsage) out.usage = parsedUsage
      return out
    }
    return out
  }

  // 5. Gemini CLI `message` / `tool_use` / `tool_result` NDJSON events
  if (ev.type === 'message' && ev.role === 'assistant') {
    const content = typeof ev.content === 'string' ? ev.content : typeof ev.text === 'string' ? ev.text : ''
    if (content) {
      out.text = content
      out.isSnapshot = ev.delta !== true
    }
    return out
  }
  if (ev.type === 'tool_use' && typeof ev.tool_name === 'string') {
    out.toolCallId = typeof ev.tool_id === 'string' ? ev.tool_id : undefined
    out.toolName = ev.tool_name
    out.toolArgs = extractToolArgsPreview(ev.parameters ?? ev.input)
    out.toolCalls = [{ id: out.toolCallId, name: out.toolName, argsPreview: out.toolArgs }]
    return out
  }
  if (ev.type === 'tool_result' && typeof ev.tool_id === 'string') {
    out.toolResultId = ev.tool_id
    out.toolResultName = typeof ev.tool_name === 'string' ? ev.tool_name : undefined
    out.toolResultSummary =
      summarizeToolResultContent(ev.output ?? ev.content) ||
      (ev.status === 'error' ? '调用失败' : '已完成')
    out.toolResultError = ev.status === 'error' || ev.is_error === true
    return out
  }

  // 6. Claude / Qoder / WorkBuddy / Codex `system`, `assistant`, `user`, `content_block_delta`, `item.*`, `result`
  if (ev.type === 'system') {
    if (typeof ev.model === 'string') out.model = ev.model
    if (ev.subtype === 'init') out.statusPhase = '正在思考…'
    if (ev.subtype === 'api_retry') out.statusPhase = '正在重试连接模型…'
  }
  if (ev.type === 'assistant' && ev.message && typeof ev.message === 'object') {
    const msg = ev.message as {
      id?: string
      model?: string
      usage?: unknown
      content?: Array<{
        type?: string
        id?: string
        text?: string
        thinking?: string
        name?: string
        input?: unknown
      }>
    }
    out.isSnapshot = true
    if (typeof msg.id === 'string') out.messageId = msg.id
    if (typeof msg.model === 'string') out.model = msg.model
    const collectedTools: Array<{ id?: string; name: string; argsPreview?: string }> = []
    for (const part of msg.content ?? []) {
      if (part.type === 'text' && part.text) out.text = (out.text ?? '') + part.text
      if (part.type === 'thinking' && part.thinking) out.thinking = (out.thinking ?? '') + part.thinking
      if (part.type === 'tool_use' && part.name) {
        const preview = extractToolArgsPreview(part.input)
        collectedTools.push({ id: part.id, name: part.name, argsPreview: preview })
        out.toolCallId = part.id
        out.toolName = part.name
        if (preview) out.toolArgs = preview
      }
    }
    if (collectedTools.length > 0) {
      out.toolCalls = collectedTools
    }
    const parsedUsage = parseUsageObject(msg.usage ?? ev.usage)
    if (parsedUsage) out.usage = parsedUsage
    return out
  }
  if (ev.type === 'user' && ev.message && typeof ev.message === 'object') {
    const msg = ev.message as {
      content?: Array<{ type?: string; tool_use_id?: string; content?: unknown; is_error?: boolean }>
    }
    if (Array.isArray(msg.content)) {
      const tr = msg.content.find((part) => part.type === 'tool_result')
      if (tr) {
        out.toolResultId = tr.tool_use_id
        out.toolResultSummary = summarizeToolResultContent(tr.content) || '已完成'
        out.toolResultError = Boolean(tr.is_error)
      }
    }
    return out
  }
  if (ev.type === 'content_block_delta' && ev.delta && typeof ev.delta === 'object') {
    const d = ev.delta as { type?: string; text?: string; thinking?: string }
    if (d.type === 'thinking_delta' && d.thinking) {
      out.thinking = d.thinking
      out.isSnapshot = false
    } else if (d.type === 'text_delta' && d.text) {
      out.text = d.text
      out.isSnapshot = false
    } else if (d.text && d.type !== 'input_json_delta') {
      out.text = d.text
      out.isSnapshot = false
    }
    return out
  }
  if (ev.type === 'item.started' && ev.item && typeof ev.item === 'object') {
    const item = ev.item as { id?: string; type?: string; command?: string; query?: string; tool?: string; server?: string }
    if (item.type === 'reasoning') {
      out.statusPhase = '正在思考…'
    } else if (
      item.type === 'command_execution' ||
      item.type === 'web_search' ||
      item.type === 'mcp_tool_call' ||
      item.type === 'file_change'
    ) {
      const tName = item.tool || item.type
      const tArgs = item.query || item.command || item.server || ''
      out.toolCallId = item.id
      out.toolName = tName
      out.toolArgs = tArgs.slice(0, 80)
      out.toolCalls = [{ id: item.id, name: tName, argsPreview: out.toolArgs }]
    }
    return out
  }
  if (ev.type === 'item.delta' && ev.item && typeof ev.item === 'object') {
    const item = ev.item as { type?: string; delta?: string; text?: string }
    const chunk = item.delta ?? item.text ?? ''
    if (item.type === 'reasoning' && chunk) {
      out.thinking = chunk
      out.isSnapshot = false
    } else if (chunk) {
      out.text = chunk
      out.isSnapshot = false
    }
    return out
  }
  if (ev.type === 'item.completed' && ev.item && typeof ev.item === 'object') {
    const item = ev.item as {
      id?: string
      type?: string
      text?: string
      name?: string
      tool?: string
      status?: string
      aggregated_output?: string
      exit_code?: number
    }
    if (item.type === 'agent_message' && item.text) {
      out.text = item.text
      out.isSnapshot = true
    } else if (item.type === 'reasoning' && item.text) {
      out.thinking = item.text
      out.isSnapshot = true
    } else if (
      item.type === 'command_execution' ||
      item.type === 'web_search' ||
      item.type === 'mcp_tool_call' ||
      item.type === 'file_change'
    ) {
      out.toolResultId = item.id
      out.toolResultName = item.tool || item.type
      out.toolResultSummary =
        typeof item.aggregated_output === 'string' && item.aggregated_output.trim()
          ? item.aggregated_output.trim().slice(0, 80)
          : item.status || '已完成'
      out.toolResultError = item.status === 'failed' || (typeof item.exit_code === 'number' && item.exit_code !== 0)
    }
    return out
  }
  if (ev.type === 'turn.completed' || ev.type === 'result') {
    if (ev.is_error === true) {
      const errs = Array.isArray(ev.errors)
        ? ev.errors.map((e) => (typeof e === 'string' ? e : '')).filter(Boolean)
        : []
      const rawErr =
        errs.join('; ') ||
        (typeof ev.result === 'string' ? ev.result : '') ||
        'CLI 执行返回错误'
      out.error = rawErr
      return out
    }
    if (typeof ev.result === 'string') {
      out.finalResponse = ev.result
    }
    let modelWindow: number | undefined
    if (ev.modelUsage && typeof ev.modelUsage === 'object') {
      const firstEntry = Object.values(ev.modelUsage as Record<string, unknown>).find(
        (v) => v && typeof v === 'object'
      ) as Record<string, unknown> | undefined
      const cw = readNum(firstEntry, ['contextWindow', 'context_window', 'maxContextTokens'])
      if (cw > 0) modelWindow = cw
    }
    const parsedUsage = parseUsageObject(ev.usage, ev.duration_seconds, ev.duration_ms)
    if (parsedUsage) {
      if (modelWindow && !parsedUsage.contextWindowTokens) {
        parsedUsage.contextWindowTokens = modelWindow
      }
      out.usage = parsedUsage
    } else if (modelWindow) {
      out.usage = {
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        contextWindowTokens: modelWindow
      }
    }
    return out
  }

  if (typeof ev.delta === 'string') out.text = ev.delta
  if (!out.text && typeof ev.text === 'string') out.text = ev.text
  const topUsage = parseUsageObject(ev.usage, ev.duration_seconds, ev.duration_ms)
  if (topUsage) out.usage = topUsage
  return out
}

/**
 * Merges an incremental delta or full message snapshot into the current turn
 * and global accumulators without duplicating text already streamed.
 */
export function mergeStreamOrSnapshotChunk(params: {
  turnBuf: string
  globalBuf: string
  incoming: string
  isSnapshot?: boolean
}): { append: string; nextTurnBuf: string; nextGlobalBuf: string } {
  const { turnBuf, globalBuf, incoming, isSnapshot } = params
  if (!incoming) {
    return { append: '', nextTurnBuf: turnBuf, nextGlobalBuf: globalBuf }
  }
  if (!isSnapshot) {
    return {
      append: incoming,
      nextTurnBuf: turnBuf + incoming,
      nextGlobalBuf: globalBuf + incoming
    }
  }
  if (!turnBuf) {
    if (globalBuf.endsWith(incoming)) {
      return { append: '', nextTurnBuf: incoming, nextGlobalBuf: globalBuf }
    }
    return {
      append: incoming,
      nextTurnBuf: incoming,
      nextGlobalBuf: globalBuf + incoming
    }
  }
  if (incoming === turnBuf || turnBuf.includes(incoming) || globalBuf.endsWith(incoming)) {
    return { append: '', nextTurnBuf: turnBuf, nextGlobalBuf: globalBuf }
  }
  if (incoming.startsWith(turnBuf) && incoming.length > turnBuf.length) {
    const tail = incoming.slice(turnBuf.length)
    return {
      append: tail,
      nextTurnBuf: incoming,
      nextGlobalBuf: globalBuf + tail
    }
  }
  return { append: '', nextTurnBuf: turnBuf, nextGlobalBuf: globalBuf }
}

export class CliSubprocessRunner {
  async run(backend: AgentBackendInfo, req: AgentExecutionRequest): Promise<AgentExecutionResult> {
    const mapped = mapReasoningLevel(
      backend.id,
      req.selection.reasoning,
      resolveExecutableModelId(backend.models, req.selection.model, req.selection.reasoning)
    )
    if (mapped.mappedNote) {
      req.onEvent({ requestId: req.requestId, type: 'status', status: mapped.mappedNote })
    }

    const isNativeResume = Boolean(
      req.sessionId && req.resumeNativeSession && supportsNativeCliSessionResume(backend.id)
    )
    const combinedPrompt = isNativeResume
      ? (req.deltaUserPrompt ?? req.userPrompt)
      : `${req.systemPrompt}\n\n---\n\n${req.userPrompt}`
    const built = buildCliCommandArgs({
      backend,
      req,
      combinedPrompt,
      mappedNativeReasoning: mapped.nativeValue
    })

    req.onEvent({ requestId: req.requestId, type: 'status', status: `正在调用 ${backend.name}...` })

    return new Promise((resolve, reject) => {
      const startedAt = Date.now()
      let settled = false
      const cleanupTempFile = () => {
        const paths = new Set<string>([
          ...(built.tempPromptFile ? [built.tempPromptFile] : []),
          ...(built.tempFiles ?? [])
        ])
        for (const p of paths) {
          try {
            if (fs.existsSync(p)) {
              fs.unlinkSync(p)
            }
          } catch {
            // ignore cleanup failure
          }
        }
      }

      if (req.signal?.aborted) {
        cleanupTempFile()
        reject(new Error('用户已停止生成'))
        return
      }

      let child: ChildProcess
      try {
        child = spawn(built.cmd, built.args, {
          cwd: req.projectRoot,
          env: built.env,
          stdio: ['pipe', 'pipe', 'pipe'],
          windowsHide: true
        })
      } catch (err) {
        cleanupTempFile()
        reject(err)
        return
      }

      let fullText = ''
      let rawGlobalText = ''
      let thinkingText = ''
      let turnStreamedText = ''
      let turnStreamedThinking = ''
      let currentMessageId = ''
      const thinkSplitter = new StreamingThinkingTagParser()
      const emitCleanTextChunks = (chunks: ReturnType<StreamingThinkingTagParser['push']>) => {
        for (const chunk of chunks) {
          if (!chunk.delta) continue
          if (chunk.kind === 'thinking') {
            if (!thinkingText) {
              req.onEvent({ requestId: req.requestId, type: 'status', status: '正在思考…' })
            }
            thinkingText += chunk.delta
            req.onEvent({ requestId: req.requestId, type: 'thinking_delta', delta: chunk.delta })
          } else {
            if (!fullText) {
              req.onEvent({ requestId: req.requestId, type: 'status', status: '正在撰写回复…' })
            }
            fullText += chunk.delta
            req.onEvent({ requestId: req.requestId, type: 'text_delta', delta: chunk.delta })
          }
        }
      }
      const toolLogs: ChatToolLogItem[] = []
      const toolIdToName = new Map<string, string>()
      let sessionId = req.sessionId
      let reportedModel = built.effectiveModel || req.selection.model || ''
      let stdoutBuf = ''
      let stderrBuf = ''
      let lastJsonError = ''
      let hasErrorResult = false

      const emitUsageTelemetry = (usage: NonNullable<ParsedCliJsonEvent['usage']>) => {
        const contextWindowTokens = resolveContextWindow(
          backend.id,
          reportedModel,
          usage.contextWindowTokens ?? req.selection.contextWindowOverride
        )
        const reportedTotal = usage.inputTokens + usage.outputTokens
        const ratio =
          usage.contextUsageRatio !== undefined && reportedTotal === 0
            ? Number(Math.min(1, usage.contextUsageRatio).toFixed(4))
            : contextWindowTokens > 0
              ? Number(Math.min(1, reportedTotal / contextWindowTokens).toFixed(4))
              : 0
        const totalUsed =
          reportedTotal > 0
            ? reportedTotal
            : usage.contextUsageRatio && contextWindowTokens > 0
              ? Math.round(usage.contextUsageRatio * contextWindowTokens)
              : 0
        const durationMs = usage.durationMs ?? Math.max(200, Date.now() - startedAt)
        const tokensPerSecond =
          usage.outputTokens > 0
            ? Number((usage.outputTokens / Math.max(durationMs / 1000, 0.05)).toFixed(1))
            : 0
        const isAnthropicStyleNetInput =
          backend.id === 'claude-cli' ||
          usage.cacheReadTokens > usage.inputTokens ||
          (usage.cacheWriteTokens > 0 &&
            (backend.id === 'workbuddy-cn-cli' || backend.id === 'workbuddy-intl-cli'))
        const cacheDenom = isAnthropicStyleNetInput
          ? usage.inputTokens + usage.cacheReadTokens + usage.cacheWriteTokens
          : Math.max(usage.inputTokens, usage.cacheReadTokens)
        const cacheHitRate =
          usage.cacheReadTokens > 0 && cacheDenom > 0
            ? Number(Math.min(1, usage.cacheReadTokens / cacheDenom).toFixed(4))
            : usage.cacheWriteTokens > 0
              ? 0
              : undefined

        const snapshot: AgentTelemetrySnapshot = {
          backendId: backend.id,
          model: reportedModel,
          contextUsedTokens: totalUsed,
          contextWindowTokens,
          contextUsageRatio: ratio,
          cacheReadTokens: usage.cacheReadTokens,
          cacheWriteTokens: usage.cacheWriteTokens,
          inputTokens: usage.inputTokens,
          outputTokens: usage.outputTokens,
          cacheHitRate,
          tokensPerSecond,
          isEstimated: false,
          sourceLabel: `${backend.name} 真实返回`,
          updatedAt: Date.now()
        }
        req.onEvent({ requestId: req.requestId, type: 'telemetry', telemetry: snapshot })
      }

      const upsertToolLog = (toolCallId: string | undefined, toolName: string, argsPreview?: string) => {
        const cleanDetail = (argsPreview || '').trim()
        if (toolCallId) {
          toolIdToName.set(toolCallId, toolName)
          const existing = toolLogs.find((t) => t.id === toolCallId)
          if (existing) {
            if (cleanDetail && !existing.detail) {
              existing.detail = cleanDetail
              req.onEvent({
                requestId: req.requestId,
                type: 'tool_call',
                toolCallId,
                toolName,
                argsPreview: cleanDetail
              })
            }
            return
          }
        }
        toolLogs.push({
          id: toolCallId,
          toolName,
          detail: cleanDetail,
          status: 'running',
          startedAt: Date.now()
        })
        req.onEvent({
          requestId: req.requestId,
          type: 'status',
          status: formatLiveToolStatus(toolName, cleanDetail)
        })
        req.onEvent({
          requestId: req.requestId,
          type: 'tool_call',
          toolCallId,
          toolName,
          argsPreview: cleanDetail
        })
      }

      const resolveToolLog = (
        toolResultId: string | undefined,
        toolResultName: string | undefined,
        summary: string,
        isError = false
      ) => {
        const now = Date.now()
        let entry: ChatToolLogItem | undefined
        if (toolResultId) {
          entry = toolLogs.find((t) => t.id === toolResultId)
        }
        if (!entry && toolResultName) {
          for (let i = toolLogs.length - 1; i >= 0; i--) {
            if (toolLogs[i].toolName === toolResultName && toolLogs[i].status === 'running') {
              entry = toolLogs[i]
              break
            }
          }
        }
        const resolvedName = entry?.toolName || (toolResultId ? toolIdToName.get(toolResultId) : undefined) || toolResultName || 'tool'
        if (entry) {
          entry.status = isError ? 'error' : 'done'
          entry.finishedAt = now
          if (summary && !entry.detail) entry.detail = summary
        } else {
          toolLogs.push({
            id: toolResultId,
            toolName: resolvedName,
            detail: summary,
            status: isError ? 'error' : 'done',
            startedAt: now,
            finishedAt: now
          })
        }
        req.onEvent({
          requestId: req.requestId,
          type: 'tool_result',
          toolCallId: toolResultId,
          toolName: resolvedName,
          summary,
          isError
        })
      }

      const handleParsedLine = (line: string) => {
        if (!line) return
        try {
          const ev = JSON.parse(line) as Record<string, unknown>
          const parsed = extractEventPayloadFromJson(ev)
          if (parsed.sessionId) {
            sessionId = parsed.sessionId
            req.onEvent({ requestId: req.requestId, type: 'session', sessionId })
          }
          if (parsed.model) {
            reportedModel = parsed.model
          }
          if (parsed.isMessageStart || (parsed.messageId && parsed.messageId !== currentMessageId)) {
            if (parsed.messageId) {
              currentMessageId = parsed.messageId
            }
            turnStreamedText = ''
            turnStreamedThinking = ''
          }
          if (parsed.error) {
            hasErrorResult = true
            lastJsonError = parsed.error
          }
          if (parsed.statusPhase && !hasErrorResult) {
            req.onEvent({ requestId: req.requestId, type: 'status', status: parsed.statusPhase })
          }
          if (parsed.thinking && !hasErrorResult) {
            const mergedThinking = mergeStreamOrSnapshotChunk({
              turnBuf: turnStreamedThinking,
              globalBuf: thinkingText,
              incoming: parsed.thinking,
              isSnapshot: parsed.isSnapshot
            })
            turnStreamedThinking = mergedThinking.nextTurnBuf
            thinkingText = mergedThinking.nextGlobalBuf
            if (mergedThinking.append) {
              req.onEvent({ requestId: req.requestId, type: 'status', status: '正在思考…' })
              req.onEvent({ requestId: req.requestId, type: 'thinking_delta', delta: mergedThinking.append })
            }
          }
          if (parsed.text && !hasErrorResult) {
            const mergedText = mergeStreamOrSnapshotChunk({
              turnBuf: turnStreamedText,
              globalBuf: rawGlobalText,
              incoming: parsed.text,
              isSnapshot: parsed.isSnapshot
            })
            turnStreamedText = mergedText.nextTurnBuf
            if (mergedText.append) {
              rawGlobalText = mergedText.nextGlobalBuf
              emitCleanTextChunks(thinkSplitter.push(mergedText.append))
            }
          } else if (parsed.finalResponse && !fullText.trim() && !hasErrorResult) {
            if (!rawGlobalText.trim()) {
              rawGlobalText = parsed.finalResponse
              emitCleanTextChunks(thinkSplitter.push(parsed.finalResponse))
            } else {
              const { text: cleanFinal } = extractThinkingTags(parsed.finalResponse)
              if (cleanFinal.trim()) {
                emitCleanTextChunks([{ kind: 'text', delta: cleanFinal }])
              }
            }
          }
          if (parsed.toolCalls && parsed.toolCalls.length > 0 && !hasErrorResult) {
            for (const tc of parsed.toolCalls) {
              upsertToolLog(tc.id, tc.name, tc.argsPreview)
            }
          } else if (parsed.toolName && !hasErrorResult) {
            upsertToolLog(parsed.toolCallId, parsed.toolName, parsed.toolArgs)
          }
          if ((parsed.toolResultId || parsed.toolResultName) && !hasErrorResult) {
            resolveToolLog(
              parsed.toolResultId,
              parsed.toolResultName,
              parsed.toolResultSummary || '已完成',
              parsed.toolResultError
            )
          }
          if (parsed.usage && !hasErrorResult) {
            emitUsageTelemetry(parsed.usage)
          }
        } catch {
          rawGlobalText += line + '\n'
          emitCleanTextChunks(thinkSplitter.push(line + '\n'))
        }
      }

      const onAbort = () => {
        if (settled) return
        settled = true
        killProcessTree(child, () => {
          cleanupTempFile()
          reject(new Error('用户已停止生成'))
        })
      }
      req.signal?.addEventListener('abort', onAbort, { once: true })

      child.stdout?.on('data', (chunk: Buffer) => {
        if (settled) return
        stdoutBuf += chunk.toString('utf8')
        const lines = stdoutBuf.split(/\r?\n/)
        stdoutBuf = lines.pop() ?? ''

        for (const rawLine of lines) {
          handleParsedLine(rawLine.trim())
        }
      })

      child.stderr?.on('data', (chunk: Buffer) => {
        if (settled) return
        stderrBuf += chunk.toString('utf8')
      })

      child.on('error', (err) => {
        req.signal?.removeEventListener('abort', onAbort)
        cleanupTempFile()
        if (settled) return
        settled = true
        req.onEvent({ requestId: req.requestId, type: 'error', message: err.message })
        reject(err)
      })

      child.on('close', (code) => {
        req.signal?.removeEventListener('abort', onAbort)
        cleanupTempFile()
        if (settled) return
        settled = true
        if (stdoutBuf.trim()) {
          handleParsedLine(stdoutBuf.trim())
        }
        emitCleanTextChunks(thinkSplitter.flush())
        if (hasErrorResult || (code !== 0 && !fullText.trim())) {
          const rawErr = lastJsonError || stderrBuf.trim() || fullText.trim() || `Agent 进程退出（代码 ${code}）`
          const friendly = formatFriendlyCliError(backend.id, rawErr)
          req.onEvent({ requestId: req.requestId, type: 'error', message: friendly })
          reject(new Error(friendly))
          return
        }
        if (!fullText.trim()) {
          const stderrSnippet = stderrBuf.trim().replace(/\s+/g, ' ').slice(0, 260)
          const emptyMsg = stderrSnippet
            ? `模型已完成思考但未返回正文回复（${stderrSnippet}），请点击「重新生成」重试或切换模型。`
            : '模型已完成思考但未返回正文回复（可能因工具权限受限或请求被中断），请点击「重新生成」重试或切换模型。'
          req.onEvent({ requestId: req.requestId, type: 'error', message: emptyMsg })
          reject(new Error(emptyMsg))
          return
        }
        const finishedAt = Date.now()
        for (const item of toolLogs) {
          if (item.status === 'running') {
            item.status = 'done'
            item.finishedAt = finishedAt
          }
        }
        const durationMs = Math.max(finishedAt - startedAt, 1)
        req.onEvent({ requestId: req.requestId, type: 'done', fullText, thinkingText })
        resolve({ fullText, thinkingText, sessionId, toolLogs, durationMs })
      })

      child.stdin?.on('error', () => {
        // Ignore EPIPE when CLI exits immediately before consuming stdin
      })
      if (!built.promptDeliveredViaArg) {
        const stdinPrompt =
          built.stdinPrompt ?? appendImagePromptNotice(combinedPrompt, req.imageAttachments)
        child.stdin?.write(stdinPrompt, 'utf8')
      }
      child.stdin?.end()
    })
  }
}
