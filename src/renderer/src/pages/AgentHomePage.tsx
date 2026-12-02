import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useShallow } from 'zustand/react/shallow'
import { Panel, PanelGroup, PanelResizeHandle } from 'react-resizable-panels'
import { useContainerWidth } from '../hooks/useContainerWidth'
import { toast } from 'sonner'
import {
  AlertTriangle,
  ArrowUpToLine,
  BookOpen,
  Copy,
  FileText,
  FolderOpen,
  GitBranch,
  Globe,
  Lock,
  Maximize2,
  MessageSquarePlus,
  MessageSquareText,
  Paperclip,
  Pencil,
  Play,
  Reply,
  RotateCcw,
  Send,
  SlidersHorizontal,
  Sparkles,
  Square,
  Unlock,
  Users,
  Wand2,
  X,
  PanelLeft,
  PanelRightClose,
  PanelRightOpen
} from 'lucide-react'
import type {
  AgentSelection,
  AgentSessionRecord,
  AnnotationThread,
  BatchImportItem,
  BusySendMode,
  ChapterAllocationMode,
  ChatImageAttachment,
  ChatMessage,
  ChatQuoteRef,
  CreationMode,
  DeliveryBatchMode,
  ImageMediaType,
  ImportFileRole,
  MilestoneStopAt,
  ProjectSummary,
  ProseReviewTiming,
  QueuedUserMessage,
  ReviewMode,
  SessionPermissionPolicy,
  StreamChunkEvent,
  SubTemplateId,
  SwarmMemberRole,
  WordCountToleranceMode,
  WorkflowStepRecord,
  WorldOutlineReviewPolicy
} from '@shared/types'
import { useI18n } from '../i18n'
import { stripAgentMarkupForDisplay, stripAgentMarkupPreservingMarkdown } from '@shared/agent-markup-filter'
import { formatBackendShortName, groupModelsByFamily } from '@shared/model-families'
import { resolveComposerEnterAction } from '@shared/composer-shortcuts'
import { shouldAcceptStreamTelemetry } from '@shared/context-window'
import {
  CHAPTER_ALLOCATION_OPTIONS,
  DELIVERY_BATCH_OPTIONS,
  PROSE_REVIEW_TIMING_OPTIONS,
  WORLD_OUTLINE_REVIEW_POLICY_OPTIONS,
  computeChapterAllocationSummary
} from '@shared/creation-spec'
import { isProjectBeingEditedByAgent } from '@shared/workspace-activity'
import heroMascot from '../assets/brand/hero-mascot.png'
import { useStudioStore } from '../store/useStudioStore'
import { ContextRingIndicator } from '../components/agent/ContextRingIndicator'
import { ChatMarkdown } from '../components/agent/ChatMarkdown'
import { ChatProcessPanel } from '../components/agent/ChatProcessPanel'
import { PermissionScopeBar } from '../components/agent/PermissionScopeBar'
import {
  ApprovalRequestCard,
  CheckpointCard,
  CompactionNoticeCard,
  ComposedPromptChip,
  ConfirmPlanCard,
  DocxDeliverableCard,
  MonitorRecoveryCard,
  PausedWorkflowCard,
  ProjectDeliverableCard,
  type RecoveryModelOption
} from '../components/agent/ChatActionCards'
import { CrewSwarmPanel } from '../components/agent/CrewSwarmPanel'
import {
  CREATION_MODE_OPTIONS,
  CreationSpecModal,
  REVIEW_MODE_OPTIONS,
  WORD_COUNT_PRESETS,
  WORD_COUNT_TOLERANCE_OPTIONS,
  formatWordCountLabel,
  formatWordCountToleranceShort,
  getReviewModeLabel,
  getSubTemplateLabel,
  getWritingStyleLabel,
  getWritingStyleOptionsForMode,
  type CreationSpecSnapshot
} from '../components/agent/CreationSpecModal'
import { AgentSelectorBar } from '../components/ui/AgentSelectorBar'
import { ExpandedComposerModal } from '../components/ui/ExpandedComposerModal'
import { AssetCategoryPanel, type AssetCategoryKey } from '../components/workbench/AssetCategoryPanel'
import { OfficeEditor } from '../components/editor/OfficeEditor'
import { StoryBoardModal } from '../components/editor/StoryBoardModal'

interface AgentSessionsBridge {
  list: () => Promise<AgentSessionRecord[]>
  create: (params?: {
    title?: string
    mode?: CreationMode
    subTemplate?: SubTemplateId
    targetWordCount?: number
    wordCountToleranceMode?: WordCountToleranceMode
    wordCountTolerancePct?: number
    deliveryBatchMode?: DeliveryBatchMode
    deliveryChapterCount?: number
    chapterAllocationMode?: ChapterAllocationMode
    plannedChapterCount?: number
    wordsPerChapter?: number
    reviewMode?: ReviewMode
    worldOutlineReviewPolicy?: WorldOutlineReviewPolicy
    proseReviewTiming?: ProseReviewTiming
    writingStyle?: string
    writingStyleCustom?: string
    teamEnabled?: boolean
    selection?: AgentSelection
  }) => Promise<AgentSessionRecord>
  get: (id: string) => Promise<AgentSessionRecord | null>
  rename: (id: string, title: string) => Promise<AgentSessionRecord>
  forkFromMessage?: (id: string, messageId: string) => Promise<AgentSessionRecord>
  delete: (id: string) => Promise<void>
  updatePermission: (id: string, perm: SessionPermissionPolicy) => Promise<AgentSessionRecord>
  updateSelection?: (id: string, selection: AgentSelection) => Promise<AgentSessionRecord>
  resolveApproval: (
    id: string,
    approvalId: string,
    decision: 'allowed-once' | 'allowed-session' | 'rejected'
  ) => Promise<AgentSessionRecord>
}

interface SwarmBoardBridge {
  sendCoordinatorTurn: (params: {
    sessionId: string
    userPrompt: string
    selection?: AgentSelection
    mode?: CreationMode
    subTemplate?: SubTemplateId
    targetWordCount?: number
    wordCountToleranceMode?: WordCountToleranceMode
    wordCountTolerancePct?: number
    deliveryBatchMode?: DeliveryBatchMode
    deliveryChapterCount?: number
    chapterAllocationMode?: ChapterAllocationMode
    plannedChapterCount?: number
    wordsPerChapter?: number
    reviewMode?: ReviewMode
    worldOutlineReviewPolicy?: WorldOutlineReviewPolicy
    proseReviewTiming?: ProseReviewTiming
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
  }) => Promise<AgentSessionRecord>
  editMessageAndResend?: (params: {
    sessionId: string
    messageId: string
    newContent: string
    selection?: AgentSelection
    imageAttachments?: ChatImageAttachment[]
  }) => Promise<AgentSessionRecord>
  regenerateTurn?: (params: {
    sessionId: string
    messageId: string
    selection?: AgentSelection
  }) => Promise<AgentSessionRecord>
  confirmAndDispatch: (params: {
    sessionId: string
    planId: string
    confirmed: boolean
    reviewMode: ReviewMode
    worldOutlineReviewPolicy?: WorldOutlineReviewPolicy
    proseReviewTiming?: ProseReviewTiming
    title?: string
    mode?: CreationMode
    subTemplate?: SubTemplateId
    targetWordCount?: number
    wordCountToleranceMode?: WordCountToleranceMode
    wordCountTolerancePct?: number
    writingStyle?: string
    writingStyleCustom?: string
    extraNote?: string
    needsWorldArchitect?: boolean
    needsOutlineArchitect?: boolean
    stopAfterStage?: MilestoneStopAt
  }) => Promise<AgentSessionRecord>
  continueCheckpoint?: (params: {
    sessionId: string
    checkpointId: string
    decision: 'continue' | 'revise'
    extraNote?: string
  }) => Promise<AgentSessionRecord>
  recoverPipeline?: (params: {
    sessionId: string
    recoveryId: string
    action: 'retry-lower-or-off' | 'switch-model-and-resume' | 'dismiss'
    selection?: AgentSelection
  }) => Promise<AgentSessionRecord>
  resumePausedWorkflow?: (params: {
    sessionId: string
    pausedId?: string
    action: 'resume' | 'discard'
    extraNote?: string
  }) => Promise<AgentSessionRecord>
  sendToMember: (params: {
    sessionId: string
    memberId: string
    message: string
  }) => Promise<AgentSessionRecord>
  compactContext?: (params: {
    sessionId: string
    targetRole?: SwarmMemberRole | 'all'
    targetMemberId?: string
    focusInstructions?: string
  }) => Promise<AgentSessionRecord>
  switchMemberModel: (params: {
    sessionId: string
    memberId: string
    selection: AgentSelection
  }) => Promise<AgentSessionRecord>
  interruptMember: (params: {
    sessionId: string
    memberId: string
  }) => Promise<AgentSessionRecord>
  stopAll?: (sessionId: string) => Promise<AgentSessionRecord>
  cancelTimer?: (params: { sessionId: string; timerId: string }) => Promise<AgentSessionRecord>
  enqueueMessage?: (params: {
    sessionId: string
    content: string
    imageAttachments?: ChatImageAttachment[]
    quote?: ChatQuoteRef
  }) => Promise<AgentSessionRecord>
  updateQueuedMessage?: (params: {
    sessionId: string
    queueId: string
    newContent: string
  }) => Promise<AgentSessionRecord>
  removeQueuedMessage?: (params: {
    sessionId: string
    queueId: string
  }) => Promise<AgentSessionRecord>
  promoteQueuedMessage?: (params: {
    sessionId: string
    queueId: string
  }) => Promise<AgentSessionRecord>
  consumeQueuedMessage?: (sessionId: string) => Promise<{
    session: AgentSessionRecord
    item: QueuedUserMessage | null
  }>
  steer?: (params: {
    sessionId: string
    content: string
    targetMemberId?: string
    imageAttachments?: ChatImageAttachment[]
    quote?: ChatQuoteRef
    webSearchEnabled?: boolean
  }) => Promise<AgentSessionRecord>
  onSessionUpdate: (cb: (session: AgentSessionRecord) => void) => () => void
}

function getDshBridge(): {
  agentSessions?: AgentSessionsBridge
  swarmBoard?: SwarmBoardBridge
} {
  return (window.inknexus as unknown as {
    agentSessions?: AgentSessionsBridge
    swarmBoard?: SwarmBoardBridge
  }) ?? {}
}

export interface AgentHomePageProps {
  onLaunchProject?: (params: {
    projectRoot: string
    entryRelPath?: string
  }) => Promise<void> | void
}

const MODE_OPTIONS = CREATION_MODE_OPTIONS

const WELCOME_GREETINGS: string[] = [
  '今天想写点什么？',
  '准备开始新的写作了吗？',
  '任何题材都可以交给我',
  '准备好了，随时开始',
  '脑海里冒出新灵感了吗？',
  '来聊聊你想写的下一个故事吧',
  '从一句话开始，搭建你的世界',
  '新故事，随时可以落笔',
  '有什么绝妙的点子想试试？',
  '灵感就位，随时可以开篇'
]

function pickRandomGreeting(prev?: string): string {
  const pool = prev && WELCOME_GREETINGS.length > 1
    ? WELCOME_GREETINGS.filter((g) => g !== prev)
    : WELCOME_GREETINGS
  return pool[Math.floor(Math.random() * pool.length)] || WELCOME_GREETINGS[0]
}

const STARTER_PROMPTS: Array<{
  title: string
  mode: CreationMode
  subTemplate: SubTemplateId
  words: number
  prompt: string
}> = [
  {
    title: '长网文',
    mode: 'long-novel',
    subTemplate: 'long-webnovel',
    words: 500000,
    prompt:
      '我想开一本适合长线连载的长篇网文，但题材还没彻底定死。请结合你对高留存、强爽点和黄金开篇的理解，先给我 4 个不同方向的脑洞点子与核心卖点构想，我们一起聊聊看哪个最有爆款潜力！'
  },
  {
    title: '超短篇',
    mode: 'short-webnovel',
    subTemplate: 'short-flash',
    words: 15000,
    prompt:
      '我想写一篇 1–3 万字左右、节奏紧凑带强反转的超短篇故事。先不急着定死主角或题材，请给我几个抓人眼球的悬念切入点、人设反差和反转创意点子，我们一起挑一个深挖！'
  },
  {
    title: '漫剧剧本',
    mode: 'drama-script',
    subTemplate: 'drama-comic',
    words: 30000,
    prompt:
      '我想筹备一部视觉张力足、节奏快的 AI 漫剧/短剧剧本。请先给我几个亮眼的题材点子、高概念设定或强卡点开局设想（古言、都市、废土、奇幻或沙雕皆可），我们聊聊看往哪个方向走更带感！'
  },
  {
    title: '长小说',
    mode: 'long-novel',
    subTemplate: 'long-standard',
    words: 150000,
    prompt:
      '我想构思一部有厚重质感、注重人物命运与世界/制度推演的长篇小说。请先给我几个有探讨空间的题材主题、人物群像关系网和叙事切入灵感，我们先用文字头脑风暴对一对方向！'
  }
]

const DEFAULT_PERMISSION: SessionPermissionPolicy = {
  scopeMode: 'selected',
  allowedProjectRoots: [],
  autoGrantedProjectRoots: []
}

