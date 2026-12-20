export type ThemeMode = 'aurora-light' | 'aurora-dark' | 'system'
export type EditorReadTheme = 'default' | 'manuscript'
export type EffectsMode = 'full' | 'reduced'
export type CloseBehavior = 'ask' | 'minimize-to-tray' | 'exit'
export type UiScaleMode = 'standard' | 'comfortable' | 'relaxed'

export type CreationMode = 'long-novel' | 'short-webnovel' | 'drama-script'
export type SubTemplateId =
  | 'long-standard'
  | 'long-deep'
  | 'long-webnovel'
  | 'short-flash'
  | 'short-microdrama'
  | 'drama-ai-real'
  | 'drama-comic'
  | 'drama-shadiao'

export type ImportFileRole =
  | 'world'
  | 'outline'
  | 'prose'
  | 'character'
  | 'style-sample'
  | 'radar-brief'
  | 'full-project'
  | 'custom'

export type CreationIntent =
  | 'write-prose'
  | 'draft-outline'
  | 'expand-world'
  | 'complete-from-outline'
  | 'reverse-outline'
  | 'adapt-to-script'
  | 'audit-and-polish'
  | 'custom'

export type ReasoningLevel = 'off' | 'low' | 'medium' | 'high' | 'xhigh' | 'max'
export type ReviewMode = 'self' | 'single' | 'advanced'
export type WorldOutlineReviewPolicy = 'follow' | 'skip'
export type ProseReviewTiming = 'after-complete' | 'per-chapter'
export type PermissionMode = 'diff-review' | 'auto-write'

export type BuiltinSkillId =
  | 'story-world-architect'
  | 'story-outline-architect'
  | 'story-prose-writer'
  | 'webnovel-short-studio'
  | 'webnovel-long-studio'
  | 'ai-drama-script-studio'

export type SkillId = BuiltinSkillId | (string & {})

export type WordCountToleranceMode =
  | 'pm-10'
  | 'pm-20'
  | 'pm-custom'
  | 'at-least'
  | 'at-most'
  | 'unlimited'

export type DeliveryBatchMode = 'full-work' | 'custom-chapters'
export type ChapterAllocationMode = 'auto' | 'by-chapter-count' | 'by-words-per-chapter'

export interface DiscoveredApiModel {
  id: string
  label?: string
  contextWindow?: number
}

export type BusySendMode = 'queue' | 'steer'
export type WebSearchProviderId = 'auto' | 'tavily' | 'serper' | 'bocha'
export type AppLocale = 'zh-CN' | 'zh-TW' | 'en-US'
export type MilestoneStopAt = 'world' | 'outline' | 'full'

export type WorkflowStepStatus = 'pending' | 'in_progress' | 'completed' | 'revise' | 'failed'

export interface WorkflowStepRecord {
  id: string
  title: string
  status: WorkflowStepStatus
  ownerRole?: SwarmMemberRole
  ownerName?: string
  detail?: string
  startedAt?: number
  finishedAt?: number
  durationMs?: number
}

export interface ChatToolLogItem {
  id?: string
  toolName: string
  detail: string
  status?: 'running' | 'done' | 'error'
  startedAt?: number
  finishedAt?: number
}

export interface WebSearchSettingsSummary {
  provider: WebSearchProviderId
  hasTavilyKey: boolean
  hasSerperKey: boolean
  hasBochaKey: boolean
}

export interface AppConfig {
  theme: ThemeMode
  editorReadTheme: EditorReadTheme
  effectsMode: EffectsMode
  workspaceRoot: string
  permissionMode: PermissionMode
  defaultAgentId: string
  defaultModel: string
  defaultReasoning: ReasoningLevel
  defaultReviewMode: ReviewMode
  defaultWorldOutlineReviewPolicy?: WorldOutlineReviewPolicy
  defaultProseReviewTiming?: ProseReviewTiming
  maxSwarmConcurrency: number
  /** Zero or absent disables the per-batch crew-call limit. */
  productionCallLimit?: number
  fontFamily: 'serif' | 'sans'
  fontSize: number
  lineHeight: number
  firstLineIndent: boolean
  wordGoalPerChapter: number
  maxSnapshotsPerFile: number
  closeBehavior: CloseBehavior
  autoUpdate?: boolean
  uiScale?: UiScaleMode
  lastExportDir?: string
  cliContextWindows?: Record<string, number>
  modelReasoningOverrides?: Record<string, ReasoningLevel[]>
  onboardingCompleted?: boolean
  webSearchEnabled?: boolean
  webSearchProvider?: WebSearchProviderId
  busySendMode?: BusySendMode
  locale?: AppLocale
}

