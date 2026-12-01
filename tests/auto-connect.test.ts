import fs from 'fs'
import os from 'os'
import path from 'path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  buildAgentBridgeRepairPrompt,
  getAuthStateBadgeMeta,
  groupLocalAgentsForOnboarding,
  hasReadyEngine,
  selectPreferredBackend,
  shouldAutoOpenOnboarding
} from '../src/shared/agent-connect'
import {
  buildCliLoginLaunchSpec,
  detectLocalAuthState
} from '../src/main/bridge/discovery'
import { buildCliCommandArgs, CliSubprocessRunner } from '../src/main/bridge/cli-adapters'
import { API_PROVIDER_PRESETS, ApiPresetService } from '../src/main/bridge/api-presets'
import { resolveContextWindow } from '../src/shared/context-window'
import {
  formatBackendShortName,
  formatModelDisplayName,
  parseModelEffortVariant
} from '../src/shared/model-families'
import { AppDataStore } from '../src/main/storage/appdata-store'
import type { AgentBackendInfo, ApiProviderConfig } from '../src/shared/types'

const tempDirs: string[] = []

function mkTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 25, retryDelay: 100 })
    } catch {
      // Ignore transient Windows process-handle release delay on temp cleanup
    }
  }
})

function makeBackend(overrides: Partial<AgentBackendInfo> & { id: string }): AgentBackendInfo {
  return {
    kind: 'cli',
    name: overrides.id,
    description: '',
    status: 'available',
    executablePath: `C:\\Tools\\${overrides.id}.exe`,
    models: ['default-model'],
    supportedReasoning: ['low', 'medium', 'high'],
    supportsStreamingThinking: true,
    ...overrides
  }
}

function makeApi(overrides: Partial<ApiProviderConfig> & { presetId: string }): ApiProviderConfig {
  return {
    name: overrides.presetId,
    baseUrl: 'https://example.com/v1',
    protocol: 'openai-compatible',
    models: ['model-a'],
    hasApiKey: false,
    enabled: false,
    ...overrides
  }
}

