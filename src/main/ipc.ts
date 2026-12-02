import { app, BrowserWindow, clipboard, dialog, ipcMain, safeStorage, shell } from 'electron'
import { execFile } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import crypto from 'crypto'
import type {
  AgentBackendInfo,
  AgentSelection,
  AgentSessionRecord,
  AnnotationReply,
  AnnotationThread,
  AppConfig,
  BatchImportItem,
  ChatImageAttachment,
  ChatQuoteRef,
  ChatToolLogItem,
  CreationIntent,
  CreationMode,
  DocxDeliverablePayload,
  ExportFormat,
  ExportScope,
  ImageMediaType,
  ImportFileRole,
  ImportedFileItem,
  PermissionMode,
  ProjectCategory,
  ReviewHistoryEntry,
  ReviewMode,
  SessionPermissionPolicy,
  SkillId,
  StorageScope,
  StreamChunkEvent,
  SubTemplateId,
  SwarmJobConfig,
  WebSearchProviderId
} from '@shared/types'
import { stripAgentMarkupForDisplay } from '../shared/agent-markup-filter'
import { StreamDeltaCoalescer } from '../shared/stream-coalescer'
import { AppDataStore, resolveDefaultWorkspaceRoot, type SecretVault } from './storage/appdata-store'
import { SkillLoader } from './orchestrator/skill-loader'
import { PromptComposer } from './orchestrator/prompt-composer'
import { ContextAssembler } from './orchestrator/context-assembler'
import { ProjectManager } from './workspace/project-manager'
import { ImporterService } from './workspace/importer'
import { PythonRunner } from './workspace/python-runner'
import {
  exportProjectEnhanced,
  inspectProjectExportAvailability,
  isSubstantiveExportFile,
  scanExportableAssets,
  selectDeliverableAssets
} from './workspace/project-export'
import {
  AgentDiscoveryService,
  saveCustomAgentExecutable,
  syncAgentAutoConfigApis,
  syncAgentAutoConfigApisAsync
} from './bridge/discovery'
import { CliSubprocessRunner } from './bridge/cli-adapters'
import { AcpBridgeRunner } from './bridge/acp-adapter'
import { ApiPresetService } from './bridge/api-presets'
import { ApiAgentRunner } from './bridge/api-agent-adapter'
import { SwarmCoordinator, parseReviewOutput } from './swarm/swarm-coordinator'
import { SkillUpdaterService } from './updater/skill-updater'
import { APP_GITHUB_OWNER, APP_GITHUB_REPO, AppUpdaterService } from './updater/app-updater'
import { NovelCordisKernel, createNovelCordisKernel } from './harness/cordis-kernel'
import { NovelWorkspaceGuard, registerWorkspaceGuardPlugin } from './harness/workspace-guard-plugin'
import { NovelToolExecutor, registerNovelToolsPlugin } from './harness/novel-tools-plugin'
import { TokenMeterService, registerTokenMeterPlugin } from './harness/token-meter-plugin'
import { DshSidecarBridge } from './harness/dsh-sidecar-bridge'
import { InsGroupEngine } from './harness/ins-group-engine'

const electronVault: SecretVault = {
  encrypt(plain: string): string {
    if (safeStorage.isEncryptionAvailable()) {
      return safeStorage.encryptString(plain).toString('base64')
    }
    return Buffer.from(plain, 'utf8').toString('base64')
  },
  decrypt(cipher: string): string {
    const buf = Buffer.from(cipher, 'base64')
    if (safeStorage.isEncryptionAvailable()) {
      return safeStorage.decryptString(buf)
    }
    return buf.toString('utf8')
  }
}

export class StudioRuntime {
  public readonly store: AppDataStore
  public readonly skillLoader: SkillLoader
  public readonly composer: PromptComposer
  public readonly contextAssembler: ContextAssembler
  public readonly projectManager: ProjectManager
  public readonly importer: ImporterService
  public readonly pythonRunner: PythonRunner
  public readonly skillUpdater: SkillUpdaterService
  public readonly appUpdater: AppUpdaterService
  public readonly discovery: AgentDiscoveryService
  public readonly cliRunner: CliSubprocessRunner
  public readonly acpRunner: AcpBridgeRunner
  public readonly apiPresets: ApiPresetService
  public readonly apiRunner: ApiAgentRunner
  public readonly swarm: SwarmCoordinator
  public readonly cordisKernel: NovelCordisKernel
  public readonly workspaceGuard: NovelWorkspaceGuard
  public readonly novelTools: NovelToolExecutor
  public readonly tokenMeter: TokenMeterService
  public readonly dshSidecar: DshSidecarBridge
  public readonly insGroup: InsGroupEngine

  private cachedLocalAgents: AgentBackendInfo[] = []
  private activeChatControllers = new Map<string, AbortController>()
  private preSkillUpdateSessionIds = new Set<string>()
  private readonly streamCoalescer: StreamDeltaCoalescer
  private pendingSessionUpdates = new Map<string, AgentSessionRecord>()
  private sessionUpdateTimers = new Map<string, ReturnType<typeof setTimeout>>()

  private sendChatStreamEvent(ev: StreamChunkEvent): void {
    this.streamCoalescer.push(ev)
  }

  private sendSwarmSessionUpdated(session: AgentSessionRecord): void {
    const win = this.getMainWindow()
    if (!win || win.isDestroyed()) return
    const needsImmediateFlush =
      !session.members.some((m) => m.state === 'working') ||
      session.pendingApproval?.status === 'pending' ||
      session.pausedWorkflow?.status === 'paused'

    const existingTimer = this.sessionUpdateTimers.get(session.id)
    if (needsImmediateFlush) {
      if (existingTimer) {
        clearTimeout(existingTimer)
        this.sessionUpdateTimers.delete(session.id)
      }
      this.pendingSessionUpdates.delete(session.id)
      win.webContents.send('swarmBoard:session-updated', session)
      return
    }

    this.pendingSessionUpdates.set(session.id, session)
    if (!existingTimer) {
      const timer = setTimeout(() => {
        this.sessionUpdateTimers.delete(session.id)
        const latest = this.pendingSessionUpdates.get(session.id)
        this.pendingSessionUpdates.delete(session.id)
        const targetWin = this.getMainWindow()
        if (latest && targetWin && !targetWin.isDestroyed()) {
          targetWin.webContents.send('swarmBoard:session-updated', latest)
        }
      }, 80)
      if (typeof timer === 'object' && 'unref' in timer && typeof timer.unref === 'function') {
        timer.unref()
      }
      this.sessionUpdateTimers.set(session.id, timer)
    }
  }

