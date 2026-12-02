import { execFile, spawn } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import type { AgentBackendInfo, AgentBridgePaths, AppConfig, ReasoningLevel } from '@shared/types'
import { getDefaultLoginCommandLabel } from '@shared/agent-connect'
import { parseModelEffortVariant, REASONING_ORDER, sortReasoningLevels } from '@shared/model-families'

export interface CustomAgentOverrideEntry {
  id: string
  name?: string
  description?: string
  kind?: 'acp' | 'cli'
  executablePath?: string
  models?: string[]
  supportedReasoning?: ReasoningLevel[]
  supportsStreamingThinking?: boolean
  env?: Record<string, string>
  customArgs?: string[]
  enabled?: boolean
}

export interface CustomApiProviderImportEntry {
  presetId: string
  baseUrl?: string
  apiKey?: string
  apiKeyEnv?: string
  apiKeyImported?: boolean
  endpointId?: string
  models?: string[]
  supportedReasoning?: ReasoningLevel[]
  contextWindowTokens?: number
  enabled?: boolean
}

export interface CustomDefaultSelectionEntry {
  backendId?: string
  model?: string
  reasoning?: ReasoningLevel
  force?: boolean
}

export interface CustomAgentsFileSchema {
  agents?: CustomAgentOverrideEntry[]
  apiProviders?: CustomApiProviderImportEntry[]
  defaultSelection?: CustomDefaultSelectionEntry
}

function sanitizeSocksEnv(baseEnv: NodeJS.ProcessEnv, extraEnv?: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...baseEnv }
  for (const key of ['all_proxy', 'ALL_PROXY', 'https_proxy', 'HTTPS_PROXY', 'http_proxy', 'HTTP_PROXY']) {
    const val = env[key]
    if (val && /^socks/i.test(val.trim())) {
      delete env[key]
    }
  }
  if (extraEnv) {
    for (const [k, v] of Object.entries(extraEnv)) {
      if (v === undefined || v === '') {
        delete env[k]
      } else {
        env[k] = v
      }
    }
  }
  return env
}

function execAsync(
  cmd: string,
  args: string[],
  timeoutMs = 12000,
  env?: NodeJS.ProcessEnv
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    try {
      execFile(
        cmd,
        args,
        { timeout: timeoutMs, windowsHide: true, maxBuffer: 4 * 1024 * 1024, env },
        (err, stdout, stderr) => {
          resolve({
            code: err ? 1 : 0,
            stdout: stdout?.toString() ?? '',
            stderr: stderr?.toString() ?? ''
          })
        }
      )
    } catch (err) {
      resolve({
        code: 1,
        stdout: '',
        stderr: err instanceof Error ? err.message : String(err)
      })
    }
  })
}

async function whereBinary(names: string[]): Promise<string | null> {
  for (const name of names) {
    const res = await execAsync('where.exe', [name], 5000)
    if (res.code === 0 && res.stdout.trim()) {
      const lines = res.stdout
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean)
      const preferred = lines.find((l) => /\.(exe|cmd|bat)$/i.test(l)) ?? lines[0]
      if (preferred && fs.existsSync(preferred)) return preferred
    }
  }
  return null
}

function checkKnownPaths(candidates: string[]): string | null {
  for (const c of candidates) {
    if (c && fs.existsSync(c)) return c
  }
  return null
}

async function findRegistryInstallRoots(): Promise<string[]> {
  const regKeys = [
    'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
    'HKLM\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
    'HKLM\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall'
  ]
  const matchPattern = 'workbuddy|codebuddy|deepseek|harness|qoder|antigravity|agy|codex|openai|claude|gemini'
  const psScript = [
    '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8;',
    '$OutputEncoding = [System.Text.Encoding]::UTF8;',
    '$paths = @();',
    ...regKeys.map((k) => {
      const psPath = k.replace(/^HKCU\\/, 'HKCU:\\').replace(/^HKLM\\/, 'HKLM:\\')
      return `if (Test-Path '${psPath}') { Get-ChildItem '${psPath}' -ErrorAction SilentlyContinue | ForEach-Object { $p = Get-ItemProperty $_.PSPath -ErrorAction SilentlyContinue; if ($p.DisplayName -match '${matchPattern}' -or $p.InstallLocation -match '${matchPattern}') { if ($p.InstallLocation) { $paths += $p.InstallLocation }; if ($p.DisplayIcon) { $paths += (Split-Path ($p.DisplayIcon -replace ',.*$','') -Parent) } } } };`
    }),
    '$paths | Select-Object -Unique | Write-Output'
  ].join(' ')

  const res = await execAsync('powershell.exe', ['-NoProfile', '-Command', psScript], 10000)
  if (res.code !== 0 || !res.stdout.trim()) return []
  const roots = new Set<string>()
  for (const rawLine of res.stdout.split(/\r?\n/)) {
    const clean = rawLine.trim().replace(/^"|"$/g, '')
    if (clean && fs.existsSync(clean)) {
      roots.add(clean)
    }
  }
  return Array.from(roots)
}

function expandWindowsEnvVars(raw: string, env: NodeJS.ProcessEnv = process.env): string {
  return raw.replace(/%([^%]+)%/g, (full, name: string) => {
    const direct = env[name]
    if (direct) return direct
    const lower = name.toLowerCase()
    for (const [k, v] of Object.entries(env)) {
      if (k.toLowerCase() === lower && v) return v
    }
    return full
  })
}

export async function readFreshWindowsEnvPaths(
  env: NodeJS.ProcessEnv = process.env,
  homeDir: string = os.homedir()
): Promise<string[]> {
  const localApp = env.LOCALAPPDATA || ''
  const appData = env.APPDATA || ''
  const staticDirs = [
    ...(env.PATH || '').split(';'),
    appData ? path.join(appData, 'npm') : '',
    localApp ? path.join(localApp, 'pnpm') : '',
    localApp ? path.join(localApp, 'Volta', 'bin') : '',
    localApp ? path.join(localApp, 'Microsoft', 'WinGet', 'Links') : '',
    path.join(homeDir, 'scoop', 'shims'),
    path.join(homeDir, '.bun', 'bin'),
    path.join(homeDir, '.cargo', 'bin'),
    path.join(homeDir, '.local', 'bin')
  ]

  const regDirs: string[] = []
  if (process.platform === 'win32') {
    const regPs = [
      '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8;',
      '$OutputEncoding = [System.Text.Encoding]::UTF8;',
      'foreach ($k in @("HKCU:\\Environment", "HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment")) {',
      '  $val = (Get-ItemProperty -Path $k -Name Path -ErrorAction SilentlyContinue).Path;',
      '  if ($val) { Write-Output $val }',
      '}'
    ].join(' ')
    const regRes = await execAsync('powershell.exe', ['-NoProfile', '-Command', regPs], 5000)
    if (regRes.code === 0 && regRes.stdout.trim()) {
      for (const line of regRes.stdout.split(/\r?\n/)) {
        const expanded = expandWindowsEnvVars(line.trim(), env)
        for (const seg of expanded.split(';')) {
          const clean = seg.trim().replace(/^"|"$/g, '')
          if (clean) regDirs.push(clean)
        }
      }
    }
  }

  const seen = new Set<string>()
  const result: string[] = []
  for (const rawDir of [...staticDirs, ...regDirs]) {
    const clean = rawDir.trim().replace(/^"|"$/g, '')
    if (!clean) continue
    const key = clean.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    result.push(clean)
  }
  return result
}

export function findBinaryInSearchDirs(names: string[], dirs: string[]): string | null {
  for (const dir of dirs) {
    if (!dir) continue
    for (const name of names) {
      const candidate = path.join(dir, name)
      try {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
          return candidate
        }
      } catch {
        // ignore stat errors
      }
    }
  }
  return null
}