describe('New Machine Auto-Connect, Auth State Grading & Onboarding Wizard', () => {
  it('prioritizes authenticated CLIs over unauthenticated installed CLIs, falling back to enabled APIs', () => {
    const locals: AgentBackendInfo[] = [
      makeBackend({ id: 'codex-cli', authState: 'needs-login', models: ['gpt-6.2-sol'] }),
      makeBackend({ id: 'qoder-cn-cli', authState: 'authenticated', models: ['Auto', 'Qwen-Max'] })
    ]
    const apis: ApiProviderConfig[] = [
      makeApi({ presetId: 'api-deepseek', hasApiKey: true, enabled: true, models: ['deepseek-chat'] })
    ]

    // Even if user previously saved codex-cli, skip it if needs-login and select authenticated qoder-cn-cli
    const picked = selectPreferredBackend({
      locals,
      readyApis: apis,
      config: {
        defaultAgentId: 'codex-cli',
        defaultModel: 'gpt-6.2-sol',
        defaultReasoning: 'high',
        cliContextWindows: { 'qoder-cn-cli': 200_000 }
      }
    })
    expect(picked?.backendId).toBe('qoder-cn-cli')
    expect(picked?.model).toBe('Auto')
    expect(picked?.contextWindowOverride).toBe(200_000)

    // When NO CLI is authenticated, enabled API beats needs-login CLI
    const localsNoAuth: AgentBackendInfo[] = [
      makeBackend({ id: 'codex-cli', authState: 'needs-login' }),
      makeBackend({ id: 'dsh-cli', authState: 'unknown' })
    ]
    const apiPicked = selectPreferredBackend({
      locals: localsNoAuth,
      readyApis: apis,
      config: {
        defaultAgentId: '',
        defaultModel: '',
        defaultReasoning: 'medium',
        cliContextWindows: {}
      }
    })
    expect(apiPicked?.backendId).toBe('api-deepseek')
    expect(apiPicked?.model).toBe('deepseek-chat')
  })

  it('accurately grades hasReadyEngine & auth badge metadata for onboarding visibility', () => {
    const needsLoginOnly = [makeBackend({ id: 'claude-cli', status: 'available', authState: 'needs-login' })]
    const disabledApis = [makeApi({ presetId: 'api-deepseek', hasApiKey: false, enabled: false })]
    expect(hasReadyEngine(needsLoginOnly, disabledApis)).toBe(false)

    const withAuth = [makeBackend({ id: 'agy-cli', status: 'available', authState: 'authenticated' })]
    expect(hasReadyEngine(withAuth, disabledApis)).toBe(true)

    const withApi = [makeApi({ presetId: 'api-deepseek', hasApiKey: true, enabled: true })]
    expect(hasReadyEngine(needsLoginOnly, withApi)).toBe(true)

    expect(getAuthStateBadgeMeta(needsLoginOnly[0])).toEqual({ label: '需先登录', tone: 'warning' })
    expect(getAuthStateBadgeMeta(withAuth[0])).toEqual({ label: '已登录可用', tone: 'success' })
    expect(
      getAuthStateBadgeMeta(makeBackend({ id: 'dsh-cli', status: 'not-installed' }))
    ).toEqual({ label: '未安装', tone: 'muted' })
  })

  it('detects local auth indicators cleanly without leaking secret contents', () => {
    const fakeHome = mkTempDir('inknexus-auth-home-')

    expect(
      detectLocalAuthState({ id: 'agy-cli', installed: true, modelsFetched: true, homeDir: fakeHome, env: {} }).authState
    ).toBe('authenticated')
    expect(
      detectLocalAuthState({ id: 'agy-cli', installed: true, modelsFetched: false, homeDir: fakeHome, env: {} }).authState
    ).toBe('needs-login')

    // DSH uses InkNexus DeepSeek API Key automatically when present
    expect(
      detectLocalAuthState({
        id: 'dsh-cli',
        installed: true,
        homeDir: fakeHome,
        env: {},
        hasInkNexusDeepSeekKey: true
      }).authState
    ).toBe('authenticated')

    // Codex auth.json detection
    fs.mkdirSync(path.join(fakeHome, '.codex'), { recursive: true })
    fs.writeFileSync(path.join(fakeHome, '.codex', 'auth.json'), '{}', 'utf8')
    expect(
      detectLocalAuthState({ id: 'codex-cli', installed: true, homeDir: fakeHome, env: {} }).authState
    ).toBe('authenticated')

    // Claude credentials detection
    fs.mkdirSync(path.join(fakeHome, '.claude'), { recursive: true })
    fs.writeFileSync(path.join(fakeHome, '.claude', '.credentials.json'), '{}', 'utf8')
    expect(
      detectLocalAuthState({ id: 'claude-cli', installed: true, homeDir: fakeHome, env: {} }).authState
    ).toBe('authenticated')

    // Build login terminal command spec
    const spec = buildCliLoginLaunchSpec(
      makeBackend({ id: 'codex-cli', executablePath: 'C:\\npm\\codex.cmd' }),
      fakeHome
    )
    expect(spec?.cmd).toBe('cmd.exe')
    expect(spec?.args.join(' ')).toContain('login')
  })

  it('persists onboardingCompleted flag across AppDataStore reloads', () => {
    const root = mkTempDir('inknexus-onb-store-')
    const store1 = new AppDataStore({ rootDir: root })
    expect(store1.getConfig().onboardingCompleted).toBe(false)

    store1.saveConfig({ onboardingCompleted: true })
    const store2 = new AppDataStore({ rootDir: root })
    expect(store2.getConfig().onboardingCompleted).toBe(true)
  })

  it('normalizes model effort variants cleanly when selecting default model', () => {
    expect(parseModelEffortVariant('claude-sonnet-4-5-high').baseId).toBe('claude-sonnet-4-5')
    expect(parseModelEffortVariant('gpt-5-xhigh').baseId).toBe('gpt-5')
    expect(parseModelEffortVariant('deepseek-chat').baseId).toBe('deepseek-chat')
  })

  it('cleans up temporary DSH patch files when signal aborts before or during CLI test', async () => {
    const tmpDir = mkTempDir('inknexus-cli-abort-')
    const preAbort = new AbortController()
    preAbort.abort()

    const fakeDsh = path.join(tmpDir, 'sleep-dsh.cmd')
    fs.writeFileSync(fakeDsh, '@echo off\r\nping -n 10 127.0.0.1 >nul\r\n', 'utf8')

    // Build args into tmpDir to verify temp file creation & cleanup when pre-aborted via runner
    const built = buildCliCommandArgs({
      backend: makeBackend({ id: 'dsh-cli', executablePath: fakeDsh }),
      req: {
        requestId: 'req_pre_abort',
        selection: { backendId: 'dsh-cli', model: 'deepseek-flash', reasoning: 'low' },
        systemPrompt: 'Connectivity test.',
        userPrompt: 'Reply OK only.',
        projectRoot: tmpDir,
        permissionMode: 'diff-review',
        signal: preAbort.signal,
        onEvent: () => {}
      },
      combinedPrompt: 'test',
      mappedNativeReasoning: 'low',
      tmpDir
    })
    expect(built.tempFiles?.length).toBe(1)
    for (const f of built.tempFiles ?? []) {
      expect(fs.existsSync(f)).toBe(true)
      fs.unlinkSync(f)
    }

    const runner = new CliSubprocessRunner()
    const beforeFiles = new Set(fs.readdirSync(os.tmpdir()))
    const liveAbort = new AbortController()
    setTimeout(() => liveAbort.abort(), 150)

    await expect(
      runner.run(makeBackend({ id: 'dsh-cli', executablePath: fakeDsh }), {
        requestId: 'req_live_abort',
        selection: { backendId: 'dsh-cli', model: 'deepseek-flash', reasoning: 'low' },
        systemPrompt: 'Connectivity test.',
        userPrompt: 'Reply OK only.',
        projectRoot: tmpDir,
        permissionMode: 'diff-review',
        signal: liveAbort.signal,
        onEvent: () => {}
      })
    ).rejects.toThrow('用户已停止生成')

    const leaked = fs
      .readdirSync(os.tmpdir())
      .filter((f) => !beforeFiles.has(f) && f.startsWith(`inknexus-dsh-patch-${process.pid}-`))
    expect(leaked).toEqual([])
  }, 15000)

  it('always opens onboarding on first launch until onboardingCompleted is true, and groups ACP/CLI & Bridge prompt', () => {
    expect(shouldAutoOpenOnboarding({ onboardingCompleted: false, isSmoke: false })).toBe(true)
    expect(shouldAutoOpenOnboarding({ onboardingCompleted: undefined, isSmoke: false })).toBe(true)
    expect(shouldAutoOpenOnboarding({ onboardingCompleted: true, isSmoke: false })).toBe(false)
    expect(shouldAutoOpenOnboarding({ onboardingCompleted: false, isSmoke: true })).toBe(false)

    const grouped = groupLocalAgentsForOnboarding([
      makeBackend({ id: 'qoder-cn-cli', authState: 'authenticated', source: 'builtin' }),
      makeBackend({ id: 'custom-acp', kind: 'acp', authState: 'needs-login', source: 'custom-override' }),
      makeBackend({ id: 'workbuddy-cn-cli', authState: 'unknown', source: 'builtin' }),
      makeBackend({ id: 'missing-cli', status: 'not-installed' })
    ])
    expect(grouped.authenticated.map((a) => a.id)).toEqual(['qoder-cn-cli'])
    expect(grouped.needsLogin.map((a) => a.id)).toEqual(['custom-acp'])
    expect(grouped.unknown.map((a) => a.id)).toEqual(['workbuddy-cn-cli'])
    expect(grouped.notInstalled.map((a) => a.id)).toEqual(['missing-cli'])

    const prompt = buildAgentBridgeRepairPrompt({
      readmePath: 'C:\\InkNexus\\AGENT_BRIDGE_README.md',
      configPath: 'C:\\InkNexusData\\InkNexusStudio\\custom-agents.json',
      configDir: 'C:\\InkNexusData\\InkNexusStudio',
      installDir: 'C:\\InkNexus'
    })
    expect(prompt).toContain('C:\\InkNexus\\AGENT_BRIDGE_README.md')
    expect(prompt).toContain('custom-agents.json')
  })

  it('auto-creates 4 category folders when workspaceRoot changes and degrades safely on invalid paths', () => {
    const appDir = mkTempDir('inknexus-ws-app-')
    const customWs = path.join(mkTempDir('inknexus-ws-parent-'), 'NovelRoot')
    const store = new AppDataStore({ rootDir: appDir })

    const saved = store.saveConfig({ workspaceRoot: customWs, onboardingCompleted: true })
    expect(saved.workspaceRoot).toBe(customWs)
    for (const sub of ['长文小说', '短篇网文', 'AI剧本', '未分类']) {
      expect(fs.existsSync(path.join(customWs, sub))).toBe(true)
    }

    // Point workspaceRoot beneath a regular file to trigger mkdir failure; saveConfig should degrade safely without throwing
    const blockingFile = path.join(appDir, 'not-a-directory.txt')
    fs.writeFileSync(blockingFile, 'locked', 'utf8')
    const blockedWs = path.join(blockingFile, 'SubContents')
    expect(() => store.saveConfig({ workspaceRoot: blockedWs })).not.toThrow()
    expect(store.getConfig().workspaceRoot).toBe(blockedWs)
  })

  it('includes iFlytek Spark MaaS preset, metadata, and model formatting helpers', () => {
    const preset = API_PROVIDER_PRESETS.find((p) => p.id === 'api-spark')
    expect(preset).toBeDefined()
    expect(preset?.name).toBe('讯飞星火 · 星辰 MaaS')
    expect(preset?.baseUrl).toBe('https://maas-api.cn-huabei-1.xf-yun.com/v2')
    expect(preset?.protocol).toBe('openai-compatible')
    expect(preset?.defaultModels).toEqual(
      expect.arrayContaining(['spark-x2.6', 'spark-x2.6-4b', 'spark-x2.5', 'spark-x2.5-4b'])
    )
    expect(preset?.docHint).toBeTruthy()
    expect(preset?.docUrl).toContain('maas.xfyun.cn')

    const store = new AppDataStore({ rootDir: mkTempDir('inknexus-spark-cfg-') })
    const list = new ApiPresetService(store).listConfigs()
    const sparkCfg = list.find((c) => c.presetId === 'api-spark')
    expect(sparkCfg?.models).toEqual(expect.arrayContaining(['spark-x2.6', 'spark-x2.6-4b', 'spark-x2.5']))
    expect(sparkCfg?.docUrl).toBe(preset?.docUrl)
    expect(formatBackendShortName('api-spark')).toBe('讯飞星火')
    expect(formatModelDisplayName('spark-x2.5')).toBe('Spark-X2.5')
    expect(formatModelDisplayName('spark-x2.6-4b')).toBe('Spark-X2.6-4B')
    expect(resolveContextWindow('api-spark', 'spark-x2.6-4b')).toBe(1_000_000)
    expect(resolveContextWindow('api-spark', 'spark-x2.6')).toBe(1_000_000)
    expect(resolveContextWindow('api-spark', 'spark-x2.5')).toBe(128_000)
  })
})