export type ProjectCategory = 'long-novel' | 'short-webnovel' | 'drama-script' | 'unclassified'

export interface ProjectSummary {
  id: string
  title: string
  rootPath: string
  mode: CreationMode
  category: ProjectCategory
  tags: string[]
  chapterCount: number
  wordCount: number
  lastModified: number
  lastOpenedFile?: string
  pinned?: boolean
}

export type SemanticCategory =
  | 'world'
  | 'character'
  | 'outline'
  | 'style'
  | 'prose'
  | 'tracking'
  | 'reference'
  | 'delivery'

export interface AssetNode {
  id: string
  name: string
  relPath: string
  absPath: string
  isDirectory: boolean
  category: SemanticCategory
  locked?: boolean
  wordCount?: number
  children?: AssetNode[]
}

export type AnnotationCategory = 'logic' | 'style' | 'plot' | 'memo'

export interface AnnotationReply {
  id: string
  author: string
  body: string
  createdAt: number
}

export interface AnnotationThread {
  id: string
  filePath: string
  quote: string
  from: number
  to: number
  category: AnnotationCategory
  author: string
  body: string
  replies: AnnotationReply[]
  resolved: boolean
  createdAt: number
}

export interface SnapshotRecord {
  id: string
  filePath: string
  source: 'manual' | 'ai-before-apply' | 'auto' | 'restore-backup'
  summary: string
  createdAt: number
  sizeBytes: number
}

export interface DiffProposal {
  id: string
  filePath: string
  originalText: string
  proposedText: string
  summary: string
  annotationIds?: string[]
  status: 'pending' | 'applied' | 'rejected'
  createdAt: number
}

export interface ContextSlice {
  id: string
  label: string
  relPath: string
  absPath: string
  tokens: number
  enabled: boolean
  reason: string
}

export interface ImportedFileItem {
  id: string
  sourcePath: string
  fileName: string
  ext: string
  role: ImportFileRole
  customRoleLabel?: string
  previewText: string
  markdownContent: string
  charCount: number
  error?: string
}

export interface PreComposedPrompt {
  systemPrompt: string
  userDraftPrompt: string
  attachedSkillIds: SkillId[]
  summaryLabel: string
  taskTitle: string
  autoPlanOnEnter?: boolean
}

export interface AgentBackendInfo {
  id: string
  kind: 'acp' | 'cli' | 'api'
  name: string
  description: string
  status: 'available' | 'not-installed' | 'error' | 'configured' | 'unconfigured'
  authState?: 'authenticated' | 'needs-login' | 'unknown'
  authHint?: string
  loginCommand?: string
  executablePath?: string
  version?: string
  models: string[]
  modelLabels?: Record<string, string>
  modelReasoningMap?: Record<string, ReasoningLevel[]>
  supportedReasoning: ReasoningLevel[]
  supportsStreamingThinking: boolean
  errorMessage?: string
  customEnv?: Record<string, string>
  customArgs?: string[]
  source?: 'builtin' | 'custom-override'
}

export interface AgentBridgePaths {
  readmePath: string
  autoConfigPath?: string
  configPath: string
  configDir: string
  installDir: string
}

export interface RadarLiveFetchResult {
  ok: boolean
  source: 'builtin-browser-live' | 'login-required' | 'error'
  url: string
  extractedText: string
  itemCount: number
  message?: string
}

export interface ApiProviderPreset {
  id: string
  name: string
  vendor: string
  baseUrl: string
  protocol: 'openai-compatible' | 'openai' | 'anthropic' | 'google' | 'deepseek'
  defaultModels: string[]
  defaultSupportedReasoning?: ReasoningLevel[]
  modelReasoningMap?: Record<string, ReasoningLevel[]>
  requiresEndpointId?: boolean
  thinkingSupport: 'toggle' | 'budget' | 'effort' | 'model-switch' | 'none'
  docHint: string
  docUrl?: string
}