export function findNewestCodexDesktopBinary(localApp: string, homeDir: string): string | null {
  const candidates: Array<{ filePath: string; mtimeMs: number }> = []
  const collectFile = (filePath: string) => {
    try {
      if (fs.existsSync(filePath)) {
        const st = fs.statSync(filePath)
        if (st.isFile()) {
          candidates.push({ filePath, mtimeMs: st.mtimeMs })
        }
      }
    } catch {
      // ignore stat errors
    }
  }

  if (localApp) {
    const codexBinRoot = path.join(localApp, 'OpenAI', 'Codex', 'bin')
    collectFile(path.join(codexBinRoot, 'codex.exe'))
    try {
      if (fs.existsSync(codexBinRoot)) {
        for (const entry of fs.readdirSync(codexBinRoot, { withFileTypes: true })) {
          if (entry.isDirectory()) {
            collectFile(path.join(codexBinRoot, entry.name, 'codex.exe'))
          }
        }
      }
    } catch {
      // ignore readdir failures
    }
  }

  if (candidates.length > 0) {
    candidates.sort((a, b) => b.mtimeMs - a.mtimeMs)
    return candidates[0].filePath
  }

  for (const direct of [
    path.join(homeDir, '.codex', 'bin', 'codex.exe'),
    path.join(homeDir, '.codex', 'bin', 'codex.cmd')
  ]) {
    collectFile(direct)
  }
  if (candidates.length > 0) {
    candidates.sort((a, b) => b.mtimeMs - a.mtimeMs)
    return candidates[0].filePath
  }

  for (const extRoot of [
    path.join(homeDir, '.vscode', 'extensions'),
    path.join(homeDir, '.cursor', 'extensions'),
    path.join(homeDir, '.antigravity', 'extensions')
  ]) {
    try {
      if (!fs.existsSync(extRoot)) continue
      for (const entry of fs.readdirSync(extRoot, { withFileTypes: true })) {
        if (entry.isDirectory() && /^openai\.chatgpt-/i.test(entry.name)) {
          collectFile(path.join(extRoot, entry.name, 'bin', 'windows-x86_64', 'codex.exe'))
        }
      }
    } catch {
      // ignore extension scan errors
    }
  }

  if (candidates.length > 0) {
    candidates.sort((a, b) => b.mtimeMs - a.mtimeMs)
    return candidates[0].filePath
  }
  return null
}

async function findRunningProcessRoots(): Promise<{ exePaths: string[]; roots: string[] }> {
  if (process.platform !== 'win32') return { exePaths: [], roots: [] }
  const psScript =
    "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; $OutputEncoding = [System.Text.Encoding]::UTF8; Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.ProcessName -match 'codex|agy|antigravity|deepseek|dsh|claude|gemini|qoder|workbuddy' -and $_.Path } | Select-Object -ExpandProperty Path -Unique"
  const res = await execAsync('powershell.exe', ['-NoProfile', '-Command', psScript], 8000)
  if (res.code !== 0 || !res.stdout.trim()) return { exePaths: [], roots: [] }

  const exePaths: string[] = []
  const roots = new Set<string>()
  for (const rawLine of res.stdout.split(/\r?\n/)) {
    const clean = rawLine.trim().replace(/^"|"$/g, '')
    if (!clean || !fs.existsSync(clean)) continue
    exePaths.push(clean)
    const dir = path.dirname(clean)
    const parent = path.dirname(dir)
    const grandParent = path.dirname(parent)
    for (const r of [dir, parent, grandParent]) {
      if (r && fs.existsSync(r)) roots.add(r)
    }
  }
  return { exePaths, roots: Array.from(roots) }
}

export function resolveEffectiveExecutable(
  overridePath: string | undefined,
  autoPath: string | null | undefined
): string | undefined {
  if (overridePath && fs.existsSync(overridePath)) return overridePath
  if (autoPath && fs.existsSync(autoPath)) return autoPath
  return overridePath || autoPath || undefined
}

export function saveCustomAgentExecutable(
  appDataRoot: string,
  agentId: string,
  executablePath: string
): void {
  fs.mkdirSync(appDataRoot, { recursive: true })
  const configPath = path.join(appDataRoot, 'custom-agents.json')
  let parsed: { agents?: CustomAgentOverrideEntry[] } = { agents: [] }
  if (fs.existsSync(configPath)) {
    try {
      const raw = JSON.parse(fs.readFileSync(configPath, 'utf8')) as { agents?: CustomAgentOverrideEntry[] }
      if (raw && typeof raw === 'object' && Array.isArray(raw.agents)) {
        parsed = raw
      }
    } catch {
      parsed = { agents: [] }
    }
  }
  const agents = Array.isArray(parsed.agents) ? [...parsed.agents] : []
  const idx = agents.findIndex((a) => a?.id === agentId)
  if (idx >= 0) {
    agents[idx] = { ...agents[idx], id: agentId, executablePath, enabled: true }
  } else {
    agents.push({ id: agentId, executablePath, enabled: true })
  }
  fs.writeFileSync(configPath, JSON.stringify({ ...parsed, agents }, null, 2), 'utf8')
}

export function stripAnsiCodes(text: string): string {
  return text.replace(/\u001b\[[0-9;]*[A-Za-z]/g, '')
}

export function parseWorkBuddyHelpModels(helpText: string): string[] {
  const clean = stripAnsiCodes(helpText).replace(/\s+/g, ' ')
  const match = clean.match(/--model\s+(?:<[^>]+>|\[[^\]]+\])?[\s\S]{0,800}?Currently supported:\s*\(([^)]+)\)/i)
  if (!match?.[1]) return []
  return match[1]
    .split(',')
    .map((s) => s.trim())
    .filter((s) => Boolean(s) && /^[a-z0-9._-]+$/i.test(s))
}

export function resolveNodeForScript(scriptPath: string, whereNode: string | null): { cmd: string; extraEnv?: NodeJS.ProcessEnv } {
  if (whereNode && fs.existsSync(whereNode)) {
    return { cmd: whereNode }
  }
  // Check bundled node.exe near the script (e.g. WorkBuddy / Electron runtime folder)
  let dir = path.dirname(scriptPath)
  for (let i = 0; i < 4; i++) {
    const candidate = path.join(dir, 'node.exe')
    if (fs.existsSync(candidate)) return { cmd: candidate }
    const binCandidate = path.join(dir, 'node', 'node.exe')
    if (fs.existsSync(binCandidate)) return { cmd: binCandidate }
    dir = path.dirname(dir)
  }
  // Fallback to Electron executable running as pure Node
  const execBase = path.basename(process.execPath || '').toLowerCase()
  if (process.execPath && !execBase.startsWith('node')) {
    return { cmd: process.execPath, extraEnv: { ELECTRON_RUN_AS_NODE: '1' } }
  }
  return { cmd: process.execPath || 'node' }
}

async function execCmdOrBin(
  exePath: string,
  args: string[],
  timeoutMs = 12000,
  extraEnv?: NodeJS.ProcessEnv,
  preserveProxy = false
): Promise<{ code: number; stdout: string; stderr: string }> {
  if (/\.(mjs|js|cjs)$/i.test(exePath)) {
    const whereNode = await whereBinary(['node.exe'])
    const nodeExec = resolveNodeForScript(exePath, whereNode)
    const env = preserveProxy
      ? { ...process.env, ...extraEnv, ...nodeExec.extraEnv }
      : sanitizeSocksEnv(process.env, { ...extraEnv, ...nodeExec.extraEnv })
    return execAsync(nodeExec.cmd, [exePath, ...args], timeoutMs, env)
  }
  const env = preserveProxy ? { ...process.env, ...(extraEnv ?? {}) } : sanitizeSocksEnv(process.env, extraEnv)
  if (/\.(cmd|bat)$/i.test(exePath)) {
    return execAsync('cmd.exe', ['/c', exePath, ...args], timeoutMs, env)
  }
  return execAsync(exePath, args, timeoutMs, env)
}

