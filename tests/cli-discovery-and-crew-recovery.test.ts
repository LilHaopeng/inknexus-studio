import fs from 'fs'
import os from 'os'
import path from 'path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  AgentDiscoveryService,
  findNewestCodexDesktopBinary,
  saveCustomAgentExecutable,
  syncAgentAutoConfigApis
} from '../src/main/bridge/discovery'
import {
  CREW_DIRECT_OUTPUT_GUARD,
  buildCliCommandArgs,
  extractEventPayloadFromJson
} from '../src/main/bridge/cli-adapters'
import { buildPythonEnvWithDeps, isWindowsStorePythonStub } from '../src/main/installer/windows-env-setup'
import { createNovelCordisKernel } from '../src/main/harness/cordis-kernel'
import { InsGroupEngine } from '../src/main/harness/ins-group-engine'
import { registerNovelToolsPlugin } from '../src/main/harness/novel-tools-plugin'
import { registerTokenMeterPlugin } from '../src/main/harness/token-meter-plugin'
import { registerWorkspaceGuardPlugin } from '../src/main/harness/workspace-guard-plugin'
import { AppDataStore, ensureContentsStructure } from '../src/main/storage/appdata-store'
import { ProjectManager } from '../src/main/workspace/project-manager'

const tempRoots: string[] = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempRoots.push(dir)
  return dir
}

function makeEngineEnv(runAgent: ConstructorParameters<typeof InsGroupEngine>[0]['runAgent']) {
  const root = makeTempDir('inknexus-crew-rec-')
  const appDataDir = path.join(root, 'appdata')
  const workspaceRoot = path.join(root, 'Contents')
  ensureContentsStructure(workspaceRoot)
  const store = new AppDataStore({ rootDir: appDataDir })
  store.saveConfig({ workspaceRoot })
  const projectManager = new ProjectManager(store)
  const kernel = createNovelCordisKernel()
  const guard = registerWorkspaceGuardPlugin(kernel, () => store.getConfig().workspaceRoot)
  const tools = registerNovelToolsPlugin(kernel, { store, projectManager, guard })
  const tokenMeter = registerTokenMeterPlugin(kernel)
  const engine = new InsGroupEngine({
    store,
    projectManager,
    guard,
    tools,
    tokenMeter,
    kernel,
    runAgent
  })
  return { root, appDataDir, workspaceRoot, store, projectManager, kernel, guard, tools, engine }
}

afterEach(() => {
  while (tempRoots.length > 0) {
    fs.rmSync(tempRoots.pop()!, { recursive: true, force: true })
  }
})