export interface ApiProviderConfig {
  presetId: string
  name: string
  baseUrl: string
  protocol: ApiProviderPreset['protocol']
  models: string[]
  defaultModels?: string[]
  thinkingSupport?: ApiProviderPreset['thinkingSupport']
  supportedReasoning?: ReasoningLevel[]
  customSupportedReasoning?: ReasoningLevel[]
  modelReasoningMap?: Record<string, ReasoningLevel[]>
  endpointId?: string
  contextWindowTokens?: number
  docHint?: string
  docUrl?: string
  enabled: boolean
  hasApiKey: boolean
}

export interface AgentSelection {
  backendId: string
  model: string
  reasoning: ReasoningLevel
  contextWindowOverride?: number
}

export interface AgentTelemetrySnapshot {
  backendId: string
  model: string
  contextUsedTokens: number
  contextWindowTokens: number
  contextUsageRatio: number
  cacheReadTokens: number
  cacheWriteTokens: number
  inputTokens: number
  outputTokens: number
  cacheHitRate?: number
  tokensPerSecond: number
  isEstimated: boolean
  sourceLabel: string
  updatedAt: number
}

export type StreamChunkEvent = (
  | { type: 'status'; status: string }
  | { type: 'thinking_delta'; delta: string }
  | { type: 'text_delta'; delta: string }
  | { type: 'tool_call'; toolCallId?: string; toolName: string; argsPreview: string }
  | { type: 'tool_result'; toolCallId?: string; toolName: string; summary: string; isError?: boolean }
  | { type: 'diff_proposal'; proposal: DiffProposal }
  | { type: 'session'; sessionId: string }
  | { type: 'telemetry'; telemetry: AgentTelemetrySnapshot }
  | {
      type: 'workflow_steps'
      steps: WorkflowStepRecord[]
      currentAction?: string
      stepStartedAt?: number
    }
  | { type: 'done'; fullText: string; thinkingText: string }
  | { type: 'error'; message: string }
) & {
  requestId: string
  swarmSessionId?: string
  memberRole?: SwarmMemberRole
  memberId?: string
  memberName?: string
}

export type AgentRoleId =
  | 'coordinator'
  | 'writer'
  | 'reviewer1'
  | 'reviewer2'
  | 'world-architect'
  | 'outline-architect'

export type SwarmMemberRole = AgentRoleId
export type SwarmMemberState = 'working' | 'waiting' | 'stopped' | 'killed' | 'error'

export interface CompactedContextRecord {
  summary: string
  compactedThroughMessageId?: string
  compactedTurnCount: number
  beforeTokens: number
  afterTokens: number
  contextWindowTokens: number
  beforeRatio: number
  afterRatio: number
  trigger: 'auto' | 'manual'
  focusInstructions?: string
  compactionCount: number
  updatedAt: number
}

export interface CompactionNoticePayload {
  id: string
  trigger: 'auto' | 'manual'
  targetRoles: SwarmMemberRole[]
  targetNames: string[]
  beforeTokens: number
  afterTokens: number
  contextWindowTokens: number
  beforeRatio: number
  afterRatio: number
  compactedTurnCount: number
  summary: string
  focusInstructions?: string
  timestamp: number
}

export interface SwarmMemberRecord {
  id: string
  role: SwarmMemberRole
  displayName: string
  avatarId: string
  state: SwarmMemberState
  selection: AgentSelection
  sessionId?: string
  systemPromptHash?: string
  currentTaskTitle?: string
  lastError?: string
  roundCount: number
  lastOutputSnippet?: string
  compactedMemory?: CompactedContextRecord | null
  telemetry?: AgentTelemetrySnapshot | null
  transcript: Array<{ role: 'user' | 'assistant' | 'system'; content: string; timestamp: number }>
  updatedAt: number
}

export interface SwarmBoardMessage {
  id: string
  sessionId: string
  fromId: string
  fromName: string
  fromRole: SwarmMemberRole | 'user' | 'monitor'
  fromAvatarId?: string
  toId: string
  toName: string
  toRole: SwarmMemberRole | 'all' | 'user'
  kind: 'brief' | 'dispatch' | 'draft' | 'review-pass' | 'review-revise' | 'question' | 'user-note' | 'system'
  content: string
  modelLabel?: string
  round?: number
  timestamp: number
}