export function getBridgePaths(appDataRoot: string): AgentBridgePaths {
  const execDir =
    path.basename(process.execPath || '').toLowerCase() !== 'electron.exe' &&
    !(process as unknown as { defaultApp?: boolean }).defaultApp
      ? path.dirname(process.execPath)
      : process.cwd()
  const installCandidates = [
    path.join(execDir, 'AGENT_BRIDGE_README.md'),
    path.join(process.resourcesPath || '', 'AGENT_BRIDGE_README.md'),
    path.resolve(process.cwd(), 'AGENT_BRIDGE_README.md')
  ]
  const autoConfigCandidates = [
    path.join(execDir, 'AGENT_AUTO_CONFIG.md'),
    path.join(process.resourcesPath || '', 'AGENT_AUTO_CONFIG.md'),
    path.join(appDataRoot, 'AGENT_AUTO_CONFIG.md'),
    path.resolve(process.cwd(), 'AGENT_AUTO_CONFIG.md')
  ]
  const readmePath = installCandidates.find((p) => fs.existsSync(p)) ?? installCandidates[0]
  const autoConfigPath = autoConfigCandidates.find((p) => fs.existsSync(p)) ?? autoConfigCandidates[0]
  return {
    readmePath,
    autoConfigPath,
    configPath: path.join(appDataRoot, 'custom-agents.json'),
    configDir: appDataRoot,
    installDir: execDir
  }
}

const REGISTRY_ENV_CACHE_TTL_MS = 60_000
let cachedWindowsRegistryEnv: { fetchedAt: number; values: Record<string, string> } | null = null
let inflightRegistryEnvPromise: Promise<Record<string, string>> | null = null

export function clearWindowsRegistryEnvCache(): void {
  cachedWindowsRegistryEnv = null
  inflightRegistryEnvPromise = null
}

function getAutoConfigFiles(appDataRoot: string): string[] {
  const execDir =
    path.basename(process.execPath || '').toLowerCase() !== 'electron.exe' &&
    !(process as unknown as { defaultApp?: boolean }).defaultApp
      ? path.dirname(process.execPath)
      : process.cwd()
  return [
    path.join(execDir, 'custom-agents.json'),
    path.join(execDir, 'api-auto-config.json'),
    path.join(appDataRoot, 'api-auto-config.json'),
    path.join(appDataRoot, 'custom-agents.json')
  ]
}

function lookupEnvValue(
  varName: string,
  baseEnv: NodeJS.ProcessEnv = process.env,
  extraEnv?: Record<string, string>
): string {
  const cleanName = varName.trim()
  if (!cleanName || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(cleanName)) return ''
  const direct = baseEnv[cleanName]?.trim()
  if (direct) return direct
  const lower = cleanName.toLowerCase()
  for (const [k, v] of Object.entries(baseEnv)) {
    if (k.toLowerCase() === lower && v?.trim()) return v.trim()
  }
  const sources = [extraEnv, cachedWindowsRegistryEnv?.values]
  for (const src of sources) {
    if (!src) continue
    const hit = src[cleanName]?.trim()
    if (hit) return hit
    for (const [k, v] of Object.entries(src)) {
      if (k.toLowerCase() === lower && v?.trim()) return v.trim()
    }
  }
  return ''
}

export async function readWindowsRegistryEnvMapAsync(forceRefresh = false): Promise<Record<string, string>> {
  if (process.platform !== 'win32') return {}
  const now = Date.now()
  if (
    !forceRefresh &&
    cachedWindowsRegistryEnv &&
    now - cachedWindowsRegistryEnv.fetchedAt < REGISTRY_ENV_CACHE_TTL_MS
  ) {
    return cachedWindowsRegistryEnv.values
  }
  if (!forceRefresh && inflightRegistryEnvPromise) {
    return inflightRegistryEnvPromise
  }

  const run = (async () => {
    const ps = [
      '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8;',
      '$OutputEncoding = [System.Text.Encoding]::UTF8;',
      '$merged = @{};',
      'foreach ($k in @("HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment", "HKCU:\\Environment")) {',
      '  $props = Get-ItemProperty -Path $k -ErrorAction SilentlyContinue;',
      '  if ($props) {',
      '    foreach ($p in $props.PSObject.Properties) {',
      '      if ($p.Name -notlike "PS*" -and $p.Value -is [string] -and $p.Value.Trim()) { $merged[$p.Name] = $p.Value }',
      '    }',
      '  }',
      '};',
      '$merged | ConvertTo-Json -Compress'
    ].join(' ')
    const res = await execAsync('powershell.exe', ['-NoProfile', '-Command', ps], 5000)
    const values: Record<string, string> = {}
    if (res.code === 0 && res.stdout.trim()) {
      try {
        const parsed = JSON.parse(res.stdout.trim()) as Record<string, unknown>
        if (parsed && typeof parsed === 'object') {
          for (const [k, v] of Object.entries(parsed)) {
            if (typeof v === 'string' && v.trim()) {
              values[k] = v.trim()
            }
          }
        }
      } catch {
        // ignore malformed registry JSON
      }
    }
    cachedWindowsRegistryEnv = { fetchedAt: Date.now(), values }
    return values
  })()

  inflightRegistryEnvPromise = run
  try {
    return await run
  } finally {
    if (inflightRegistryEnvPromise === run) {
      inflightRegistryEnvPromise = null
    }
  }
}

function hasMissingApiKeyEnv(appDataRoot: string, baseEnv: NodeJS.ProcessEnv): boolean {
  for (const file of getAutoConfigFiles(appDataRoot)) {
    if (!fs.existsSync(file)) continue
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as CustomAgentsFileSchema
      for (const entry of parsed?.apiProviders ?? []) {
        const envName = entry?.apiKeyEnv?.trim()
        if (!entry?.apiKey?.trim() && envName && !lookupEnvValue(envName, baseEnv)) {
          return true
        }
      }
    } catch {
      // ignore malformed JSON
    }
  }
  return false
}

export interface AutoConfigSyncStore {
  saveApiSecret: (
    presetId: string,
    payload: {
      apiKey?: string
      endpointId?: string
      baseUrl?: string
      models?: string[]
      supportedReasoning?: ReasoningLevel[] | null
      contextWindowTokens?: number | null
      enabled?: boolean
    }
  ) => void
  getConfig: () => Pick<AppConfig, 'defaultAgentId' | 'defaultModel' | 'defaultReasoning'>
  saveConfig: (patch: Partial<AppConfig>) => unknown
}

export function syncAgentAutoConfigApis(
  appDataRoot: string,
  store: AutoConfigSyncStore,
  baseEnv: NodeJS.ProcessEnv = process.env,
  extraEnv?: Record<string, string>
): { importedCount: number; updatedIds: string[] } {
  const files = getAutoConfigFiles(appDataRoot)
  const resolvedAppData = path.resolve(appDataRoot).toLowerCase()
  const updatedIds = new Set<string>()
  let lastDefaultSelection: CustomDefaultSelectionEntry | undefined

  for (const file of files) {
    if (!fs.existsSync(file)) continue
    let parsed: CustomAgentsFileSchema
    try {
      parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as CustomAgentsFileSchema
    } catch {
      continue
    }
    if (!parsed || typeof parsed !== 'object') continue

    const isWritableAppDataFile = path.resolve(file).toLowerCase().startsWith(resolvedAppData + path.sep)
    let fileNeedsScrub = false

    for (const entry of parsed.apiProviders ?? []) {
      const presetId = entry?.presetId?.trim()
      if (!presetId) continue

      const plainKey = entry.apiKey?.trim() || ''
      const resolvedKey =
        plainKey || (entry.apiKeyEnv?.trim() ? lookupEnvValue(entry.apiKeyEnv.trim(), baseEnv, extraEnv) : '')
      const hasPayload = Boolean(
        resolvedKey ||
          entry.baseUrl !== undefined ||
          entry.endpointId !== undefined ||
          (entry.models && entry.models.length > 0) ||
          (entry.supportedReasoning && entry.supportedReasoning.length > 0) ||
          entry.contextWindowTokens !== undefined ||
          entry.enabled !== undefined
      )
      if (!hasPayload) continue

      store.saveApiSecret(presetId, {
        ...(resolvedKey ? { apiKey: resolvedKey } : {}),
        ...(entry.baseUrl !== undefined ? { baseUrl: entry.baseUrl } : {}),
        ...(entry.endpointId !== undefined ? { endpointId: entry.endpointId } : {}),
        ...(entry.models && entry.models.length > 0 ? { models: entry.models } : {}),
        ...(entry.supportedReasoning && entry.supportedReasoning.length > 0
          ? { supportedReasoning: entry.supportedReasoning }
          : {}),
        ...(entry.contextWindowTokens !== undefined
          ? { contextWindowTokens: entry.contextWindowTokens }
          : {}),
        enabled: entry.enabled ?? Boolean(resolvedKey || presetId === 'api-ollama')
      })
      updatedIds.add(presetId)

      if (plainKey && isWritableAppDataFile) {
        delete entry.apiKey
        entry.apiKeyImported = true
        fileNeedsScrub = true
      }
    }

    if (fileNeedsScrub) {
      try {
        const tmp = `${file}.${process.pid}.${Date.now()}.tmp`
        fs.writeFileSync(tmp, JSON.stringify(parsed, null, 2), 'utf8')
        fs.renameSync(tmp, file)
      } catch {
        // non-fatal scrub failure
      }
    }

    if (parsed.defaultSelection?.backendId?.trim()) {
      lastDefaultSelection = parsed.defaultSelection
    }
  }

  if (lastDefaultSelection?.backendId?.trim()) {
    const cfg = store.getConfig()
    if (!cfg.defaultAgentId || lastDefaultSelection.force === true) {
      store.saveConfig({
        defaultAgentId: lastDefaultSelection.backendId.trim(),
        ...(lastDefaultSelection.model?.trim() ? { defaultModel: lastDefaultSelection.model.trim() } : {}),
        ...(lastDefaultSelection.reasoning ? { defaultReasoning: lastDefaultSelection.reasoning } : {})
      })
    }
  }

  return {
    importedCount: updatedIds.size,
    updatedIds: Array.from(updatedIds)
  }
}