describe('CLI Discovery Resilience & Crew Failure Recovery', () => {
  it('selects the newest Codex Desktop binary across versioned hash directories', () => {
    const localApp = makeTempDir('ink-codex-local-')
    const homeDir = makeTempDir('ink-codex-home-')
    const olderExe = path.join(localApp, 'OpenAI', 'Codex', 'bin', 'oldhash1234', 'codex.exe')
    const newerExe = path.join(localApp, 'OpenAI', 'Codex', 'bin', 'newhash5678', 'codex.exe')
    fs.mkdirSync(path.dirname(olderExe), { recursive: true })
    fs.mkdirSync(path.dirname(newerExe), { recursive: true })
    fs.writeFileSync(olderExe, 'old', 'utf8')
    fs.writeFileSync(newerExe, 'new', 'utf8')

    const oldTime = new Date(Date.now() - 120_000)
    const newTime = new Date(Date.now() - 5_000)
    fs.utimesSync(olderExe, oldTime, oldTime)
    fs.utimesSync(newerExe, newTime, newTime)

    expect(findNewestCodexDesktopBinary(localApp, homeDir)).toBe(newerExe)
  })

  it('falls back to auto-discovered path when custom-agents.json points to a stale non-existent binary and refreshes authState', async () => {
    const appDataDir = makeTempDir('ink-stale-override-')
    const validDsh = path.join(appDataDir, 'valid-dsh.cmd')
    fs.writeFileSync(validDsh, '@echo off\necho 0.2.2\n', 'utf8')

    // Write a stale path first, then confirm valid fallback or explicit saveCustomAgentExecutable upsert
    const stalePath = path.join(appDataDir, 'missing-folder', 'dsh.cmd')
    fs.writeFileSync(
      path.join(appDataDir, 'custom-agents.json'),
      JSON.stringify({
        agents: [
          { id: 'codex-cli', executablePath: path.join(appDataDir, 'gone', 'codex.exe') },
          { id: 'dsh-cli', executablePath: stalePath, env: { DEEPSEEK_API_KEY: 'sk-test-override' } }
        ]
      }),
      'utf8'
    )

    saveCustomAgentExecutable(appDataDir, 'dsh-cli', validDsh)
    const saved = JSON.parse(fs.readFileSync(path.join(appDataDir, 'custom-agents.json'), 'utf8')) as {
      agents: Array<{ id: string; executablePath?: string; env?: Record<string, string> }>
    }
    expect(saved.agents).toHaveLength(2)
    expect(saved.agents.find((a) => a.id === 'dsh-cli')?.executablePath).toBe(validDsh)
    expect(saved.agents.find((a) => a.id === 'dsh-cli')?.env?.DEEPSEEK_API_KEY).toBe('sk-test-override')

    const svc = new AgentDiscoveryService(appDataDir)
    const list = await svc.discoverLocalAgents()
    const dsh = list.find((a) => a.id === 'dsh-cli')
    expect(dsh?.status).toBe('available')
    expect(dsh?.executablePath).toBe(validDsh)
    expect(dsh?.authState).toBe('authenticated')
  }, 45000)

  it('injects CREW_DIRECT_OUTPUT_GUARD into non-coordinator crew prompts and parses AGY tool_call + DONE tool_result', async () => {
    const seenWorkerSystemPrompts: string[] = []
    const { engine, kernel } = makeEngineEnv(async (p) => {
      if (p.member.role === 'coordinator') {
        return '已确认立项。\n<inknexus_confirm_plan>{"title":"约束测试录","mode":"long-novel","needsWorldArchitect":true,"needsOutlineArchitect":false,"stopAfterStage":"world","reviewMode":"self"}</inknexus_confirm_plan>'
      }
      seenWorkerSystemPrompts.push(p.systemPrompt)
      return '### 世界观规则\n灵气平衡。'
    })

    const sess = engine.createSession()
    const t1 = await engine.runCoordinatorTurn({ sessionId: sess.id, userMessage: '立项《约束测试录》' })
    await engine.confirmPlanAndDispatch({
      sessionId: sess.id,
      confirmCardId: t1.confirmCard!.id
    })

    expect(seenWorkerSystemPrompts.length).toBeGreaterThanOrEqual(1)
    expect(seenWorkerSystemPrompts[0]).toContain(CREW_DIRECT_OUTPUT_GUARD)
    await kernel.dispose()

    const activeTool = extractEventPayloadFromJson({
      event: 'step_update',
      step_update: {
        step_index: 2,
        state: 'ACTIVE',
        step_type: 'tool',
        tool_name: 'read_file',
        tool_info: { parameters: { Path: '规划/plan.md' } }
      }
    })
    expect(activeTool.toolCallId).toBe('agy_step_2')
    expect(activeTool.toolName).toBe('read_file')
    expect(activeTool.toolArgs).toContain('plan.md')
    expect(activeTool.toolResultId).toBeUndefined()

    const doneTool = extractEventPayloadFromJson({
      event: 'step_update',
      step_update: {
        step_index: 2,
        state: 'DONE',
        step_type: 'tool',
        tool_name: 'read_file',
        tool_info: { parameters: { Path: '规划/plan.md' }, output: '16 lines, 3259 bytes' }
      }
    })
    expect(doneTool.toolResultId).toBe('agy_step_2')
    expect(doneTool.toolResultName).toBe('read_file')
    expect(doneTool.toolResultSummary).toContain('16 lines')
    expect(doneTool.toolResultError).toBe(false)
    expect(doneTool.toolName).toBeUndefined()
  })

  it('auto-retries when a crew member throws an empty-output error and completes the pipeline', async () => {
    let worldCalls = 0
    const seenReasonings: string[] = []
    const { engine, kernel } = makeEngineEnv(async (p) => {
      if (p.member.role === 'coordinator') {
        return '已确认立项。\n<inknexus_confirm_plan>{"title":"空输出重试录","mode":"long-novel","needsWorldArchitect":true,"needsOutlineArchitect":false,"stopAfterStage":"world","reviewMode":"self"}</inknexus_confirm_plan>'
      }
      if (p.member.role === 'world-architect') {
        worldCalls += 1
        seenReasonings.push(p.selection.reasoning)
        if (worldCalls === 1) {
          throw new Error('模型已完成思考但未返回正文回复（可能因工具权限受限或请求被中断）')
        }
        return '### 世界观设定\n1. 灵气与钓法共振。\n2. 严守大塘律法。'
      }
      return 'OK'
    })

    const sess = engine.createSession({
      coordinatorSelection: {
        backendId: 'agy-cli',
        model: 'gemini-4-neon',
        reasoning: 'high'
      }
    })
    const t1 = await engine.runCoordinatorTurn({ sessionId: sess.id, userMessage: '立项《空输出重试录》' })
    const result = await engine.confirmPlanAndDispatch({
      sessionId: sess.id,
      confirmCardId: t1.confirmCard!.id
    })

    expect(worldCalls).toBe(2)
    expect(seenReasonings).toEqual(['high', 'medium'])
    const worldArch = result.members.find((m) => m.role === 'world-architect')
    expect(worldArch?.state).toBe('waiting')
    expect(worldArch?.lastError).toBeUndefined()
    expect(result.boardMessages.some((b) => b.content.includes('降档重试'))).toBe(true)
    expect(fs.existsSync(path.join(result.activeProjectRoot!, '规划', 'worldplan.md'))).toBe(true)

    await kernel.dispose()
  })

  it('emits recovery-card, cleans up workflow state, and recovers cleanly on non-monitor worker failures', async () => {
    let failWorld = true
    const { engine, kernel } = makeEngineEnv(async (p) => {
      if (p.member.role === 'coordinator') {
        if (p.userPrompt.includes('成员执行异常通报')) {
          return '世界观工程师因网络超时失败，请点击下方卡片重试或切换模型。'
        }
        return '已准备启动。\n<inknexus_confirm_plan>{"title":"故障恢复录","mode":"long-novel","needsWorldArchitect":true,"needsOutlineArchitect":true,"stopAfterStage":"outline","reviewMode":"self"}</inknexus_confirm_plan>'
      }
      if (p.member.role === 'world-architect') {
        if (failWorld) {
          throw new Error('上游网关 502 Bad Gateway')
        }
        return '### 世界观规则\n沿河宗钓鱼境界分为台钓筑基、路亚金丹、海钓化神。'
      }
      if (p.member.role === 'outline-architect') {
        return '### 全书大纲\n第1章：骑小牛赴沿河宗。'
      }
      return 'OK'
    })

    const sess = engine.createSession()
    const t1 = await engine.runCoordinatorTurn({ sessionId: sess.id, userMessage: '立项《故障恢复录》' })
    const failedSess = await engine.confirmPlanAndDispatch({
      sessionId: sess.id,
      confirmCardId: t1.confirmCard!.id
    })

    expect(failedSess.workflowStartedAt).toBeUndefined()
    expect(failedSess.liveWorkflowSteps).toBeUndefined()
    expect(failedSess.tasks.some((t) => t.status === 'in_progress')).toBe(false)

    const failedWorld = failedSess.members.find((m) => m.role === 'world-architect')!
    expect(failedWorld.state).toBe('error')
    expect(failedWorld.lastError).toContain('502 Bad Gateway')
    // Dangling user prompt was popped so retries don't duplicate prompts
    expect(failedWorld.transcript).toHaveLength(0)

    expect(failedSess.boardMessages.some((b) => b.content.includes('成员执行异常'))).toBe(true)
    const recMsg = failedSess.messages.find((m) => m.kind === 'recovery-card')
    expect(recMsg?.recoveryCard?.status).toBe('pending')
    expect(recMsg?.recoveryCard?.anomalyKind).toBe('execution-error')

    // Switching model clears stuck error state immediately
    const afterSwitch = engine.switchMemberModel(sess.id, failedWorld.id, {
      backendId: failedWorld.selection.backendId,
      model: failedWorld.selection.model,
      reasoning: 'medium'
    })
    expect(afterSwitch.members.find((m) => m.id === failedWorld.id)?.state).toBe('waiting')
    expect(afterSwitch.members.find((m) => m.id === failedWorld.id)?.lastError).toBeUndefined()

    // Resume from recovery card to completion
    failWorld = false
    const recovered = await engine.resumeFromMonitorRecovery({
      sessionId: sess.id,
      recoveryId: recMsg!.recoveryCard!.id,
      action: 'retry-lower-or-off'
    })
    expect(fs.existsSync(path.join(recovered.activeProjectRoot!, '规划', 'worldplan.md'))).toBe(true)
    expect(fs.existsSync(path.join(recovered.activeProjectRoot!, '规划', 'outlineplan.md'))).toBe(true)
    expect(recovered.messages.find((m) => m.kind === 'recovery-card')?.recoveryCard?.status).toBe('resumed')

    await kernel.dispose()
  })

  it('injects deny command(*) settings file for AGY CLI when not in auto-write mode', () => {
    const tmpDir = makeTempDir('ink-agy-settings-')
    const agyBackend = {
      id: 'agy-cli',
      kind: 'cli' as const,
      name: 'AGY',
      description: '',
      status: 'available' as const,
      executablePath: 'C:\\Tools\\agy.exe',
      models: ['gemini-4-neon-high'],
      supportedReasoning: ['low' as const, 'medium' as const, 'high' as const, 'xhigh' as const],
      supportsStreamingThinking: true
    }

    const builtReadOnly = buildCliCommandArgs({
      backend: agyBackend,
      req: {
        requestId: 'req_ro',
        selection: { backendId: 'agy-cli', model: 'gemini-4-neon', reasoning: 'high' },
        systemPrompt: '你是大纲工程师',
        userPrompt: '生成分章大纲',
        projectRoot: tmpDir,
        permissionMode: 'diff-review',
        onEvent: () => {}
      },
      combinedPrompt: '生成分章大纲',
      mappedNativeReasoning: 'high',
      tmpDir
    })
    const settingsFlagIdx = builtReadOnly.args.indexOf('--settings')
    expect(settingsFlagIdx).toBeGreaterThan(-1)
    const settingsPath = builtReadOnly.args[settingsFlagIdx + 1]
    expect(builtReadOnly.tempFiles).toContain(settingsPath)
    const parsedSettings = JSON.parse(fs.readFileSync(settingsPath, 'utf8')) as {
      permissions?: { deny?: string[] }
    }
    expect(parsedSettings.permissions?.deny).toEqual(['command(*)'])

    const builtAutoWrite = buildCliCommandArgs({
      backend: agyBackend,
      req: {
        requestId: 'req_aw',
        selection: { backendId: 'agy-cli', model: 'gemini-4-neon', reasoning: 'high' },
        systemPrompt: 'Agent',
        userPrompt: 'Write file',
        projectRoot: tmpDir,
        permissionMode: 'auto-write',
        onEvent: () => {}
      },
      combinedPrompt: 'Write file',
      mappedNativeReasoning: 'high',
      tmpDir
    })
    expect(builtAutoWrite.args).toContain('--mode')
    expect(builtAutoWrite.args).toContain('accept-edits')
    expect(builtAutoWrite.args).not.toContain('--settings')
  })

  it('treats optional peer consultation errors after worldbuilding as non-fatal so outline stage still completes', async () => {
    let outlineCalls = 0
    const { engine, kernel } = makeEngineEnv(async (p) => {
      if (p.member.role === 'coordinator') {
        return '已确认。\n<inknexus_confirm_plan>{"title":"协同容错传","mode":"long-novel","needsWorldArchitect":true,"needsOutlineArchitect":true,"stopAfterStage":"outline","reviewMode":"self"}</inknexus_confirm_plan>'
      }
      if (p.member.role === 'world-architect') {
        return '### 世界观规则\n灵气平衡。\n<inknexus_peer>{"to":"outline-architect","message":"请核对前5章节奏"}</inknexus_peer>'
      }
      if (p.member.role === 'outline-architect') {
        outlineCalls += 1
        if (p.userPrompt.includes('协同询问')) {
          throw new Error('Upstream peer consultation 504')
        }
        return '### 全书分章大纲\n第1章：起势。'
      }
      return 'OK'
    })

    const sess = engine.createSession()
    const t1 = await engine.runCoordinatorTurn({ sessionId: sess.id, userMessage: '立项《协同容错传》' })
    const finalSess = await engine.confirmPlanAndDispatch({
      sessionId: sess.id,
      confirmCardId: t1.confirmCard!.id
    })

    const outlineArch = finalSess.members.find((m) => m.role === 'outline-architect')
    expect(outlineArch?.state).toBe('waiting')
    expect(outlineArch?.lastError).toBeUndefined()
    expect(finalSess.boardMessages.some((b) => b.content.includes('协同询问已跳过'))).toBe(true)
    expect(fs.existsSync(path.join(finalSess.activeProjectRoot!, '规划', 'worldplan.md'))).toBe(true)
    expect(fs.existsSync(path.join(finalSess.activeProjectRoot!, '规划', 'outlineplan.md'))).toBe(true)

    await kernel.dispose()
  })

  it('imports apiProviders via syncAgentAutoConfigApis, resolves env vars, scrubs plaintext keys, and detects WindowsStore Python stubs', () => {
    const appDataDir = makeTempDir('ink-autoconfig-sync-')
    const store = new AppDataStore({ rootDir: appDataDir })
    const customAgentsFile = path.join(appDataDir, 'custom-agents.json')

    fs.writeFileSync(
      customAgentsFile,
      JSON.stringify({
        agents: [],
        apiProviders: [
          {
            presetId: 'api-deepseek',
            apiKeyEnv: 'INKNEXUS_TEST_DS_KEY',
            models: ['deepseek-flash'],
            enabled: true
          },
          {
            presetId: 'api-custom',
            baseUrl: 'https://relay.example.com/v1',
            apiKey: 'test-plaintext-relay-secret',
            models: ['custom-model-v1'],
            enabled: true
          }
        ],
        defaultSelection: {
          backendId: 'api-deepseek',
          model: 'deepseek-flash',
          reasoning: 'medium'
        }
      }),
      'utf8'
    )

    const syncRes = syncAgentAutoConfigApis(appDataDir, store, {
      INKNEXUS_TEST_DS_KEY: 'test-env-deepseek-secret'
    })
    expect(syncRes.importedCount).toBe(2)
    expect(syncRes.updatedIds).toEqual(['api-deepseek', 'api-custom'])

    const secrets = store.getApiSecrets()
    expect(secrets['api-deepseek']?.apiKey).toBe('test-env-deepseek-secret')
    expect(secrets['api-custom']?.apiKey).toBe('test-plaintext-relay-secret')
    expect(secrets['api-custom']?.baseUrl).toBe('https://relay.example.com/v1')

    const cfg = store.getConfig()
    expect(cfg.defaultAgentId).toBe('api-deepseek')
    expect(cfg.defaultModel).toBe('deepseek-flash')

    const scrubbed = JSON.parse(fs.readFileSync(customAgentsFile, 'utf8')) as {
      apiProviders: Array<{ presetId: string; apiKey?: string; apiKeyImported?: boolean }>
    }
    const customEntry = scrubbed.apiProviders.find((p) => p.presetId === 'api-custom')
    expect(customEntry?.apiKey).toBeUndefined()
    expect(customEntry?.apiKeyImported).toBe(true)

    expect(isWindowsStorePythonStub('C:\\ProgramData\\Microsoft\\WindowsApps\\python.exe')).toBe(true)
    expect(isWindowsStorePythonStub('C:\\Python312\\python.exe')).toBe(false)

    const pyDepsDir = makeTempDir('ink-py-deps-')
    const pyEnv = buildPythonEnvWithDeps({}, [pyDepsDir])
    expect(pyEnv.PYTHONUTF8).toBe('1')
    expect(pyEnv.PYTHONIOENCODING).toBe('utf-8')
    expect(pyEnv.PYTHONPATH).toContain(pyDepsDir)
  })
})