export interface SwarmTaskNode {
  id: string
  title: string
  description: string
  status: 'pending' | 'in_progress' | 'completed' | 'revise' | 'blocked'
  ownerRole: SwarmMemberRole
  ownerName: string
  blockedBy: string[]
  targetRelPath?: string
  revisionCount: number
  startedAt?: number
  finishedAt?: number
  durationMs?: number
  updatedAt: number
}

export type NovelPermissionScope = 'selected' | 'all-works'

export interface SessionPermissionPolicy {
  scopeMode: NovelPermissionScope
  allowedProjectRoots: string[]
  autoGrantedProjectRoots: string[]
  deniedProjectRoots?: string[]
}

export interface ProjectCardPayload {
  projectRoot: string
  title: string
  mode: CreationMode
  entryRelPath?: string
  isNewProject?: boolean
  autoGranted?: boolean
  changedFiles?: string[]
}

export interface DocxDeliverablePayload {
  filePath: string
  fileName: string
  title: string
  projectRoot: string
  sizeBytes?: number
  wordCount?: number
  chapterCount?: number
  createdAt: number
}

export interface ConfirmPlanCardPayload {
  id: string
  title: string
  summary: string
  mode: CreationMode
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
  reviewMode: ReviewMode
  worldOutlineReviewPolicy?: WorldOutlineReviewPolicy
  proseReviewTiming?: ProseReviewTiming
  suggestedTitle: string
  executePrompt: string
  workflowSteps?: string[]
  status: 'pending' | 'confirmed' | 'cancelled'
}

export interface CheckpointCardPayload {
  id: string
  stage: 'world' | 'outline'
  title: string
  summary: string
  artifactPaths: string[]
  nextStageLabel: string
  status: 'pending' | 'continued' | 'revising'
  remainingConfig: {
    title: string
    mode: CreationMode
    subTemplate: SubTemplateId
    reviewMode: ReviewMode
    worldOutlineReviewPolicy?: WorldOutlineReviewPolicy
    proseReviewTiming?: ProseReviewTiming
    projectRoot: string
    entryRelPath: string
    executePrompt: string
    needsOutlineArchitect: boolean
    runWriter: boolean
    runReview: boolean
    maxRevisions: number
    stopAfterStage?: MilestoneStopAt
  }
}

export interface MonitorRecoveryCardPayload {
  id: string
  failedMemberId: string
  failedMemberRole: SwarmMemberRole
  failedMemberName: string
  failedStage: 'world' | 'outline' | 'draft' | 'review'
  anomalyKind: 'thinking-loop' | 'text-loop' | 'idle-stall' | 'thinking-overflow' | 'empty-output' | 'execution-error'
  reason: string
  attemptedReasoningLevels: ReasoningLevel[]
  currentSelection: AgentSelection
  status: 'pending' | 'resumed' | 'dismissed'
  resumeConfig: {
    productionRunId?: string
    title: string
    mode: CreationMode
    subTemplate: SubTemplateId
    reviewMode: ReviewMode
    worldOutlineReviewPolicy?: WorldOutlineReviewPolicy
    proseReviewTiming?: ProseReviewTiming
    projectRoot: string
    entryRelPath: string
    executePrompt: string
    planSummary?: string
    needsWorldArchitect: boolean
    skipWorldWriting?: boolean
    needsOutlineArchitect: boolean
    skipOutlineWriting?: boolean
    runWriter: boolean
    runReview: boolean
    maxRevisions: number
    stopAfterStage?: MilestoneStopAt
    customStepTitles?: string[]
  }
}

export interface PausedWorkflowPayload {
  id: string
  pausedAt: number
  pausedStage: 'world' | 'outline' | 'draft' | 'review'
  pausedMemberId: string
  pausedMemberRole: SwarmMemberRole
  pausedMemberName: string
  reason: string
  status: 'paused' | 'resumed' | 'discarded'
  resumeConfig: MonitorRecoveryCardPayload['resumeConfig'] & {
    skipWorldWriting?: boolean
    skipOutlineWriting?: boolean
  }
}

export interface SwarmCrewActionDirective {
  action: 'interrupt' | 'kill' | 'replace_model' | 'resume'
  targetRole?: SwarmMemberRole
  targetMemberId?: string
  backendId?: string
  model?: string
  reason?: string
}