export async function syncAgentAutoConfigApisAsync(
  appDataRoot: string,
  store: AutoConfigSyncStore,
  baseEnv: NodeJS.ProcessEnv = process.env,
  options?: { forceRefreshEnv?: boolean }
): Promise<{ importedCount: number; updatedIds: string[] }> {
  let registryEnv: Record<string, string> | undefined
  if (
    process.platform === 'win32' &&
    (options?.forceRefreshEnv || hasMissingApiKeyEnv(appDataRoot, baseEnv))
  ) {
    registryEnv = await readWindowsRegistryEnvMapAsync(Boolean(options?.forceRefreshEnv))
  }
  return syncAgentAutoConfigApis(appDataRoot, store, baseEnv, registryEnv)
}

export function loadCustomAgentOverrides(appDataRoot: string): CustomAgentOverrideEntry[] {
  const execDir =
    path.basename(process.execPath || '').toLowerCase() !== 'electron.exe' &&
    !(process as unknown as { defaultApp?: boolean }).defaultApp
      ? path.dirname(process.execPath)
      : process.cwd()
  const files = [
    path.join(execDir, 'custom-agents.json'),
    path.join(appDataRoot, 'custom-agents.json')
  ]
  const byId = new Map<string, CustomAgentOverrideEntry>()
  for (const file of files) {
    if (!fs.existsSync(file)) continue
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as { agents?: CustomAgentOverrideEntry[] }
      for (const entry of parsed?.agents ?? []) {
        if (!entry?.id) continue
        byId.set(entry.id, { ...(byId.get(entry.id) ?? {}), ...entry })
      }
    } catch {
      // ignore malformed custom-agents.json
    }
  }
  return Array.from(byId.values())
}

const ALL_SIX_LEVELS: ReasoningLevel[] = ['off', 'low', 'medium', 'high', 'xhigh', 'max']
const VALID_SIX_LEVELS_SET = new Set<string>(REASONING_ORDER)

export interface ParsedCodexModelsCache {
  models: string[]
  modelLabels: Record<string, string>
  modelReasoningMap: Record<string, ReasoningLevel[]>
  fromCache: boolean
}

export function parseCodexModelsCache(rawJson: string, configModel?: string): ParsedCodexModelsCache {
  const models: string[] = []
  const modelLabels: Record<string, string> = {}
  const modelReasoningMap: Record<string, ReasoningLevel[]> = {}
  const seen = new Set<string>()
  const cleanCfgModel = (configModel || '').trim()

  try {
    const parsed = JSON.parse(rawJson) as {
      models?: Array<{
        slug?: string
        display_name?: string
        visibility?: string
        supported_in_api?: boolean
        supported_reasoning_levels?: Array<string | { effort?: string }>
      }>
    }
    const list = Array.isArray(parsed?.models) ? parsed.models : []
    for (const item of list) {
      if (!item || typeof item !== 'object') continue
      if (item.visibility === 'hide' || item.supported_in_api === false) continue
      const slug = typeof item.slug === 'string' ? item.slug.trim() : ''
      if (!slug || seen.has(slug)) continue
      seen.add(slug)
      models.push(slug)
      if (typeof item.display_name === 'string' && item.display_name.trim()) {
        modelLabels[slug] = item.display_name.trim()
      }
      if (Array.isArray(item.supported_reasoning_levels)) {
        const levels = sortReasoningLevels(
          item.supported_reasoning_levels
            .map((entry) => (typeof entry === 'string' ? entry : entry?.effort ?? ''))
            .map((s) => s.trim().toLowerCase())
            .filter((s): s is ReasoningLevel => VALID_SIX_LEVELS_SET.has(s))
        )
        if (levels.length > 0) {
          modelReasoningMap[slug] = levels
        }
      }
    }
  } catch {
    // Fall back below if JSON is malformed
  }

  if (models.length === 0) {
    const fallback = [
      ...(cleanCfgModel ? [cleanCfgModel] : []),
      'gpt-6.2-sol',
      'gpt-6.2-astra',
      'gpt-6.1-terra',
      'gpt-5.6-sol',
      'default'
    ]
    return {
      models: Array.from(new Set(fallback)),
      modelLabels,
      modelReasoningMap,
      fromCache: false
    }
  }

  if (cleanCfgModel && cleanCfgModel !== 'default') {
    const existingIdx = models.indexOf(cleanCfgModel)
    if (existingIdx > 0) {
      models.splice(existingIdx, 1)
      models.unshift(cleanCfgModel)
    } else if (existingIdx === -1) {
      models.unshift(cleanCfgModel)
    }
  }

  if (!models.includes('default')) {
    models.push('default')
  }
  modelLabels.default = modelLabels.default || 'Default'
  if (cleanCfgModel && modelReasoningMap[cleanCfgModel]) {
    modelReasoningMap.default = modelReasoningMap[cleanCfgModel]
  } else if (models[0] && modelReasoningMap[models[0]]) {
    modelReasoningMap.default = modelReasoningMap[models[0]]
  }

  return {
    models,
    modelLabels,
    modelReasoningMap,
    fromCache: true
  }
}

export interface LocalAuthDetectionResult {
  authState: 'authenticated' | 'needs-login' | 'unknown'
  authHint: string
}

/**
 * Lightweight local credential/session indicator check (never reads secret contents or runs network probes).
 */