export const AgentHomePage: React.FC<AgentHomePageProps> = ({ onLaunchProject }) => {
  const {
    config,
    setConfig,
    projects,
    setProjects,
    activeProject,
    setActiveProject,
    assets,
    setAssets,
    canonLocks,
    setCanonLocks,
    openTabs,
    activeTabRelPath,
    openOrFocusTab,
    updateTabContent,
    annotations,
    setAnnotations,
    setPendingProposal,
    setContextSlices,
    setReviewHistory,
    setPage,
    agentSelection,
    setAgentSelection,
    reviewMode,
    setReviewMode,
    worldOutlineReviewPolicy,
    setWorldOutlineReviewPolicy,
    proseReviewTiming,
    setProseReviewTiming,
    agentSessions,
    setAgentSessions,
    upsertAgentSession,
    activeAgentSessionId,
    setActiveAgentSessionId,
    agentHomeRightTab,
    setAgentHomeRightTab,
    agentHomeRightOpen,
    setAgentHomeRightOpen,
    agentHomeRightUnread,
    setAgentHomeRightUnread,
    agentHomeRightAcknowledgedSessions,
    liveTelemetry,
    setLiveTelemetry,
    pendingAnnotationHandoff,
    setPendingAnnotationHandoff,
    pendingShelfLaunch,
    setPendingShelfLaunch,
    activeWorks,
    swarmJobs,
    localAgents,
    apiConfigs,
    isGenerating,
    streamingSessionId,
    streamingText,
    streamingThinking,
    streamingMemberRole,
    statusText,
    streamingStartedAt,
    streamingStepStartedAt,
    streamingToolLogs,
    streamingWorkflowSteps,
    setStreamingState,
    appendOrUpdateStreamingToolLog
  } = useStudioStore(
    useShallow((s) => ({
      config: s.config,
      setConfig: s.setConfig,
      projects: s.projects,
      setProjects: s.setProjects,
      activeProject: s.activeProject,
      setActiveProject: s.setActiveProject,
      assets: s.assets,
      setAssets: s.setAssets,
      canonLocks: s.canonLocks,
      setCanonLocks: s.setCanonLocks,
      openTabs: s.openTabs,
      activeTabRelPath: s.activeTabRelPath,
      openOrFocusTab: s.openOrFocusTab,
      updateTabContent: s.updateTabContent,
      annotations: s.annotations,
      setAnnotations: s.setAnnotations,
      setPendingProposal: s.setPendingProposal,
      setContextSlices: s.setContextSlices,
      setReviewHistory: s.setReviewHistory,
      setPage: s.setPage,
      agentSelection: s.agentSelection,
      setAgentSelection: s.setAgentSelection,
      reviewMode: s.reviewMode,
      setReviewMode: s.setReviewMode,
      worldOutlineReviewPolicy: s.worldOutlineReviewPolicy,
      setWorldOutlineReviewPolicy: s.setWorldOutlineReviewPolicy,
      proseReviewTiming: s.proseReviewTiming,
      setProseReviewTiming: s.setProseReviewTiming,
      agentSessions: s.agentSessions,
      setAgentSessions: s.setAgentSessions,
      upsertAgentSession: s.upsertAgentSession,
      activeAgentSessionId: s.activeAgentSessionId,
      setActiveAgentSessionId: s.setActiveAgentSessionId,
      agentHomeRightTab: s.agentHomeRightTab,
      setAgentHomeRightTab: s.setAgentHomeRightTab,
      agentHomeRightOpen: s.agentHomeRightOpen,
      setAgentHomeRightOpen: s.setAgentHomeRightOpen,
      agentHomeRightUnread: s.agentHomeRightUnread,
      setAgentHomeRightUnread: s.setAgentHomeRightUnread,
      agentHomeRightAcknowledgedSessions: s.agentHomeRightAcknowledgedSessions,
      liveTelemetry: s.liveTelemetry,
      setLiveTelemetry: s.setLiveTelemetry,
      pendingAnnotationHandoff: s.pendingAnnotationHandoff,
      setPendingAnnotationHandoff: s.setPendingAnnotationHandoff,
      pendingShelfLaunch: s.pendingShelfLaunch,
      setPendingShelfLaunch: s.setPendingShelfLaunch,
      activeWorks: s.activeWorks,
      swarmJobs: s.swarmJobs,
      localAgents: s.localAgents,
      apiConfigs: s.apiConfigs,
      isGenerating: s.isGenerating,
      streamingSessionId: s.streamingSessionId,
      streamingText: s.streamingText,
      streamingThinking: s.streamingThinking,
      streamingMemberRole: s.streamingMemberRole,
      statusText: s.statusText,
      streamingStartedAt: s.streamingStartedAt,
      streamingStepStartedAt: s.streamingStepStartedAt,
      streamingToolLogs: s.streamingToolLogs,
      streamingWorkflowSteps: s.streamingWorkflowSteps,
      setStreamingState: s.setStreamingState,
      appendOrUpdateStreamingToolLog: s.appendOrUpdateStreamingToolLog
    }))
  )

  // Parametric composer state
  const [mode, setMode] = useState<CreationMode>('long-novel')
  const [subTemplate, setSubTemplate] = useState<SubTemplateId>('long-webnovel')
  const [targetWordCount, setTargetWordCount] = useState<number>(100000)
  const [customWordInput, setCustomWordInput] = useState<string>('100000')
  const [toleranceMode, setToleranceMode] = useState<WordCountToleranceMode>('pm-10')
  const [tolerancePct, setTolerancePct] = useState<number>(15)
  const [deliveryBatchMode, setDeliveryBatchMode] = useState<DeliveryBatchMode>('full-work')
  const [deliveryChapterCount, setDeliveryChapterCount] = useState<number>(3)
  const [chapterAllocationMode, setChapterAllocationMode] = useState<ChapterAllocationMode>('auto')
  const [plannedChapterCount, setPlannedChapterCount] = useState<number>(10)
  const [wordsPerChapter, setWordsPerChapter] = useState<number>(2500)
  const [composerReviewMode, setComposerReviewMode] = useState<ReviewMode>(reviewMode || 'single')
  const [composerWoReviewPolicy, setComposerWoReviewPolicy] = useState<WorldOutlineReviewPolicy>(
    worldOutlineReviewPolicy || 'follow'
  )
  const [composerProseTiming, setComposerProseTiming] = useState<ProseReviewTiming>(
    proseReviewTiming || 'after-complete'
  )
  const [writingStyle, setWritingStyle] = useState<string>('auto')
  const [writingStyleCustom, setWritingStyleCustom] = useState<string>('')
  const [genreExplicitlyChosen, setGenreExplicitlyChosen] = useState<boolean>(false)
  const [writingSettingsOpen, setWritingSettingsOpen] = useState<boolean>(false)
  const [advWarnHovered, setAdvWarnHovered] = useState<boolean>(false)
  const [specLocked, setSpecLocked] = useState<boolean>(false)
  const [specEditModalOpen, setSpecEditModalOpen] = useState<boolean>(false)
  const [welcomeGreeting, setWelcomeGreeting] = useState<string>(() => pickRandomGreeting())
  const [draft, setDraft] = useState('')
  const [placeholderPrompt, setPlaceholderPrompt] = useState<string | null>(null)
  const [attachedBatchItems, setAttachedBatchItems] = useState<BatchImportItem[]>([])
  const [attachedImages, setAttachedImages] = useState<ChatImageAttachment[]>([])
  const [isDraggingImage, setIsDraggingImage] = useState(false)
  const [replyingTo, setReplyingTo] = useState<ChatQuoteRef | null>(null)
  const [editingMsgId, setEditingMsgId] = useState<string | null>(null)
  const [editingDraft, setEditingDraft] = useState('')
  const [lightboxImage, setLightboxImage] = useState<{ src: string; name: string } | null>(null)
  const [selectionPopup, setSelectionPopup] = useState<{
    text: string
    messageId: string
    role: 'user' | 'assistant'
    x: number
    y: number
    below: boolean
  } | null>(null)
  const [sendingTurnSessionId, setSendingTurnSessionId] = useState<string | null>(null)
  const [cardBusySessionId, setCardBusySessionId] = useState<string | null>(null)
  const [editingQueueId, setEditingQueueId] = useState<string | null>(null)
  const [editingQueueDraft, setEditingQueueDraft] = useState('')
  const cardBusySessionIdRef = useRef<string | null>(null)
  const stoppedManuallyRef = useRef(false)
  const prevIsWorkingRef = useRef(false)
  useEffect(() => {
    cardBusySessionIdRef.current = cardBusySessionId
  }, [cardBusySessionId])

  // UI modals & right pane state (collapsed by default, persisted in Zustand across page switches)
  const rightCollapsed = !agentHomeRightOpen
  const setRightCollapsed = useCallback(
    (updater: boolean | ((prev: boolean) => boolean)) => {
      const prevCollapsed = !useStudioStore.getState().agentHomeRightOpen
      const nextCollapsed = typeof updater === 'function' ? updater(prevCollapsed) : updater
      setAgentHomeRightOpen(!nextCollapsed)
    },
    [setAgentHomeRightOpen]
  )
  const [editorAssetsOpen, setEditorAssetsOpen] = useState(true)
  const [expandedComposerOpen, setExpandedComposerOpen] = useState(false)
  const [storyBoardOpen, setStoryBoardOpen] = useState(false)
  const [handoffBanner, setHandoffBanner] = useState<string | null>(null)

  const chatTranscriptRef = useRef<HTMLDivElement>(null)
  const chatEndRef = useRef<HTMLDivElement>(null)
  const rightPaneRef = useRef<HTMLElement>(null)
  const rightPaneWidth = useContainerWidth(rightPaneRef)
  const isRightNarrow = rightPaneWidth > 0 && rightPaneWidth < 430
  const isRightOverlayAssets = rightPaneWidth > 0 && rightPaneWidth < 560
  const composerTextareaRef = useRef<HTMLTextAreaElement>(null)
  const writingSettingsPopoverRef = useRef<HTMLDivElement>(null)
  const writingSettingsBtnRef = useRef<HTMLButtonElement>(null)
  const lastAutoSnapRef = useRef<Record<string, number>>({})
  const exactTelemetryRequestIdsRef = useRef<Set<string>>(new Set())

  useEffect(() => {
    if (!writingSettingsOpen) return
    const onOutside = (e: MouseEvent) => {
      const target = e.target as Node
      if (
        writingSettingsPopoverRef.current?.contains(target) ||
        writingSettingsBtnRef.current?.contains(target)
      ) {
        return
      }
      setWritingSettingsOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setWritingSettingsOpen(false)
    }
    document.addEventListener('mousedown', onOutside)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onOutside)
      document.removeEventListener('keydown', onKey)
    }
  }, [writingSettingsOpen])

  const { t } = useI18n()

  const activeSession = useMemo(
    () => agentSessions.find((s) => s.id === activeAgentSessionId) ?? agentSessions[0] ?? null,
    [agentSessions, activeAgentSessionId]
  )
  const sendingTurn = Boolean(sendingTurnSessionId && sendingTurnSessionId === activeSession?.id)
  const cardBusy = Boolean(cardBusySessionId && cardBusySessionId === activeSession?.id)

  const hasConfirmedSpec = useMemo(
    () =>
      Boolean(
        activeSession &&
          (activeSession.projectRoots.length > 0 ||
            activeSession.messages.some(
              (m) => m.confirmCard?.status === 'confirmed' || Boolean(m.projectCard)
            ))
      ),
    [activeSession]
  )

  const activeTab = useMemo(
    () => openTabs.find((t) => t.relPath === activeTabRelPath) ?? null,
    [openTabs, activeTabRelPath]
  )

  const activeFileUnresolvedAnns = useMemo(
    () => annotations.filter((a) => (!activeTabRelPath || a.filePath === activeTabRelPath) && !a.resolved),
    [annotations, activeTabRelPath]
  )

  const activeCreationParamsKey = useMemo(() => {
    if (!activeSession) return ''
    const cp = activeSession.creationParams
    return JSON.stringify([
      activeSession.id,
      activeSession.projectRoots.length,
      cp?.mode,
      cp?.subTemplate,
      cp?.targetWordCount,
      cp?.wordCountToleranceMode,
      cp?.wordCountTolerancePct,
      cp?.deliveryBatchMode,
      cp?.deliveryChapterCount,
      cp?.chapterAllocationMode,
      cp?.plannedChapterCount,
      cp?.wordsPerChapter,
      cp?.reviewMode,
      cp?.worldOutlineReviewPolicy,
      cp?.proseReviewTiming,
      cp?.writingStyle,
      cp?.writingStyleCustom,
      cp?.genreExplicitlyChosen
    ])
  }, [activeSession])

  // Sync creation params only when switching sessions or when creationParams actually change
  useEffect(() => {
    if (!activeSession) return
    if (activeSession.creationParams) {
      setMode(activeSession.creationParams.mode)
      setSubTemplate(activeSession.creationParams.subTemplate)
      setTargetWordCount(activeSession.creationParams.targetWordCount)
      setCustomWordInput(String(activeSession.creationParams.targetWordCount))
      setToleranceMode(activeSession.creationParams.wordCountToleranceMode || 'pm-10')
      setTolerancePct(activeSession.creationParams.wordCountTolerancePct || 15)
      setDeliveryBatchMode(activeSession.creationParams.deliveryBatchMode || 'full-work')
      setDeliveryChapterCount(activeSession.creationParams.deliveryChapterCount || 3)
      setChapterAllocationMode(activeSession.creationParams.chapterAllocationMode || 'auto')
      setPlannedChapterCount(activeSession.creationParams.plannedChapterCount || 10)
      setWordsPerChapter(activeSession.creationParams.wordsPerChapter || 2500)
      setComposerReviewMode(activeSession.creationParams.reviewMode)
      setComposerWoReviewPolicy(
        activeSession.creationParams.worldOutlineReviewPolicy || worldOutlineReviewPolicy || 'follow'
      )
      setComposerProseTiming(
        activeSession.creationParams.proseReviewTiming || proseReviewTiming || 'after-complete'
      )
      setWritingStyle(activeSession.creationParams.writingStyle || 'auto')
      setWritingStyleCustom(activeSession.creationParams.writingStyleCustom || '')
      setGenreExplicitlyChosen(
        Boolean(activeSession.creationParams.genreExplicitlyChosen) ||
          activeSession.projectRoots.length > 0
      )
    }
    setSpecLocked(hasConfirmedSpec)
  }, [activeCreationParamsKey, hasConfirmedSpec])

  useEffect(() => {
    setWritingSettingsOpen(false)
    if (activeSession && activeSession.messages.length === 0) {
      setWelcomeGreeting((prev) => pickRandomGreeting(prev))
    }
  }, [activeSession?.id])

  useEffect(() => {
    setEditingMsgId(null)
    setEditingDraft('')
    setReplyingTo(null)
    setAttachedImages([])
    setLightboxImage(null)
    setSelectionPopup(null)
  }, [activeSession?.id])

  const updateSelectionPopup = useCallback(() => {
    const sel = window.getSelection()
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
      setSelectionPopup(null)
      return
    }
    const text = sel.toString().trim()
    if (!text) {
      setSelectionPopup(null)
      return
    }
    const containerEl = chatTranscriptRef.current
    if (!containerEl) {
      setSelectionPopup(null)
      return
    }
    const range = sel.getRangeAt(0)
    const startNode = range.commonAncestorContainer ?? sel.anchorNode
    const startElement =
      startNode instanceof Element ? startNode : startNode?.parentElement ?? null
    const selectableEl = startElement?.closest?.('[data-msg-selectable="true"]') as HTMLElement | null
    if (!selectableEl || !containerEl.contains(selectableEl)) {
      setSelectionPopup(null)
      return
    }
    const messageId = selectableEl.dataset.msgId || ''
    if (!messageId) {
      setSelectionPopup(null)
      return
    }
    const role = selectableEl.dataset.msgRole === 'user' ? 'user' : 'assistant'
    const rect = range.getBoundingClientRect()
    const anchorRect =
      rect.width === 0 && rect.height === 0 ? selectableEl.getBoundingClientRect() : rect
    const x = Math.min(Math.max(anchorRect.left + anchorRect.width / 2, 108), window.innerWidth - 108)
    const below = anchorRect.top < 64
    const y = below
      ? Math.min(anchorRect.bottom + 8, window.innerHeight - 48)
      : anchorRect.top - 8
    setSelectionPopup({ text, messageId, role, x, y, below })
  }, [])

  useEffect(() => {
    const onSelectionChange = () => {
      const sel = window.getSelection()
      if (!sel || sel.isCollapsed || !sel.toString().trim()) {
        setSelectionPopup(null)
      }
    }
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSelectionPopup(null)
    }
    document.addEventListener('selectionchange', onSelectionChange)
    window.addEventListener('keydown', onEsc)
    return () => {
      document.removeEventListener('selectionchange', onSelectionChange)
      window.removeEventListener('keydown', onEsc)
    }
  }, [])

  useEffect(() => {
    if (!lightboxImage) return
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setLightboxImage(null)
    }
    window.addEventListener('keydown', onEsc)
    return () => window.removeEventListener('keydown', onEsc)
  }, [lightboxImage])

  const clearStreamingState = useCallback(() => {
    setStreamingState({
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
      streamingMemberName: null
    })
  }, [setStreamingState])

  const availableRecoverySelections = useMemo<RecoveryModelOption[]>(() => {
    const out: RecoveryModelOption[] = []
    const userOverrides = config?.modelReasoningOverrides
    for (const a of localAgents.filter((x) => x.status === 'available')) {
      const supported = a.supportedReasoning?.length ? a.supportedReasoning : ['off', 'low', 'medium', 'high'] as const
      const families = groupModelsByFamily(a.models ?? [], [...supported], {
        backendId: a.id,
        modelReasoningMap: a.modelReasoningMap,
        userOverrides
      })
      const bName = formatBackendShortName(a.id, a.name)
      for (const fam of families) {
        out.push({
          backendId: a.id,
          backendName: bName,
          model: fam.baseId,
          defaultReasoning: fam.supportedLevels.includes('low')
            ? 'low'
            : (fam.supportedLevels[0] ?? 'off')
        })
      }
    }
    for (const a of apiConfigs.filter((x) => x.enabled || x.hasApiKey)) {
      const models = a.models?.length ? a.models : ['default']
      const supported = a.supportedReasoning?.length ? a.supportedReasoning : ['off', 'low', 'medium', 'high'] as const
      const families = groupModelsByFamily(models, [...supported], {
        backendId: a.presetId,
        modelReasoningMap: a.modelReasoningMap,
        userOverrides,
        presetThinkingSupport: a.thinkingSupport,
        providerCustomReasoning: a.customSupportedReasoning
      })
      const bName = formatBackendShortName(a.presetId, a.name)
      for (const fam of families) {
        out.push({
          backendId: a.presetId,
          backendName: bName,
          model: fam.baseId,
          defaultReasoning: fam.supportedLevels.includes('low')
            ? 'low'
            : (fam.supportedLevels[0] ?? 'off')
        })
      }
    }
    return out
  }, [localAgents, apiConfigs, config?.modelReasoningOverrides])

  // Initial load of persisted agent sessions + subscribe to live swarm session updates
  useEffect(() => {
    const { agentSessions: sessionsApi, swarmBoard } = getDshBridge()
    let cancelled = false

    const initSessions = async () => {
      if (!sessionsApi?.list) return
      try {
        const list = await sessionsApi.list()
        if (cancelled) return
        if (list.length > 0) {
          setAgentSessions(list)
        } else if (sessionsApi.create) {
          const fresh = await sessionsApi.create({
            mode: 'long-novel',
            subTemplate: 'long-webnovel',
            targetWordCount: 100000,
            reviewMode: useStudioStore.getState().reviewMode,
            writingStyle: 'auto',
            writingStyleCustom: '',
            selection: useStudioStore.getState().agentSelection
          })
          if (!cancelled) {
            upsertAgentSession(fresh)
            setActiveAgentSessionId(fresh.id)
          }
        }
      } catch {
        // Ignore gracefully if backend bridge is not yet initialized
      }
    }

    if (useStudioStore.getState().agentSessions.length === 0) {
      void initSessions()
    }

    let projectScanTimer: ReturnType<typeof setTimeout> | null = null
    let lastProjectScanSig = ''
    let deltaFlushTimer: ReturnType<typeof setTimeout> | null = null
    const pendingDelta = {
      text: '',
      thinking: '',
      sessionId: null as string | null,
      statusText: null as string | null
    }

    const flushPendingDeltas = () => {
      if (deltaFlushTimer !== null) {
        clearTimeout(deltaFlushTimer)
        deltaFlushTimer = null
      }
      if (!pendingDelta.text && !pendingDelta.thinking) return
      const addText = pendingDelta.text
      const addThinking = pendingDelta.thinking
      const nextSessionId = pendingDelta.sessionId
      const nextStatus = pendingDelta.statusText
      pendingDelta.text = ''
      pendingDelta.thinking = ''
      pendingDelta.sessionId = null
      pendingDelta.statusText = null

      const st = useStudioStore.getState()
      const now = Date.now()
      setStreamingState({
        streamingSessionId: nextSessionId ?? st.streamingSessionId ?? st.activeAgentSessionId,
        ...(addThinking ? { streamingThinking: st.streamingThinking + addThinking } : {}),
        ...(addText ? { streamingText: st.streamingText + addText } : {}),
        streamingStartedAt: st.streamingStartedAt ?? now,
        streamingStepStartedAt:
          (addText ? st.streamingText : st.streamingThinking)
            ? st.streamingStepStartedAt ?? now
            : now,
        ...(nextStatus ? { statusText: nextStatus } : {})
      })
    }

    const resetPendingDeltas = () => {
      if (deltaFlushTimer !== null) {
        clearTimeout(deltaFlushTimer)
        deltaFlushTimer = null
      }
      pendingDelta.text = ''
      pendingDelta.thinking = ''
      pendingDelta.sessionId = null
      pendingDelta.statusText = null
    }

    const scheduleProjectScan = (sig: string) => {
      if (sig === lastProjectScanSig) return
      lastProjectScanSig = sig
      if (projectScanTimer !== null) clearTimeout(projectScanTimer)
      projectScanTimer = setTimeout(() => {
        projectScanTimer = null
        if (cancelled) return
        void window.inknexus.projects.scan().then(setProjects).catch(() => {})
      }, 2200)
    }

    const unsubSwarm = swarmBoard?.onSessionUpdate
      ? swarmBoard.onSessionUpdate((updated) => {
          upsertAgentSession(updated)
          const st = useStudioStore.getState()
          if (
            st.activeAgentSessionId === updated.id &&
            updated.telemetry &&
            (!st.liveTelemetry || updated.telemetry.updatedAt >= st.liveTelemetry.updatedAt)
          ) {
            setLiveTelemetry(updated.telemetry)
          }
          const anyWorking = updated.members.some((m) => m.state === 'working')
          if (
            (st.activeAgentSessionId === updated.id || st.streamingSessionId === updated.id) &&
            !updated.workflowStartedAt &&
            !(updated.liveWorkflowSteps && updated.liveWorkflowSteps.length > 0) &&
            !anyWorking &&
            cardBusySessionIdRef.current !== updated.id &&
            (st.statusText.includes('交接下一环节') ||
              st.statusText.includes('等待总管处理') ||
              st.streamingSessionId === updated.id)
          ) {
            resetPendingDeltas()
            clearStreamingState()
          }
          if (
            !st.agentHomeRightOpen &&
            st.activeAgentSessionId === updated.id &&
            !st.agentHomeRightAcknowledgedSessions[updated.id] &&
            (anyWorking || updated.boardMessages.length > 0)
          ) {
            setAgentHomeRightUnread(true)
          }
          // Debounce & gate full workspace disk scan: only refresh when project roots change or deliverables/workflow complete
          if (updated.projectRoots.length > 0) {
            const deliverableCount = updated.messages.reduce(
              (acc, m) => acc + (m.projectCard ? 1 : 0) + (m.docxDeliverable ? 1 : 0),
              0
            )
            const completedTasks = updated.tasks.filter((t) => t.status === 'completed').length
            const scanSig = `${updated.projectRoots.join('|')}#${deliverableCount}#${anyWorking ? 'W' : 'I'}#${completedTasks}`
            if (!anyWorking || deliverableCount > 0 || !lastProjectScanSig.startsWith(updated.projectRoots.join('|') + '#')) {
              scheduleProjectScan(scanSig)
            }
          }
        })
      : () => {}

    const unsubStream = window.inknexus.chat.onStream((ev: StreamChunkEvent) => {
      const st = useStudioStore.getState()
      if (ev.swarmSessionId && st.activeAgentSessionId && ev.swarmSessionId !== st.activeAgentSessionId) {
        return
      }
      if (ev.type === 'telemetry') {
        if (
          !shouldAcceptStreamTelemetry({
            eventSwarmSessionId: ev.swarmSessionId,
            activeSessionId: st.activeAgentSessionId,
            requestId: ev.requestId,
            telemetry: ev.telemetry,
            exactRequestIds: exactTelemetryRequestIdsRef.current
          })
        ) {
          return
        }
        setLiveTelemetry(ev.telemetry)
      } else if (ev.type === 'status') {
        flushPendingDeltas()
        setStreamingState({
          streamingSessionId: ev.swarmSessionId ?? st.streamingSessionId ?? st.activeAgentSessionId,
          statusText: ev.status,
          streamingStartedAt: st.streamingStartedAt ?? Date.now(),
          streamingStepStartedAt: Date.now(),
          streamingMemberRole: ev.memberRole ?? st.streamingMemberRole,
          streamingMemberName: ev.memberName ?? st.streamingMemberName
        })
      } else if (ev.type === 'tool_call') {
        flushPendingDeltas()
        const lower = (ev.toolName || '').toLowerCase()
        const mappedStatus = /websearch|web_search|search_web/.test(lower)
          ? '正在搜索相关资料…'
          : /webfetch|web_fetch|fetch_webpage/.test(lower)
            ? '正在查阅网页资料…'
            : /write|edit|patch|create|modify|propose_file_edit/.test(lower)
              ? '正在撰写/修订文件…'
              : /read|list|glob|grep|view/.test(lower)
                ? '正在查阅作品设定…'
                : /plan|outline|think|task|agent/.test(lower)
                  ? '正在规划创作步骤…'
                  : `正在调用 ${ev.toolName}…`
        appendOrUpdateStreamingToolLog({
          toolCallId: ev.toolCallId,
          toolName: ev.toolName,
          detail: ev.argsPreview,
          status: 'running'
        })
        setStreamingState({
          streamingSessionId: ev.swarmSessionId ?? st.streamingSessionId ?? st.activeAgentSessionId,
          statusText: mappedStatus,
          streamingStartedAt: st.streamingStartedAt ?? Date.now(),
          streamingStepStartedAt: Date.now()
        })
      } else if (ev.type === 'tool_result') {
        appendOrUpdateStreamingToolLog({
          toolCallId: ev.toolCallId,
          toolName: ev.toolName,
          detail: ev.summary,
          status: ev.isError ? 'error' : 'done'
        })
      } else if (ev.type === 'workflow_steps') {
        flushPendingDeltas()
        setStreamingState({
          streamingSessionId: ev.swarmSessionId ?? st.streamingSessionId ?? st.activeAgentSessionId,
          streamingWorkflowSteps: ev.steps,
          streamingStartedAt: st.streamingStartedAt ?? Date.now(),
          streamingStepStartedAt: ev.stepStartedAt ?? Date.now(),
          ...(ev.currentAction ? { statusText: ev.currentAction } : {}),
          streamingMemberRole: ev.memberRole ?? st.streamingMemberRole,
          streamingMemberName: ev.memberName ?? st.streamingMemberName
        })
      } else if (ev.type === 'thinking_delta') {
        const isSubMember = Boolean(ev.memberRole && ev.memberRole !== 'coordinator')
        const targetSessionId = ev.swarmSessionId ?? st.streamingSessionId ?? st.activeAgentSessionId
        if (isSubMember) {
          const nextStatus = `${ev.memberName || '成员'}正在推演思考…`
          if (
            st.statusText === nextStatus &&
            st.streamingSessionId === targetSessionId &&
            st.streamingStartedAt !== null
          ) {
            return
          }
          setStreamingState({
            streamingSessionId: targetSessionId,
            streamingStartedAt: st.streamingStartedAt ?? Date.now(),
            streamingStepStartedAt: st.streamingStepStartedAt ?? Date.now(),
            statusText: nextStatus
          })
          return
        }
        pendingDelta.thinking += ev.delta
        pendingDelta.sessionId = targetSessionId
        pendingDelta.statusText = st.statusText || '正在思考…'
        if (deltaFlushTimer === null) {
          deltaFlushTimer = setTimeout(flushPendingDeltas, 60)
        }
      } else if (ev.type === 'text_delta') {
        const isSubMember = Boolean(ev.memberRole && ev.memberRole !== 'coordinator')
        const targetSessionId = ev.swarmSessionId ?? st.streamingSessionId ?? st.activeAgentSessionId
        if (isSubMember) {
          const nextStatus = `${ev.memberName || '成员'}正在撰写内容…`
          if (
            st.statusText === nextStatus &&
            st.streamingSessionId === targetSessionId &&
            st.streamingStartedAt !== null
          ) {
            return
          }
          setStreamingState({
            streamingSessionId: targetSessionId,
            streamingStartedAt: st.streamingStartedAt ?? Date.now(),
            streamingStepStartedAt: st.streamingStepStartedAt ?? Date.now(),
            statusText: nextStatus
          })
          return
        }
        pendingDelta.text += ev.delta
        pendingDelta.sessionId = targetSessionId
        pendingDelta.statusText = '正在撰写回复…'
        if (deltaFlushTimer === null) {
          deltaFlushTimer = setTimeout(flushPendingDeltas, 60)
        }
      } else if (ev.type === 'done' || ev.type === 'error') {
        resetPendingDeltas()
        exactTelemetryRequestIdsRef.current.delete(ev.requestId)
        const isSubMember = Boolean(ev.memberRole && ev.memberRole !== 'coordinator')
        const isCardBusyForEvent = Boolean(
          cardBusySessionIdRef.current &&
            (!ev.swarmSessionId || cardBusySessionIdRef.current === ev.swarmSessionId)
        )
        if (isSubMember || isCardBusyForEvent) {
          // Do NOT prematurely wipe the overall crew workflow status when a single sub-agent finishes
          setStreamingState({
            streamingText: '',
            streamingThinking: '',
            streamingToolLogs: [],
            statusText: ev.type === 'error' ? '成员环节出现异常，等待总管处理…' : '正在交接下一环节…',
            streamingStepStartedAt: Date.now()
          })
          return
        }
        setStreamingState({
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
          streamingMemberName: null
        })
      }
    })

    return () => {
      cancelled = true
      if (projectScanTimer !== null) clearTimeout(projectScanTimer)
      resetPendingDeltas()
      unsubSwarm()
      unsubStream()
    }
  }, [setAgentSessions, upsertAgentSession, setActiveAgentSessionId, setLiveTelemetry, setProjects, setStreamingState, clearStreamingState, appendOrUpdateStreamingToolLog, setAgentHomeRightUnread])

  // Auto-scroll chat feed cleanly without stacking smooth animations during high-frequency streaming
  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' })
  }, [activeSession?.messages.length, sendingTurn])

  useEffect(() => {
    if (!streamingText) return
    const container = chatTranscriptRef.current
    if (!container) return
    const distanceToBottom = container.scrollHeight - container.scrollTop - container.clientHeight
    if (distanceToBottom > 200) return
    const rafId = window.requestAnimationFrame(() => {
      if (chatTranscriptRef.current) {
        chatTranscriptRef.current.scrollTop = chatTranscriptRef.current.scrollHeight
      }
    })
    return () => window.cancelAnimationFrame(rafId)
  }, [streamingText])

  // Handle pending annotation handoff from focused Workbench or right-side embedded editor
  useEffect(() => {
    if (!pendingAnnotationHandoff) return
    const { projectRoot, relPath, annotations: handoffAnns } = pendingAnnotationHandoff
    setPendingAnnotationHandoff(null)

    const proj = projects.find((p) => p.rootPath.toLowerCase() === projectRoot.toLowerCase())
    const projTitle = proj?.title || projectRoot.replace(/\\/g, '/').split('/').pop() || '当前作品'

    const buildAnnotationPrompt = async () => {
      try {
        const { content } = await window.inknexus.projects.readFile(projectRoot, relPath)
        const composed = await window.inknexus.prompt.composeAnnotation({
          mode: proj?.mode ?? mode,
          filePath: relPath,
          chapterText: content,
          annotations: handoffAnns
        })
        setDraft(composed.userDraftPrompt)
      } catch {
        const lines = handoffAnns
          .map(
            (a, idx) =>
              `${idx + 1}. [${a.category}] 引用：“${a.quote.slice(0, 60)}”\n   修改意见：${a.body}`
          )
          .join('\n')
        setDraft(
          `请针对作品《${projTitle}》的 \`${relPath}\` 按以下 ${handoffAnns.length} 条批注逐条修订，保持原作声口：\n\n${lines}`
        )
      }
      setHandoffBanner(`已载入《${projTitle}》· ${relPath} 的 ${handoffAnns.length} 条批注，确认后点击发送`)
      toast.success(`已将 ${handoffAnns.length} 条批注回传至主控输入框`)
    }

    void buildAnnotationPrompt()
  }, [pendingAnnotationHandoff, setPendingAnnotationHandoff, projects, mode])

  // Embedded right-side editor auto-save (1s debounce)
  useEffect(() => {
    if (!activeProject || !activeTab || !activeTab.dirty || activeTab.locked) return
    const timer = setTimeout(() => {
      const state = useStudioStore.getState()
      const current = state.openTabs.find((t) => t.relPath === activeTab.relPath)
      if (!current || !current.dirty || current.locked || !state.activeProject) return
      const now = Date.now()
      const lastSnap = lastAutoSnapRef.current[current.relPath] ?? 0
      const shouldSnap = now - lastSnap > 180_000
      if (shouldSnap) lastAutoSnapRef.current[current.relPath] = now
      void window.inknexus.projects
        .writeFile(state.activeProject.rootPath, current.relPath, current.content, shouldSnap)
        .then(() => updateTabContent(current.relPath, current.content, true))
        .catch(() => {})
    }, 1000)
    return () => clearTimeout(timer)
  }, [activeProject, activeTab?.relPath, activeTab?.content, activeTab?.dirty, activeTab?.locked, updateTabContent])

  const ensureActiveSession = useCallback(async (): Promise<AgentSessionRecord> => {
    if (activeSession) return activeSession
    const { agentSessions: sessionsApi } = getDshBridge()
    if (sessionsApi?.create) {
      const created = await sessionsApi.create({
        mode,
        subTemplate,
        targetWordCount,
        wordCountToleranceMode: toleranceMode,
        wordCountTolerancePct: toleranceMode === 'pm-custom' ? tolerancePct : undefined,
        reviewMode: composerReviewMode,
        worldOutlineReviewPolicy: composerWoReviewPolicy,
        proseReviewTiming: composerProseTiming,
        writingStyle,
        writingStyleCustom: writingStyle === 'custom' ? writingStyleCustom : '',
        teamEnabled: true,
        selection: agentSelection
      })
      upsertAgentSession(created)
      setActiveAgentSessionId(created.id)
      return created
    }
    const localSession: AgentSessionRecord = {
      id: `sess_${Date.now()}`,
      title: '新创作会话',
      projectRoots: [],
      permission: { ...DEFAULT_PERMISSION },
      creationParams: {
        mode,
        subTemplate,
        targetWordCount,
        wordCountToleranceMode: toleranceMode,
        wordCountTolerancePct: toleranceMode === 'pm-custom' ? tolerancePct : undefined,
        reviewMode: composerReviewMode,
        worldOutlineReviewPolicy: composerWoReviewPolicy,
        proseReviewTiming: composerProseTiming,
        writingStyle,
        writingStyleCustom: writingStyle === 'custom' ? writingStyleCustom : '',
        teamEnabled: true
      },
      coordinatorSelection: agentSelection,
      messages: [],
      members: [],
      boardMessages: [],
      tasks: [],
      telemetry: null,
      createdAt: Date.now(),
      updatedAt: Date.now()
    }
    upsertAgentSession(localSession)
    setActiveAgentSessionId(localSession.id)
    return localSession
  }, [
    activeSession,
    mode,
    subTemplate,
    targetWordCount,
    toleranceMode,
    tolerancePct,
    composerReviewMode,
    composerWoReviewPolicy,
    composerProseTiming,
    writingStyle,
    writingStyleCustom,
    agentSelection,
    upsertAgentSession,
    setActiveAgentSessionId
  ])

  const openFileInEmbeddedEditor = useCallback(
    async (projectRoot: string, relPath: string, name?: string) => {
      try {
        const { content } = await window.inknexus.projects.readFile(projectRoot, relPath)
        const locks = useStudioStore.getState().canonLocks
        openOrFocusTab({
          relPath,
          name: name || relPath.split('/').pop()?.replace(/\.(md|txt)$/i, '') || relPath,
          content,
          savedContent: content,
          dirty: false,
          locked: locks.includes(relPath)
        })
        const proj = useStudioStore.getState().activeProject
        if (proj) {
          const slices = await window.inknexus.prompt.assembleContext(projectRoot, relPath, proj.mode)
          setContextSlices(slices)
        }
      } catch (err) {
        toast.error(`打开文件失败：${err instanceof Error ? err.message : String(err)}`)
      }
    },
    [openOrFocusTab, setContextSlices]
  )

  const loadProjectIntoRightEditor = useCallback(
    async (projectRoot: string, entryRelPath?: string) => {
      try {
        const scanned = await window.inknexus.projects.scan()
        setProjects(scanned)
        const proj = scanned.find(
          (p: ProjectSummary) => p.rootPath.toLowerCase() === projectRoot.toLowerCase()
        )
        if (!proj) {
          toast.error('未找到对应作品目录')
          return
        }
        setActiveProject(proj)
        const [tree, locks, anns, reviews] = await Promise.all([
          window.inknexus.projects.assets(proj.rootPath),
          window.inknexus.canon.list(proj.rootPath),
          window.inknexus.annotations.list(proj.rootPath),
          window.inknexus.reviews.list(proj.rootPath)
        ])
        setAssets(tree)
        setCanonLocks(locks)
        setAnnotations(anns)
        setReviewHistory(reviews)

        const targetRel = entryRelPath || proj.lastOpenedFile
        if (targetRel) {
          await openFileInEmbeddedEditor(proj.rootPath, targetRel)
          const paneW = rightPaneRef.current?.getBoundingClientRect().width ?? 0
          if ((paneW > 0 && paneW < 560) || window.innerWidth < 1320) {
            setEditorAssetsOpen(false)
          }
        }
        setRightCollapsed(false)
        setAgentHomeRightTab('editor')
      } catch (err) {
        toast.error(`载入作品工程失败：${err instanceof Error ? err.message : String(err)}`)
      }
    },
    [
      setProjects,
      setActiveProject,
      setAssets,
      setCanonLocks,
      setAnnotations,
      setReviewHistory,
      openFileInEmbeddedEditor,
      setAgentHomeRightTab
    ]
  )

  const openFullWorkbench = useCallback(
    async (projectRoot: string, entryRelPath?: string) => {
      if (onLaunchProject) {
        await onLaunchProject({ projectRoot, entryRelPath })
        return
      }
      await loadProjectIntoRightEditor(projectRoot, entryRelPath)
      setPage('workbench')
    },
    [onLaunchProject, loadProjectIntoRightEditor, setPage]
  )

  const handlePermissionChange = async (nextPerm: SessionPermissionPolicy) => {
    const sess = await ensureActiveSession()
    const { agentSessions: sessionsApi } = getDshBridge()
    if (sessionsApi?.updatePermission) {
      try {
        const updated = await sessionsApi.updatePermission(sess.id, nextPerm)
        upsertAgentSession(updated)
      } catch (err) {
        toast.error(`更新权限失败：${err instanceof Error ? err.message : String(err)}`)
      }
    } else {
      upsertAgentSession({ ...sess, permission: nextPerm, updatedAt: Date.now() })
    }
  }

  const appendImageAttachments = useCallback((incoming: ChatImageAttachment[]) => {
    if (incoming.length === 0) return
    setAttachedImages((prev) => {
      const remainingSlots = Math.max(0, 6 - prev.length)
      if (remainingSlots === 0) {
        toast.warning('单条消息最多上传 6 张图片素材')
        return prev
      }
      if (incoming.length > remainingSlots) {
        toast.warning(`已添加前 ${remainingSlots} 张图片（单条消息上限 6 张）`)
      }
      return [...prev, ...incoming.slice(0, remainingSlots)]
    })
  }, [])

  const saveBrowserFileAsImage = useCallback(async (file: File): Promise<ChatImageAttachment | null> => {
    const ext = file.name.split('.').pop()?.toLowerCase() ?? ''
    const isImageMime = file.type.startsWith('image/')
    const isSupportedExt = ['png', 'jpg', 'jpeg', 'webp', 'gif'].includes(ext)
    if (!isImageMime && !isSupportedExt) return null

    const saveFn = window.inknexus.attachments?.saveImage
    if (!saveFn) return null

    const localFilePath = window.inknexus.importer?.getPathForFile?.(file)
    if (localFilePath) {
      return saveFn({ sourcePath: localFilePath, name: file.name })
    }

    const dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(String(reader.result || ''))
      reader.onerror = () => reject(new Error('读取图片失败'))
      reader.readAsDataURL(file)
    })
    const mimeMatch = dataUrl.match(/^data:(image\/[a-zA-Z0-9+.-]+);base64,/)
    const rawMime = mimeMatch?.[1]?.toLowerCase()
    const mediaType: ImageMediaType =
      rawMime === 'image/jpeg' || rawMime === 'image/jpg'
        ? 'image/jpeg'
        : rawMime === 'image/webp'
          ? 'image/webp'
          : rawMime === 'image/gif'
            ? 'image/gif'
            : 'image/png'
    return saveFn({ dataBase64: dataUrl, name: file.name || 'pasted-image.png', mediaType })
  }, [])

  const handlePickAttachments = async () => {
    try {
      const picker = window.inknexus.attachments?.pickAttachments
      if (picker) {
        const res = await picker()
        if (res.images?.length) appendImageAttachments(res.images)
        if (res.files?.length) {
          setAttachedBatchItems((prev) => {
            const seen = new Set(prev.map((x) => x.filePath.toLowerCase()))
            const added = res.files.filter((f) => !seen.has(f.filePath.toLowerCase()))
            return [...prev, ...added]
          })
        }
        return
      }
      const picked = await window.inknexus.attachments?.pickImages?.()
      if (picked && picked.length > 0) {
        appendImageAttachments(picked)
      }
    } catch (err) {
      toast.error(`添加附件失败：${err instanceof Error ? err.message : String(err)}`)
    }
  }

  const handleComposerPaste = async (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const items = Array.from(e.clipboardData?.items ?? [])
    const imageItems = items.filter((item) => item.type.startsWith('image/'))
    if (imageItems.length === 0) return
    e.preventDefault()
    try {
      const saved: ChatImageAttachment[] = []
      for (const item of imageItems) {
        const file = item.getAsFile()
        if (!file) continue
        const att = await saveBrowserFileAsImage(file)
        if (att) saved.push(att)
      }
      if (saved.length > 0) {
        appendImageAttachments(saved)
        toast.success(`已粘贴 ${saved.length} 张图片素材`)
      }
    } catch (err) {
      toast.error(`粘贴图片失败：${err instanceof Error ? err.message : String(err)}`)
    }
  }

  const handleComposerDrop = async (e: React.DragEvent<HTMLDivElement>) => {
    const files = Array.from(e.dataTransfer?.files ?? [])
    setIsDraggingImage(false)
    if (files.length === 0) return
    const imgFiles = files.filter((f) =>
      f.type.startsWith('image/') || /\.(png|jpe?g|webp|gif)$/i.test(f.name)
    )
    const docPaths = files
      .filter((f) => /\.(zip|pdf|docx|txt|md)$/i.test(f.name))
      .map((f) => window.inknexus.importer?.getPathForFile?.(f))
      .filter((p): p is string => Boolean(p))
    if (imgFiles.length === 0 && docPaths.length === 0) return
    e.preventDefault()
    try {
      if (imgFiles.length > 0) {
        const saved: ChatImageAttachment[] = []
        for (const f of imgFiles) {
          const att = await saveBrowserFileAsImage(f)
          if (att) saved.push(att)
        }
        if (saved.length > 0) {
          appendImageAttachments(saved)
          toast.success(`已添加 ${saved.length} 张图片附件`)
        }
      }
      if (docPaths.length > 0 && window.inknexus.importer?.parseBatch) {
        const parsed = await window.inknexus.importer.parseBatch(docPaths)
        if (parsed.length > 0) {
          setAttachedBatchItems((prev) => {
            const seen = new Set(prev.map((x) => x.filePath.toLowerCase()))
            return [...prev, ...parsed.filter((f) => !seen.has(f.filePath.toLowerCase()))]
          })
          toast.success(`已添加 ${parsed.length} 份文件附件`)
        }
      }
    } catch (err) {
      toast.error(`拖拽添加附件失败：${err instanceof Error ? err.message : String(err)}`)
    }
  }

  const handleOpenImageLightbox = async (img: ChatImageAttachment) => {
    const initialSrc = img.previewDataUrl || ''
    if (initialSrc) {
      setLightboxImage({ src: initialSrc, name: img.name })
    }
    try {
      const fullSrc = await window.inknexus.attachments?.readFull?.(img.localPath)
      if (fullSrc) {
        setLightboxImage({ src: fullSrc, name: img.name })
      }
    } catch {
      if (!initialSrc) toast.error('无法读取原图文件')
    }
  }

  const handleSendCoordinatorTurn = async (
    customText?: string,
    overrideSpec?: Partial<CreationSpecSnapshot>,
    sendOpts?: {
      busyModeOverride?: BusySendMode
      imageAttachments?: ChatImageAttachment[]
      quote?: ChatQuoteRef
      forceNormal?: boolean
      targetSession?: AgentSessionRecord
    }
  ) => {
    const rawText = (customText ?? (draft.trim() ? draft : placeholderPrompt || '')).trim()
    const imgsSnapshot = sendOpts?.imageAttachments ?? [...attachedImages]
    const quoteSnapshot = sendOpts?.quote ?? (replyingTo ? { ...replyingTo } : null)
    if (!rawText && attachedBatchItems.length === 0 && imgsSnapshot.length === 0) return

    const currentlyWorking =
      !sendOpts?.forceNormal &&
      (isGenerating ||
        sendingTurn ||
        cardBusy ||
        Boolean(activeSession?.members.some((m) => m.state === 'working')))

    if (currentlyWorking && activeSession && attachedBatchItems.length === 0) {
      const { swarmBoard } = getDshBridge()
      const modeToApply: BusySendMode =
        sendOpts?.busyModeOverride ?? config?.busySendMode ?? 'queue'
      const textToSubmit =
        rawText || `我上传了 ${imgsSnapshot.length} 张图片参考素材，请结合调整。`

      if (!customText) {
        setDraft('')
        setPlaceholderPrompt(null)
      }
      setAttachedImages([])
      setReplyingTo(null)

      if (modeToApply === 'queue' && swarmBoard?.enqueueMessage) {
        try {
          const updated = await swarmBoard.enqueueMessage({
            sessionId: activeSession.id,
            content: textToSubmit,
            imageAttachments: imgsSnapshot.length > 0 ? imgsSnapshot : undefined,
            quote: quoteSnapshot ?? undefined
          })
          upsertAgentSession(updated)
          toast.success('已加入发送队列，将在当前任务完成后自动发送')
        } catch (err) {
          toast.error(`加入队列失败：${err instanceof Error ? err.message : String(err)}`)
        }
        return
      }
      if (modeToApply === 'steer' && swarmBoard?.steer) {
        const targetSid = activeSession.id
        const startedAt = Date.now()
        setSendingTurnSessionId(targetSid)
        setStreamingState({
          isGenerating: true,
          streamingSessionId: targetSid,
          streamingText: '',
          streamingThinking: '',
          statusText: '总管正在接管并处理你的即时引导…',
          streamingStartedAt: startedAt,
          streamingStepStartedAt: startedAt,
          streamingToolLogs: [],
          streamingWorkflowSteps: [],
          streamingMemberRole: 'coordinator',
          streamingMemberName: t('role.coordinator')
        })
        try {
          const updated = await swarmBoard.steer({
            sessionId: targetSid,
            content: textToSubmit,
            imageAttachments: imgsSnapshot.length > 0 ? imgsSnapshot : undefined,
            quote: quoteSnapshot ?? undefined,
            webSearchEnabled: Boolean(config?.webSearchEnabled)
          })
          upsertAgentSession(updated)
        } catch (err) {
          toast.error(`即时引导失败：${err instanceof Error ? err.message : String(err)}`)
        } finally {
          setSendingTurnSessionId((prev) => (prev === targetSid ? null : prev))
          const curSid = useStudioStore.getState().streamingSessionId
          if (!curSid || curSid === targetSid) {
            setStreamingState({
              isGenerating: false,
              streamingSessionId: null,
              statusText: '',
              streamingStartedAt: null,
              streamingStepStartedAt: null,
              streamingToolLogs: [],
              streamingWorkflowSteps: [],
              streamingMemberRole: null,
              streamingMemberName: null
            })
          }
        }
        return
      }
    }

    if (sendingTurnSessionId) return
    stoppedManuallyRef.current = false

    const effMode = overrideSpec?.mode ?? mode
    const effSub = overrideSpec?.subTemplate ?? subTemplate
    const effWords = overrideSpec?.targetWordCount ?? targetWordCount
    const effTolMode = overrideSpec?.wordCountToleranceMode ?? toleranceMode
    const effTolPct = overrideSpec?.wordCountTolerancePct ?? (effTolMode === 'pm-custom' ? tolerancePct : undefined)
    const effBatchMode = overrideSpec?.deliveryBatchMode ?? deliveryBatchMode
    const effBatchChapters =
      overrideSpec?.deliveryChapterCount ??
      (effBatchMode === 'custom-chapters' ? deliveryChapterCount : undefined)
    const effAllocMode = overrideSpec?.chapterAllocationMode ?? chapterAllocationMode
    const effPlannedChapters =
      overrideSpec?.plannedChapterCount ??
      (effAllocMode === 'by-chapter-count' ? plannedChapterCount : undefined)
    const effWordsPerChapter =
      overrideSpec?.wordsPerChapter ??
      (effAllocMode === 'by-words-per-chapter' ? wordsPerChapter : undefined)
    const effReview = overrideSpec?.reviewMode ?? composerReviewMode
    const effWoReviewPolicy = overrideSpec?.worldOutlineReviewPolicy ?? composerWoReviewPolicy
    const effProseTiming = overrideSpec?.proseReviewTiming ?? composerProseTiming
    const effStyle = overrideSpec?.writingStyle ?? writingStyle
    const effStyleCustom =
      overrideSpec?.writingStyleCustom ?? (effStyle === 'custom' ? writingStyleCustom : '')

    const sess = sendOpts?.targetSession ?? (await ensureActiveSession())
    const targetSid = sess.id
    setSpecLocked(true)
    setWritingSettingsOpen(false)
    setSendingTurnSessionId(targetSid)
    setHandoffBanner(null)
    setReviewMode(effReview, false)
    setWorldOutlineReviewPolicy(effWoReviewPolicy)
    setProseReviewTiming(effProseTiming)

    const userPromptToSend =
      rawText ||
      (imgsSnapshot.length > 0 && attachedBatchItems.length === 0
        ? `我上传了 ${imgsSnapshot.length} 张图片参考素材，请结合图片内容分析并给出创作建议。`
        : `我上传了 ${attachedBatchItems.length} 份创作参考素材，请先帮我梳理分类并给出整理与建库企划方案，确认后再执行。`)

    const attachedPayload = attachedBatchItems.map((item) => ({
      fileName: item.fileName,
      role: item.role,
      charCount: item.charCount,
      detectedNovelTitle: item.detectedNovelTitle,
      markdownContent: item.markdownContent
    }))

    if (!customText) {
      setDraft('')
      setPlaceholderPrompt(null)
    }
    setAttachedBatchItems([])
    setAttachedImages([])
    setReplyingTo(null)

    const isCompactSlash = /^\/compact(?:\s|$)/i.test(rawText)
    const { swarmBoard } = getDshBridge()
    if (swarmBoard?.sendCoordinatorTurn) {
      const startedAt = Date.now()
      setStreamingState({
        isGenerating: true,
        streamingSessionId: targetSid,
        streamingText: '',
        streamingThinking: '',
        statusText: isCompactSlash ? '正在压缩对话与协作者上下文记忆…' : '正在分析创作意图…',
        streamingStartedAt: startedAt,
        streamingStepStartedAt: startedAt,
        streamingToolLogs: [],
        streamingWorkflowSteps: [],
        streamingMemberRole: 'coordinator',
        streamingMemberName: '总管'
      })
      try {
        const updated = await swarmBoard.sendCoordinatorTurn({
          sessionId: sess.id,
          userPrompt: userPromptToSend,
          selection: agentSelection,
          mode: effMode,
          subTemplate: effSub,
          targetWordCount: effWords,
          wordCountToleranceMode: effTolMode,
          wordCountTolerancePct: effTolPct,
          deliveryBatchMode: effBatchMode,
          deliveryChapterCount: effBatchChapters,
          chapterAllocationMode: effAllocMode,
          plannedChapterCount: effPlannedChapters,
          wordsPerChapter: effWordsPerChapter,
          reviewMode: effReview,
          worldOutlineReviewPolicy: effWoReviewPolicy,
          proseReviewTiming: effProseTiming,
          writingStyle: effStyle,
          writingStyleCustom: effStyleCustom,
          teamEnabled: true,
          genreExplicitlyChosen: overrideSpec ? true : genreExplicitlyChosen,
          webSearchEnabled: Boolean(config?.webSearchEnabled),
          imageAttachments: imgsSnapshot.length > 0 ? imgsSnapshot : undefined,
          quote: quoteSnapshot ?? undefined,
          attachedFiles: attachedPayload.length > 0 ? attachedPayload : undefined
        })
        upsertAgentSession(updated)
      } catch (err) {
        toast.error(`发送失败：${err instanceof Error ? err.message : String(err)}`)
      } finally {
        setSendingTurnSessionId((prev) => (prev === targetSid ? null : prev))
        const curSid = useStudioStore.getState().streamingSessionId
        if (!curSid || curSid === targetSid) {
          setStreamingState({
            isGenerating: false,
            streamingSessionId: null,
            statusText: '',
            streamingStartedAt: null,
            streamingStepStartedAt: null,
            streamingToolLogs: [],
            streamingWorkflowSteps: [],
            streamingMemberRole: null,
            streamingMemberName: null
          })
        }
      }
    } else {
      // Graceful preview fallback if preload bridge is not yet mounted
      const now = Date.now()
      const userMsg: ChatMessage = {
        id: `msg_u_${now}`,
        role: 'user',
        content: userPromptToSend,
        imageAttachments: imgsSnapshot.length > 0 ? imgsSnapshot : undefined,
        quote: quoteSnapshot ?? undefined,
        composedMeta: {
          mode: effMode,
          subTemplate: effSub,
          targetWordCount: effWords,
          reviewMode: effReview,
          writingStyle: effStyle,
          writingStyleCustom: effStyleCustom,
          skillIds: [
            effSub === 'long-webnovel'
              ? 'webnovel-long-studio'
              : effMode === 'short-webnovel'
                ? 'webnovel-short-studio'
                : effMode === 'drama-script'
                  ? 'ai-drama-script-studio'
                  : 'story-outline-architect'
          ],
          fullComposedPrompt: userPromptToSend
        },
        timestamp: now
      }
      upsertAgentSession({
        ...sess,
        creationParams: {
          ...sess.creationParams,
          mode: effMode,
          subTemplate: effSub,
          targetWordCount: effWords,
          reviewMode: effReview,
          worldOutlineReviewPolicy: effWoReviewPolicy,
          proseReviewTiming: effProseTiming,
          writingStyle: effStyle,
          writingStyleCustom: effStyleCustom,
          teamEnabled: true
        },
        messages: [...sess.messages, userMsg],
        updatedAt: now
      })
      setSendingTurnSessionId((prev) => (prev === targetSid ? null : prev))
      toast.info('当前处于前端预览态，等待 DSH Swarm 引擎连接后将自动调度总管执行')
    }
  }

  const handleStartReply = (msg: ChatMessage) => {
    const raw = msg.role === 'assistant' ? stripAgentMarkupForDisplay(msg.content) : msg.content
    const normalized = raw.replace(/\s+/g, ' ').trim()
    const excerpt =
      normalized.slice(0, 160) ||
      (msg.imageAttachments?.length ? `[图片素材 x${msg.imageAttachments.length}]` : '[卡片消息]')
    setReplyingTo({
      messageId: msg.id,
      role: msg.role === 'user' ? 'user' : 'assistant',
      excerpt
    })
    composerTextareaRef.current?.focus()
  }

  const handleStartEdit = (msg: ChatMessage) => {
    setEditingMsgId(msg.id)
    setEditingDraft(msg.content)
  }

  const handleSaveEditAndResend = async (msg: ChatMessage) => {
    if (!activeSession || sendingTurnSessionId) return
    const nextContent = editingDraft.trim()
    if (!nextContent && (!msg.imageAttachments || msg.imageAttachments.length === 0)) {
      toast.warning('消息内容不能为空')
      return
    }
    const { swarmBoard } = getDshBridge()
    if (!swarmBoard?.editMessageAndResend) {
      toast.error('当前运行环境暂不支持编辑重发')
      return
    }
    const targetSid = activeSession.id
    setSendingTurnSessionId(targetSid)
    setEditingMsgId(null)
    setStreamingState({
      isGenerating: true,
      streamingSessionId: targetSid,
      streamingText: '',
      streamingThinking: '',
      statusText: '正在按修改内容重新生成…'
    })
    try {
      const updated = await swarmBoard.editMessageAndResend({
        sessionId: targetSid,
        messageId: msg.id,
        newContent: nextContent,
        selection: agentSelection
      })
      upsertAgentSession(updated)
    } catch (err) {
      toast.error(`重新发送失败：${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setSendingTurnSessionId((prev) => (prev === targetSid ? null : prev))
      const curSid = useStudioStore.getState().streamingSessionId
      if (!curSid || curSid === targetSid) {
        setStreamingState({ isGenerating: false, streamingSessionId: null, statusText: '' })
      }
    }
  }

  const handleRegenerateTurn = async (msg: ChatMessage) => {
    if (!activeSession || sendingTurnSessionId) return
    const { swarmBoard } = getDshBridge()
    if (!swarmBoard?.regenerateTurn) {
      toast.error('当前运行环境暂不支持重新生成')
      return
    }
    const targetSid = activeSession.id
    setSendingTurnSessionId(targetSid)
    setStreamingState({
      isGenerating: true,
      streamingSessionId: targetSid,
      streamingText: '',
      streamingThinking: '',
      statusText: '正在重新思考生成…'
    })
    try {
      const updated = await swarmBoard.regenerateTurn({
        sessionId: targetSid,
        messageId: msg.id,
        selection: agentSelection
      })
      upsertAgentSession(updated)
    } catch (err) {
      toast.error(`重新生成失败：${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setSendingTurnSessionId((prev) => (prev === targetSid ? null : prev))
      const curSid = useStudioStore.getState().streamingSessionId
      if (!curSid || curSid === targetSid) {
        setStreamingState({ isGenerating: false, streamingSessionId: null, statusText: '' })
      }
    }
  }

  const handleForkFromMessage = async (msg: ChatMessage) => {
    if (!activeSession || isWorking) return
    const { agentSessions: sessionsApi } = getDshBridge()
    if (!sessionsApi?.forkFromMessage) {
      toast.error('当前运行环境暂不支持分支会话')
      return
    }
    try {
      const forked = await sessionsApi.forkFromMessage(activeSession.id, msg.id)
      upsertAgentSession(forked)
      setActiveAgentSessionId(forked.id)
      toast.success(`已从此消息创建分支会话「${forked.title}」`)
    } catch (err) {
      toast.error(`创建分支失败：${err instanceof Error ? err.message : String(err)}`)
    }
  }

  const handleCopyMessage = async (msg: ChatMessage) => {
    const text = msg.role === 'assistant' ? stripAgentMarkupForDisplay(msg.content) : msg.content
    try {
      await navigator.clipboard.writeText(text)
      toast.success('已复制消息内容')
    } catch {
      toast.error('复制失败，请手动选中复制')
    }
  }

  const handleConfirmPlan = async (params: {
    planId: string
    confirmed: boolean
    reviewMode: ReviewMode
    worldOutlineReviewPolicy?: WorldOutlineReviewPolicy
    proseReviewTiming?: ProseReviewTiming
    title?: string
    mode?: CreationMode
    subTemplate?: SubTemplateId
    targetWordCount?: number
    wordCountToleranceMode?: WordCountToleranceMode
    wordCountTolerancePct?: number
    deliveryBatchMode?: DeliveryBatchMode
    deliveryChapterCount?: number
    chapterAllocationMode?: ChapterAllocationMode
    plannedChapterCount?: number
    wordsPerChapter?: number
    needsWorldArchitect?: boolean
    needsOutlineArchitect?: boolean
    stopAfterStage?: MilestoneStopAt
    writingStyle?: string
    writingStyleCustom?: string
    extraNote?: string
  }) => {
    if (!activeSession || cardBusySessionId) return
    const targetSid = activeSession.id
    stoppedManuallyRef.current = false
    const { swarmBoard } = getDshBridge()
    setCardBusySessionId(targetSid)
    setStreamingState({ streamingSessionId: targetSid, streamingStartedAt: Date.now() })
    setReviewMode(params.reviewMode, true)
    if (params.worldOutlineReviewPolicy) {
      setComposerWoReviewPolicy(params.worldOutlineReviewPolicy)
      setWorldOutlineReviewPolicy(params.worldOutlineReviewPolicy)
    }
    if (params.proseReviewTiming) {
      setComposerProseTiming(params.proseReviewTiming)
      setProseReviewTiming(params.proseReviewTiming)
    }
    try {
      if (swarmBoard?.confirmAndDispatch) {
        if (
          params.confirmed &&
          !agentHomeRightOpen &&
          !useStudioStore.getState().agentHomeRightAcknowledgedSessions[targetSid]
        ) {
          setAgentHomeRightUnread(true)
        }
        const updated = await swarmBoard.confirmAndDispatch({
          sessionId: targetSid,
          ...params
        })
        upsertAgentSession(updated)
        if (params.confirmed) {
          setAgentHomeRightTab('crew')
          if (updated.pausedWorkflow?.status !== 'paused') {
            toast.success(
              agentHomeRightOpen
                ? '已确认企划，创作组已开始协作执行！'
                : '已确认企划并启动创作组！可点击右上角「查看创作组」查看分工详情'
            )
          }
        } else {
          toast.info('已通知总管暂缓执行，你可以继续提出修改要求')
        }
      }
    } catch (err) {
      toast.error(`调度失败：${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setCardBusySessionId((prev) => (prev === targetSid ? null : prev))
      const curSid = useStudioStore.getState().streamingSessionId
      if (!curSid || curSid === targetSid) {
        clearStreamingState()
      }
    }
  }

  const handleResolveApproval = async (
    approvalId: string,
    decision: 'allowed-once' | 'allowed-session' | 'rejected'
  ) => {
    if (!activeSession || cardBusySessionId) return
    const targetSid = activeSession.id
    const { agentSessions: sessionsApi } = getDshBridge()
    setCardBusySessionId(targetSid)
    try {
      if (sessionsApi?.resolveApproval) {
        const updated = await sessionsApi.resolveApproval(targetSid, approvalId, decision)
        upsertAgentSession(updated)
      }
    } catch (err) {
      toast.error(`授权处理失败：${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setCardBusySessionId((prev) => (prev === targetSid ? null : prev))
    }
  }

  const handleContinueCheckpoint = async (params: {
    checkpointId: string
    decision: 'continue' | 'revise'
    extraNote?: string
  }) => {
    if (!activeSession || cardBusySessionId) return
    const { swarmBoard } = getDshBridge()
    if (!swarmBoard?.continueCheckpoint) return
    const targetSid = activeSession.id
    stoppedManuallyRef.current = false
    setCardBusySessionId(targetSid)
    setStreamingState({ streamingSessionId: targetSid, streamingStartedAt: Date.now() })
    try {
      const updated = await swarmBoard.continueCheckpoint({
        sessionId: targetSid,
        ...params
      })
      upsertAgentSession(updated)
      if (updated.pausedWorkflow?.status !== 'paused') {
        toast.success(
          params.decision === 'continue'
            ? '已确认阶段验收，创作组继续执行下一阶段！'
            : '已暂缓下一阶段，请继续说明需要修改的细节'
        )
      }
    } catch (err) {
      toast.error(`阶段推进失败：${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setCardBusySessionId((prev) => (prev === targetSid ? null : prev))
      const curSid = useStudioStore.getState().streamingSessionId
      if (!curSid || curSid === targetSid) {
        clearStreamingState()
      }
    }
  }

  const handleRecoverPipeline = async (params: {
    recoveryId: string
    action: 'retry-lower-or-off' | 'switch-model-and-resume' | 'dismiss'
    selection?: AgentSelection
  }) => {
    if (!activeSession || cardBusySessionId) return
    const { swarmBoard } = getDshBridge()
    if (!swarmBoard?.recoverPipeline) return
    const targetSid = activeSession.id
    stoppedManuallyRef.current = false
    setCardBusySessionId(targetSid)
    setStreamingState({ streamingSessionId: targetSid, streamingStartedAt: Date.now() })
    try {
      const updated = await swarmBoard.recoverPipeline({
        sessionId: targetSid,
        ...params
      })
      upsertAgentSession(updated)
      if (params.action === 'dismiss') {
        toast.info('已暂缓自动恢复，可继续对话调整或手动切换模型')
      } else if (updated.pausedWorkflow?.status !== 'paused') {
        toast.success('已从中断节点恢复继续执行！')
      }
    } catch (err) {
      toast.error(`恢复执行失败：${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setCardBusySessionId((prev) => (prev === targetSid ? null : prev))
      const curSid = useStudioStore.getState().streamingSessionId
      if (!curSid || curSid === targetSid) {
        clearStreamingState()
      }
    }
  }

  const handleResumePausedWorkflow = async (params: {
    pausedId?: string
    action: 'resume' | 'discard'
    extraNote?: string
  }) => {
    if (!activeSession || cardBusySessionId) return
    const { swarmBoard } = getDshBridge()
    if (!swarmBoard?.resumePausedWorkflow) return
    const targetSid = activeSession.id
    stoppedManuallyRef.current = false
    setCardBusySessionId(targetSid)
    setStreamingState({ streamingSessionId: targetSid, streamingStartedAt: Date.now() })
    try {
      const updated = await swarmBoard.resumePausedWorkflow({
        sessionId: targetSid,
        ...params
      })
      upsertAgentSession(updated)
      if (params.action === 'discard') {
        toast.info('已放弃该暂停的工作流')
      } else if (updated.pausedWorkflow?.status !== 'paused') {
        toast.success('已唤醒之前暂停的创作流程！')
      }
    } catch (err) {
      toast.error(`恢复工作流失败：${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setCardBusySessionId((prev) => (prev === targetSid ? null : prev))
      const curSid = useStudioStore.getState().streamingSessionId
      if (!curSid || curSid === targetSid) {
        clearStreamingState()
      }
    }
  }

  const handleSendToMember = async (memberId: string, message: string) => {
    if (!activeSession) return
    const { swarmBoard } = getDshBridge()
    if (!swarmBoard?.sendToMember) return
    try {
      const updated = await swarmBoard.sendToMember({
        sessionId: activeSession.id,
        memberId,
        message
      })
      upsertAgentSession(updated)
    } catch (err) {
      toast.error(`成员消息发送失败：${err instanceof Error ? err.message : String(err)}`)
    }
  }

  const handleSwitchMemberModel = async (memberId: string, selection: AgentSelection) => {
    if (!activeSession) return
    const { swarmBoard } = getDshBridge()
    if (!swarmBoard?.switchMemberModel) return
    try {
      const updated = await swarmBoard.switchMemberModel({
        sessionId: activeSession.id,
        memberId,
        selection
      })
      upsertAgentSession(updated)
      const switched = updated.members.find((m) => m.id === memberId)
      if (switched?.role === 'coordinator') {
        setAgentSelection(selection)
      }
      toast.success(`已切换成员模型至 ${selection.model || selection.backendId}`)
    } catch (err) {
      toast.error(`切换成员模型失败：${err instanceof Error ? err.message : String(err)}`)
    }
  }

  const handleInterruptMember = async (memberId: string) => {
    if (!activeSession) return
    const { swarmBoard } = getDshBridge()
    if (!swarmBoard?.interruptMember) return
    try {
      const updated = await swarmBoard.interruptMember({
        sessionId: activeSession.id,
        memberId
      })
      upsertAgentSession(updated)
      toast.info('已发送暂停指令')
    } catch (err) {
      toast.error(`暂停失败：${err instanceof Error ? err.message : String(err)}`)
    }
  }

  const handleEmbeddedSave = async () => {
    if (!activeProject || !activeTab) return
    try {
      await window.inknexus.projects.writeFile(
        activeProject.rootPath,
        activeTab.relPath,
        activeTab.content,
        true
      )
      updateTabContent(activeTab.relPath, activeTab.content, true)
      toast.success(`已保存 ${activeTab.name}`)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err))
    }
  }

  const handleEmbeddedToggleLock = async () => {
    if (!activeProject || !activeTab) return
    const locked = canonLocks.includes(activeTab.relPath)
    const nextLocks = await window.inknexus.canon.set(
      activeProject.rootPath,
      activeTab.relPath,
      !locked
    )
    setCanonLocks(nextLocks)
    openOrFocusTab({ ...activeTab, locked: !locked })
    toast.success(!locked ? '已锁定为正典只读' : '已解除正典锁定')
  }

  const handleEmbeddedCreateAnnotation = async (
    ann: Omit<AnnotationThread, 'id' | 'replies' | 'resolved' | 'createdAt'>
  ) => {
    if (!activeProject) return
    const thread: AnnotationThread = {
      ...ann,
      id: `ann_${Date.now()}`,
      replies: [],
      resolved: false,
      createdAt: Date.now()
    }
    const next = await window.inknexus.annotations.upsert(activeProject.rootPath, thread)
    setAnnotations(next)
    toast.success('批注已保存，可点击「回传主控按批注修改」调度修订')
  }

  const handleEmbeddedAcceptProposal = async (finalText: string) => {
    if (!activeProject || !activeTab) return
    await window.inknexus.snapshots.create(
      activeProject.rootPath,
      activeTab.relPath,
      activeTab.content,
      'ai-before-apply',
      '采纳 AI 修订对比前自动快照'
    )
    await window.inknexus.projects.writeFile(
      activeProject.rootPath,
      activeTab.relPath,
      finalText,
      false
    )
    updateTabContent(activeTab.relPath, finalText, true)
    setPendingProposal(null)
    toast.success('已应用修订并自动存档前版快照')
  }

  const handleEmbeddedExportAssets = async (params: {
    category: AssetCategoryKey
    relPaths: string[]
    mergeMode: 'merged' | 'separate'
  }) => {
    if (!activeProject) return
    try {
      const pickedDir = await window.inknexus.projects.pickExportDir(activeProject.rootPath)
      if (!pickedDir) return
      const res = await window.inknexus.projects.exportAssets({
        projectRoot: activeProject.rootPath,
        title: activeProject.title,
        ...params,
        outputDir: pickedDir
      })
      if (res.ok) {
        toast.success(`${res.message}（已保存至 ${res.outputDir}）`, {
          action: {
            label: '打开所在目录',
            onClick: () => void window.inknexus.projects.openFolder(res.outputDir)
          }
        })
      } else {
        toast.error(res.message)
      }
    } catch (err) {
      toast.error(`导出失败：${err instanceof Error ? err.message : String(err)}`)
    }
  }

  const handleHandoffEmbeddedAnnotations = () => {
    if (!activeProject || !activeTabRelPath) {
      toast.info('请先在工程编辑器打开文档并添加批注')
      return
    }
    if (activeFileUnresolvedAnns.length === 0) {
      toast.info('当前文档暂无未解决批注')
      return
    }
    setPendingAnnotationHandoff({
      projectRoot: activeProject.rootPath,
      relPath: activeTabRelPath,
      annotations: activeFileUnresolvedAnns
    })
  }

  const currentModeConfig =
    MODE_OPTIONS.find((m) => m.id === mode) ?? MODE_OPTIONS[0]
  const workingMembers = (activeSession?.members ?? []).filter((m) => m.state === 'working')
  const activeTimers = activeSession?.activeTimers ?? []
  const queuedMessages = activeSession?.queuedMessages ?? []
  const streamMatchesActive = Boolean(
    activeSession && (!streamingSessionId || streamingSessionId === activeSession.id)
  )
  const isGeneratingForActive = isGenerating && streamMatchesActive
  const activeStreamingText = streamMatchesActive ? streamingText : ''
  const activeStreamingThinking = streamMatchesActive ? streamingThinking : ''
  const activeStreamingToolLogs = streamMatchesActive ? streamingToolLogs : []
  const activeStreamingWorkflowSteps = streamMatchesActive ? streamingWorkflowSteps : []
  const activeStatusText = streamMatchesActive ? statusText : ''
  const activeStreamingStartedAt = streamMatchesActive ? streamingStartedAt : null
  const activeStreamingStepStartedAt = streamMatchesActive ? streamingStepStartedAt : null

  const isWorking = isGeneratingForActive || sendingTurn || cardBusy || workingMembers.length > 0
  const isCreatingInSession =
    isWorking ||
    Boolean(activeSession?.liveWorkflowSteps?.length) ||
    Boolean(activeSession?.messages.some((m) => m.confirmCard?.status === 'confirmed'))
  const busySendMode: BusySendMode = config?.busySendMode ?? 'queue'
  const webSearchEnabled = Boolean(config?.webSearchEnabled)

  const liveCoordinatorSteps = useMemo<WorkflowStepRecord[]>(() => {
    if (activeStreamingWorkflowSteps.length > 0) return activeStreamingWorkflowSteps
    const base: WorkflowStepRecord[] = [
      {
        id: 'live_intent',
        title: '理解创作意图与上下文',
        status:
          activeStreamingThinking || activeStreamingText || activeStreamingToolLogs.length > 0
            ? 'completed'
            : 'in_progress',
        startedAt: activeStreamingStartedAt ?? undefined
      }
    ]
    if (activeStreamingThinking || activeStatusText.includes('思考')) {
      base.push({
        id: 'live_think',
        title: '思考推理与构思推演',
        status: activeStreamingText ? 'completed' : 'in_progress',
        startedAt: activeStreamingStepStartedAt ?? activeStreamingStartedAt ?? undefined
      })
    }
    activeStreamingToolLogs.forEach((tl, idx) => {
      const lower = (tl.toolName || '').toLowerCase()
      const label = /websearch|web_search|search_web/.test(lower)
        ? `联网检索资料${tl.detail ? `：${tl.detail.slice(0, 24)}` : ''}`
        : /webfetch|web_fetch|fetch_webpage/.test(lower)
          ? `查阅网页资料${tl.detail ? `：${tl.detail.slice(0, 24)}` : ''}`
          : /write|edit|patch|create|modify/.test(lower)
            ? `撰写/修订文件${tl.detail ? `：${tl.detail.slice(0, 24)}` : ''}`
            : /read|list|glob|grep/.test(lower)
              ? `查阅作品设定${tl.detail ? `：${tl.detail.slice(0, 24)}` : ''}`
              : `调用 ${tl.toolName}${tl.detail ? `：${tl.detail.slice(0, 24)}` : ''}`
      base.push({
        id: tl.id || `live_tool_${idx}`,
        title: label,
        status: tl.status === 'error' ? 'failed' : tl.status === 'done' ? 'completed' : 'in_progress',
        startedAt: tl.startedAt,
        finishedAt: tl.finishedAt,
        durationMs: tl.startedAt && tl.finishedAt ? tl.finishedAt - tl.startedAt : undefined
      })
    })
    if (activeStreamingText) {
      base.push({
        id: 'live_write',
        title: '整理创作建议并回复',
        status: 'in_progress',
        startedAt: activeStreamingStepStartedAt ?? undefined
      })
    }
    return base
  }, [
    activeStreamingWorkflowSteps,
    activeStreamingThinking,
    activeStreamingText,
    activeStreamingToolLogs,
    activeStatusText,
    activeStreamingStartedAt,
    activeStreamingStepStartedAt
  ])

  const crewWorkflowSteps = useMemo<WorkflowStepRecord[]>(() => {
    if (activeSession?.liveWorkflowSteps && activeSession.liveWorkflowSteps.length > 0) {
      return activeSession.liveWorkflowSteps
    }
    if (activeStreamingWorkflowSteps.length > 0) return activeStreamingWorkflowSteps
    return (activeSession?.tasks ?? []).map((t) => ({
      id: t.id,
      title: t.title,
      status: t.status === 'blocked' ? 'pending' : t.status,
      ownerRole: t.ownerRole,
      ownerName: t.ownerName,
      startedAt: t.startedAt,
      finishedAt: t.finishedAt,
      durationMs: t.durationMs
    }))
  }, [activeSession?.liveWorkflowSteps, activeSession?.tasks, activeStreamingWorkflowSteps])

  const showCrewWorkingCard = Boolean(
    activeSession &&
      (cardBusy ||
        workingMembers.some((m) => m.role !== 'coordinator') ||
        (workingMembers.length > 0 && !isGeneratingForActive && !sendingTurn) ||
        (activeSession.liveWorkflowSteps && activeSession.liveWorkflowSteps.length > 0) ||
        activeTimers.length > 0)
  )

  const prevSessionIdRef = useRef<string | null>(activeSession?.id ?? null)

  useEffect(() => {
    const prevSessionId = prevSessionIdRef.current
    const currSessionId = activeSession?.id ?? null
    prevSessionIdRef.current = currSessionId
    const wasWorking = prevIsWorkingRef.current
    prevIsWorkingRef.current = isWorking
    if (prevSessionId !== currSessionId) {
      return
    }
    if (wasWorking && !isWorking && !stoppedManuallyRef.current && activeSession && queuedMessages.length > 0) {
      const { swarmBoard } = getDshBridge()
      if (!swarmBoard?.consumeQueuedMessage) return
      void swarmBoard
        .consumeQueuedMessage(activeSession.id)
        .then(({ session: nextSess, item }) => {
          upsertAgentSession(nextSess)
          if (item) {
            void handleSendCoordinatorTurn(item.content, undefined, {
              imageAttachments: item.imageAttachments,
              quote: item.quote,
              forceNormal: true
            })
          }
        })
        .catch(() => {})
    }
  }, [isWorking, activeSession?.id, queuedMessages.length])

  const handleToggleWebSearch = async () => {
    const next = !webSearchEnabled
    try {
      const updated = await window.inknexus.config.save({ webSearchEnabled: next })
      setConfig(updated)
      toast.success(next ? '已开启联网查资料（只读检索）' : '已关闭联网查资料，恢复离线模式')
    } catch (err) {
      toast.error(`切换联网失败：${err instanceof Error ? err.message : String(err)}`)
    }
  }

  const handleAgentSelectionChange = useCallback(
    (next: AgentSelection) => {
      setAgentSelection(next)
      if (!activeSession) return
      upsertAgentSession({
        ...activeSession,
        coordinatorSelection: next
      })
      const { agentSessions: sessionsApi } = getDshBridge()
      if (sessionsApi?.updateSelection) {
        void sessionsApi
          .updateSelection(activeSession.id, next)
          .then(upsertAgentSession)
          .catch(() => {})
      }
    },
    [activeSession, setAgentSelection, upsertAgentSession]
  )

  const handleStopAllWorkflow = async () => {
    stoppedManuallyRef.current = true
    const targetSid = activeSession?.id
    const { swarmBoard } = getDshBridge()
    if (activeSession && swarmBoard?.stopAll) {
      try {
        const updated = await swarmBoard.stopAll(activeSession.id)
        upsertAgentSession(updated)
      } catch {
        // fallback below
      }
    } else if (activeSession) {
      void handleInterruptMember('coordinator')
    }
    setSendingTurnSessionId((prev) => (!targetSid || prev === targetSid ? null : prev))
    setCardBusySessionId((prev) => (!targetSid || prev === targetSid ? null : prev))
    clearStreamingState()
    toast.info('已暂停当前全部协作任务与计时器')
  }
  const activePolicy = activeSession?.permission ?? DEFAULT_PERMISSION
  const messages = activeSession?.messages ?? []
  const strippedAssistantTextByMsgId = useMemo(() => {
    const map = new Map<string, string>()
    for (const m of messages) {
      if (m.role !== 'user') {
        map.set(m.id, stripAgentMarkupPreservingMarkdown(m.content).trim())
      }
    }
    return map
  }, [messages])
  const strippedStreamingText = useMemo(
    () => (activeStreamingText ? stripAgentMarkupPreservingMarkdown(activeStreamingText) : ''),
    [activeStreamingText]
  )
  const crewCallbacksRef = useRef({
    sendToMember: handleSendToMember,
    switchMemberModel: handleSwitchMemberModel,
    interruptMember: handleInterruptMember,
    resumePaused: () =>
      void handleResumePausedWorkflow({
        pausedId: activeSession?.pausedWorkflow?.id,
        action: 'resume'
      }),
    retryFailedMember: (memberId: string) => {
      const pendingMsg = [...(activeSession?.messages ?? [])]
        .reverse()
        .find(
          (m) =>
            m.recoveryCard?.status === 'pending' &&
            (m.recoveryCard.failedMemberId === memberId ||
              m.recoveryCard.failedMemberRole ===
                activeSession?.members.find((mem) => mem.id === memberId)?.role)
        )
      if (!pendingMsg?.recoveryCard) return
      return handleRecoverPipeline({
        recoveryId: pendingMsg.recoveryCard.id,
        action: 'retry-lower-or-off'
      })
    }
  })
  crewCallbacksRef.current = {
    sendToMember: handleSendToMember,
    switchMemberModel: handleSwitchMemberModel,
    interruptMember: handleInterruptMember,
    resumePaused: () =>
      void handleResumePausedWorkflow({
        pausedId: activeSession?.pausedWorkflow?.id,
        action: 'resume'
      }),
    retryFailedMember: (memberId: string) => {
      const pendingMsg = [...(activeSession?.messages ?? [])]
        .reverse()
        .find(
          (m) =>
            m.recoveryCard?.status === 'pending' &&
            (m.recoveryCard.failedMemberId === memberId ||
              m.recoveryCard.failedMemberRole ===
                activeSession?.members.find((mem) => mem.id === memberId)?.role)
        )
      if (!pendingMsg?.recoveryCard) return
      return handleRecoverPipeline({
        recoveryId: pendingMsg.recoveryCard.id,
        action: 'retry-lower-or-off'
      })
    }
  }
  const stableSendToMember = useCallback(
    (memberId: string, message: string) => crewCallbacksRef.current.sendToMember(memberId, message),
    []
  )
  const stableSwitchMemberModel = useCallback(
    (memberId: string, selection: AgentSelection) =>
      crewCallbacksRef.current.switchMemberModel(memberId, selection),
    []
  )
  const stableInterruptMember = useCallback(
    (memberId: string) => crewCallbacksRef.current.interruptMember(memberId),
    []
  )
  const stableResumePausedWorkflow = useCallback(
    () => crewCallbacksRef.current.resumePaused(),
    []
  )
  const stableRetryFailedMember = useCallback(
    (memberId: string) => crewCallbacksRef.current.retryFailedMember(memberId),
    []
  )
  const isSpecLocked = messages.length > 0 || specLocked
  const styleOptions = useMemo(() => getWritingStyleOptionsForMode(mode), [mode])
  const activeSid = activeSession?.id ?? activeAgentSessionId ?? ''
  const isRightSidebarAcknowledged = Boolean(
    activeSid && agentHomeRightAcknowledgedSessions[activeSid]
  )
  const hasSidebarReminder =
    rightCollapsed &&
    !isRightSidebarAcknowledged &&
    (agentHomeRightUnread || workingMembers.length > 0 || (activeSession?.boardMessages.length ?? 0) > 0)
  const sessionHasPendingApprovalCard = messages.some(
    (m) => m.approvalCard?.id === activeSession?.pendingApproval?.id
  )

  const embeddedAgentLock = useMemo(
    () =>
      isProjectBeingEditedByAgent(
        activeProject?.rootPath,
        agentSessions,
        activeWorks,
        swarmJobs
      ),
    [activeProject?.rootPath, agentSessions, activeWorks, swarmJobs]
  )

  const wasEmbeddedLockedRef = useRef(false)
  useEffect(() => {
    if (embeddedAgentLock.locked) {
      wasEmbeddedLockedRef.current = true
      return
    }
    if (wasEmbeddedLockedRef.current && activeProject && activeTabRelPath) {
      wasEmbeddedLockedRef.current = false
      void window.inknexus.projects
        .readFile(activeProject.rootPath, activeTabRelPath)
        .then(({ content }) => {
          updateTabContent(activeTabRelPath, content, true)
        })
        .catch(() => {})
    }
  }, [embeddedAgentLock.locked, activeProject, activeTabRelPath, updateTabContent])

  useEffect(() => {
    if (!pendingShelfLaunch) return
    const launch = pendingShelfLaunch
    setPendingShelfLaunch(null)
    const runLaunch = async () => {
      const { agentSessions: sessionsApi } = getDshBridge()
      let newSess: AgentSessionRecord | null = null
      if (sessionsApi?.create) {
        newSess = await sessionsApi.create({
          title: launch.title,
          mode,
          subTemplate,
          targetWordCount,
          wordCountToleranceMode: toleranceMode,
          reviewMode: composerReviewMode,
          worldOutlineReviewPolicy: composerWoReviewPolicy,
          proseReviewTiming: composerProseTiming,
          selection: agentSelection
        })
        if (launch.projectRoots && launch.projectRoots.length > 0 && sessionsApi.updatePermission) {
          const merged = Array.from(
            new Set([...(newSess.permission.allowedProjectRoots ?? []), ...launch.projectRoots])
          )
          newSess = await sessionsApi.updatePermission(newSess.id, {
            ...newSess.permission,
            allowedProjectRoots: merged
          })
        }
        upsertAgentSession(newSess)
        setActiveAgentSessionId(newSess.id)
      }
      await handleSendCoordinatorTurn(launch.prompt, undefined, {
        forceNormal: true,
        targetSession: newSess ?? undefined
      })
    }
    void runLaunch()
  }, [pendingShelfLaunch])

  const initialSpecMemo = useMemo<CreationSpecSnapshot>(
    () => ({
      mode,
      subTemplate,
      targetWordCount,
      wordCountToleranceMode: toleranceMode,
      wordCountTolerancePct: toleranceMode === 'pm-custom' ? tolerancePct : undefined,
      deliveryBatchMode,
      deliveryChapterCount: deliveryBatchMode === 'custom-chapters' ? deliveryChapterCount : undefined,
      chapterAllocationMode,
      plannedChapterCount: chapterAllocationMode === 'by-chapter-count' ? plannedChapterCount : undefined,
      wordsPerChapter: chapterAllocationMode === 'by-words-per-chapter' ? wordsPerChapter : undefined,
      reviewMode: composerReviewMode,
      worldOutlineReviewPolicy: composerWoReviewPolicy,
      proseReviewTiming: composerProseTiming,
      writingStyle,
      writingStyleCustom
    }),
    [
      mode,
      subTemplate,
      targetWordCount,
      toleranceMode,
      tolerancePct,
      deliveryBatchMode,
      deliveryChapterCount,
      chapterAllocationMode,
      plannedChapterCount,
      wordsPerChapter,
      composerReviewMode,
      composerWoReviewPolicy,
      composerProseTiming,
      writingStyle,
      writingStyleCustom
    ]
  )

  return (
    <div className="relative z-10 flex h-full w-full overflow-hidden">
      <PanelGroup id="agent-home-horizontal" direction="horizontal" className="h-full w-full">
        {/* CENTER PANE: Clean Chat Transcript + Parametric Composer (Top telemetry & permission bars removed!) */}
        <Panel
          id="wb-agent-center"
          order={1}
          defaultSize={rightCollapsed ? 100 : 58}
          minSize={38}
        >
          <div
            data-testid="agent-home-center-canvas"
            className="relative flex h-full flex-col overflow-hidden bg-gradient-to-b from-transparent via-appbg/25 to-appbg/70"
          >
            {/* Minimal Floating Top-Right Expand Button (only shown when right sidebar is collapsed) */}
            {rightCollapsed && (
              <div className="pointer-events-none absolute top-2.5 right-3 z-20 flex items-center justify-end">
                <button
                  type="button"
                  data-testid="toggle-right-sidebar-btn"
                  aria-label={
                    workingMembers.length > 0
                      ? `展开右侧面板（创作组协作中 ${workingMembers.length}）`
                      : '展开右侧面板'
                  }
                  title={
                    workingMembers.length > 0
                      ? `展开右侧创作组（协作中 ${workingMembers.length}） / 工程编辑器`
                      : '展开右侧创作组 / 工程编辑器'
                  }
                  onClick={() => setRightCollapsed(false)}
                  className={`pointer-events-auto inline-flex items-center justify-center rounded-xl border text-xs font-medium shadow-sm backdrop-blur-md transition ${
                    !hasSidebarReminder
                      ? 'h-8 w-8 border-border/80 bg-surface-raised/90 p-0 text-text-secondary hover:border-accent/50 hover:text-accent'
                      : 'gap-1.5 border-accent/60 bg-accent-soft/95 px-2.5 py-1.5 text-accent ring-2 ring-accent/20 hover:bg-accent hover:text-on-accent'
                  }`}
                >
                  {hasSidebarReminder ? (
                    <>
                      <PanelRightOpen className="h-3.5 w-3.5" />
                      <span>
                        {workingMembers.length > 0
                          ? `创作组协作中 (${workingMembers.length}) · 点开查看`
                          : '创作组有新动态 · 点开查看'}
                      </span>
                      <span className="h-2 w-2 animate-pulse rounded-full bg-accent" />
                    </>
                  ) : (
                    <PanelRightOpen className="h-4 w-4" />
                  )}
                </button>
              </div>
            )}

            {/* Main Scrollable Chat Transcript */}
            <div
              ref={chatTranscriptRef}
              data-testid="chat-transcript-scroll"
              onMouseUp={() => {
                requestAnimationFrame(() => updateSelectionPopup())
              }}
              onKeyUp={() => {
                requestAnimationFrame(() => updateSelectionPopup())
              }}
              onScroll={() => {
                if (selectionPopup) setSelectionPopup(null)
              }}
              className={`flex-1 overflow-y-auto px-5 pb-4 ${
                rightCollapsed && (messages.length > 0 || isGenerating) ? 'pt-12' : 'pt-4'
              }`}
            >
              <div className="mx-auto flex min-h-full max-w-3xl flex-col space-y-4">
                {messages.length === 0 && !isGenerating ? (
                  <div className="flex flex-1 flex-col items-center justify-between pt-6 pb-2">
                    <div className="h-4 shrink-0" />

                    {/* Centered Minimal Logo + Random Greeting */}
                    <div
                      data-testid="welcome-hero"
                      className="my-auto flex flex-col items-center py-4 text-center"
                    >
                      <div className="relative flex h-24 w-24 items-center justify-center rounded-full bg-[radial-gradient(circle,rgba(248,245,255,0.92)_0%,rgba(234,227,252,0.45)_60%,transparent_78%)] p-1 transition-all lg:h-28 lg:w-28 xl:h-32 xl:w-32">
                        <img
                          src={heroMascot}
                          alt="墨枢"
                          className="h-full w-full object-contain drop-shadow-md"
                        />
                      </div>
                      <h2
                        data-testid="welcome-greeting-text"
                        className="mt-4 text-[clamp(1.4rem,2.2vw,2.6rem)] leading-tight font-semibold tracking-tight text-text-primary"
                      >
                        {welcomeGreeting}
                      </h2>
                    </div>

                    {/* Lower Starter Area: 4 Clean Category Buttons + Optional Recent Projects */}
                    <div className="w-full space-y-3 pt-4">
                      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                        {STARTER_PROMPTS.map((sp) => (
                          <button
                            key={sp.title}
                            type="button"
                            data-testid={`starter-card-${sp.subTemplate}`}
                            onClick={() => {
                              setMode(sp.mode)
                              setSubTemplate(sp.subTemplate)
                              setTargetWordCount(sp.words)
                              setCustomWordInput(String(sp.words))
                              setGenreExplicitlyChosen(true)
                              setDraft('')
                              setPlaceholderPrompt(sp.prompt)
                              composerTextareaRef.current?.focus()
                            }}
                            className="glass-card group flex items-center justify-center gap-2 px-3 py-2.5 text-center transition hover:-translate-y-0.5 hover:border-accent/50"
                          >
                            <Sparkles className="h-3.5 w-3.5 shrink-0 text-accent" />
                            <span className="truncate text-xs font-semibold text-text-primary group-hover:text-accent">
                              {sp.title}
                            </span>
                          </button>
                        ))}
                      </div>

                      {projects.length > 0 && (
                        <div className="rounded-2xl border border-border/70 bg-surface/70 px-3.5 py-2.5 backdrop-blur-sm">
                          <div className="mb-1.5 flex items-center justify-between text-xs">
                            <span className="inline-flex items-center gap-1.5 font-semibold text-text-primary">
                              <BookOpen className="h-3.5 w-3.5 text-accent" />
                              快速续写已有作品
                            </span>
                            <button
                              type="button"
                              onClick={() => setPage('projects')}
                              className="text-xs font-medium text-accent hover:underline"
                            >
                              全部作品 ({projects.length}) →
                            </button>
                          </div>
                          <div className="flex flex-wrap gap-1.5">
                            {projects.slice(0, 6).map((p) => (
                              <button
                                key={p.id}
                                type="button"
                                onClick={() => void loadProjectIntoRightEditor(p.rootPath, p.lastOpenedFile)}
                                className="inline-flex items-center gap-1.5 rounded-xl border border-border bg-surface-raised px-2.5 py-1 text-xs text-text-primary transition hover:border-accent/50 hover:text-accent"
                              >
                                <FolderOpen className="h-3 w-3 text-accent" />
                                <span className="max-w-[140px] truncate font-medium">{p.title}</span>
                                <span className="text-[0.75rem] text-text-muted">
                                  {(p.wordCount / 10000).toFixed(1)}万字
                                </span>
                              </button>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                ) : (
                  <>
                    {messages.map((msg, msgIndex) => {
                      const isUser = msg.role === 'user'
                      const isLastMessage = msgIndex === messages.length - 1
                      const assistantText = isUser ? msg.content : (strippedAssistantTextByMsgId.get(msg.id) ?? '')
                      const showEmptyFallback =
                        !isUser &&
                        !assistantText &&
                        !msg.confirmCard &&
                        !msg.checkpointCard &&
                        !msg.recoveryCard &&
                        !msg.pausedWorkflowCard &&
                        !msg.compactionCard &&
                        !msg.approvalCard &&
                        !msg.projectCard
                      const canRegenerate = !isUser || isLastMessage
                      const isEditing = editingMsgId === msg.id

                      return (
                        <div
                          key={msg.id}
                          data-testid={`chat-msg-${msg.id}`}
                          className={`group flex flex-col ${isUser ? 'items-end' : 'items-start'}`}
                        >
                          <div
                            className={`max-w-[92%] rounded-2xl p-3.5 text-xs leading-relaxed ${
                              isUser
                                ? 'bg-gradient-to-br from-[#7855DA] to-[#6342CE] text-white shadow-md'
                                : 'w-full border border-border bg-surface-raised/95 text-text-primary shadow-sm'
                            }`}
                          >
                            {isUser && msg.composedMeta && (
                              <ComposedPromptChip meta={msg.composedMeta} />
                            )}

                            {msg.quote && (
                              <div
                                data-testid="msg-quote-block"
                                className={`mb-2 rounded-xl border-l-2 px-2.5 py-1.5 text-[0.75rem] ${
                                  isUser
                                    ? 'border-white/70 bg-white/12 text-white/90'
                                    : 'border-accent bg-accent-soft/50 text-text-secondary'
                                }`}
                              >
                                <div className="font-semibold opacity-85">
                                  引用{msg.quote.role === 'user' ? '我的消息' : '总管回复'}
                                </div>
                                <div className="line-clamp-2 opacity-90">{msg.quote.excerpt}</div>
                              </div>
                            )}

                            {msg.attachedFiles && msg.attachedFiles.length > 0 && (
                              <div
                                data-testid="msg-attached-files"
                                className="mb-2 flex flex-wrap gap-1.5"
                              >
                                {msg.attachedFiles.map((f, idx) => (
                                  <span
                                    key={`${f.fileName}_${idx}`}
                                    className={`inline-flex items-center gap-1 rounded-lg px-2 py-0.5 text-[0.72rem] font-medium ${
                                      isUser
                                        ? 'border border-white/25 bg-white/15 text-white'
                                        : 'border border-border bg-surface text-text-secondary'
                                    }`}
                                  >
                                    <FileText className="h-3 w-3 shrink-0" />
                                    <span className="max-w-[160px] truncate">{f.fileName}</span>
                                  </span>
                                ))}
                              </div>
                            )}

                            {msg.imageAttachments && msg.imageAttachments.length > 0 && (
                              <div
                                data-testid="msg-image-grid"
                                className="mb-2 grid max-w-md grid-cols-2 gap-2 sm:grid-cols-3"
                              >
                                {msg.imageAttachments.map((img) => (
                                  <button
                                    key={img.id}
                                    type="button"
                                    title={`点击查看大图：${img.name}`}
                                    onClick={() => void handleOpenImageLightbox(img)}
                                    className="group/img relative overflow-hidden rounded-xl border border-white/25 bg-black/10 text-left shadow-xs transition hover:scale-[1.02]"
                                  >
                                    {img.previewDataUrl ? (
                                      <img
                                        src={img.previewDataUrl}
                                        alt={img.name}
                                        className="h-24 w-full object-cover"
                                      />
                                    ) : (
                                      <div className="flex h-24 w-full items-center justify-center px-2 text-[0.7rem]">
                                        {img.name}
                                      </div>
                                    )}
                                    <span className="block truncate bg-black/45 px-1.5 py-0.5 text-[0.7rem] text-white">
                                      {img.name}
                                    </span>
                                  </button>
                                ))}
                              </div>
                            )}

                            {!isUser &&
                              (msg.workflowSteps?.length ||
                                msg.thinking ||
                                msg.toolLogs?.length ||
                                msg.elapsedMs ||
                                msg.durationMs) && (
                                <ChatProcessPanel
                                  mode="saved"
                                  steps={msg.workflowSteps ?? []}
                                  elapsedMs={msg.elapsedMs ?? msg.durationMs}
                                  thinkingText={msg.thinking}
                                  toolLogs={msg.toolLogs}
                                  defaultExpanded={false}
                                />
                              )}

                            {isEditing ? (
                              <div data-testid="msg-inline-editor" className="min-w-[280px] space-y-2 sm:min-w-[420px]">
                                <textarea
                                  rows={4}
                                  value={editingDraft}
                                  onChange={(e) => setEditingDraft(e.target.value)}
                                  className="w-full resize-y rounded-xl border border-white/40 bg-white/15 p-2.5 text-xs leading-relaxed text-white placeholder:text-white/60 outline-none focus:border-white"
                                />
                                <div className="flex items-center justify-end gap-2">
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setEditingMsgId(null)
                                      setEditingDraft('')
                                    }}
                                    className="rounded-lg border border-white/35 px-2.5 py-1 text-xs text-white/90 hover:bg-white/15"
                                  >
                                    取消
                                  </button>
                                  <button
                                    type="button"
                                    data-testid="msg-edit-save-btn"
                                    disabled={isWorking}
                                    title={isWorking ? '当前正在生成或创作组协作中，请稍候再重发' : undefined}
                                    onClick={() => void handleSaveEditAndResend(msg)}
                                    className="rounded-lg bg-white px-3 py-1 text-xs font-semibold text-[#6342CE] shadow-xs hover:bg-white/95 disabled:opacity-50"
                                  >
                                    保存并重发
                                  </button>
                                </div>
                              </div>
                            ) : (
                              <>
                                {msg.content && (
                                  isUser ? (
                                    <div
                                      data-msg-selectable="true"
                                      data-msg-id={msg.id}
                                      data-msg-role="user"
                                      className="user-bubble-selectable select-text cursor-text whitespace-pre-wrap break-words"
                                    >
                                      {msg.content}
                                    </div>
                                  ) : (
                                    <div
                                      data-msg-selectable="true"
                                      data-msg-id={msg.id}
                                      data-msg-role="assistant"
                                      className="select-text cursor-text"
                                    >
                                      <ChatMarkdown content={assistantText} />
                                    </div>
                                  )
                                )}
                                {showEmptyFallback && (
                                  <div
                                    data-testid="empty-reply-fallback"
                                    className="italic text-text-muted"
                                  >
                                    本轮未收到模型正文回复，可点击下方「重新生成」重试或切换其他模型。
                                  </div>
                                )}
                                {msg.editedAt && (
                                  <div className="mt-1 text-right text-[0.7rem] opacity-75">
                                    (已编辑)
                                  </div>
                                )}
                              </>
                            )}

                            {msg.confirmCard && (
                              <ConfirmPlanCard
                                payload={msg.confirmCard}
                                busy={cardBusy}
                                onConfirm={handleConfirmPlan}
                              />
                            )}

                            {msg.checkpointCard && (
                              <CheckpointCard
                                payload={msg.checkpointCard}
                                busy={cardBusy}
                                onContinue={handleContinueCheckpoint}
                                onOpenFile={(root, rel) =>
                                  void loadProjectIntoRightEditor(root, rel)
                                }
                              />
                            )}

                            {msg.recoveryCard && (
                              <MonitorRecoveryCard
                                payload={msg.recoveryCard}
                                busy={cardBusy}
                                availableSelections={availableRecoverySelections}
                                onRecover={handleRecoverPipeline}
                              />
                            )}

                            {msg.pausedWorkflowCard && (
                              <PausedWorkflowCard
                                payload={msg.pausedWorkflowCard}
                                busy={cardBusy}
                                onResume={handleResumePausedWorkflow}
                              />
                            )}

                            {msg.compactionCard && (
                              <CompactionNoticeCard payload={msg.compactionCard} />
                            )}

                            {msg.approvalCard && (
                              <ApprovalRequestCard
                                payload={msg.approvalCard}
                                busy={cardBusy}
                                onResolve={handleResolveApproval}
                              />
                            )}

                            {msg.projectCard && (
                              <ProjectDeliverableCard
                                payload={msg.projectCard}
                                onOpenInRightEditor={(root, rel) =>
                                  void loadProjectIntoRightEditor(root, rel)
                                }
                                onOpenFullWorkbench={(root, rel) =>
                                  void openFullWorkbench(root, rel)
                                }
                              />
                            )}

                            {msg.docxDeliverable && (
                              <DocxDeliverableCard
                                payload={msg.docxDeliverable}
                                onOpenDefault={async (filePath) => {
                                  const res = await window.inknexus.files.openWithDefault(filePath)
                                  if (!res.ok) {
                                    toast.error(res.error || '无法打开文档，请确认文件存在且本机已安装 Word/WPS')
                                  }
                                }}
                                onCopyFile={async (filePath) => {
                                  const res = await window.inknexus.files.copyFileToClipboard(filePath)
                                  if (res.ok) {
                                    toast.success(
                                      res.mode === 'file'
                                        ? '已复制 .docx 文件到剪贴板，可直接粘贴到文件夹或聊天软件'
                                        : '已复制文档路径到剪贴板'
                                    )
                                  } else {
                                    toast.error(res.error || '复制文件失败')
                                  }
                                }}
                                onSaveAs={async (filePath, suggestedName) => {
                                  const res = await window.inknexus.files.saveFileAs(filePath, suggestedName)
                                  if (res.canceled) return
                                  if (res.ok && res.savedPath) {
                                    toast.success(`已另存为：${res.savedPath}`)
                                  } else {
                                    toast.error(res.error || '另存为失败')
                                  }
                                }}
                                onShowInFolder={async (filePath) => {
                                  const res = await window.inknexus.files.showInFolder(filePath)
                                  if (!res.ok) {
                                    toast.error(res.error || '无法打开所在文件夹')
                                  }
                                }}
                                onCopyPath={async (filePath) => {
                                  const res = await window.inknexus.files.copyPath(filePath)
                                  if (res.ok) {
                                    toast.success('已复制文档路径')
                                  } else {
                                    toast.error(res.error || '复制路径失败')
                                  }
                                }}
                              />
                            )}
                          </div>

                          {msg.kind !== 'project-card' && !isEditing && (
                            <div
                              data-testid={`msg-actions-${msg.id}`}
                              className={`select-none mt-1 flex flex-wrap items-center gap-1 px-1 text-[0.75rem] text-text-muted transition-opacity ${
                                isLastMessage
                                  ? 'opacity-85'
                                  : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100'
                              }`}
                            >
                              <button
                                type="button"
                                data-testid="msg-reply-btn"
                                onClick={() => handleStartReply(msg)}
                                className="inline-flex items-center gap-1 rounded-lg px-2 py-0.5 transition hover:bg-surface-raised hover:text-accent"
                              >
                                <Reply className="h-3 w-3" />
                                <span>回复</span>
                              </button>

                              {isUser && (
                                <button
                                  type="button"
                                  data-testid="msg-edit-btn"
                                  disabled={isGenerating || sendingTurn}
                                  onClick={() => handleStartEdit(msg)}
                                  className="inline-flex items-center gap-1 rounded-lg px-2 py-0.5 transition hover:bg-surface-raised hover:text-accent disabled:opacity-40"
                                >
                                  <Pencil className="h-3 w-3" />
                                  <span>编辑</span>
                                </button>
                              )}

                              {canRegenerate && (
                                <button
                                  type="button"
                                  data-testid="msg-regenerate-btn"
                                  disabled={isWorking}
                                  onClick={() => void handleRegenerateTurn(msg)}
                                  className="inline-flex items-center gap-1 rounded-lg px-2 py-0.5 transition hover:bg-surface-raised hover:text-accent disabled:opacity-40"
                                >
                                  <RotateCcw className="h-3 w-3" />
                                  <span>{isUser ? '重试回复' : '重新生成'}</span>
                                </button>
                              )}

                              <button
                                type="button"
                                data-testid="msg-copy-btn"
                                onClick={() => void handleCopyMessage(msg)}
                                className="inline-flex items-center gap-1 rounded-lg px-2 py-0.5 transition hover:bg-surface-raised hover:text-accent"
                              >
                                <Copy className="h-3 w-3" />
                                <span>复制</span>
                              </button>

                              <button
                                type="button"
                                data-testid="msg-fork-btn"
                                disabled={isWorking}
                                onClick={() => void handleForkFromMessage(msg)}
                                className="inline-flex items-center gap-1 rounded-lg px-2 py-0.5 transition hover:bg-surface-raised hover:text-accent disabled:opacity-40"
                              >
                                <GitBranch className="h-3 w-3" />
                                <span>从此分支</span>
                              </button>
                            </div>
                          )}
                        </div>
                      )
                    })}

                    {/* Session-level pending approval fallback if not embedded in a message */}
                    {activeSession?.pendingApproval &&
                      activeSession.pendingApproval.status === 'pending' &&
                      !sessionHasPendingApprovalCard && (
                        <ApprovalRequestCard
                          payload={activeSession.pendingApproval}
                          busy={cardBusy}
                          onResolve={handleResolveApproval}
                        />
                      )}

                    {/* Live streaming response card with minimalist 3-section process panel */}
                    {(isGeneratingForActive || sendingTurn) && !showCrewWorkingCard && (
                      <div
                        data-testid="live-streaming-status-card"
                        className="rounded-2xl border border-accent/45 bg-surface-raised/95 p-3.5 text-xs shadow-sm"
                      >
                        <ChatProcessPanel
                          mode="live"
                          steps={liveCoordinatorSteps}
                          startedAt={activeStreamingStartedAt ?? Date.now()}
                          stepStartedAt={
                            activeStreamingStepStartedAt ?? activeStreamingStartedAt ?? Date.now()
                          }
                          currentAction={
                            activeStatusText ||
                            (activeStreamingText ? '正在撰写回复…' : '正在思考…')
                          }
                          thinkingText={activeStreamingThinking}
                          toolLogs={activeStreamingToolLogs}
                          activeTimers={activeTimers}
                          onCancelTimer={(timerId) => {
                            const { swarmBoard } = getDshBridge()
                            if (activeSession && swarmBoard?.cancelTimer) {
                              void swarmBoard.cancelTimer({ sessionId: activeSession.id, timerId }).then(upsertAgentSession)
                            }
                          }}
                          defaultExpanded
                        />
                        {strippedStreamingText ? (
                          <ChatMarkdown content={strippedStreamingText} />
                        ) : null}
                      </div>
                    )}

                    {/* Persistent Crew Workflow Live Feedback Card during multi-agent execution & timers */}
                    {showCrewWorkingCard && (
                      <div
                        data-testid="crew-working-banner"
                        className="rounded-2xl border border-accent/45 bg-surface-raised/95 p-3.5 text-xs shadow-sm"
                      >
                        <ChatProcessPanel
                          mode="live"
                          isCrewWorkflow
                          steps={crewWorkflowSteps}
                          startedAt={
                            activeSession?.workflowStartedAt ??
                            activeStreamingStartedAt ??
                            Date.now()
                          }
                          stepStartedAt={
                            activeStreamingStepStartedAt ??
                            activeSession?.workflowStartedAt ??
                            Date.now()
                          }
                          currentAction={
                            activeStatusText ||
                            workingMembers[0]?.currentTaskTitle ||
                            (activeTimers.length > 0 ? `等待计时器触发：${activeTimers[0].reason}` : '创作组协同推进中…')
                          }
                          thinkingText={
                            streamMatchesActive && streamingMemberRole === 'coordinator'
                              ? activeStreamingThinking
                              : ''
                          }
                          toolLogs={activeStreamingToolLogs}
                          activeTimers={activeTimers}
                          onCancelTimer={(timerId) => {
                            const { swarmBoard } = getDshBridge()
                            if (activeSession && swarmBoard?.cancelTimer) {
                              void swarmBoard.cancelTimer({ sessionId: activeSession.id, timerId }).then(upsertAgentSession)
                            }
                          }}
                          onOpenCrewPanel={() => {
                            setAgentHomeRightTab('crew')
                            setRightCollapsed(false)
                          }}
                          onStopAll={() => void handleStopAllWorkflow()}
                          defaultExpanded
                        />
                      </div>
                    )}
                  </>
                )}
                <div ref={chatEndRef} />
              </div>
            </div>

            {/* Bottom Novel Parametric Composer (Seamless top-to-bottom gradient, no split block!) */}
            <div
              data-testid="composer-bottom-area"
              className="shrink-0 bg-gradient-to-b from-transparent via-appbg/45 to-appbg/85 px-5 pt-2 pb-4"
            >
              <div className="relative mx-auto max-w-3xl space-y-2">
                {handoffBanner && (
                  <div className="flex items-center justify-between gap-2 rounded-xl border border-accent/40 bg-accent-soft/75 px-3 py-1.5 text-xs text-accent">
                    <span className="inline-flex items-center gap-1.5 font-medium">
                      <Wand2 className="h-3.5 w-3.5 shrink-0" />
                      {handoffBanner}
                    </span>
                    <button
                      type="button"
                      onClick={() => setHandoffBanner(null)}
                      className="rounded p-0.5 hover:bg-surface"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                )}

                {/* Collapsible "写作设置" Confirmed-Spec Strip: hidden before confirmation card is confirmed! */}
                {hasConfirmedSpec && (
                  <div className="relative flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div className="flex flex-wrap items-center gap-2">
                      {!isSpecLocked ? (
                        <button
                          ref={writingSettingsBtnRef}
                          type="button"
                          data-testid="writing-settings-trigger"
                          onClick={() => setWritingSettingsOpen((v) => !v)}
                          className={`inline-flex h-7 items-center gap-1.5 rounded-xl border px-2.5 text-xs font-medium transition ${
                            writingSettingsOpen
                              ? 'border-accent bg-accent-soft text-accent shadow-xs'
                              : 'border-border/80 bg-surface-raised/85 text-text-primary hover:border-accent/50 hover:text-accent'
                          }`}
                        >
                          <SlidersHorizontal className="h-3.5 w-3.5 text-accent" />
                          <span>写作设置</span>
                        </button>
                      ) : (
                        <button
                          type="button"
                          data-testid="unlock-spec-edit-btn"
                          onClick={() => setSpecEditModalOpen(true)}
                          className="inline-flex h-7 items-center gap-1.5 rounded-xl border border-border/80 bg-surface-raised/85 px-2.5 text-xs font-medium text-text-primary transition hover:border-accent/50 hover:text-accent"
                        >
                          <Lock className="h-3 w-3 text-accent" />
                          <span>写作设置</span>
                          <Unlock className="h-3 w-3 text-text-muted" />
                        </button>
                      )}

                      <span
                        data-testid="creation-spec-summary-bar"
                        className="inline-flex max-w-full flex-wrap items-center gap-1.5 truncate text-xs text-text-secondary"
                      >
                        <span>{currentModeConfig.label}</span>
                        <span className="text-border">·</span>
                        <span>{getSubTemplateLabel(subTemplate)}</span>
                        <span className="text-border">·</span>
                        <span>
                          {formatWordCountLabel(targetWordCount)} (
                          {formatWordCountToleranceShort(toleranceMode, tolerancePct)})
                        </span>
                        <span className="hidden text-border sm:inline">·</span>
                        <span className="hidden sm:inline">
                          {getWritingStyleLabel(writingStyle, writingStyleCustom, mode)}
                        </span>
                        <span className="hidden text-border md:inline">·</span>
                        <span className="hidden text-text-muted md:inline">
                          {getReviewModeLabel(composerReviewMode)}
                        </span>
                      </span>
                    </div>
                  </div>
                )}

                {/* Floating Collapsible "写作设置" Panel */}
                {!isSpecLocked && writingSettingsOpen && (
                  <div
                    ref={writingSettingsPopoverRef}
                    data-testid="writing-settings-popover"
                    className="absolute right-0 bottom-full left-0 z-40 mb-2 space-y-3 rounded-2xl border border-border bg-surface-raised/98 p-4 text-xs shadow-2xl backdrop-blur-md"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-semibold text-text-primary">创作参数配置</span>
                      <button
                        type="button"
                        onClick={() => setWritingSettingsOpen(false)}
                        className="inline-flex items-center gap-1 rounded-lg border border-border px-2 py-0.5 text-xs text-text-secondary hover:border-accent/50 hover:text-accent"
                      >
                        <X className="h-3 w-3" />
                        <span>收起</span>
                      </button>
                    </div>

                    {/* Row 1: Category + SubTemplate */}
                    <div className="flex flex-wrap items-center gap-2">
                      <div className="inline-flex items-center rounded-xl border border-border bg-surface p-0.5">
                        {MODE_OPTIONS.map((opt) => {
                          const Icon = opt.icon
                          const active = mode === opt.id
                          return (
                            <button
                              key={opt.id}
                              type="button"
                              onClick={() => {
                                setMode(opt.id)
                                setSubTemplate(opt.subTemplates[0].id)
                                setGenreExplicitlyChosen(true)
                                const nextStyles = getWritingStyleOptionsForMode(opt.id)
                                if (!nextStyles.some((s) => s.id === writingStyle)) {
                                  setWritingStyle('auto')
                                }
                              }}
                              className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 font-medium transition ${
                                active
                                  ? 'bg-accent text-on-accent shadow-xs'
                                  : 'text-text-secondary hover:text-text-primary'
                              }`}
                            >
                              <Icon className="h-3 w-3" />
                              <span>{opt.label}</span>
                            </button>
                          )
                        })}
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5">
                        {currentModeConfig.subTemplates.map((st) => (
                          <button
                            key={st.id}
                            type="button"
                            title={st.hint}
                            onClick={() => {
                              setSubTemplate(st.id)
                              setGenreExplicitlyChosen(true)
                            }}
                            className={`rounded-lg border px-2.5 py-1 text-xs font-medium transition ${
                              subTemplate === st.id
                                ? 'border-accent/55 bg-accent-soft text-accent'
                                : 'border-border bg-surface text-text-secondary hover:border-accent/35 hover:text-text-primary'
                            }`}
                          >
                            {st.label}
                          </button>
                        ))}
                      </div>
                    </div>

                    {/* Row 2: Target Word Count + Tolerance Rule */}
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="shrink-0 text-xs text-text-muted">目标体量：</span>
                      <div className="flex flex-wrap items-center gap-1">
                        {WORD_COUNT_PRESETS.map((preset) => (
                          <button
                            key={preset.value}
                            type="button"
                            onClick={() => {
                              setTargetWordCount(preset.value)
                              setCustomWordInput(String(preset.value))
                            }}
                            className={`rounded-md border px-2 py-0.5 text-xs font-medium transition ${
                              targetWordCount === preset.value
                                ? 'border-accent bg-accent-soft text-accent'
                                : 'border-border bg-surface text-text-secondary hover:border-accent/40'
                            }`}
                          >
                            {preset.label}
                          </button>
                        ))}
                        <div className="inline-flex items-center rounded-md border border-border bg-surface px-1.5 py-0.5">
                          <input
                            type="number"
                            min={1000}
                            step={5000}
                            aria-label="自定义目标字数"
                            value={customWordInput}
                            onChange={(e) => {
                              setCustomWordInput(e.target.value)
                              const parsed = Number(e.target.value)
                              if (Number.isFinite(parsed) && parsed >= 500) {
                                setTargetWordCount(parsed)
                              }
                            }}
                            className="w-16 bg-transparent text-right text-xs text-text-primary outline-none"
                          />
                          <span className="ml-0.5 text-xs text-text-muted">字</span>
                        </div>
                      </div>

                      <select
                        aria-label="目标体量浮动范围"
                        data-testid="word-tolerance-select"
                        value={toleranceMode}
                        onChange={(e) =>
                          setToleranceMode(e.target.value as WordCountToleranceMode)
                        }
                        className="h-7 rounded-lg border border-border bg-surface px-2 text-xs text-text-primary outline-none focus:border-accent"
                      >
                        {WORD_COUNT_TOLERANCE_OPTIONS.map((opt) => (
                          <option key={opt.id} value={opt.id}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                      {toleranceMode === 'pm-custom' && (
                        <div className="inline-flex h-7 items-center rounded-lg border border-border bg-surface px-2">
                          <span className="text-xs text-text-muted">±</span>
                          <input
                            type="number"
                            min={1}
                            max={200}
                            aria-label="自定义上下浮动百分比"
                            value={tolerancePct}
                            onChange={(e) => {
                              const n = Number(e.target.value)
                              if (Number.isFinite(n) && n >= 1) {
                                setTolerancePct(Math.min(200, Math.round(n)))
                              }
                            }}
                            className="w-10 bg-transparent text-right text-xs text-text-primary outline-none"
                          />
                          <span className="ml-0.5 text-xs text-text-muted">%</span>
                        </div>
                      )}
                    </div>

                    {/* Row 3: Writing Style + Review Mode */}
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex min-w-[240px] flex-1 items-center gap-2">
                        <span className="shrink-0 text-xs text-text-muted">文风：</span>
                        <select
                          aria-label="选择创作文风"
                          data-testid="writing-style-select"
                          value={writingStyle}
                          onChange={(e) => setWritingStyle(e.target.value)}
                          className="h-8 min-w-[180px] flex-1 rounded-xl border border-border bg-surface px-2.5 text-xs font-medium text-text-primary outline-none focus:border-accent"
                        >
                          {styleOptions.map((st) => (
                            <option key={st.id} value={st.id}>
                              {st.label} — {st.hint}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div className="flex items-center gap-1.5">
                        <span
                          className="text-xs text-text-muted"
                          title="仅作为预选偏好随企划提交，待总管给出方案并由你确认后才执行"
                        >
                          审查：
                        </span>
                        <div className="inline-flex items-center rounded-lg border border-border bg-surface p-0.5">
                          {REVIEW_MODE_OPTIONS.map((r) => (
                            <button
                              key={r.id}
                              type="button"
                              onClick={() => setComposerReviewMode(r.id)}
                              className={`rounded-md px-2 py-0.5 text-xs font-medium transition ${
                                composerReviewMode === r.id
                                  ? 'bg-accent text-on-accent'
                                  : 'text-text-secondary hover:text-text-primary'
                              }`}
                            >
                              {r.label}
                            </button>
                          ))}
                        </div>
                        {composerReviewMode === 'advanced' && (
                          <span
                            data-testid="advanced-review-warn"
                            title="该模式下消耗较高"
                            onMouseEnter={() => setAdvWarnHovered(true)}
                            onMouseLeave={() => setAdvWarnHovered(false)}
                            className="relative inline-flex cursor-help items-center text-amber-500"
                          >
                            <AlertTriangle className="h-4 w-4" />
                            {advWarnHovered && (
                              <span
                                data-testid="advanced-review-tooltip"
                                role="tooltip"
                                className="pointer-events-none absolute bottom-full right-0 z-[95] mb-1.5 whitespace-nowrap rounded-lg bg-[#24262e] px-2.5 py-1 text-xs font-medium text-white shadow-lg"
                              >
                                该模式下消耗较高
                              </span>
                            )}
                          </span>
                        )}
                      </div>
                    </div>

                    {/* Row 3.5: World/Outline Review Policy & Prose Review Timing */}
                    <div className="grid grid-cols-1 gap-2 rounded-xl border border-border/60 bg-surface/65 p-2 sm:grid-cols-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="shrink-0 text-xs text-text-muted">大纲/世界观：</span>
                        {WORLD_OUTLINE_REVIEW_POLICY_OPTIONS.map((opt) => (
                          <button
                            key={opt.id}
                            type="button"
                            title={opt.hint}
                            data-testid={`composer-wo-review-${opt.id}`}
                            onClick={() => {
                              setComposerWoReviewPolicy(opt.id)
                              setWorldOutlineReviewPolicy(opt.id)
                            }}
                            className={`rounded-lg border px-2 py-0.5 text-xs font-medium transition ${
                              composerWoReviewPolicy === opt.id
                                ? 'border-accent bg-accent text-on-accent'
                                : 'border-border bg-surface text-text-secondary hover:border-accent/40 hover:text-text-primary'
                            }`}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="shrink-0 text-xs text-text-muted">正文审查：</span>
                        {PROSE_REVIEW_TIMING_OPTIONS.map((opt) => (
                          <button
                            key={opt.id}
                            type="button"
                            title={opt.hint}
                            data-testid={`composer-prose-timing-${opt.id}`}
                            onClick={() => {
                              setComposerProseTiming(opt.id)
                              setProseReviewTiming(opt.id)
                            }}
                            className={`rounded-lg border px-2 py-0.5 text-xs font-medium transition ${
                              composerProseTiming === opt.id
                                ? 'border-accent bg-accent text-on-accent'
                                : 'border-border bg-surface text-text-secondary hover:border-accent/40 hover:text-text-primary'
                            }`}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                    </div>

                    {writingStyle === 'custom' && (
                      <input
                        type="text"
                        data-testid="custom-writing-style-input"
                        value={writingStyleCustom}
                        onChange={(e) => setWritingStyleCustom(e.target.value)}
                        placeholder="输入自定义文风描述（若留空，写作前 Agent 将向你二次确认，未回复则由作者自主决定）"
                        className="h-8 w-full rounded-xl border border-accent/45 bg-surface px-3 text-xs text-text-primary outline-none focus:border-accent"
                      />
                    )}

                    {/* Row 4: Delivery Batch + Chapter Word Allocation (two mutually exclusive options) */}
                    <div className="grid grid-cols-1 gap-2.5 border-t border-border/50 pt-2.5 sm:grid-cols-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="shrink-0 text-xs text-text-muted">交付验收：</span>
                        {DELIVERY_BATCH_OPTIONS.map((opt) => (
                          <button
                            key={opt.id}
                            type="button"
                            data-testid={`writing-batch-${opt.id}`}
                            onClick={() => setDeliveryBatchMode(opt.id)}
                            className={`rounded-lg border px-2.5 py-1 text-xs font-medium transition ${
                              deliveryBatchMode === opt.id
                                ? 'border-accent bg-accent text-on-accent'
                                : 'border-border bg-surface text-text-secondary hover:border-accent/40'
                            }`}
                          >
                            {opt.label}
                          </button>
                        ))}
                        {deliveryBatchMode === 'custom-chapters' && (
                          <div className="inline-flex items-center gap-1 rounded-lg border border-border bg-surface px-2 py-0.5">
                            <span className="text-text-muted">先写</span>
                            <input
                              type="number"
                              min={1}
                              max={100}
                              value={deliveryChapterCount}
                              onChange={(e) => {
                                const n = Number(e.target.value)
                                if (Number.isFinite(n) && n >= 1) {
                                  setDeliveryChapterCount(Math.min(100, Math.round(n)))
                                }
                              }}
                              className="w-10 bg-transparent text-right text-xs text-text-primary outline-none"
                            />
                            <span className="text-text-muted">章</span>
                          </div>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="shrink-0 text-xs text-text-muted">篇幅分配：</span>
                        <select
                          aria-label="章节字数分配模式"
                          data-testid="writing-chapter-alloc-select"
                          value={chapterAllocationMode}
                          onChange={(e) =>
                            setChapterAllocationMode(e.target.value as ChapterAllocationMode)
                          }
                          className="h-7 min-w-[140px] flex-1 rounded-lg border border-border bg-surface px-2 text-xs text-text-primary outline-none focus:border-accent"
                        >
                          {CHAPTER_ALLOCATION_OPTIONS.map((opt) => (
                            <option key={opt.id} value={opt.id}>
                              {opt.label}
                            </option>
                          ))}
                        </select>
                        {chapterAllocationMode === 'by-chapter-count' && (
                          <div className="inline-flex h-7 items-center gap-1 rounded-lg border border-border bg-surface px-2">
                            <input
                              type="number"
                              min={1}
                              max={2000}
                              value={plannedChapterCount}
                              onChange={(e) => {
                                const n = Number(e.target.value)
                                if (Number.isFinite(n) && n >= 1) {
                                  setPlannedChapterCount(Math.min(2000, Math.round(n)))
                                }
                              }}
                              className="w-12 bg-transparent text-right text-xs text-text-primary outline-none"
                            />
                            <span className="text-text-muted">章</span>
                          </div>
                        )}
                        {chapterAllocationMode === 'by-words-per-chapter' && (
                          <div className="inline-flex h-7 items-center gap-1 rounded-lg border border-border bg-surface px-2">
                            <input
                              type="number"
                              min={300}
                              max={50000}
                              step={500}
                              value={wordsPerChapter}
                              onChange={(e) => {
                                const n = Number(e.target.value)
                                if (Number.isFinite(n) && n >= 300) {
                                  setWordsPerChapter(Math.min(50000, Math.round(n)))
                                }
                              }}
                              className="w-16 bg-transparent text-right text-xs text-text-primary outline-none"
                            />
                            <span className="text-text-muted">字/章</span>
                          </div>
                        )}
                        {chapterAllocationMode !== 'auto' && (
                          <span className="text-[0.72rem] text-accent">
                            {
                              computeChapterAllocationSummary({
                                targetWordCount,
                                chapterAllocationMode,
                                plannedChapterCount,
                                wordsPerChapter
                              }).label
                            }
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                )}

                {/* Unified Attachments Strip (Files + Images) above Composer */}
                {(attachedBatchItems.length > 0 || attachedImages.length > 0) && (
                  <div
                    data-testid="composer-attachments-bar"
                    className="flex flex-wrap items-center gap-2 rounded-xl border border-accent/35 bg-accent-soft/35 p-2 text-xs"
                  >
                    {attachedBatchItems.map((item) => (
                      <div
                        key={item.id}
                        className="inline-flex items-center gap-1.5 rounded-xl border border-border bg-surface-raised px-2.5 py-1.5 text-xs text-text-primary shadow-xs"
                      >
                        <FileText className="h-3.5 w-3.5 shrink-0 text-accent" />
                        <span className="max-w-[150px] truncate font-medium">{item.fileName}</span>
                        <span className="text-[0.7rem] text-text-muted">
                          {item.isZipArchive ? 'ZIP' : `${item.charCount}字`}
                        </span>
                        <button
                          type="button"
                          title="移除附件"
                          onClick={() =>
                            setAttachedBatchItems((prev) => prev.filter((x) => x.id !== item.id))
                          }
                          className="rounded-full p-0.5 text-text-muted hover:text-danger"
                        >
                          <X className="h-3 w-3" />
                        </button>
                      </div>
                    ))}
                    {attachedImages.map((img) => (
                      <div
                        key={img.id}
                        className="group/thumb relative flex items-center gap-1.5 rounded-xl border border-border bg-surface-raised p-1 pr-6 shadow-xs"
                      >
                        {img.previewDataUrl ? (
                          <img
                            src={img.previewDataUrl}
                            alt={img.name}
                            onClick={() => void handleOpenImageLightbox(img)}
                            className="h-10 w-10 cursor-pointer rounded-lg object-cover"
                          />
                        ) : (
                          <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-surface text-[0.65rem] text-text-muted">
                            IMG
                          </div>
                        )}
                        <div className="max-w-[110px]">
                          <div className="truncate text-[0.75rem] font-medium text-text-primary">
                            {img.name}
                          </div>
                          <div className="text-[0.68rem] text-text-muted">
                            {img.width && img.height ? `${img.width}×${img.height}` : `${Math.max(1, Math.round(img.bytes / 1024))} KB`}
                          </div>
                        </div>
                        <button
                          type="button"
                          title="移除图片"
                          onClick={() =>
                            setAttachedImages((prev) => prev.filter((x) => x.id !== img.id))
                          }
                          className="absolute top-1 right-1 rounded-full p-0.5 text-text-muted hover:bg-surface hover:text-danger"
                        >
                          <X className="h-3 w-3" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}

                {/* Quote Reply Banner */}
                {replyingTo && (
                  <div
                    data-testid="composer-quote-banner"
                    className="flex items-start justify-between gap-2 rounded-xl border border-accent/40 bg-accent-soft/75 px-3 py-1.5 text-xs text-text-primary"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5 font-semibold text-accent">
                        <Reply className="h-3.5 w-3.5 shrink-0" />
                        <span>引用{replyingTo.role === 'user' ? '我的消息' : '总管回复'}</span>
                      </div>
                      <div className="mt-0.5 truncate text-text-secondary">{replyingTo.excerpt}</div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setReplyingTo(null)}
                      className="rounded p-0.5 text-text-muted hover:bg-surface hover:text-text-primary"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                )}

                {/* Queued Messages Strip during Long Workflows */}
                {queuedMessages.length > 0 && (
                  <div
                    data-testid="composer-queue-strip"
                    className="space-y-1.5 rounded-xl border border-accent/35 bg-surface-raised/95 p-2 text-xs shadow-xs"
                  >
                    <div className="flex items-center justify-between text-[0.72rem] font-semibold text-accent">
                      <span>待发送队列（{queuedMessages.length} 条 · 当前任务完成后按序自动注入）</span>
                    </div>
                    <div className="space-y-1">
                      {queuedMessages.map((qm, idx) => (
                        <div
                          key={qm.id}
                          className="flex items-center justify-between gap-2 rounded-lg border border-border/70 bg-surface px-2.5 py-1.5"
                        >
                          {editingQueueId === qm.id ? (
                            <div className="flex min-w-0 flex-1 items-center gap-1.5">
                              <input
                                type="text"
                                value={editingQueueDraft}
                                onChange={(e) => setEditingQueueDraft(e.target.value)}
                                onKeyDown={(e) => {
                                  if (e.nativeEvent.isComposing || e.keyCode === 229) return
                                  if (e.key === 'Enter') {
                                    e.preventDefault()
                                    const { swarmBoard } = getDshBridge()
                                    if (activeSession && swarmBoard?.updateQueuedMessage && editingQueueDraft.trim()) {
                                      void swarmBoard
                                        .updateQueuedMessage({
                                          sessionId: activeSession.id,
                                          queueId: qm.id,
                                          newContent: editingQueueDraft
                                        })
                                        .then((s) => {
                                          upsertAgentSession(s)
                                          setEditingQueueId(null)
                                        })
                                    }
                                  }
                                }}
                                className="h-7 min-w-0 flex-1 rounded border border-accent/50 bg-surface-raised px-2 text-xs text-text-primary outline-none"
                              />
                              <button
                                type="button"
                                onClick={() => {
                                  const { swarmBoard } = getDshBridge()
                                  if (activeSession && swarmBoard?.updateQueuedMessage && editingQueueDraft.trim()) {
                                    void swarmBoard
                                      .updateQueuedMessage({
                                        sessionId: activeSession.id,
                                        queueId: qm.id,
                                        newContent: editingQueueDraft
                                      })
                                      .then((s) => {
                                        upsertAgentSession(s)
                                        setEditingQueueId(null)
                                      })
                                  }
                                }}
                                className="rounded bg-accent px-2 py-0.5 text-[0.7rem] text-on-accent"
                              >
                                保存
                              </button>
                            </div>
                          ) : (
                            <span className="min-w-0 flex-1 truncate text-text-primary" title={qm.content}>
                              #{idx + 1} {qm.content}
                            </span>
                          )}
                          <div className="flex shrink-0 items-center gap-1">
                            {idx > 0 && (
                              <button
                                type="button"
                                title="置顶"
                                onClick={() => {
                                  const { swarmBoard } = getDshBridge()
                                  if (activeSession && swarmBoard?.promoteQueuedMessage) {
                                    void swarmBoard
                                      .promoteQueuedMessage({ sessionId: activeSession.id, queueId: qm.id })
                                      .then(upsertAgentSession)
                                  }
                                }}
                                className="rounded p-1 text-text-muted hover:bg-surface-raised hover:text-accent"
                              >
                                <ArrowUpToLine className="h-3 w-3" />
                              </button>
                            )}
                            <button
                              type="button"
                              title="转为立即插话引导"
                              onClick={() => {
                                const { swarmBoard } = getDshBridge()
                                if (activeSession && swarmBoard?.removeQueuedMessage && swarmBoard?.steer) {
                                  void swarmBoard
                                    .removeQueuedMessage({ sessionId: activeSession.id, queueId: qm.id })
                                    .then(() =>
                                      swarmBoard.steer!({
                                        sessionId: activeSession.id,
                                        content: qm.content,
                                        imageAttachments: qm.imageAttachments,
                                        quote: qm.quote,
                                        webSearchEnabled
                                      })
                                    )
                                    .then(upsertAgentSession)
                                }
                              }}
                              className="rounded border border-accent/35 px-1.5 py-0.5 text-[0.7rem] font-medium text-accent hover:bg-accent hover:text-on-accent"
                            >
                              立即引导
                            </button>
                            <button
                              type="button"
                              title="编辑"
                              onClick={() => {
                                setEditingQueueId(qm.id)
                                setEditingQueueDraft(qm.content)
                              }}
                              className="rounded p-1 text-text-muted hover:bg-surface-raised hover:text-accent"
                            >
                              <Pencil className="h-3 w-3" />
                            </button>
                            <button
                              type="button"
                              title="撤回"
                              onClick={() => {
                                const { swarmBoard } = getDshBridge()
                                if (activeSession && swarmBoard?.removeQueuedMessage) {
                                  void swarmBoard
                                    .removeQueuedMessage({ sessionId: activeSession.id, queueId: qm.id })
                                    .then(upsertAgentSession)
                                }
                              }}
                              className="rounded p-1 text-text-muted hover:bg-surface-raised hover:text-danger"
                            >
                              <X className="h-3 w-3" />
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Slash Command Suggestion (/compact) */}
                {/^\/(?:c(?:o(?:m(?:p(?:a(?:c(?:t)?)?)?)?)?)?)?$/i.test(draft.trim()) && (
                  <div className="mb-1.5 flex items-center justify-between gap-2 rounded-xl border border-accent/35 bg-surface-raised/95 px-3 py-1.5 text-xs shadow-sm">
                    <button
                      type="button"
                      data-testid="slash-compact-suggestion"
                      onClick={() => {
                        setDraft('/compact ')
                        composerTextareaRef.current?.focus()
                      }}
                      className="flex flex-1 items-center gap-2 text-left hover:text-accent"
                    >
                      <span className="rounded bg-accent-soft px-1.5 py-0.5 font-mono text-[0.72rem] font-semibold text-accent">
                        /compact
                      </span>
                      <span className="text-text-secondary">
                        手动压缩当前对话与活跃协作者上下文记忆（可接 `@角色` 或要重点保留的内容）
                      </span>
                    </button>
                  </div>
                )}

                {/* Main Composer Box */}
                <div
                  onDragOver={(e) => {
                    if (Array.from(e.dataTransfer?.types ?? []).includes('Files')) {
                      e.preventDefault()
                      setIsDraggingImage(true)
                    }
                  }}
                  onDragLeave={() => setIsDraggingImage(false)}
                  onDrop={(e) => void handleComposerDrop(e)}
                  className={`relative rounded-2xl border bg-surface-raised/95 p-2.5 shadow-lg transition focus-within:border-accent ${
                    isDraggingImage ? 'border-accent ring-2 ring-accent/25' : 'border-border/80'
                  }`}
                >
                  <button
                    type="button"
                    title="放大输入框"
                    onClick={() => setExpandedComposerOpen(true)}
                    className="absolute top-2 right-2 z-10 rounded-lg border border-border/70 bg-surface p-1 text-text-secondary opacity-75 transition hover:border-accent/50 hover:text-accent hover:opacity-100"
                  >
                    <Maximize2 className="h-3.5 w-3.5" />
                  </button>

                  <textarea
                    ref={composerTextareaRef}
                    data-testid="composer-textarea"
                    rows={3}
                    value={draft}
                    onPaste={(e) => void handleComposerPaste(e)}
                    onChange={(e) => {
                      const val = e.target.value
                      if (placeholderPrompt && val.length > 0) {
                        setPlaceholderPrompt(null)
                      }
                      setDraft(val)
                    }}
                    onKeyDown={(e) => {
                      const res = resolveComposerEnterAction({
                        event: {
                          key: e.key,
                          shiftKey: e.shiftKey,
                          ctrlKey: e.ctrlKey,
                          metaKey: e.metaKey,
                          altKey: e.altKey,
                          isComposing: e.nativeEvent.isComposing,
                          keyCode: e.keyCode
                        },
                        isBusy: isWorking,
                        defaultBusyMode: busySendMode
                      })
                      if (res.type === 'send') {
                        e.preventDefault()
                        void handleSendCoordinatorTurn(
                          undefined,
                          undefined,
                          res.effectiveBusyMode === 'normal'
                            ? undefined
                            : { busyModeOverride: res.effectiveBusyMode }
                        )
                      }
                    }}
                    placeholder={
                      placeholderPrompt ||
                      (isWorking
                        ? `创作流运行中… 输入并按 Enter 将${busySendMode === 'queue' ? '排队等待' : '立即插话引导'}（Ctrl+Enter 按${busySendMode === 'queue' ? '立即引导' : '排队'}发送，Shift+Enter 换行）`
                        : '描述你的故事灵感、题材卖点、想创作的章节，或粘贴/拖入图片素材…（Enter 发送，Shift+Enter 换行）')
                    }
                    className="w-full resize-none bg-transparent pr-8 text-sm leading-relaxed text-text-primary placeholder:text-text-muted/70 outline-none"
                  />

                  <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        data-testid="composer-upload-attachment-btn"
                        aria-label="上传图片或素材文件"
                        title="上传图片、ZIP 作品包或参考文档（支持 Ctrl+V 贴图或直接拖拽文件）"
                        onClick={() => void handlePickAttachments()}
                        className="inline-flex h-8 w-8 items-center justify-center rounded-xl border border-border bg-surface text-accent transition hover:border-accent/55 hover:bg-surface-raised"
                      >
                        <Paperclip className="h-4 w-4" />
                      </button>

                      <button
                        type="button"
                        role="switch"
                        aria-checked={webSearchEnabled}
                        data-testid="composer-web-search-toggle"
                        title={
                          webSearchEnabled
                            ? '已开启联网查资料（仅只读检索公开网页，点击关闭）'
                            : '点击开启联网查资料（支持 Tavily/Serper/Bocha 或免 Key 公开搜索）'
                        }
                        onClick={() => void handleToggleWebSearch()}
                        className={`inline-flex h-8 items-center gap-1.5 rounded-xl border px-2.5 text-xs font-medium transition ${
                          webSearchEnabled
                            ? 'border-accent/60 bg-accent-soft text-accent shadow-xs'
                            : 'border-border bg-surface text-text-secondary hover:border-accent/45 hover:text-text-primary'
                        }`}
                      >
                        <Globe className="h-3.5 w-3.5" />
                        <span>{t('home.webSearch')}</span>
                      </button>

                      <PermissionScopeBar
                        policy={activePolicy}
                        projects={projects}
                        onChangePolicy={handlePermissionChange}
                        disabled={false}
                      />
                    </div>

                    <div className="flex flex-1 flex-wrap items-center justify-end gap-2">
                      <ContextRingIndicator
                        telemetry={liveTelemetry ?? activeSession?.telemetry ?? null}
                        selection={agentSelection}
                      />

                      <div className="shrink-0">
                        <AgentSelectorBar
                          value={agentSelection}
                          onChange={handleAgentSelectionChange}
                          compact
                          hideBackend
                          onlyReady
                        />
                      </div>

                      {!isWorking && activeSession?.pausedWorkflow?.status === 'paused' && (
                        <button
                          type="button"
                          data-testid="composer-resume-btn"
                          disabled={cardBusy}
                          onClick={() =>
                            void handleResumePausedWorkflow({
                              pausedId: activeSession.pausedWorkflow!.id,
                              action: 'resume'
                            })
                          }
                          className="inline-flex h-8 items-center gap-1 rounded-xl border border-amber-500/45 bg-amber-500/15 px-3 text-xs font-semibold text-amber-700 hover:bg-amber-500/25 disabled:opacity-45 dark:text-amber-200"
                        >
                          <Play className="h-3 w-3" />
                          <span>继续工作流</span>
                        </button>
                      )}

                      {isWorking && (
                        <button
                          type="button"
                          data-testid="composer-stop-btn"
                          onClick={() => void handleStopAllWorkflow()}
                          className="inline-flex h-8 items-center gap-1 rounded-xl bg-danger px-3 text-xs font-semibold text-white hover:opacity-95"
                        >
                          <Square className="h-3 w-3" />
                          <span>{t('home.stop')}</span>
                        </button>
                      )}

                      <button
                        type="button"
                        data-testid="composer-send-btn"
                        disabled={
                          !draft.trim() &&
                          !placeholderPrompt &&
                          attachedBatchItems.length === 0 &&
                          attachedImages.length === 0
                        }
                        onClick={() => void handleSendCoordinatorTurn()}
                        className="inline-flex h-8 items-center gap-1.5 rounded-xl bg-gradient-to-r from-[#7855DA] to-[#684BD2] px-4 text-xs font-semibold text-white shadow-sm transition hover:opacity-95 disabled:opacity-45"
                      >
                        <Send className="h-3.5 w-3.5" />
                        <span>{t('home.send')}</span>
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </Panel>

        {/* RIGHT PANE: Tabbed 创作组成员 | 工程编辑器 */}
        {!rightCollapsed && (
          <>
            <PanelResizeHandle
              data-testid="agent-home-resize-handle"
              className="w-1.5 cursor-col-resize bg-border/35 transition hover:bg-accent/40"
            />
            <Panel
              id="wb-agent-right"
              order={2}
              defaultSize={42}
              minSize={26}
              maxSize={58}
            >
              <aside
                ref={rightPaneRef}
                data-testid="agent-home-right-pane"
                data-narrow={isRightNarrow ? 'true' : 'false'}
                className="flex h-full min-w-0 flex-col overflow-hidden border-l border-border bg-surface/90"
              >
                {/* Right Pane Top Tabs + Inside Collapse Toggle */}
                <div className="flex shrink-0 items-center justify-between gap-1.5 border-b border-border/75 bg-surface-raised/90 px-2.5 py-2">
                  <div className="grid min-w-0 flex-1 grid-cols-2 gap-1 rounded-xl border border-border bg-surface p-0.5 text-xs">
                    <button
                      type="button"
                      onClick={() => setAgentHomeRightTab('crew')}
                      title={t('home.tab.crew')}
                      className={`inline-flex min-w-0 items-center justify-center gap-1 overflow-hidden whitespace-nowrap rounded-lg px-1.5 py-1.5 font-semibold transition ${
                        agentHomeRightTab === 'crew'
                          ? 'bg-accent text-on-accent shadow-xs'
                          : 'text-text-secondary hover:text-text-primary'
                      }`}
                    >
                      <Users className="h-3.5 w-3.5 shrink-0" />
                      <span className="truncate">{t('home.tab.crew')}</span>
                      {workingMembers.length > 0 && (
                        <span
                          className={`shrink-0 rounded-full px-1.5 py-0.5 text-[0.72rem] ${
                            agentHomeRightTab === 'crew'
                              ? 'bg-white/25 text-white'
                              : 'bg-accent-soft text-accent'
                          }`}
                        >
                          {workingMembers.length}
                        </span>
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => setAgentHomeRightTab('editor')}
                      title={activeProject ? `${t('home.tab.editor')} · ${activeProject.title}` : t('home.tab.editor')}
                      className={`inline-flex min-w-0 items-center justify-center gap-1 overflow-hidden whitespace-nowrap rounded-lg px-1.5 py-1.5 font-semibold transition ${
                        agentHomeRightTab === 'editor'
                          ? 'bg-accent text-on-accent shadow-xs'
                          : 'text-text-secondary hover:text-text-primary'
                      }`}
                    >
                      <BookOpen className="h-3.5 w-3.5 shrink-0" />
                      <span className="truncate">{t('home.tab.editor')}</span>
                      {activeProject && !isRightNarrow && (
                        <span
                          className={`max-w-[78px] shrink-0 truncate rounded px-1 text-[0.72rem] ${
                            agentHomeRightTab === 'editor'
                              ? 'bg-white/20 text-white'
                              : 'bg-accent-soft text-accent'
                          }`}
                        >
                          {activeProject.title}
                        </span>
                      )}
                    </button>
                  </div>
                  <button
                    type="button"
                    data-testid="toggle-right-sidebar-btn"
                    aria-label="收起右侧面板"
                    title="收起侧栏"
                    onClick={() => setRightCollapsed(true)}
                    className={`inline-flex h-8 shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-xl border border-border/80 bg-surface text-xs font-medium text-text-secondary transition hover:border-accent/50 hover:text-accent ${
                      isRightNarrow ? 'w-8 px-0' : 'px-2'
                    }`}
                  >
                    <PanelRightClose className="h-3.5 w-3.5 shrink-0" />
                    {!isRightNarrow && <span>收起</span>}
                  </button>
                </div>

                {/* Tab 1: Crew Swarm Panel */}
                {agentHomeRightTab === 'crew' && (
                  <div className="min-h-0 flex-1 overflow-hidden">
                    <CrewSwarmPanel
                      session={activeSession}
                      onSendToMember={stableSendToMember}
                      onSwitchMemberModel={stableSwitchMemberModel}
                      onInterruptMember={stableInterruptMember}
                      onResumePausedWorkflow={stableResumePausedWorkflow}
                      onRetryFailedMember={stableRetryFailedMember}
                    />
                  </div>
                )}

                {/* Tab 2: Embedded Project Editor + Collapsible Asset Strip */}
                {agentHomeRightTab === 'editor' && (
                  <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
                    {/* Embedded Editor Action Strip */}
                    <div className="flex shrink-0 flex-wrap items-center justify-between gap-1.5 border-b border-border/70 bg-surface px-2.5 py-1.5 text-xs">
                      <div className="flex min-w-0 flex-1 items-center gap-1.5">
                        <button
                          type="button"
                          title={editorAssetsOpen ? '收起资产目录' : '展开资产目录'}
                          onClick={() => setEditorAssetsOpen((v) => !v)}
                          className={`inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border px-2 font-medium transition ${
                            editorAssetsOpen
                              ? 'border-accent/45 bg-accent-soft/70 text-accent'
                              : 'border-border bg-surface-raised text-text-secondary hover:text-text-primary'
                          }`}
                        >
                          <PanelLeft className="h-3.5 w-3.5 shrink-0" />
                          <span>目录</span>
                        </button>

                        <select
                          aria-label="切换右侧工程作品"
                          value={activeProject?.rootPath ?? ''}
                          onChange={(e) => {
                            if (e.target.value) {
                              void loadProjectIntoRightEditor(e.target.value)
                            }
                          }}
                          className="h-7 min-w-[92px] max-w-[180px] flex-1 rounded-lg border border-border bg-surface-raised px-2 text-xs font-medium text-text-primary outline-none focus:border-accent"
                        >
                          <option value="">选择作品工程...</option>
                          {projects.map((p) => (
                            <option key={p.id} value={p.rootPath}>
                              {p.title}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div className="flex shrink-0 flex-wrap items-center gap-1">
                        <button
                          type="button"
                          disabled={!activeProject || activeFileUnresolvedAnns.length === 0}
                          title="回传主控按批注修改"
                          onClick={handleHandoffEmbeddedAnnotations}
                          className="inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-accent/45 bg-accent-soft/75 px-2 text-xs font-semibold text-accent transition hover:bg-accent hover:text-on-accent disabled:opacity-45"
                        >
                          <MessageSquareText className="h-3 w-3 shrink-0" />
                          <span>
                            {isRightNarrow ? '批注修改' : '回传主控按批注修改'}
                            {activeFileUnresolvedAnns.length > 0
                              ? ` (${activeFileUnresolvedAnns.length})`
                              : ''}
                          </span>
                        </button>
                        {activeProject && (
                          <button
                            type="button"
                            title="全屏打开工作台"
                            onClick={() =>
                              void openFullWorkbench(
                                activeProject.rootPath,
                                activeTabRelPath ?? undefined
                              )
                            }
                            className="inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg bg-gradient-to-r from-[#7855DA] to-[#684BD2] px-2 text-xs font-semibold text-white shadow-xs hover:opacity-95"
                          >
                            <Maximize2 className="h-3 w-3 shrink-0" />
                            <span>{isRightNarrow ? '全屏' : '全屏打开工作台'}</span>
                          </button>
                        )}
                      </div>
                    </div>

                    {/* Embedded AssetCategoryPanel + OfficeEditor */}
                    {!activeProject ? (
                      <div
                        data-testid={
                          isCreatingInSession
                            ? 'embedded-editor-creating-state'
                            : 'embedded-editor-idle-state'
                        }
                        className="flex flex-1 flex-col items-center justify-center p-8 text-center"
                      >
                        <BookOpen
                          className={`mb-3 h-9 w-9 text-accent/55 ${
                            isCreatingInSession ? 'animate-pulse text-accent' : ''
                          }`}
                        />
                        <div className="text-sm font-semibold text-text-primary">
                          {isCreatingInSession
                            ? t('home.editor.emptyCreating.title')
                            : t('home.editor.emptyIdle.title')}
                        </div>
                        <p className="mt-1 max-w-xs text-xs text-text-muted">
                          {isCreatingInSession
                            ? t('home.editor.emptyCreating.desc')
                            : t('home.editor.emptyIdle.desc')}
                        </p>
                      </div>
                    ) : isRightOverlayAssets ? (
                      <div
                        data-testid="embedded-editor-overlay-layout"
                        className="relative flex min-h-0 flex-1 overflow-hidden"
                      >
                        <div className="h-full min-w-0 flex-1 overflow-hidden">
                          <OfficeEditor
                            onSaveFile={handleEmbeddedSave}
                            onToggleLock={handleEmbeddedToggleLock}
                            agentEditingLock={embeddedAgentLock}
                            onQuickAIAction={(actionLabel, selectedText) => {
                              setDraft(
                                `请针对作品《${activeProject.title}》的 \`${activeTabRelPath}\` 中以下选中段落执行「${actionLabel}」：\n\n“${selectedText}”`
                              )
                              toast.info('已将选中片段修订指令填入主控输入框')
                            }}
                            onCreateAnnotation={handleEmbeddedCreateAnnotation}
                            onAcceptProposal={handleEmbeddedAcceptProposal}
                            onRejectProposal={() => setPendingProposal(null)}
                            onCreateOutlineFromWorld={(rel) =>
                              setDraft(
                                `请基于《${activeProject.title}》的世界观 \`${rel}\` 拟定故事大纲方案。`
                              )
                            }
                            onCreateProseFromOutline={(rel) =>
                              setDraft(
                                `请基于《${activeProject.title}》的大纲 \`${rel}\` 撰写本章正文。`
                              )
                            }
                            focusMode={false}
                            onToggleFocusMode={() =>
                              void openFullWorkbench(
                                activeProject.rootPath,
                                activeTabRelPath ?? undefined
                              )
                            }
                          />
                        </div>
                        {editorAssetsOpen && (
                          <>
                            <div
                              onClick={() => setEditorAssetsOpen(false)}
                              className="absolute inset-0 z-20 bg-black/20"
                            />
                            <div
                              data-testid="embedded-assets-drawer"
                              className="absolute inset-y-0 left-0 z-30 w-[min(250px,84%)] border-r border-border bg-surface shadow-2xl"
                            >
                              <AssetCategoryPanel
                                assets={assets}
                                activeTabRelPath={activeTabRelPath}
                                onOpenFile={async (rel, display) => {
                                  await openFileInEmbeddedEditor(activeProject.rootPath, rel, display)
                                  setEditorAssetsOpen(false)
                                }}
                                onCreateOutlineFromWorld={(worldRel) => {
                                  setDraft(
                                    `请基于《${activeProject.title}》的世界观文件 \`${worldRel || '设定'}\` 拟定核心故事大纲方案，待我确认后写入工程。`
                                  )
                                  setEditorAssetsOpen(false)
                                  toast.info('已将大纲生成请求预填至主控对话框')
                                }}
                                onCreateProseFromOutline={(outlineRel) => {
                                  setDraft(
                                    `请基于《${activeProject.title}》的大纲文件 \`${outlineRel || '大纲'}\` 撰写本章正文，请先给出大纲对齐要点与方案确认。`
                                  )
                                  setEditorAssetsOpen(false)
                                  toast.info('已将正文生成请求预填至主控对话框')
                                }}
                                onExportAssets={handleEmbeddedExportAssets}
                                onOpenNewFileModal={() => {
                                  setEditorAssetsOpen(false)
                                  void openFullWorkbench(
                                    activeProject.rootPath,
                                    activeTabRelPath ?? undefined
                                  )
                                }}
                                onOpenStoryBoard={() => {
                                  setEditorAssetsOpen(false)
                                  setStoryBoardOpen(true)
                                }}
                              />
                            </div>
                          </>
                        )}
                      </div>
                    ) : (
                      <div className="flex min-h-0 flex-1 overflow-hidden">
                        <PanelGroup
                          key={editorAssetsOpen ? 'emb-split-open' : 'emb-split-closed'}
                          id="emb-editor-horizontal"
                          direction="horizontal"
                          className="h-full w-full"
                        >
                          {editorAssetsOpen && (
                            <>
                              <Panel id="emb-assets" order={1} defaultSize={32} minSize={20} maxSize={50}>
                                <div className="h-full min-w-0 border-r border-border">
                                  <AssetCategoryPanel
                                    assets={assets}
                                    activeTabRelPath={activeTabRelPath}
                                    onOpenFile={(rel, display) =>
                                      openFileInEmbeddedEditor(activeProject.rootPath, rel, display)
                                    }
                                    onCreateOutlineFromWorld={(worldRel) => {
                                      setDraft(
                                        `请基于《${activeProject.title}》的世界观文件 \`${worldRel || '设定'}\` 拟定核心故事大纲方案，待我确认后写入工程。`
                                      )
                                      toast.info('已将大纲生成请求预填至主控对话框')
                                    }}
                                    onCreateProseFromOutline={(outlineRel) => {
                                      setDraft(
                                        `请基于《${activeProject.title}》的大纲文件 \`${outlineRel || '大纲'}\` 撰写本章正文，请先给出大纲对齐要点与方案确认。`
                                      )
                                      toast.info('已将正文生成请求预填至主控对话框')
                                    }}
                                    onExportAssets={handleEmbeddedExportAssets}
                                    onOpenNewFileModal={() => {
                                      void openFullWorkbench(
                                        activeProject.rootPath,
                                        activeTabRelPath ?? undefined
                                      )
                                    }}
                                    onOpenStoryBoard={() => setStoryBoardOpen(true)}
                                  />
                                </div>
                              </Panel>
                              <PanelResizeHandle
                                data-testid="embedded-editor-resize-handle"
                                className="w-1.5 cursor-col-resize bg-border/35 transition hover:bg-accent/40"
                              />
                            </>
                          )}
                          <Panel
                            id="emb-office"
                            order={2}
                            defaultSize={editorAssetsOpen ? 68 : 100}
                            minSize={46}
                          >
                            <div className="h-full min-w-0 overflow-hidden">
                              <OfficeEditor
                                onSaveFile={handleEmbeddedSave}
                                onToggleLock={handleEmbeddedToggleLock}
                                agentEditingLock={embeddedAgentLock}
                                onQuickAIAction={(actionLabel, selectedText) => {
                                  setDraft(
                                    `请针对作品《${activeProject.title}》的 \`${activeTabRelPath}\` 中以下选中段落执行「${actionLabel}」：\n\n“${selectedText}”`
                                  )
                                  toast.info('已将选中片段修订指令填入主控输入框')
                                }}
                                onCreateAnnotation={handleEmbeddedCreateAnnotation}
                                onAcceptProposal={handleEmbeddedAcceptProposal}
                                onRejectProposal={() => setPendingProposal(null)}
                                onCreateOutlineFromWorld={(rel) =>
                                  setDraft(
                                    `请基于《${activeProject.title}》的世界观 \`${rel}\` 拟定故事大纲方案。`
                                  )
                                }
                                onCreateProseFromOutline={(rel) =>
                                  setDraft(
                                    `请基于《${activeProject.title}》的大纲 \`${rel}\` 撰写本章正文。`
                                  )
                                }
                                focusMode={false}
                                onToggleFocusMode={() =>
                                  void openFullWorkbench(
                                    activeProject.rootPath,
                                    activeTabRelPath ?? undefined
                                  )
                                }
                              />
                            </div>
                          </Panel>
                        </PanelGroup>
                      </div>
                    )}
                  </div>
                )}
              </aside>
            </Panel>
          </>
        )}
      </PanelGroup>

      {/* Enlarged Composer Modal */}
      <ExpandedComposerModal
        open={expandedComposerOpen}
        value={draft}
        isBusy={isWorking}
        defaultBusyMode={busySendMode}
        onChange={setDraft}
        onClose={() => setExpandedComposerOpen(false)}
        onSend={async (busyOverride) => {
          await handleSendCoordinatorTurn(
            undefined,
            undefined,
            busyOverride ? { busyModeOverride: busyOverride } : undefined
          )
        }}
      />

      <StoryBoardModal open={storyBoardOpen} onClose={() => setStoryBoardOpen(false)} />

      <CreationSpecModal
        open={specEditModalOpen}
        initialSpec={initialSpecMemo}
        onClose={() => setSpecEditModalOpen(false)}
        onConfirmAndSend={(nextSpec, promptText) => {
          setMode(nextSpec.mode)
          setSubTemplate(nextSpec.subTemplate)
          setTargetWordCount(nextSpec.targetWordCount)
          setCustomWordInput(String(nextSpec.targetWordCount))
          setToleranceMode(nextSpec.wordCountToleranceMode || 'pm-10')
          if (nextSpec.wordCountTolerancePct) setTolerancePct(nextSpec.wordCountTolerancePct)
          setDeliveryBatchMode(nextSpec.deliveryBatchMode || 'full-work')
          if (nextSpec.deliveryChapterCount) setDeliveryChapterCount(nextSpec.deliveryChapterCount)
          setChapterAllocationMode(nextSpec.chapterAllocationMode || 'auto')
          if (nextSpec.plannedChapterCount) setPlannedChapterCount(nextSpec.plannedChapterCount)
          if (nextSpec.wordsPerChapter) setWordsPerChapter(nextSpec.wordsPerChapter)
          setComposerReviewMode(nextSpec.reviewMode)
          if (nextSpec.worldOutlineReviewPolicy) {
            setComposerWoReviewPolicy(nextSpec.worldOutlineReviewPolicy)
            setWorldOutlineReviewPolicy(nextSpec.worldOutlineReviewPolicy)
          }
          if (nextSpec.proseReviewTiming) {
            setComposerProseTiming(nextSpec.proseReviewTiming)
            setProseReviewTiming(nextSpec.proseReviewTiming)
          }
          setWritingStyle(nextSpec.writingStyle || 'auto')
          setWritingStyleCustom(nextSpec.writingStyleCustom || '')
          setSpecLocked(true)
          setGenreExplicitlyChosen(true)
          setSpecEditModalOpen(false)
          void handleSendCoordinatorTurn(promptText, nextSpec)
        }}
      />

      {/* Lightbox Full Image Preview Modal */}
      {lightboxImage && (
        <div
          data-testid="image-lightbox-modal"
          onClick={() => setLightboxImage(null)}
          className="fixed inset-0 z-[130] flex items-center justify-center bg-black/75 p-6 backdrop-blur-sm"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="relative max-h-[90vh] max-w-[90vw] overflow-hidden rounded-2xl border border-white/20 bg-[#14151f] shadow-2xl"
          >
            <div className="flex items-center justify-between gap-4 border-b border-white/10 px-4 py-2.5 text-xs text-white/90">
              <span className="truncate font-medium">{lightboxImage.name}</span>
              <button
                type="button"
                onClick={() => setLightboxImage(null)}
                className="rounded-lg p-1 text-white/70 hover:bg-white/10 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="flex max-h-[82vh] items-center justify-center p-3">
              <img
                src={lightboxImage.src}
                alt={lightboxImage.name}
                className="max-h-[78vh] max-w-[85vw] rounded-lg object-contain"
              />
            </div>
          </div>
        </div>
      )}

      {/* Floating Text Selection Toolbar (Copy / Follow-up) */}
      {selectionPopup &&
        createPortal(
          <div
            data-testid="chat-selection-toolbar"
            style={{
              left: `${selectionPopup.x}px`,
              top: `${selectionPopup.y}px`,
              transform: selectionPopup.below ? 'translate(-50%, 0)' : 'translate(-50%, -100%)'
            }}
            className="no-drag fixed z-[115] inline-flex select-none items-center gap-1 rounded-xl border border-border bg-surface-raised/98 p-1 text-xs shadow-xl backdrop-blur-md"
          >
            <button
              type="button"
              data-testid="selection-copy-btn"
              onMouseDown={(e) => e.preventDefault()}
              onClick={async () => {
                const picked = selectionPopup.text
                setSelectionPopup(null)
                window.getSelection()?.removeAllRanges()
                try {
                  await navigator.clipboard.writeText(picked)
                  toast.success('已复制选中内容')
                } catch {
                  toast.error('复制失败，请使用 Ctrl+C 复制')
                }
              }}
              className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1 font-medium text-text-primary transition hover:bg-accent-soft hover:text-accent"
            >
              <Copy className="h-3.5 w-3.5" />
              <span>复制</span>
            </button>
            <div className="h-3.5 w-px bg-border" />
            <button
              type="button"
              data-testid="selection-followup-btn"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                const { messageId, role, text } = selectionPopup
                setSelectionPopup(null)
                window.getSelection()?.removeAllRanges()
                setReplyingTo({
                  messageId,
                  role,
                  excerpt: text.replace(/\s+/g, ' ').trim().slice(0, 320)
                })
                composerTextareaRef.current?.focus()
              }}
              className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1 font-medium text-accent transition hover:bg-accent hover:text-on-accent"
            >
              <MessageSquarePlus className="h-3.5 w-3.5" />
              <span>追问</span>
            </button>
          </div>,
          document.body
        )}
    </div>
  )
}