export interface PermissionApprovalCardPayload {
  id: string
  projectRoot: string
  projectTitle: string
  relPath: string
  operation: 'write' | 'edit' | 'delete' | 'mkdir'
  requestedBy: string
  status: 'pending' | 'allowed-once' | 'allowed-session' | 'rejected'
}

export interface SessionCreationParams {
  mode: CreationMode
  subTemplate: SubTemplateId
  targetWordCount: number
  wordCountToleranceMode?: WordCountToleranceMode
  wordCountTolerancePct?: number
  deliveryBatchMode?: DeliveryBatchMode
  deliveryChapterCount?: number
  chapterAllocationMode?: ChapterAllocationMode
  plannedChapterCount?: number
  wordsPerChapter?: number
  stopAfterStage?: MilestoneStopAt
  writingStyle?: string
  writingStyleCustom?: string
  reviewMode: ReviewMode
  worldOutlineReviewPolicy?: WorldOutlineReviewPolicy
  proseReviewTiming?: ProseReviewTiming
  teamEnabled?: boolean
  genreExplicitlyChosen?: boolean
  projectTitle?: string
  attachedFiles?: Array<{ fileName: string; charCount: number; role: ImportFileRole }>
}

export interface SwarmAgentTimerRecord {
  id: string
  sessionId: string
  memberId: string
  memberRole: SwarmMemberRole
  memberName: string
  reason: string
  prompt: string
  delayMs: number
  mode: 'once' | 'interval'
  fireAt: number
  createdAt: number
  firedCount: number
  maxFires: number
  status: 'scheduled' | 'running' | 'completed' | 'cancelled'
}

export interface QueuedUserMessage {
  id: string
  content: string
  imageAttachments?: ChatImageAttachment[]
  quote?: ChatQuoteRef
  createdAt: number
}

export interface SteeringUserMessage {
  id: string
  content: string
  targetMemberId?: string
  imageAttachments?: ChatImageAttachment[]
  quote?: ChatQuoteRef
  status: 'pending' | 'applied'
  createdAt: number
}

/** A chapter can be recovered independently of the model chat transcript. */
export interface ProductionUnit {
  index: number
  relPath: string
  status: 'pending' | 'written' | 'approved'
  baseVersion: string | null
  version?: string
  committed?: boolean
  wordCount?: number
  revisions: number
  passedRounds: number[]
  feedback?: string
  reviewNotes?: string[]
}

export interface ProductionRun {
  usage?: { calls: number; input: number; output: number; estimated: boolean }
  hasCandidates?: boolean
  id: string
  title: string
  projectRoot: string
  status: 'queued' | 'running' | 'paused' | 'failed' | 'awaiting_user' | 'completed' | 'cancelled'
  intent: 'create' | 'append' | 'rewrite' | 'review' | 'planning'
  units: ProductionUnit[]
  spec: SessionCreationParams
  stage: PausedWorkflowPayload['pausedStage']
  resume: MonitorRecoveryCardPayload['resumeConfig']
  detail?: string
  expectedTotal?: number
  targetIndex?: number
  startedAt: number
  requestId?: string
}

export interface AgentSessionRecord {
  productionRun?: ProductionRun
  id: string
  title: string
  customTitle?: string
  projectRoots: string[]
  activeProjectRoot?: string
  permission: SessionPermissionPolicy
  creationParams: SessionCreationParams
  coordinatorSelection: AgentSelection
  messages: ChatMessage[]
  members: SwarmMemberRecord[]
  boardMessages: SwarmBoardMessage[]
  tasks: SwarmTaskNode[]
  activeTimers?: SwarmAgentTimerRecord[]
  queuedMessages?: QueuedUserMessage[]
  steeringNotes?: SteeringUserMessage[]
  workflowStartedAt?: number
  liveWorkflowSteps?: WorkflowStepRecord[]
  pausedWorkflow?: PausedWorkflowPayload | null
  compactedContext?: CompactedContextRecord | null
  telemetry: AgentTelemetrySnapshot | null
  dshSessionId?: string
  pendingApproval?: PermissionApprovalCardPayload | null
  createdAt: number
  updatedAt: number
}