  constructor(
    private readonly getMainWindow: () => BrowserWindow | null,
    private readonly onConfirmClose?: (action: 'minimize-to-tray' | 'exit', remember: boolean) => void
  ) {
    this.streamCoalescer = new StreamDeltaCoalescer((ev) => {
      const win = this.getMainWindow()
      if (win && !win.isDestroyed()) {
        win.webContents.send('chat:stream', ev)
      }
    }, 32)
    this.store = new AppDataStore({
      rootDir: path.join(app.getPath('appData'), 'InkNexusStudio'),
      vault: electronVault
    })
    this.skillLoader = new SkillLoader()
    this.composer = new PromptComposer(this.skillLoader)
    this.contextAssembler = new ContextAssembler()
    this.projectManager = new ProjectManager(this.store)
    this.importer = new ImporterService(this.projectManager)
    this.pythonRunner = new PythonRunner(this.skillLoader)
    this.skillUpdater = new SkillUpdaterService(this.skillLoader, this.store)
    this.appUpdater = new AppUpdaterService()
    this.discovery = new AgentDiscoveryService(this.store.rootDir)
    this.cliRunner = new CliSubprocessRunner()
    this.acpRunner = new AcpBridgeRunner()
    this.apiPresets = new ApiPresetService(this.store)
    try {
      syncAgentAutoConfigApis(this.store.rootDir, this.store)
    } catch {
      // Never block startup on malformed external auto-config file
    }
    void syncAgentAutoConfigApisAsync(this.store.rootDir, this.store).catch(() => {
      // Best-effort background refresh for Windows registry-only apiKeyEnv vars
    })
    this.apiRunner = new ApiAgentRunner(this.store, this.projectManager)

    this.cordisKernel = createNovelCordisKernel()
    this.workspaceGuard = registerWorkspaceGuardPlugin(
      this.cordisKernel,
      () => this.store.getConfig().workspaceRoot
    )
    this.tokenMeter = registerTokenMeterPlugin(this.cordisKernel)
    this.novelTools = registerNovelToolsPlugin(this.cordisKernel, {
      store: this.store,
      projectManager: this.projectManager,
      guard: this.workspaceGuard,
      pythonRunner: this.pythonRunner
    })
    this.dshSidecar = new DshSidecarBridge({
      store: this.store,
      workspaceRoot: this.store.getConfig().workspaceRoot,
      guard: this.workspaceGuard
    })

    this.insGroup = new InsGroupEngine({
      store: this.store,
      projectManager: this.projectManager,
      guard: this.workspaceGuard,
      tools: this.novelTools,
      tokenMeter: this.tokenMeter,
      kernel: this.cordisKernel,
      loadReviewStandards: (mode, subTemplate) =>
        this.skillLoader.loadReviewStandardsMarkdown(mode, subTemplate),
      loadStageReviewStandards: (stage, mode, subTemplate) =>
        this.skillLoader.loadStageReviewStandardsMarkdown(stage, mode, subTemplate),
      exportDeliverableDocx: async ({ projectRoot, title, mode, deliveredFiles }) => {
        try {
          const selected = selectDeliverableAssets(projectRoot, deliveredFiles)
          if (selected.files.length === 0) return null

          const safeTitle = title.trim().replace(/[\\/:*?"<>|]/g, '_') || path.basename(projectRoot)
          const preferredFileName = `《${safeTitle}》_交付.docx`
          let outPath: string | undefined

          if (selected.category === 'prose') {
            const allProseFiles = scanExportableAssets(projectRoot).filter((f) => f.category === 'prose')
            const allProseSubstantive =
              allProseFiles.length > 0 && allProseFiles.every((f) => isSubstantiveExportFile(f.absPath))
            if (allProseSubstantive) {
              const exported = await this.pythonRunner.exportProject({
                projectRoot,
                title,
                mode,
                format: 'docx'
              })
              outPath = exported.outputFiles.find((f) => f.toLowerCase().endsWith('.docx') && fs.existsSync(f))
            }
          }

          if (!outPath) {
            const res = await this.pythonRunner.exportSelectedAssets({
              projectRoot,
              title,
              category: selected.category,
              relPaths: selected.files.map((f) => f.relPath),
              mergeMode: 'merged',
              preferredFileName
            })
            outPath = res.outputFiles.find((f) => f.toLowerCase().endsWith('.docx') && fs.existsSync(f))
          }

          if (!outPath || !fs.existsSync(outPath)) return null
          const stat = fs.statSync(outPath)
          const chapterCount = selected.files.length
          const wordCount = selected.files.reduce((sum, item) => sum + item.wordCount, 0)
          const payload: DocxDeliverablePayload = {
            filePath: outPath,
            fileName: path.basename(outPath),
            title,
            projectRoot,
            sizeBytes: stat.size,
            wordCount,
            chapterCount,
            createdAt: Date.now()
          }
          return payload
        } catch {
          return null
        }
      },
      runAgent: async ({
        sessionId,
        cliSessionId,
        resumeNativeSession,
        historyMessages,
        deltaUserPrompt,
        member,
        selection,
        systemPrompt,
        userPrompt,
        imageAttachments,
        pureDialogue,
        readOnlyTools,
        webSearchEnabled,
        projectRoot,
        signal,
        onEvent
      }) => {
        const requestId = `dsh_${crypto.randomBytes(4).toString('hex')}`
        let capturedTelemetry: import('@shared/types').AgentTelemetrySnapshot | undefined
        let exactTelemetry: import('@shared/types').AgentTelemetrySnapshot | undefined
        let lastEstimatedTelemetryEmitAt = 0
        const emitChunk = (ev: StreamChunkEvent) => {
          if (onEvent) {
            onEvent(ev)
          } else {
            this.sendChatStreamEvent(ev)
          }
        }
        const forwardEvent = (ev: unknown) => {
          const typed = {
            ...(ev as StreamChunkEvent),
            swarmSessionId: sessionId,
            memberRole: member.role,
            memberId: member.id,
            memberName: member.displayName
          }
          if (typed.type === 'telemetry') {
            if (typed.telemetry.isEstimated && exactTelemetry) {
              return
            }
            capturedTelemetry = typed.telemetry
            if (!typed.telemetry.isEstimated) {
              exactTelemetry = typed.telemetry
            }
          }
          emitChunk(typed)
        }
        const effectiveContextWindow =
          selection.contextWindowOverride ||
          this.store.getConfig().cliContextWindows?.[selection.backendId] ||
          this.store.getApiSecrets()[selection.backendId]?.contextWindowTokens
        const estimatedPromptText = [
          systemPrompt,
          ...(historyMessages ?? []).map((m) => m.content),
          historyMessages && historyMessages.length > 0 && deltaUserPrompt !== undefined
            ? deltaUserPrompt
            : userPrompt
        ]
          .filter(Boolean)
          .join('\n')
        const tracker = this.tokenMeter.createStreamTracker({
          backendId: selection.backendId,
          model: selection.model,
          contextWindowTokens: effectiveContextWindow,
          promptText: estimatedPromptText,
          sourceLabel: selection.backendId.startsWith('api-') ? 'API 精确遥测' : 'CLI 实时估算'
        })
        const effectiveProjectRoot = projectRoot || this.store.ensureEmptySandboxDir()
        const res = await this.executeAgentTurn({
          requestId,
          selection,
          systemPrompt,
          userPrompt,
          historyMessages,
          deltaUserPrompt,
          resumeNativeSession,
          sessionId: cliSessionId,
          imageAttachments,
          pureDialogue,
          readOnlyTools,
          webSearchEnabled,
          projectRoot: effectiveProjectRoot,
          permissionMode: 'diff-review',
          signal,
          onEvent: (ev) => {
            const typed = {
              ...(ev as StreamChunkEvent),
              swarmSessionId: sessionId,
              memberRole: member.role,
              memberId: member.id,
              memberName: member.displayName
            }
            if (typed.type === 'text_delta' || typed.type === 'thinking_delta') {
              const snap = tracker.onDelta(typed.delta, typed.type === 'thinking_delta' ? 'thinking' : 'text')
              const now = Date.now()
              if (!exactTelemetry && now - lastEstimatedTelemetryEmitAt >= 350) {
                lastEstimatedTelemetryEmitAt = now
                forwardEvent({ requestId, type: 'telemetry', telemetry: snap })
              }
              emitChunk(typed)
              return
            }
            forwardEvent(typed)
          }
        })
        const finalTelemetry = exactTelemetry ?? capturedTelemetry ?? tracker.getSnapshot()
        return {
          fullText: res.fullText,
          thinkingText: res.thinkingText,
          sessionId: res.sessionId,
          telemetry: finalTelemetry,
          toolLogs: res.toolLogs,
          durationMs: res.durationMs
        }
      },
      onSessionUpdated: (session) => {
        this.sendSwarmSessionUpdated(session)
      }
    })

    this.swarm = new SwarmCoordinator(this.store, this.composer, this.contextAssembler, {
      runAgent: async ({ selection, systemPrompt, userPrompt, projectRoot, signal }) => {
        const res = await this.executeAgentTurn({
          requestId: `swarm_${crypto.randomBytes(4).toString('hex')}`,
          selection,
          systemPrompt,
          userPrompt,
          projectRoot,
          permissionMode: 'diff-review',
          signal,
          onEvent: () => {}
        })
        return res.fullText
      },
      runLint: (projectRoot, targetRelPath, mode) => this.pythonRunner.runLintForFile(projectRoot, targetRelPath, mode),
      readOriginalFile: (projectRoot, targetRelPath) => {
        try {
          return this.projectManager.readFile(projectRoot, targetRelPath).content
        } catch {
          return ''
        }
      },
      onUpdate: (jobs) => {
        this.getMainWindow()?.webContents.send('swarm:update', jobs)
      }
    })
  }

  async refreshLocalAgents(): Promise<AgentBackendInfo[]> {
    try {
      await syncAgentAutoConfigApisAsync(this.store.rootDir, this.store, process.env, {
        forceRefreshEnv: true
      })
    } catch {
      // ignore non-fatal auto-config sync error
    }
    const hasDeepSeekApiKey = Boolean(this.store.getApiSecrets()['api-deepseek']?.apiKey)
    this.cachedLocalAgents = await this.discovery.discoverLocalAgents({ hasDeepSeekApiKey })
    return this.cachedLocalAgents
  }

  async executeAgentTurn(params: {
    requestId: string
    selection: AgentSelection
    systemPrompt: string
    userPrompt: string
    historyMessages?: import('./bridge/types').AgentHistoryMessage[]
    deltaUserPrompt?: string
    resumeNativeSession?: boolean
    imageAttachments?: ChatImageAttachment[]
    pureDialogue?: boolean
    readOnlyTools?: boolean
    webSearchEnabled?: boolean
    projectRoot: string
    targetRelPath?: string
    permissionMode: PermissionMode
    sessionId?: string
    signal?: AbortSignal
    onEvent: (ev: unknown) => void
  }): Promise<{
    fullText: string
    thinkingText: string
    sessionId?: string
    toolLogs?: ChatToolLogItem[]
    durationMs?: number
  }> {
    const cfg = this.store.getConfig()
    const effectiveWebSearch = params.webSearchEnabled ?? cfg.webSearchEnabled ?? false
    const configuredCliWindow = cfg.cliContextWindows?.[params.selection.backendId]
    const resolvedSelection: AgentSelection =
      params.selection.contextWindowOverride || !configuredCliWindow
        ? params.selection
        : { ...params.selection, contextWindowOverride: configuredCliWindow }

    if (resolvedSelection.backendId.startsWith('api-')) {
      return this.apiRunner.run({
        ...params,
        webSearchEnabled: effectiveWebSearch,
        selection: resolvedSelection,
        onEvent: (ev) => params.onEvent(ev)
      })
    }

    if (this.cachedLocalAgents.length === 0) {
      await this.refreshLocalAgents()
    }
    let local = this.cachedLocalAgents.find((a) => a.id === resolvedSelection.backendId)
    if (!local || local.status === 'not-installed' || !local.executablePath || !fs.existsSync(local.executablePath)) {
      await this.refreshLocalAgents()
      local = this.cachedLocalAgents.find((a) => a.id === resolvedSelection.backendId)
    }
    if (!local) throw new Error(`未知 Agent 后端：${resolvedSelection.backendId}`)
    if (local.status === 'not-installed' || !local.executablePath || !fs.existsSync(local.executablePath)) {
      throw new Error(
        `未在本机找到「${local.name}」可执行文件，请前往「设置 → 本地 Agent CLI」点击「重新探测」或「指定路径」手动绑定。`
      )
    }

    let effectiveLocal = local
    if (local.id === 'dsh-cli' && !process.env.DEEPSEEK_API_KEY) {
      const dsSecret = this.store.getApiSecrets()['api-deepseek']?.apiKey
      if (dsSecret) {
        effectiveLocal = {
          ...local,
          customEnv: {
            ...(local.customEnv ?? {}),
            DEEPSEEK_API_KEY: dsSecret
          }
        }
      }
    }

    if (
      effectiveLocal.kind === 'acp' &&
      effectiveLocal.executablePath &&
      !['agy-cli', 'gemini-cli', 'qoder-cli'].includes(effectiveLocal.id)
    ) {
      const acpArgs = ['acp']
      return this.acpRunner.run(effectiveLocal.executablePath, acpArgs, {
        ...params,
        webSearchEnabled: effectiveWebSearch,
        selection: resolvedSelection,
        onEvent: (ev) => params.onEvent(ev)
      })
    }

    return this.cliRunner.run(effectiveLocal, {
      ...params,
      webSearchEnabled: effectiveWebSearch,
      selection: resolvedSelection,
      onEvent: (ev) => params.onEvent(ev)
    })
  }

  private buildReviewDiskManifest(projectRoot: string, targetRelPaths: string[], targetDirLabel?: string): string {
    const absRoot = path.resolve(projectRoot)
    const assets = scanExportableAssets(absRoot)
    const normalizedTargets = Array.from(
      new Set(targetRelPaths.map((p) => p.replace(/\\/g, '/').trim()).filter(Boolean))
    )
    const targetSet = new Set(normalizedTargets)

    const lines: string[] = [
      `- 作品根目录：\`${absRoot}\``,
      ...(targetDirLabel ? [`- 待审目标目录：\`${targetDirLabel}\``] : []),
      '- 本轮优先待审 `.md` 文件（请直接使用文件读取工具 `read_project_file` / `Read` 完整读取）：'
    ]
    if (normalizedTargets.length > 0) {
      normalizedTargets.forEach((rel, idx) => {
        const abs = path.resolve(absRoot, rel)
        let chars = 0
        try {
          chars = fs.readFileSync(abs, 'utf8').replace(/\s+/g, '').length
        } catch {
          chars = 0
        }
        lines.push(`  ${idx + 1}. \`${rel}\`（${chars > 0 ? `约 ${chars.toLocaleString()} 字｜` : ''}路径：\`${abs}\`）`)
      })
    }

    const refs = assets.filter((a) => !targetSet.has(a.relPath))
    if (refs.length > 0) {
      const grouped = new Map<string, string[]>()
      for (const item of refs) {
        const label =
          item.category === 'world'
            ? '世界观与设定'
            : item.category === 'outline'
              ? '大纲与细纲'
              : item.category === 'prose'
                ? '其他章节/剧本'
                : '台账与声口卡'
        const arr = grouped.get(label) ?? []
        arr.push(`\`${item.relPath}\``)
        grouped.set(label, arr)
      }
      lines.push('- 同工程可按需读取的参考文件：')
      for (const [label, arr] of grouped.entries()) {
        lines.push(`  - 【${label}】${arr.slice(0, 14).join('、')}${arr.length > 14 ? ` 等共 ${arr.length} 份` : ''}`)
      }
    }
    return lines.join('\n')
  }

  private async runReviewPass(params: {
    round: 1 | 2
    mode: CreationMode
    subTemplate?: SubTemplateId
    title: string
    draftText?: string
    referenceContext?: string
    diskManifest?: string
    projectRoot: string
    selection: AgentSelection
    signal?: AbortSignal
  }) {
    const standards = this.skillLoader.loadReviewStandardsMarkdown(params.mode, params.subTemplate)
    const sys = [
      params.round === 1
        ? '你是严谨的文学与短剧一审编辑，必须严格依据《统一审查规范》与项目磁盘上的实存 .md 文件客观判定。'
        : '你是资深二审主编，必须严格依据《统一审查规范》并换用全新视角复核文风声口、去 AI 味、对白张力与阅读呼吸感。',
      '',
      standards.filePath
        ? `【统一审查规范（${standards.filePath}）】`
        : '【统一审查规范（review-standards.md）】',
      standards.content
    ].join('\n')

    const runOnce = async (useInline: boolean) =>
      this.executeAgentTurn({
        requestId: `rev_${Date.now()}_${params.round}_${useInline ? 'inl' : 'path'}`,
        selection: params.selection,
        systemPrompt: sys,
        userPrompt: this.composer.composeReviewPrompt({
          round: params.round,
          mode: params.mode,
          subTemplate: params.subTemplate,
          title: params.title,
          reviewStandardsMd: '（详见系统提示中的完整《统一审查规范》）',
          ...(useInline || !params.diskManifest
            ? {
                draftText: params.draftText ?? '',
                referenceContext: params.referenceContext ?? ''
              }
            : {
                diskManifest: params.diskManifest
              })
        }),
        projectRoot: params.projectRoot,
        readOnlyTools: true,
        permissionMode: 'diff-review',
        signal: params.signal,
        onEvent: () => {}
      })

    let res = await runOnce(false)
    const noToolsUsed = !res.toolLogs || res.toolLogs.length === 0
    if (
      params.diskManifest &&
      params.draftText &&
      noToolsUsed &&
      /无法(?:直接)?(?:读取|访问|打开|查看).{0,14}(?:本地|磁盘|文件|目录)|请(?:直接)?(?:粘贴|提供|发送|附上).{0,14}(?:正文|原文|文件内容|待审稿件)|没有(?:提供|附上|包含).{0,12}(?:正文|稿件|文件内容)|cannot\s+(?:read|access)\s+(?:local\s+)?files/i.test(
        res.fullText || ''
      )
    ) {
      res = await runOnce(true)
    }
    return parseReviewOutput(res.fullText)
  }

  registerIpc(): void {
    // Window controls & App Info
    ipcMain.handle('window:minimize', () => this.getMainWindow()?.minimize())
    ipcMain.handle('window:maximize', () => {
      const win = this.getMainWindow()
      if (!win) return false
      if (win.isMaximized()) win.unmaximize()
      else win.maximize()
      return win.isMaximized()
    })
    ipcMain.handle('window:close', () => this.getMainWindow()?.close())
    ipcMain.handle('window:confirmClose', (_, action: 'minimize-to-tray' | 'exit', remember: boolean) => {
      this.onConfirmClose?.(action, remember)
    })
    ipcMain.handle('window:isMaximized', () => this.getMainWindow()?.isMaximized() ?? false)
    ipcMain.handle('window:setThemeBackground', (_, isDark: boolean) => {
      this.getMainWindow()?.setBackgroundColor(isDark ? '#11121E' : '#F1F2FA')
    })

    ipcMain.handle('app:getInfo', () => ({
      version: this.appUpdater.getCurrentVersion(),
      author: '@LilHaopeng',
      repoUrl: `https://github.com/${APP_GITHUB_OWNER}/${APP_GITHUB_REPO}`,
      authorUrl: `https://github.com/${APP_GITHUB_OWNER}`,
      isSmoke: process.argv.some((a) => a.startsWith('--smoke-'))
    }))
    ipcMain.handle('app:openExternal', (_, url: string) => shell.openExternal(url))

    // Config
    ipcMain.handle('config:get', () => this.store.getConfig())
    ipcMain.handle('config:getDefaultWorkspaceRoot', () => resolveDefaultWorkspaceRoot())
    ipcMain.handle('config:save', (_, patch: Partial<AppConfig>) => {
      const saved = this.store.saveConfig(patch)
      if (patch.theme) {
        this.getMainWindow()?.setBackgroundColor(patch.theme === 'aurora-dark' ? '#11121E' : '#F1F2FA')
      }
      return saved
    })

    // Projects & Files
    ipcMain.handle('projects:scan', (_, workspaceRoot?: string) =>
      this.projectManager.scanWorkspaceProjects(workspaceRoot || this.store.getConfig().workspaceRoot)
    )
    ipcMain.handle(
      'projects:create',
      (_, params: { parentDir?: string; title: string; mode: CreationMode; subTemplate?: SubTemplateId }) => {
        const parent = params.parentDir || this.store.getConfig().workspaceRoot
        return this.projectManager.createNewProject({ ...params, parentDir: parent })
      }
    )
    ipcMain.handle('projects:assets', (_, projectRoot: string) => {
      this.projectManager.watchProject(projectRoot, (relPath) => {
        this.getMainWindow()?.webContents.send('project:external-change', { projectRoot, relPath })
      })
      return this.projectManager.listAssets(projectRoot)
    })
    ipcMain.handle('projects:readFile', (_, projectRoot: string, relPath: string) =>
      this.projectManager.readFile(projectRoot, relPath)
    )
    ipcMain.handle('projects:writeFile', (_, projectRoot: string, relPath: string, content: string, createSnap = false) => {
      if (createSnap) {
        try {
          const prev = this.projectManager.readFile(projectRoot, relPath).content
          this.store.createSnapshot(projectRoot, path.join(projectRoot, relPath), prev, 'manual', '手动存盘前快照')
        } catch {
          // ignore if new
        }
      }
      return this.projectManager.writeFile(projectRoot, relPath, content)
    })
    ipcMain.handle('projects:createFile', (_, projectRoot: string, relPath: string, initial?: string) =>
      this.projectManager.createFile(projectRoot, relPath, initial)
    )
    ipcMain.handle('projects:openFolder', (_, targetPath: string) => shell.openPath(targetPath))

    // Native OS file actions for delivered documents (.docx etc.)
    ipcMain.handle('files:openWithDefault', async (_, filePath: string) => {
      try {
        const resolved = path.resolve(filePath || '')
        if (!filePath || !fs.existsSync(resolved)) {
          return { ok: false, error: '文件不存在或已被移动，请先重新导出' }
        }
        const errMsg = await shell.openPath(resolved)
        if (errMsg) {
          return { ok: false, error: errMsg }
        }
        return { ok: true }
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      }
    })
    ipcMain.handle('files:copyFileToClipboard', async (_, filePath: string) => {
      try {
        const resolved = path.resolve(filePath || '')
        if (!filePath || !fs.existsSync(resolved)) {
          return { ok: false, error: '文件不存在或已被移动' }
        }
        if (process.platform === 'win32') {
          const copiedViaPs = await new Promise<boolean>((resolve) => {
            execFile(
              'powershell.exe',
              [
                '-NoProfile',
                '-NonInteractive',
                '-STA',
                '-Command',
                'Set-Clipboard -LiteralPath $env:INKNEXUS_CLIP_FILE'
              ],
              {
                env: { ...process.env, INKNEXUS_CLIP_FILE: resolved },
                windowsHide: true,
                timeout: 6000
              },
              (err) => resolve(!err)
            )
          })
          if (copiedViaPs) {
            return { ok: true, mode: 'file' as const }
          }
          try {
            clipboard.writeBuffer('FileNameW', Buffer.from(`${resolved}\0`, 'utf16le'))
            return { ok: true, mode: 'file' as const }
          } catch {
            clipboard.writeText(resolved)
            return { ok: true, mode: 'path' as const }
          }
        }
        if (process.platform === 'darwin') {
          const copiedMac = await new Promise<boolean>((resolve) => {
            execFile(
              'osascript',
              ['-e', 'on run argv\nset the clipboard to (POSIX file (item 1 of argv))\nend run', resolved],
              { timeout: 5000 },
              (err) => resolve(!err)
            )
          })
          if (copiedMac) return { ok: true, mode: 'file' as const }
        }
        clipboard.writeText(resolved)
        return { ok: true, mode: 'path' as const }
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      }
    })
    ipcMain.handle('files:saveFileAs', async (_, filePath: string, suggestedName?: string) => {
      try {
        const resolved = path.resolve(filePath || '')
        if (!filePath || !fs.existsSync(resolved)) {
          return { ok: false, error: '源文件不存在或已被移动' }
        }
        const defaultName = (suggestedName || path.basename(resolved)).replace(/[\\/:*?"<>|]/g, '_')
        const cfg = this.store.getConfig()
        const baseDir = [cfg.lastExportDir, path.dirname(resolved), app.getPath('documents')].find(
          (d) => typeof d === 'string' && d.trim().length > 0 && fs.existsSync(d)
        )
        const ext = path.extname(defaultName).replace(/^\./, '').toLowerCase() || 'docx'
        const res = await dialog.showSaveDialog({
          title: '文档另存为',
          defaultPath: baseDir ? path.join(baseDir, defaultName) : defaultName,
          filters:
            ext === 'docx'
              ? [
                  { name: 'Word 文档 (*.docx)', extensions: ['docx'] },
                  { name: '所有文件', extensions: ['*'] }
                ]
              : [{ name: '所有文件', extensions: ['*'] }]
        })
        if (res.canceled || !res.filePath) {
          return { ok: false, canceled: true }
        }
        fs.mkdirSync(path.dirname(res.filePath), { recursive: true })
        fs.copyFileSync(resolved, res.filePath)
        this.store.saveConfig({ lastExportDir: path.dirname(res.filePath) })
        return { ok: true, savedPath: res.filePath }
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      }
    })
    ipcMain.handle('files:showInFolder', async (_, filePath: string) => {
      try {
        const resolved = path.resolve(filePath || '')
        if (!filePath) return { ok: false, error: '无效路径' }
        if (fs.existsSync(resolved)) {
          shell.showItemInFolder(resolved)
          return { ok: true }
        }
        const parent = path.dirname(resolved)
        if (fs.existsSync(parent)) {
          await shell.openPath(parent)
          return { ok: true }
        }
        return { ok: false, error: '文件与所在目录均不存在' }
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      }
    })
    ipcMain.handle('files:copyPath', (_, filePath: string) => {
      try {
        if (!filePath) return { ok: false, error: '无效路径' }
        clipboard.writeText(path.resolve(filePath))
        return { ok: true }
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      }
    })
    ipcMain.handle(
      'projects:classify',
      (_, projectRoot: string, targetCategory: Exclude<ProjectCategory, 'unclassified'>) => {
        const ws = this.store.getConfig().workspaceRoot
        this.projectManager.classifyAndMoveProject(ws, projectRoot, targetCategory)
        return this.projectManager.scanWorkspaceProjects(ws)
      }
    )
    ipcMain.handle('projects:deleteFolder', (_, projectRoot: string) => {
      const ws = this.store.getConfig().workspaceRoot
      this.projectManager.deleteProjectFolder(ws, projectRoot)
      return this.projectManager.scanWorkspaceProjects(ws)
    })
    ipcMain.handle('projects:pickExportDir', async (_, defaultDir?: string) => {
      const cfg = this.store.getConfig()
      const candidate = [cfg.lastExportDir, defaultDir, cfg.workspaceRoot].find(
        (d) => typeof d === 'string' && d.trim().length > 0 && fs.existsSync(d)
      )
      const res = await dialog.showOpenDialog({
        title: '选择导出保存目录',
        defaultPath: candidate,
        properties: ['openDirectory', 'createDirectory']
      })
      if (res.canceled || !res.filePaths[0]) return null
      const picked = res.filePaths[0]
      this.store.saveConfig({ lastExportDir: picked })
      return picked
    })

    // Canon locks
    ipcMain.handle('canon:list', (_, projectRoot: string) => this.store.listCanonLocks(projectRoot))
    ipcMain.handle('canon:set', (_, projectRoot: string, relPath: string, locked: boolean) =>
      this.store.setCanonLock(projectRoot, relPath, locked)
    )

    // Dialogs & Importer
    ipcMain.handle('dialog:pickFiles', async () => {
      const res = await dialog.showOpenDialog({
        title: '选择作品、ZIP 工程包或素材文件（支持多选）',
        properties: ['openFile', 'multiSelections'],
        filters: [{ name: '作品工程包与文档素材', extensions: ['zip', 'pdf', 'docx', 'txt', 'md'] }]
      })
      return res.canceled ? [] : res.filePaths
    })
    ipcMain.handle('dialog:pickAttachments', async () => {
      const res = await dialog.showOpenDialog({
        title: '上传图片或参考素材（图片 / ZIP / PDF / Docx / TXT / MD）',
        properties: ['openFile', 'multiSelections'],
        filters: [
          {
            name: '所有支持素材',
            extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'zip', 'pdf', 'docx', 'txt', 'md']
          },
          { name: '图片素材', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif'] },
          { name: '文档与作品包', extensions: ['zip', 'pdf', 'docx', 'txt', 'md'] }
        ]
      })
      if (res.canceled || res.filePaths.length === 0) {
        return { images: [], files: [] }
      }
      const imgExts = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif'])
      const imagePaths: string[] = []
      const docPaths: string[] = []
      for (const fp of res.filePaths) {
        if (imgExts.has(path.extname(fp).toLowerCase())) {
          imagePaths.push(fp)
        } else {
          docPaths.push(fp)
        }
      }
      const images: ChatImageAttachment[] = []
      for (const fp of imagePaths.slice(0, 6)) {
        images.push(this.store.saveImageAttachment({ sourcePath: fp }))
      }
      const files = docPaths.length > 0 ? await this.importer.parseBatchImportFiles(docPaths) : []
      return { images, files }
    })
    ipcMain.handle('dialog:pickImages', async () => {
      const res = await dialog.showOpenDialog({
        title: '选择图片参考素材（支持多选，最多 6 张）',
        properties: ['openFile', 'multiSelections'],
        filters: [{ name: '图片素材', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif'] }]
      })
      if (res.canceled || res.filePaths.length === 0) return []
      const out: ChatImageAttachment[] = []
      for (const fp of res.filePaths.slice(0, 6)) {
        out.push(this.store.saveImageAttachment({ sourcePath: fp }))
      }
      return out
    })
    ipcMain.handle(
      'attachments:saveImage',
      (
        _,
        input: {
          dataBase64?: string
          sourcePath?: string
          name?: string
          mediaType?: ImageMediaType
          width?: number
          height?: number
        }
      ) => this.store.saveImageAttachment(input)
    )
    ipcMain.handle('attachments:readFull', (_, localPath: string) =>
      this.store.readImageAttachmentDataUrl(localPath)
    )
    ipcMain.handle('dialog:pickFolder', async (_, defaultPath?: string) => {
      const candidate = [defaultPath, this.store.getConfig().workspaceRoot].find(
        (d) => typeof d === 'string' && d.trim().length > 0 && fs.existsSync(d)
      )
      const res = await dialog.showOpenDialog({
        title: '选择本地小说工作目录',
        defaultPath: candidate,
        properties: ['openDirectory', 'createDirectory']
      })
      return res.canceled ? null : res.filePaths[0] ?? null
    })
    ipcMain.handle('importer:parsePaths', (_, paths: string[]) => this.importer.parsePaths(paths))
    ipcMain.handle('importer:parseBatch', (_, paths: string[]) => this.importer.parseBatchImportFiles(paths))
    ipcMain.handle(
      'importer:archiveBatchToUnclassified',
      (_, params: { items: BatchImportItem[] }) =>
        this.importer.archiveBatchToUnclassified({
          items: params.items,
          workspaceRoot: this.store.getConfig().workspaceRoot,
          store: this.store
        })
    )
    ipcMain.handle('dialog:pickZip', async () => {
      const res = await dialog.showOpenDialog({
        title: '选择完整作品工程包 (.zip)',
        properties: ['openFile'],
        filters: [{ name: '作品工程包', extensions: ['zip'] }]
      })
      return res.canceled ? null : res.filePaths[0] ?? null
    })
    ipcMain.handle('importer:previewZip', (_, zipPath: string) => this.importer.previewProjectZip(zipPath))
    ipcMain.handle(
      'importer:importZip',
      (_, params: { zipPath: string; title?: string; mode?: CreationMode; backupOriginal?: boolean }) =>
        this.importer.importProjectZip({
          ...params,
          workspaceRoot: this.store.getConfig().workspaceRoot
        })
    )
    ipcMain.handle(
      'importer:materialize',
      (_, params: { parentDir?: string; title: string; mode: CreationMode; files: ImportedFileItem[] }) => {
        const parent = params.parentDir || this.store.getConfig().workspaceRoot
        return this.importer.materializeIntoProject({ ...params, parentDir: parent })
      }
    )

    // Prompt Orchestration & Context
    ipcMain.handle(
      'prompt:composeScratch',
      (_, params: { mode: CreationMode; subTemplate?: SubTemplateId; title: string; userIdea?: string }) =>
        this.composer.composeFromScratch(params)
    )
    ipcMain.handle(
      'prompt:composeImport',
      (
        _,
        params: {
          mode: CreationMode
          intent: CreationIntent
          customIntentText?: string
          projectTitle: string
          files: ImportedFileItem[]
          userNotes?: string
        }
      ) => this.composer.composeFromImport(params)
    )
    ipcMain.handle(
      'prompt:composeAnnotation',
      (
        _,
        params: {
          mode: CreationMode
          filePath: string
          chapterText: string
          annotations: AnnotationThread[]
          extraNote?: string
        }
      ) => this.composer.composeAnnotationRevision(params)
    )
    ipcMain.handle('context:assemble', (_, projectRoot: string, currentFilePath?: string, mode?: CreationMode) =>
      this.contextAssembler.assemble(projectRoot, currentFilePath, mode)
    )
    ipcMain.handle('skills:list', () => this.skillUpdater.listRegistry())
    ipcMain.handle('skills:checkUpdate', (_, skillId: SkillId) => this.skillUpdater.checkSkillUpdate(skillId))
    ipcMain.handle('skills:checkAllUpdates', async () => {
      const list = this.skillUpdater.listRegistry()
      return Promise.all(list.map((s) => this.skillUpdater.checkSkillUpdate(s.id).catch(() => s)))
    })
    ipcMain.handle('skills:pullUpdate', (_, skillId: SkillId) => {
      for (const s of this.insGroup.listSessions()) {
        this.preSkillUpdateSessionIds.add(s.id)
      }
      return this.skillUpdater.pullSkillUpdate(skillId)
    })
    ipcMain.handle('skills:pullAllUpdates', (_, candidateIds?: SkillId[]) => {
      for (const s of this.insGroup.listSessions()) {
        this.preSkillUpdateSessionIds.add(s.id)
      }
      return this.skillUpdater.pullAllUpdatableSkills(candidateIds)
    })
    ipcMain.handle('skills:pickLocal', async () => {
      const win = this.getMainWindow()
      const choice = win
        ? await dialog.showMessageBox(win, {
            type: 'question',
            buttons: ['选择 Skill 文件夹', '选择 Skill .zip 包', '取消'],
            defaultId: 0,
            cancelId: 2,
            title: '导入本地 Skill',
            message: '请选择要导入的本地 Skill 来源形态'
          })
        : { response: 0 }
      if (choice.response === 2) return null
      if (choice.response === 1) {
        const res = await dialog.showOpenDialog({
          title: '选择 Skill 压缩包 (.zip)',
          properties: ['openFile'],
          filters: [{ name: 'Skill 压缩包', extensions: ['zip'] }]
        })
        return res.canceled ? null : res.filePaths[0] ?? null
      }
      const res = await dialog.showOpenDialog({
        title: '选择包含 SKILL.md 的本地 Skill 文件夹',
        properties: ['openDirectory']
      })
      return res.canceled ? null : res.filePaths[0] ?? null
    })
    ipcMain.handle('skills:importLocal', (_, sourcePath: string) => this.skillUpdater.importLocalSkill(sourcePath))
    ipcMain.handle('skills:installGithub', (_, repoUrl: string) => this.skillUpdater.installSkillFromGithub(repoUrl))
    ipcMain.handle(
      'skills:createCustom',
      (_, params: { id: string; name: string; description: string; content: string }) =>
        this.skillUpdater.createCustomSkill(params)
    )
    ipcMain.handle('skills:toggleEnabled', (_, id: SkillId, enabled: boolean) =>
      this.skillUpdater.toggleSkillEnabled(id, enabled)
    )
    ipcMain.handle('skills:deleteCustom', (_, id: SkillId) => this.skillUpdater.deleteCustomSkill(id))
    ipcMain.handle('skills:syncBuiltin', () => {
      const synced = this.skillLoader.syncBuiltinSkills()
      return {
        updated: synced.updated,
        unchanged: synced.unchanged,
        registry: this.skillUpdater.listRegistry()
      }
    })

    // App Self-Updater
    ipcMain.handle('updater:check', () => this.appUpdater.checkForUpdates())
    ipcMain.handle('updater:getPending', () => this.appUpdater.getPendingUpdate())
    ipcMain.handle(
      'updater:downloadUpdate',
      async (_, params: { version: string; downloadUrl: string; assetName: string }) => {
        try {
          return await this.appUpdater.downloadUpdate(params, (percent, label) => {
            this.getMainWindow()?.webContents.send('updater:progress', { percent, label })
          })
        } catch (err) {
          this.getMainWindow()?.webContents.send('updater:progress', {
            percent: -1,
            label: err instanceof Error ? err.message : String(err)
          })
          throw err
        }
      }
    )
    ipcMain.handle('updater:installPendingAndRelaunch', () => this.appUpdater.installPendingAndRelaunch())
    ipcMain.handle('updater:downloadAndInstall', async (_, downloadUrl: string, assetName: string) => {
      try {
        return await this.appUpdater.downloadAndInstall(downloadUrl, assetName, (percent, label) => {
          this.getMainWindow()?.webContents.send('updater:progress', { percent, label })
        })
      } catch (err) {
        this.getMainWindow()?.webContents.send('updater:progress', {
          percent: -1,
          label: err instanceof Error ? err.message : String(err)
        })
        throw err
      }
    })

    // Agents & API Presets
    ipcMain.handle('agents:discover', () => this.refreshLocalAgents())
    ipcMain.handle('agents:getBridgePaths', () => this.discovery.getBridgePaths())
    ipcMain.handle('agents:pickExecutable', async (_, agentId: string) => {
      const win = this.getMainWindow()
      const dialogOpts: Electron.OpenDialogOptions = {
        title: `选择 ${agentId} 本地可执行文件`,
        properties: ['openFile'],
        filters: [
          { name: 'CLI 可执行文件', extensions: ['exe', 'cmd', 'bat', 'mjs', 'js'] },
          { name: '所有文件', extensions: ['*'] }
        ]
      }
      const res = win
        ? await dialog.showOpenDialog(win, dialogOpts)
        : await dialog.showOpenDialog(dialogOpts)
      if (res.canceled || res.filePaths.length === 0) {
        return { canceled: true }
      }
      const executablePath = res.filePaths[0]
      saveCustomAgentExecutable(this.store.rootDir, agentId, executablePath)
      const agents = await this.refreshLocalAgents()
      return { canceled: false, executablePath, agents }
    })
    ipcMain.handle('agents:launchLogin', (_, backend: AgentBackendInfo) =>
      this.discovery.launchCliLoginTerminal(backend)
    )
    ipcMain.handle('agents:testLocal', async (_, backend: AgentBackendInfo) => {
      if (!backend.executablePath || backend.status === 'not-installed') {
        return {
          ok: false,
          authState: 'needs-login' as const,
          message: '本机未检测到可执行文件，请先安装或选择其他引擎'
        }
      }
      if (!this.cachedLocalAgents.some((a) => a.id === backend.id)) {
        this.cachedLocalAgents.push(backend)
      }
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), 25000)
      const startedAt = Date.now()
      try {
        const res = await this.executeAgentTurn({
          requestId: `test_${Date.now()}`,
          selection: {
            backendId: backend.id,
            model: backend.models[0] || '',
            reasoning: backend.supportedReasoning?.[0] ?? 'low'
          },
          systemPrompt: 'Connectivity test.',
          userPrompt: 'Reply OK only.',
          projectRoot: os.tmpdir(),
          permissionMode: 'diff-review',
          signal: controller.signal,
          onEvent: () => {}
        })
        const latencyMs = Date.now() - startedAt
        const cached = this.cachedLocalAgents.find((a) => a.id === backend.id)
        if (cached) {
          cached.authState = 'authenticated'
          cached.authHint = `真机 1-token 实测通过（${(latencyMs / 1000).toFixed(1)}s）`
          cached.errorMessage = undefined
        }
        return {
          ok: true,
          authState: 'authenticated' as const,
          latencyMs,
          message: `真实对话连通成功（${(latencyMs / 1000).toFixed(1)}s）：${(res.fullText || 'OK').trim().slice(0, 60)}`
        }
      } catch (err) {
        const latencyMs = Date.now() - startedAt
        const raw = err instanceof Error ? err.message : String(err)
        const msg = controller.signal.aborted
          ? '连接超时（25s）：请检查网络代理或 CLI 登录状态'
          : raw
        const needsLogin = /登录|login|key|凭据|credential|认证|auth|未就绪|unauthorized|unauthenticated|sign in|401|forbidden/i.test(
          msg
        )
        const authState: 'needs-login' | 'error' = needsLogin ? 'needs-login' : 'error'
        const cached = this.cachedLocalAgents.find((a) => a.id === backend.id)
        if (cached) {
          cached.authState = needsLogin ? 'needs-login' : 'unknown'
          cached.authHint = msg.slice(0, 140)
        }
        return {
          ok: false,
          authState,
          latencyMs,
          message: msg
        }
      } finally {
        clearTimeout(timer)
      }
    })
    ipcMain.handle('api:list', async () => {
      try {
        await syncAgentAutoConfigApisAsync(this.store.rootDir, this.store)
      } catch {
        // ignore non-fatal auto-config sync error
      }
      return this.apiPresets.listConfigs()
    })
    ipcMain.handle(
      'api:save',
      (
        _,
        presetId: string,
        patch: {
          apiKey?: string
          endpointId?: string
          baseUrl?: string
          models?: string[]
          supportedReasoning?: import('@shared/types').ReasoningLevel[] | null
          contextWindowTokens?: number | null
          enabled?: boolean
        }
      ) => this.apiPresets.saveConfig(presetId, patch)
    )
    ipcMain.handle('api:test', (_, presetId: string, modelId?: string) => this.apiRunner.testPreset(presetId, modelId))
    ipcMain.handle('api:fetchModels', (_, presetId: string) => this.apiRunner.fetchAvailableModels(presetId))
    ipcMain.handle('api:exportTemplate', () => this.apiPresets.exportTeamTemplate())
    ipcMain.handle('api:importTemplate', (_, jsonText: string) => this.apiPresets.importTeamTemplate(jsonText))
    ipcMain.handle('webSearch:getConfig', () => this.store.getWebSearchSummary())
    ipcMain.handle(
      'webSearch:saveConfig',
      (
        _,
        patch: {
          provider?: WebSearchProviderId
          tavilyKey?: string
          serperKey?: string
          bochaKey?: string
        }
      ) => this.store.saveWebSearchSettings(patch)
    )

    // Streaming Chat + Optional 1-write-1/2-review pipeline
    ipcMain.handle(
      'chat:send',
      async (
        _,
        params: {
          requestId: string
          selection: AgentSelection
          systemPrompt: string
          userPrompt: string
          projectRoot: string
          targetRelPath?: string
          permissionMode: PermissionMode
          reviewMode?: ReviewMode
          runReviewPipeline?: boolean
          mode?: CreationMode
          title?: string
          sessionId?: string
        }
      ) => {
        const controller = new AbortController()
        this.activeChatControllers.set(params.requestId, controller)
        const emit = (ev: unknown) => this.sendChatStreamEvent(ev as StreamChunkEvent)
        const emitPipeline = (ev: unknown) => {
          if (params.runReviewPipeline && typeof ev === 'object' && ev !== null && (ev as { type?: string }).type === 'done') {
            return
          }
          emit(ev)
        }

        try {
          const result = await this.executeAgentTurn({
            requestId: params.requestId,
            selection: params.selection,
            systemPrompt: params.systemPrompt,
            userPrompt: params.userPrompt,
            projectRoot: params.projectRoot,
            targetRelPath: params.targetRelPath,
            permissionMode: params.permissionMode,
            sessionId: params.sessionId,
            signal: controller.signal,
            onEvent: emitPipeline
          })

          if (!params.runReviewPipeline) return result

          let draft = result.fullText
          const reviewSummaries: string[] = []
          const creationMode = params.mode ?? 'long-novel'
          const bookTitle = params.title ?? path.basename(params.projectRoot)
          const slices = this.contextAssembler.assemble(params.projectRoot, params.targetRelPath, creationMode)
          const refCtx = this.contextAssembler.readEnabledSlices(slices)
          const reviewMode = params.reviewMode ?? 'single'

          if (reviewMode === 'self') {
            emit({ requestId: params.requestId, type: 'status', status: '正在执行自审与自修...' })
            const selfRes = await this.executeAgentTurn({
              requestId: `${params.requestId}_self`,
              selection: params.selection,
              systemPrompt: params.systemPrompt,
              userPrompt: `请对你刚才输出的内容进行严格自审（检查逻辑、正典一致性与 AI 腔），若有问题请直接输出修订后完整终稿：\n\n${draft}`,
              projectRoot: params.projectRoot,
              targetRelPath: params.targetRelPath,
              permissionMode: 'diff-review',
              signal: controller.signal,
              onEvent: () => {}
            })
            if (selfRes.fullText.trim()) draft = selfRes.fullText
            reviewSummaries.push('【自审完成】已完成一轮写作自查自修。')
          } else {
            emit({ requestId: params.requestId, type: 'status', status: '一审独立审查中（逻辑/正典/红线）...' })
            const parsed1 = await this.runReviewPass({
              round: 1,
              mode: creationMode,
              title: bookTitle,
              draftText: draft,
              referenceContext: refCtx,
              projectRoot: params.projectRoot,
              selection: params.selection,
              signal: controller.signal
            })
            reviewSummaries.push(`【一审：${parsed1.verdict}】${stripAgentMarkupForDisplay(parsed1.summary)}`)

            if (parsed1.verdict === 'REVISE') {
              emit({ requestId: params.requestId, type: 'status', status: '一审打回，正在定向修订...' })
              const rev1 = await this.executeAgentTurn({
                requestId: `${params.requestId}_rev1`,
                selection: params.selection,
                systemPrompt: params.systemPrompt,
                userPrompt: `一审审查意见：${parsed1.summary}\n问题：\n${parsed1.issues.join('\n')}\n\n请修复后输出完整修订正文：\n${draft}`,
                projectRoot: params.projectRoot,
                permissionMode: 'diff-review',
                signal: controller.signal,
                onEvent: () => {}
              })
              if (rev1.fullText.trim()) draft = rev1.fullText
            }

            if (reviewMode === 'advanced') {
              emit({ requestId: params.requestId, type: 'status', status: '高级二审中（换第二位独立审查员复核）...' })
              const parsed2 = await this.runReviewPass({
                round: 2,
                mode: creationMode,
                title: bookTitle,
                draftText: draft,
                referenceContext: refCtx,
                projectRoot: params.projectRoot,
                selection: params.selection,
                signal: controller.signal
              })
              reviewSummaries.push(`【二审：${parsed2.verdict}】${stripAgentMarkupForDisplay(parsed2.summary)}`)

              if (parsed2.verdict === 'REVISE') {
                emit({ requestId: params.requestId, type: 'status', status: '二审要求精修，正在润色终稿...' })
                const rev2 = await this.executeAgentTurn({
                  requestId: `${params.requestId}_rev2`,
                  selection: params.selection,
                  systemPrompt: params.systemPrompt,
                  userPrompt: `二审精修意见：${parsed2.summary}\n建议：\n${parsed2.issues.join('\n')}\n\n请精修后输出完整终稿：\n${draft}`,
                  projectRoot: params.projectRoot,
                  permissionMode: 'diff-review',
                  signal: controller.signal,
                  onEvent: () => {}
                })
                if (rev2.fullText.trim()) draft = rev2.fullText
              }
            }
          }

          if (params.targetRelPath) {
            let originalText = ''
            try {
              originalText = this.projectManager.readFile(params.projectRoot, params.targetRelPath).content
            } catch {
              originalText = ''
            }
            emit({
              requestId: params.requestId,
              type: 'diff_proposal',
              proposal: {
                id: `review_diff_${Date.now()}`,
                filePath: params.targetRelPath,
                originalText,
                proposedText: draft,
                summary: `已完成「${reviewMode === 'self' ? '自审' : reviewMode === 'single' ? '单独审查' : '高级审查'}」流水线`,
                status: 'pending',
                createdAt: Date.now()
              }
            })
          }

          const finalOutput = `${reviewSummaries.join('\n')}\n\n${draft}`
          emit({ requestId: params.requestId, type: 'done', fullText: finalOutput, thinkingText: result.thinkingText })
          return { ...result, fullText: finalOutput }
        } finally {
          this.activeChatControllers.delete(params.requestId)
        }
      }
    )
    ipcMain.handle('chat:abort', (_, requestId: string) => {
      const c = this.activeChatControllers.get(requestId)
      if (c) c.abort()
      return Boolean(c)
    })
    ipcMain.handle('chat:historyGet', (_, projectRoot: string) => this.store.getChatMessages(projectRoot))
    ipcMain.handle('chat:historySave', (_, projectRoot: string, messages: never[]) =>
      this.store.saveChatMessages(projectRoot, messages)
    )

    // Review History & One-Click Chapter / Full-Book Review
    ipcMain.handle('reviews:list', (_, projectRoot: string) => this.store.listReviewHistory(projectRoot))
    ipcMain.handle(
      'reviews:runChapter',
      async (
        _,
        params: {
          projectRoot: string
          relPath: string
          mode: CreationMode
          title: string
          reviewMode: ReviewMode
          selection: AgentSelection
        }
      ) => {
        const chapterText = this.projectManager.readFile(params.projectRoot, params.relPath).content
        const lint = await this.pythonRunner.runLintForFile(params.projectRoot, params.relPath, params.mode)
        const slices = this.contextAssembler.assemble(params.projectRoot, params.relPath, params.mode)
        const refCtx = this.contextAssembler.readEnabledSlices(slices)
        const chapterManifest = this.buildReviewDiskManifest(
          params.projectRoot,
          [params.relPath],
          path.dirname(params.relPath).replace(/\\/g, '/')
        )

        const issues: ReviewHistoryEntry['issues'] = lint.issues.map((i) => ({
          severity: i.severity,
          line: i.line,
          message: stripAgentMarkupForDisplay(i.message)
        }))
        const reviewerNames: string[] = []
        const summaries: string[] = []
        let overallVerdict: ReviewHistoryEntry['verdict'] = lint.status === 'fail' ? 'REVISE' : lint.status === 'warn' ? 'WARN' : 'PASS'

        if (params.reviewMode === 'self') {
          const p = await this.runReviewPass({
            round: 1,
            mode: params.mode,
            title: `${params.title} · ${params.relPath}（自审）`,
            draftText: chapterText,
            referenceContext: refCtx,
            diskManifest: chapterManifest,
            projectRoot: params.projectRoot,
            selection: params.selection
          })
          reviewerNames.push(`${params.selection.backendId}（自审）`)
          summaries.push(stripAgentMarkupForDisplay(p.summary))
          for (const iss of p.issues) issues.push({ severity: p.verdict === 'REVISE' ? 'warn' : 'info', message: stripAgentMarkupForDisplay(iss) })
          if (p.verdict === 'REVISE') overallVerdict = 'REVISE'
        } else {
          const p1 = await this.runReviewPass({
            round: 1,
            mode: params.mode,
            title: `${params.title} · ${params.relPath}`,
            draftText: chapterText,
            referenceContext: refCtx,
            diskManifest: chapterManifest,
            projectRoot: params.projectRoot,
            selection: params.selection
          })
          reviewerNames.push(`一审：${params.selection.model || params.selection.backendId}`)
          summaries.push(`一审意见：${stripAgentMarkupForDisplay(p1.summary)}`)
          for (const iss of p1.issues) issues.push({ severity: p1.verdict === 'REVISE' ? 'error' : 'info', message: stripAgentMarkupForDisplay(iss) })
          if (p1.verdict === 'REVISE') overallVerdict = 'REVISE'

          if (params.reviewMode === 'advanced') {
            const p2 = await this.runReviewPass({
              round: 2,
              mode: params.mode,
              title: `${params.title} · ${params.relPath}`,
              draftText: chapterText,
              referenceContext: refCtx,
              diskManifest: chapterManifest,
              projectRoot: params.projectRoot,
              selection: params.selection
            })
            reviewerNames.push(`二审：${params.selection.model || params.selection.backendId}`)
            summaries.push(`二审意见：${stripAgentMarkupForDisplay(p2.summary)}`)
            for (const iss of p2.issues) issues.push({ severity: p2.verdict === 'REVISE' ? 'warn' : 'info', message: stripAgentMarkupForDisplay(iss) })
            if (p2.verdict === 'REVISE') overallVerdict = 'REVISE'
          }
        }

        const entry: ReviewHistoryEntry = {
          id: `rev_${Date.now()}`,
          createdAt: Date.now(),
          scope: 'chapter',
          targetLabel: path.basename(params.relPath),
          filePath: params.relPath,
          reviewMode: params.reviewMode,
          verdict: overallVerdict,
          summary: summaries.join('；') || '本章已完成审查。',
          issues,
          reviewerNames
        }
        return this.store.appendReviewRecord(params.projectRoot, entry)
      }
    )

    ipcMain.handle(
      'reviews:runFullBook',
      async (
        _,
        params: {
          projectRoot: string
          mode: CreationMode
          title: string
          reviewMode: ReviewMode
          selection: AgentSelection
        }
      ) => {
        const subFolder = params.mode === 'drama-script' ? '剧本' : '正文'
        const proseDir = path.join(params.projectRoot, subFolder)
        const files = fs.existsSync(proseDir)
          ? fs
              .readdirSync(proseDir)
              .filter((f) => /\.(md|txt)$/i.test(f) && !f.includes('声口卡') && !f.includes('写作状态'))
              .sort()
          : []

        const combinedDigest = files
          .slice(0, 30)
          .map((f) => {
            const txt = fs.readFileSync(path.join(proseDir, f), 'utf8')
            return `【${f}】（约 ${txt.replace(/\s+/g, '').length} 字）\n${stripAgentMarkupForDisplay(txt).slice(0, 1200)}`
          })
          .join('\n\n')

        const slices = this.contextAssembler.assemble(params.projectRoot, undefined, params.mode)
        const refCtx = this.contextAssembler.readEnabledSlices(slices)
        const fullBookManifest = this.buildReviewDiskManifest(
          params.projectRoot,
          files.map((f) => `${subFolder}/${f}`),
          `${subFolder}/`
        )

        const p1 = await this.runReviewPass({
          round: 1,
          mode: params.mode,
          title: `${params.title}（全书共 ${files.length} 篇）`,
          draftText: combinedDigest || '（暂无已撰写正文章节）',
          referenceContext: refCtx,
          diskManifest: fullBookManifest,
          projectRoot: params.projectRoot,
          selection: params.selection
        })

        const issues: ReviewHistoryEntry['issues'] = p1.issues.map((iss) => ({
          severity: p1.verdict === 'REVISE' ? 'warn' : 'info',
          message: stripAgentMarkupForDisplay(iss)
        }))
        const summaries = [`全文逻辑与连续性核查：${stripAgentMarkupForDisplay(p1.summary)}`]
        const reviewerNames = [`一审：${params.selection.model || params.selection.backendId}`]
        let verdict: ReviewHistoryEntry['verdict'] = p1.verdict

        if (params.reviewMode === 'advanced') {
          const p2 = await this.runReviewPass({
            round: 2,
            mode: params.mode,
            title: `${params.title}（全书声口与节奏终审）`,
            draftText: combinedDigest || '（暂无已撰写正文章节）',
            referenceContext: refCtx,
            diskManifest: fullBookManifest,
            projectRoot: params.projectRoot,
            selection: params.selection
          })
          reviewerNames.push(`二审：${params.selection.model || params.selection.backendId}`)
          summaries.push(`全文声口与节奏终审：${stripAgentMarkupForDisplay(p2.summary)}`)
          for (const iss of p2.issues) {
            issues.push({ severity: p2.verdict === 'REVISE' ? 'warn' : 'info', message: stripAgentMarkupForDisplay(iss) })
          }
          if (p2.verdict === 'REVISE') verdict = 'REVISE'
        }

        const entry: ReviewHistoryEntry = {
          id: `fullrev_${Date.now()}`,
          createdAt: Date.now(),
          scope: 'full-book',
          targetLabel: `全书审校（${files.length} 篇）`,
          reviewMode: params.reviewMode,
          verdict,
          summary: summaries.join('；'),
          issues,
          reviewerNames
        }
        return this.store.appendReviewRecord(params.projectRoot, entry)
      }
    )

    // Annotations
    ipcMain.handle('annotations:list', (_, projectRoot: string, filePath?: string) =>
      this.store.listAnnotations(projectRoot, filePath)
    )
    ipcMain.handle('annotations:upsert', (_, projectRoot: string, thread: AnnotationThread) =>
      this.store.upsertAnnotation(projectRoot, thread)
    )
    ipcMain.handle('annotations:reply', (_, projectRoot: string, annotationId: string, reply: AnnotationReply) =>
      this.store.addAnnotationReply(projectRoot, annotationId, reply)
    )
    ipcMain.handle('annotations:resolve', (_, projectRoot: string, annotationId: string, resolved: boolean) =>
      this.store.resolveAnnotation(projectRoot, annotationId, resolved)
    )
    ipcMain.handle('annotations:delete', (_, projectRoot: string, annotationId: string) =>
      this.store.deleteAnnotation(projectRoot, annotationId)
    )

    // Snapshots
    ipcMain.handle('snapshots:list', (_, projectRoot: string, filePath?: string) =>
      this.store.listSnapshots(projectRoot, filePath)
    )
    ipcMain.handle(
      'snapshots:create',
      (_, projectRoot: string, relPath: string, content: string, source: 'manual' | 'ai-before-apply' | 'auto', summary: string) =>
        this.store.createSnapshot(projectRoot, path.join(projectRoot, relPath), content, source, summary)
    )
    ipcMain.handle('snapshots:getContent', (_, projectRoot: string, snapshotId: string) =>
      this.store.getSnapshotContent(projectRoot, snapshotId)
    )
    ipcMain.handle('snapshots:restore', (_, projectRoot: string, relPath: string, snapshotId: string) => {
      const targetContent = this.store.getSnapshotContent(projectRoot, snapshotId)
      if (targetContent === null) throw new Error('快照内容不存在')
      try {
        const cur = this.projectManager.readFile(projectRoot, relPath).content
        this.store.createSnapshot(projectRoot, path.join(projectRoot, relPath), cur, 'restore-backup', '恢复快照前自动备份')
      } catch {
        // ignore
      }
      this.projectManager.writeFile(projectRoot, relPath, targetContent)
      return targetContent
    })

    // Python Lint & Export
    ipcMain.handle('python:lint', async (_, projectRoot: string, relPath: string, mode: CreationMode) => {
      const report = await this.pythonRunner.runLintForFile(projectRoot, relPath, mode)
      const entry: ReviewHistoryEntry = {
        id: `lint_${Date.now()}`,
        createdAt: report.ranAt,
        scope: 'lint',
        targetLabel: path.basename(relPath),
        filePath: relPath,
        reviewMode: 'lint',
        verdict: report.status === 'fail' ? 'REVISE' : report.status === 'warn' ? 'WARN' : 'PASS',
        summary:
          report.status === 'pass'
            ? `快速体检通过（脚本：${report.scriptName || 'lint'}）`
            : `快速体检发现 ${report.issues.length} 项待关注条目`,
        issues: report.issues.map((i) => ({
          severity: i.severity,
          line: i.line,
          message: stripAgentMarkupForDisplay(i.message)
        })),
        reviewerNames: ['Python 体检镜子']
      }
      this.store.appendReviewRecord(projectRoot, entry)
      return report
    })
    ipcMain.handle(
      'python:export',
      (_, params: { projectRoot: string; title: string; mode: CreationMode; format: 'docx' | 'txt' | 'both'; preset?: 'book' | 'screen' }) =>
        this.pythonRunner.exportProject(params)
    )
    ipcMain.handle(
      'projects:exportAssets',
      (
        _,
        params: {
          projectRoot: string
          title: string
          category: 'world' | 'outline' | 'prose'
          relPaths: string[]
          mergeMode: 'merged' | 'separate'
          outputDir?: string
        }
      ) => this.pythonRunner.exportSelectedAssets(params)
    )
    ipcMain.handle('projects:exportAvailability', (_, projectRoot: string) =>
      inspectProjectExportAvailability(projectRoot)
    )
    ipcMain.handle(
      'projects:exportEnhanced',
      (_, params: { projectRoot: string; title: string; scope: ExportScope; format: ExportFormat; outputDir?: string }) =>
        exportProjectEnhanced({
          ...params,
          store: this.store
        })
    )

    // Concurrency Queue (Swarm)
    ipcMain.handle('swarm:list', () => this.swarm.listJobs())
    ipcMain.handle('swarm:enqueue', (_, config: SwarmJobConfig) => this.swarm.enqueueJob(config))
    ipcMain.handle('swarm:enqueueBatch', (_, configs: SwarmJobConfig[]) => this.swarm.enqueueBatch(configs))
    ipcMain.handle('swarm:pause', (_, jobId: string) => this.swarm.pauseJob(jobId))
    ipcMain.handle('swarm:resume', (_, jobId: string) => this.swarm.resumeJob(jobId))
    ipcMain.handle('swarm:cancel', (_, jobId: string) => this.swarm.cancelJob(jobId))
    ipcMain.handle('swarm:delete', (_, jobId: string) => this.swarm.deleteJob(jobId))
    ipcMain.handle('swarm:setConcurrency', (_, n: number) => this.swarm.setMaxConcurrency(n))

    // AppData Storage Manager & Licenses
    ipcMain.handle('storage:report', () => this.store.getStorageReport())
    ipcMain.handle('storage:deleteProjectData', (_, projectId: string, scopes: StorageScope[]) => {
      this.store.deleteProjectData(projectId, scopes)
      return this.store.getStorageReport()
    })
    ipcMain.handle('storage:clearSwarm', () => {
      this.store.clearSwarmHistory()
      return this.store.getStorageReport()
    })
    ipcMain.handle('storage:clearTempCaches', () => {
      this.store.clearTempCachesOnly()
      return this.store.getStorageReport()
    })
    ipcMain.handle('storage:openAppData', () => shell.openPath(this.store.rootDir))
    ipcMain.handle('app:getLicenses', () => {
      const candidates = [
        path.join(process.resourcesPath || '', 'THIRD_PARTY_LICENSES.md'),
        path.resolve(process.cwd(), 'THIRD_PARTY_LICENSES.md')
      ]
      for (const p of candidates) {
        if (p && fs.existsSync(p)) return fs.readFileSync(p, 'utf8')
      }
      return '未找到 THIRD_PARTY_LICENSES.md'
    })

    // DSH Cordis Agent Sessions & Persistent INS-Group Board
    ipcMain.handle('agentSessions:list', () => this.insGroup.listSessions())
    ipcMain.handle(
      'agentSessions:create',
      (
        _,
        params?: {
          title?: string
          mode?: CreationMode
          subTemplate?: SubTemplateId
          targetWordCount?: number
          wordCountToleranceMode?: import('@shared/types').WordCountToleranceMode
          wordCountTolerancePct?: number
          deliveryBatchMode?: import('@shared/types').DeliveryBatchMode
          deliveryChapterCount?: number
          chapterAllocationMode?: import('@shared/types').ChapterAllocationMode
          plannedChapterCount?: number
          wordsPerChapter?: number
          stopAfterStage?: import('@shared/types').MilestoneStopAt
          reviewMode?: ReviewMode
          worldOutlineReviewPolicy?: import('@shared/types').WorldOutlineReviewPolicy
          proseReviewTiming?: import('@shared/types').ProseReviewTiming
          writingStyle?: string
          writingStyleCustom?: string
          teamEnabled?: boolean
          genreExplicitlyChosen?: boolean
          selection?: AgentSelection
        }
      ) =>
        this.insGroup.createSession({
          customTitle: params?.title,
          coordinatorSelection: params?.selection,
          creationParams: {
            mode: params?.mode,
            subTemplate: params?.subTemplate,
            targetWordCount: params?.targetWordCount,
            wordCountToleranceMode: params?.wordCountToleranceMode,
            wordCountTolerancePct: params?.wordCountTolerancePct,
            deliveryBatchMode: params?.deliveryBatchMode,
            deliveryChapterCount: params?.deliveryChapterCount,
            chapterAllocationMode: params?.chapterAllocationMode,
            plannedChapterCount: params?.plannedChapterCount,
            wordsPerChapter: params?.wordsPerChapter,
            stopAfterStage: params?.stopAfterStage,
            reviewMode: params?.reviewMode,
            worldOutlineReviewPolicy: params?.worldOutlineReviewPolicy,
            proseReviewTiming: params?.proseReviewTiming,
            writingStyle: params?.writingStyle,
            writingStyleCustom: params?.writingStyleCustom,
            teamEnabled: params?.teamEnabled,
            genreExplicitlyChosen: params?.genreExplicitlyChosen
          }
        })
    )
    ipcMain.handle('agentSessions:get', (_, id: string) => this.insGroup.getSession(id))
    ipcMain.handle('agentSessions:rename', (_, id: string, title: string) => this.insGroup.renameSession(id, title))
    ipcMain.handle('agentSessions:duplicate', (_, id: string) => this.insGroup.duplicateSession(id))
    ipcMain.handle('agentSessions:forkFromMessage', (_, id: string, messageId: string) =>
      this.insGroup.forkSessionFromMessage(id, messageId)
    )
    ipcMain.handle('agentSessions:delete', (_, id: string) => {
      this.insGroup.deleteSession(id)
    })
    ipcMain.handle('agentSessions:updatePermission', (_, id: string, perm: SessionPermissionPolicy) =>
      this.insGroup.updatePermission(id, perm)
    )
    ipcMain.handle('agentSessions:updateSelection', (_, id: string, selection: AgentSelection) =>
      this.insGroup.updateCoordinatorSelection(id, selection)
    )
    ipcMain.handle(
      'agentSessions:resolveApproval',
      (_, id: string, approvalId: string, decision: 'allowed-once' | 'allowed-session' | 'rejected') =>
        this.insGroup.resolveApproval(id, approvalId, decision)
    )

    ipcMain.handle(
      'swarmBoard:sendCoordinatorTurn',
      async (
        _,
        params: {
          sessionId: string
          userPrompt: string
          selection?: AgentSelection
          mode?: CreationMode
          subTemplate?: SubTemplateId
          targetWordCount?: number
          wordCountToleranceMode?: import('@shared/types').WordCountToleranceMode
          wordCountTolerancePct?: number
          deliveryBatchMode?: import('@shared/types').DeliveryBatchMode
          deliveryChapterCount?: number
          chapterAllocationMode?: import('@shared/types').ChapterAllocationMode
          plannedChapterCount?: number
          wordsPerChapter?: number
          reviewMode?: ReviewMode
          worldOutlineReviewPolicy?: import('@shared/types').WorldOutlineReviewPolicy
          proseReviewTiming?: import('@shared/types').ProseReviewTiming
          writingStyle?: string
          writingStyleCustom?: string
          teamEnabled?: boolean
          genreExplicitlyChosen?: boolean
          webSearchEnabled?: boolean
          imageAttachments?: ChatImageAttachment[]
          quote?: ChatQuoteRef
          attachedFiles?: Array<{
            fileName: string
            role: ImportFileRole
            charCount: number
            detectedNovelTitle?: string
            markdownContent?: string
          }>
        }
      ) => {
        const existing = this.insGroup.getSession(params.sessionId)
        if (!existing) throw new Error(`会话不存在：${params.sessionId}`)

        if (params.selection) {
          this.insGroup.updateCoordinatorSelection(params.sessionId, params.selection)
        }

        let composedUserMessage = params.userPrompt
        if (params.attachedFiles && params.attachedFiles.length > 0) {
          const batchItems: BatchImportItem[] = params.attachedFiles.map((f, idx) => ({
            id: `att_${idx}`,
            filePath: f.fileName,
            fileName: f.fileName,
            ext: path.extname(f.fileName).toLowerCase() || '.md',
            selected: true,
            detectedNovelTitle: f.detectedNovelTitle || existing.creationParams.projectTitle || '导入素材',
            role: f.role,
            charCount: f.charCount,
            previewText: (f.markdownContent || '').slice(0, 220),
            markdownContent: f.markdownContent || ''
          }))
          const batchComposed = this.composer.composeFromBatchImport({
            items: batchItems,
            userNotes: params.userPrompt
          })
          composedUserMessage = batchComposed.userDraftPrompt
        }

        const effMode = params.mode ?? existing.creationParams.mode
        const effSub = params.subTemplate ?? existing.creationParams.subTemplate
        const isGenreExplicit =
          params.genreExplicitlyChosen ??
          (Boolean(existing.creationParams.genreExplicitlyChosen) || existing.projectRoots.length > 0)
        const hasConfirmedCard = existing.messages.some(
          (m) => m.confirmCard?.status === 'confirmed' || Boolean(m.projectCard)
        )
        const isOpenBrainstorming =
          existing.projectRoots.length === 0 && !isGenreExplicit && !hasConfirmedCard
        const usePinnedSkills = this.preSkillUpdateSessionIds.has(params.sessionId)
        const skillPromptSnippet = isOpenBrainstorming
          ? this.composer.buildNeutralDiscoverySnippet()
          : this.composer.buildSkillSystemSnippet(effMode, effSub, usePinnedSkills)

        const result = await this.insGroup.runCoordinatorTurn({
          sessionId: params.sessionId,
          userMessage: composedUserMessage,
          imageAttachments: params.imageAttachments,
          attachedFiles: params.attachedFiles?.map((f) => ({
            fileName: f.fileName,
            charCount: f.charCount,
            role: f.role,
            detectedNovelTitle: f.detectedNovelTitle
          })),
          quote: params.quote,
          webSearchEnabled: params.webSearchEnabled,
          skillPromptSnippet,
          creationParams: {
            mode: params.mode,
            subTemplate: params.subTemplate,
            targetWordCount: params.targetWordCount,
            wordCountToleranceMode: params.wordCountToleranceMode,
            wordCountTolerancePct: params.wordCountTolerancePct,
            deliveryBatchMode: params.deliveryBatchMode,
            deliveryChapterCount: params.deliveryChapterCount,
            chapterAllocationMode: params.chapterAllocationMode,
            plannedChapterCount: params.plannedChapterCount,
            wordsPerChapter: params.wordsPerChapter,
            reviewMode: params.reviewMode,
            worldOutlineReviewPolicy: params.worldOutlineReviewPolicy,
            proseReviewTiming: params.proseReviewTiming,
            writingStyle: params.writingStyle,
            writingStyleCustom: params.writingStyleCustom,
            teamEnabled: params.teamEnabled,
            ...(params.genreExplicitlyChosen !== undefined
              ? { genreExplicitlyChosen: params.genreExplicitlyChosen }
              : {}),
            attachedFiles: params.attachedFiles?.map((f) => ({
              fileName: f.fileName,
              charCount: f.charCount,
              role: f.role
            }))
          },
          onStreamEvent: (ev) => {
            this.sendChatStreamEvent(ev)
          }
        })
        return result.session
      }
    )

    ipcMain.handle(
      'swarmBoard:editMessageAndResend',
      async (
        _,
        params: {
          sessionId: string
          messageId: string
          newContent: string
          selection?: AgentSelection
          imageAttachments?: ChatImageAttachment[]
        }
      ) => {
        const existing = this.insGroup.getSession(params.sessionId)
        if (!existing) throw new Error(`会话不存在：${params.sessionId}`)

        if (params.selection) {
          this.insGroup.updateCoordinatorSelection(params.sessionId, params.selection)
        }

        const usePinnedSkills = this.preSkillUpdateSessionIds.has(params.sessionId)
        const isOpenBrainstorming =
          existing.projectRoots.length === 0 &&
          !existing.creationParams.genreExplicitlyChosen &&
          !existing.messages.some((m) => m.confirmCard?.status === 'confirmed' || Boolean(m.projectCard))
        const skillPromptSnippet = isOpenBrainstorming
          ? this.composer.buildNeutralDiscoverySnippet()
          : this.composer.buildSkillSystemSnippet(
              existing.creationParams.mode,
              existing.creationParams.subTemplate,
              usePinnedSkills
            )
        const result = await this.insGroup.editMessageAndResend({
          sessionId: params.sessionId,
          messageId: params.messageId,
          newContent: params.newContent,
          imageAttachments: params.imageAttachments,
          skillPromptSnippet,
          onStreamEvent: (ev) => {
            this.sendChatStreamEvent(ev)
          }
        })
        return result.session
      }
    )

    ipcMain.handle(
      'swarmBoard:regenerateTurn',
      async (
        _,
        params: {
          sessionId: string
          messageId: string
          selection?: AgentSelection
        }
      ) => {
        const existing = this.insGroup.getSession(params.sessionId)
        if (!existing) throw new Error(`会话不存在：${params.sessionId}`)

        if (params.selection) {
          this.insGroup.updateCoordinatorSelection(params.sessionId, params.selection)
        }

        const usePinnedSkills = this.preSkillUpdateSessionIds.has(params.sessionId)
        const isOpenBrainstorming =
          existing.projectRoots.length === 0 &&
          !existing.creationParams.genreExplicitlyChosen &&
          !existing.messages.some((m) => m.confirmCard?.status === 'confirmed' || Boolean(m.projectCard))
        const skillPromptSnippet = isOpenBrainstorming
          ? this.composer.buildNeutralDiscoverySnippet()
          : this.composer.buildSkillSystemSnippet(
              existing.creationParams.mode,
              existing.creationParams.subTemplate,
              usePinnedSkills
            )
        const result = await this.insGroup.regenerateTurn({
          sessionId: params.sessionId,
          messageId: params.messageId,
          skillPromptSnippet,
          onStreamEvent: (ev) => {
            this.sendChatStreamEvent(ev)
          }
        })
        return result.session
      }
    )

    ipcMain.handle(
      'swarmBoard:confirmAndDispatch',
      async (
        _,
        params: {
          sessionId: string
          planId: string
          confirmed: boolean
          reviewMode: ReviewMode
          worldOutlineReviewPolicy?: import('@shared/types').WorldOutlineReviewPolicy
          proseReviewTiming?: import('@shared/types').ProseReviewTiming
          title?: string
          mode?: CreationMode
          subTemplate?: SubTemplateId
          targetWordCount?: number
          wordCountToleranceMode?: import('@shared/types').WordCountToleranceMode
          wordCountTolerancePct?: number
          deliveryBatchMode?: import('@shared/types').DeliveryBatchMode
          deliveryChapterCount?: number
          chapterAllocationMode?: import('@shared/types').ChapterAllocationMode
          plannedChapterCount?: number
          wordsPerChapter?: number
          writingStyle?: string
          writingStyleCustom?: string
          extraNote?: string
          needsWorldArchitect?: boolean
          needsOutlineArchitect?: boolean
          stopAfterStage?: import('@shared/types').MilestoneStopAt
        }
      ) => {
        if (!params.confirmed) {
          const sess = this.insGroup.getSession(params.sessionId)
          if (!sess) throw new Error(`会话不存在：${params.sessionId}`)
          const planMsg = sess.messages.find((m) => m.confirmCard?.id === params.planId)
          if (planMsg?.confirmCard) {
            planMsg.confirmCard.status = 'cancelled'
            planMsg.actionExecuted = true
          }
          sess.messages.push({
            id: `msg_sys_${Date.now()}`,
            role: 'assistant',
            content: params.extraNote?.trim()
              ? `已收到调整意见：「${params.extraNote.trim()}」。我先暂缓建库与派工，我们继续对话调整方案。`
              : '好的，先暂缓建库与派工，我们可以继续在对话中打磨设定与体量。',
            timestamp: Date.now()
          })
          sess.updatedAt = Date.now()
          this.store.saveAgentSession(sess)
          this.sendSwarmSessionUpdated(sess)
          return sess
        }

        return this.insGroup.confirmPlanAndDispatch({
          sessionId: params.sessionId,
          confirmCardId: params.planId,
          overrides: {
            reviewMode: params.reviewMode,
            worldOutlineReviewPolicy: params.worldOutlineReviewPolicy,
            proseReviewTiming: params.proseReviewTiming,
            title: params.title,
            mode: params.mode,
            subTemplate: params.subTemplate,
            targetWordCount: params.targetWordCount,
            wordCountToleranceMode: params.wordCountToleranceMode,
            wordCountTolerancePct: params.wordCountTolerancePct,
            deliveryBatchMode: params.deliveryBatchMode,
            deliveryChapterCount: params.deliveryChapterCount,
            chapterAllocationMode: params.chapterAllocationMode,
            plannedChapterCount: params.plannedChapterCount,
            wordsPerChapter: params.wordsPerChapter,
            writingStyle: params.writingStyle,
            writingStyleCustom: params.writingStyleCustom,
            extraNote: params.extraNote,
            needsWorldArchitect: params.needsWorldArchitect,
            needsOutlineArchitect: params.needsOutlineArchitect,
            stopAfterStage: params.stopAfterStage
          },
          onStreamEvent: (ev) => {
            this.sendChatStreamEvent(ev)
          }
        })
      }
    )

    ipcMain.handle(
      'swarmBoard:continueCheckpoint',
      async (
        _,
        params: {
          sessionId: string
          checkpointId: string
          decision: 'continue' | 'revise'
          extraNote?: string
        }
      ) =>
        this.insGroup.continueFromCheckpoint({
          ...params,
          onStreamEvent: (ev) => {
            this.sendChatStreamEvent(ev)
          }
        })
    )

    ipcMain.handle(
      'swarmBoard:recoverPipeline',
      async (
        _,
        params: {
          sessionId: string
          recoveryId: string
          action: 'retry-lower-or-off' | 'switch-model-and-resume' | 'dismiss'
          selection?: AgentSelection
        }
      ) =>
        this.insGroup.resumeFromMonitorRecovery({
          ...params,
          onStreamEvent: (ev) => {
            this.sendChatStreamEvent(ev)
          }
        })
    )

    ipcMain.handle(
      'swarmBoard:resumePausedWorkflow',
      async (
        _,
        params: {
          sessionId: string
          pausedId?: string
          action: 'resume' | 'discard'
          extraNote?: string
        }
      ) =>
        this.insGroup.resumePausedWorkflow({
          ...params,
          onStreamEvent: (ev) => {
            this.sendChatStreamEvent(ev)
          }
        })
    )

    ipcMain.handle(
      'swarmBoard:sendToMember',
      async (_, params: { sessionId: string; memberId: string; message: string }) => {
        const res = await this.insGroup.sendMessageToMember({
          sessionId: params.sessionId,
          memberId: params.memberId,
          message: params.message,
          onStreamEvent: (ev) => {
            this.sendChatStreamEvent(ev)
          }
        })
        return res.session
      }
    )

    ipcMain.handle(
      'swarmBoard:compactContext',
      async (
        _,
        params: {
          sessionId: string
          targetRole?: import('@shared/types').SwarmMemberRole | 'all'
          targetMemberId?: string
          focusInstructions?: string
        }
      ) => {
        const res = await this.insGroup.compactSessionContext({
          ...params,
          trigger: 'manual',
          onStreamEvent: (ev) => {
            this.sendChatStreamEvent(ev)
          }
        })
        return res.session
      }
    )

    ipcMain.handle(
      'swarmBoard:switchMemberModel',
      (_, params: { sessionId: string; memberId: string; selection: AgentSelection }) =>
        this.insGroup.switchMemberModel(params.sessionId, params.memberId, params.selection)
    )

    ipcMain.handle('swarmBoard:interruptMember', (_, params: { sessionId: string; memberId: string }) =>
      this.insGroup.interruptMember(params.sessionId, params.memberId)
    )

    ipcMain.handle('swarmBoard:killMember', (_, params: { sessionId: string; memberId: string }) =>
      this.insGroup.killMember(params.sessionId, params.memberId)
    )

    ipcMain.handle('swarmBoard:stopAll', (_, sessionId: string) =>
      this.insGroup.stopAllSessionWork(sessionId)
    )

    ipcMain.handle(
      'swarmBoard:scheduleTimer',
      (
        _,
        params: {
          sessionId: string
          memberId: string
          delayMs: number
          reason: string
          prompt: string
          mode?: 'once' | 'interval'
          maxFires?: number
        }
      ) =>
        this.insGroup.scheduleMemberTimer({
          ...params,
          onStreamEvent: (ev) => {
            this.sendChatStreamEvent(ev)
          }
        })
    )

    ipcMain.handle('swarmBoard:cancelTimer', (_, params: { sessionId: string; timerId: string }) =>
      this.insGroup.cancelMemberTimer(params.sessionId, params.timerId)
    )

    ipcMain.handle(
      'swarmBoard:enqueueMessage',
      (
        _,
        params: {
          sessionId: string
          content: string
          imageAttachments?: ChatImageAttachment[]
          quote?: ChatQuoteRef
        }
      ) =>
        this.insGroup.enqueueUserMessage(params.sessionId, {
          content: params.content,
          imageAttachments: params.imageAttachments,
          quote: params.quote
        })
    )

    ipcMain.handle(
      'swarmBoard:updateQueuedMessage',
      (_, params: { sessionId: string; queueId: string; newContent: string }) =>
        this.insGroup.updateQueuedMessage(params.sessionId, params.queueId, params.newContent)
    )

    ipcMain.handle(
      'swarmBoard:removeQueuedMessage',
      (_, params: { sessionId: string; queueId: string }) =>
        this.insGroup.removeQueuedMessage(params.sessionId, params.queueId)
    )

    ipcMain.handle(
      'swarmBoard:promoteQueuedMessage',
      (_, params: { sessionId: string; queueId: string }) =>
        this.insGroup.promoteQueuedMessage(params.sessionId, params.queueId)
    )

    ipcMain.handle('swarmBoard:consumeQueuedMessage', (_, sessionId: string) =>
      this.insGroup.consumeNextQueuedMessage(sessionId)
    )

    ipcMain.handle(
      'swarmBoard:steer',
      async (
        _,
        params: {
          sessionId: string
          content: string
          targetMemberId?: string
          imageAttachments?: ChatImageAttachment[]
          quote?: ChatQuoteRef
          webSearchEnabled?: boolean
        }
      ) => {
        const existing = this.insGroup.getSession(params.sessionId)
        if (!existing) throw new Error(`会话不存在：${params.sessionId}`)
        const usePinnedSkills = this.preSkillUpdateSessionIds.has(params.sessionId)
        const isOpenBrainstorming =
          existing.projectRoots.length === 0 &&
          !existing.creationParams.genreExplicitlyChosen &&
          !existing.messages.some((m) => m.confirmCard?.status === 'confirmed' || Boolean(m.projectCard))
        const skillPromptSnippet = isOpenBrainstorming
          ? this.composer.buildNeutralDiscoverySnippet()
          : this.composer.buildSkillSystemSnippet(
              existing.creationParams.mode,
              existing.creationParams.subTemplate,
              usePinnedSkills
            )
        return this.insGroup.injectSteeringMessage({
          sessionId: params.sessionId,
          content: params.content,
          targetMemberId: params.targetMemberId,
          imageAttachments: params.imageAttachments,
          quote: params.quote,
          webSearchEnabled: params.webSearchEnabled,
          skillPromptSnippet,
          onStreamEvent: (ev) => {
            this.sendChatStreamEvent(ev)
          }
        })
      }
    )
  }

  async dispose(): Promise<void> {
    this.streamCoalescer.dispose()
    for (const timer of this.sessionUpdateTimers.values()) {
      clearTimeout(timer)
    }
    this.sessionUpdateTimers.clear()
    this.pendingSessionUpdates.clear()
    this.insGroup.dispose()
    this.projectManager.stopWatching()
    await Promise.allSettled([this.dshSidecar.dispose(), this.cordisKernel.dispose()])
  }
}