export function detectLocalAuthState(params: {
  id: string
  installed: boolean
  modelsFetched?: boolean
  homeDir?: string
  env?: NodeJS.ProcessEnv
  hasInkNexusDeepSeekKey?: boolean
}): LocalAuthDetectionResult {
  const { id, installed, modelsFetched = false } = params
  if (!installed) {
    return { authState: 'needs-login', authHint: '未在本机检测到 CLI 可执行文件' }
  }
  const home = params.homeDir ?? os.homedir()
  const env = params.env ?? process.env

  switch (id) {
    case 'agy-cli':
      return modelsFetched
        ? { authState: 'authenticated', authHint: '已拉取到当前账号可用 AGY 模型列表' }
        : { authState: 'needs-login', authHint: '已安装 AGY，需登录 Google 账号后拉取可用模型' }

    case 'qoder-cn-cli':
    case 'qoder-cli': {
      if (modelsFetched) {
        return { authState: 'authenticated', authHint: '已成功读取 Qoder 模型列表' }
      }
      const cfgDir = path.join(home, id === 'qoder-cn-cli' ? '.qoder-cn' : '.qoder')
      if (fs.existsSync(cfgDir)) {
        return { authState: 'unknown', authHint: '已发现配置目录，点击「连通测试」确认登录态' }
      }
      return { authState: 'needs-login', authHint: '请运行 /login 完成 Qoder 登录' }
    }

    case 'codex-cli': {
      const hasEnv = Boolean(env.OPENAI_API_KEY?.trim())
      const hasAuth = fs.existsSync(path.join(home, '.codex', 'auth.json'))
      return hasEnv || hasAuth
        ? { authState: 'authenticated', authHint: hasEnv ? '已配置 OPENAI_API_KEY' : '已检测到 ~/.codex 登录凭据' }
        : { authState: 'needs-login', authHint: '请执行 codex login 登录 OpenAI 账号或配置 OPENAI_API_KEY' }
    }

    case 'claude-cli': {
      const hasEnv = Boolean(env.ANTHROPIC_API_KEY?.trim())
      const hasCred =
        fs.existsSync(path.join(home, '.claude', '.credentials.json')) ||
        fs.existsSync(path.join(home, '.claude.json'))
      return hasEnv || hasCred
        ? { authState: 'authenticated', authHint: hasEnv ? '已配置 ANTHROPIC_API_KEY' : '已检测到 Claude 登录会话' }
        : { authState: 'needs-login', authHint: '请执行 claude /login 或配置 ANTHROPIC_API_KEY' }
    }

    case 'dsh-cli': {
      if (Boolean(env.DEEPSEEK_API_KEY?.trim()) || params.hasInkNexusDeepSeekKey) {
        return { authState: 'authenticated', authHint: 'DeepSeek API Key 已就绪（自动透传无头模式）' }
      }
      if (fs.existsSync(path.join(home, '.dsh', '.credentials.yaml'))) {
        return {
          authState: 'unknown',
          authHint: '检测到 DSH 桌面凭据；若无头模式报未登录，建议在「API 供应商」填写 DeepSeek Key'
        }
      }
      return { authState: 'needs-login', authHint: '请登录 DeepSeek Harness 或填写 DeepSeek 官方 API Key' }
    }

    case 'workbuddy-cn-cli':
    case 'workbuddy-intl-cli': {
      const hasCbCred =
        fs.existsSync(path.join(home, '.codebuddy', 'credentials.json')) ||
        fs.existsSync(path.join(home, '.codebuddy', '.credentials.json'))
      if (hasCbCred) {
        return { authState: 'authenticated', authHint: '已检测到 WorkBuddy CLI 登录凭据' }
      }
      const wbDir = path.join(home, id === 'workbuddy-cn-cli' ? '.workbuddy' : '.workbuddy-ai')
      if (fs.existsSync(wbDir)) {
        return {
          authState: 'unknown',
          authHint: '已关联桌面端目录；首次使用如提示未登录，请点击「一键登录」在终端运行 /login'
        }
      }
      return { authState: 'needs-login', authHint: '请先在 WorkBuddy 登录或点击「一键登录」执行 /login' }
    }

    case 'gemini-cli': {
      const hasEnv = Boolean(env.GEMINI_API_KEY?.trim() || env.GOOGLE_GENAI_USE_VERTEXAI?.trim())
      const hasOauth = fs.existsSync(path.join(home, '.gemini', 'oauth_creds.json'))
      return hasEnv || hasOauth
        ? { authState: 'authenticated', authHint: '已检测到 Gemini CLI 认证配置' }
        : { authState: 'needs-login', authHint: '请先登录 Google 账号或配置 GEMINI_API_KEY' }
    }

    default:
      return { authState: 'unknown', authHint: '外部自定义 CLI，点击「连通测试」验证' }
  }
}

export function buildCliLoginLaunchSpec(
  backend: AgentBackendInfo,
  homeDir: string = os.homedir()
): { cmd: string; args: string[]; env: NodeJS.ProcessEnv; displayCommand: string } | null {
  if (!backend.executablePath || backend.status === 'not-installed') return null
  const exe = backend.executablePath
  const env: NodeJS.ProcessEnv = { ...process.env, ...(backend.customEnv ?? {}) }

  let innerCmd = ''
  if (backend.id === 'agy-cli') {
    innerCmd = `"${exe}" login`
  } else if (backend.id === 'codex-cli') {
    innerCmd = `"${exe}" login`
  } else if (backend.id === 'claude-cli') {
    innerCmd = `"${exe}" /login`
  } else if (backend.id === 'qoder-cn-cli' || backend.id === 'qoder-cli') {
    innerCmd = `"${exe}"`
  } else if (backend.id === 'dsh-cli') {
    innerCmd = `"${exe}" web`
  } else if (backend.id === 'gemini-cli') {
    innerCmd = `"${exe}"`
  } else if (backend.id === 'workbuddy-cn-cli' || backend.id === 'workbuddy-intl-cli') {
    if (backend.id === 'workbuddy-cn-cli') {
      env.CODEBUDDY_INTERNET_ENVIRONMENT = 'internal'
      const wbHome = path.join(homeDir, '.workbuddy')
      if (!env.CODEBUDDY_CONFIG_DIR && fs.existsSync(wbHome)) env.CODEBUDDY_CONFIG_DIR = wbHome
    } else {
      delete env.CODEBUDDY_INTERNET_ENVIRONMENT
      const wbIntl = path.join(homeDir, '.workbuddy-ai')
      if (!env.CODEBUDDY_CONFIG_DIR && fs.existsSync(wbIntl)) env.CODEBUDDY_CONFIG_DIR = wbIntl
    }
    if (/\.(mjs|js|cjs)$/i.test(exe)) {
      const nodeExec = resolveNodeForScript(exe, null)
      Object.assign(env, nodeExec.extraEnv ?? {})
      innerCmd = `"${nodeExec.cmd}" "${exe}"`
    } else {
      innerCmd = `"${exe}"`
    }
  } else {
    innerCmd = `"${exe}"`
  }

  return {
    cmd: 'cmd.exe',
    args: ['/c', 'start', `"InkNexus 登录 - ${backend.name}"`, 'cmd.exe', '/k', innerCmd],
    env,
    displayCommand: innerCmd
  }
}

export class AgentDiscoveryService {
  constructor(private readonly appDataRoot: string = path.join(process.env.APPDATA || os.tmpdir(), 'InkNexusStudio')) {}

  getBridgePaths(): AgentBridgePaths {
    return getBridgePaths(this.appDataRoot)
  }

  async discoverLocalAgents(options?: { hasDeepSeekApiKey?: boolean }): Promise<AgentBackendInfo[]> {
    const homeDir = os.homedir()
    const localApp = process.env.LOCALAPPDATA || ''
    const appData = process.env.APPDATA || ''
    const programFiles = process.env.ProgramFiles || 'C:\\Program Files'
    const programFilesX86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)'
    const npmBin = path.join(appData, 'npm')
    const [searchDirs, regRoots, runningInfo, agyWhere, codexWhere, dshWhere, claudeWhere, geminiWhere, qoderWhere, qoderCnWhere] =
      await Promise.all([
        readFreshWindowsEnvPaths(process.env, homeDir),
        findRegistryInstallRoots(),
        findRunningProcessRoots(),
        whereBinary(['agy.exe', 'agy']),
        whereBinary(['codex.cmd', 'codex.exe']),
        whereBinary(['dsh.cmd', 'dsh.exe']),
        whereBinary(['claude.cmd', 'claude.exe']),
        whereBinary(['gemini.cmd', 'gemini.exe']),
        whereBinary(['qoder.exe', 'qoder.cmd', 'qodercli.exe', 'qodercli.cmd']),
        whereBinary(['qoderclicn.cmd', 'qoderclicn.exe', 'qoder-cn.cmd', 'qoder-cn.exe', 'qodercn.cmd', 'qodercn.exe'])
      ])

    const allRoots = Array.from(new Set([...regRoots, ...runningInfo.roots]))
    const findRunningExe = (namePattern: RegExp) =>
      runningInfo.exePaths.filter((p) => namePattern.test(path.basename(p)))