export interface AgentCommsMessage {
  id: string
  projectRoot: string
  fromRole: AgentRoleId | 'user'
  toRole: AgentRoleId | 'all' | 'user'
  content: string
  modelLabel?: string
  timestamp: number
}

export interface ActiveWorkEntry {
  projectId: string
  projectRoot: string
  title: string
  stage: 'planning' | 'writing' | 'reviewing' | 'revising' | 'completing' | 'idle'
  statusLabel: string
  activeRole: AgentRoleId
  sessionId?: string
  mode?: CreationMode
  completedSteps?: number
  totalSteps?: number
  workingMembersCount?: number
  updatedAt: number
}

export type ImageMediaType = 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif'

export interface ChatImageAttachment {
  id: string
  name: string
  mediaType: ImageMediaType
  bytes: number
  width?: number
  height?: number
  localPath: string
  previewDataUrl?: string
}

export interface ChatQuoteRef {
  messageId: string
  role: 'user' | 'assistant'
  excerpt: string
}

export interface ChatMessage {
  id: string
  role: 'user' | 'assistant' | 'system'
  content: string
  kind?:
    | 'text'
    | 'plan-proposal'
    | 'review-mode-ask'
    | 'question'
    | 'project-card'
    | 'approval-card'
    | 'checkpoint-card'
    | 'recovery-card'
    | 'paused-workflow'
    | 'compaction-notice'
  actionExecuted?: boolean
  imageAttachments?: ChatImageAttachment[]
  attachedFiles?: Array<{
    id?: string
    fileName: string
    charCount: number
    role: ImportFileRole
    detectedNovelTitle?: string
  }>
  quote?: ChatQuoteRef
  editedAt?: number
  planPayload?: {
    taskTitle: string
    executePrompt: string
  }
  reviewAskPayload?: {
    pendingPrompt: string
    targetRelPath?: string
  }
  projectCard?: ProjectCardPayload
  docxDeliverable?: DocxDeliverablePayload
  confirmCard?: ConfirmPlanCardPayload
  checkpointCard?: CheckpointCardPayload
  recoveryCard?: MonitorRecoveryCardPayload
  pausedWorkflowCard?: PausedWorkflowPayload
  compactionCard?: CompactionNoticePayload
  approvalCard?: PermissionApprovalCardPayload
  composedMeta?: {
    mode: CreationMode
    subTemplate: SubTemplateId
    targetWordCount: number
    reviewMode: ReviewMode
    writingStyle?: string
    writingStyleCustom?: string
    skillIds: SkillId[]
    fullComposedPrompt: string
  }
  thinking?: string
  toolLogs?: ChatToolLogItem[]
  workflowSteps?: WorkflowStepRecord[]
  durationMs?: number
  elapsedMs?: number
  proposal?: DiffProposal
  reviewVerdict?: {
    round: 1 | 2
    verdict: 'PASS' | 'REVISE'
    reviewerLabel: string
    summary: string
  }
  timestamp: number
}

export type SwarmStage =
  | 'queued'
  | 'writing'
  | 'linting'
  | 'self_review'
  | 'review_round_1'
  | 'revising_1'
  | 'review_round_2'
  | 'revising_2'
  | 'awaiting_user'
  | 'applied'
  | 'rejected'
  | 'paused'
  | 'failed'
  | 'cancelled'

export interface SwarmJobConfig {
  title: string
  projectRoot: string
  targetRelPath: string
  mode: CreationMode
  prompt: string
  reviewMode: ReviewMode
  writer: AgentSelection
  reviewer1?: AgentSelection
  reviewer2?: AgentSelection
  maxRevisions?: number
}

export interface SwarmJobLog {
  timestamp: number
  stage: SwarmStage
  message: string
}

export interface SwarmJob {
  id: string
  config: SwarmJobConfig
  stage: SwarmStage
  revisionRound: number
  progressLabel: string
  /** The baseline observed before invoking the writer. null means a new file. */
  originalText?: string | null
  /** Resume a saved candidate at its next operation, not at the first prompt. */
  nextStep?: 'writing' | 'linting' | 'final_lint' | 'self_review' | 'review_round_1' | 'review_round_2' | 'revising_1' | 'revising_2' | 'propose'
  lint?: Pick<LintReport, 'status' | 'issues' | 'scriptName' | 'ranAt'>
  draftOutput?: string
  proposal?: DiffProposal
  reviewReports: Array<{
    round: number
    reviewer: string
    verdict: 'PASS' | 'REVISE' | 'UNKNOWN'
    summary: string
    issues: string[]
    timestamp: number
  }>
  logs: SwarmJobLog[]
  error?: string
  createdAt: number
  updatedAt: number
}

