import { create } from 'zustand'
import { APP_VERSION } from '@shared/app-version'
import type {
  ActiveWorkEntry,
  AgentBackendInfo,
  AgentCommsMessage,
  AgentRoleId,
  AgentSelection,
  AgentSessionRecord,
  AgentTelemetrySnapshot,
  AnnotationThread,
  ApiProviderConfig,
  AppConfig,
  AppDataStorageReport,
  AppUpdateInfo,
  AssetNode,
  ChatMessage,
  ChatToolLogItem,
  ContextSlice,
  DiffProposal,
  LintReport,
  PendingAppUpdate,
  PreComposedPrompt,
  ProjectSummary,
  ProseReviewTiming,
  ReviewHistoryEntry,
  ReviewMode,
  SkillRegistryItem,
  SwarmJob,
  SwarmMemberRole,
  WorkflowStepRecord,
  WorldOutlineReviewPolicy
} from '@shared/types'
import {
  resolveLiveTelemetryOnSessionsReplace,
  resolveRememberedSessionSelection,
  shouldSyncTelemetryOnSessionUpsert
} from '@shared/context-window'

export { resolveRememberedSessionSelection }

const ACK_RIGHT_SIDEBAR_STORAGE_KEY = 'inknexus:right-sidebar-ack-sessions'
const MAX_ACK_RIGHT_SIDEBAR_SESSIONS = 200

