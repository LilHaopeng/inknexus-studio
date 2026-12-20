import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type {
  AgentBackendInfo,
  AgentBridgePaths,
  AgentSelection,
  AgentSessionRecord,
  AnnotationReply,
  AnnotationThread,
  AppConfig,
  AppUpdateInfo,
  BatchImportItem,
  ChatImageAttachment,
  ChatQuoteRef,
  CreationIntent,
  CreationMode,
  ExportFormat,
  ExportScope,
  ImageMediaType,
  ImportFileRole,
  ImportedFileItem,
  PermissionMode,
  ProjectCategory,
  ProjectExportAvailability,
  ProjectSummary,
  QueuedUserMessage,
  ReviewHistoryEntry,
  ReviewMode,
  SessionPermissionPolicy,
  SkillId,
  SkillRegistryItem,
  StorageScope,
  StreamChunkEvent,
  SubTemplateId,
  SwarmAgentTimerRecord,
  SwarmJob,
  SwarmJobConfig,
  WebSearchProviderId,
  WebSearchSettingsSummary,
  WordCountToleranceMode,
  ZipImportPreview
} from '@shared/types'

const api = {
  window: {
    minimize: () => ipcRenderer.invoke('window:minimize'),
    maximize: () => ipcRenderer.invoke('window:maximize') as Promise<boolean>,
    close: () => ipcRenderer.invoke('window:close'),
    confirmClose: (action: 'minimize-to-tray' | 'exit', remember: boolean) =>
      ipcRenderer.invoke('window:confirmClose', action, remember),
    isMaximized: () => ipcRenderer.invoke('window:isMaximized') as Promise<boolean>,
    setThemeBackground: (isDark: boolean) => ipcRenderer.invoke('window:setThemeBackground', isDark),
    onCloseRequested: (cb: () => void) => {
      const listener = () => cb()
      ipcRenderer.on('window:close-requested', listener)
      return () => {
        ipcRenderer.removeListener('window:close-requested', listener)
      }
    },
    onMaximizedChanged: (cb: (maximized: boolean) => void) => {
      const listener = (_: unknown, maximized: boolean) => cb(maximized)
      ipcRenderer.on('window:maximized-changed', listener)
      return () => {
        ipcRenderer.removeListener('window:maximized-changed', listener)
      }
    }
  },
  app: {
    getInfo: () =>
      ipcRenderer.invoke('app:getInfo') as Promise<{
        version: string
        author: string
        repoUrl: string
        authorUrl: string
        isSmoke?: boolean
      }>,
    openExternal: (url: string) => ipcRenderer.invoke('app:openExternal', url)
  },
  config: {
    get: () => ipcRenderer.invoke('config:get') as Promise<AppConfig>,
    getDefaultWorkspaceRoot: () => ipcRenderer.invoke('config:getDefaultWorkspaceRoot') as Promise<string>,
    save: (patch: Partial<AppConfig>) => ipcRenderer.invoke('config:save', patch) as Promise<AppConfig>
  },
  projects: {
    scan: (workspaceRoot?: string) => ipcRenderer.invoke('projects:scan', workspaceRoot),
    create: (params: { parentDir?: string; title: string; mode: CreationMode; subTemplate?: SubTemplateId }) =>
      ipcRenderer.invoke('projects:create', params),
    assets: (projectRoot: string) => ipcRenderer.invoke('projects:assets', projectRoot),
    readFile: (projectRoot: string, relPath: string) =>
      ipcRenderer.invoke('projects:readFile', projectRoot, relPath) as Promise<{ content: string; mtimeMs: number }>,
    writeFile: (projectRoot: string, relPath: string, content: string, createSnap = false, expectedContent?: string | null) =>
      ipcRenderer.invoke('projects:writeFile', projectRoot, relPath, content, createSnap, expectedContent),
    createFile: (projectRoot: string, relPath: string, initial?: string) =>
      ipcRenderer.invoke('projects:createFile', projectRoot, relPath, initial),
    openFolder: (targetPath: string) => ipcRenderer.invoke('projects:openFolder', targetPath),
    classify: (projectRoot: string, targetCategory: Exclude<ProjectCategory, 'unclassified'>) =>
      ipcRenderer.invoke('projects:classify', projectRoot, targetCategory),
    deleteFolder: (projectRoot: string) => ipcRenderer.invoke('projects:deleteFolder', projectRoot),
    pickExportDir: (defaultDir?: string) =>
      ipcRenderer.invoke('projects:pickExportDir', defaultDir) as Promise<string | null>,
    exportAssets: (params: {
      projectRoot: string
      title: string
      category: 'world' | 'outline' | 'prose'
      relPaths: string[]
      mergeMode: 'merged' | 'separate'
      outputDir?: string
    }) =>
      ipcRenderer.invoke('projects:exportAssets', params) as Promise<{
        ok: boolean
        outputFiles: string[]
        outputDir: string
        message: string
      }>,
    exportAvailability: (projectRoot: string) =>
      ipcRenderer.invoke('projects:exportAvailability', projectRoot) as Promise<ProjectExportAvailability>,
    exportEnhanced: (params: {
      projectRoot: string
      title: string
      scope: ExportScope
      format: ExportFormat
      outputDir?: string
    }) =>
      ipcRenderer.invoke('projects:exportEnhanced', params) as Promise<{
        ok: boolean
        outputPath?: string
        outputDir: string
        message: string
      }>,
    onExternalChange: (cb: (payload: { projectRoot: string; relPath: string }) => void) => {
      const listener = (_: unknown, payload: { projectRoot: string; relPath: string }) => cb(payload)
      ipcRenderer.on('project:external-change', listener)
      return () => {
        ipcRenderer.removeListener('project:external-change', listener)
      }
    }
  },
  files: {
    openWithDefault: (filePath: string) =>
      ipcRenderer.invoke('files:openWithDefault', filePath) as Promise<{ ok: boolean; error?: string }>,
    copyFileToClipboard: (filePath: string) =>
      ipcRenderer.invoke('files:copyFileToClipboard', filePath) as Promise<{
        ok: boolean
        mode?: 'file' | 'path'
        error?: string
      }>,
    saveFileAs: (filePath: string, suggestedName?: string) =>
      ipcRenderer.invoke('files:saveFileAs', filePath, suggestedName) as Promise<{
        ok: boolean
        canceled?: boolean
        savedPath?: string
        error?: string
      }>,
    showInFolder: (filePath: string) =>
      ipcRenderer.invoke('files:showInFolder', filePath) as Promise<{ ok: boolean; error?: string }>,
    copyPath: (filePath: string) =>
      ipcRenderer.invoke('files:copyPath', filePath) as Promise<{ ok: boolean; error?: string }>
  },
  canon: {
    list: (projectRoot: string) => ipcRenderer.invoke('canon:list', projectRoot) as Promise<string[]>,
    set: (projectRoot: string, relPath: string, locked: boolean) =>
      ipcRenderer.invoke('canon:set', projectRoot, relPath, locked) as Promise<string[]>
  },
  importer: {
    pickFiles: () => ipcRenderer.invoke('dialog:pickFiles') as Promise<string[]>,
    pickFolder: (defaultPath?: string) => ipcRenderer.invoke('dialog:pickFolder', defaultPath) as Promise<string | null>,
    getPathForFile: (file: File) => webUtils.getPathForFile(file),
    parsePaths: (paths: string[]) => ipcRenderer.invoke('importer:parsePaths', paths) as Promise<ImportedFileItem[]>,
    parseBatch: (paths: string[]) => ipcRenderer.invoke('importer:parseBatch', paths) as Promise<BatchImportItem[]>,
    archiveBatchToUnclassified: (items: BatchImportItem[]) =>
      ipcRenderer.invoke('importer:archiveBatchToUnclassified', { items }) as Promise<{
        archivedProjects: ProjectSummary[]
        unclassifiedRoot: string
      }>,
    pickZip: () => ipcRenderer.invoke('dialog:pickZip') as Promise<string | null>,
    previewZip: (zipPath: string) => ipcRenderer.invoke('importer:previewZip', zipPath) as Promise<ZipImportPreview>,
    importZip: (params: { zipPath: string; title?: string; mode?: CreationMode; backupOriginal?: boolean }) =>
      ipcRenderer.invoke('importer:importZip', params) as Promise<{ summary: ProjectSummary; backupDir?: string }>,
    materialize: (params: { parentDir?: string; title: string; mode: CreationMode; files: ImportedFileItem[] }) =>
      ipcRenderer.invoke('importer:materialize', params)
  },
  attachments: {
    pickImages: () => ipcRenderer.invoke('dialog:pickImages') as Promise<ChatImageAttachment[]>,
    pickAttachments: () =>
      ipcRenderer.invoke('dialog:pickAttachments') as Promise<{
        images: ChatImageAttachment[]
        files: BatchImportItem[]
      }>,
    saveImage: (input: {
      dataBase64?: string
      sourcePath?: string
      name?: string
      mediaType?: ImageMediaType
      width?: number
      height?: number
    }) => ipcRenderer.invoke('attachments:saveImage', input) as Promise<ChatImageAttachment>,
    readFull: (localPath: string) => ipcRenderer.invoke('attachments:readFull', localPath) as Promise<string | null>
  },
  prompt: {
    composeScratch: (params: { mode: CreationMode; subTemplate?: SubTemplateId; title: string; userIdea?: string }) =>
      ipcRenderer.invoke('prompt:composeScratch', params),
    composeImport: (params: {
      mode: CreationMode
      intent: CreationIntent
      customIntentText?: string
      projectTitle: string
      files: ImportedFileItem[]
      userNotes?: string
    }) => ipcRenderer.invoke('prompt:composeImport', params),
    composeAnnotation: (params: {
      mode: CreationMode
      filePath: string
      chapterText: string
      annotations: AnnotationThread[]
      extraNote?: string
    }) => ipcRenderer.invoke('prompt:composeAnnotation', params),
    assembleContext: (projectRoot: string, currentFilePath?: string, mode?: CreationMode) =>
      ipcRenderer.invoke('context:assemble', projectRoot, currentFilePath, mode),
    listSkills: () => ipcRenderer.invoke('skills:list') as Promise<SkillRegistryItem[]>
  },
  skills: {
    registry: () => ipcRenderer.invoke('skills:list') as Promise<SkillRegistryItem[]>,
    checkUpdate: (skillId: SkillId) => ipcRenderer.invoke('skills:checkUpdate', skillId) as Promise<SkillRegistryItem>,
    checkAllUpdates: () => ipcRenderer.invoke('skills:checkAllUpdates') as Promise<SkillRegistryItem[]>,
    pullUpdate: (skillId: SkillId) => ipcRenderer.invoke('skills:pullUpdate', skillId) as Promise<SkillRegistryItem>,
    pullAllUpdates: (candidateIds?: SkillId[]) =>
      ipcRenderer.invoke('skills:pullAllUpdates', candidateIds) as Promise<{
        updatedIds: SkillId[]
        failed: Array<{ id: SkillId; error: string }>
        registry: SkillRegistryItem[]
        pendingRestartForExistingSessions: boolean
      }>,
    pickLocal: () => ipcRenderer.invoke('skills:pickLocal') as Promise<string | null>,
    importLocal: (sourcePath: string) => ipcRenderer.invoke('skills:importLocal', sourcePath) as Promise<SkillRegistryItem[]>,
    installGithub: (repoUrl: string) => ipcRenderer.invoke('skills:installGithub', repoUrl) as Promise<SkillRegistryItem[]>,
    createCustom: (params: { id: string; name: string; description: string; content: string }) =>
      ipcRenderer.invoke('skills:createCustom', params) as Promise<SkillRegistryItem[]>,
    toggleEnabled: (id: SkillId, enabled: boolean) =>
      ipcRenderer.invoke('skills:toggleEnabled', id, enabled) as Promise<SkillRegistryItem[]>,
    deleteCustom: (id: SkillId) => ipcRenderer.invoke('skills:deleteCustom', id) as Promise<SkillRegistryItem[]>,
    syncBuiltin: () =>
      ipcRenderer.invoke('skills:syncBuiltin') as Promise<{
        updated: string[]
        unchanged: string[]
        registry: SkillRegistryItem[]
      }>
  },
  updater: {
    check: () => ipcRenderer.invoke('updater:check') as Promise<AppUpdateInfo>,
    getPending: () => ipcRenderer.invoke('updater:getPending') as Promise<import('@shared/types').PendingAppUpdate | null>,
    downloadUpdate: (params: { version: string; downloadUrl: string; assetName: string }) =>
      ipcRenderer.invoke('updater:downloadUpdate', params) as Promise<import('@shared/types').PendingAppUpdate>,
    installPendingAndRelaunch: () =>
      ipcRenderer.invoke('updater:installPendingAndRelaunch') as Promise<boolean>,
    downloadAndInstall: (downloadUrl: string, assetName: string) =>
      ipcRenderer.invoke('updater:downloadAndInstall', downloadUrl, assetName),
    onProgress: (cb: (payload: { percent: number; label: string }) => void) => {
      const listener = (_: unknown, payload: { percent: number; label: string }) => cb(payload)
      ipcRenderer.on('updater:progress', listener)
      return () => {
        ipcRenderer.removeListener('updater:progress', listener)
      }
    }
  },
  agents: {
    discover: () => ipcRenderer.invoke('agents:discover') as Promise<AgentBackendInfo[]>,
    getBridgePaths: () => ipcRenderer.invoke('agents:getBridgePaths') as Promise<AgentBridgePaths>,
    pickExecutable: (agentId: string) =>
      ipcRenderer.invoke('agents:pickExecutable', agentId) as Promise<{
        canceled: boolean
        executablePath?: string
        agents?: AgentBackendInfo[]
      }>,
    testLocal: (backend: AgentBackendInfo) =>
      ipcRenderer.invoke('agents:testLocal', backend) as Promise<{
        ok: boolean
        message: string
        authState?: 'authenticated' | 'needs-login' | 'error'
        latencyMs?: number
      }>,
    launchLogin: (backend: AgentBackendInfo) =>
      ipcRenderer.invoke('agents:launchLogin', backend) as Promise<{ ok: boolean; message: string }>,
    listApis: () => ipcRenderer.invoke('api:list'),
    saveApi: (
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
    ) => ipcRenderer.invoke('api:save', presetId, patch),
    testApi: (presetId: string, modelId?: string) =>
      ipcRenderer.invoke('api:test', presetId, modelId) as Promise<{
        ok: boolean
        message: string
        discoveredModels?: import('@shared/types').DiscoveredApiModel[]
      }>,
    fetchApiModels: (presetId: string) =>
      ipcRenderer.invoke('api:fetchModels', presetId) as Promise<{
        ok: boolean
        models: import('@shared/types').DiscoveredApiModel[]
        message?: string
      }>,
    exportApiTemplate: () => ipcRenderer.invoke('api:exportTemplate') as Promise<string>,
    importApiTemplate: (jsonText: string) => ipcRenderer.invoke('api:importTemplate', jsonText),
    getWebSearchConfig: () => ipcRenderer.invoke('webSearch:getConfig') as Promise<WebSearchSettingsSummary>,
    saveWebSearchConfig: (patch: {
      provider?: WebSearchProviderId
      tavilyKey?: string
      serperKey?: string
      bochaKey?: string
    }) => ipcRenderer.invoke('webSearch:saveConfig', patch) as Promise<WebSearchSettingsSummary>
  },
  chat: {
    send: (params: {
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
    }) => ipcRenderer.invoke('chat:send', params),
    abort: (requestId: string) => ipcRenderer.invoke('chat:abort', requestId),
    onStream: (cb: (ev: StreamChunkEvent) => void) => {
      const listener = (_: unknown, ev: StreamChunkEvent) => cb(ev)
      ipcRenderer.on('chat:stream', listener)
      return () => {
        ipcRenderer.removeListener('chat:stream', listener)
      }
    },
    getHistory: (projectRoot: string) => ipcRenderer.invoke('chat:historyGet', projectRoot),
    saveHistory: (projectRoot: string, messages: unknown[]) => ipcRenderer.invoke('chat:historySave', projectRoot, messages)
  },
  reviews: {
    list: (projectRoot: string) => ipcRenderer.invoke('reviews:list', projectRoot) as Promise<ReviewHistoryEntry[]>,
    runChapter: (params: {
      projectRoot: string
      relPath: string
      mode: CreationMode
      title: string
      reviewMode: ReviewMode
      selection: AgentSelection
    }) => ipcRenderer.invoke('reviews:runChapter', params) as Promise<ReviewHistoryEntry[]>,
    runFullBook: (params: {
      projectRoot: string
      mode: CreationMode
      title: string
      reviewMode: ReviewMode
      selection: AgentSelection
    }) => ipcRenderer.invoke('reviews:runFullBook', params) as Promise<ReviewHistoryEntry[]>
  },
  annotations: {
    list: (projectRoot: string, filePath?: string) =>
      ipcRenderer.invoke('annotations:list', projectRoot, filePath) as Promise<AnnotationThread[]>,
    upsert: (projectRoot: string, thread: AnnotationThread) =>
      ipcRenderer.invoke('annotations:upsert', projectRoot, thread) as Promise<AnnotationThread[]>,
    reply: (projectRoot: string, annotationId: string, reply: AnnotationReply) =>
      ipcRenderer.invoke('annotations:reply', projectRoot, annotationId, reply) as Promise<AnnotationThread[]>,
    resolve: (projectRoot: string, annotationId: string, resolved: boolean) =>
      ipcRenderer.invoke('annotations:resolve', projectRoot, annotationId, resolved) as Promise<AnnotationThread[]>,
    delete: (projectRoot: string, annotationId: string) =>
      ipcRenderer.invoke('annotations:delete', projectRoot, annotationId) as Promise<AnnotationThread[]>
  },
  snapshots: {
    list: (projectRoot: string, filePath?: string) => ipcRenderer.invoke('snapshots:list', projectRoot, filePath),
    create: (projectRoot: string, relPath: string, content: string, source: 'manual' | 'ai-before-apply' | 'auto', summary: string) =>
      ipcRenderer.invoke('snapshots:create', projectRoot, relPath, content, source, summary),
    getContent: (projectRoot: string, snapshotId: string) => ipcRenderer.invoke('snapshots:getContent', projectRoot, snapshotId),
    restore: (projectRoot: string, relPath: string, snapshotId: string, expectedContent?: string) =>
      ipcRenderer.invoke('snapshots:restore', projectRoot, relPath, snapshotId, expectedContent) as Promise<string>
  },
  python: {
    lint: (projectRoot: string, relPath: string, mode: CreationMode) =>
      ipcRenderer.invoke('python:lint', projectRoot, relPath, mode),
    export: (params: { projectRoot: string; title: string; mode: CreationMode; format: 'docx' | 'txt' | 'both'; preset?: 'book' | 'screen' }) =>
      ipcRenderer.invoke('python:export', params)
  },
  swarm: {
    list: () => ipcRenderer.invoke('swarm:list') as Promise<SwarmJob[]>,
    enqueue: (config: SwarmJobConfig) => ipcRenderer.invoke('swarm:enqueue', config) as Promise<SwarmJob>,
    enqueueBatch: (configs: SwarmJobConfig[]) => ipcRenderer.invoke('swarm:enqueueBatch', configs) as Promise<SwarmJob[]>,
    pause: (jobId: string) => ipcRenderer.invoke('swarm:pause', jobId),
    resume: (jobId: string) => ipcRenderer.invoke('swarm:resume', jobId),
    cancel: (jobId: string) => ipcRenderer.invoke('swarm:cancel', jobId),
    delete: (jobId: string) => ipcRenderer.invoke('swarm:delete', jobId),
    resolveProposal: (id: string, proposalId: string, decision: 'applied' | 'rejected', text?: string) =>
      ipcRenderer.invoke('swarm:resolveProposal', id, proposalId, decision, text) as Promise<void>,
    setConcurrency: (n: number) => ipcRenderer.invoke('swarm:setConcurrency', n),
    onUpdate: (cb: (jobs: SwarmJob[]) => void) => {
      const listener = (_: unknown, jobs: SwarmJob[]) => cb(jobs)
      ipcRenderer.on('swarm:update', listener)
      return () => {
        ipcRenderer.removeListener('swarm:update', listener)
      }
    }
  },
  storage: {
    report: () => ipcRenderer.invoke('storage:report'),
    deleteProjectData: (projectId: string, scopes: StorageScope[]) =>
      ipcRenderer.invoke('storage:deleteProjectData', projectId, scopes),
    clearSwarm: () => ipcRenderer.invoke('storage:clearSwarm'),
    clearTempCaches: () => ipcRenderer.invoke('storage:clearTempCaches'),
    openAppData: () => ipcRenderer.invoke('storage:openAppData'),
    getLicenses: () => ipcRenderer.invoke('app:getLicenses') as Promise<string>
  },
  agentSessions: {
    list: () => ipcRenderer.invoke('agentSessions:list') as Promise<AgentSessionRecord[]>,
    create: (params?: {
      title?: string
      initialProjectRoots?: string[]
      mode?: CreationMode
      subTemplate?: SubTemplateId
      targetWordCount?: number
      wordCountToleranceMode?: WordCountToleranceMode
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
    }) => ipcRenderer.invoke('agentSessions:create', params) as Promise<AgentSessionRecord>,
    get: (id: string) => ipcRenderer.invoke('agentSessions:get', id) as Promise<AgentSessionRecord | null>,
    selectProject: (sessionId: string, root: string) =>
      ipcRenderer.invoke('agentSessions:selectProject', sessionId, root) as Promise<AgentSessionRecord>,
    rename: (id: string, title: string) =>
      ipcRenderer.invoke('agentSessions:rename', id, title) as Promise<AgentSessionRecord>,
    duplicate: (id: string) =>
      ipcRenderer.invoke('agentSessions:duplicate', id) as Promise<AgentSessionRecord>,
    forkFromMessage: (id: string, messageId: string) =>
      ipcRenderer.invoke('agentSessions:forkFromMessage', id, messageId) as Promise<AgentSessionRecord>,
    delete: (id: string) => ipcRenderer.invoke('agentSessions:delete', id) as Promise<void>,
    updatePermission: (id: string, perm: SessionPermissionPolicy) =>
      ipcRenderer.invoke('agentSessions:updatePermission', id, perm) as Promise<AgentSessionRecord>,
    updateSelection: (id: string, selection: AgentSelection) =>
      ipcRenderer.invoke('agentSessions:updateSelection', id, selection) as Promise<AgentSessionRecord>,
    resolveApproval: (id: string, approvalId: string, decision: 'allowed-once' | 'allowed-session' | 'rejected') =>
      ipcRenderer.invoke('agentSessions:resolveApproval', id, approvalId, decision) as Promise<AgentSessionRecord>
  },
  swarmBoard: {
    openCandidateFolder: (sessionId: string) =>
      ipcRenderer.invoke('swarmBoard:openCandidateFolder', sessionId) as Promise<void>,
    sendCoordinatorTurn: (params: {
      sessionId: string
      userPrompt: string
      selection?: AgentSelection
      mode?: CreationMode
      subTemplate?: SubTemplateId
      targetWordCount?: number
      wordCountToleranceMode?: WordCountToleranceMode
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
    }) => ipcRenderer.invoke('swarmBoard:sendCoordinatorTurn', params) as Promise<AgentSessionRecord>,
    editMessageAndResend: (params: {
      sessionId: string
      messageId: string
      newContent: string
      selection?: AgentSelection
      imageAttachments?: ChatImageAttachment[]
    }) => ipcRenderer.invoke('swarmBoard:editMessageAndResend', params) as Promise<AgentSessionRecord>,
    regenerateTurn: (params: {
      sessionId: string
      messageId: string
      selection?: AgentSelection
    }) => ipcRenderer.invoke('swarmBoard:regenerateTurn', params) as Promise<AgentSessionRecord>,
    confirmAndDispatch: (params: {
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
      wordCountToleranceMode?: WordCountToleranceMode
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
    }) => ipcRenderer.invoke('swarmBoard:confirmAndDispatch', params) as Promise<AgentSessionRecord>,
    continueCheckpoint: (params: {
      sessionId: string
      checkpointId: string
      decision: 'continue' | 'revise'
      extraNote?: string
    }) => ipcRenderer.invoke('swarmBoard:continueCheckpoint', params) as Promise<AgentSessionRecord>,
    recoverPipeline: (params: {
      sessionId: string
      recoveryId: string
      action: 'retry-lower-or-off' | 'switch-model-and-resume' | 'dismiss'
      selection?: AgentSelection
    }) => ipcRenderer.invoke('swarmBoard:recoverPipeline', params) as Promise<AgentSessionRecord>,
    resumePausedWorkflow: (params: {
      sessionId: string
      pausedId?: string
      action: 'resume' | 'discard'
      extraNote?: string
    }) => ipcRenderer.invoke('swarmBoard:resumePausedWorkflow', params) as Promise<AgentSessionRecord>,
    sendToMember: (params: { sessionId: string; memberId: string; message: string }) =>
      ipcRenderer.invoke('swarmBoard:sendToMember', params) as Promise<AgentSessionRecord>,
    compactContext: (params: {
      sessionId: string
      targetRole?: import('@shared/types').SwarmMemberRole | 'all'
      targetMemberId?: string
      focusInstructions?: string
    }) => ipcRenderer.invoke('swarmBoard:compactContext', params) as Promise<AgentSessionRecord>,
    switchMemberModel: (params: { sessionId: string; memberId: string; selection: AgentSelection }) =>
      ipcRenderer.invoke('swarmBoard:switchMemberModel', params) as Promise<AgentSessionRecord>,
    interruptMember: (params: { sessionId: string; memberId: string }) =>
      ipcRenderer.invoke('swarmBoard:interruptMember', params) as Promise<AgentSessionRecord>,
    killMember: (params: { sessionId: string; memberId: string }) =>
      ipcRenderer.invoke('swarmBoard:killMember', params) as Promise<AgentSessionRecord>,
    stopAll: (sessionId: string) =>
      ipcRenderer.invoke('swarmBoard:stopAll', sessionId) as Promise<AgentSessionRecord>,
    scheduleTimer: (params: {
      sessionId: string
      memberId: string
      delayMs: number
      reason: string
      prompt: string
      mode?: 'once' | 'interval'
      maxFires?: number
    }) => ipcRenderer.invoke('swarmBoard:scheduleTimer', params) as Promise<SwarmAgentTimerRecord>,
    cancelTimer: (params: { sessionId: string; timerId: string }) =>
      ipcRenderer.invoke('swarmBoard:cancelTimer', params) as Promise<AgentSessionRecord>,
    enqueueMessage: (params: {
      sessionId: string
      content: string
      imageAttachments?: ChatImageAttachment[]
      quote?: ChatQuoteRef
    }) => ipcRenderer.invoke('swarmBoard:enqueueMessage', params) as Promise<AgentSessionRecord>,
    updateQueuedMessage: (params: { sessionId: string; queueId: string; newContent: string }) =>
      ipcRenderer.invoke('swarmBoard:updateQueuedMessage', params) as Promise<AgentSessionRecord>,
    removeQueuedMessage: (params: { sessionId: string; queueId: string }) =>
      ipcRenderer.invoke('swarmBoard:removeQueuedMessage', params) as Promise<AgentSessionRecord>,
    promoteQueuedMessage: (params: { sessionId: string; queueId: string }) =>
      ipcRenderer.invoke('swarmBoard:promoteQueuedMessage', params) as Promise<AgentSessionRecord>,
    consumeQueuedMessage: (sessionId: string) =>
      ipcRenderer.invoke('swarmBoard:consumeQueuedMessage', sessionId) as Promise<{
        session: AgentSessionRecord
        item: QueuedUserMessage | null
      }>,
    steer: (params: {
      sessionId: string
      content: string
      targetMemberId?: string
      imageAttachments?: ChatImageAttachment[]
      quote?: ChatQuoteRef
      webSearchEnabled?: boolean
    }) => ipcRenderer.invoke('swarmBoard:steer', params) as Promise<AgentSessionRecord>,
    onSessionUpdate: (cb: (session: AgentSessionRecord) => void) => {
      const listener = (_: unknown, session: AgentSessionRecord) => cb(session)
      ipcRenderer.on('swarmBoard:session-updated', listener)
      return () => {
        ipcRenderer.removeListener('swarmBoard:session-updated', listener)
      }
    }
  }
}