export interface LintIssue {
  severity: 'error' | 'warn' | 'info'
  line?: number
  rule?: string
  message: string
}

export interface LintReport {
  status: 'pass' | 'warn' | 'fail' | 'not-run'
  scriptName?: string
  issues: LintIssue[]
  metrics: Record<string, string | number>
  rawOutput: string
  ranAt: number
}

export type StorageScope = 'annotations' | 'snapshots' | 'chat' | 'reviews' | 'all'

export interface ProjectStorageBreakdown {
  projectId: string
  title: string
  rootPath: string
  annotationsBytes: number
  snapshotsBytes: number
  chatBytes: number
  reviewsBytes: number
  totalBytes: number
  snapshotCount: number
  annotationCount: number
}

export interface AppDataStorageReport {
  rootDir: string
  totalBytes: number
  tempCacheBytes: number
  swarmBytes: number
  projects: ProjectStorageBreakdown[]
}

export interface RadarReportSummary {
  folderName: string
  folderPath: string
  hasScanReport: boolean
  hasTopicBrief: boolean
  scanDate?: string
  platform?: string
  track?: string
  sampleCount?: string
  qualityStatus?: string
  scanSnippet?: string
  briefSnippet?: string
  scanFullText?: string
  briefFullText?: string
}

export interface ReviewHistoryEntry {
  id: string
  createdAt: number
  scope: 'chapter' | 'full-book' | 'lint'
  targetLabel: string
  filePath?: string
  reviewMode: ReviewMode | 'lint'
  verdict: 'PASS' | 'REVISE' | 'WARN' | 'UNKNOWN'
  /** Exact immutable source versions and supplied review ranges, if recorded. */
  coverage?: {
    files: Array<{ relPath: string; version: string; length: number }>
    ranges: Array<{ round: 1 | 2; relPath: string; start: number; end: number; verified: boolean }>
    incomplete: string[]
  }
  summary: string
  issues: Array<{ severity: 'error' | 'warn' | 'info'; message: string; line?: number }>
  reviewerNames: string[]
}

export interface SkillRegistryItem {
  id: SkillId
  name: string
  repoOwner: string
  repoName: string
  repoUrl: string
  localVersion: string
  remoteVersion?: string
  localSha?: string
  remoteSha?: string
  hasUpdate?: boolean
  checkedAt?: number
  summary: string
  scripts: string[]
  isBuiltin?: boolean
  enabled?: boolean
  source?: 'builtin' | 'local-import' | 'github' | 'custom'
  localPath?: string
}

export type ExportScope = 'full' | 'world' | 'outline' | 'project-zip'
export type ExportFormat = 'docx' | 'pdf' | 'txt' | 'zip'

export interface ProjectExportAvailability {
  hasWorld: boolean
  hasOutline: boolean
  hasProse: boolean
  worldCount: number
  outlineCount: number
  proseCount: number
}

export interface BatchImportItem {
  id: string
  filePath: string
  fileName: string
  ext: string
  selected: boolean
  detectedNovelTitle: string
  role: ImportFileRole
  charCount: number
  previewText: string
  markdownContent: string
  isZipArchive?: boolean
  zipFileCount?: number
  error?: string
}

export interface ZipImportPreview {
  zipPath: string
  suggestedTitle: string
  suggestedMode: CreationMode
  totalFiles: number
  worldFiles: string[]
  outlineFiles: string[]
  proseFiles: string[]
  otherFiles: string[]
  hasAnnotations: boolean
}

export interface AppUpdateInfo {
  currentVersion: string
  latestVersion: string
  hasUpdate: boolean
  releaseNotes: string
  releaseUrl: string
  downloadUrl?: string
  assetName?: string
  assetSize?: number
  checkedAt: number
}

export interface PendingAppUpdate {
  version: string
  installerPath: string
  assetName: string
  downloadedAt: number
}

export interface RadarTrendAnalysis {
  id: string
  createdAt: number
  comparedFolders: string[]
  summary: string
}