function loadAcknowledgedRightSidebarSessions(): Record<string, boolean> {
  if (typeof window === 'undefined') return {}
  try {
    const raw = window.localStorage.getItem(ACK_RIGHT_SIDEBAR_STORAGE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const entries = Object.entries(parsed as Record<string, unknown>)
      .filter(([k, v]) => Boolean(k) && v === true)
      .slice(-MAX_ACK_RIGHT_SIDEBAR_SESSIONS)
    return Object.fromEntries(entries.map(([k]) => [k, true]))
  } catch {
    return {}
  }
}

function saveAcknowledgedRightSidebarSessions(map: Record<string, boolean>): void {
  if (typeof window === 'undefined') return
  try {
    const keys = Object.keys(map).filter((k) => map[k] === true)
    const trimmed = keys.slice(-MAX_ACK_RIGHT_SIDEBAR_SESSIONS)
    const compactMap: Record<string, boolean> = {}
    for (const k of trimmed) {
      compactMap[k] = true
    }
    window.localStorage.setItem(ACK_RIGHT_SIDEBAR_STORAGE_KEY, JSON.stringify(compactMap))
  } catch {
    // Ignore storage quota or private-mode access errors
  }
}

export type NavPage = 'home' | 'projects' | 'swarm' | 'settings' | 'workbench'
export type AgentHomeRightTab = 'crew' | 'editor'

export interface PendingAnnotationHandoff {
  projectRoot: string
  relPath: string
  annotations: AnnotationThread[]
}

export interface PendingShelfLaunch {
  title: string
  prompt: string
  projectRoots?: string[]
}

export interface OpenDocTab {
  projectId?: string
  revision?: number
  reloadNumber?: number
  relPath: string
  name: string
  content: string
  savedContent: string
  dirty: boolean
  locked: boolean
}

interface StudioState {
  page: NavPage
  config: AppConfig | null
  projects: ProjectSummary[]
  activeProject: ProjectSummary | null
  assets: AssetNode[]
  canonLocks: string[]
  openTabs: OpenDocTab[]
  detachedDrafts: Record<string, OpenDocTab[]>
  activeTabRelPath: string | null
  annotations: AnnotationThread[]
  activeAnnotationId: string | null
  pendingProposal: DiffProposal | null
  contextSlices: ContextSlice[]
  preComposedPrompt: PreComposedPrompt | null
  chatMessages: ChatMessage[]
  isGenerating: boolean
  streamingSessionId: string | null
  activeRequestId: string | null
  streamingText: string
  streamingThinking: string
  statusText: string
  streamingStartedAt: number | null
  streamingStepStartedAt: number | null
  streamingToolLogs: ChatToolLogItem[]
  streamingWorkflowSteps: WorkflowStepRecord[]
  streamingMemberRole: SwarmMemberRole | null
  streamingMemberName: string | null
  reviewMode: ReviewMode
  reviewModeConfirmed: boolean
  worldOutlineReviewPolicy: WorldOutlineReviewPolicy
  proseReviewTiming: ProseReviewTiming
  agentSelection: AgentSelection
  agentsDiscovered: boolean
  roleAgentOverrides: Record<string, Partial<Record<AgentRoleId, AgentSelection>>>
  agentCommsByProject: Record<string, AgentCommsMessage[]>
  activeWorks: Record<string, ActiveWorkEntry>
  localAgents: AgentBackendInfo[]
  apiConfigs: ApiProviderConfig[]
  lintReport: LintReport | null
  reviewHistory: ReviewHistoryEntry[]
  skillRegistry: SkillRegistryItem[]
  startupAppUpdate: import('@shared/types').AppUpdateInfo | null
  startupUpdatableSkills: SkillRegistryItem[]
  updateBannerDismissed: boolean
  pendingAppUpdate: PendingAppUpdate | null
  appUpdateDownloadStatus: 'idle' | 'downloading' | 'ready' | 'error'
  appUpdateProgress: { percent: number; label: string } | null
  updatingAllSkills: boolean
  skillsUpdatedNotice: string | null
  appInfo: { version: string; author: string; repoUrl: string; authorUrl: string }
  swarmJobs: SwarmJob[]
  storageReport: AppDataStorageReport | null
  externalChangedRelPath: string | null
  agentSessions: AgentSessionRecord[]
  activeAgentSessionId: string | null
  agentHomeRightTab: AgentHomeRightTab
  agentHomeRightOpen: boolean
  agentHomeRightUnread: boolean
  agentHomeRightAcknowledgedSessions: Record<string, boolean>
  liveTelemetry: AgentTelemetrySnapshot | null
  pendingAnnotationHandoff: PendingAnnotationHandoff | null
  pendingShelfLaunch: PendingShelfLaunch | null

  setPage: (page: NavPage) => void
  setConfig: (config: AppConfig) => void
  setProjects: (projects: ProjectSummary[]) => void
  setActiveProject: (project: ProjectSummary | null) => void
  setAssets: (assets: AssetNode[]) => void
  setCanonLocks: (locks: string[]) => void
  openOrFocusTab: (tab: OpenDocTab) => void
  updateTabContent: (relPath: string, content: string, markSaved?: boolean, projectId?: string, revision?: number) => void
  closeTab: (relPath: string) => void
  setActiveTab: (relPath: string) => void
  setAnnotations: (list: AnnotationThread[]) => void
  setActiveAnnotationId: (id: string | null) => void
  setPendingProposal: (proposal: DiffProposal | null) => void
  setContextSlices: (slices: ContextSlice[]) => void
  toggleContextSlice: (id: string) => void
  setPreComposedPrompt: (prompt: PreComposedPrompt | null) => void
  setChatMessages: (msgs: ChatMessage[]) => void
  appendChatMessage: (msg: ChatMessage) => void
  updateChatMessage: (id: string, patch: Partial<ChatMessage>) => void
  setStreamingState: (
    patch: Partial<
      Pick<
        StudioState,
        | 'isGenerating'
        | 'streamingSessionId'
        | 'activeRequestId'
        | 'streamingText'
        | 'streamingThinking'
        | 'statusText'
        | 'streamingStartedAt'
        | 'streamingStepStartedAt'
        | 'streamingToolLogs'
        | 'streamingWorkflowSteps'
        | 'streamingMemberRole'
        | 'streamingMemberName'
      >
    >
  ) => void
  appendOrUpdateStreamingToolLog: (entry: {
    toolCallId?: string
    toolName: string
    detail: string
    status?: 'running' | 'done' | 'error'
  }) => void
  setReviewMode: (mode: ReviewMode, confirmed?: boolean) => void
  setWorldOutlineReviewPolicy: (policy: WorldOutlineReviewPolicy) => void
  setProseReviewTiming: (timing: ProseReviewTiming) => void
  setAgentSelection: (sel: AgentSelection) => void
  setAgentsDiscovered: (discovered: boolean) => void
  setRoleAgentOverride: (projectRoot: string, role: AgentRoleId, sel: AgentSelection) => void
  ensureRoleAgentSnapshot: (projectRoot: string, role: AgentRoleId) => AgentSelection
  appendAgentComm: (msg: Omit<AgentCommsMessage, 'id' | 'timestamp'>) => void
  setActiveWork: (entry: ActiveWorkEntry) => void
  setLocalAgents: (list: AgentBackendInfo[]) => void
  setApiConfigs: (list: ApiProviderConfig[]) => void
  setLintReport: (report: LintReport | null) => void
  setReviewHistory: (list: ReviewHistoryEntry[]) => void
  setSkillRegistry: (list: SkillRegistryItem[]) => void
  setStartupUpdateInfo: (appUpdate: AppUpdateInfo | null, skills?: SkillRegistryItem[]) => void
  dismissUpdateBanner: () => void
  setPendingAppUpdate: (pending: PendingAppUpdate | null) => void
  setAppUpdateDownloadState: (
    status: 'idle' | 'downloading' | 'ready' | 'error',
    progress?: { percent: number; label: string } | null
  ) => void
  setUpdatingAllSkills: (updating: boolean) => void
  setSkillsUpdatedNotice: (notice: string | null) => void
  clearUpdatableSkills: () => void
  setAppInfo: (info: { version: string; author: string; repoUrl: string; authorUrl?: string }) => void
  setSwarmJobs: (jobs: SwarmJob[]) => void
  setStorageReport: (report: AppDataStorageReport | null) => void
  setExternalChangedRelPath: (relPath: string | null) => void
  setAgentSessions: (sessions: AgentSessionRecord[]) => void
  upsertAgentSession: (session: AgentSessionRecord) => void
  removeAgentSession: (id: string) => void
  setActiveAgentSessionId: (id: string | null) => void
  setAgentHomeRightTab: (tab: AgentHomeRightTab) => void
  setAgentHomeRightOpen: (open: boolean) => void
  setAgentHomeRightUnread: (unread: boolean) => void
  setLiveTelemetry: (telemetry: AgentTelemetrySnapshot | null) => void
  setPendingAnnotationHandoff: (handoff: PendingAnnotationHandoff | null) => void
  setPendingShelfLaunch: (launch: PendingShelfLaunch | null) => void
}

export const useStudioStore = create<StudioState>((set, get) => ({
  page: 'home',
  config: null,
  projects: [],
  activeProject: null,
  assets: [],
  canonLocks: [],
  openTabs: [],
  detachedDrafts: {},
  activeTabRelPath: null,
  annotations: [],
  activeAnnotationId: null,
  pendingProposal: null,
  contextSlices: [],
  preComposedPrompt: null,
  chatMessages: [],
  isGenerating: false,
  streamingSessionId: null,
  activeRequestId: null,
  streamingText: '',
  streamingThinking: '',
  statusText: '',
  streamingStartedAt: null,
  streamingStepStartedAt: null,
  streamingToolLogs: [],
  streamingWorkflowSteps: [],
  streamingMemberRole: null,
  streamingMemberName: null,
  reviewMode: 'single',
  reviewModeConfirmed: false,
  worldOutlineReviewPolicy: 'follow',
  proseReviewTiming: 'after-complete',
  agentSelection: {
    backendId: '',
    model: '',
    reasoning: 'high'
  },
  agentsDiscovered: false,
  roleAgentOverrides: {},
  agentCommsByProject: {},
  activeWorks: {},
  localAgents: [],
  apiConfigs: [],
  lintReport: null,
  reviewHistory: [],
  skillRegistry: [],
  startupAppUpdate: null,
  startupUpdatableSkills: [],
  updateBannerDismissed: false,
  pendingAppUpdate: null,
  appUpdateDownloadStatus: 'idle',
  appUpdateProgress: null,
  updatingAllSkills: false,
  skillsUpdatedNotice: null,
  appInfo: {
    version: APP_VERSION,
    author: '@LilHaopeng',
    repoUrl: 'https://github.com/LilHaopeng/inknexus-studio',
    authorUrl: 'https://github.com/LilHaopeng'
  },
  swarmJobs: [],
  storageReport: null,
  externalChangedRelPath: null,
  agentSessions: [],
  activeAgentSessionId: null,
  agentHomeRightTab: 'crew',
  agentHomeRightOpen: false,
  agentHomeRightUnread: false,
  agentHomeRightAcknowledgedSessions: loadAcknowledgedRightSidebarSessions(),
  liveTelemetry: null,
  pendingAnnotationHandoff: null,
  pendingShelfLaunch: null,

  setPage: (page) => set({ page }),
  setConfig: (config) =>
    set((s) => ({
      config,
      worldOutlineReviewPolicy: config.defaultWorldOutlineReviewPolicy ?? s.worldOutlineReviewPolicy,
      proseReviewTiming: config.defaultProseReviewTiming ?? s.proseReviewTiming
    })),
  setProjects: (projects) => set({ projects }),
  setActiveProject: (activeProject) =>
    set((s) => {
      if (activeProject?.id === s.activeProject?.id) return { activeProject }
      // Navigation normally flushes edits first. Retain any drafts from direct
      // project changes separately, never as tabs attached to the next book.
      const detachedDrafts = { ...s.detachedDrafts }
      const unsaved = s.openTabs.filter((tab) => tab.dirty)
      if (s.activeProject && unsaved.length) detachedDrafts[s.activeProject.id] = unsaved
      const openTabs = activeProject ? detachedDrafts[activeProject.id] ?? [] : []
      if (activeProject) delete detachedDrafts[activeProject.id]
      return {
        activeProject, detachedDrafts, openTabs, activeTabRelPath: openTabs[0]?.relPath ?? null,
        assets: [], canonLocks: [], annotations: [], activeAnnotationId: null, pendingProposal: null,
        contextSlices: [], externalChangedRelPath: null, reviewHistory: [], lintReport: null
      }
    }),
  setAssets: (assets) => set({ assets }),
  setCanonLocks: (canonLocks) => set((s) => ({
    canonLocks, openTabs: s.openTabs.map((t) => ({ ...t, locked: canonLocks.includes(t.relPath) }))
  })),
  openOrFocusTab: (tab) =>
    set((s) => {
      const projectId = s.activeProject?.id
      if (tab.projectId && tab.projectId !== projectId) return s
      const relPath = tab.relPath.replace(/\\/g, '/')
      const existing = s.openTabs.find((t) => t.relPath === relPath)
      const incoming = { ...tab, projectId, relPath }
      if (!existing) return { openTabs: [...s.openTabs, incoming], activeTabRelPath: relPath }
      const keepLocal = existing.dirty || (tab.revision !== undefined && existing.revision !== tab.revision)
      const refreshed = keepLocal ? { ...existing, locked: tab.locked } : {
        ...incoming, revision: existing.revision,
        reloadNumber: (existing.reloadNumber ?? 0) + Number(existing.content !== incoming.content)
      }
      return { openTabs: s.openTabs.map((t) => t === existing ? refreshed : t), activeTabRelPath: relPath }
    }),
  updateTabContent: (relPath, content, markSaved = false, projectId, revision) =>
    set((s) => {
      const update = (t: OpenDocTab): OpenDocTab => {
        if (t.relPath !== relPath) return t
        if (!markSaved) {
          if (t.locked || content === t.content) return t
          return { ...t, content, revision: (t.revision ?? 0) + 1, dirty: content !== t.savedContent }
        }
        // An older save may acknowledge its own baseline but not replace newer typing.
        const newerEdits = revision !== undefined ? (t.revision ?? 0) !== revision : t.dirty && t.content !== content
        return {
          ...t, content: newerEdits ? t.content : content, savedContent: content,
          dirty: newerEdits && t.content !== content,
          reloadNumber: (t.reloadNumber ?? 0) + Number(!newerEdits && t.content !== content)
        }
      }
      if (projectId && projectId !== s.activeProject?.id) {
        const tabs = s.detachedDrafts[projectId]
        if (!markSaved || !tabs) return s
        return { detachedDrafts: { ...s.detachedDrafts, [projectId]: tabs.map(update).filter((t) => t.dirty) } }
      }
      return { openTabs: s.openTabs.map(update) }
    }),
  closeTab: (relPath) =>
    set((s) => {
      if (s.openTabs.some((t) => t.relPath === relPath && t.dirty)) return s
      const next = s.openTabs.filter((t) => t.relPath !== relPath)
      const active =
        s.activeTabRelPath === relPath ? next[next.length - 1]?.relPath ?? null : s.activeTabRelPath
      return { openTabs: next, activeTabRelPath: active }
    }),
  setActiveTab: (activeTabRelPath) => set({ activeTabRelPath }),
  setAnnotations: (annotations) => set({ annotations }),
  setActiveAnnotationId: (activeAnnotationId) => set({ activeAnnotationId }),
  setPendingProposal: (pendingProposal) => set({ pendingProposal }),
  setContextSlices: (contextSlices) => set({ contextSlices }),
  toggleContextSlice: (id) =>
    set((s) => ({
      contextSlices: s.contextSlices.map((c) => (c.id === id ? { ...c, enabled: !c.enabled } : c))
    })),
  setPreComposedPrompt: (preComposedPrompt) => set({ preComposedPrompt }),
  setChatMessages: (chatMessages) => set({ chatMessages }),
  appendChatMessage: (msg) => set((s) => ({ chatMessages: [...s.chatMessages, msg] })),
  updateChatMessage: (id, patch) =>
    set((s) => ({
      chatMessages: s.chatMessages.map((m) => (m.id === id ? { ...m, ...patch } : m))
    })),
  setStreamingState: (patch) => set((s) => ({ ...s, ...patch })),
  appendOrUpdateStreamingToolLog: (entry) =>
    set((s) => {
      const now = Date.now()
      const prev = s.streamingToolLogs
      let idx = -1
      if (entry.toolCallId) {
        idx = prev.findIndex((item) => item.id === entry.toolCallId)
      }
      if (idx === -1 && (entry.status === 'done' || entry.status === 'error')) {
        for (let i = prev.length - 1; i >= 0; i--) {
          if (prev[i].toolName === entry.toolName && prev[i].status === 'running') {
            idx = i
            break
          }
        }
      }
      if (idx >= 0) {
        const next = prev.map((item, i) =>
          i === idx
            ? {
                ...item,
                detail: entry.detail || item.detail,
                status: entry.status ?? item.status,
                ...(entry.status === 'done' || entry.status === 'error'
                  ? { finishedAt: now }
                  : {})
              }
            : item
        )
        return { streamingToolLogs: next }
      }
      return {
        streamingToolLogs: [
          ...prev,
          {
            id: entry.toolCallId,
            toolName: entry.toolName,
            detail: entry.detail,
            status: entry.status ?? 'running',
            startedAt: now
          }
        ].slice(-40)
      }
    }),
  setReviewMode: (reviewMode, confirmed) =>
    set((s) => ({
      reviewMode,
      reviewModeConfirmed: confirmed !== undefined ? confirmed : s.reviewModeConfirmed
    })),
  setWorldOutlineReviewPolicy: (worldOutlineReviewPolicy) => set({ worldOutlineReviewPolicy }),
  setProseReviewTiming: (proseReviewTiming) => set({ proseReviewTiming }),
  setAgentSelection: (agentSelection) => set({ agentSelection }),
  setAgentsDiscovered: (agentsDiscovered) => set({ agentsDiscovered }),
  setRoleAgentOverride: (projectRoot, role, sel) =>
    set((s) => {
      const key = projectRoot.toLowerCase()
      return {
        roleAgentOverrides: {
          ...s.roleAgentOverrides,
          [key]: {
            ...(s.roleAgentOverrides[key] ?? {}),
            [role]: sel
          }
        },
        ...(role === 'coordinator' ? { agentSelection: sel } : {})
      }
    }),
  ensureRoleAgentSnapshot: (projectRoot, role) => {
    const state = get()
    const key = projectRoot.toLowerCase()
    const existing = state.roleAgentOverrides[key]?.[role]
    if (existing) return existing
    const coordinatorSel = state.roleAgentOverrides[key]?.coordinator ?? state.agentSelection
    set((s) => ({
      roleAgentOverrides: {
        ...s.roleAgentOverrides,
        [key]: {
          ...(s.roleAgentOverrides[key] ?? {}),
          [role]: { ...coordinatorSel }
        }
      }
    }))
    return coordinatorSel
  },
  appendAgentComm: (msg) =>
    set((s) => {
      const key = msg.projectRoot.toLowerCase()
      const prev = s.agentCommsByProject[key] ?? []
      const entry: AgentCommsMessage = {
        ...msg,
        id: `comm_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        timestamp: Date.now()
      }
      return {
        agentCommsByProject: {
          ...s.agentCommsByProject,
          [key]: [...prev, entry].slice(-120)
        }
      }
    }),
  setActiveWork: (entry) =>
    set((s) => {
      const key = entry.projectRoot.toLowerCase()
      return {
        activeWorks: {
          ...s.activeWorks,
          [key]: entry
        }
      }
    }),
  setLocalAgents: (localAgents) => set({ localAgents }),
  setApiConfigs: (apiConfigs) => set({ apiConfigs }),
  setLintReport: (lintReport) => set({ lintReport }),
  setReviewHistory: (reviewHistory) => set({ reviewHistory }),
  setSkillRegistry: (skillRegistry) => set({ skillRegistry }),
  setStartupUpdateInfo: (startupAppUpdate, skills) =>
    set((s) => ({
      startupAppUpdate,
      startupUpdatableSkills: skills ?? s.startupUpdatableSkills
    })),
  dismissUpdateBanner: () => set({ updateBannerDismissed: true }),
  setPendingAppUpdate: (pendingAppUpdate) =>
    set({
      pendingAppUpdate,
      appUpdateDownloadStatus: pendingAppUpdate ? 'ready' : 'idle'
    }),
  setAppUpdateDownloadState: (appUpdateDownloadStatus, appUpdateProgress) =>
    set((s) => ({
      appUpdateDownloadStatus,
      appUpdateProgress: appUpdateProgress !== undefined ? appUpdateProgress : s.appUpdateProgress
    })),
  setUpdatingAllSkills: (updatingAllSkills) => set({ updatingAllSkills }),
  setSkillsUpdatedNotice: (skillsUpdatedNotice) => set({ skillsUpdatedNotice }),
  clearUpdatableSkills: () => set({ startupUpdatableSkills: [] }),
  setAppInfo: (info) =>
    set({
      appInfo: {
        ...info,
        authorUrl: info.authorUrl || 'https://github.com/LilHaopeng'
      }
    }),
  setSwarmJobs: (swarmJobs) => set({ swarmJobs }),
  setStorageReport: (storageReport) => set({ storageReport }),
  setExternalChangedRelPath: (externalChangedRelPath) => set({ externalChangedRelPath }),
  setAgentSessions: (agentSessions) =>
    set((s) => {
      const sorted = [...agentSessions].sort((a, b) => b.updatedAt - a.updatedAt)
      const activeStillExists =
        s.activeAgentSessionId && sorted.some((item) => item.id === s.activeAgentSessionId)
      const nextActiveId = activeStillExists ? s.activeAgentSessionId : sorted[0]?.id ?? null
      const activeSession = sorted.find((item) => item.id === nextActiveId)
      const shouldSyncSelection =
        Boolean(activeSession?.coordinatorSelection?.backendId) &&
        (nextActiveId !== s.activeAgentSessionId || !s.agentSelection.backendId)
      return {
        agentSessions: sorted,
        activeAgentSessionId: nextActiveId,
        ...(shouldSyncSelection
          ? {
              agentSelection: resolveRememberedSessionSelection(
                activeSession?.coordinatorSelection,
                s.localAgents,
                s.apiConfigs,
                s.agentSelection
              )
            }
          : {}),
        liveTelemetry: resolveLiveTelemetryOnSessionsReplace({
          prevActiveId: s.activeAgentSessionId,
          nextActiveId,
          nextActiveTelemetry: activeSession?.telemetry ?? null,
          currentLive: s.liveTelemetry
        })
      }
    }),
  upsertAgentSession: (session) =>
    set((s) => {
      const exists = s.agentSessions.some((item) => item.id === session.id)
      const merged = exists
        ? s.agentSessions.map((item) => (item.id === session.id ? session : item))
        : [session, ...s.agentSessions]
      const sorted = [...merged].sort((a, b) => b.updatedAt - a.updatedAt)
      const shouldSyncTelemetry = shouldSyncTelemetryOnSessionUpsert({
        activeSessionId: s.activeAgentSessionId,
        upsertedSessionId: session.id,
        upsertedTelemetry: session.telemetry,
        currentLive: s.liveTelemetry
      })
      return {
        agentSessions: sorted,
        ...(shouldSyncTelemetry ? { liveTelemetry: session.telemetry } : {})
      }
    }),
  removeAgentSession: (id) =>
    set((s) => {
      const next = s.agentSessions.filter((item) => item.id !== id)
      const nextActiveId =
        s.activeAgentSessionId === id ? next[0]?.id ?? null : s.activeAgentSessionId
      const nextActive = next.find((item) => item.id === nextActiveId)
      let nextAck = s.agentHomeRightAcknowledgedSessions
      if (id in nextAck) {
        nextAck = { ...nextAck }
        delete nextAck[id]
        saveAcknowledgedRightSidebarSessions(nextAck)
      }
      return {
        agentSessions: next,
        activeAgentSessionId: nextActiveId,
        agentHomeRightAcknowledgedSessions: nextAck,
        liveTelemetry: nextActive?.telemetry ?? null
      }
    }),
  setActiveAgentSessionId: (activeAgentSessionId) =>
    set((s) => {
      const target = s.agentSessions.find((item) => item.id === activeAgentSessionId)
      let nextAck = s.agentHomeRightAcknowledgedSessions
      if (s.agentHomeRightOpen && activeAgentSessionId && !nextAck[activeAgentSessionId]) {
        nextAck = { ...nextAck, [activeAgentSessionId]: true }
        saveAcknowledgedRightSidebarSessions(nextAck)
      }
      return {
        activeAgentSessionId,
        agentHomeRightUnread: false,
        agentHomeRightAcknowledgedSessions: nextAck,
        agentSelection: resolveRememberedSessionSelection(
          target?.coordinatorSelection,
          s.localAgents,
          s.apiConfigs,
          s.agentSelection
        ),
        liveTelemetry: target?.telemetry ?? null
      }
    }),
  setAgentHomeRightTab: (agentHomeRightTab) => set({ agentHomeRightTab }),
  setAgentHomeRightOpen: (agentHomeRightOpen) =>
    set((s) => {
      let nextAck = s.agentHomeRightAcknowledgedSessions
      if (
        agentHomeRightOpen &&
        s.activeAgentSessionId &&
        !nextAck[s.activeAgentSessionId]
      ) {
        nextAck = { ...nextAck, [s.activeAgentSessionId]: true }
        saveAcknowledgedRightSidebarSessions(nextAck)
      }
      return {
        agentHomeRightOpen,
        agentHomeRightUnread: agentHomeRightOpen ? false : s.agentHomeRightUnread,
        agentHomeRightAcknowledgedSessions: nextAck
      }
    }),
  setAgentHomeRightUnread: (agentHomeRightUnread) => set({ agentHomeRightUnread }),
  setLiveTelemetry: (liveTelemetry) => set({ liveTelemetry }),
  setPendingAnnotationHandoff: (pendingAnnotationHandoff) => set({ pendingAnnotationHandoff }),
  setPendingShelfLaunch: (pendingShelfLaunch) => set({ pendingShelfLaunch })
}))