    const agyExe =
      agyWhere ??
      findBinaryInSearchDirs(['agy.exe', 'agy.cmd'], searchDirs) ??
      checkKnownPaths([
        ...findRunningExe(/^agy(\.exe|\.cmd)?$/i),
        path.join(localApp, 'agy', 'bin', 'agy.exe'),
        path.join(appData, 'Antigravity', 'bin', 'agy.exe'),
        path.join(appData, 'Antigravity', 'bin', 'agy.cmd'),
        path.join(homeDir, '.gemini', 'antigravity', 'bin', 'agy.exe'),
        path.join(localApp, 'Programs', 'antigravity', 'bin', 'agy.exe'),
        path.join(localApp, 'Programs', 'antigravity', 'resources', 'app', 'bin', 'agy.exe'),
        ...allRoots.flatMap((r) => [
          path.join(r, 'bin', 'agy.exe'),
          path.join(r, 'resources', 'app', 'bin', 'agy.exe'),
          path.join(r, 'agy.exe')
        ])
      ])

    const codexCmd =
      codexWhere ??
      findBinaryInSearchDirs(['codex.exe', 'codex.cmd'], searchDirs) ??
      findNewestCodexDesktopBinary(localApp, homeDir) ??
      checkKnownPaths([
        ...findRunningExe(/^codex(\.exe|\.cmd)?$/i),
        path.join(npmBin, 'codex.cmd'),
        path.join(npmBin, 'codex.exe'),
        ...allRoots.flatMap((r) => [
          path.join(r, 'codex.exe'),
          path.join(r, 'bin', 'codex.exe')
        ])
      ])

    const dshCandidates = [
      ...findRunningExe(/^dsh(\.cmd|\.exe)?$/i),
      path.join(localApp, 'Programs', 'DeepSeek Harness', 'resources', 'runtime', 'cli', 'bin', 'dsh.cmd'),
      path.join(localApp, 'Programs', 'DeepSeek Harness', 'resources', 'runtime', 'cli', 'bin', 'dsh.exe'),
      path.join(programFiles, 'DeepSeek Harness', 'resources', 'runtime', 'cli', 'bin', 'dsh.cmd'),
      path.join(programFiles, 'DeepSeek Harness', 'resources', 'runtime', 'cli', 'bin', 'dsh.exe'),
      path.join(programFilesX86, 'DeepSeek Harness', 'resources', 'runtime', 'cli', 'bin', 'dsh.cmd'),
      path.join(homeDir, '.dsh', 'bin', 'dsh.cmd'),
      path.join(homeDir, '.dsh', 'bin', 'dsh.exe'),
      path.join(npmBin, 'dsh.cmd'),
      ...allRoots.flatMap((r) => [
        path.join(r, 'resources', 'runtime', 'cli', 'bin', 'dsh.cmd'),
        path.join(r, 'resources', 'runtime', 'cli', 'bin', 'dsh.exe'),
        path.join(r, 'bin', 'dsh.cmd'),
        path.join(r, 'bin', 'dsh.exe'),
        path.join(r, 'dsh.cmd'),
        path.join(r, 'dsh.exe')
      ])
    ]
    const dshCmd =
      dshWhere ??
      findBinaryInSearchDirs(['dsh.cmd', 'dsh.exe'], searchDirs) ??
      checkKnownPaths(dshCandidates)

    const claudeCmd =
      claudeWhere ??
      findBinaryInSearchDirs(['claude.exe', 'claude.cmd'], searchDirs) ??
      checkKnownPaths([
        path.join(homeDir, '.claude', 'local', 'claude.exe'),
        path.join(npmBin, 'claude.cmd')
      ])
    const geminiCmd =
      geminiWhere ??
      findBinaryInSearchDirs(['gemini.cmd', 'gemini.exe'], searchDirs) ??
      checkKnownPaths([path.join(npmBin, 'gemini.cmd')])

    const qoderCmd =
      qoderWhere ??
      findBinaryInSearchDirs(['qoder.exe', 'qoder.cmd', 'qodercli.exe', 'qodercli.cmd'], searchDirs) ??
      checkKnownPaths([
        path.join(homeDir, '.qoder', 'bin', 'qodercli.exe'),
        path.join(homeDir, '.qoder', 'bin', 'qoder.exe'),
        path.join(npmBin, 'qodercli.cmd'),
        path.join(npmBin, 'qoder.cmd')
      ])

    const qoderCnCmd =
      qoderCnWhere ??
      findBinaryInSearchDirs(['qoderclicn.cmd', 'qoderclicn.exe', 'qoder-cn.cmd', 'qoder-cn.exe', 'qodercn.cmd', 'qodercn.exe'], searchDirs) ??
      checkKnownPaths([
        path.join(npmBin, 'qoderclicn.cmd'),
        path.join(homeDir, '.qoder-cn', 'bin', 'qoderclicn.exe'),
        path.join(homeDir, '.qoder-cn', 'entry', 'qodercn.cmd'),
        path.join(homeDir, '.qoder-cn', 'entry', 'qoder-cn.cmd'),
        path.join(npmBin, 'qodercn.cmd')
      ])

    let workbuddyCnPath = checkKnownPaths([
      path.join(localApp, 'Programs', 'WorkBuddy', 'resources', 'app.asar.unpacked', 'cli', 'dist', 'codebuddy-lite-wb.mjs'),
      path.join(programFiles, 'WorkBuddy', 'resources', 'app.asar.unpacked', 'cli', 'dist', 'codebuddy-lite-wb.mjs'),
      path.join(programFilesX86, 'WorkBuddy', 'resources', 'app.asar.unpacked', 'cli', 'dist', 'codebuddy-lite-wb.mjs'),
      ...allRoots
        .filter((r) => /workbuddy(?!aiint|\s+ai)/i.test(r))
        .map((r) => path.join(r, 'resources', 'app.asar.unpacked', 'cli', 'dist', 'codebuddy-lite-wb.mjs'))
    ])
    if (!workbuddyCnPath && fs.existsSync(path.join(homeDir, '.workbuddy'))) {
      workbuddyCnPath =
        (await whereBinary(['codebuddy-cn.exe', 'codebuddy-cn.cmd', 'codebuddy.exe', 'codebuddy.cmd'])) ??
        findBinaryInSearchDirs(['codebuddy-cn.exe', 'codebuddy-cn.cmd', 'codebuddy.exe', 'codebuddy.cmd'], searchDirs) ??
        checkKnownPaths([path.join(localApp, 'codebuddy', 'bin', 'codebuddy.exe'), path.join(npmBin, 'codebuddy.cmd')])
    }

    let workbuddyIntlPath = checkKnownPaths([
      path.join(localApp, 'Programs', 'WorkBuddyAIint', 'resources', 'app.asar.unpacked', 'cli', 'dist', 'codebuddy-lite-wb.mjs'),
      path.join(localApp, 'Programs', 'WorkBuddy AI', 'resources', 'app.asar.unpacked', 'cli', 'dist', 'codebuddy-lite-wb.mjs'),
      path.join(programFiles, 'WorkBuddyAIint', 'resources', 'app.asar.unpacked', 'cli', 'dist', 'codebuddy-lite-wb.mjs'),
      path.join(programFiles, 'WorkBuddy AI', 'resources', 'app.asar.unpacked', 'cli', 'dist', 'codebuddy-lite-wb.mjs'),
      ...allRoots
        .filter((r) => /workbuddyaiint|workbuddy\s+ai/i.test(r))
        .map((r) => path.join(r, 'resources', 'app.asar.unpacked', 'cli', 'dist', 'codebuddy-lite-wb.mjs'))
    ])
    if (!workbuddyIntlPath && fs.existsSync(path.join(homeDir, '.workbuddy-ai'))) {
      workbuddyIntlPath =
        (await whereBinary(['codebuddy.exe', 'codebuddy.cmd'])) ??
        findBinaryInSearchDirs(['codebuddy.exe', 'codebuddy.cmd'], searchDirs) ??
        checkKnownPaths([path.join(localApp, 'codebuddy', 'bin', 'codebuddy.exe'), path.join(npmBin, 'codebuddy.cmd')])
    }

    const overrides = loadCustomAgentOverrides(this.appDataRoot)
    const overrideMap = new Map(overrides.map((o) => [o.id, o]))