const installerApi = {
  getDefaults: () =>
    ipcRenderer.invoke('installer:getDefaults') as Promise<{
      version: string
      installDir: string
      requiredBytes: number
      freeBytes: number
      author: string
      repoUrl: string
      existingInstall?: {
        found: boolean
        installDir: string
        installedVersion?: string
        relation: 'fresh' | 'upgrade' | 'same' | 'downgrade'
      }
    }>,
  pickDir: () =>
    ipcRenderer.invoke('installer:pickDir') as Promise<{
      installDir: string
      freeBytes: number
      existingInstall?: {
        found: boolean
        installDir: string
        installedVersion?: string
        relation: 'fresh' | 'upgrade' | 'same' | 'downgrade'
      }
    } | null>,
  checkSpace: (targetDir: string) =>
    ipcRenderer.invoke('installer:checkSpace', targetDir) as Promise<{
      freeBytes: number
      requiredBytes: number
      existingInstall?: {
        found: boolean
        installDir: string
        installedVersion?: string
        relation: 'fresh' | 'upgrade' | 'same' | 'downgrade'
      }
    }>,
  start: (opts: {
    installDir: string
    createDesktopShortcut: boolean
    createStartMenuShortcut: boolean
    launchOnStartup: boolean
  }) =>
    ipcRenderer.invoke('installer:start', opts) as Promise<{
      ok: boolean
      installDir?: string
      installedExe?: string
      error?: string
    }>,
  onProgress: (
    cb: (ev: { step: 'prepare' | 'copy' | 'configure' | 'done' | 'error'; percent: number; label: string }) => void
  ) => {
    const listener = (
      _: unknown,
      ev: { step: 'prepare' | 'copy' | 'configure' | 'done' | 'error'; percent: number; label: string }
    ) => cb(ev)
    ipcRenderer.on('installer:progress', listener)
    return () => {
      ipcRenderer.removeListener('installer:progress', listener)
    }
  },
  launchApp: (installDir: string) => ipcRenderer.invoke('installer:launchApp', installDir),
  minimize: () => ipcRenderer.invoke('installer:minimize'),
  close: () => ipcRenderer.invoke('installer:close'),
  openExternal: (url: string) => ipcRenderer.invoke('installer:openExternal', url)
}

contextBridge.exposeInMainWorld('inknexus', api)
contextBridge.exposeInMainWorld('inknexusInstaller', installerApi)

export type InkNexusApi = typeof api
export type InkNexusInstallerApi = typeof installerApi