    const resolvedAgy = resolveEffectiveExecutable(overrideMap.get('agy-cli')?.executablePath, agyExe)
    const resolvedQoderCn = resolveEffectiveExecutable(overrideMap.get('qoder-cn-cli')?.executablePath, qoderCnCmd)
    const resolvedWbCn = resolveEffectiveExecutable(overrideMap.get('workbuddy-cn-cli')?.executablePath, workbuddyCnPath)
    const resolvedWbIntl = resolveEffectiveExecutable(overrideMap.get('workbuddy-intl-cli')?.executablePath, workbuddyIntlPath)

    let agyModels: string[] = []
    const agyModelLabels: Record<string, string> = {}
    let qoderCnModels = [
      'Auto',
      'Fast',
      'Qwen-Max',
      'DeepSeek-R1',
      'GLM-4.5',
      'Kimi-K2'
    ]
    let workbuddyCnModels = [
      'auto',
      'deepseek-v3',
      'glm-4.5',
      'kimi-k2'
    ]
    let workbuddyIntlModels = ['primary-model', 'deep-model', 'balanced-model', 'fast-model']

    const [agyRes, qoderCnRes, wbCnRes, wbIntlRes] = await Promise.all([
      resolvedAgy
        ? execCmdOrBin(resolvedAgy, ['models'], 20000, overrideMap.get('agy-cli')?.env, true)
        : Promise.resolve(null),
      resolvedQoderCn
        ? execCmdOrBin(resolvedQoderCn, ['--list-models'], 12000, overrideMap.get('qoder-cn-cli')?.env)
        : Promise.resolve(null),
      resolvedWbCn
        ? execCmdOrBin(resolvedWbCn, ['--help'], 12000, {
            CODEBUDDY_INTERNET_ENVIRONMENT: 'internal',
            ...(overrideMap.get('workbuddy-cn-cli')?.env ?? {})
          })
        : Promise.resolve(null),
      resolvedWbIntl
        ? execCmdOrBin(resolvedWbIntl, ['--help'], 12000, {
            CODEBUDDY_INTERNET_ENVIRONMENT: '',
            ...(overrideMap.get('workbuddy-intl-cli')?.env ?? {})
          })
        : Promise.resolve(null)
    ])

    if (agyRes && agyRes.stdout.trim()) {
      const parsed: string[] = []
      for (const rawLine of agyRes.stdout.split(/\r?\n/)) {
        const cleanLine = stripAnsiCodes(rawLine)
        const cols = cleanLine.split('\t')
        const id = cols[0]?.trim()
        if (!id || id.startsWith('Fetching') || /\s/.test(id)) continue
        parsed.push(id)
        const displayLabel = cols[1]?.trim()
        if (displayLabel) {
          const cleanLabel = displayLabel.replace(/\s*\((?:Off|Low|Medium|High|XHigh|Max)\)\s*$/i, '').trim()
          const base = parseModelEffortVariant(id).baseId
          if (cleanLabel && !agyModelLabels[base]) {
            agyModelLabels[base] = cleanLabel
          }
        }
      }
      if (parsed.length > 0) agyModels = parsed
    }

    if (qoderCnRes && qoderCnRes.stdout.trim()) {
      const parsed = qoderCnRes.stdout
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(
          (id) =>
            Boolean(id) &&
            id !== 'MODEL' &&
            !id.startsWith('Assertion failed') &&
            !id.startsWith('Fetching') &&
            !/\s/.test(id)
        )
      if (parsed.length > 0) qoderCnModels = parsed
    }

    if (wbCnRes) {
      const parsed = parseWorkBuddyHelpModels(wbCnRes.stdout + '\n' + wbCnRes.stderr)
      if (parsed.length > 0) workbuddyCnModels = parsed
    }

    if (wbIntlRes) {
      const parsed = parseWorkBuddyHelpModels(wbIntlRes.stdout + '\n' + wbIntlRes.stderr)
      if (parsed.length > 0) workbuddyIntlModels = parsed
    }

    let codexConfigModel: string | undefined
    try {
      const codexCfgPath = path.join(homeDir, '.codex', 'config.toml')
      if (fs.existsSync(codexCfgPath)) {
        const toml = fs.readFileSync(codexCfgPath, 'utf8')
        const m = toml.match(/^\s*model\s*=\s*["']([^"']+)["']/m)
        if (m?.[1]) codexConfigModel = m[1].trim()
      }
    } catch {
      // ignore codex config parse failures
    }

    let codexParsed: ParsedCodexModelsCache = parseCodexModelsCache('', codexConfigModel)
    try {
      const codexCachePath = path.join(homeDir, '.codex', 'models_cache.json')
      if (fs.existsSync(codexCachePath)) {
        const rawCache = fs.readFileSync(codexCachePath, 'utf8')
        codexParsed = parseCodexModelsCache(rawCache, codexConfigModel)
      }
    } catch {
      // ignore codex models_cache parse failures
    }
    const codexModels = codexParsed.models

    const enrichBackend = (item: AgentBackendInfo, modelsFetched: boolean): AgentBackendInfo => {
      const auth = detectLocalAuthState({
        id: item.id,
        installed: item.status === 'available',
        modelsFetched,
        homeDir,
        hasInkNexusDeepSeekKey: options?.hasDeepSeekApiKey
      })
      return {
        ...item,
        authState: auth.authState,
        authHint: auth.authHint,
        loginCommand: getDefaultLoginCommandLabel(item.id)
      }
    }

    const qoderCnFetched = Boolean(qoderCnRes && qoderCnRes.code === 0 && qoderCnRes.stdout.trim())

    const baseList: AgentBackendInfo[] = [
      enrichBackend(
        {
          id: 'agy-cli',
          kind: 'cli',
          name: 'AGY (Antigravity)',
          description: 'Google Antigravity 本地 Agent，支持 stream-json、动态模型及思考深度',
          status: agyExe ? 'available' : 'not-installed',
          executablePath: agyExe ?? undefined,
          models: agyModels,
          modelLabels: Object.keys(agyModelLabels).length > 0 ? agyModelLabels : undefined,
          errorMessage:
            agyExe && agyModels.length === 0
              ? '暂未拉取到 AGY 可用模型列表，请检查登录或网络后点击刷新检测'
              : undefined,
          supportedReasoning: ['low', 'medium', 'high', 'xhigh'],
          supportsStreamingThinking: true
        },
        agyModels.length > 0
      ),
      enrichBackend(
        {
          id: 'codex-cli',
          kind: 'cli',
          name: 'Codex CLI',
          description: 'OpenAI Codex 本地非交互式 Agent',
          status: codexCmd ? 'available' : 'not-installed',
          executablePath: codexCmd ?? undefined,
          models: codexModels,
          modelLabels: Object.keys(codexParsed.modelLabels).length > 0 ? codexParsed.modelLabels : undefined,
          modelReasoningMap:
            Object.keys(codexParsed.modelReasoningMap).length > 0 ? codexParsed.modelReasoningMap : undefined,
          supportedReasoning: ['low', 'medium', 'high', 'xhigh', 'max'],
          supportsStreamingThinking: true
        },
        codexParsed.fromCache
      ),
      enrichBackend(
        {
          id: 'dsh-cli',
          kind: 'cli',
          name: 'DSH (DeepSeek Harness)',
          description: 'DeepSeek 本地插件化 Agent 运行时',
          status: dshCmd ? 'available' : 'not-installed',
          executablePath: dshCmd ?? undefined,
          models: ['deepseek-flash', 'deepseek-v4-pro', 'DeepSeek-V4.1-Flash', 'deepseek-reasoner', 'deepseek-chat'],
          supportedReasoning: ALL_SIX_LEVELS,
          supportsStreamingThinking: true
        },
        false
      ),
      enrichBackend(
        {
          id: 'claude-cli',
          kind: 'cli',
          name: 'Claude Code CLI',
          description: 'Anthropic Claude Code 本地命令行 Agent',
          status: claudeCmd ? 'available' : 'not-installed',
          executablePath: claudeCmd ?? undefined,
          models: ['default', 'sonnet', 'opus', 'haiku'],
          supportedReasoning: ['off', 'low', 'medium', 'high'],
          supportsStreamingThinking: true
        },
        false
      ),
      enrichBackend(
        {
          id: 'gemini-cli',
          kind: 'cli',
          name: 'Gemini CLI',
          description: 'Google Gemini CLI（stream-json 非交互模式）',
          status: geminiCmd ? 'available' : 'not-installed',
          executablePath: geminiCmd ?? undefined,
          models: ['default', 'gemini-4-neon', 'gemini-4-carbon', 'gemini-3.8-flash', 'gemini-2.5-pro'],
          supportedReasoning: ['off', 'low', 'medium', 'high', 'xhigh'],
          supportsStreamingThinking: true
        },
        false
      ),
      enrichBackend(
        {
          id: 'qoder-cn-cli',
          kind: 'cli',
          name: 'Qoder CN CLI',
          description: 'Qoder 国内版 CLI（qoderclicn）',
          status: qoderCnCmd ? 'available' : 'not-installed',
          executablePath: qoderCnCmd ?? undefined,
          models: qoderCnModels,
          supportedReasoning: ['off', 'low', 'medium', 'high'],
          supportsStreamingThinking: true
        },
        qoderCnFetched
      ),
      enrichBackend(
        {
          id: 'qoder-cli',
          kind: 'cli',
          name: 'Qoder CLI (国际版)',
          description: 'Qoder 国际版智能体',
          status: qoderCmd ? 'available' : 'not-installed',
          executablePath: qoderCmd ?? undefined,
          models: ['default', 'Auto', 'Qwen-Max'],
          supportedReasoning: ['off', 'low', 'medium', 'high'],
          supportsStreamingThinking: true
        },
        false
      ),
      enrichBackend(
        {
          id: 'workbuddy-cn-cli',
          kind: 'cli',
          name: 'WorkBuddy 国内版',
          description: '腾讯 WorkBuddy / CodeBuddy 国内版 CLI',
          status: workbuddyCnPath ? 'available' : 'not-installed',
          executablePath: workbuddyCnPath ?? undefined,
          models: workbuddyCnModels,
          supportedReasoning: ALL_SIX_LEVELS,
          supportsStreamingThinking: true
        },
        false
      ),
      enrichBackend(
        {
          id: 'workbuddy-intl-cli',
          kind: 'cli',
          name: 'WorkBuddy 国际版',
          description: 'WorkBuddy AI 国际版 CLI',
          status: workbuddyIntlPath ? 'available' : 'not-installed',
          executablePath: workbuddyIntlPath ?? undefined,
          models: workbuddyIntlModels,
          supportedReasoning: ALL_SIX_LEVELS,
          supportsStreamingThinking: true
        },
        false
      )
    ]

    // Apply custom-agents.json overrides
    const mergedList: AgentBackendInfo[] = baseList.map((item): AgentBackendInfo => {
      const ov = overrideMap.get(item.id)
      if (!ov) return { ...item, source: 'builtin' as const }
      if (ov.enabled === false) {
        return {
          ...item,
          status: 'not-installed' as const,
          authState: 'needs-login' as const,
          authHint: '已在 custom-agents.json 中禁用',
          source: 'custom-override' as const
        }
      }
      const nextExe = resolveEffectiveExecutable(ov.executablePath, item.executablePath)
      const validExe = Boolean(nextExe && fs.existsSync(nextExe))
      const nextStatus: AgentBackendInfo['status'] = validExe ? 'available' : 'not-installed'
      const nextModels = ov.models && ov.models.length > 0 ? ov.models : item.models
      const modelsFetched =
        item.id === 'agy-cli'
          ? nextModels.length > 0
          : item.id === 'codex-cli'
            ? codexParsed.fromCache || Boolean(ov.models && ov.models.length > 0)
            : item.id === 'qoder-cn-cli'
              ? qoderCnFetched || Boolean(ov.models && ov.models.length > 0)
              : Boolean(ov.models && ov.models.length > 0)
      const auth = detectLocalAuthState({
        id: item.id,
        installed: nextStatus === 'available',
        modelsFetched,
        homeDir,
        env: { ...process.env, ...(ov.env ?? {}) },
        hasInkNexusDeepSeekKey: options?.hasDeepSeekApiKey
      })
      return {
        ...item,
        name: ov.name || item.name,
        description: ov.description || item.description,
        kind: ov.kind || item.kind,
        executablePath: nextExe,
        status: nextStatus,
        models: nextModels,
        errorMessage:
          item.id === 'agy-cli'
            ? validExe && nextModels.length === 0
              ? '暂未拉取到 AGY 可用模型列表，请检查登录或网络后点击刷新检测'
              : undefined
            : item.errorMessage,
        supportedReasoning:
          ov.supportedReasoning && ov.supportedReasoning.length > 0 ? ov.supportedReasoning : item.supportedReasoning,
        supportsStreamingThinking: ov.supportsStreamingThinking ?? item.supportsStreamingThinking,
        authState: auth.authState,
        authHint: auth.authHint,
        customEnv: ov.env,
        customArgs: ov.customArgs,
        source: 'custom-override' as const
      }
    })

    // Append custom user-defined CLI IDs not in builtin list
    const builtinIds = new Set(baseList.map((b) => b.id))
    for (const ov of overrides) {
      if (builtinIds.has(ov.id) || ov.enabled === false) continue
      const validExe = Boolean(ov.executablePath && fs.existsSync(ov.executablePath))
      mergedList.push({
        id: ov.id,
        kind: ov.kind ?? 'cli',
        name: ov.name || ov.id,
        description: ov.description || '外部 Agent 自定义桥接（custom-agents.json）',
        status: validExe ? 'available' : 'not-installed',
        executablePath: ov.executablePath,
        models: ov.models && ov.models.length > 0 ? ov.models : ['default'],
        supportedReasoning: ov.supportedReasoning && ov.supportedReasoning.length > 0 ? ov.supportedReasoning : ['low', 'medium', 'high'],
        supportsStreamingThinking: ov.supportsStreamingThinking ?? true,
        customEnv: ov.env,
        customArgs: ov.customArgs,
        source: 'custom-override'
      })
    }

    return mergedList
  }

  async testLocalAgent(backend: AgentBackendInfo): Promise<{ ok: boolean; message: string }> {
    if (!backend.executablePath || backend.status === 'not-installed') {
      return { ok: false, message: '本机未检测到可执行文件' }
    }

    const extraEnv: NodeJS.ProcessEnv = {
      ...(backend.id === 'workbuddy-cn-cli'
        ? { CODEBUDDY_INTERNET_ENVIRONMENT: 'internal' }
        : backend.id === 'workbuddy-intl-cli'
          ? { CODEBUDDY_INTERNET_ENVIRONMENT: '' }
          : {}),
      ...(backend.customEnv ?? {})
    }

    const res = await execCmdOrBin(backend.executablePath, ['--version'], 10000, extraEnv)
    if (res.code === 0 || res.stdout.trim()) {
      return { ok: true, message: `已连通：${(res.stdout || res.stderr).trim().slice(0, 100)}` }
    }
    const helpRes = await execCmdOrBin(backend.executablePath, ['--help'], 10000, extraEnv)
    if (helpRes.stdout.trim() || helpRes.stderr.trim()) {
      return { ok: true, message: '可执行文件响应正常' }
    }
    return { ok: false, message: res.stderr || '命令无响应' }
  }

  launchCliLoginTerminal(backend: AgentBackendInfo): { ok: boolean; message: string } {
    const spec = buildCliLoginLaunchSpec(backend)
    if (!spec) {
      return { ok: false, message: `${backend.name} 尚未安装，无法打开登录终端` }
    }
    try {
      const child = spawn(spec.cmd, spec.args, {
        env: spec.env,
        detached: true,
        stdio: 'ignore',
        windowsHide: false
      })
      child.unref()
      return {
        ok: true,
        message: `已为您打开 ${backend.name} 登录终端，完成登录后请关闭终端并在墨枢点击「重新探测」或「连通测试」。`
      }
    } catch (err) {
      return {
        ok: false,
        message: `无法拉起终端：${err instanceof Error ? err.message : String(err)}`
      }
    }
  }
}
