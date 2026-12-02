import crypto from 'crypto'
import fs from 'fs'
import path from 'path'
import type {
  AgentSelection,
  AgentSessionRecord,
  AgentTelemetrySnapshot,
  ChapterAllocationMode,
  ChatImageAttachment,
  ChatMessage,
  ChatQuoteRef,
  ChatToolLogItem,
  CompactedContextRecord,
  CompactionNoticePayload,
  CheckpointCardPayload,
  ConfirmPlanCardPayload,
  CreationMode,
  DeliveryBatchMode,
  DocxDeliverablePayload,
  MilestoneStopAt,
  MonitorRecoveryCardPayload,
  PausedWorkflowPayload,
  ProseReviewTiming,
  QueuedUserMessage,
  ReasoningLevel,
  ReviewMode,
  SessionCreationParams,
  SessionPermissionPolicy,
  SteeringUserMessage,
  StreamChunkEvent,
  SubTemplateId,
  SwarmAgentTimerRecord,
  SwarmBoardMessage,
  SwarmCrewActionDirective,
  SwarmMemberRecord,
  SwarmMemberRole,
  SwarmTaskNode,
  WordCountToleranceMode,
  WorkflowStepRecord,
  WorldOutlineReviewPolicy
} from '@shared/types'
import { supportsNativeCliSessionResume } from '../bridge/cli-adapters'
import type { AgentHistoryMessage } from '../bridge/types'
import { AppDataStore } from '../storage/appdata-store'
import {
  extractThinkingTags,
  parseAgentConfirmPlanBlock,
  parseAgentCrewActions,
  parseAgentDispatchDirective,
  parseAgentPeerMessages,
  parseAgentStepDirectives,
  parseAgentTimerDirectives,
  stripAgentMarkupForDisplay,
  stripAgentMarkupPreservingMarkdown
} from '@shared/agent-markup-filter'
import {
  MemberWatchdog,
  resolveAdaptiveThinkingOverflowLimit,
  type MemberWatchdogConfig,
  type MonitorAnomalyEvent
} from './swarm-monitor'
import { API_PROVIDER_PRESETS } from '../bridge/api-presets'
import { CREW_DIRECT_OUTPUT_GUARD } from '../bridge/cli-adapters'
import {
  REASONING_LABELS,
  inferDefaultReasoningLevels,
  parseModelEffortVariant,
  sortReasoningLevels,
  stepDownReasoningLevel
} from '@shared/model-families'
import {
  buildChapterDeliveryDirective,
  buildReviewPolicyDirective,
  buildStageDeliveryDirective,
  buildWordCountDirective,
  buildWritingStyleDirective,
  computeChapterAllocationSummary,
  formatWordCountToleranceLabel,
  getProseReviewTimingLabel,
  getWorldOutlineReviewPolicyLabel,
  getWritingStyleLabel
} from '@shared/creation-spec'
import {
  FALLBACK_OUTLINE_AUDIT_STANDARDS_MD,
  FALLBACK_REVIEW_STANDARDS_MD,
  FALLBACK_WORLD_AUDIT_STANDARDS_MD
} from '../orchestrator/skill-loader'
import { parseReviewOutput } from '../swarm/swarm-coordinator'
import { computeSessionTitle } from '@shared/session-title'
import { ProjectManager } from '../workspace/project-manager'
import { selectDeliverableAssets } from '../workspace/project-export'
import { syncProjectScaffoldFiles } from '../workspace/project-scaffold-sync'
import { buildSimpleDocxBuffer } from '../workspace/python-runner'
import type { NovelCordisKernel } from './cordis-kernel'
import { NovelToolExecutor } from './novel-tools-plugin'
import { TokenMeterService, estimateCjkTokens } from './token-meter-plugin'
import { resolveContextWindow } from '@shared/context-window'
import {
  DEFAULT_AUTO_COMPACT_THRESHOLD,
  DEFAULT_KEEP_RECENT_COORDINATOR_MESSAGES,
  DEFAULT_KEEP_RECENT_MEMBER_ENTRIES,
  buildDeterministicCompactionSummary,
  buildRoleCompactionPrompts,
  computeDiskContextCharBudget,
  microPruneTurnContent,
  parseCompactSlashCommand,
  selectCompactionReasoning,
  shouldAutoCompact
} from './context-compactor'
import {
  type ApprovalDecision,
  NovelWorkspaceGuard
} from './workspace-guard-plugin'

function isEmptyOutputError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? '')
  return /未返回正文|未输出正文|未返回有效正文|空正文|empty.*response|empty.*output|no output produced|permission.*denied|auto-denied|工具权限受限/i.test(
    msg
  )
}

export const ROLE_DISPLAY_NAMES: Record<SwarmMemberRole, string> = {
  coordinator: '总管',
  writer: '作者',
  reviewer1: '审查1',
  reviewer2: '审查2',
  'world-architect': '世界观工程师',
  'outline-architect': '大纲工程师'
}

export const AVATAR_POOLS: Record<SwarmMemberRole, { male: string[]; female: string[] }> = {
  coordinator: {
    male: ['coordinator-m1', 'coordinator-m2', 'coordinator-m3'],
    female: ['coordinator-f1', 'coordinator-f2', 'coordinator-f3']
  },
  writer: {
    male: ['writer-m1', 'writer-m2', 'writer-m3'],
    female: ['writer-f1', 'writer-f2', 'writer-f3']
  },
  reviewer1: {
    male: ['reviewer-m1', 'reviewer-m2', 'reviewer-m3'],
    female: ['reviewer-f1', 'reviewer-f2', 'reviewer-f3']
  },
  reviewer2: {
    male: ['reviewer-m1', 'reviewer-m2', 'reviewer-m3'],
    female: ['reviewer-f1', 'reviewer-f2', 'reviewer-f3']
  },
  'world-architect': {
    male: ['architect-m1', 'architect-m2', 'architect-m3'],
    female: ['architect-f1', 'architect-f2', 'architect-f3']
  },
  'outline-architect': {
    male: ['architect-m1', 'architect-m2', 'architect-m3'],
    female: ['architect-f1', 'architect-f2', 'architect-f3']
  }
}

export { computeSessionTitle }

function pickBalancedAvatar(role: SwarmMemberRole, existingMembers: SwarmMemberRecord[]): string {
  const pool = AVATAR_POOLS[role]
  const used = new Set(existingMembers.map((m) => m.avatarId))
  let maleCount = 0
  let femaleCount = 0
  for (const m of existingMembers) {
    if (/-m\d+$/.test(m.avatarId)) maleCount++
    else if (/-f\d+$/.test(m.avatarId)) femaleCount++
  }

  let preferred: string[]
  if (maleCount < femaleCount) {
    preferred = pool.male
  } else if (femaleCount < maleCount) {
    preferred = pool.female
  } else {
    preferred = Math.random() < 0.5 ? pool.male : pool.female
  }

  const unusedPreferred = preferred.filter((id) => !used.has(id))
  if (unusedPreferred.length > 0) {
    return unusedPreferred[Math.floor(Math.random() * unusedPreferred.length)]
  }
  const allUnused = [...pool.male, ...pool.female].filter((id) => !used.has(id))
  if (allUnused.length > 0) {
    return allUnused[Math.floor(Math.random() * allUnused.length)]
  }
  const all = [...pool.male, ...pool.female]
  return all[Math.floor(Math.random() * all.length)]
}

function defaultSubTemplateForMode(mode: CreationMode): SubTemplateId {
  if (mode === 'short-webnovel') return 'short-flash'
  if (mode === 'drama-script') return 'drama-ai-real'
  return 'long-standard'
}

function defaultDraftRelPath(mode: CreationMode): string {
  if (mode === 'short-webnovel') return '正文/01_第一节_开篇.md'
  if (mode === 'drama-script') return '剧本/第001集_开篇.md'
  return '正文/第001章_序幕.md'
}

function resolveChapterRelPath(mode: CreationMode, chapterIndex: number, firstRelPath: string): string {
  if (chapterIndex <= 1) return firstRelPath
  const pad = String(chapterIndex).padStart(3, '0')
  if (mode === 'drama-script') return `剧本/第${pad}集.md`
  return `正文/第${pad}章.md`
}

function extractSuggestedTitle(
  planText: string,
  userMessage: string,
  fallback?: string
): string {
  if (fallback?.trim()) return fallback.trim()
  const jsonMatch = planText.match(/```json\s*([\s\S]*?)```/i)
  if (jsonMatch) {
    try {
      const parsed = JSON.parse(jsonMatch[1]) as { suggestedTitle?: string; title?: string }
      const candidate = (parsed.suggestedTitle || parsed.title || '').trim()
      if (candidate) return candidate.replace(/[《》]/g, '')
    } catch {
      // fall through
    }
  }
  const bookTitleMatch = planText.match(/《([^《》\r\n]{1,36})》/) ?? userMessage.match(/《([^《》\r\n]{1,36})》/)
  if (bookTitleMatch?.[1]?.trim()) {
    return bookTitleMatch[1].trim()
  }
  const cleaned = userMessage
    .replace(/[\r\n]+/g, ' ')
    .replace(/[\\/:*?"<>|]/g, '')
    .trim()
    .slice(0, 14)
  return cleaned || '未命名新作'
}

export function stripVolatilePlanMetadata(markdown: string): string {
  return (markdown || '').replace(/^\s*>\s*更新时间：[^\r\n]*\r?\n*/gm, '').trim()
}

function hashSystemPrompt(text: string): string {
  return crypto.createHash('sha256').update(text || '').digest('hex').slice(0, 16)
}

function formatImmutableEntryText(content: string, maxChars: number): string {
  const clean = (content || '').trim()
  if (clean.length <= maxChars) return clean
  return microPruneTurnContent(clean, maxChars)
}

function normalizeHistoryMessages(raw: AgentHistoryMessage[]): AgentHistoryMessage[] {
  const merged: AgentHistoryMessage[] = []
  for (const item of raw) {
    const content = (item.content || '').trim()
    if (!content) continue
    const last = merged[merged.length - 1]
    if (last && last.role === item.role) {
      last.content = `${last.content}\n\n${content}`
    } else {
      merged.push({ role: item.role, content })
    }
  }
  if (merged.length > 0 && merged[0].role === 'assistant') {
    merged.unshift({ role: 'user', content: '（历史会话延续）' })
  }
  return merged
}

function formatTranscriptContext(member: SwarmMemberRecord): string {
  const blocks: string[] = []
  if (member.compactedMemory?.summary?.trim()) {
    blocks.push(`【已压缩的历史记忆摘要】\n${member.compactedMemory.summary.trim()}`)
  }
  const entries = member.transcript
  if (entries.length > 0) {
    // Strictly append-only & index-independent formatting so earlier turns remain byte-identical
    // across rounds for maximum Prompt Cache prefix hits until compaction triggers.
    const formatted = entries
      .map((entry) => {
        const roleLabel =
          entry.role === 'user' ? '指令' : entry.role === 'assistant' ? member.displayName : '系统'
        const text = formatImmutableEntryText(entry.content, 16_000)
        return `[${roleLabel}] ${text}`
      })
      .join('\n\n')
    if (formatted) blocks.push(formatted)
  }
  return blocks.join('\n\n')
}

function buildMemberHistoryMessages(
  member: SwarmMemberRecord,
  entries: SwarmMemberRecord['transcript']
): AgentHistoryMessage[] {
  const raw: AgentHistoryMessage[] = []
  if (member.compactedMemory?.summary?.trim()) {
    raw.push({
      role: 'user',
      content: `【已压缩的历史记忆摘要】\n${member.compactedMemory.summary.trim()}`
    })
    raw.push({
      role: 'assistant',
      content: '已载入历史工作记忆摘要，请继续。'
    })
  }
  for (const entry of entries) {
    const text = formatImmutableEntryText(entry.content, 16_000)
    if (!text) continue
    if (entry.role === 'assistant') {
      raw.push({ role: 'assistant', content: text })
    } else if (entry.role === 'system') {
      raw.push({ role: 'user', content: `[系统] ${text}` })
    } else {
      raw.push({ role: 'user', content: text })
    }
  }
  return normalizeHistoryMessages(raw)
}

export interface InsGroupRunAgentParams {
  sessionId: string
  /** Existing native CLI conversation/session ID when resuming an active CLI session. */
  cliSessionId?: string
  /** True when reusing an active native CLI session so only the new turn delta is sent. */
  resumeNativeSession?: boolean
  /** Structured append-only history turns for API adapters and Anthropic cache breakpoints. */
  historyMessages?: AgentHistoryMessage[]
  /** Current turn delta prompt (plus trailing dynamic notes), used with historyMessages or CLI resume. */
  deltaUserPrompt?: string
  member: SwarmMemberRecord
  selection: AgentSelection
  systemPrompt: string
  userPrompt: string
  imageAttachments?: ChatImageAttachment[]
  pureDialogue?: boolean
  readOnlyTools?: boolean
  webSearchEnabled?: boolean
  projectRoot?: string
  signal: AbortSignal
  onEvent?: (ev: StreamChunkEvent) => void
}

export interface InsGroupRunAgentResult {
  fullText: string
  thinkingText?: string
  sessionId?: string
  telemetry?: AgentTelemetrySnapshot
  toolLogs?: ChatToolLogItem[]
  durationMs?: number
}

export interface InsGroupEngineOptions {
  store: AppDataStore
  projectManager: ProjectManager
  guard: NovelWorkspaceGuard
  tools: NovelToolExecutor
  tokenMeter?: TokenMeterService
  kernel?: NovelCordisKernel
  loadReviewStandards?: (mode: CreationMode, subTemplate?: SubTemplateId) => { filePath?: string; content: string }
  loadStageReviewStandards?: (
    stage: 'world' | 'outline' | 'draft',
    mode: CreationMode,
    subTemplate?: SubTemplateId
  ) => { filePath?: string; content: string }
  exportDeliverableDocx?: (params: {
    projectRoot: string
    title: string
    mode: CreationMode
    deliveredFiles: string[]
  }) => Promise<DocxDeliverablePayload | null>
  reviewDeliveryMode?: 'disk-path' | 'inline'
  runAgent: (params: InsGroupRunAgentParams) => Promise<InsGroupRunAgentResult | string>
  onSessionUpdated?: (session: AgentSessionRecord) => void
  minTimerDelayMs?: number
  maxAutoWakeupsPerMember?: number
  maxAutoWakeupsPerSession?: number
  maxConcurrentTimersPerSession?: number
  monitorConfig?: MemberWatchdogConfig
  autoCompactThreshold?: number
}

export interface CompactSessionContextInput {
  sessionId: string
  targetRole?: SwarmMemberRole | 'all'
  targetMemberId?: string
  focusInstructions?: string
  trigger?: 'auto' | 'manual'
  onStreamEvent?: (ev: StreamChunkEvent) => void
}

export interface CreateSessionInput {
  creationParams?: Partial<SessionCreationParams>
  coordinatorSelection?: AgentSelection
  permission?: Partial<SessionPermissionPolicy>
  customTitle?: string
  initialProjectRoots?: string[]
}

export interface RunCoordinatorTurnInput {
  sessionId: string
  userMessage: string
  imageAttachments?: ChatImageAttachment[]
  attachedFiles?: ChatMessage['attachedFiles']
  quote?: ChatQuoteRef
  creationParams?: Partial<SessionCreationParams>
  webSearchEnabled?: boolean
  skillPromptSnippet?: string
  onStreamEvent?: (ev: StreamChunkEvent) => void
}

export interface ScheduleMemberTimerInput {
  sessionId: string
  memberId: string
  delayMs: number
  reason: string
  prompt: string
  mode?: 'once' | 'interval'
  maxFires?: number
  onStreamEvent?: (ev: StreamChunkEvent) => void
}

export interface InjectSteeringMessageInput {
  sessionId: string
  content: string
  targetMemberId?: string
  imageAttachments?: ChatImageAttachment[]
  quote?: ChatQuoteRef
  webSearchEnabled?: boolean
  skillPromptSnippet?: string
  onStreamEvent?: (ev: StreamChunkEvent) => void
}

export interface EditMessageAndResendInput {
  sessionId: string
  messageId: string
  newContent: string
  imageAttachments?: ChatImageAttachment[]
  skillPromptSnippet?: string
  onStreamEvent?: (ev: StreamChunkEvent) => void
}

export interface RegenerateTurnInput {
  sessionId: string
  messageId: string
  skillPromptSnippet?: string
  onStreamEvent?: (ev: StreamChunkEvent) => void
}

export interface ConfirmPlanAndDispatchInput {
  sessionId: string
  confirmCardId: string
  overrides?: {
    title?: string
    mode?: CreationMode
    subTemplate?: SubTemplateId
    reviewMode?: ReviewMode
    worldOutlineReviewPolicy?: WorldOutlineReviewPolicy
    proseReviewTiming?: ProseReviewTiming
    targetWordCount?: number
    wordCountToleranceMode?: WordCountToleranceMode
    wordCountTolerancePct?: number
    deliveryBatchMode?: DeliveryBatchMode
    deliveryChapterCount?: number
    chapterAllocationMode?: ChapterAllocationMode
    plannedChapterCount?: number
    wordsPerChapter?: number
    writingStyle?: string
    writingStyleCustom?: string
    extraNote?: string
    includeArchitects?: boolean
    needsWorldArchitect?: boolean
    needsOutlineArchitect?: boolean
    stopAfterStage?: MilestoneStopAt
    maxRevisions?: number
    createNewProject?: boolean
  }
  onStreamEvent?: (ev: StreamChunkEvent) => void
}

export interface ContinueCheckpointInput {
  sessionId: string
  checkpointId: string
  decision: 'continue' | 'revise'
  extraNote?: string
  onStreamEvent?: (ev: StreamChunkEvent) => void
}

export interface ResumeMonitorRecoveryInput {
  sessionId: string
  recoveryId: string
  action: 'retry-lower-or-off' | 'switch-model-and-resume' | 'dismiss'
  selection?: AgentSelection
  onStreamEvent?: (ev: StreamChunkEvent) => void
}

export interface ResumePausedWorkflowInput {
  sessionId: string
  pausedId?: string
  action: 'resume' | 'discard'
  extraNote?: string
  onStreamEvent?: (ev: StreamChunkEvent) => void
}

class PipelineAbortedError extends Error {
  constructor(
    public readonly reasonKind: 'preempted' | 'monitor' | 'stopped',
    message: string,
    public readonly failedMember?: SwarmMemberRecord,
    public readonly anomaly?: MonitorAnomalyEvent,
    public readonly attemptedReasoningLevels?: ReasoningLevel[]
  ) {
    super(message)
    this.name = 'PipelineAbortedError'
  }
}

export interface SendMessageToMemberInput {
  sessionId: string
  memberId: string
  message: string
  onStreamEvent?: (ev: StreamChunkEvent) => void
}

export class InsGroupEngine {
  private readonly store: AppDataStore
  private readonly projectManager: ProjectManager
  private readonly guard: NovelWorkspaceGuard
  private readonly tools: NovelToolExecutor
  private readonly tokenMeter: TokenMeterService
  private readonly kernel?: NovelCordisKernel
  private readonly loadReviewStandardsFn?: InsGroupEngineOptions['loadReviewStandards']
  private readonly loadStageReviewStandardsFn?: InsGroupEngineOptions['loadStageReviewStandards']
  private readonly exportDeliverableDocxFn?: InsGroupEngineOptions['exportDeliverableDocx']
  private readonly reviewDeliveryMode: 'disk-path' | 'inline'
  private readonly runAgentFn: InsGroupEngineOptions['runAgent']
  private readonly onSessionUpdated?: (session: AgentSessionRecord) => void
  private readonly minTimerDelayMs: number
  private readonly maxAutoWakeupsPerMember: number
  private readonly maxAutoWakeupsPerSession: number
  private readonly maxConcurrentTimersPerSession: number
  private readonly monitorConfig?: MemberWatchdogConfig
  private readonly autoCompactThreshold: number
  private readonly lastCompactedTurnMarker = new Map<string, number>()
  private readonly activeControllers = new Map<string, AbortController>()
  private readonly activePipelineSessionIds = new Set<string>()
  private readonly pausedPipelineSessionIds = new Set<string>()
  private readonly steeringAbortKeys = new Set<string>()
  private readonly preemptedPipelineSessionIds = new Set<string>()
  private readonly abortedByMonitorKeys = new Map<string, MonitorAnomalyEvent>()
  private readonly monitorWakeupSteps = new Set<string>()
  private readonly timerHandles = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly timerStreamCallbacks = new Map<string, (ev: StreamChunkEvent) => void>()
  private readonly memberWakeupCounts = new Map<string, number>()
  private readonly sessionWakeupCounts = new Map<string, number>()

  constructor(options: InsGroupEngineOptions) {
    this.store = options.store
    this.projectManager = options.projectManager
    this.guard = options.guard
    this.tools = options.tools
    this.tokenMeter = options.tokenMeter ?? new TokenMeterService({ kernel: options.kernel })
    this.kernel = options.kernel
    this.loadReviewStandardsFn = options.loadReviewStandards
    this.loadStageReviewStandardsFn = options.loadStageReviewStandards
    this.exportDeliverableDocxFn = options.exportDeliverableDocx
    this.reviewDeliveryMode = options.reviewDeliveryMode ?? 'disk-path'
    this.runAgentFn = options.runAgent
    this.onSessionUpdated = options.onSessionUpdated
    this.minTimerDelayMs = Math.max(10, options.minTimerDelayMs ?? 1000)
    this.maxAutoWakeupsPerMember = Math.max(1, options.maxAutoWakeupsPerMember ?? 5)
    this.maxAutoWakeupsPerSession = Math.max(1, options.maxAutoWakeupsPerSession ?? 12)
    this.maxConcurrentTimersPerSession = Math.max(1, options.maxConcurrentTimersPerSession ?? 5)
    this.monitorConfig = options.monitorConfig
    this.autoCompactThreshold = Math.min(
      0.95,
      Math.max(0.4, options.autoCompactThreshold ?? DEFAULT_AUTO_COMPACT_THRESHOLD)
    )

    // Hydrate saved session permission policies into workspace guard
    // and clear any stale running markers left over from an unexpected exit
    for (const session of this.store.listAgentSessions()) {
      if (session.permission) {
        this.guard.setPolicy(session.id, session.permission)
      }
      let dirty = false
      for (const m of session.members) {
        if (m.state === 'working') {
          m.state = session.pausedWorkflow?.status === 'paused' ? 'stopped' : 'waiting'
          m.currentTaskTitle = undefined
          dirty = true
        }
      }
      if (session.workflowStartedAt || session.liveWorkflowSteps?.length) {
        session.workflowStartedAt = undefined
        session.liveWorkflowSteps = undefined
        dirty = true
      }
      if (this.clearStaleInProgressTasks(session)) {
        dirty = true
      }
      if (dirty) {
        this.store.saveAgentSession(session)
      }
    }
  }

  private clearStaleInProgressTasks(
    session: AgentSessionRecord,
    filterRole?: SwarmMemberRole
  ): boolean {
    let changed = false
    const ts = Date.now()
    for (const task of session.tasks) {
      if (task.status === 'in_progress' && (!filterRole || task.ownerRole === filterRole)) {
        task.status = 'pending'
        task.updatedAt = ts
        changed = true
      }
    }
    return changed
  }

  private resetWakeupCounters(sessionId: string): void {
    this.sessionWakeupCounts.delete(sessionId)
    const prefix = `${sessionId}::`
    for (const key of Array.from(this.memberWakeupCounts.keys())) {
      if (key.startsWith(prefix)) {
        this.memberWakeupCounts.delete(key)
      }
    }
  }

  private controllerKey(sessionId: string, memberId: string): string {
    return `${sessionId}::${memberId}`
  }

  private resolveProjectTitle(projectRoot: string): string {
    const indexed = this.store
      .listIndexedProjects()
      .find((p) => path.resolve(p.rootPath).toLowerCase() === path.resolve(projectRoot).toLowerCase())
    return indexed?.title || path.basename(projectRoot)
  }

  private persistAndEmit(session: AgentSessionRecord): AgentSessionRecord {
    session.updatedAt = Date.now()
    session.title = computeSessionTitle(session, (root) => this.resolveProjectTitle(root))
    this.store.saveAgentSession(session)
    this.kernel?.emit('novel/swarm-updated', session.id, session)
    this.onSessionUpdated?.(session)
    return session
  }

  private formatWorkflowToolStepTitle(toolName: string, detail?: string): string {
    const lower = (toolName || '').toLowerCase()
    const suffix = detail ? `：${detail.slice(0, 26)}` : ''
    if (/websearch|web_search|search_web/.test(lower)) return `联网检索资料${suffix}`
    if (/webfetch|web_fetch|fetch_webpage/.test(lower)) return `查阅网页资料${suffix}`
    if (/write|edit|patch|create|modify|propose_file_edit/.test(lower)) return `撰写/修订作品文档${suffix}`
    if (/read|list|glob|grep/.test(lower)) return `查阅作品设定${suffix}`
    return `调用 ${toolName}${suffix}`
  }

  private applyMemberStepDirectives(
    session: AgentSessionRecord,
    member: SwarmMemberRecord,
    rawText: string,
    onStreamEvent?: (ev: StreamChunkEvent) => void
  ): void {
    const directives = parseAgentStepDirectives(rawText)
    if (directives.length === 0 || !session.liveWorkflowSteps) return
    const now = Date.now()
    for (const d of directives) {
      if (d.action === 'add') {
        const step: WorkflowStepRecord = {
          id: d.id || `wf_agent_${now}_${crypto.randomBytes(2).toString('hex')}`,
          title: d.title,
          status: 'pending',
          ownerRole: member.role,
          ownerName: member.displayName,
          detail: d.detail
        }
        session.liveWorkflowSteps.push(step)
      } else {
        let target: WorkflowStepRecord | undefined
        if (d.id) {
          target = session.liveWorkflowSteps.find((s) => s.id === d.id)
        }
        if (!target) {
          for (let i = session.liveWorkflowSteps.length - 1; i >= 0; i--) {
            const candidate = session.liveWorkflowSteps[i]
            if (candidate.ownerRole === member.role && candidate.status !== 'completed') {
              target = candidate
              break
            }
          }
        }
        if (!target) {
          for (let i = session.liveWorkflowSteps.length - 1; i >= 0; i--) {
            if (session.liveWorkflowSteps[i].ownerRole === member.role) {
              target = session.liveWorkflowSteps[i]
              break
            }
          }
        }
        if (target) {
          target.title = d.title
          if (d.detail) target.detail = d.detail
          if (d.action === 'complete') {
            target.status = 'completed'
            target.finishedAt = now
            if (target.startedAt) target.durationMs = Math.max(now - target.startedAt, 1)
          } else if (d.action === 'revise') {
            target.status = 'revise'
          }
        }
      }
    }
    this.persistAndEmit(session)
    onStreamEvent?.({
      requestId: `wf_${now}`,
      type: 'workflow_steps',
      steps: session.liveWorkflowSteps.map((s) => ({ ...s })),
      swarmSessionId: session.id,
      memberRole: member.role,
      memberId: member.id,
      memberName: member.displayName
    })
  }

  private requireSession(sessionId: string): AgentSessionRecord {
    const session = this.store.getAgentSession(sessionId)
    if (!session) {
      throw new Error(`未找到创作会话：${sessionId}`)
    }
    if (session.permission) {
      this.guard.setPolicy(session.id, session.permission)
    }
    return session
  }

  private ensureMember(
    session: AgentSessionRecord,
    role: SwarmMemberRole,
    selectionOverride?: AgentSelection
  ): SwarmMemberRecord {
    const existing = session.members.find((m) => m.role === role && m.state !== 'killed')
    if (existing) return existing

    const member: SwarmMemberRecord = {
      id: `mem_${role}_${crypto.randomBytes(3).toString('hex')}`,
      role,
      displayName: ROLE_DISPLAY_NAMES[role],
      avatarId: pickBalancedAvatar(role, session.members),
      state: 'waiting',
      selection: selectionOverride ? { ...selectionOverride } : { ...session.coordinatorSelection },
      roundCount: 0,
      transcript: [],
      updatedAt: Date.now()
    }
    session.members.push(member)
    return member
  }

  private pushBoardMessage(
    session: AgentSessionRecord,
    msg: Omit<SwarmBoardMessage, 'id' | 'sessionId' | 'timestamp'>
  ): SwarmBoardMessage {
    const record: SwarmBoardMessage = {
      id: `bm_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
      sessionId: session.id,
      timestamp: Date.now(),
      ...msg
    }
    session.boardMessages.push(record)
    if (session.boardMessages.length > 300) {
      session.boardMessages.splice(0, session.boardMessages.length - 300)
    }
    return record
  }

  private resolveMemberSupportedReasoning(selection: AgentSelection): ReasoningLevel[] {
    const baseId = parseModelEffortVariant(selection.model || '').baseId
    const overrideKey = `${selection.backendId}::${baseId}`
    const userOverride = this.store.getConfig().modelReasoningOverrides?.[overrideKey]
    if (userOverride && userOverride.length > 0) {
      return sortReasoningLevels(userOverride)
    }
    const preset = API_PROVIDER_PRESETS.find((p) => p.id === selection.backendId)
    const mapped = preset?.modelReasoningMap?.[baseId]
    if (mapped && mapped.length > 0) {
      return sortReasoningLevels(mapped)
    }
    const secretLevels = this.store.getApiSecrets()[selection.backendId]?.supportedReasoning
    if (secretLevels && secretLevels.length > 0) {
      return sortReasoningLevels(secretLevels)
    }
    return sortReasoningLevels(
      inferDefaultReasoningLevels(selection.backendId, selection.model, preset?.thinkingSupport)
    )
  }

  private resolveMemberContextWindow(selection: AgentSelection): number {
    const explicit =
      selection.contextWindowOverride ||
      this.store.getConfig().cliContextWindows?.[selection.backendId] ||
      this.store.getApiSecrets()[selection.backendId]?.contextWindowTokens
    return resolveContextWindow(selection.backendId, selection.model, explicit)
  }

  private getUncompactedCoordinatorMessages(
    messages: ChatMessage[],
    compactedThroughId?: string
  ): ChatMessage[] {
    const eligible = messages.filter(
      (m) =>
        (m.role === 'user' || m.role === 'assistant') &&
        m.content.trim().length > 0 &&
        m.kind !== 'project-card' &&
        m.kind !== 'compaction-notice' &&
        !(m.role === 'user' && parseCompactSlashCommand(m.content) !== null)
    )
    if (!compactedThroughId) return eligible
    const watermarkIdx = eligible.findIndex((m) => m.id === compactedThroughId)
    if (watermarkIdx === -1) return eligible
    return eligible.slice(watermarkIdx + 1)
  }

  private buildCoordinatorPriorTurns(messages: ChatMessage[]): string[] {
    // Strictly index-independent per-message formatting so prior turns never mutate as new turns arrive.
    return messages.map((m) => {
      const label = m.role === 'user' ? '作者' : '总管'
      const clean = stripAgentMarkupForDisplay(m.content)
      const text = formatImmutableEntryText(clean, 2400)
      return `${label}：${text}`
    })
  }

  private buildCoordinatorHistoryMessages(
    summaryText: string | undefined,
    messages: ChatMessage[]
  ): AgentHistoryMessage[] {
    const raw: AgentHistoryMessage[] = []
    if (summaryText?.trim()) {
      raw.push({
        role: 'user',
        content: `【已压缩的会话记忆摘要】\n${summaryText.trim()}`
      })
      raw.push({
        role: 'assistant',
        content: '已载入历史记忆摘要，请继续。'
      })
    }
    for (const m of messages) {
      const clean = stripAgentMarkupForDisplay(m.content)
      const text = formatImmutableEntryText(clean, 2400)
      if (!text) continue
      raw.push({
        role: m.role === 'assistant' ? 'assistant' : 'user',
        content: text
      })
    }
    return normalizeHistoryMessages(raw)
  }

  private async runCompactionLlm(params: {
    session: AgentSessionRecord
    member: SwarmMemberRecord
    previousSummary?: string
    items: Array<{ label: string; content: string }>
    projectTitle?: string
    focusInstructions?: string
  }): Promise<string> {
    const turnsText = params.items
      .map((item) => `[${item.label}]\n${microPruneTurnContent(item.content, 1600)}`)
      .join('\n\n')
    const prompts = buildRoleCompactionPrompts({
      role: params.member.role,
      displayName: params.member.displayName,
      previousSummary: params.previousSummary,
      turnsText,
      projectTitle: params.projectTitle,
      focusInstructions: params.focusInstructions
    })

    const supported = this.resolveMemberSupportedReasoning(params.member.selection)
    const compactReasoning = selectCompactionReasoning(supported)
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(new Error('Compaction timeout')), 45_000)

    try {
      const res = await this.runAgentFn({
        sessionId: params.session.id,
        member: params.member,
        selection: {
          ...params.member.selection,
          reasoning: compactReasoning
        },
        systemPrompt: prompts.systemPrompt,
        userPrompt: prompts.userPrompt,
        pureDialogue: true,
        webSearchEnabled: false,
        projectRoot: params.session.activeProjectRoot,
        signal: controller.signal
      })
      const rawText = typeof res === 'string' ? res : res.fullText
      const cleaned = stripAgentMarkupPreservingMarkdown(rawText || '').trim()
      if (cleaned.length >= 16) {
        return cleaned.slice(0, 3200)
      }
    } catch {
      // Deterministic extractive fallback below ensures compaction never blocks workflow
    } finally {
      clearTimeout(timer)
    }

    return buildDeterministicCompactionSummary({
      role: params.member.role,
      displayName: params.member.displayName,
      previousSummary: params.previousSummary,
      items: params.items,
      focusInstructions: params.focusInstructions
    })
  }

  private async compactCoordinatorContext(
    session: AgentSessionRecord,
    opts: {
      trigger: 'auto' | 'manual'
      focusInstructions?: string
      allMessages?: ChatMessage[]
      keepRecent?: number
      onStreamEvent?: (ev: StreamChunkEvent) => void
    }
  ): Promise<CompactedContextRecord | null> {
    const coordinator = this.ensureMember(session, 'coordinator', session.coordinatorSelection)
    const sourceMessages = opts.allMessages ?? session.messages
    const prev = session.compactedContext ?? null
    const eligible = this.getUncompactedCoordinatorMessages(
      sourceMessages,
      prev?.compactedThroughMessageId
    )
    if (eligible.length === 0) return null

    const desiredKeep =
      opts.keepRecent ??
      (opts.trigger === 'manual'
        ? eligible.length >= 4
          ? 2
          : 0
        : DEFAULT_KEEP_RECENT_COORDINATOR_MESSAGES)
    const effectiveKeep =
      eligible.length <= desiredKeep
        ? eligible.length >= 2
          ? Math.max(1, Math.floor(eligible.length / 2))
          : 0
        : desiredKeep

    const toCompact = effectiveKeep > 0 ? eligible.slice(0, eligible.length - effectiveKeep) : eligible
    const keptTail = effectiveKeep > 0 ? eligible.slice(-effectiveKeep) : []
    if (toCompact.length === 0) return null

    const windowTokens = this.resolveMemberContextWindow(coordinator.selection)
    const previousSummary = prev?.summary?.trim() || ''
    const rawBeforeText = [
      previousSummary,
      ...eligible.map((m) => `${m.role === 'user' ? '作者' : '总管'}：${microPruneTurnContent(m.content, 2400)}`)
    ]
      .filter(Boolean)
      .join('\n\n')
    const rawTokens = estimateCjkTokens(rawBeforeText)
    const reportedTokens =
      (coordinator.telemetry?.contextWindowTokens === windowTokens
        ? coordinator.telemetry.contextUsedTokens
        : 0) ||
      (session.telemetry?.contextWindowTokens === windowTokens
        ? session.telemetry.contextUsedTokens
        : 0)
    const beforeTokens = Math.max(rawTokens, reportedTokens)
    const projectTitle =
      session.creationParams.projectTitle ||
      (session.activeProjectRoot ? this.resolveProjectTitle(session.activeProjectRoot) : session.title)

    const summary = await this.runCompactionLlm({
      session,
      member: coordinator,
      previousSummary,
      items: toCompact.map((m) => ({
        label: m.role === 'user' ? '作者' : '总管',
        content: m.content
      })),
      projectTitle,
      focusInstructions: opts.focusInstructions
    })

    const afterText = [
      summary,
      ...keptTail.map((m) => `${m.role === 'user' ? '作者' : '总管'}：${stripAgentMarkupForDisplay(m.content).slice(0, 900)}`)
    ]
      .filter(Boolean)
      .join('\n\n')
    const afterTokens = estimateCjkTokens(afterText)
    const beforeRatio = windowTokens > 0 ? Number(Math.min(1, beforeTokens / windowTokens).toFixed(4)) : 0
    const afterRatio = windowTokens > 0 ? Number(Math.min(1, afterTokens / windowTokens).toFixed(4)) : 0

    const record: CompactedContextRecord = {
      summary,
      compactedThroughMessageId: toCompact[toCompact.length - 1].id,
      compactedTurnCount: (prev?.compactedTurnCount ?? 0) + toCompact.length,
      beforeTokens,
      afterTokens,
      contextWindowTokens: windowTokens,
      beforeRatio,
      afterRatio,
      trigger: opts.trigger,
      focusInstructions: opts.focusInstructions,
      compactionCount: (prev?.compactionCount ?? 0) + 1,
      updatedAt: Date.now()
    }

    session.compactedContext = record
    session.dshSessionId = undefined
    coordinator.sessionId = undefined
    coordinator.systemPromptHash = undefined
    coordinator.compactedMemory = { ...record }
    coordinator.transcript = keptTail.map((m) => ({
      role: m.role as 'user' | 'assistant',
      content: stripAgentMarkupForDisplay(m.content).trim() || m.content,
      timestamp: m.timestamp
    }))

    const postTelemetry = this.tokenMeter.recordEstimatedUsage({
      backendId: coordinator.selection.backendId,
      model: coordinator.selection.model,
      contextWindowTokens: windowTokens,
      promptTokensEstimate: afterTokens,
      outputTokensEstimate: 0,
      sessionId: session.id,
      sourceLabel: `已压缩上下文（${Math.round(afterRatio * 100)}%）`
    })
    coordinator.telemetry = postTelemetry
    session.telemetry = postTelemetry
    opts.onStreamEvent?.({
      requestId: `compact_tel_${Date.now()}`,
      type: 'telemetry',
      telemetry: postTelemetry,
      swarmSessionId: session.id,
      memberRole: 'coordinator',
      memberId: coordinator.id,
      memberName: coordinator.displayName
    })

    return record
  }

  private async compactMemberContext(
    session: AgentSessionRecord,
    member: SwarmMemberRecord,
    opts: {
      trigger: 'auto' | 'manual'
      focusInstructions?: string
      excludeTrailingEntry?: boolean
      keepRecent?: number
    }
  ): Promise<CompactedContextRecord | null> {
    const trailing = opts.excludeTrailingEntry
      ? member.transcript[member.transcript.length - 1]
      : undefined
    const candidates = opts.excludeTrailingEntry
      ? member.transcript.slice(0, -1)
      : [...member.transcript]
    if (candidates.length === 0) return null

    const desiredKeep =
      opts.keepRecent ??
      (opts.trigger === 'manual'
        ? candidates.length >= 4
          ? 2
          : 0
        : DEFAULT_KEEP_RECENT_MEMBER_ENTRIES)
    const effectiveKeep =
      candidates.length <= desiredKeep
        ? candidates.length >= 2
          ? Math.max(1, Math.floor(candidates.length / 2))
          : 0
        : desiredKeep

    const toCompact =
      effectiveKeep > 0 ? candidates.slice(0, candidates.length - effectiveKeep) : candidates
    const keptTail = effectiveKeep > 0 ? candidates.slice(-effectiveKeep) : []
    if (toCompact.length === 0) return null

    const windowTokens = this.resolveMemberContextWindow(member.selection)
    const prev = member.compactedMemory ?? null
    const previousSummary = prev?.summary?.trim() || ''
    const rawBeforeText = [
      previousSummary,
      ...candidates.map((e) => e.content)
    ]
      .filter(Boolean)
      .join('\n\n')
    const rawTokens = estimateCjkTokens(rawBeforeText)
    const reportedTokens =
      member.telemetry?.contextWindowTokens === windowTokens ? member.telemetry.contextUsedTokens : 0
    const beforeTokens = Math.max(rawTokens, reportedTokens)
    const projectTitle =
      session.creationParams.projectTitle ||
      (session.activeProjectRoot ? this.resolveProjectTitle(session.activeProjectRoot) : session.title)

    const summary = await this.runCompactionLlm({
      session,
      member,
      previousSummary,
      items: toCompact.map((e) => ({
        label: e.role === 'user' ? '指令' : e.role === 'assistant' ? member.displayName : '系统',
        content: e.content
      })),
      projectTitle,
      focusInstructions: opts.focusInstructions
    })

    const afterText = [summary, ...keptTail.map((e) => e.content)].filter(Boolean).join('\n\n')
    const afterTokens = estimateCjkTokens(afterText)
    const beforeRatio = windowTokens > 0 ? Number(Math.min(1, beforeTokens / windowTokens).toFixed(4)) : 0
    const afterRatio = windowTokens > 0 ? Number(Math.min(1, afterTokens / windowTokens).toFixed(4)) : 0

    const record: CompactedContextRecord = {
      summary,
      compactedTurnCount: (prev?.compactedTurnCount ?? 0) + toCompact.length,
      beforeTokens,
      afterTokens,
      contextWindowTokens: windowTokens,
      beforeRatio,
      afterRatio,
      trigger: opts.trigger,
      focusInstructions: opts.focusInstructions,
      compactionCount: (prev?.compactionCount ?? 0) + 1,
      updatedAt: Date.now()
    }

    member.compactedMemory = record
    member.sessionId = undefined
    member.systemPromptHash = undefined
    member.transcript = trailing ? [...keptTail, trailing] : [...keptTail]
    member.telemetry = this.tokenMeter.recordEstimatedUsage({
      backendId: member.selection.backendId,
      model: member.selection.model,
      contextWindowTokens: windowTokens,
      promptTokensEstimate: afterTokens,
      outputTokensEstimate: 0,
      sessionId: session.id,
      sourceLabel: `${member.displayName} 已压缩记忆（${Math.round(afterRatio * 100)}%）`
    })
    member.updatedAt = Date.now()

    this.pushBoardMessage(session, {
      fromId: member.id,
      fromName: member.displayName,
      fromRole: member.role,
      fromAvatarId: member.avatarId,
      toId: 'all',
      toName: '创作组全员',
      toRole: 'all',
      kind: 'system',
      modelLabel: `${member.selection.backendId}/${member.selection.model}`,
      content: `${opts.trigger === 'auto' ? '上下文达阈值，已自动压缩' : '已手动压缩'}「${member.displayName}」历史工作记忆（${Math.round(beforeRatio * 100)}% → ${Math.round(afterRatio * 100)}%）。`
    })

    return record
  }

  async compactSessionContext(input: CompactSessionContextInput): Promise<{
    session: AgentSessionRecord
    notice: CompactionNoticePayload | null
  }> {
    const session = this.requireSession(input.sessionId)
    const trigger = input.trigger ?? 'manual'
    const targets: SwarmMemberRecord[] = []

    if (input.targetMemberId) {
      const found = session.members.find((m) => m.id === input.targetMemberId && m.state !== 'killed')
      if (found) targets.push(found)
    } else if (input.targetRole && input.targetRole !== 'all') {
      if (input.targetRole === 'coordinator') {
        targets.push(this.ensureMember(session, 'coordinator', session.coordinatorSelection))
      } else {
        const found = session.members.find(
          (m) => m.role === input.targetRole && m.state !== 'killed'
        )
        if (found) targets.push(found)
      }
    } else {
      const coord = this.ensureMember(session, 'coordinator', session.coordinatorSelection)
      targets.push(coord)
      for (const m of session.members) {
        if (m.role !== 'coordinator' && m.state !== 'killed' && m.transcript.length > 0) {
          targets.push(m)
        }
      }
    }

    let coordRecord: CompactedContextRecord | null = null
    const memberResults: Array<{ member: SwarmMemberRecord; record: CompactedContextRecord }> = []

    for (const target of targets) {
      input.onStreamEvent?.({
        requestId: `compact_status_${Date.now()}`,
        type: 'status',
        status: `正在压缩「${target.displayName}」的上下文记忆…`,
        swarmSessionId: session.id,
        memberRole: target.role,
        memberId: target.id,
        memberName: target.displayName
      })

      if (target.role === 'coordinator') {
        const rec = await this.compactCoordinatorContext(session, {
          trigger,
          focusInstructions: input.focusInstructions,
          onStreamEvent: input.onStreamEvent
        })
        if (rec) {
          coordRecord = rec
          this.lastCompactedTurnMarker.set(`${session.id}::coordinator`, session.messages.length)
        }
      } else {
        const rec = await this.compactMemberContext(session, target, {
          trigger,
          focusInstructions: input.focusInstructions
        })
        if (rec) {
          memberResults.push({ member: target, record: rec })
          this.lastCompactedTurnMarker.set(`${session.id}::${target.id}`, target.roundCount)
        }
      }
    }

    if (!coordRecord && memberResults.length === 0) {
      if (trigger === 'manual') {
        session.messages.push({
          id: `msg_cmp_empty_${Date.now()}`,
          role: 'assistant',
          kind: 'text',
          content: '当前会话与各协作者尚无足够历史轮次需要压缩（可继续创作后再使用 `/compact`）。',
          timestamp: Date.now()
        })
        this.persistAndEmit(session)
      }
      return { session, notice: null }
    }

    const totalBeforeTokens =
      (coordRecord?.beforeTokens ?? 0) +
      memberResults.reduce((sum, item) => sum + item.record.beforeTokens, 0)
    const totalAfterTokens =
      (coordRecord?.afterTokens ?? 0) +
      memberResults.reduce((sum, item) => sum + item.record.afterTokens, 0)
    const primaryRec = coordRecord ?? memberResults[0].record
    const targetRoles: SwarmMemberRole[] = [
      ...(coordRecord ? (['coordinator'] as SwarmMemberRole[]) : []),
      ...memberResults.map((r) => r.member.role)
    ]
    const targetNames: string[] = [
      ...(coordRecord ? [ROLE_DISPLAY_NAMES.coordinator] : []),
      ...memberResults.map((r) => r.member.displayName)
    ]
    const summaryBlocks = [
      ...(coordRecord ? [coordRecord.summary] : []),
      ...memberResults.map((r) => `【${r.member.displayName}】\n${r.record.summary}`)
    ]

    const notice: CompactionNoticePayload = {
      id: `cmp_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
      trigger,
      targetRoles,
      targetNames,
      beforeTokens: totalBeforeTokens,
      afterTokens: totalAfterTokens,
      contextWindowTokens: primaryRec.contextWindowTokens,
      beforeRatio: primaryRec.beforeRatio,
      afterRatio: primaryRec.afterRatio,
      compactedTurnCount:
        (coordRecord?.compactedTurnCount ?? 0) +
        memberResults.reduce((sum, item) => sum + item.record.compactedTurnCount, 0),
      summary: summaryBlocks.join('\n\n'),
      ...(input.focusInstructions ? { focusInstructions: input.focusInstructions } : {}),
      timestamp: Date.now()
    }

    session.messages.push({
      id: `msg_cmp_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
      role: 'assistant',
      kind: 'compaction-notice',
      compactionCard: notice,
      content: '',
      timestamp: Date.now()
    })

    this.pushBoardMessage(session, {
      fromId: 'coordinator',
      fromName: ROLE_DISPLAY_NAMES.coordinator,
      fromRole: 'coordinator',
      toId: 'all',
      toName: '创作组全员',
      toRole: 'all',
      kind: 'system',
      content: `${trigger === 'manual' ? '已执行 `/compact` 上下文压缩' : '已自动压缩上下文'}（涉及：${targetNames.join('、')}，估算 ${totalBeforeTokens.toLocaleString()} → ${totalAfterTokens.toLocaleString()} tokens）。`
    })

    return { session: this.persistAndEmit(session), notice }
  }

  private buildAvailableModelsNote(session: AgentSessionRecord): string {
    const secrets = this.store.getApiSecrets()
    const ready: string[] = []
    for (const preset of API_PROVIDER_PRESETS) {
      const s = secrets[preset.id]
      if (s?.enabled && (s.apiKey || preset.id === 'api-ollama')) {
        const models = s.models?.length ? s.models : preset.defaultModels
        ready.push(`${preset.id}: [${models.join(', ')}]`)
      }
    }
    for (const m of session.members) {
      if (m.state !== 'killed') {
        const entry = `${m.selection.backendId}/${m.selection.model} (reasoning=${m.selection.reasoning})`
        if (!ready.includes(entry)) {
          ready.push(`${m.displayName}当前=${entry}`)
        }
      }
    }
    return ready.length > 0 ? ready.join('；') : '当前无额外已就绪 API 模型'
  }

  private async invokeMember(params: {
    session: AgentSessionRecord
    member: SwarmMemberRecord
    systemPrompt: string
    userPrompt: string
    historyMessages?: AgentHistoryMessage[]
    deltaUserPrompt?: string
    transcriptUserContent?: string
    skipTranscriptHistory?: boolean
    imageAttachments?: ChatImageAttachment[]
    pureDialogue?: boolean
    readOnlyTools?: boolean
    webSearchEnabled?: boolean
    taskTitle?: string
    onStreamEvent?: (ev: StreamChunkEvent) => void
  }): Promise<{
    fullText: string
    thinkingText: string
    telemetry: AgentTelemetrySnapshot
    toolLogs: ChatToolLogItem[]
    durationMs: number
  }> {
    const { session, member } = params
    if (member.state === 'killed') {
      throw new Error(`成员「${member.displayName}」已被终止，无法继续执行。`)
    }
    if (params.onStreamEvent) {
      this.timerStreamCallbacks.set(session.id, params.onStreamEvent)
    }

    const key = this.controllerKey(session.id, member.id)
    const prev = this.activeControllers.get(key)
    prev?.abort()
    let controller = new AbortController()
    this.activeControllers.set(key, controller)

    member.state = 'working'
    member.currentTaskTitle = params.taskTitle
    member.lastError = undefined
    member.updatedAt = Date.now()
    member.transcript.push({
      role: 'user',
      content: params.transcriptUserContent ?? params.deltaUserPrompt ?? params.userPrompt,
      timestamp: Date.now()
    })
    this.persistAndEmit(session)

    const startedAt = Date.now()
    let collectedToolLogs: ChatToolLogItem[] = []
    const recordToolEvent = (ev: StreamChunkEvent) => {
      const now = Date.now()
      if (ev.type === 'tool_call') {
        if (ev.toolCallId) {
          const existing = collectedToolLogs.find((t) => t.id === ev.toolCallId)
          if (existing) {
            if (ev.argsPreview && !existing.detail) existing.detail = ev.argsPreview
            return
          }
        }
        collectedToolLogs.push({
          id: ev.toolCallId,
          toolName: ev.toolName,
          detail: ev.argsPreview || '',
          status: 'running',
          startedAt: now
        })
      } else if (ev.type === 'tool_result') {
        let match: ChatToolLogItem | undefined
        if (ev.toolCallId) {
          match = collectedToolLogs.find((t) => t.id === ev.toolCallId)
        }
        if (!match) {
          for (let i = collectedToolLogs.length - 1; i >= 0; i--) {
            if (collectedToolLogs[i].toolName === ev.toolName && collectedToolLogs[i].status === 'running') {
              match = collectedToolLogs[i]
              break
            }
          }
        }
        if (match) {
          match.status = ev.isError ? 'error' : 'done'
          match.finishedAt = now
          if (!match.detail && ev.summary) match.detail = ev.summary
        } else {
          collectedToolLogs.push({
            id: ev.toolCallId,
            toolName: ev.toolName,
            detail: ev.summary || '已完成',
            status: ev.isError ? 'error' : 'done',
            startedAt: now,
            finishedAt: now
          })
        }
      }
    }

    const supportedLevels = this.resolveMemberSupportedReasoning(member.selection)
    let activeReasoning: ReasoningLevel = member.selection.reasoning
    const attemptedReasoningLevels: ReasoningLevel[] = []
    const maxStepDowns = 3
    let retryGuidance = ''

    const pendingUserEntry = member.transcript[member.transcript.length - 1]
    try {
      // Drain pending steering notes targeted at this member (or broadcast to all)
      const pendingSteering = (session.steeringNotes ?? []).filter(
        (n) => n.status === 'pending' && (!n.targetMemberId || n.targetMemberId === member.id)
      )
      const latestSession = this.store.getAgentSession(session.id)
      const latestPendingSteering = (latestSession?.steeringNotes ?? []).filter(
        (n) => n.status === 'pending' && (!n.targetMemberId || n.targetMemberId === member.id)
      )
      const steeringMap = new Map<string, SteeringUserMessage>()
      for (const n of [...pendingSteering, ...latestPendingSteering]) {
        steeringMap.set(n.id, n)
      }
      const steeringToApply = Array.from(steeringMap.values())
      if (steeringToApply.length > 0) {
        const appliedIds = new Set(steeringToApply.map((n) => n.id))
        session.steeringNotes = (session.steeringNotes ?? []).map((n) =>
          appliedIds.has(n.id) ? { ...n, status: 'applied' } : n
        )
        this.persistAndEmit(session)
      }

      const steeringBlock =
        steeringToApply.length > 0
          ? `【作者中途插话引导（最高优先级，请立即按此调整）】\n${steeringToApply
              .map((n, idx) => `${idx + 1}. ${n.content}`)
              .join('\n')}`
          : ''

      const buildEffectivePrompt = (ctxText: string): string => {
        const parts: string[] = []
        if (ctxText) parts.push(`【你在本会话中的历史工作记忆】\n${ctxText}`)
        parts.push(ctxText ? `【本轮新指令】\n${params.userPrompt}` : params.userPrompt)
        if (steeringBlock) parts.push(steeringBlock)
        return parts.join('\n\n')
      }

      const appendTrailingBlock = (base: string, tail: string): string =>
        tail ? (base ? `${base}\n\n${tail}` : tail) : base

      let priorContext = ''
      let effectiveHistoryMessages: AgentHistoryMessage[] = []
      let effectiveUserPrompt = ''
      let effectiveDeltaPrompt = ''

      if (params.skipTranscriptHistory) {
        effectiveHistoryMessages = params.historyMessages ? [...params.historyMessages] : []
        effectiveUserPrompt = appendTrailingBlock(params.userPrompt, steeringBlock)
        effectiveDeltaPrompt = appendTrailingBlock(
          params.deltaUserPrompt ?? params.userPrompt,
          steeringBlock
        )
      } else {
        const priorEntries = member.transcript.slice(0, -1)
        priorContext = formatTranscriptContext({
          ...member,
          transcript: priorEntries
        })
        effectiveHistoryMessages = buildMemberHistoryMessages(member, priorEntries)
        effectiveUserPrompt = buildEffectivePrompt(priorContext)
        effectiveDeltaPrompt = appendTrailingBlock(
          params.deltaUserPrompt ?? params.userPrompt,
          steeringBlock
        )
      }

      if (member.role !== 'coordinator') {
        const memberWindow = this.resolveMemberContextWindow(member.selection)
        const priorEntriesCount = member.transcript.slice(0, -1).length
        const projectedTokens = estimateCjkTokens(
          `${params.systemPrompt}\n${effectiveUserPrompt}`
        )
        const projectedRatio = memberWindow > 0 ? projectedTokens / memberWindow : 0
        const markerKey = `${session.id}::${member.id}`
        const lastMarker = this.lastCompactedTurnMarker.get(markerKey) ?? -1
        const allowAuto = member.roundCount - lastMarker >= 1 || projectedRatio >= 0.92
        if (
          allowAuto &&
          shouldAutoCompact({
            projectedPromptTokens: projectedTokens,
            lastReportedRatio: member.telemetry?.contextUsageRatio,
            contextWindowTokens: memberWindow,
            threshold: this.autoCompactThreshold,
            compactableItemCount: priorEntriesCount
          })
        ) {
          params.onStreamEvent?.({
            requestId: `compact_pre_${Date.now()}`,
            type: 'status',
            status: `${member.displayName}上下文接近 ${Math.round(this.autoCompactThreshold * 100)}%，正在自动压缩历史记忆…`,
            swarmSessionId: session.id,
            memberRole: member.role,
            memberId: member.id,
            memberName: member.displayName
          })
          const compacted = await this.compactMemberContext(session, member, {
            trigger: 'auto',
            excludeTrailingEntry: true
          })
          if (compacted) {
            this.lastCompactedTurnMarker.set(markerKey, member.roundCount)
            if (
              pendingUserEntry &&
              member.transcript[member.transcript.length - 1] !== pendingUserEntry
            ) {
              member.transcript.push(pendingUserEntry)
            }
            this.persistAndEmit(session)
            const refreshedPrior = member.transcript.slice(0, -1)
            priorContext = formatTranscriptContext({
              ...member,
              transcript: refreshedPrior
            })
            effectiveHistoryMessages = buildMemberHistoryMessages(member, refreshedPrior)
            effectiveUserPrompt = buildEffectivePrompt(priorContext)
          }
        }
      }

      const effectiveWebSearch =
        params.webSearchEnabled ?? this.store.getConfig().webSearchEnabled ?? false

      let rawResult: InsGroupRunAgentResult | string = ''
      let attemptPrompt = effectiveUserPrompt
      let nativeResumeFallbackUsed = false
      const effectiveSystemPrompt =
        member.role !== 'coordinator' &&
        !params.pureDialogue &&
        !params.systemPrompt.includes('【墨枢无头创作输出约束')
          ? `${CREW_DIRECT_OUTPUT_GUARD}\n\n${params.systemPrompt}`
          : params.systemPrompt
      const sysHash = hashSystemPrompt(effectiveSystemPrompt)
      let lastUsedNativeResume = false

      const normalizeRawResult = (raw: InsGroupRunAgentResult | string): InsGroupRunAgentResult => {
        const base: InsGroupRunAgentResult =
          typeof raw === 'string' ? { fullText: raw, thinkingText: '' } : { ...raw }
        const { text, thinking } = extractThinkingTags(base.fullText ?? '')
        let nextThinking = base.thinkingText ?? ''
        if (thinking && !nextThinking.includes(thinking.trim())) {
          nextThinking = nextThinking ? `${nextThinking}\n${thinking}` : thinking
        }
        return {
          ...base,
          fullText: text,
          thinkingText: nextThinking
        }
      }

      while (true) {
        attemptedReasoningLevels.push(activeReasoning)
        collectedToolLogs = []
        const trimmedRetry = retryGuidance.trim()
        // Keep retryGuidance at the END so prior static history prefix remains cache-identical on retry.
        attemptPrompt = trimmedRetry
          ? `${effectiveUserPrompt}\n\n${trimmedRetry}`
          : effectiveUserPrompt
        const attemptDeltaPrompt = trimmedRetry
          ? `${effectiveDeltaPrompt}\n\n${trimmedRetry}`
          : effectiveDeltaPrompt

        const canResumeNative =
          !nativeResumeFallbackUsed &&
          Boolean(member.sessionId) &&
          member.systemPromptHash === sysHash &&
          supportsNativeCliSessionResume(member.selection.backendId)
        lastUsedNativeResume = canResumeNative

        let emittedTextChars = 0
        let monitorTriggered = null as MonitorAnomalyEvent | null
        let pendingStepDown = null as {
          anomaly: MonitorAnomalyEvent
          nextReasoning: ReasoningLevel
        } | null

        const adaptiveLimit = resolveAdaptiveThinkingOverflowLimit(
          activeReasoning,
          this.monitorConfig?.maxThinkingCharsWithoutText
        )
        const adaptiveIdleTimeoutMs =
          this.monitorConfig?.idleTimeoutMs !== undefined
            ? this.monitorConfig.idleTimeoutMs
            : activeReasoning === 'high' || activeReasoning === 'xhigh' || activeReasoning === 'max'
              ? 300_000
              : 180_000

        const watchdog = new MemberWatchdog({
          ...this.monitorConfig,
          idleTimeoutMs: adaptiveIdleTimeoutMs,
          maxThinkingCharsWithoutText: adaptiveLimit,
          onAnomaly: (anomaly) => {
            const nextReasoning =
              emittedTextChars < 40 &&
              attemptedReasoningLevels.length <= maxStepDowns &&
              anomaly.kind !== 'text-loop'
                ? stepDownReasoningLevel(activeReasoning, supportedLevels)
                : null

            if (nextReasoning !== null) {
              pendingStepDown = { anomaly, nextReasoning }
              controller.abort(new Error(`Monitor step-down (${anomaly.kind}): ${anomaly.message}`))
              return
            }

            monitorTriggered = anomaly
            this.abortedByMonitorKeys.set(key, anomaly)
            this.pushBoardMessage(session, {
              fromId: 'monitor',
              fromName: '监察哨',
              fromRole: 'monitor',
              toId: 'all',
              toName: '创作组全员',
              toRole: 'all',
              kind: 'system',
              modelLabel: `${member.selection.backendId}/${member.selection.model}`,
              content: `[监察哨告警] ${member.displayName} 触发异常熔断（${anomaly.kind}）：${anomaly.message}`
            })
            if (session.liveWorkflowSteps) {
              const activeStep = session.liveWorkflowSteps.find(
                (s) => s.ownerRole === member.role && s.status === 'in_progress'
              )
              if (activeStep) {
                activeStep.status = 'failed'
                activeStep.detail = anomaly.message
                activeStep.finishedAt = Date.now()
              }
            }
            const activeTask = [...session.tasks]
              .reverse()
              .find((t) => t.ownerRole === member.role && t.status === 'in_progress')
            if (activeTask) {
              activeTask.status = 'revise'
              activeTask.updatedAt = Date.now()
            }
            member.state = 'error'
            member.updatedAt = Date.now()
            this.persistAndEmit(session)
            controller.abort(new Error(`Monitor triggered (${anomaly.kind}): ${anomaly.message}`))
          }
        })
        watchdog.start()

        try {
          rawResult = await this.runAgentFn({
            sessionId: session.id,
            cliSessionId: canResumeNative ? member.sessionId : undefined,
            resumeNativeSession: canResumeNative,
            historyMessages:
              !canResumeNative && effectiveHistoryMessages.length > 0
                ? effectiveHistoryMessages
                : undefined,
            deltaUserPrompt: attemptDeltaPrompt,
            member: { ...member, selection: { ...member.selection, reasoning: activeReasoning } },
            selection: { ...member.selection, reasoning: activeReasoning },
            systemPrompt: effectiveSystemPrompt,
            userPrompt: canResumeNative ? attemptDeltaPrompt : attemptPrompt,
            imageAttachments: params.imageAttachments,
            pureDialogue: params.pureDialogue,
            readOnlyTools:
              params.readOnlyTools ?? (member.role === 'reviewer1' || member.role === 'reviewer2'),
            webSearchEnabled: effectiveWebSearch,
            projectRoot: session.activeProjectRoot,
            signal: controller.signal,
            onEvent: (ev) => {
              if (ev.type === 'thinking_delta') watchdog.feedThinking(ev.delta)
              else if (ev.type === 'text_delta') {
                emittedTextChars += ev.delta.length
                watchdog.feedText(ev.delta)
              } else {
                watchdog.feedActivity()
              }

              const enriched: StreamChunkEvent = {
                ...ev,
                swarmSessionId: ev.swarmSessionId ?? session.id,
                memberRole: ev.memberRole ?? member.role,
                memberId: ev.memberId ?? member.id,
                memberName: ev.memberName ?? member.displayName
              }
              recordToolEvent(enriched)
              params.onStreamEvent?.(enriched)
            }
          })
        } catch (attemptErr) {
          // If resuming an existing native CLI session failed (e.g. expired remote session),
          // transparently clear sessionId and retry once as a fresh session with full history.
          if (
            canResumeNative &&
            !nativeResumeFallbackUsed &&
            !controller.signal.aborted &&
            !pendingStepDown &&
            !this.preemptedPipelineSessionIds.has(session.id) &&
            !this.steeringAbortKeys.has(key) &&
            (member.state as string) !== 'killed' &&
            (member.state as string) !== 'stopped'
          ) {
            member.sessionId = undefined
            member.systemPromptHash = undefined
            nativeResumeFallbackUsed = true
            attemptedReasoningLevels.pop()
            controller = new AbortController()
            this.activeControllers.set(key, controller)
            continue
          }
          if (
            pendingStepDown &&
            !this.preemptedPipelineSessionIds.has(session.id) &&
            !this.steeringAbortKeys.has(key) &&
            (member.state as string) !== 'killed' &&
            (member.state as string) !== 'stopped'
          ) {
            const { anomaly, nextReasoning } = pendingStepDown
            this.pushBoardMessage(session, {
              fromId: 'monitor',
              fromName: '监察哨',
              fromRole: 'monitor',
              toId: 'all',
              toName: '创作组全员',
              toRole: 'all',
              kind: 'system',
              modelLabel: `${member.selection.backendId}/${member.selection.model}`,
              content: `[监察哨降档重试] ${member.displayName} 在「${REASONING_LABELS[activeReasoning]}」思考档位未产出有效正文（${anomaly.kind}：${anomaly.message}），自动降低一档至「${REASONING_LABELS[nextReasoning]}」重新执行本轮。`
            })
            member.state = 'working'
            member.updatedAt = Date.now()
            this.persistAndEmit(session)
            params.onStreamEvent?.({
              requestId: `retry_${Date.now()}`,
              type: 'status',
              status: `未产出正文，已自动降低一档思考（${REASONING_LABELS[nextReasoning]}）重跑本轮…`,
              swarmSessionId: session.id,
              memberRole: member.role,
              memberId: member.id,
              memberName: member.displayName
            })
            activeReasoning = nextReasoning
            retryGuidance =
              '\n\n【系统提示：上一轮在更高思考档位未输出正文，请精简思考并直接输出完整正文结果，不要重复推演，禁止调用写文件或终端命令工具。】'
            controller = new AbortController()
            this.activeControllers.set(key, controller)
            continue
          }
          if (
            !controller.signal.aborted &&
            !this.preemptedPipelineSessionIds.has(session.id) &&
            !this.steeringAbortKeys.has(key) &&
            (member.state as string) !== 'killed' &&
            (member.state as string) !== 'stopped' &&
            member.role !== 'coordinator' &&
            isEmptyOutputError(attemptErr) &&
            attemptedReasoningLevels.length <= maxStepDowns
          ) {
            const nextReasoning = stepDownReasoningLevel(activeReasoning, supportedLevels)
            if (nextReasoning !== null || attemptedReasoningLevels.length === 1) {
              const targetReasoning = nextReasoning ?? activeReasoning
              const reasonMsg = attemptErr instanceof Error ? attemptErr.message : String(attemptErr)
              this.pushBoardMessage(session, {
                fromId: 'monitor',
                fromName: '监察哨',
                fromRole: 'monitor',
                toId: 'all',
                toName: '创作组全员',
                toRole: 'all',
                kind: 'system',
                modelLabel: `${member.selection.backendId}/${member.selection.model}`,
                content:
                  nextReasoning !== null
                    ? `[监察哨降档重试] ${member.displayName} 在「${REASONING_LABELS[activeReasoning]}」档位未产出正文（${reasonMsg}），自动降低一档至「${REASONING_LABELS[targetReasoning]}」重试。`
                    : `[自动重试] ${member.displayName} 上一轮未返回正文（${reasonMsg}），已附加直出正文约束重跑本轮。`
              })
              member.state = 'working'
              member.updatedAt = Date.now()
              this.persistAndEmit(session)
              params.onStreamEvent?.({
                requestId: `retry_${Date.now()}`,
                type: 'status',
                status:
                  nextReasoning !== null
                    ? `未输出正文，已自动降低一档思考（${REASONING_LABELS[targetReasoning]}）重跑本轮…`
                    : '未输出正文，正在附加直出正文约束自动重试…',
                swarmSessionId: session.id,
                memberRole: member.role,
                memberId: member.id,
                memberName: member.displayName
              })
              activeReasoning = targetReasoning
              retryGuidance =
                '\n\n【系统强制纠偏：上一轮未输出有效文本。严禁调用任何写入文件或执行命令工具（write_to_file / replace_file_content / run_command 等），请直接将完整的 Markdown 文档作为本次回复的文本正文输出！】'
              controller = new AbortController()
              this.activeControllers.set(key, controller)
              continue
            }
          }
          throw attemptErr
        } finally {
          watchdog.stop()
        }

        if (
          pendingStepDown &&
          !this.preemptedPipelineSessionIds.has(session.id) &&
          !this.steeringAbortKeys.has(key) &&
          (member.state as string) !== 'killed' &&
          (member.state as string) !== 'stopped'
        ) {
          const { anomaly, nextReasoning } = pendingStepDown
          this.pushBoardMessage(session, {
            fromId: 'monitor',
            fromName: '监察哨',
            fromRole: 'monitor',
            toId: 'all',
            toName: '创作组全员',
            toRole: 'all',
            kind: 'system',
            modelLabel: `${member.selection.backendId}/${member.selection.model}`,
            content: `[监察哨降档重试] ${member.displayName} 在「${REASONING_LABELS[activeReasoning]}」思考档位未产出有效正文（${anomaly.kind}：${anomaly.message}），自动降低一档至「${REASONING_LABELS[nextReasoning]}」重新执行本轮。`
          })
          member.state = 'working'
          member.updatedAt = Date.now()
          this.persistAndEmit(session)
          params.onStreamEvent?.({
            requestId: `retry_${Date.now()}`,
            type: 'status',
            status: `未产出正文，已自动降低一档思考（${REASONING_LABELS[nextReasoning]}）重跑本轮…`,
            swarmSessionId: session.id,
            memberRole: member.role,
            memberId: member.id,
            memberName: member.displayName
          })
          activeReasoning = nextReasoning
          retryGuidance =
            '\n\n【系统提示：上一轮在更高思考档位未输出正文，请精简思考并直接输出完整正文结果，不要重复推演。】'
          controller = new AbortController()
          this.activeControllers.set(key, controller)
          continue
        }

        if (monitorTriggered || this.abortedByMonitorKeys.has(key)) {
          const anomaly = monitorTriggered ?? this.abortedByMonitorKeys.get(key)!
          this.abortedByMonitorKeys.delete(key)
          throw new PipelineAbortedError(
            'monitor',
            anomaly.message,
            member,
            anomaly,
            [...attemptedReasoningLevels]
          )
        }

        const candidateNorm = normalizeRawResult(rawResult)
        const hasThinkingOrIsWorker =
          Boolean((candidateNorm.thinkingText ?? '').trim()) || member.role !== 'coordinator'
        if (
          !controller.signal.aborted &&
          !(candidateNorm.fullText ?? '').trim() &&
          hasThinkingOrIsWorker &&
          attemptedReasoningLevels.length <= maxStepDowns
        ) {
          const nextReasoning = stepDownReasoningLevel(activeReasoning, supportedLevels)
          if (nextReasoning !== null) {
            this.pushBoardMessage(session, {
              fromId: 'monitor',
              fromName: '监察哨',
              fromRole: 'monitor',
              toId: 'all',
              toName: '创作组全员',
              toRole: 'all',
              kind: 'system',
              modelLabel: `${member.selection.backendId}/${member.selection.model}`,
              content: `[监察哨降档重试] ${member.displayName} 在「${REASONING_LABELS[activeReasoning]}」档位返回空正文，自动降低一档至「${REASONING_LABELS[nextReasoning]}」重新执行本轮。`
            })
            member.state = 'working'
            member.updatedAt = Date.now()
            this.persistAndEmit(session)
            params.onStreamEvent?.({
              requestId: `retry_${Date.now()}`,
              type: 'status',
              status: `模型未输出正文，已自动降低一档思考（${REASONING_LABELS[nextReasoning]}）重跑本轮…`,
              swarmSessionId: session.id,
              memberRole: member.role,
              memberId: member.id,
              memberName: member.displayName
            })
            activeReasoning = nextReasoning
            retryGuidance =
              '\n\n【系统提示：上一轮未输出正文，请精简思考并直接输出完整正文结果，不要留空。】'
            controller = new AbortController()
            this.activeControllers.set(key, controller)
            continue
          }
        }

        break
      }

      if (activeReasoning !== member.selection.reasoning) {
        member.selection = { ...member.selection, reasoning: activeReasoning }
      }

      const normalized = normalizeRawResult(rawResult)

      if (normalized.sessionId && supportsNativeCliSessionResume(member.selection.backendId)) {
        member.sessionId = normalized.sessionId
        member.systemPromptHash = sysHash
      } else if (!lastUsedNativeResume && member.sessionId && member.systemPromptHash !== sysHash) {
        member.sessionId = undefined
        member.systemPromptHash = undefined
      }

      const fullText = normalized.fullText ?? ''
      const thinkingText = normalized.thinkingText ?? ''
      const durationMs = Math.max(normalized.durationMs ?? Date.now() - startedAt, 1)

      const mergedToolLogs =
        normalized.toolLogs && normalized.toolLogs.length > 0
          ? normalized.toolLogs
          : collectedToolLogs.map((item) =>
              item.status === 'running' ? { ...item, status: 'done' as const, finishedAt: Date.now() } : item
            )

      const telemetry =
        normalized.telemetry ??
        this.tokenMeter.recordEstimatedUsage({
          backendId: member.selection.backendId,
          model: member.selection.model,
          contextWindowTokens: this.resolveMemberContextWindow(member.selection),
          promptText: `${params.systemPrompt}\n${attemptPrompt}`,
          outputText: fullText,
          thinkingText,
          durationMs,
          sessionId: session.id,
          sourceLabel: `${member.displayName} 估算统计`
        })

      member.telemetry = telemetry
      session.telemetry = telemetry
      member.transcript.push({
        role: 'assistant',
        content: fullText,
        timestamp: Date.now()
      })
      member.roundCount += 1
      member.lastOutputSnippet = fullText.trim().slice(0, 180)
      member.state = 'waiting'
      member.currentTaskTitle = undefined
      member.lastError = undefined
      member.updatedAt = Date.now()
      this.persistAndEmit(session)

      // Schedule autonomous timer directives & step customizations emitted by this member
      if (!controller.signal.aborted) {
        this.applyMemberStepDirectives(session, member, fullText, params.onStreamEvent)
        const timerDirectives = parseAgentTimerDirectives(fullText)
        for (const directive of timerDirectives.slice(0, 2)) {
          try {
            this.scheduleMemberTimer({
              sessionId: session.id,
              memberId: member.id,
              delayMs: directive.delayMs,
              reason: directive.reason,
              prompt: directive.prompt,
              mode: directive.mode,
              maxFires: directive.maxFires,
              onStreamEvent: params.onStreamEvent
            })
          } catch {
            // Respect guardrail caps without breaking the turn
          }
        }
      }

      return { fullText, thinkingText, telemetry, toolLogs: mergedToolLogs, durationMs }
    } catch (err) {
      const rollbackPendingUserTranscript = () => {
        if (pendingUserEntry && member.transcript[member.transcript.length - 1] === pendingUserEntry) {
          member.transcript.pop()
        }
      }
      const errMessage = (err instanceof Error ? err.message : String(err)).slice(0, 300)
      const monitorAnomaly = this.abortedByMonitorKeys.get(key)
      if (monitorAnomaly) {
        this.abortedByMonitorKeys.delete(key)
        rollbackPendingUserTranscript()
        member.state = 'error'
        member.currentTaskTitle = undefined
        member.lastError = monitorAnomaly.message.slice(0, 300)
        member.updatedAt = Date.now()
        this.persistAndEmit(session)
        if (err instanceof PipelineAbortedError) throw err
        throw new PipelineAbortedError(
          'monitor',
          monitorAnomaly.message,
          member,
          monitorAnomaly,
          [...attemptedReasoningLevels]
        )
      }
      rollbackPendingUserTranscript()
      if ((member.state as string) !== 'stopped' && (member.state as string) !== 'killed' && (member.state as string) !== 'error') {
        member.state = controller.signal.aborted ? 'stopped' : 'error'
      }
      member.currentTaskTitle = undefined
      if (member.state === 'error') {
        member.lastError = errMessage
      }
      member.updatedAt = Date.now()
      this.persistAndEmit(session)
      if (controller.signal.aborted && this.preemptedPipelineSessionIds.has(session.id)) {
        throw new PipelineAbortedError('preempted', '已被作者即时引导打断并移交总管', member)
      }
      if (controller.signal.aborted && this.pausedPipelineSessionIds.has(session.id)) {
        throw new PipelineAbortedError('stopped', '作者手动暂停了当前创作流程', member)
      }
      throw err
    } finally {
      this.abortedByMonitorKeys.delete(key)
      if (this.activeControllers.get(key) === controller) {
        this.activeControllers.delete(key)
      }
    }
  }

  createSession(input?: CreateSessionInput): AgentSessionRecord {
    const cfg = this.store.getConfig()
    const mode: CreationMode = input?.creationParams?.mode ?? 'long-novel'
    const creationParams: SessionCreationParams = {
      mode,
      subTemplate: input?.creationParams?.subTemplate ?? defaultSubTemplateForMode(mode),
      targetWordCount: input?.creationParams?.targetWordCount ?? (mode === 'short-webnovel' ? 20000 : 100000),
      wordCountToleranceMode: input?.creationParams?.wordCountToleranceMode ?? 'pm-10',
      wordCountTolerancePct: input?.creationParams?.wordCountTolerancePct,
      deliveryBatchMode: input?.creationParams?.deliveryBatchMode ?? 'full-work',
      deliveryChapterCount: input?.creationParams?.deliveryChapterCount,
      chapterAllocationMode: input?.creationParams?.chapterAllocationMode ?? 'auto',
      plannedChapterCount: input?.creationParams?.plannedChapterCount,
      wordsPerChapter: input?.creationParams?.wordsPerChapter,
      reviewMode: input?.creationParams?.reviewMode ?? cfg.defaultReviewMode ?? 'single',
      worldOutlineReviewPolicy:
        input?.creationParams?.worldOutlineReviewPolicy ??
        cfg.defaultWorldOutlineReviewPolicy ??
        'follow',
      proseReviewTiming:
        input?.creationParams?.proseReviewTiming ??
        cfg.defaultProseReviewTiming ??
        'after-complete',
      writingStyle: input?.creationParams?.writingStyle ?? 'auto',
      writingStyleCustom: input?.creationParams?.writingStyleCustom ?? '',
      teamEnabled: true,
      genreExplicitlyChosen: input?.creationParams?.genreExplicitlyChosen ?? false,
      projectTitle: input?.creationParams?.projectTitle,
      attachedFiles: input?.creationParams?.attachedFiles
    }

    const coordinatorSelection: AgentSelection = input?.coordinatorSelection
      ? { ...input.coordinatorSelection }
      : {
          backendId: cfg.defaultAgentId || 'api-deepseek',
          model: cfg.defaultModel || (cfg.defaultAgentId === 'dsh-cli' ? 'DeepSeek-V4.1-Flash' : 'deepseek-chat'),
          reasoning: cfg.defaultReasoning || 'high'
        }

    const projectRoots = (input?.initialProjectRoots ?? []).map((r) => path.resolve(r))
    const permission: SessionPermissionPolicy = {
      scopeMode: input?.permission?.scopeMode ?? 'selected',
      allowedProjectRoots: [...(input?.permission?.allowedProjectRoots ?? projectRoots)].map((r) =>
        path.resolve(r)
      ),
      autoGrantedProjectRoots: [...(input?.permission?.autoGrantedProjectRoots ?? [])].map((r) =>
        path.resolve(r)
      ),
      deniedProjectRoots: [...(input?.permission?.deniedProjectRoots ?? [])].map((r) => path.resolve(r))
    }

    const sessionId = `sess_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`
    const now = Date.now()

    const coordinator: SwarmMemberRecord = {
      id: `mem_coordinator_${crypto.randomBytes(3).toString('hex')}`,
      role: 'coordinator',
      displayName: ROLE_DISPLAY_NAMES.coordinator,
      avatarId: pickBalancedAvatar('coordinator', []),
      state: 'waiting',
      selection: { ...coordinatorSelection },
      roundCount: 0,
      transcript: [],
      updatedAt: now
    }

    const session: AgentSessionRecord = {
      id: sessionId,
      title: '新创作会话',
      customTitle: input?.customTitle?.trim() || undefined,
      projectRoots,
      activeProjectRoot: projectRoots[0],
      permission,
      creationParams,
      coordinatorSelection,
      messages: [],
      members: [coordinator],
      boardMessages: [],
      tasks: [],
      activeTimers: [],
      queuedMessages: [],
      steeringNotes: [],
      telemetry: null,
      pendingApproval: null,
      createdAt: now,
      updatedAt: now
    }

    this.guard.setPolicy(session.id, session.permission)
    return this.persistAndEmit(session)
  }

  private normalizeSessionTitle(session: AgentSessionRecord): AgentSessionRecord {
    session.title = computeSessionTitle(session, (root) => this.resolveProjectTitle(root))
    return session
  }

  listSessions(): AgentSessionRecord[] {
    return this.store.listAgentSessions().map((s) => this.normalizeSessionTitle(s))
  }

  getSession(sessionId: string): AgentSessionRecord | null {
    const s = this.store.getAgentSession(sessionId)
    return s ? this.normalizeSessionTitle(s) : null
  }

  renameSession(sessionId: string, customTitle: string): AgentSessionRecord {
    const session = this.requireSession(sessionId)
    session.customTitle = customTitle.trim() || undefined
    return this.persistAndEmit(session)
  }

  private cloneSessionWithTruncate(
    source: AgentSessionRecord,
    truncateAfterMessageId?: string
  ): AgentSessionRecord {
    const resolveTitle = (root: string) => this.resolveProjectTitle(root)
    const existingTitles = new Set(
      this.store.listAgentSessions().map((s) => computeSessionTitle(s, resolveTitle))
    )
    const baseTitle = computeSessionTitle(source, resolveTitle)
    let suffix = 2
    let candidateTitle = `${baseTitle}(${suffix})`
    while (existingTitles.has(candidateTitle)) {
      suffix += 1
      candidateTitle = `${baseTitle}(${suffix})`
    }

    const now = Date.now()
    const newId = `sess_${now}_${crypto.randomBytes(3).toString('hex')}`
    const deepClone = JSON.parse(JSON.stringify(source)) as AgentSessionRecord
    deepClone.id = newId
    deepClone.customTitle = candidateTitle
    deepClone.title = candidateTitle
    deepClone.createdAt = now
    deepClone.updatedAt = now
    deepClone.dshSessionId = undefined

    if (truncateAfterMessageId) {
      const cutIdx = deepClone.messages.findIndex((m) => m.id === truncateAfterMessageId)
      if (cutIdx === -1) {
        throw new Error(`未找到用于创建分支的消息：${truncateAfterMessageId}`)
      }
      deepClone.messages = deepClone.messages.slice(0, cutIdx + 1)
    }

    deepClone.members = (deepClone.members ?? []).map((m) => ({
      ...m,
      state: m.state === 'killed' ? 'killed' : 'waiting',
      currentTaskTitle: undefined,
      updatedAt: now
    }))
    if (truncateAfterMessageId) {
      const coord = deepClone.members.find((m) => m.role === 'coordinator' && m.state !== 'killed')
      if (coord) {
        this.rebuildCoordinatorTranscript(deepClone, coord)
      }
    }
    deepClone.boardMessages = (deepClone.boardMessages ?? []).map((bm) => ({
      ...bm,
      sessionId: newId
    }))
    deepClone.activeTimers = []
    deepClone.queuedMessages = []
    deepClone.steeringNotes = []
    deepClone.pendingApproval = null

    this.guard.setPolicy(newId, deepClone.permission)
    return this.persistAndEmit(deepClone)
  }

  duplicateSession(sessionId: string): AgentSessionRecord {
    const source = this.requireSession(sessionId)
    return this.cloneSessionWithTruncate(source)
  }

  /** Creates a branched copy of the session up to and including `messageId` (DSH branch semantics). */
  forkSessionFromMessage(sessionId: string, messageId: string): AgentSessionRecord {
    const source = this.requireSession(sessionId)
    return this.cloneSessionWithTruncate(source, messageId)
  }

  private rebuildCoordinatorTranscript(session: AgentSessionRecord, coordinator: SwarmMemberRecord): void {
    const watermarkId = session.compactedContext?.compactedThroughMessageId
    if (watermarkId && !session.messages.some((m) => m.id === watermarkId)) {
      session.compactedContext = undefined
      coordinator.compactedMemory = undefined
    }
    const eligible = this.getUncompactedCoordinatorMessages(
      session.messages,
      session.compactedContext?.compactedThroughMessageId
    )
    const rebuilt: SwarmMemberRecord['transcript'] = []
    for (const m of eligible) {
      const clean = m.role === 'assistant' ? stripAgentMarkupForDisplay(m.content).trim() : m.content.trim()
      if (!clean) continue
      rebuilt.push({
        role: m.role as 'user' | 'assistant',
        content: clean,
        timestamp: m.timestamp
      })
    }
    coordinator.transcript = rebuilt
    coordinator.sessionId = undefined
    coordinator.systemPromptHash = undefined
    coordinator.roundCount = rebuilt.filter((t) => t.role === 'assistant').length
    const lastAssistant = [...rebuilt].reverse().find((t) => t.role === 'assistant')
    coordinator.lastOutputSnippet = lastAssistant ? lastAssistant.content.slice(0, 180) : undefined
  }

  deleteSession(sessionId: string): void {
    this.cancelAllSessionTimers(sessionId)
    this.timerStreamCallbacks.delete(sessionId)
    this.resetWakeupCounters(sessionId)
    const existing = this.store.getAgentSession(sessionId)
    if (existing) {
      for (const m of existing.members) {
        const key = this.controllerKey(sessionId, m.id)
        this.steeringAbortKeys.delete(key)
        this.activeControllers.get(key)?.abort()
        this.activeControllers.delete(key)
      }
    }
    this.guard.clearSession(sessionId)
    this.store.deleteAgentSession(sessionId)
  }

  updatePermission(sessionId: string, patch: Partial<SessionPermissionPolicy>): AgentSessionRecord {
    const session = this.requireSession(sessionId)
    const updated = this.guard.updatePolicy(sessionId, patch)
    session.permission = updated
    return this.persistAndEmit(session)
  }

  updateCoordinatorSelection(sessionId: string, selection: AgentSelection): AgentSessionRecord {
    const session = this.requireSession(sessionId)
    session.coordinatorSelection = { ...selection }
    const coord = session.members.find((m) => m.role === 'coordinator' && m.state !== 'killed')
    if (coord) {
      if (
        coord.selection.backendId !== selection.backendId ||
        coord.selection.model !== selection.model
      ) {
        coord.sessionId = undefined
        coord.systemPromptHash = undefined
      }
      coord.selection = { ...selection }
      coord.updatedAt = Date.now()
    }
    return this.persistAndEmit(session)
  }

  resolveApproval(
    sessionId: string,
    approvalId: string,
    decision: ApprovalDecision
  ): AgentSessionRecord {
    const session = this.requireSession(sessionId)
    const resolvedCard = this.guard.resolveApproval(approvalId, decision)
    session.permission = this.guard.getPolicy(sessionId)

    if (session.pendingApproval?.id === approvalId) {
      session.pendingApproval = resolvedCard ? { ...resolvedCard } : null
    }
    for (const msg of session.messages) {
      if (msg.approvalCard?.id === approvalId) {
        msg.approvalCard = { ...msg.approvalCard, status: decision }
        msg.actionExecuted = true
      }
    }

    this.pushBoardMessage(session, {
      fromId: 'user',
      fromName: '作者',
      fromRole: 'user',
      toId: 'all',
      toName: '全员',
      toRole: 'all',
      kind: 'system',
      content: `权限审批 ${approvalId} 已处理：${decision}`
    })

    return this.persistAndEmit(session)
  }

  private collectDiskMarkdownContext(projectRoot: string, maxChars = 14000): string {
    try {
      const tree = this.projectManager.listAssets(projectRoot)
      const relPaths: string[] = []
      const walk = (nodes: ReturnType<ProjectManager['listAssets']>) => {
        for (const n of nodes) {
          if (n.isDirectory && n.children) {
            walk(n.children)
          } else if (!n.isDirectory && /\.(md|txt)$/i.test(n.relPath)) {
            relPaths.push(n.relPath.replace(/\\/g, '/'))
          }
        }
      }
      walk(tree)
      if (relPaths.length === 0) return ''

      const priority = (rel: string): number => {
        if (rel.startsWith('正文/') || rel.includes('第') || rel.includes('剧本')) return 0
        if (rel.startsWith('大纲/')) return 1
        if (rel.startsWith('设定/世界观/')) return 2
        if (rel.startsWith('设定/')) return 3
        return 4
      }
      relPaths.sort((a, b) => priority(a) - priority(b) || a.localeCompare(b, 'zh-Hans-CN'))

      const sections: string[] = []
      let remaining = maxChars
      for (const rel of relPaths) {
        if (remaining <= 200) break
        try {
          const read = this.projectManager.readFile(projectRoot, rel)
          const raw = stripVolatilePlanMetadata(read.content)
          if (!raw) continue
          const chunk = raw.length > remaining ? `${raw.slice(0, remaining)}\n...（截断）` : raw
          sections.push(`### ${rel}\n${chunk}`)
          remaining -= chunk.length
        } catch {
          // ignore unreadable entry
        }
      }
      return sections.join('\n\n')
    } catch {
      return ''
    }
  }

  private resolveStageReviewStandards(
    stage: 'world' | 'outline' | 'draft',
    mode: CreationMode,
    subTemplate?: SubTemplateId
  ): { filePath?: string; content: string } {
    if (this.loadStageReviewStandardsFn) {
      return this.loadStageReviewStandardsFn(stage, mode, subTemplate)
    }
    if (stage === 'draft') {
      return (
        this.loadReviewStandardsFn?.(mode, subTemplate) ?? {
          content: FALLBACK_REVIEW_STANDARDS_MD
        }
      )
    }
    return {
      content:
        stage === 'world'
          ? FALLBACK_WORLD_AUDIT_STANDARDS_MD
          : FALLBACK_OUTLINE_AUDIT_STANDARDS_MD
    }
  }

  private collectDiskMarkdownManifest(
    projectRoot: string,
    opts: {
      primaryRelPaths?: string[]
      stage: 'world' | 'outline' | 'draft'
      mode: CreationMode
    }
  ): {
    manifestText: string
    targetDir: string
    primaryFiles: string[]
  } {
    const normalizedPrimaries = Array.from(
      new Set(
        (opts.primaryRelPaths ?? [])
          .map((p) => p.replace(/\\/g, '/').trim())
          .filter(Boolean)
      )
    )
    const defaultTargetDir =
      opts.stage === 'world' || opts.stage === 'outline'
        ? '规划/'
        : opts.mode === 'drama-script'
          ? '剧本/'
          : '正文/'
    const firstPrimaryDir =
      normalizedPrimaries[0] && normalizedPrimaries[0].includes('/')
        ? `${normalizedPrimaries[0].slice(0, normalizedPrimaries[0].lastIndexOf('/') + 1)}`
        : defaultTargetDir

    const entries: Array<{ relPath: string; absPath: string; chars: number; group: string }> = []
    try {
      const tree = this.projectManager.listAssets(projectRoot)
      const walk = (nodes: ReturnType<ProjectManager['listAssets']>) => {
        for (const n of nodes) {
          if (n.isDirectory && n.children) {
            walk(n.children)
          } else if (!n.isDirectory && /\.(md|txt)$/i.test(n.relPath)) {
            const rel = n.relPath.replace(/\\/g, '/')
            let chars = typeof n.wordCount === 'number' && n.wordCount > 0 ? n.wordCount : 0
            if (!chars) {
              try {
                chars = this.projectManager.readFile(projectRoot, rel).content.replace(/\s+/g, '').length
              } catch {
                chars = 0
              }
            }
            const group =
              rel.startsWith('正文/') || rel.startsWith('剧本/')
                ? '正文与剧本'
                : rel.startsWith('大纲/') || rel.startsWith('阶段细纲/') || rel.includes('outlineplan')
                  ? '大纲与细纲'
                  : rel.startsWith('设定/') || rel.startsWith('规划/')
                    ? '规划与世界观'
                    : rel.startsWith('追踪/')
                      ? '连续性台账'
                      : '其他参考'
            entries.push({
              relPath: rel,
              absPath: path.resolve(projectRoot, rel),
              chars,
              group
            })
          }
        }
      }
      walk(tree)
    } catch {
      // ignore scan failure
    }

    const primarySet = new Set(normalizedPrimaries)
    const primaryEntries = normalizedPrimaries.map((rel) => {
      const found = entries.find((e) => e.relPath === rel)
      return (
        found ?? {
          relPath: rel,
          absPath: path.resolve(projectRoot, rel),
          chars: 0,
          group: '待审目标'
        }
      )
    })

    const groupedRefs = new Map<string, typeof entries>()
    for (const e of entries) {
      if (primarySet.has(e.relPath)) continue
      const list = groupedRefs.get(e.group) ?? []
      list.push(e)
      groupedRefs.set(e.group, list)
    }

    const lines: string[] = [
      `- 作品根目录：\`${path.resolve(projectRoot)}\``,
      `- 本轮核心待审目录：\`${firstPrimaryDir}\``,
      '- 本轮优先待审文件（请使用文件读取工具完整读取，严禁凭文件名或对话摘要盲审）：'
    ]
    if (primaryEntries.length > 0) {
      primaryEntries.forEach((pe, idx) => {
        const wcLabel = pe.chars > 0 ? `约 ${pe.chars.toLocaleString()} 字｜` : ''
        lines.push(`  ${idx + 1}. \`${pe.relPath}\`（${wcLabel}磁盘路径：\`${pe.absPath}\`）`)
      })
    } else {
      lines.push(`  1. 请先调用 \`list_project_files\` 查看 \`${firstPrimaryDir}\` 下的最新 \`.md\` 文件并读取。`)
    }

    if (groupedRefs.size > 0) {
      lines.push('- 同工程可按需查阅的上位设定 / 大纲 / 台账文件：')
      for (const groupName of ['规划与世界观', '大纲与细纲', '连续性台账', '正文与剧本', '其他参考']) {
        const list = groupedRefs.get(groupName)
        if (!list || list.length === 0) continue
        const items = list
          .slice(0, 12)
          .map((e) => `\`${e.relPath}\`${e.chars > 0 ? `(${e.chars.toLocaleString()}字)` : ''}`)
          .join('、')
        const extra = list.length > 12 ? ` 等共 ${list.length} 份` : ''
        lines.push(`  - 【${groupName}】${items}${extra}`)
      }
    }

    lines.push(
      '- 读取指引：请直接调用 `read_project_file`（或本地文件 `Read` 工具，传入相对路径或上述绝对路径）读取待审 `.md` 及必要的上位设定/大纲文件全文后出具审校结论；若单文件超长可分段翻页读取，勿遗漏后半段。'
    )

    return {
      manifestText: lines.join('\n'),
      targetDir: firstPrimaryDir,
      primaryFiles: primaryEntries.map((p) => p.relPath)
    }
  }

  private collectTargetedInlineFallback(
    projectRoot: string,
    primaryRelPaths: string[],
    stage: 'world' | 'outline' | 'draft',
    maxChars = 14000
  ): string {
    const orderedCandidates: string[] = []
    const pushUnique = (rel: string) => {
      const norm = rel.replace(/\\/g, '/').trim()
      if (norm && !orderedCandidates.includes(norm)) orderedCandidates.push(norm)
    }
    for (const rel of primaryRelPaths) pushUnique(rel)
    if (stage === 'world') {
      pushUnique('规划/plan.md')
    } else if (stage === 'outline') {
      pushUnique('规划/worldplan.md')
      pushUnique('规划/plan.md')
    } else {
      pushUnique('规划/outlineplan.md')
      pushUnique('规划/worldplan.md')
      pushUnique('规划/plan.md')
    }

    const sections: string[] = []
    let remaining = maxChars
    for (const rel of orderedCandidates) {
      if (remaining <= 300) break
      try {
        const raw = stripVolatilePlanMetadata(this.projectManager.readFile(projectRoot, rel).content)
        if (!raw) continue
        const chunk = raw.length > remaining ? `${raw.slice(0, remaining)}\n...（截断）` : raw
        sections.push(`### ${rel}\n${chunk}`)
        remaining -= chunk.length
      } catch {
        // ignore missing candidate
      }
    }
    if (sections.length === 0) {
      return this.collectDiskMarkdownContext(projectRoot, maxChars)
    }
    return sections.join('\n\n')
  }

  private responseIndicatesMissingDiskAccess(text: string, toolLogs: ChatToolLogItem[]): boolean {
    if (toolLogs.length > 0) return false
    const clean = (text || '').trim()
    if (!clean) return true
    return /无法(?:直接)?(?:读取|访问|打开|查看).{0,14}(?:本地|磁盘|文件|目录)|请(?:直接)?(?:粘贴|提供|发送|附上).{0,14}(?:正文|原文|文件内容|待审稿件|稿件内容)|没有(?:提供|附上|包含).{0,12}(?:正文|稿件|文件内容)|看不到.{0,10}(?:文件|正文|内容)|cannot\s+(?:read|access)\s+(?:local\s+)?files|no\s+(?:file|disk)\s+access/i.test(
      clean
    )
  }

  private async generateDeliverableDocx(params: {
    projectRoot: string
    title: string
    mode: CreationMode
    deliveredFiles: string[]
  }): Promise<DocxDeliverablePayload | null> {
    if (!params.projectRoot || !fs.existsSync(params.projectRoot)) return null

    if (this.exportDeliverableDocxFn) {
      try {
        const custom = await this.exportDeliverableDocxFn(params)
        if (custom && custom.filePath && fs.existsSync(custom.filePath)) {
          return custom
        }
      } catch {
        // Fall through to pure-TS fallback below
      }
    }

    try {
      const selected = selectDeliverableAssets(params.projectRoot, params.deliveredFiles)
      if (selected.files.length === 0) return null

      const sections = selected.files.map((item) => {
        const raw = fs.readFileSync(item.absPath, 'utf8')
        return {
          heading: item.heading,
          body: stripAgentMarkupForDisplay(raw).trim()
        }
      })

      const deliveryDir = path.join(params.projectRoot, '交付')
      fs.mkdirSync(deliveryDir, { recursive: true })
      const safeTitle = params.title.trim().replace(/[\\/:*?"<>|]/g, '_') || path.basename(params.projectRoot)
      const fileName = `《${safeTitle}》_交付.docx`
      const outPath = path.join(deliveryDir, fileName)
      const buf = buildSimpleDocxBuffer(params.title, sections)
      fs.writeFileSync(outPath, buf)

      const wordCount = selected.files.reduce((sum, item) => sum + item.wordCount, 0)
      return {
        filePath: outPath,
        fileName,
        title: params.title,
        projectRoot: params.projectRoot,
        sizeBytes: buf.length,
        wordCount,
        chapterCount: sections.length,
        createdAt: Date.now()
      }
    } catch {
      return null
    }
  }

  private async invokeReviewerWithDiskHandoff(params: {
    session: AgentSessionRecord
    reviewer: SwarmMemberRecord
    reviewMode: ReviewMode
    round: 1 | 2
    artifactStage: 'world' | 'outline' | 'draft'
    title: string
    mode: CreationMode
    subTemplate?: SubTemplateId
    projectRoot: string
    primaryRelPaths: string[]
    fallbackInlineText?: string
    chapterDirective?: string
    attempt: number
    taskTitle: string
    onStreamEvent?: (ev: StreamChunkEvent) => void
  }): Promise<{
    fullText: string
    thinkingText: string
    telemetry: AgentTelemetrySnapshot
    toolLogs: ChatToolLogItem[]
    durationMs: number
  }> {
    const draftRelPath = params.primaryRelPaths[0] ?? ''
    const useInlineDirectly = this.reviewDeliveryMode === 'inline'

    if (useInlineDirectly) {
      const budget = computeDiskContextCharBudget(
        this.resolveMemberContextWindow(params.reviewer.selection),
        14000
      )
      const diskContext =
        this.collectTargetedInlineFallback(
          params.projectRoot,
          params.primaryRelPaths,
          params.artifactStage,
          budget
        ) || params.fallbackInlineText || ''
      const prompt = this.buildRoleReviewPromptLocal({
        reviewMode: params.reviewMode,
        round: params.round,
        artifactStage: params.artifactStage,
        title: params.title,
        mode: params.mode,
        subTemplate: params.subTemplate,
        draftRelPath,
        diskFilesContext: diskContext,
        chapterDirective: params.chapterDirective,
        attempt: params.attempt
      })
      return this.invokeMember({
        session: params.session,
        member: params.reviewer,
        systemPrompt: prompt.systemPrompt,
        userPrompt: prompt.userPrompt,
        readOnlyTools: true,
        taskTitle: params.taskTitle,
        onStreamEvent: params.onStreamEvent
      })
    }

    const { manifestText } = this.collectDiskMarkdownManifest(params.projectRoot, {
      primaryRelPaths: params.primaryRelPaths,
      stage: params.artifactStage,
      mode: params.mode
    })

    const diskPathPrompt = this.buildRoleReviewPromptLocal({
      reviewMode: params.reviewMode,
      round: params.round,
      artifactStage: params.artifactStage,
      title: params.title,
      mode: params.mode,
      subTemplate: params.subTemplate,
      draftRelPath,
      diskManifest: manifestText,
      chapterDirective: params.chapterDirective,
      attempt: params.attempt
    })

    const firstRes = await this.invokeMember({
      session: params.session,
      member: params.reviewer,
      systemPrompt: diskPathPrompt.systemPrompt,
      userPrompt: diskPathPrompt.userPrompt,
      readOnlyTools: true,
      taskTitle: params.taskTitle,
      onStreamEvent: params.onStreamEvent
    })

    if (!this.responseIndicatesMissingDiskAccess(firstRes.fullText, firstRes.toolLogs)) {
      return firstRes
    }

    // Automatic targeted inline fallback for endpoints/models without file-read tool support
    const budget = computeDiskContextCharBudget(
      this.resolveMemberContextWindow(params.reviewer.selection),
      14000
    )
    const fallbackContext =
      this.collectTargetedInlineFallback(
        params.projectRoot,
        params.primaryRelPaths,
        params.artifactStage,
        budget
      ) || params.fallbackInlineText || ''
    const inlinePrompt = this.buildRoleReviewPromptLocal({
      reviewMode: params.reviewMode,
      round: params.round,
      artifactStage: params.artifactStage,
      title: params.title,
      mode: params.mode,
      subTemplate: params.subTemplate,
      draftRelPath,
      diskFilesContext: fallbackContext,
      chapterDirective: params.chapterDirective,
      attempt: params.attempt
    })
    return this.invokeMember({
      session: params.session,
      member: params.reviewer,
      systemPrompt: inlinePrompt.systemPrompt,
      userPrompt: inlinePrompt.userPrompt,
      readOnlyTools: true,
      taskTitle: `${params.taskTitle}（内联回退）`,
      onStreamEvent: params.onStreamEvent
    })
  }

  private buildRoleReviewPromptLocal(params: {
    reviewMode: ReviewMode
    round: 'self' | 1 | 2
    artifactStage?: 'world' | 'outline' | 'draft'
    title: string
    mode: CreationMode
    subTemplate?: SubTemplateId
    draftRelPath: string
    diskFilesContext?: string
    diskManifest?: string
    chapterDirective?: string
    attempt?: number
  }): { systemPrompt: string; userPrompt: string } {
    const stage = params.artifactStage ?? 'draft'
    const standards = this.resolveStageReviewStandards(stage, params.mode, params.subTemplate)
    const roundNum = params.attempt ?? 1
    let openingSystem = ''
    let focusInstruction = ''

    if (stage === 'world') {
      if (params.reviewMode === 'single' || params.round === 1) {
        openingSystem =
          params.reviewMode === 'single'
            ? `你是墨枢独立【世界观审查编辑】（单独审查）。请直接读取项目磁盘中的 \`规划/plan.md\` 与 \`规划/worldplan.md\` / \`设定/世界观/00_核心规则.md\` 做出客观裁决。`
            : `你是墨枢【世界观一审硬核规则审查员】（高级双审一审）。请直接读取磁盘世界观文档，严格核查规则逻辑与设定闭环。`
        focusInstruction = [
          '请严格对照系统提示中的《世界观统一审计标准》审查世界观设定产物：',
          '- 核心规则、力量/代价边界与社会运行逻辑是否自洽闭环，无前后矛盾；',
          '- 核心势力、场景锚点与资产设定是否完整，能否支撑后续大纲展开与全书体量；',
          '- **严格检查职责边界**：世界观文件中不得越界夹杂分章剧情大纲、完整小说正文或剧本对白，若发现越界代写请判 REVISE 打回清理；',
          '- 注：本环节仅审核世界观设定本身，请勿使用正文文风或单章字数标准苛责设定稿。'
        ].join('\n')
      } else {
        openingSystem = `你是墨枢【世界观二审质感终审主编】（高级双审终审）。本世界观已通过一审逻辑核查，请直接通读磁盘设定稿并评估其创意辨识度、戏剧冲突张力与可写性。`
        focusInstruction = [
          '请在确保一审规则闭环的前提下，对照《世界观统一审计标准》重点复核：',
          '- 设定是否具备足够戏剧冲突源、成长代价与视觉/氛围锚点；',
          '- 设定条款是否清晰易查、无冗余废话，便于下游大纲工程师与作者直接调用。'
        ].join('\n')
      }
    } else if (stage === 'outline') {
      if (params.reviewMode === 'single' || params.round === 1) {
        openingSystem =
          params.reviewMode === 'single'
            ? `你是墨枢独立【大纲审查编辑】（单独审查）。请直接读取磁盘上的 \`规划/plan.md\`、\`规划/worldplan.md\` 与 \`规划/outlineplan.md\` 审核大纲结构与遵循度。`
            : `你是墨枢【大纲一审结构与因果审查员】（高级双审一审）。请直接读取磁盘大纲与世界观文件，严格核查结构与一致性。`
        focusInstruction = [
          '请严格对照系统提示中的《大纲统一审计标准》审查大纲蓝图产物：',
          '- 是否 100% 遵循已落盘的 `规划/worldplan.md` 硬规则，无吃书、设定冲突或因果跳跃；',
          '- 章节/分集数量规划、单章体量分配与重点首期批次的卡点/钩子设计是否完整清晰；',
          '- **严格检查职责边界**：大纲中不得越界代写大段完整正文或剧本对白稿，若越界请判 REVISE。'
        ].join('\n')
      } else {
        openingSystem = `你是墨枢【大纲二审节奏与期待感主编】（高级双审终审）。请直接通读磁盘大纲，评估推进张力、反转密度与下游可写性。`
        focusInstruction = [
          '请在确保一审遵循世界观与篇幅分配的前提下，对照《大纲统一审计标准》重点复核：',
          '- 黄金开篇前三章/前几集是否抓人，冲突升级是否有台阶与爽点回报；',
          '- 每一章的目标与章末钩子是否足够明确，便于作者顺利接手落笔。'
        ].join('\n')
      }
    } else if (params.round === 'self') {
      openingSystem = `你是《${params.title}》的作者，现在请切换为【冷静抽离的自审校准视角】，优先核查已落盘的磁盘 Markdown 文件 \`${params.draftRelPath}\`。`
      focusInstruction =
        '请对照系统提示中的《统一审查规范》逐项自检（重点看逻辑漏洞、错字病句、篇幅达标度、剧情推进力与是否跑偏大纲/世界观）。'
    } else if (params.reviewMode === 'single' || params.round === 1) {
      openingSystem =
        params.reviewMode === 'single'
          ? `你是墨枢独立【全维度审查编辑】（单独审查），由作者直接 @ 你前来审核。请直接读取项目磁盘上的 .md 设定/大纲/正文原文件，独立做出客观裁决。`
          : `你是墨枢【一审硬核逻辑与规范审查员】（高级双审一审），由作者直接 @ 你审核。请直接读取项目磁盘上的 .md 原文件严格核查。`
      focusInstruction = [
        '请严格按照系统提示中的《统一审查规范》核查全部 7 项指标，尤其重点卡关：',
        '- 逻辑性与时间线/信息差漏洞；',
        '- 病句（主语残缺/翻译腔）与错别字/标点规范；',
        '- 篇幅控制与章节分配执行度；',
        '- 对已落盘大纲与世界观硬规则的遵循度；',
        params.mode === 'drama-script'
          ? '- 商业红线：单集旁白/OS 占比 ≤ 20%，全场景可执行、可拍。'
          : '- 剧情推进节奏与章节末尾钩子/推力。'
      ].join('\n')
    } else {
      openingSystem = `你是墨枢【二审资深主笔终审主编】（高级双审终审）。本稿已通过一审基础逻辑与规范检查，请直接通读项目磁盘上的 .md 设定与成稿，用高标准读者与资深编辑眼光进行最终把关。`
      focusInstruction = [
        '请在确保一审已对齐大纲与世界观的前提下，对照系统提示中的《统一审查规范》重点复核：',
        '- 文风定调与文字流畅性（母语语感、去 AI 工业套话与空洞心理说明）；',
        '- 剧情推进节奏呼吸感与长短句节奏张力；',
        '- 篇幅含金量（排查局部注水或关键爽点一笔带过）与残留错病句。'
      ].join('\n')
    }

    const stageStandardsLabel =
      stage === 'world'
        ? '世界观统一审计标准'
        : stage === 'outline'
          ? '大纲统一审计标准'
          : '统一审查规范'
    const standardsBlock = standards.filePath
      ? `【${stageStandardsLabel}（${standards.filePath}）】\n${standards.content}`
      : `【${stageStandardsLabel}】\n${standards.content}`

    const systemPrompt = [
      openingSystem,
      `当前作品：《${params.title}》（模式：${params.mode}）`,
      '输出格式硬要求：严禁调用写入文件或终端命令工具，必须在回答最开头输出可解析 JSON 块（以 verdict 字段为主，兼容 status；凡存在任一 S0/S1 问题必须判 REVISE，仅含 S2/S3 建议可判 PASS）：',
      '```json',
      '{"verdict": "PASS" | "REVISE", "summary": "一句话总结审核结论", "issues": ["[严重度·文件位置] 具体修改要求1", "[严重度·文件位置] 具体修改要求2"]}',
      '```',
      `若需要打回返修，issues 中务必指出具体文件名、段落锚点与可执行修改方向，便于直接退回对应成员修订。`,
      '',
      standardsBlock
    ].join('\n')

    const userPrompt = [
      focusInstruction,
      params.chapterDirective ? `\n【本阶段规模与结构约束】\n${params.chapterDirective}` : '',
      params.diskManifest
        ? `\n【待审目标目录与磁盘 .md 文件清单（请直接读取磁盘文件原文审查）】\n${params.diskManifest}`
        : `\n【项目磁盘实存 .md 文件（优先核查对象）】\n${params.diskFilesContext ?? ''}`,
      `\n【当前审校轮次】第 ${roundNum} 轮`
    ]
      .filter(Boolean)
      .join('\n')

    return { systemPrompt, userPrompt }
  }

  private buildCrewStatusSnapshot(session: AgentSessionRecord): string {
    const memberLines = session.members.map(
      (m) =>
        `- ${m.displayName}(${m.role}): 状态=${m.state}，模型=${m.selection.backendId}/${m.selection.model}${
          m.currentTaskTitle ? `，当前任务=「${m.currentTaskTitle}」` : ''
        }`
    )
    const activeSteps = (session.liveWorkflowSteps ?? session.tasks.slice(-6)).map(
      (s) => `- [${s.status}] ${s.title}${s.ownerName ? ` (${s.ownerName})` : ''}`
    )
    const pendingCheckpoint = [...session.messages]
      .reverse()
      .find((m) => m.checkpointCard?.status === 'pending')?.checkpointCard
    const pausedWorkflow = session.pausedWorkflow?.status === 'paused' ? session.pausedWorkflow : null
    const lines = [
      '【当前创作组实时态势】',
      ...memberLines,
      activeSteps.length > 0 ? '【最近流程节点】' : '',
      ...activeSteps,
      pendingCheckpoint
        ? `【待确认阶段断点】${pendingCheckpoint.title}（${pendingCheckpoint.artifactPaths.join('、')}）`
        : '',
      pausedWorkflow
        ? `【已暂停的工作流断点】当前停在「${pausedWorkflow.pausedStage}」阶段（成员：${pausedWorkflow.pausedMemberName}）。若作者要求继续或恢复，请在回复末尾附带 <inknexus_crew_action>{"action":"resume","reason":"唤醒暂停的工作流"}</inknexus_crew_action>。`
        : ''
    ]
    return lines.filter(Boolean).join('\n')
  }

  private distillPlanBrief(rawPrompt: string, fallbackSummary?: string): string {
    const trimmed = (rawPrompt || '').trim()
    const summaryMarkerIdx = trimmed.lastIndexOf('确认摘要：')
    const tailBrief = summaryMarkerIdx >= 0 ? trimmed.slice(summaryMarkerIdx + '确认摘要：'.length).trim() : ''
    const chosen = [fallbackSummary?.trim(), tailBrief].filter(Boolean).join('\n\n').trim()
    if (chosen) return chosen.slice(0, 1800)
    // Filter out multi-turn conversational filler if rawPrompt is long
    const lines = trimmed
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && !/^作者[:：]$/.test(l) && !/^总管[:：]$/.test(l))
    return lines.slice(-10).join('\n').slice(0, 1800)
  }

  private writeStructuredPlanFile(params: {
    sessionId: string
    projectRoot: string
    relPath: string
    heading: string
    body: string
    ownerRole: SwarmMemberRole
  }): void {
    const content = `# ${params.heading}\n\n> 更新时间：${new Date().toISOString()}\n\n${params.body.trim()}\n`
    this.tools.novel_write_asset(
      params.sessionId,
      params.projectRoot,
      params.relPath,
      content,
      params.heading,
      params.ownerRole
    )
  }

  private applyCoordinatorCrewActions(
    session: AgentSessionRecord,
    rawText: string
  ): SwarmCrewActionDirective[] {
    const actions = parseAgentCrewActions(rawText)
    if (actions.length === 0) return []
    const applied: SwarmCrewActionDirective[] = []
    for (const act of actions) {
      const target =
        (act.targetMemberId && session.members.find((m) => m.id === act.targetMemberId)) ||
        (act.targetRole && session.members.find((m) => m.role === act.targetRole && m.state !== 'killed'))
      if (act.action === 'interrupt' && target) {
        try {
          this.interruptMember(session.id, target.id)
          applied.push(act)
        } catch {
          // ignore invalid interrupt
        }
      } else if (act.action === 'kill' && target && target.role !== 'coordinator') {
        try {
          this.killMember(session.id, target.id)
          applied.push(act)
        } catch {
          // ignore invalid kill
        }
      } else if (act.action === 'replace_model' && target && act.backendId && act.model) {
        try {
          this.switchMemberModel(session.id, target.id, {
            backendId: act.backendId,
            model: act.model,
            reasoning: target.selection.reasoning
          })
          applied.push(act)
        } catch {
          // ignore invalid switch
        }
      } else if (act.action === 'resume') {
        this.pushBoardMessage(session, {
          fromId: 'coordinator',
          fromName: ROLE_DISPLAY_NAMES.coordinator,
          fromRole: 'coordinator',
          toId: 'all',
          toName: '创作组全员',
          toRole: 'all',
          kind: 'system',
          content: act.reason ? `总管指示恢复协作：${act.reason}` : '总管指示恢复协同流程。'
        })
        applied.push(act)
      }
    }
    return applied
  }

  private async executeCoordinatorResponse(params: {
    session: AgentSessionRecord
    userChatMsg: ChatMessage
    priorMessages: ChatMessage[]
    crewStatusNote?: string
    webSearchEnabled?: boolean
    skillPromptSnippet?: string
    onStreamEvent?: (ev: StreamChunkEvent) => void
  }): Promise<{
    session: AgentSessionRecord
    confirmCard?: ConfirmPlanCardPayload
    assistantMessage: ChatMessage
  }> {
    const { session, userChatMsg, priorMessages } = params
    const coordinator = this.ensureMember(session, 'coordinator', session.coordinatorSelection)

    let eligiblePrior = this.getUncompactedCoordinatorMessages(
      priorMessages,
      session.compactedContext?.compactedThroughMessageId
    )
    let priorTurns = this.buildCoordinatorPriorTurns(eligiblePrior)

    const {
      mode,
      subTemplate,
      targetWordCount,
      wordCountToleranceMode,
      wordCountTolerancePct,
      deliveryBatchMode,
      deliveryChapterCount,
      chapterAllocationMode,
      plannedChapterCount,
      wordsPerChapter,
      reviewMode,
      worldOutlineReviewPolicy,
      proseReviewTiming,
      projectTitle,
      writingStyle,
      writingStyleCustom
    } = session.creationParams
    const effectiveWoReviewPolicy: WorldOutlineReviewPolicy = worldOutlineReviewPolicy ?? 'follow'
    const effectiveProseTiming: ProseReviewTiming = proseReviewTiming ?? 'after-complete'
    const styleDirective = buildWritingStyleDirective(writingStyle, writingStyleCustom, mode)
    const styleLabel = getWritingStyleLabel(writingStyle, writingStyleCustom, mode)
    const wordCountDirective = buildWordCountDirective(
      targetWordCount,
      wordCountToleranceMode,
      wordCountTolerancePct
    )
    const chapterDeliveryDirective = buildChapterDeliveryDirective({
      targetWordCount,
      deliveryBatchMode,
      deliveryChapterCount,
      chapterAllocationMode,
      plannedChapterCount,
      wordsPerChapter,
      proseReviewTiming: effectiveProseTiming
    })
    const reviewPolicyDirective = buildReviewPolicyDirective({
      reviewMode,
      worldOutlineReviewPolicy: effectiveWoReviewPolicy,
      proseReviewTiming: effectiveProseTiming
    })
    const toleranceLabel = formatWordCountToleranceLabel(wordCountToleranceMode, wordCountTolerancePct)

    const hasConfirmedPlanOrProject =
      session.projectRoots.length > 0 ||
      session.messages.some((m) => m.confirmCard?.status === 'confirmed' || Boolean(m.projectCard))
    const isGenreLocked =
      Boolean(session.creationParams.genreExplicitlyChosen) || hasConfirmedPlanOrProject

    const specRuleLines = isGenreLocked
      ? [
          `3. 当前设定倾向（请尊重对话中作者新敲定的调整）：体裁=${mode}，模板=${subTemplate}，文风=${styleLabel}，目标字数=${targetWordCount}（${toleranceLabel}），审查级别=${reviewMode}（${reviewPolicyDirective}）；`,
          `4. ${styleDirective}`,
          `5. ${wordCountDirective}`,
          chapterDeliveryDirective ? `   章节交付与分配约束：${chapterDeliveryDirective}` : ''
        ].filter(Boolean)
      : [
          '3. 当前作者尚未锁定具体体裁（长网文 / 传统长篇 / 超短篇脑洞 / AI 短剧漫剧皆可）或目标字数，请保持中立开放视角，结合作者核心灵感评估最适合的载体与结构，切勿擅自将其限制为默认长篇网文格式；',
          '4. 叙事风格与篇幅体量请按作者点子气质推荐，并在对话中与作者一起逐步明确；'
        ]

    const roleBoundaryLines = hasConfirmedPlanOrProject
      ? [
          '【总管角色边界铁律（已立项项目绝对遵守）】',
          '- 你始终是「创作总管 (Coordinator)」，**绝对禁止自己扮演作者代写大段小说正文、直接修改定稿或冒充审查1/审查2出具审查裁决**。',
          '- 若作者在本轮要求：**撰写新一章/续写正文、整体扩写精修、补全或改写世界观、调整大纲细纲、或组织专家审查返修**，请你用 1-3 句话回应分工安排后，**必须在回复末尾单独成行附带原始 XML 调度标签**（严禁加反引号或 Markdown 代码块包裹），触发对应专家执行：',
          '<inknexus_dispatch>{"taskSummary":"清晰的任务目标与章节约束","needsWorldArchitect":false,"needsOutlineArchitect":false,"needsWriter":true,"needsReview":true,"deliveryBatchMode":"full-work|custom-chapters","deliveryChapterCount":3}</inknexus_dispatch>',
          '- 按需分工原则：仅当确实涉及世界观设定/规则体系时设 `"needsWorldArchitect":true`（唤醒世界观工程师）；仅当涉及大纲/分章结构时设 `"needsOutlineArchitect":true`（唤醒大纲工程师）；其余写稿/修稿保持二者为 false，直接派发作者并由作者直接 `@审查` 完成质检闭环。'
        ]
      : []

    const planningSystemPrompt = [
      '你是墨枢 InkNexus Studio 的「创作总管 (Coordinator)」，也是作者的创意合伙人。',
      '【对话式核对与角色协同规范】',
      '1. 如果作者在向你征求点子、灵感方向、大纲建议、人设打磨、对标作品或对方案提出调整，请自主思考并给出有网感/文学质感的多个灵感方向、核心冲突与卖点建议，用自然清晰的中文直接交流，**此时不要输出确认卡标签**；',
      '2. 在构思趋于成熟、准备生成立项确认卡**之前**，请你主动对照当前作品体裁与 Skill 流程，向作者建议并确认本次需要开启的专项工程师（例如是否需要「世界观工程师」搭建设定、「大纲工程师」拆解结构/集数分章），以及是否设置阶段验收断点（`stopAfterStage`: 仅完成世界观后暂停 / 完成世界观+大纲后暂停 / 全部完成），避免后续盲目跑完长流程；',
      '3. 当前尚处于讨论与规格核对阶段时，严禁擅自创建硬盘工程文件夹，也严禁私自调度写手/审查子 Agent；',
      ...specRuleLines,
      ...roleBoundaryLines,
      '6. **何时弹出立项确认卡（由你自主判断）**：当且仅当作者已经明确同意方案、拍板准备正式建项/动笔，或清晰指令“就按这个开写 / 确定了 / 开始吧 / 生成企划确认卡”且尚未建立项目时，才在回复末尾**单独成行**输出一个原始 XML 控制标签（必须完整保留 `<inknexus_confirm_plan>` 和 `</inknexus_confirm_plan>` 尖括号，严禁使用反引号 `` ` `` 或 Markdown 代码块包裹）：',
      '<inknexus_confirm_plan>{"title":"拟定书名","mode":"long-novel|short-webnovel|drama-script","subTemplate":"long-webnovel|long-standard|long-deep|short-flash|short-microdrama|drama-ai-real|drama-comic|drama-shadiao","targetWordCount":100000,"wordCountToleranceMode":"pm-10|pm-20|at-least|at-most|unlimited","deliveryBatchMode":"full-work|custom-chapters","deliveryChapterCount":3,"chapterAllocationMode":"auto|by-chapter-count|by-words-per-chapter","plannedChapterCount":10,"wordsPerChapter":2000,"needsWorldArchitect":false,"needsOutlineArchitect":false,"stopAfterStage":"world|outline|full","writingStyle":"auto|cold-sketch|...|custom","writingStyleCustom":"自定义文风描述(可选)","reviewMode":"self|single|advanced","worldOutlineReviewPolicy":"follow|skip","proseReviewTiming":"after-complete|per-chapter","workflowSteps":["制作和补全世界观","完善内容大纲","作者规划写作","审查中"],"summary":"依据上述对话敲定的核心卖点、主角设定、主线节拍与写作分工摘要"}</inknexus_confirm_plan>',
      '（注意：一旦输出 `<inknexus_confirm_plan>`，里面每一个字段都必须严格反映你们在多轮对话中已讨论确认过的分工、阶段断点 `stopAfterStage` 与具体设定；仅在作品确实需要梳理世界观或大纲时再将 `needsWorldArchitect` / `needsOutlineArchitect` 设为 `true`，`workflowSteps` 可按当前作品需求自拟清晰步骤名称。）',
      '7. **成员指挥权（当作者中途插话或监察哨报告成员卡死/死循环时使用）**：若需要立即中断、终止或切换某个成员的模型，可在回复末尾输出隐藏指令：`<inknexus_crew_action>{"action":"interrupt|kill|replace_model|resume","targetRole":"world-architect|outline-architect|writer|reviewer1|reviewer2","backendId":"可选","model":"可选","reason":"原因"}</inknexus_crew_action>`。',
      '8. 当前为纯文字对话策划与灵感探讨轮次，严禁调用任何终端命令（run_command / bash / powershell）或磁盘写入工具；请直接基于作者提供的文字与随附图片素材用中文回复。',
      '9. 回复支持 Markdown 排版：在梳理多方案、卖点拆解、大纲步骤或对比分析时，请按需灵活运用标题、**加粗**、有序/无序列表、引用块或分割线提升可读性；简短日常交流则保持自然简洁即可。',
      '10. 若在长工作流中确实需要延时巡检或自动复核，可在回复末尾附带隐藏计时器指令 `<inknexus_timer>{"delaySeconds":30,"reason":"巡检阶段产物","prompt":"请检查当前阶段进展并汇报","mode":"once","maxFires":1}</inknexus_timer>`；若需动态增改协同流程节点标题，可附带 `<inknexus_step>{"action":"add|update","title":"..."}</inknexus_step>`；日常交流请勿随意生成控制标签。',
      params.skillPromptSnippet ? `\n${params.skillPromptSnippet}` : ''
    ]
      .filter(Boolean)
      .join('\n')

    const quotePrefix = userChatMsg.quote?.excerpt
      ? `【引用${userChatMsg.quote.role === 'user' ? '作者之前消息' : '总管之前回复'}】\n> ${userChatMsg.quote.excerpt}\n\n`
      : ''
    const currentTurnText = `${quotePrefix}${userChatMsg.content}`
    const statusFooter = (params.crewStatusNote || '').trim()

    // Strict "Static First, Dynamic Last" layout:
    // Compacted summary -> immutable prior turns -> current user turn -> dynamic crew status snapshot at the very END.
    const buildCoordPromptText = (
      summaryText: string | undefined,
      turns: string[],
      latestContent: string,
      trailingStatusNote: string
    ): string => {
      const blocks: string[] = []
      if (summaryText?.trim()) {
        blocks.push(`【已压缩的会话记忆摘要】\n${summaryText.trim()}`)
      }
      if (turns.length > 0) {
        blocks.push(`【过往对话上下文】\n${turns.join('\n\n')}`)
      }
      if (blocks.length > 0) {
        blocks.push(`【作者本轮最新消息】\n${latestContent}`)
      } else {
        blocks.push(latestContent)
      }
      if (trailingStatusNote.trim()) {
        blocks.push(trailingStatusNote.trim())
      }
      return blocks.join('\n\n')
    }

    const buildCoordDeltaText = (latestContent: string, trailingStatusNote: string): string =>
      trailingStatusNote.trim() ? `${latestContent}\n\n${trailingStatusNote.trim()}` : latestContent

    let coordHistoryMessages = this.buildCoordinatorHistoryMessages(
      session.compactedContext?.summary,
      eligiblePrior
    )
    let coordDeltaPrompt = buildCoordDeltaText(currentTurnText, statusFooter)
    let contextualUserPrompt = buildCoordPromptText(
      session.compactedContext?.summary,
      priorTurns,
      currentTurnText,
      statusFooter
    )

    const coordWindow = this.resolveMemberContextWindow(coordinator.selection)
    const coordProjectedTokens = estimateCjkTokens(
      `${planningSystemPrompt}\n${contextualUserPrompt}`
    )
    const coordProjectedRatio = coordWindow > 0 ? coordProjectedTokens / coordWindow : 0
    const coordMarkerKey = `${session.id}::coordinator`
    const lastCoordMarker = this.lastCompactedTurnMarker.get(coordMarkerKey) ?? -1
    const allowCoordAuto =
      session.messages.length - lastCoordMarker >= 2 || coordProjectedRatio >= 0.92

    if (
      allowCoordAuto &&
      shouldAutoCompact({
        projectedPromptTokens: coordProjectedTokens,
        lastReportedRatio:
          coordinator.telemetry?.contextUsageRatio ?? session.telemetry?.contextUsageRatio,
        contextWindowTokens: coordWindow,
        threshold: this.autoCompactThreshold,
        compactableItemCount: eligiblePrior.length
      })
    ) {
      params.onStreamEvent?.({
        requestId: `compact_coord_${Date.now()}`,
        type: 'status',
        status: `对话上下文接近 ${Math.round(this.autoCompactThreshold * 100)}%，正在自动压缩历史记忆…`,
        swarmSessionId: session.id,
        memberRole: 'coordinator',
        memberId: coordinator.id,
        memberName: coordinator.displayName
      })

      const compacted = await this.compactCoordinatorContext(session, {
        trigger: 'auto',
        allMessages: priorMessages,
        onStreamEvent: params.onStreamEvent
      })
      if (compacted) {
        this.lastCompactedTurnMarker.set(coordMarkerKey, session.messages.length)
        const autoNotice: CompactionNoticePayload = {
          id: `cmp_auto_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
          trigger: 'auto',
          targetRoles: ['coordinator'],
          targetNames: [coordinator.displayName],
          beforeTokens: compacted.beforeTokens,
          afterTokens: compacted.afterTokens,
          contextWindowTokens: compacted.contextWindowTokens,
          beforeRatio: compacted.beforeRatio,
          afterRatio: compacted.afterRatio,
          compactedTurnCount: compacted.compactedTurnCount,
          summary: compacted.summary,
          timestamp: Date.now()
        }
        const noticeMsg: ChatMessage = {
          id: `msg_cmp_auto_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
          role: 'assistant',
          kind: 'compaction-notice',
          compactionCard: autoNotice,
          content: '',
          timestamp: Date.now()
        }
        // Place auto-compaction card right before the latest user message in chronological feed
        const userIdxInSession = session.messages.findIndex((m) => m.id === userChatMsg.id)
        if (userIdxInSession >= 0) {
          session.messages.splice(userIdxInSession, 0, noticeMsg)
        } else {
          session.messages.push(noticeMsg)
        }
        this.pushBoardMessage(session, {
          fromId: coordinator.id,
          fromName: coordinator.displayName,
          fromRole: 'coordinator',
          fromAvatarId: coordinator.avatarId,
          toId: 'all',
          toName: '创作组全员',
          toRole: 'all',
          kind: 'system',
          modelLabel: `${coordinator.selection.backendId}/${coordinator.selection.model}`,
          content: `主对话上下文达阈值（${Math.round(compacted.beforeRatio * 100)}%），已自动压缩 ${compacted.compactedTurnCount} 条历史记录（降至 ${Math.round(compacted.afterRatio * 100)}%）。`
        })
        this.persistAndEmit(session)

        eligiblePrior = this.getUncompactedCoordinatorMessages(
          priorMessages,
          compacted.compactedThroughMessageId
        )
        priorTurns = this.buildCoordinatorPriorTurns(eligiblePrior)
        coordHistoryMessages = this.buildCoordinatorHistoryMessages(
          compacted.summary,
          eligiblePrior
        )
        coordDeltaPrompt = buildCoordDeltaText(currentTurnText, statusFooter)
        contextualUserPrompt = buildCoordPromptText(
          compacted.summary,
          priorTurns,
          currentTurnText,
          statusFooter
        )
      }
    }

    let fullText = ''
    let thinkingText = ''
    let toolLogs: ChatToolLogItem[] = []
    let durationMs: number | undefined
    const steerKey = this.controllerKey(session.id, coordinator.id)

    for (let steerAttempt = 0; steerAttempt <= 3; steerAttempt++) {
      let attemptUserPrompt = contextualUserPrompt
      let attemptHistoryMessages = coordHistoryMessages
      let attemptDeltaPrompt = coordDeltaPrompt
      let attemptTranscriptContent = currentTurnText
      let attemptImages = userChatMsg.imageAttachments
      if (steerAttempt > 0) {
        const latestSess = this.store.getAgentSession(session.id) ?? session
        const latestMsgs = latestSess.messages
        const latestUser = [...latestMsgs].reverse().find((m) => m.role === 'user') ?? userChatMsg
        const latestEligible = this.getUncompactedCoordinatorMessages(
          latestMsgs.filter((m) => m.id !== latestUser.id),
          latestSess.compactedContext?.compactedThroughMessageId
        )
        const latestPrior = this.buildCoordinatorPriorTurns(latestEligible)
        const latestSnap = this.buildCrewStatusSnapshot(latestSess)
        attemptHistoryMessages = this.buildCoordinatorHistoryMessages(
          latestSess.compactedContext?.summary,
          latestEligible
        )
        attemptTranscriptContent = latestUser.content
        attemptDeltaPrompt = buildCoordDeltaText(latestUser.content, latestSnap)
        attemptUserPrompt = buildCoordPromptText(
          latestSess.compactedContext?.summary,
          latestPrior,
          latestUser.content,
          latestSnap
        )
        attemptImages = latestUser.imageAttachments ?? userChatMsg.imageAttachments
      }
      try {
        const invoked = await this.invokeMember({
          session,
          member: coordinator,
          systemPrompt: planningSystemPrompt,
          userPrompt: attemptUserPrompt,
          historyMessages: attemptHistoryMessages,
          deltaUserPrompt: attemptDeltaPrompt,
          transcriptUserContent: attemptTranscriptContent,
          skipTranscriptHistory: true,
          imageAttachments: attemptImages,
          pureDialogue: true,
          webSearchEnabled: params.webSearchEnabled,
          taskTitle: steerAttempt > 0 ? '总管按新引导续写策划' : '总管对话策划与思考',
          onStreamEvent: params.onStreamEvent
        })
        fullText = invoked.fullText
        thinkingText = invoked.thinkingText
        toolLogs = invoked.toolLogs
        durationMs = invoked.durationMs
        break
      } catch (err) {
        const lastEntry = coordinator.transcript[coordinator.transcript.length - 1]
        if (lastEntry?.role === 'user') {
          coordinator.transcript.pop()
        }
        if (this.steeringAbortKeys.delete(steerKey) && steerAttempt < 3) {
          coordinator.state = 'waiting'
          this.persistAndEmit(session)
          continue
        }
        this.persistAndEmit(session)
        throw err
      }
    }

    const directive = parseAgentConfirmPlanBlock(fullText)
    const dispatchDirective = parseAgentDispatchDirective(fullText)
    const stripped = stripAgentMarkupPreservingMarkdown(fullText).trim()
    const cleanReplyText =
      stripped ||
      (directive
        ? '已根据对话共识生成立项确认单，请核对后开始创作：'
        : dispatchDirective
          ? '收到，已整理本轮要求并自动调度对应创作组成员开始执行：'
          : fullText.trim())

    if (!cleanReplyText && !directive && !dispatchDirective) {
      if (coordinator.transcript[coordinator.transcript.length - 1]?.role === 'assistant') {
        coordinator.transcript.pop()
      }
      if (coordinator.transcript[coordinator.transcript.length - 1]?.role === 'user') {
        coordinator.transcript.pop()
      }
      coordinator.roundCount = Math.max(0, coordinator.roundCount - 1)
      coordinator.state = 'error'
      this.persistAndEmit(session)
      throw new Error('总管未返回有效正文回复（可能因工具受限或网络中断），请点击「重新生成」重试或切换模型。')
    }

    let confirmCard: ConfirmPlanCardPayload | undefined
    if (directive) {
      const cardMode: CreationMode = directive.mode ?? mode
      const cardSub: SubTemplateId = directive.subTemplate ?? subTemplate
      const cardWords: number = directive.targetWordCount ?? targetWordCount
      const cardTolMode: WordCountToleranceMode | undefined =
        directive.wordCountToleranceMode ?? wordCountToleranceMode
      const cardTolPct: number | undefined = directive.wordCountTolerancePct ?? wordCountTolerancePct
      const cardBatchMode: DeliveryBatchMode | undefined =
        directive.deliveryBatchMode ?? deliveryBatchMode
      const cardBatchChapters: number | undefined =
        directive.deliveryChapterCount ?? deliveryChapterCount
      const cardAllocMode: ChapterAllocationMode | undefined =
        directive.chapterAllocationMode ?? chapterAllocationMode
      const cardPlannedChapters: number | undefined =
        directive.plannedChapterCount ?? plannedChapterCount
      const cardWordsPerChapter: number | undefined =
        directive.wordsPerChapter ?? wordsPerChapter
      const cardStyle: string | undefined = directive.writingStyle ?? writingStyle
      const cardStyleCustom: string | undefined = directive.writingStyleCustom ?? writingStyleCustom
      const cardReview: ReviewMode = directive.reviewMode ?? reviewMode
      const cardWoReviewPolicy: WorldOutlineReviewPolicy =
        directive.worldOutlineReviewPolicy ?? effectiveWoReviewPolicy
      const cardProseTiming: ProseReviewTiming =
        directive.proseReviewTiming ?? effectiveProseTiming
      const suggestedTitle =
        directive.title || extractSuggestedTitle(cleanReplyText, userChatMsg.content, projectTitle)

      session.creationParams = {
        ...session.creationParams,
        mode: cardMode,
        subTemplate: cardSub,
        targetWordCount: cardWords,
        wordCountToleranceMode: cardTolMode,
        wordCountTolerancePct: cardTolPct,
        deliveryBatchMode: cardBatchMode,
        deliveryChapterCount: cardBatchChapters,
        chapterAllocationMode: cardAllocMode,
        plannedChapterCount: cardPlannedChapters,
        wordsPerChapter: cardWordsPerChapter,
        writingStyle: cardStyle,
        writingStyleCustom: cardStyleCustom,
        reviewMode: cardReview,
        worldOutlineReviewPolicy: cardWoReviewPolicy,
        proseReviewTiming: cardProseTiming,
        projectTitle: suggestedTitle
      }

      const consolidatedPrompt =
        priorTurns.length > 0
          ? `${priorTurns.join('\n')}\n作者：${userChatMsg.content}\n确认摘要：${directive.summary || cleanReplyText.slice(0, 400)}`
          : `${userChatMsg.content}\n确认摘要：${directive.summary || cleanReplyText.slice(0, 400)}`

      confirmCard = {
        id: `plan_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
        title: `确认启动《${suggestedTitle}》创作流水线`,
        summary: directive.summary || cleanReplyText.slice(0, 300),
        mode: cardMode,
        subTemplate: cardSub,
        targetWordCount: cardWords,
        wordCountToleranceMode: cardTolMode,
        wordCountTolerancePct: cardTolPct,
        deliveryBatchMode: cardBatchMode,
        deliveryChapterCount: cardBatchChapters,
        chapterAllocationMode: cardAllocMode,
        plannedChapterCount: cardPlannedChapters,
        wordsPerChapter: cardWordsPerChapter,
        needsWorldArchitect: directive.needsWorldArchitect,
        needsOutlineArchitect: directive.needsOutlineArchitect,
        stopAfterStage: directive.stopAfterStage,
        writingStyle: cardStyle,
        writingStyleCustom: cardStyleCustom,
        reviewMode: cardReview,
        worldOutlineReviewPolicy: cardWoReviewPolicy,
        proseReviewTiming: cardProseTiming,
        suggestedTitle,
        executePrompt: consolidatedPrompt,
        ...(directive.workflowSteps ? { workflowSteps: directive.workflowSteps } : {}),
        status: 'pending'
      }
    }

    // Apply any explicit Coordinator crew commands (<inknexus_crew_action>)
    const appliedCrewActions = this.applyCoordinatorCrewActions(session, fullText)

    const customSteps = parseAgentStepDirectives(fullText)
    const msgNow = Date.now()
    const totalMs = Math.max(durationMs ?? 1000, 1)
    let workflowSteps: WorkflowStepRecord[]
    if (customSteps.length > 0) {
      workflowSteps = customSteps.map((s, idx) => ({
        id: s.id || `cstep_${msgNow}_${idx}`,
        title: s.title,
        status: s.action === 'revise' ? 'revise' : 'completed',
        ownerRole: 'coordinator',
        ownerName: coordinator.displayName,
        detail: s.detail
      }))
    } else {
      const builtSteps: WorkflowStepRecord[] = [
        {
          id: `cstep_intent_${msgNow}`,
          title: '理解创作意图与上下文',
          status: 'completed',
          ownerRole: 'coordinator',
          ownerName: coordinator.displayName
        }
      ]
      if (thinkingText.trim()) {
        builtSteps.push({
          id: `cstep_think_${msgNow}`,
          title: '思考推理与构思推演',
          status: 'completed',
          ownerRole: 'coordinator',
          ownerName: coordinator.displayName,
          durationMs: Math.max(1000, Math.round(totalMs * 0.45))
        })
      }
      toolLogs.forEach((tl, idx) => {
        builtSteps.push({
          id: tl.id || `cstep_tool_${msgNow}_${idx}`,
          title: this.formatWorkflowToolStepTitle(tl.toolName, tl.detail),
          status: tl.status === 'error' ? 'failed' : 'completed',
          ownerRole: 'coordinator',
          ownerName: coordinator.displayName,
          detail: tl.detail,
          durationMs:
            tl.startedAt && tl.finishedAt ? Math.max(1000, tl.finishedAt - tl.startedAt) : undefined
        })
      })
      builtSteps.push({
        id: `cstep_reply_${msgNow}`,
        title: confirmCard ? '汇总生成立项确认方案' : '整理创作建议并回复',
        status: 'completed',
        ownerRole: 'coordinator',
        ownerName: coordinator.displayName
      })
      workflowSteps = builtSteps
    }

    const assistantMessage: ChatMessage = {
      id: `msg_a_${msgNow}_${crypto.randomBytes(3).toString('hex')}`,
      role: 'assistant',
      content: cleanReplyText,
      kind: confirmCard ? 'plan-proposal' : 'text',
      actionExecuted: confirmCard ? false : undefined,
      confirmCard,
      thinking: thinkingText || undefined,
      toolLogs: toolLogs.length > 0 ? toolLogs : undefined,
      workflowSteps,
      durationMs: totalMs,
      elapsedMs: totalMs,
      timestamp: msgNow
    }
    session.messages.push(assistantMessage)

    this.pushBoardMessage(session, {
      fromId: coordinator.id,
      fromName: coordinator.displayName,
      fromRole: 'coordinator',
      fromAvatarId: coordinator.avatarId,
      toId: 'user',
      toName: '作者',
      toRole: 'user',
      kind: 'brief',
      modelLabel: `${coordinator.selection.backendId}/${coordinator.selection.model}`,
      content: confirmCard
        ? `已根据对话共识生成《${confirmCard.suggestedTitle}》立项确认单（审查模式：${confirmCard.reviewMode}），等待作者确认后再建项并派发创作组。`
        : '已回复创意构思与核对建议，继续与作者讨论细化方向（尚未触发建项确认单）。'
    })

    this.persistAndEmit(session)

    if (
      !dispatchDirective &&
      !directive &&
      session.pausedWorkflow?.status === 'paused' &&
      appliedCrewActions.some((a) => a.action === 'resume')
    ) {
      const updatedSession = await this.resumePausedWorkflow({
        sessionId: session.id,
        pausedId: session.pausedWorkflow.id,
        action: 'resume',
        extraNote: userChatMsg.content,
        onStreamEvent: params.onStreamEvent
      })
      return { session: updatedSession, confirmCard, assistantMessage }
    }

    if (dispatchDirective && !directive && session.activeProjectRoot) {
      if (dispatchDirective.deliveryBatchMode) {
        session.creationParams.deliveryBatchMode = dispatchDirective.deliveryBatchMode
      }
      if (dispatchDirective.deliveryChapterCount) {
        session.creationParams.deliveryChapterCount = dispatchDirective.deliveryChapterCount
      }
      const dispatchTitle =
        projectTitle || this.resolveProjectTitle(session.activeProjectRoot) || '当前作品'
      const updatedSession = await this.executeCrewPipeline({
        session,
        title: dispatchTitle,
        mode: session.creationParams.mode,
        subTemplate: session.creationParams.subTemplate,
        reviewMode: session.creationParams.reviewMode,
        worldOutlineReviewPolicy: session.creationParams.worldOutlineReviewPolicy ?? 'follow',
        proseReviewTiming: session.creationParams.proseReviewTiming ?? 'after-complete',
        projectRoot: session.activeProjectRoot,
        entryRelPath: defaultDraftRelPath(session.creationParams.mode),
        isNewProject: false,
        executePrompt: dispatchDirective.taskSummary || userChatMsg.content,
        needsWorldArchitect: Boolean(dispatchDirective.needsWorldArchitect),
        needsOutlineArchitect: Boolean(dispatchDirective.needsOutlineArchitect),
        runWriter: dispatchDirective.needsWriter !== false,
        runReview: dispatchDirective.needsReview !== false,
        maxRevisions: 2,
        emitProjectCard: false,
        onStreamEvent: params.onStreamEvent
      })
      return { session: updatedSession, confirmCard, assistantMessage }
    }

    return { session, confirmCard, assistantMessage }
  }

  /**
   * Conversational Coordinator turn (agent-controlled confirm card gating).
   * Supports open-ended brainstorming, iterative multi-turn Q&A with full history,
   * image material attachments, message quoting, and ONLY attaches ConfirmPlanCardPayload
   * when the Coordinator explicitly emits `<inknexus_confirm_plan>{...}</inknexus_confirm_plan>`.
   */
  async runCoordinatorTurn(input: RunCoordinatorTurnInput): Promise<{
    session: AgentSessionRecord
    confirmCard?: ConfirmPlanCardPayload
    assistantMessage: ChatMessage
  }> {
    const session = this.requireSession(input.sessionId)
    this.resetWakeupCounters(input.sessionId)
    if (input.creationParams) {
      session.creationParams = {
        ...session.creationParams,
        ...input.creationParams,
        teamEnabled: true
      }
    }

    const priorMessages = [...session.messages]
    const imgs = input.imageAttachments?.length ? input.imageAttachments : undefined
    const files = input.attachedFiles?.length ? input.attachedFiles : undefined
    const effectiveContent =
      input.userMessage.trim() ||
      (files && imgs
        ? `我上传了 ${files.length} 份素材与 ${imgs.length} 张参考图片，请结合全部附件分析并推进后续创作。`
        : files
          ? `我上传了 ${files.length} 份创作素材（${files.map((f) => f.fileName).join('、')}），请阅读并给出创作建议或直接按指示执行。`
          : imgs
            ? `我上传了 ${imgs.length} 张图片参考素材，请结合图片内容分析并给出创作建议。`
            : '')

    const userChatMsg: ChatMessage = {
      id: `msg_u_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
      role: 'user',
      content: effectiveContent,
      kind: 'text',
      ...(imgs ? { imageAttachments: imgs } : {}),
      ...(files ? { attachedFiles: files } : {}),
      ...(input.quote ? { quote: input.quote } : {}),
      timestamp: Date.now()
    }
    session.messages.push(userChatMsg)
    this.persistAndEmit(session)

    const compactCmd = parseCompactSlashCommand(effectiveContent)
    if (compactCmd) {
      const compactRes = await this.compactSessionContext({
        sessionId: session.id,
        targetRole: compactCmd.targetRole,
        focusInstructions: compactCmd.focusInstructions,
        trigger: 'manual',
        onStreamEvent: input.onStreamEvent
      })
      const latestAssistant =
        [...compactRes.session.messages].reverse().find((m) => m.role === 'assistant') ?? userChatMsg
      return {
        session: compactRes.session,
        assistantMessage: latestAssistant
      }
    }

    if (
      session.pausedWorkflow?.status === 'paused' &&
      /^(继续|继续执行|继续工作流|继续刚才的|继续创作|继续写|恢复|恢复执行|恢复工作流|resume|continue)[。！!？?]*$/i.test(
        effectiveContent
      )
    ) {
      const resumedSession = await this.resumePausedWorkflow({
        sessionId: session.id,
        pausedId: session.pausedWorkflow.id,
        action: 'resume',
        onStreamEvent: input.onStreamEvent
      })
      const latestAssistant =
        [...resumedSession.messages].reverse().find((m) => m.role === 'assistant') ?? userChatMsg
      return {
        session: resumedSession,
        assistantMessage: latestAssistant
      }
    }

    return this.executeCoordinatorResponse({
      session,
      userChatMsg,
      priorMessages,
      crewStatusNote:
        session.pausedWorkflow?.status === 'paused'
          ? this.buildCrewStatusSnapshot(session)
          : undefined,
      webSearchEnabled: input.webSearchEnabled,
      skillPromptSnippet: input.skillPromptSnippet,
      onStreamEvent: input.onStreamEvent
    })
  }

  /**
   * DSH surface-replacement style message edit: updates `messageId`, truncates subsequent turns,
   * rebuilds coordinator transcript up to the prior message, and re-runs the Coordinator turn.
   */
  async editMessageAndResend(input: EditMessageAndResendInput): Promise<{
    session: AgentSessionRecord
    confirmCard?: ConfirmPlanCardPayload
    assistantMessage: ChatMessage
  }> {
    const session = this.requireSession(input.sessionId)
    const msgIdx = session.messages.findIndex((m) => m.id === input.messageId)
    if (msgIdx === -1) {
      throw new Error(`未找到要编辑的消息：${input.messageId}`)
    }
    const targetMsg = session.messages[msgIdx]
    if (targetMsg.role !== 'user') {
      throw new Error('仅支持编辑作者发出的消息。')
    }

    const coordinator = this.ensureMember(session, 'coordinator', session.coordinatorSelection)
    const updatedContent =
      input.newContent.trim() ||
      (input.imageAttachments?.length || targetMsg.imageAttachments?.length
        ? targetMsg.content
        : '')
    if (!updatedContent) {
      throw new Error('消息内容不能为空')
    }

    targetMsg.content = updatedContent
    if (input.imageAttachments !== undefined) {
      targetMsg.imageAttachments =
        input.imageAttachments.length > 0 ? input.imageAttachments : undefined
    }
    targetMsg.editedAt = Date.now()

    const priorMessages = session.messages.slice(0, msgIdx)
    session.messages = session.messages.slice(0, msgIdx + 1)
    // Rebuild coordinator transcript strictly from priorMessages before running the edited turn
    const tempSessionForTranscript = { ...session, messages: priorMessages }
    this.rebuildCoordinatorTranscript(tempSessionForTranscript, coordinator)
    this.persistAndEmit(session)

    return this.executeCoordinatorResponse({
      session,
      userChatMsg: targetMsg,
      priorMessages,
      skillPromptSnippet: input.skillPromptSnippet,
      onStreamEvent: input.onStreamEvent
    })
  }

  /**
   * Regenerates the assistant reply for a target assistant message (or retries a user message with no reply),
   * rewinding subsequent turns cleanly while preserving prior conversation memory.
   */
  async regenerateTurn(input: RegenerateTurnInput): Promise<{
    session: AgentSessionRecord
    confirmCard?: ConfirmPlanCardPayload
    assistantMessage: ChatMessage
  }> {
    const session = this.requireSession(input.sessionId)
    const targetIdx = session.messages.findIndex((m) => m.id === input.messageId)
    if (targetIdx === -1) {
      throw new Error(`未找到要重新生成的消息：${input.messageId}`)
    }

    let userIdx = -1
    if (session.messages[targetIdx].role === 'user') {
      userIdx = targetIdx
    } else {
      for (let i = targetIdx - 1; i >= 0; i--) {
        if (session.messages[i].role === 'user') {
          userIdx = i
          break
        }
      }
    }
    if (userIdx === -1) {
      throw new Error('未找到对应的作者提问消息，无法重新生成。')
    }

    const userMsg = session.messages[userIdx]
    const coordinator = this.ensureMember(session, 'coordinator', session.coordinatorSelection)
    const priorMessages = session.messages.slice(0, userIdx)
    session.messages = session.messages.slice(0, userIdx + 1)
    this.rebuildCoordinatorTranscript({ ...session, messages: priorMessages }, coordinator)
    this.persistAndEmit(session)

    return this.executeCoordinatorResponse({
      session,
      userChatMsg: userMsg,
      priorMessages,
      skillPromptSnippet: input.skillPromptSnippet,
      onStreamEvent: input.onStreamEvent
    })
  }

  /**
   * Executes after user confirms the pending plan card:
   * 1) Auto-creates project (with zero-prompt autoGrantProject) & emits project-card
   * 2) Spawns persistent writer + optional architects + reviewer1 (+ reviewer2 in advanced mode)
   * 3) Runs multi-round writer -> reviewer1 (-> revise -> writer -> reviewer1) -> reviewer2 -> coordinator loop
   */
  async confirmPlanAndDispatch(input: ConfirmPlanAndDispatchInput): Promise<AgentSessionRecord> {
    const session = this.requireSession(input.sessionId)
    const planMsg = session.messages.find((m) => m.confirmCard?.id === input.confirmCardId)
    if (!planMsg?.confirmCard) {
      throw new Error(`未找到待确认方案卡片：${input.confirmCardId}`)
    }
    if (planMsg.confirmCard.status !== 'pending') {
      throw new Error(`方案卡片 ${input.confirmCardId} 状态为 ${planMsg.confirmCard.status}，无法重复确认。`)
    }

    const card = planMsg.confirmCard
    const mode: CreationMode = input.overrides?.mode ?? card.mode ?? session.creationParams.mode
    const subTemplate: SubTemplateId =
      input.overrides?.subTemplate ?? card.subTemplate ?? session.creationParams.subTemplate
    const reviewMode: ReviewMode =
      input.overrides?.reviewMode ?? card.reviewMode ?? session.creationParams.reviewMode
    const worldOutlineReviewPolicy: WorldOutlineReviewPolicy =
      input.overrides?.worldOutlineReviewPolicy ??
      card.worldOutlineReviewPolicy ??
      session.creationParams.worldOutlineReviewPolicy ??
      'follow'
    const proseReviewTiming: ProseReviewTiming =
      input.overrides?.proseReviewTiming ??
      card.proseReviewTiming ??
      session.creationParams.proseReviewTiming ??
      'after-complete'
    const targetWordCount =
      input.overrides?.targetWordCount ?? card.targetWordCount ?? session.creationParams.targetWordCount
    const wordCountToleranceMode =
      input.overrides?.wordCountToleranceMode ??
      card.wordCountToleranceMode ??
      session.creationParams.wordCountToleranceMode
    const wordCountTolerancePct =
      input.overrides?.wordCountTolerancePct ??
      card.wordCountTolerancePct ??
      session.creationParams.wordCountTolerancePct
    const deliveryBatchMode: DeliveryBatchMode | undefined =
      input.overrides?.deliveryBatchMode ??
      card.deliveryBatchMode ??
      session.creationParams.deliveryBatchMode
    const deliveryChapterCount: number | undefined =
      input.overrides?.deliveryChapterCount ??
      card.deliveryChapterCount ??
      session.creationParams.deliveryChapterCount
    const chapterAllocationMode: ChapterAllocationMode | undefined =
      input.overrides?.chapterAllocationMode ??
      card.chapterAllocationMode ??
      session.creationParams.chapterAllocationMode
    const plannedChapterCount: number | undefined =
      input.overrides?.plannedChapterCount ??
      card.plannedChapterCount ??
      session.creationParams.plannedChapterCount
    const wordsPerChapter: number | undefined =
      input.overrides?.wordsPerChapter ??
      card.wordsPerChapter ??
      session.creationParams.wordsPerChapter
    const writingStyle =
      input.overrides?.writingStyle ?? card.writingStyle ?? session.creationParams.writingStyle
    const writingStyleCustom =
      input.overrides?.writingStyleCustom ??
      card.writingStyleCustom ??
      session.creationParams.writingStyleCustom
    const title = input.overrides?.title?.trim() || card.suggestedTitle || '未命名新作'
    const maxRevisions = Math.max(0, input.overrides?.maxRevisions ?? 2)
    if (input.overrides?.extraNote?.trim()) {
      card.executePrompt = `${card.executePrompt}\n\n【作者确认前补充要求】\n${input.overrides.extraNote.trim()}`
    }

    const needsWorldArchitect = Boolean(
      input.overrides?.needsWorldArchitect ??
        card.needsWorldArchitect ??
        input.overrides?.includeArchitects
    )
    const needsOutlineArchitect = Boolean(
      input.overrides?.needsOutlineArchitect ??
        card.needsOutlineArchitect ??
        input.overrides?.includeArchitects
    )
    const stopAfterStage: MilestoneStopAt =
      input.overrides?.stopAfterStage ??
      card.stopAfterStage ??
      session.creationParams.stopAfterStage ??
      'full'

    card.status = 'confirmed'
    card.suggestedTitle = title
    card.mode = mode
    card.subTemplate = subTemplate
    card.reviewMode = reviewMode
    card.worldOutlineReviewPolicy = worldOutlineReviewPolicy
    card.proseReviewTiming = proseReviewTiming
    card.targetWordCount = targetWordCount
    card.wordCountToleranceMode = wordCountToleranceMode
    card.wordCountTolerancePct = wordCountTolerancePct
    card.deliveryBatchMode = deliveryBatchMode
    card.deliveryChapterCount = deliveryChapterCount
    card.chapterAllocationMode = chapterAllocationMode
    card.plannedChapterCount = plannedChapterCount
    card.wordsPerChapter = wordsPerChapter
    card.needsWorldArchitect = needsWorldArchitect
    card.needsOutlineArchitect = needsOutlineArchitect
    card.stopAfterStage = stopAfterStage
    card.writingStyle = writingStyle
    card.writingStyleCustom = writingStyleCustom
    planMsg.actionExecuted = true

    session.creationParams = {
      ...session.creationParams,
      mode,
      subTemplate,
      reviewMode,
      worldOutlineReviewPolicy,
      proseReviewTiming,
      targetWordCount,
      wordCountToleranceMode,
      wordCountTolerancePct,
      deliveryBatchMode,
      deliveryChapterCount,
      chapterAllocationMode,
      plannedChapterCount,
      wordsPerChapter,
      stopAfterStage,
      writingStyle,
      writingStyleCustom,
      genreExplicitlyChosen: true,
      projectTitle: title
    }

    // 1. Auto-create project if needed and auto-grant permission with ZERO prompt
    let projectRoot = session.activeProjectRoot
    let entryRelPath = defaultDraftRelPath(mode)
    let isNewProject = false
    const changedFiles = new Set<string>()

    if (!projectRoot || input.overrides?.createNewProject) {
      const created = this.tools.novel_create_project(session.id, {
        title,
        mode,
        subTemplate
      })
      projectRoot = created.summary.rootPath
      entryRelPath = created.entryRelPath
      isNewProject = true
      changedFiles.add(entryRelPath)

      const normNew = path.resolve(projectRoot).toLowerCase()
      if (!session.projectRoots.some((r) => path.resolve(r).toLowerCase() === normNew)) {
        session.projectRoots.push(projectRoot)
      }
      session.activeProjectRoot = projectRoot
      session.permission = this.guard.getPolicy(session.id)
    }

    const projectCardMsg: ChatMessage = {
      id: `msg_proj_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
      role: 'assistant',
      kind: 'project-card',
      content: isNewProject
        ? `已自动创建作品《${title}》并免审批授予当前会话读写权限。`
        : `已在作品《${title}》中启动协同创作。`,
      projectCard: {
        projectRoot,
        title,
        mode,
        entryRelPath,
        isNewProject,
        autoGranted: isNewProject,
        changedFiles: Array.from(changedFiles)
      },
      timestamp: Date.now()
    }
    session.messages.push(projectCardMsg)

    return this.executeCrewPipeline({
      session,
      title,
      mode,
      subTemplate,
      reviewMode,
      worldOutlineReviewPolicy,
      proseReviewTiming,
      projectRoot,
      entryRelPath,
      executePrompt: card.executePrompt,
      planSummary: card.summary,
      needsWorldArchitect,
      needsOutlineArchitect,
      stopAfterStage,
      runWriter: true,
      runReview: true,
      maxRevisions,
      customStepTitles: card.workflowSteps,
      changedFiles,
      projectCardMsg,
      onStreamEvent: input.onStreamEvent
    })
  }

  async continueFromCheckpoint(input: ContinueCheckpointInput): Promise<AgentSessionRecord> {
    const session = this.requireSession(input.sessionId)
    const msg = session.messages.find((m) => m.checkpointCard?.id === input.checkpointId)
    if (!msg?.checkpointCard) {
      throw new Error(`未找到阶段验收卡片：${input.checkpointId}`)
    }
    const card = msg.checkpointCard
    if (card.status === 'continued') {
      return session
    }

    if (input.decision === 'revise') {
      card.status = 'revising'
      msg.actionExecuted = true
      const noteText = input.extraNote?.trim()
      session.messages.push({
        id: `msg_chk_rev_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
        role: 'assistant',
        kind: 'text',
        content: noteText
          ? `已记录你在「${card.title}」节点的修改意见（${noteText}），已暂缓后续写作，请继续在对话中细化。`
          : `好的，先停留在「${card.title}」阶段，请告诉我需要修改或补充的内容。`,
        timestamp: Date.now()
      })
      return this.persistAndEmit(session)
    }

    card.status = 'continued'
    msg.actionExecuted = true
    const rc = card.remainingConfig
    const appendedPrompt = input.extraNote?.trim()
      ? `${rc.executePrompt}\n\n【作者阶段验收补充意见】\n${input.extraNote.trim()}`
      : rc.executePrompt

    const needOutlineNext = card.stage === 'world' && rc.needsOutlineArchitect
    const nextStopAfter: MilestoneStopAt =
      card.stage === 'world' && rc.stopAfterStage === 'world' ? 'full' : rc.stopAfterStage ?? 'full'

    this.pushBoardMessage(session, {
      fromId: 'user',
      fromName: '作者',
      fromRole: 'user',
      toId: 'all',
      toName: '创作组全员',
      toRole: 'all',
      kind: 'dispatch',
      content: `作者已确认通过「${card.title}」，继续推进下一阶段：${card.nextStageLabel}。`
    })
    this.persistAndEmit(session)

    return this.executeCrewPipeline({
      session,
      title: rc.title,
      mode: rc.mode,
      subTemplate: rc.subTemplate,
      reviewMode: rc.reviewMode,
      worldOutlineReviewPolicy:
        rc.worldOutlineReviewPolicy ?? session.creationParams.worldOutlineReviewPolicy ?? 'follow',
      proseReviewTiming:
        rc.proseReviewTiming ?? session.creationParams.proseReviewTiming ?? 'after-complete',
      projectRoot: rc.projectRoot,
      entryRelPath: rc.entryRelPath,
      executePrompt: appendedPrompt,
      needsWorldArchitect: false,
      needsOutlineArchitect: needOutlineNext,
      stopAfterStage: nextStopAfter === 'world' ? 'full' : nextStopAfter,
      runWriter: rc.runWriter,
      runReview: rc.runReview,
      maxRevisions: rc.maxRevisions,
      onStreamEvent: input.onStreamEvent
    })
  }

  private async executeCrewPipeline(cfg: {
    session: AgentSessionRecord
    title: string
    mode: CreationMode
    subTemplate: SubTemplateId
    reviewMode: ReviewMode
    worldOutlineReviewPolicy?: WorldOutlineReviewPolicy
    proseReviewTiming?: ProseReviewTiming
    projectRoot: string
    entryRelPath: string
    isNewProject?: boolean
    executePrompt: string
    planSummary?: string
    needsWorldArchitect: boolean
    needsOutlineArchitect: boolean
    stopAfterStage?: MilestoneStopAt
    runWriter?: boolean
    runReview?: boolean
    skipWorldWriting?: boolean
    skipOutlineWriting?: boolean
    maxRevisions: number
    customStepTitles?: string[]
    emitProjectCard?: boolean
    changedFiles?: Set<string>
    projectCardMsg?: ChatMessage
    onStreamEvent?: (ev: StreamChunkEvent) => void
  }): Promise<AgentSessionRecord> {
    const {
      session,
      title,
      mode,
      subTemplate,
      reviewMode,
      projectRoot,
      entryRelPath,
      executePrompt,
      needsWorldArchitect,
      needsOutlineArchitect,
      maxRevisions,
      projectCardMsg
    } = cfg
    const worldOutlineReviewPolicy: WorldOutlineReviewPolicy =
      cfg.worldOutlineReviewPolicy ?? session.creationParams.worldOutlineReviewPolicy ?? 'follow'
    const proseReviewTiming: ProseReviewTiming =
      cfg.proseReviewTiming ?? session.creationParams.proseReviewTiming ?? 'after-complete'
    const stopAfterStage: MilestoneStopAt = cfg.stopAfterStage ?? 'full'
    const runWriter = cfg.runWriter !== false
    const runReview = cfg.runReview !== false
    const shouldReviewWorldOutline =
      runReview &&
      (reviewMode === 'single' || reviewMode === 'advanced') &&
      worldOutlineReviewPolicy !== 'skip'
    const changedFiles = cfg.changedFiles ?? new Set<string>()
    const coordinator = this.ensureMember(session, 'coordinator', session.coordinatorSelection)

    this.activePipelineSessionIds.add(session.id)
    this.pausedPipelineSessionIds.delete(session.id)
    if (session.pausedWorkflow?.status === 'paused') {
      const staleId = session.pausedWorkflow.id
      for (const m of session.messages) {
        if (m.pausedWorkflowCard?.id === staleId && m.pausedWorkflowCard.status === 'paused') {
          m.pausedWorkflowCard.status = 'discarded'
          m.actionExecuted = true
        }
      }
      session.pausedWorkflow = undefined
    }

    // 2. Always execute via persistent Swarm crew members (writer + reviewers / architects)
    session.creationParams.teamEnabled = true
    const draftRelPath = defaultDraftRelPath(mode)
    const now = Date.now()
    session.workflowStartedAt = now

    const writerStyleDirective = buildWritingStyleDirective(
      session.creationParams.writingStyle,
      session.creationParams.writingStyleCustom,
      mode
    )
    const worldDirective = buildStageDeliveryDirective(session.creationParams, 'world')
    const outlineDirective = buildStageDeliveryDirective(session.creationParams, 'outline')
    const chapterDeliveryDirective = buildStageDeliveryDirective(session.creationParams, 'writer')
    const allocationSummary = computeChapterAllocationSummary(session.creationParams)

    const writer = this.ensureMember(session, 'writer')
    const worldArch = needsWorldArchitect ? this.ensureMember(session, 'world-architect') : undefined
    const outlineArch = needsOutlineArchitect ? this.ensureMember(session, 'outline-architect') : undefined
    const reviewer1 =
      runReview && (reviewMode === 'single' || reviewMode === 'advanced')
        ? this.ensureMember(session, 'reviewer1')
        : undefined
    const reviewer2 =
      runReview && reviewMode === 'advanced' ? this.ensureMember(session, 'reviewer2') : undefined

    // Clear any stale error state on participating crew members before starting a fresh pipeline run
    for (const participating of [worldArch, outlineArch, writer, reviewer1, reviewer2]) {
      if (!participating) continue
      if (participating.state === 'error' || participating.lastError || participating.currentTaskTitle) {
        participating.state = 'waiting'
        participating.lastError = undefined
        participating.currentTaskTitle = undefined
        participating.updatedAt = now
      }
    }

    const draftTaskId = `task_draft_${now}_${crypto.randomBytes(2).toString('hex')}`
    const r1TaskId = `task_r1_${now}_${crypto.randomBytes(2).toString('hex')}`
    const r2TaskId = `task_r2_${now}_${crypto.randomBytes(2).toString('hex')}`
    const deliveryTaskId = `task_deliv_${now}_${crypto.randomBytes(2).toString('hex')}`

    const newTasks: SwarmTaskNode[] = []
    const draftBlockers: string[] = []
    const sanitizedCustomSteps = (cfg.customStepTitles ?? [])
      .map((s) => s.trim())
      .filter((s) => Boolean(s) && !/暂停|等待验收|验收断点|阶段验收/.test(s))
    const usedStepIndices = new Set<number>()
    const resolveRoleStepTitle = (role: SwarmMemberRole, fallback: string): string => {
      const patterns: Record<SwarmMemberRole, RegExp> = {
        coordinator: /总管|汇总|交付/,
        'world-architect': /世界观|设定|资产表|规则/,
        'outline-architect': /大纲|架构|卡点|分集|分章|细纲/,
        writer: /作者|写作|撰写|正文|剧本|开篇|初稿/,
        reviewer1: /审查|一审|质检|审校|核查/,
        reviewer2: /终审|二审|精修|文风/
      }
      const re = patterns[role]
      for (let i = 0; i < sanitizedCustomSteps.length; i++) {
        if (usedStepIndices.has(i)) continue
        if (re.test(sanitizedCustomSteps[i])) {
          usedStepIndices.add(i)
          return sanitizedCustomSteps[i]
        }
      }
      return fallback
    }

    let worldReview1Task: SwarmTaskNode | undefined
    let worldReview2Task: SwarmTaskNode | undefined
    if (worldArch) {
      const worldTaskId = `task_world_${now}_${crypto.randomBytes(2).toString('hex')}`
      newTasks.push({
        id: worldTaskId,
        title: resolveRoleStepTitle('world-architect', `世界观工程师梳理设定`),
        description: `梳理《${title}》核心规则与世界肌理`,
        status: 'pending',
        ownerRole: 'world-architect',
        ownerName: worldArch.displayName,
        blockedBy: [],
        targetRelPath: '设定/世界观/00_核心规则.md',
        revisionCount: 0,
        updatedAt: now
      })
      let worldLastId = worldTaskId
      if (shouldReviewWorldOutline && reviewer1) {
        worldReview1Task = {
          id: `task_wr1_${now}_${crypto.randomBytes(2).toString('hex')}`,
          title: reviewMode === 'advanced' ? '世界观一审审查' : '世界观审查',
          description: '核查世界观规则逻辑闭环与职责边界',
          status: 'pending',
          ownerRole: 'reviewer1',
          ownerName: reviewer1.displayName,
          blockedBy: [worldLastId],
          targetRelPath: '规划/worldplan.md',
          revisionCount: 0,
          updatedAt: now
        }
        newTasks.push(worldReview1Task)
        worldLastId = worldReview1Task.id
      }
      if (shouldReviewWorldOutline && reviewer2) {
        worldReview2Task = {
          id: `task_wr2_${now}_${crypto.randomBytes(2).toString('hex')}`,
          title: '世界观终审审查',
          description: '复核世界观设定张力与下游可写性',
          status: 'pending',
          ownerRole: 'reviewer2',
          ownerName: reviewer2.displayName,
          blockedBy: [worldLastId],
          targetRelPath: '规划/worldplan.md',
          revisionCount: 0,
          updatedAt: now
        }
        newTasks.push(worldReview2Task)
        worldLastId = worldReview2Task.id
      }
      draftBlockers.push(worldLastId)
    }

    let outlineReview1Task: SwarmTaskNode | undefined
    let outlineReview2Task: SwarmTaskNode | undefined
    if (outlineArch) {
      const outlineTaskId = `task_outline_${now}_${crypto.randomBytes(2).toString('hex')}`
      newTasks.push({
        id: outlineTaskId,
        title: resolveRoleStepTitle('outline-architect', `大纲工程师规划结构`),
        description: `构建《${title}》故事架构与开篇细纲`,
        status: 'pending',
        ownerRole: 'outline-architect',
        ownerName: outlineArch.displayName,
        blockedBy: [...draftBlockers],
        targetRelPath: mode === 'long-novel' ? '大纲/01_故事架构.md' : entryRelPath,
        revisionCount: 0,
        updatedAt: now
      })
      let outlineLastId = outlineTaskId
      if (shouldReviewWorldOutline && reviewer1) {
        outlineReview1Task = {
          id: `task_or1_${now}_${crypto.randomBytes(2).toString('hex')}`,
          title: reviewMode === 'advanced' ? '大纲一审审查' : '大纲审查',
          description: '核查大纲与世界观遵循度及篇幅卡点结构',
          status: 'pending',
          ownerRole: 'reviewer1',
          ownerName: reviewer1.displayName,
          blockedBy: [outlineLastId],
          targetRelPath: '规划/outlineplan.md',
          revisionCount: 0,
          updatedAt: now
        }
        newTasks.push(outlineReview1Task)
        outlineLastId = outlineReview1Task.id
      }
      if (shouldReviewWorldOutline && reviewer2) {
        outlineReview2Task = {
          id: `task_or2_${now}_${crypto.randomBytes(2).toString('hex')}`,
          title: '大纲终审审查',
          description: '复核大纲节奏张力与章节期待感',
          status: 'pending',
          ownerRole: 'reviewer2',
          ownerName: reviewer2.displayName,
          blockedBy: [outlineLastId],
          targetRelPath: '规划/outlineplan.md',
          revisionCount: 0,
          updatedAt: now
        }
        newTasks.push(outlineReview2Task)
        outlineLastId = outlineReview2Task.id
      }
      draftBlockers.push(outlineLastId)
    }

    const draftTask: SwarmTaskNode = {
      id: draftTaskId,
      title: resolveRoleStepTitle('writer', `作者规划写作`),
      description: executePrompt.slice(0, 120),
      status: 'pending',
      ownerRole: 'writer',
      ownerName: writer.displayName,
      blockedBy: draftBlockers,
      targetRelPath: draftRelPath,
      revisionCount: 0,
      updatedAt: now
    }
    if (runWriter) {
      newTasks.push(draftTask)
    }

    let lastTaskId = runWriter ? draftTask.id : draftBlockers[draftBlockers.length - 1] ?? deliveryTaskId

    let review1Task: SwarmTaskNode | undefined
    if (reviewer1) {
      review1Task = {
        id: r1TaskId,
        title: resolveRoleStepTitle('reviewer1', reviewMode === 'advanced' ? '正文一审审查中' : '正文审查中'),
        description: '核查逻辑一致性、节奏与商业红线',
        status: 'pending',
        ownerRole: 'reviewer1',
        ownerName: reviewer1.displayName,
        blockedBy: runWriter ? [draftTask.id] : [...draftBlockers],
        targetRelPath: draftRelPath,
        revisionCount: 0,
        updatedAt: now
      }
      newTasks.push(review1Task)
      lastTaskId = review1Task.id
    }

    let review2Task: SwarmTaskNode | undefined
    if (reviewer2) {
      review2Task = {
        id: r2TaskId,
        title: resolveRoleStepTitle('reviewer2', '正文终审文风与节奏'),
        description: '精修去 AI 味、对白张力与呼吸感',
        status: 'pending',
        ownerRole: 'reviewer2',
        ownerName: reviewer2.displayName,
        blockedBy: [lastTaskId],
        targetRelPath: draftRelPath,
        revisionCount: 0,
        updatedAt: now
      }
      newTasks.push(review2Task)
      lastTaskId = review2Task.id
    }

    const deliveryTask: SwarmTaskNode = {
      id: deliveryTaskId,
      title: `总管汇总交付《${title}》`,
      description: '整理成果并回传作品卡片与审查结论',
      status: 'pending',
      ownerRole: 'coordinator',
      ownerName: coordinator.displayName,
      blockedBy: lastTaskId === deliveryTaskId ? [] : [lastTaskId],
      targetRelPath: draftRelPath,
      revisionCount: 0,
      updatedAt: now
    }
    newTasks.push(deliveryTask)

    session.tasks.push(...newTasks)
    const workflowSteps: WorkflowStepRecord[] = newTasks.map((t) => ({
      id: t.id,
      title: t.title,
      status: 'pending',
      ownerRole: t.ownerRole,
      ownerName: t.ownerName
    }))
    session.liveWorkflowSteps = workflowSteps

    const workflowToolLogs: ChatToolLogItem[] = []
    const workflowThinkingParts: string[] = []

    const syncLiveStep = (
      stepId: string,
      patch: Partial<WorkflowStepRecord>,
      currentAction?: string
    ) => {
      const targetTask = session.tasks.find((t) => t.id === stepId)
      if (targetTask) {
        if (patch.status) targetTask.status = patch.status === 'failed' ? 'revise' : patch.status
        if (patch.title) targetTask.title = patch.title
        if (patch.startedAt) targetTask.startedAt = patch.startedAt
        if (patch.finishedAt) targetTask.finishedAt = patch.finishedAt
        if (patch.durationMs) targetTask.durationMs = patch.durationMs
        targetTask.updatedAt = Date.now()
      }
      const wfTarget = workflowSteps.find((s) => s.id === stepId)
      if (wfTarget) {
        Object.assign(wfTarget, patch)
      }
      session.liveWorkflowSteps = workflowSteps
      this.persistAndEmit(session)
      cfg.onStreamEvent?.({
        requestId: `wf_${Date.now()}`,
        type: 'workflow_steps',
        steps: workflowSteps.map((s) => ({ ...s })),
        currentAction: currentAction ?? wfTarget?.title,
        stepStartedAt: patch.startedAt ?? wfTarget?.startedAt ?? Date.now(),
        swarmSessionId: session.id
      })
    }

    const pushCoordinatorReceipt = (text: string) => {
      session.messages.push({
        id: `msg_rcpt_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
        role: 'assistant',
        kind: 'text',
        content: text,
        timestamp: Date.now()
      })
      this.persistAndEmit(session)
    }

    const appendDynamicWorkflowNode = (node: {
      id: string
      title: string
      description: string
      ownerRole: SwarmMemberRole
      ownerName: string
      blockedBy: string[]
      status: 'pending' | 'in_progress'
      targetRelPath?: string
      insertAfterId?: string
    }): SwarmTaskNode => {
      const ts = Date.now()
      const taskNode: SwarmTaskNode = {
        id: node.id,
        title: node.title,
        description: node.description,
        status: node.status,
        ownerRole: node.ownerRole,
        ownerName: node.ownerName,
        blockedBy: node.blockedBy,
        targetRelPath: node.targetRelPath ?? draftRelPath,
        revisionCount: 0,
        ...(node.status === 'in_progress' ? { startedAt: ts } : {}),
        updatedAt: ts
      }
      const afterTaskIdx = node.insertAfterId
        ? session.tasks.findIndex((t) => t.id === node.insertAfterId)
        : -1
      const deliveryIdx = session.tasks.findIndex((t) => t.id === deliveryTaskId)
      if (afterTaskIdx >= 0) session.tasks.splice(afterTaskIdx + 1, 0, taskNode)
      else if (deliveryIdx >= 0) session.tasks.splice(deliveryIdx, 0, taskNode)
      else session.tasks.push(taskNode)

      const wfNode: WorkflowStepRecord = {
        id: node.id,
        title: node.title,
        status: node.status,
        ownerRole: node.ownerRole,
        ownerName: node.ownerName,
        ...(node.status === 'in_progress' ? { startedAt: ts } : {})
      }
      const afterWfIdx = node.insertAfterId
        ? workflowSteps.findIndex((s) => s.id === node.insertAfterId)
        : -1
      const wfDeliveryIdx = workflowSteps.findIndex((s) => s.id === deliveryTaskId)
      if (afterWfIdx >= 0) workflowSteps.splice(afterWfIdx + 1, 0, wfNode)
      else if (wfDeliveryIdx >= 0) workflowSteps.splice(wfDeliveryIdx, 0, wfNode)
      else workflowSteps.push(wfNode)
      session.liveWorkflowSteps = workflowSteps
      this.persistAndEmit(session)
      cfg.onStreamEvent?.({
        requestId: `wf_${ts}`,
        type: 'workflow_steps',
        steps: workflowSteps.map((s) => ({ ...s })),
        currentAction: node.title,
        stepStartedAt: ts,
        swarmSessionId: session.id
      })
      return taskNode
    }

    const resolvePeerConsultations = async (
      sourceMember: SwarmMemberRecord,
      rawText: string
    ): Promise<string> => {
      const peerReqs = parseAgentPeerMessages(rawText).slice(0, 1)
      if (peerReqs.length === 0) return ''
      const answers: string[] = []
      for (const req of peerReqs) {
        if (req.to === sourceMember.role) continue
        const target = this.ensureMember(session, req.to)
        this.pushBoardMessage(session, {
          fromId: sourceMember.id,
          fromName: sourceMember.displayName,
          fromRole: sourceMember.role,
          fromAvatarId: sourceMember.avatarId,
          toId: target.id,
          toName: target.displayName,
          toRole: target.role,
          kind: 'question',
          modelLabel: `${sourceMember.selection.backendId}/${sourceMember.selection.model}`,
          content: req.message
        })
        try {
          const peerRes = await this.invokeMember({
            session,
            member: target,
            systemPrompt: `${CREW_DIRECT_OUTPUT_GUARD}\n\n你是墨枢 InkNexus Studio 的「${target.displayName}」，正在响应同伴 @${sourceMember.displayName} 的跨职能核对询问。请直接围绕作品《${title}》给出简明清晰的纯文本解答，严禁调用任何工具。`,
            userPrompt: `来自 @${sourceMember.displayName} 的协同询问：\n${req.message}`,
            taskTitle: `回应 @${sourceMember.displayName} 沟通`,
            readOnlyTools: true,
            onStreamEvent: cfg.onStreamEvent
          })
          const cleanAnswer = stripAgentMarkupPreservingMarkdown(peerRes.fullText).trim()
          this.pushBoardMessage(session, {
            fromId: target.id,
            fromName: target.displayName,
            fromRole: target.role,
            fromAvatarId: target.avatarId,
            toId: sourceMember.id,
            toName: sourceMember.displayName,
            toRole: sourceMember.role,
            kind: 'draft',
            modelLabel: `${target.selection.backendId}/${target.selection.model}`,
            content: cleanAnswer.slice(0, 500)
          })
          answers.push(`【${target.displayName}回应 @${sourceMember.displayName}】\n${cleanAnswer}`)
        } catch (peerErr) {
          if (this.pausedPipelineSessionIds.has(session.id) || this.preemptedPipelineSessionIds.has(session.id)) {
            throw peerErr
          }
          const peerErrMsg = peerErr instanceof Error ? peerErr.message : String(peerErr)
          target.state = 'waiting'
          target.lastError = undefined
          target.currentTaskTitle = undefined
          target.updatedAt = Date.now()
          this.persistAndEmit(session)
          this.pushBoardMessage(session, {
            fromId: 'monitor',
            fromName: '监察哨',
            fromRole: 'monitor',
            toId: 'all',
            toName: '创作组全员',
            toRole: 'all',
            kind: 'system',
            modelLabel: `${target.selection.backendId}/${target.selection.model}`,
            content: `[协同询问已跳过] @${target.displayName} 响应跨职能核对时出现非致命异常（${peerErrMsg.slice(0, 120)}），已自动跳过该补充核对并继续主流程。`
          })
        }
      }
      return answers.join('\n\n')
    }

    const distilledBrief = this.distillPlanBrief(executePrompt, cfg.planSummary)
    const activeRolesList = [
      worldArch ? ROLE_DISPLAY_NAMES['world-architect'] : '',
      outlineArch ? ROLE_DISPLAY_NAMES['outline-architect'] : '',
      runWriter ? ROLE_DISPLAY_NAMES.writer : '',
      reviewer1 ? ROLE_DISPLAY_NAMES.reviewer1 : '',
      reviewer2 ? ROLE_DISPLAY_NAMES.reviewer2 : ''
    ].filter(Boolean)

    try {
      this.writeStructuredPlanFile({
        sessionId: session.id,
        projectRoot,
        relPath: '规划/plan.md',
        heading: `《${title}》协同企划书 (plan.md)`,
        ownerRole: 'coordinator',
        body: [
          `- **体裁模式**：${mode} / ${subTemplate}`,
          `- **篇幅与章节规划**：${allocationSummary.label}`,
          chapterDeliveryDirective ? `- **交付与字数约束**：${chapterDeliveryDirective}` : '',
          `- **文风基调**：${writerStyleDirective}`,
          `- **审查机制**：${reviewMode}（大纲/世界观：${getWorldOutlineReviewPolicyLabel(worldOutlineReviewPolicy)}；正文审查时机：${getProseReviewTimingLabel(proseReviewTiming)}）`,
          `- **协同角色**：${activeRolesList.join(' → ') || '总管直出'}`,
          `- **阶段验收断点**：${stopAfterStage === 'world' ? '仅完成世界观后暂停验收' : stopAfterStage === 'outline' ? '完成世界观+大纲后暂停验收' : '全流程完成至正文与审查交付'}`,
          '',
          '## 核心创作要求',
          distilledBrief || executePrompt.slice(0, 1200)
        ]
          .filter(Boolean)
          .join('\n')
      })
      changedFiles.add('规划/plan.md')
    } catch {
      // ignore plan.md write errors if workspace already has custom permissions
    }

    const syncScaffoldAtStage = (
      stage: 'plan' | 'world' | 'outline' | 'draft',
      overrides?: { worldText?: string; outlineText?: string; draftText?: string; draftRelPath?: string }
    ) => {
      try {
        const synced = syncProjectScaffoldFiles({
          projectRoot,
          title,
          mode,
          subTemplate,
          stage,
          briefText: distilledBrief || executePrompt,
          styleDirective: writerStyleDirective,
          ...overrides
        })
        for (const rel of synced) changedFiles.add(rel)
      } catch {
        // scaffold sync is best-effort and must never fail the pipeline
      }
    }
    syncScaffoldAtStage('plan')

    const firstTarget = worldArch ?? outlineArch ?? writer
    this.pushBoardMessage(session, {
      fromId: coordinator.id,
      fromName: coordinator.displayName,
      fromRole: 'coordinator',
      fromAvatarId: coordinator.avatarId,
      toId: firstTarget.id,
      toName: firstTarget.displayName,
      toRole: firstTarget.role,
      kind: 'dispatch',
      modelLabel: `${coordinator.selection.backendId}/${coordinator.selection.model}`,
      content: `企划书已落盘 \`规划/plan.md\`！派发《${title}》任务给 @${firstTarget.displayName}（审查模式：${reviewMode}；${allocationSummary.label}）。`
    })
    this.persistAndEmit(session)

    if (worldArch) {
      pushCoordinatorReceipt(`已启动世界观搭建，交由「${worldArch.displayName}」处理。`)
    } else if (outlineArch) {
      pushCoordinatorReceipt(`已启动大纲规划，交由「${outlineArch.displayName}」处理。`)
    } else if (runWriter) {
      pushCoordinatorReceipt(`已启动正文创作，交由「${writer.displayName}」开始撰写。`)
    }

    const reviewLogs: string[] = []

    const runStageReviewLoop = async (rp: {
      artifactStage: 'world' | 'outline'
      stageLabel: string
      authorMember: SwarmMemberRecord
      authorSystemPrompt: string
      primaryTask: SwarmTaskNode
      primaryRelPath?: string
      planRelPath: string
      planHeading: string
      initialText: string
      stageDirective: string
      r1Task?: SwarmTaskNode
      r2Task?: SwarmTaskNode
      nextRoleTarget?: SwarmMemberRecord
    }): Promise<string> => {
      let currentText = rp.initialText
      const tiers: Array<{ round: 1 | 2; reviewer: SwarmMemberRecord; task: SwarmTaskNode }> = []
      if (reviewer1 && rp.r1Task) {
        tiers.push({ round: 1, reviewer: reviewer1, task: rp.r1Task })
      }
      if (reviewer2 && rp.r2Task) {
        tiers.push({ round: 2, reviewer: reviewer2, task: rp.r2Task })
      }
      if (tiers.length === 0) return currentText

      for (let tIdx = 0; tIdx < tiers.length; tIdx++) {
        const tier = tiers[tIdx]
        let currentReviewTask = tier.task
        const tierLabel = tier.round === 1 ? (reviewer2 ? '一审' : '审查') : '终审'

        for (let attempt = 0; attempt <= maxRevisions; attempt++) {
          const rStart = Date.now()
          syncLiveStep(
            currentReviewTask.id,
            { status: 'in_progress', startedAt: rStart },
            currentReviewTask.title
          )

          const stagePrimaryPaths = [rp.planRelPath, ...(rp.primaryRelPath ? [rp.primaryRelPath] : [])]
          const rRes = await this.invokeReviewerWithDiskHandoff({
            session,
            reviewer: tier.reviewer,
            reviewMode,
            round: tier.round,
            artifactStage: rp.artifactStage,
            title,
            mode,
            subTemplate,
            projectRoot,
            primaryRelPaths: stagePrimaryPaths,
            fallbackInlineText: currentText,
            chapterDirective: rp.stageDirective,
            attempt: attempt + 1,
            taskTitle: `${rp.stageLabel}${tierLabel}第 ${attempt + 1} 轮`,
            onStreamEvent: cfg.onStreamEvent
          })
          workflowToolLogs.push(...rRes.toolLogs)
          if (rRes.thinkingText) {
            workflowThinkingParts.push(`【${tier.reviewer.displayName}】${rRes.thinkingText}`)
          }

          const parsed = parseReviewOutput(rRes.fullText)
          reviewLogs.push(
            `${rp.stageLabel}${tierLabel}第${attempt + 1}轮：${parsed.verdict} — ${parsed.summary}`
          )

          const rEnd = Date.now()
          if (parsed.verdict === 'PASS' || attempt === maxRevisions) {
            syncLiveStep(currentReviewTask.id, {
              status: 'completed',
              finishedAt: rEnd,
              durationMs: rEnd - rStart,
              detail: parsed.summary
            })
            const nextTierTarget =
              tIdx + 1 < tiers.length
                ? tiers[tIdx + 1].reviewer
                : (rp.nextRoleTarget ?? coordinator)
            this.pushBoardMessage(session, {
              fromId: tier.reviewer.id,
              fromName: tier.reviewer.displayName,
              fromRole: tier.reviewer.role,
              fromAvatarId: tier.reviewer.avatarId,
              toId: nextTierTarget.id,
              toName: nextTierTarget.displayName,
              toRole: nextTierTarget.role,
              kind: parsed.verdict === 'PASS' ? 'review-pass' : 'review-revise',
              round: attempt + 1,
              modelLabel: `${tier.reviewer.selection.backendId}/${tier.reviewer.selection.model}`,
              content:
                parsed.verdict === 'PASS'
                  ? `${rp.stageLabel}${tierLabel}通过（第 ${attempt + 1} 轮），@${nextTierTarget.displayName} 请接手：${parsed.summary}`
                  : `${rp.stageLabel}${tierLabel}已达最大返修轮次，转交 @${nextTierTarget.displayName}：${parsed.summary}`
            })
            break
          }

          rp.primaryTask.revisionCount += 1
          currentReviewTask.revisionCount += 1
          syncLiveStep(currentReviewTask.id, {
            status: 'revise',
            finishedAt: rEnd,
            durationMs: rEnd - rStart,
            detail: parsed.summary
          })

          this.pushBoardMessage(session, {
            fromId: tier.reviewer.id,
            fromName: tier.reviewer.displayName,
            fromRole: tier.reviewer.role,
            fromAvatarId: tier.reviewer.avatarId,
            toId: rp.authorMember.id,
            toName: rp.authorMember.displayName,
            toRole: rp.authorMember.role,
            kind: 'review-revise',
            round: attempt + 1,
            modelLabel: `${tier.reviewer.selection.backendId}/${tier.reviewer.selection.model}`,
            content: `@${rp.authorMember.displayName} ${rp.stageLabel}${tierLabel}打回返修（第 ${attempt + 1} 轮）：${parsed.summary}${
              parsed.issues.length ? `\n问题清单：${parsed.issues.join('；')}` : ''
            }`
          })
          pushCoordinatorReceipt(
            `${rp.stageLabel}审查需返修（第 ${attempt + 1} 轮：${parsed.summary}），已退回「${rp.authorMember.displayName}」修订。`
          )

          const shortNote = parsed.summary ? `（${parsed.summary.slice(0, 18)}）` : ''
          const reviseStepId = `task_rev_${rp.artifactStage}_${tier.round}_${attempt + 1}_${Date.now()}`
          const nextRevStepId = `task_r_${rp.artifactStage}_${tier.round}_${attempt + 2}_${Date.now()}`
          appendDynamicWorkflowNode({
            id: reviseStepId,
            title: `${rp.authorMember.displayName}正在修订${rp.stageLabel}第 ${rp.primaryTask.revisionCount} 版${shortNote}`,
            description: parsed.summary,
            ownerRole: rp.authorMember.role,
            ownerName: rp.authorMember.displayName,
            blockedBy: [currentReviewTask.id],
            status: 'in_progress',
            targetRelPath: rp.planRelPath,
            insertAfterId: currentReviewTask.id
          })
          const nextReviewTask = appendDynamicWorkflowNode({
            id: nextRevStepId,
            title: `${rp.stageLabel}${tierLabel}复审中（第 ${attempt + 2} 轮）`,
            description: `复核${rp.stageLabel}修改后的逻辑与职责边界`,
            ownerRole: tier.reviewer.role,
            ownerName: tier.reviewer.displayName,
            blockedBy: [reviseStepId],
            status: 'pending',
            targetRelPath: rp.planRelPath,
            insertAfterId: reviseStepId
          })

          const revStart = Date.now()
          const revRes = await this.invokeMember({
            session,
            member: rp.authorMember,
            systemPrompt: rp.authorSystemPrompt,
            userPrompt: `${rp.stageLabel}${tierLabel} @${tier.reviewer.displayName} 提出修订意见：${parsed.summary}\n具体问题：\n${parsed.issues.join('\n')}\n\n请严格对照修改要求修复全部问题，严禁越界代写下游内容，直接输出完整修订后定稿：\n${currentText}`,
            taskTitle: `修订${rp.stageLabel}（第 ${rp.primaryTask.revisionCount} 次）`,
            onStreamEvent: cfg.onStreamEvent
          })
          workflowToolLogs.push(...revRes.toolLogs)
          if (revRes.thinkingText) {
            workflowThinkingParts.push(`【${rp.authorMember.displayName}】${revRes.thinkingText}`)
          }

          currentText =
            stripAgentMarkupPreservingMarkdown(revRes.fullText).trim() || revRes.fullText
          if (rp.primaryRelPath) {
            this.tools.novel_write_asset(
              session.id,
              projectRoot,
              rp.primaryRelPath,
              currentText,
              `${rp.stageLabel}修订第 ${rp.primaryTask.revisionCount} 版`,
              rp.authorMember.role
            )
            changedFiles.add(rp.primaryRelPath)
          }
          this.writeStructuredPlanFile({
            sessionId: session.id,
            projectRoot,
            relPath: rp.planRelPath,
            heading: rp.planHeading,
            ownerRole: rp.authorMember.role,
            body: currentText
          })
          changedFiles.add(rp.planRelPath)

          const revEnd = Date.now()
          syncLiveStep(reviseStepId, {
            status: 'completed',
            title: `${rp.authorMember.displayName}完成${rp.stageLabel}第 ${rp.primaryTask.revisionCount} 版修订`,
            finishedAt: revEnd,
            durationMs: revEnd - revStart
          })

          this.pushBoardMessage(session, {
            fromId: rp.authorMember.id,
            fromName: rp.authorMember.displayName,
            fromRole: rp.authorMember.role,
            fromAvatarId: rp.authorMember.avatarId,
            toId: tier.reviewer.id,
            toName: tier.reviewer.displayName,
            toRole: tier.reviewer.role,
            kind: 'draft',
            round: attempt + 2,
            modelLabel: `${rp.authorMember.selection.backendId}/${rp.authorMember.selection.model}`,
            content: `已完成${rp.stageLabel}第 ${rp.primaryTask.revisionCount} 次修订并更新 \`${rp.planRelPath}\`，@${tier.reviewer.displayName} 请复审。`
          })
          currentReviewTask = nextReviewTask
        }
      }
      return currentText
    }

    let currentStage: 'world' | 'outline' | 'draft' | 'review' = worldArch
      ? 'world'
      : outlineArch
        ? 'outline'
        : runWriter
          ? 'draft'
          : 'review'
    let currentSubStage:
      | 'world-write'
      | 'world-review'
      | 'outline-write'
      | 'outline-review'
      | 'draft'
      | 'review' =
      currentStage === 'world'
        ? cfg.skipWorldWriting
          ? 'world-review'
          : 'world-write'
        : currentStage === 'outline'
          ? cfg.skipOutlineWriting
            ? 'outline-review'
            : 'outline-write'
          : currentStage

    try {
      // Optional architect prep tasks
      let architectContext = ''
      if (worldArch) {
        currentStage = 'world'
        const wTask = newTasks.find((t) => t.ownerRole === 'world-architect')!
        const wStart = Date.now()
        const worldSystem = [
          `你是墨枢「${ROLE_DISPLAY_NAMES['world-architect']}」，专职构建《${title}》的世界观规则与核心设定资产表。`,
          '【你的职责边界】',
          '1. 严格按照项目磁盘中的 `规划/plan.md` 与下方核心需求工作，仅负责输出可落地的世界规则、势力体系、力量代价、关键场景与人物/资产设定，**严禁越界编写分章/分集剧情大纲，严禁代写任何小说正文或剧本台词**；',
          '2. **防复读原则**：禁止在思考或输出中重复复述同一分析，结论明确后立即输出完整定稿；',
          '【自我验收清单】',
          worldOutlineReviewPolicy === 'skip'
            ? '- 当前已设为「大纲/世界观不审查」，请确保规则闭环、代价清晰、设定资产完整且无越界大纲或正文内容后直接交付；'
            : reviewMode === 'self'
              ? '- 请在输出终稿前完成冷静自审：核查规则与代价是否自洽闭环、势力与资产要素是否足够支撑全书规模、全文是否完全不含大纲分章表与正文/对白切片，自审合格后直接交付；'
              : '- 输出前自检：规则闭环、代价清晰、设定资产完整，且无越界大纲或正文内容；',
          '【交付与交接方式】',
          `- **工具与直出硬性约束**：严禁调用 \`write_to_file\`、\`replace_file_content\`、\`run_command\` 等写文件或命令行工具！只需直接输出纯净完整的 Markdown 设定文档正文，系统会自动为你落盘至 \`${wTask.targetRelPath ?? '设定/世界观/00_核心规则.md'}\` 与 \`规划/worldplan.md\`；`,
          shouldReviewWorldOutline && reviewer1
            ? `- 落盘后系统将自动转交 @${reviewer1.displayName} 审核，审查 PASS 后由总管交接给${outlineArch ? '大纲工程师' : '作者'}。`
            : worldOutlineReviewPolicy === 'skip'
              ? `- 落盘后将跳过世界观审查，直接交接给${outlineArch ? '大纲工程师' : '作者'}。`
              : `- 自审定稿落盘后将自动交接给${outlineArch ? '大纲工程师' : '作者'}。`,
          `仅当遇到阻塞下游工作的重大设定缺口时才可在文末附带 \`<inknexus_peer>{"to":"${outlineArch ? 'outline-architect' : 'writer'}","message":"..."}</inknexus_peer>\`；常规阶段交接由系统自动完成，请勿额外发送 \`<inknexus_peer>\`。`
        ].join('\n')

        let cleanWorldText = ''
        let peerNote = ''
        if (cfg.skipWorldWriting) {
          currentSubStage = 'world-review'
          for (const rel of [wTask.targetRelPath ?? '设定/世界观/00_核心规则.md', '规划/worldplan.md']) {
            try {
              const txt = this.projectManager.readFile(projectRoot, rel).content.trim()
              if (txt) {
                cleanWorldText = txt
                break
              }
            } catch {
              // ignore missing file candidate
            }
          }
          syncLiveStep(wTask.id, { status: 'completed', finishedAt: Date.now() })
        } else {
          currentSubStage = 'world-write'
          syncLiveStep(wTask.id, { status: 'in_progress', startedAt: wStart }, wTask.title)
          const res = await this.invokeMember({
            session,
            member: worldArch,
            systemPrompt: worldSystem,
            userPrompt: [
              `作品：《${title}》（${mode} / ${subTemplate}）`,
              `【参考磁盘规划】\`规划/plan.md\``,
              `【核心策划要求】\n${distilledBrief || executePrompt}`,
              worldDirective ? `\n【本阶段规模与边界要求】\n${worldDirective}` : ''
            ]
              .filter(Boolean)
              .join('\n\n'),
            taskTitle: wTask.title,
            onStreamEvent: cfg.onStreamEvent
          })
          workflowToolLogs.push(...res.toolLogs)
          if (res.thinkingText) workflowThinkingParts.push(`【${worldArch.displayName}】${res.thinkingText}`)
          cleanWorldText = stripAgentMarkupPreservingMarkdown(res.fullText).trim() || res.fullText
          if (wTask.targetRelPath) {
            this.tools.novel_write_asset(
              session.id,
              projectRoot,
              wTask.targetRelPath,
              cleanWorldText,
              '世界观核心规则',
              worldArch.role
            )
            changedFiles.add(wTask.targetRelPath)
          }
          this.writeStructuredPlanFile({
            sessionId: session.id,
            projectRoot,
            relPath: '规划/worldplan.md',
            heading: `《${title}》世界观工程交付摘要 (worldplan.md)`,
            ownerRole: worldArch.role,
            body: cleanWorldText
          })
          changedFiles.add('规划/worldplan.md')
          syncScaffoldAtStage('world', { worldText: cleanWorldText })

          const wEnd = Date.now()
          syncLiveStep(wTask.id, { status: 'completed', finishedAt: wEnd, durationMs: wEnd - wStart })
          peerNote = await resolvePeerConsultations(worldArch, res.fullText)
        }

        const nextAfterWorld = outlineArch ?? writer
        if (reviewer1 && worldReview1Task) {
          currentSubStage = 'world-review'
          if (!cfg.skipWorldWriting) {
            this.pushBoardMessage(session, {
              fromId: worldArch.id,
              fromName: worldArch.displayName,
              fromRole: 'world-architect',
              fromAvatarId: worldArch.avatarId,
              toId: reviewer1.id,
              toName: reviewer1.displayName,
              toRole: 'reviewer1',
              kind: 'draft',
              modelLabel: `${worldArch.selection.backendId}/${worldArch.selection.model}`,
              content: `已完成世界观定稿并写入 \`规划/worldplan.md\`（约 ${cleanWorldText.length} 字），提交 @${reviewer1.displayName} 审核。`
            })
            pushCoordinatorReceipt('已完成世界观撰写（已落盘 `规划/worldplan.md`），正在提交审查。')
          }
          cleanWorldText = await runStageReviewLoop({
            artifactStage: 'world',
            stageLabel: '世界观',
            authorMember: worldArch,
            authorSystemPrompt: worldSystem,
            primaryTask: wTask,
            primaryRelPath: wTask.targetRelPath,
            planRelPath: '规划/worldplan.md',
            planHeading: `《${title}》世界观工程交付摘要 (worldplan.md)`,
            initialText: cleanWorldText,
            stageDirective: worldDirective,
            r1Task: worldReview1Task,
            r2Task: worldReview2Task,
            nextRoleTarget: stopAfterStage === 'world' ? coordinator : nextAfterWorld
          })
          syncScaffoldAtStage('world', { worldText: cleanWorldText })
          if (stopAfterStage === 'world') {
            pushCoordinatorReceipt('已完成世界观审查（PASS），请验收确认后推进下一阶段。')
          } else {
            pushCoordinatorReceipt(
              `已完成世界观审查（PASS），交由「${nextAfterWorld.displayName}」处理。`
            )
          }
        } else {
          this.pushBoardMessage(session, {
            fromId: worldArch.id,
            fromName: worldArch.displayName,
            fromRole: 'world-architect',
            fromAvatarId: worldArch.avatarId,
            toId: nextAfterWorld.id,
            toName: nextAfterWorld.displayName,
            toRole: nextAfterWorld.role,
            kind: 'draft',
            modelLabel: `${worldArch.selection.backendId}/${worldArch.selection.model}`,
            content:
              worldOutlineReviewPolicy === 'skip'
                ? `已完成世界观定稿并写入 \`规划/worldplan.md\`（约 ${cleanWorldText.length} 字），已按设置跳过世界观审查，直接交接给 @${nextAfterWorld.displayName}。`
                : `已完成世界观自审定稿并写入 \`规划/worldplan.md\`（约 ${cleanWorldText.length} 字），交接给 @${nextAfterWorld.displayName}。`
          })
          if (stopAfterStage !== 'world') {
            pushCoordinatorReceipt(
              worldOutlineReviewPolicy === 'skip'
                ? `已完成世界观撰写（已按设置跳过审查，落盘 \`规划/worldplan.md\`），交由「${nextAfterWorld.displayName}」处理。`
                : `已完成世界观撰写与自审（已落盘 \`规划/worldplan.md\`），交由「${nextAfterWorld.displayName}」处理。`
            )
          }
        }

        architectContext += `\n【世界观设定（已落盘 规划/worldplan.md & ${wTask.targetRelPath ?? '设定/世界观/00_核心规则.md'}）】\n${cleanWorldText}\n${peerNote ? `\n${peerNote}\n` : ''}`

        // Milestone checkpoint pause after worldbuilding
        if (stopAfterStage === 'world') {
          const artifacts = Array.from(changedFiles)
          const checkpointCard: CheckpointCardPayload = {
            id: `chk_world_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
            stage: 'world',
            title: `《${title}》世界观阶段已完成 · 等待验收`,
            summary: `世界观工程师已输出核心规则并${shouldReviewWorldOutline && reviewer1 ? '完成审查定稿' : '落盘保存'}（${cleanWorldText.replace(/\s+/g, '').length} 字），请点击下方文件审阅细节。确认无误后可继续推进${outlineArch ? '大纲工程' : '正文写作'}。`,
            artifactPaths: artifacts,
            nextStageLabel: outlineArch ? '大纲工程师规划结构' : '作者规划写作与审查交付',
            status: 'pending',
            remainingConfig: {
              title,
              mode,
              subTemplate,
              reviewMode,
              worldOutlineReviewPolicy,
              proseReviewTiming,
              projectRoot,
              entryRelPath,
              executePrompt: distilledBrief || executePrompt,
              needsOutlineArchitect: Boolean(outlineArch),
              runWriter,
              runReview,
              maxRevisions,
              stopAfterStage
            }
          }
          const totalMs = Math.max(Date.now() - (session.workflowStartedAt ?? now), 1)
          session.messages.push({
            id: `msg_chk_w_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
            role: 'assistant',
            kind: 'checkpoint-card',
            actionExecuted: false,
            content: `已完成 **世界观阶段** 并保存至磁盘（${artifacts.map((a) => `\`${a}\``).join('、')}）。请先验收世界观设定，确认通过后再点击继续进入下一阶段。`,
            checkpointCard,
            workflowSteps: workflowSteps.map((s) => ({ ...s })),
            durationMs: totalMs,
            elapsedMs: totalMs,
            timestamp: Date.now()
          })
          session.workflowStartedAt = undefined
          session.liveWorkflowSteps = undefined
          if (projectCardMsg?.projectCard) projectCardMsg.projectCard.changedFiles = artifacts
          this.pushBoardMessage(session, {
            fromId: coordinator.id,
            fromName: coordinator.displayName,
            fromRole: 'coordinator',
            fromAvatarId: coordinator.avatarId,
            toId: 'user',
            toName: '作者',
            toRole: 'user',
            kind: 'brief',
            content: `阶段验收断点：世界观已完成，已暂停等待作者审阅 \`规划/worldplan.md\`。`
          })
          return this.persistAndEmit(session)
        }
      }

      if (outlineArch) {
        currentStage = 'outline'
        const oTask = newTasks.find((t) => t.ownerRole === 'outline-architect')!
        const oStart = Date.now()
        let savedWorldPlanText = ''
        if (!worldArch) {
          try {
            savedWorldPlanText = stripVolatilePlanMetadata(
              this.projectManager.readFile(projectRoot, '规划/worldplan.md').content
            )
          } catch {
            savedWorldPlanText = ''
          }
        }
        const hasWorldPlan = Boolean(worldArch || savedWorldPlanText)
        const outlineArchContext =
          architectContext ||
          (savedWorldPlanText
            ? `\n【世界观设定（已落盘 规划/worldplan.md）】\n${savedWorldPlanText.slice(0, 6000)}`
            : '')
        const outlineSystem = [
          `你是墨枢「${ROLE_DISPLAY_NAMES['outline-architect']}」，专职负责《${title}》的故事架构、分章/分集卡点与篇幅节奏规划。`,
          '【你的职责边界】',
          '1. 请严格依据 `规划/plan.md`（及已有 `规划/worldplan.md`）输出清晰可执行的剧情推进大纲、卡点节奏与章节字数计划，**严禁代写完整小说正文或具体剧本台词稿**；',
          '2. **防复读原则**：禁止在思考或输出中重复循环同一段大纲推演，确定结构后立即输出最终结构化大纲；',
          '【自我验收清单】',
          worldOutlineReviewPolicy === 'skip'
            ? '- 当前已设为「大纲/世界观不审查」，请确保 100% 遵循世界观硬规则、章节体量与前期卡点完整且无越界正文成稿后直接交付；'
            : reviewMode === 'self'
              ? '- 请在输出终稿前完成冷静自审：核查是否 100% 遵循世界观硬规则（零吃书）、总章数/单章字数与重点前期卡点节奏是否清晰可执行、全文是否不含完整正文成稿，自审合格后直接交付；'
              : '- 输出前自检：不违反世界观规则、章节体量与前期卡点完整、无越界正文成稿；',
          '【交付与交接方式】',
          `- **工具与直出硬性约束**：严禁调用 \`write_to_file\`、\`replace_file_content\`、\`run_command\` 等写文件或命令行工具！只需直接输出结构化纯净 Markdown 大纲正文，系统会自动为你落盘至 \`${oTask.targetRelPath || '大纲/01_故事架构.md'}\` 与 \`规划/outlineplan.md\`；`,
          shouldReviewWorldOutline && reviewer1
            ? `- 落盘后系统将自动转交 @${reviewer1.displayName} 审核，审查 PASS 后交由作者正式动笔。`
            : worldOutlineReviewPolicy === 'skip'
              ? '- 落盘后将跳过大纲审查，直接交由作者正式动笔。'
              : '- 自审定稿落盘后将自动交由作者正式动笔。',
          '仅当发现世界观规则存在阻塞性缺口或逻辑冲突时才在文末附带 `<inknexus_peer>{"to":"world-architect","message":"具体核对问题"}</inknexus_peer>`；常规交接请勿额外发送 `<inknexus_peer>`。'
        ].join('\n')

        let cleanOutlineText = ''
        let peerNote = ''
        if (cfg.skipOutlineWriting) {
          currentSubStage = 'outline-review'
          for (const rel of [oTask.targetRelPath || '大纲/01_故事架构.md', '规划/outlineplan.md']) {
            try {
              const txt = this.projectManager.readFile(projectRoot, rel).content.trim()
              if (txt) {
                cleanOutlineText = txt
                break
              }
            } catch {
              // ignore missing file candidate
            }
          }
          syncLiveStep(oTask.id, { status: 'completed', finishedAt: Date.now() })
        } else {
          currentSubStage = 'outline-write'
          syncLiveStep(oTask.id, { status: 'in_progress', startedAt: oStart }, oTask.title)
          const res = await this.invokeMember({
            session,
            member: outlineArch,
            systemPrompt: outlineSystem,
            userPrompt: [
              `作品：《${title}》（${mode} / ${subTemplate}）`,
              `【参考磁盘文件】\`规划/plan.md\`${hasWorldPlan ? '、`规划/worldplan.md`' : ''}`,
              `【策划需求与核心梗概】\n${distilledBrief || executePrompt}`,
              outlineDirective ? `\n【本阶段章节与结构约束】\n${outlineDirective}` : '',
              outlineArchContext
            ]
              .filter(Boolean)
              .join('\n\n'),
            taskTitle: oTask.title,
            onStreamEvent: cfg.onStreamEvent
          })
          workflowToolLogs.push(...res.toolLogs)
          if (res.thinkingText) workflowThinkingParts.push(`【${outlineArch.displayName}】${res.thinkingText}`)
          cleanOutlineText = stripAgentMarkupPreservingMarkdown(res.fullText).trim() || res.fullText
          if (oTask.targetRelPath) {
            this.tools.novel_write_asset(
              session.id,
              projectRoot,
              oTask.targetRelPath,
              cleanOutlineText,
              '大纲骨架',
              outlineArch.role
            )
            changedFiles.add(oTask.targetRelPath)
          }
          this.writeStructuredPlanFile({
            sessionId: session.id,
            projectRoot,
            relPath: '规划/outlineplan.md',
            heading: `《${title}》大纲与分章执行蓝图 (outlineplan.md)`,
            ownerRole: outlineArch.role,
            body: cleanOutlineText
          })
          changedFiles.add('规划/outlineplan.md')
          syncScaffoldAtStage('outline', { outlineText: cleanOutlineText })

          const oEnd = Date.now()
          syncLiveStep(oTask.id, { status: 'completed', finishedAt: oEnd, durationMs: oEnd - oStart })
          peerNote = await resolvePeerConsultations(outlineArch, res.fullText)
        }

        if (reviewer1 && outlineReview1Task) {
          currentSubStage = 'outline-review'
          if (!cfg.skipOutlineWriting) {
            this.pushBoardMessage(session, {
              fromId: outlineArch.id,
              fromName: outlineArch.displayName,
              fromRole: 'outline-architect',
              fromAvatarId: outlineArch.avatarId,
              toId: reviewer1.id,
              toName: reviewer1.displayName,
              toRole: 'reviewer1',
              kind: 'draft',
              modelLabel: `${outlineArch.selection.backendId}/${outlineArch.selection.model}`,
              content: `已完成大纲与卡点规划并写入 \`规划/outlineplan.md\`（约 ${cleanOutlineText.length} 字），提交 @${reviewer1.displayName} 审核。`
            })
            pushCoordinatorReceipt('已完成大纲规划（已落盘 `规划/outlineplan.md`），正在提交审查。')
          }
          cleanOutlineText = await runStageReviewLoop({
            artifactStage: 'outline',
            stageLabel: '大纲',
            authorMember: outlineArch,
            authorSystemPrompt: outlineSystem,
            primaryTask: oTask,
            primaryRelPath: oTask.targetRelPath,
            planRelPath: '规划/outlineplan.md',
            planHeading: `《${title}》大纲与分章执行蓝图 (outlineplan.md)`,
            initialText: cleanOutlineText,
            stageDirective: outlineDirective,
            r1Task: outlineReview1Task,
            r2Task: outlineReview2Task,
            nextRoleTarget: stopAfterStage === 'outline' ? coordinator : writer
          })
          syncScaffoldAtStage('outline', { outlineText: cleanOutlineText })
          if (stopAfterStage === 'outline') {
            pushCoordinatorReceipt('已完成大纲审查（PASS），请验收确认后交由作者动笔。')
          } else if (runWriter) {
            pushCoordinatorReceipt(`已完成大纲审查（PASS），交由「${writer.displayName}」开始撰写正文。`)
          }
        } else {
          this.pushBoardMessage(session, {
            fromId: outlineArch.id,
            fromName: outlineArch.displayName,
            fromRole: 'outline-architect',
            fromAvatarId: outlineArch.avatarId,
            toId: writer.id,
            toName: writer.displayName,
            toRole: 'writer',
            kind: 'draft',
            modelLabel: `${outlineArch.selection.backendId}/${outlineArch.selection.model}`,
            content:
              worldOutlineReviewPolicy === 'skip'
                ? `已完成大纲与开篇卡点规划并写入 \`规划/outlineplan.md\`（约 ${cleanOutlineText.length} 字），已按设置跳过大纲审查，直接交接给 @${writer.displayName}。`
                : `已完成大纲与开篇卡点规划并写入 \`规划/outlineplan.md\`（约 ${cleanOutlineText.length} 字），交接给 @${writer.displayName}。`
          })
          if (stopAfterStage !== 'outline' && runWriter) {
            pushCoordinatorReceipt(
              worldOutlineReviewPolicy === 'skip'
                ? `已完成大纲规划（已按设置跳过审查，落盘 \`规划/outlineplan.md\`），交由「${writer.displayName}」开始撰写正文。`
                : `已完成大纲规划与自审（已落盘 \`规划/outlineplan.md\`），交由「${writer.displayName}」开始撰写正文。`
            )
          }
        }

        architectContext += `\n【大纲骨架（已落盘 规划/outlineplan.md）】\n${cleanOutlineText}\n${peerNote ? `\n${peerNote}\n` : ''}`

        // Milestone checkpoint pause after outlining
        if (stopAfterStage === 'outline') {
          const artifacts = Array.from(changedFiles)
          const checkpointCard: CheckpointCardPayload = {
            id: `chk_outline_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
            stage: 'outline',
            title: `《${title}》大纲与分章蓝图已完成 · 等待验收`,
            summary: `大纲工程师已完成结构拆分与卡点设计并写入 \`规划/outlineplan.md\`（${cleanOutlineText.replace(/\s+/g, '').length} 字）。确认无误后将交由作者正式动笔。`,
            artifactPaths: artifacts,
            nextStageLabel: '作者规划写作与审查交付',
            status: 'pending',
            remainingConfig: {
              title,
              mode,
              subTemplate,
              reviewMode,
              worldOutlineReviewPolicy,
              proseReviewTiming,
              projectRoot,
              entryRelPath,
              executePrompt: distilledBrief || executePrompt,
              needsOutlineArchitect: false,
              runWriter,
              runReview,
              maxRevisions,
              stopAfterStage: 'full'
            }
          }
          const totalMs = Math.max(Date.now() - (session.workflowStartedAt ?? now), 1)
          session.messages.push({
            id: `msg_chk_o_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
            role: 'assistant',
            kind: 'checkpoint-card',
            actionExecuted: false,
            content: `已完成 **大纲工程阶段** 并保存至磁盘（${artifacts.map((a) => `\`${a}\``).join('、')}）。请验收大纲后决定继续动笔或先修改调整。`,
            checkpointCard,
            workflowSteps: workflowSteps.map((s) => ({ ...s })),
            durationMs: totalMs,
            elapsedMs: totalMs,
            timestamp: Date.now()
          })
          session.workflowStartedAt = undefined
          session.liveWorkflowSteps = undefined
          if (projectCardMsg?.projectCard) projectCardMsg.projectCard.changedFiles = artifacts
          this.pushBoardMessage(session, {
            fromId: coordinator.id,
            fromName: coordinator.displayName,
            fromRole: 'coordinator',
            fromAvatarId: coordinator.avatarId,
            toId: 'user',
            toName: '作者',
            toRole: 'user',
            kind: 'brief',
            content: `阶段验收断点：大纲已完成，已暂停等待作者审阅 \`规划/outlineplan.md\`。`
          })
          return this.persistAndEmit(session)
        }
      }

      const writerDiskBudget = computeDiskContextCharBudget(
        this.resolveMemberContextWindow(writer.selection),
        10000
      )
      const existingDiskContext = this.collectDiskMarkdownContext(projectRoot, writerDiskBudget)
      const selfStandards =
        reviewMode === 'self'
          ? (this.loadReviewStandardsFn?.(mode, subTemplate) ?? { content: FALLBACK_REVIEW_STANDARDS_MD })
          : null
      const selfAuditSection =
        reviewMode === 'self' && selfStandards
          ? `\n【作者自审模式专项指令（请完成正文后立刻切换冷静自审视角按以下规范逐项自检）】\n${selfStandards.content.slice(0, 2500)}`
          : ''

      const proseTimingInstruction =
        proseReviewTiming === 'per-chapter'
          ? '当前正文审查时机已设为「每章写完检查一次」：请按章推进，每写完一章即由系统/审查员进行检查后再继续下一章。'
          : '当前正文审查时机已设为「完整写完后审查」：无需强制每章单独审查，请完整写完本轮全部目标章节后再统一提交审查。'

      let currentDraft = existingDiskContext
      const writerSystem = [
        `你是专业中文小说与剧本作者，负责作品《${title}》（模式：${mode}）。请严格对照已落盘的 \`规划/plan.md\`${worldArch || existingDiskContext.includes('worldplan.md') ? '、世界观设定' : ''}${outlineArch || existingDiskContext.includes('outlineplan.md') ? '与大纲蓝图' : ''}，直接输出纯净、高质量正文内容（严禁夹杂控制标签或工程编号，禁止在思考或正文中死循环复读）。`,
        writerStyleDirective,
        chapterDeliveryDirective ? `【本阶段正文交付与篇幅约束】\n${chapterDeliveryDirective}` : '',
        `【自我验收与交接方式】\n- ${proseTimingInstruction}\n- 写完前自检：剧情承接已落盘世界观与大纲无吃书，单章篇幅与交付章节数达标，文风自然无套话；\n- **工具与直出硬性约束**：严禁调用 \`write_to_file\`、\`replace_file_content\`、\`run_command\` 等写文件或命令行工具！只需直接输出纯净正文 Markdown，系统自动落盘并按设定流程提交审查或汇总交付。`,
        worldArch || outlineArch
          ? '若正文落笔中发现世界观或大纲缺口，可附带 `<inknexus_peer>{"to":"world-architect|outline-architect","message":"..."}</inknexus_peer>` 沟通。'
          : '',
        selfAuditSection
      ]
        .filter(Boolean)
        .join('\n\n')

      const runProseReviewPass = async (rp: {
        targetRelPath: string
        initialDraft: string
        baseDraftTask: SwarmTaskNode
        r1Task?: SwarmTaskNode
        r2Task?: SwarmTaskNode
        unitLabel?: string
      }): Promise<string> => {
        let draftText = rp.initialDraft
        const labelPrefix = rp.unitLabel ? `${rp.unitLabel}` : ''
        const suffixTag = rp.unitLabel ? `（${rp.unitLabel}）` : ''

        // 4. Reviewer 1 multi-round loop (single & advanced) — direct Author <-> Reviewer1 without Coordinator relay
        if (reviewer1 && rp.r1Task) {
          currentStage = 'review'
          currentSubStage = 'review'
          let currentReview1Task = rp.r1Task
          for (let attempt = 0; attempt <= maxRevisions; attempt++) {
            const r1Start = Date.now()
            syncLiveStep(
              currentReview1Task.id,
              { status: 'in_progress', startedAt: r1Start },
              currentReview1Task.title
            )

            const r1Res = await this.invokeReviewerWithDiskHandoff({
              session,
              reviewer: reviewer1,
              reviewMode,
              round: 1,
              artifactStage: 'draft',
              title,
              mode,
              subTemplate,
              projectRoot,
              primaryRelPaths: [rp.targetRelPath],
              fallbackInlineText: draftText,
              chapterDirective: chapterDeliveryDirective,
              attempt: attempt + 1,
              taskTitle: `${labelPrefix}一审第 ${attempt + 1} 轮`,
              onStreamEvent: cfg.onStreamEvent
            })
            workflowToolLogs.push(...r1Res.toolLogs)
            if (r1Res.thinkingText) workflowThinkingParts.push(`【${reviewer1.displayName}】${r1Res.thinkingText}`)

            const parsed = parseReviewOutput(r1Res.fullText)
            reviewLogs.push(`${labelPrefix}一审第${attempt + 1}轮：${parsed.verdict} — ${parsed.summary}`)

            const r1End = Date.now()
            if (parsed.verdict === 'PASS' || attempt === maxRevisions) {
              syncLiveStep(currentReview1Task.id, {
                status: 'completed',
                finishedAt: r1End,
                durationMs: r1End - r1Start,
                detail: parsed.summary
              })

              const nextTarget = reviewer2 ?? coordinator
              this.pushBoardMessage(session, {
                fromId: reviewer1.id,
                fromName: reviewer1.displayName,
                fromRole: 'reviewer1',
                fromAvatarId: reviewer1.avatarId,
                toId: nextTarget.id,
                toName: nextTarget.displayName,
                toRole: nextTarget.role,
                kind: parsed.verdict === 'PASS' ? 'review-pass' : 'review-revise',
                round: attempt + 1,
                modelLabel: `${reviewer1.selection.backendId}/${reviewer1.selection.model}`,
                content:
                  parsed.verdict === 'PASS'
                    ? `${labelPrefix}一审通过（第 ${attempt + 1} 轮），@${nextTarget.displayName} 请接手：${parsed.summary}`
                    : `${labelPrefix}已达最大返修轮次，转交 @${nextTarget.displayName}：${parsed.summary}`
              })
              break
            }

            // REVISE -> direct Author revision without Coordinator relay
            rp.baseDraftTask.revisionCount += 1
            if (rp.baseDraftTask !== draftTask) draftTask.revisionCount += 1
            currentReview1Task.revisionCount += 1
            syncLiveStep(currentReview1Task.id, {
              status: 'revise',
              finishedAt: r1End,
              durationMs: r1End - r1Start,
              detail: parsed.summary
            })

            this.pushBoardMessage(session, {
              fromId: reviewer1.id,
              fromName: reviewer1.displayName,
              fromRole: 'reviewer1',
              fromAvatarId: reviewer1.avatarId,
              toId: writer.id,
              toName: writer.displayName,
              toRole: 'writer',
              kind: 'review-revise',
              round: attempt + 1,
              modelLabel: `${reviewer1.selection.backendId}/${reviewer1.selection.model}`,
              content: `@${writer.displayName} ${labelPrefix}一审打回返修（第 ${attempt + 1} 轮）：${parsed.summary}${
                parsed.issues.length ? `\n问题清单：${parsed.issues.join('；')}` : ''
              }`
            })
            pushCoordinatorReceipt(
              `正文${suffixTag}一审需返修（第 ${attempt + 1} 轮：${parsed.summary}），已退回「${writer.displayName}」修订。`
            )

            const shortNote = parsed.summary ? `（${parsed.summary.slice(0, 18)}）` : ''
            const reviseStepId = `task_rev1_${attempt + 1}_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`
            const nextRevStepId = `task_r1_round_${attempt + 2}_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`
            appendDynamicWorkflowNode({
              id: reviseStepId,
              title: `作者正在修改${suffixTag}第 ${rp.baseDraftTask.revisionCount} 版${shortNote}`,
              description: parsed.summary,
              ownerRole: 'writer',
              ownerName: writer.displayName,
              blockedBy: [currentReview1Task.id],
              status: 'in_progress',
              targetRelPath: rp.targetRelPath,
              insertAfterId: currentReview1Task.id
            })
            const nextR1Task = appendDynamicWorkflowNode({
              id: nextRevStepId,
              title: `${labelPrefix}一审复审中（第 ${attempt + 2} 轮）`,
              description: '复核作者修改后的逻辑与设定一致性',
              ownerRole: 'reviewer1',
              ownerName: reviewer1.displayName,
              blockedBy: [reviseStepId],
              status: 'pending',
              targetRelPath: rp.targetRelPath,
              insertAfterId: reviseStepId
            })

            const revStart = Date.now()
            const reviseRes = await this.invokeMember({
              session,
              member: writer,
              systemPrompt: writerSystem,
              userPrompt: `一审编辑 @${reviewer1.displayName} 直接打回返修${suffixTag}，意见：${parsed.summary}\n具体问题：\n${parsed.issues.join('\n')}\n\n请修复全部问题并输出完整修订稿：\n${draftText}`,
              taskTitle: `作者正在修改${suffixTag}（第 ${rp.baseDraftTask.revisionCount} 次）`,
              onStreamEvent: cfg.onStreamEvent
            })
            workflowToolLogs.push(...reviseRes.toolLogs)

            draftText =
              stripAgentMarkupPreservingMarkdown(reviseRes.fullText).trim() || reviseRes.fullText
            this.tools.novel_write_asset(
              session.id,
              projectRoot,
              rp.targetRelPath,
              draftText,
              `${labelPrefix}一审返修第 ${rp.baseDraftTask.revisionCount} 版`,
              writer.role
            )
            changedFiles.add(rp.targetRelPath)
            syncScaffoldAtStage('draft', { draftText, draftRelPath: rp.targetRelPath })
            const revEnd = Date.now()
            syncLiveStep(reviseStepId, {
              status: 'completed',
              title: `作者完成${suffixTag}第 ${rp.baseDraftTask.revisionCount} 版修改`,
              finishedAt: revEnd,
              durationMs: revEnd - revStart
            })

            this.pushBoardMessage(session, {
              fromId: writer.id,
              fromName: writer.displayName,
              fromRole: 'writer',
              fromAvatarId: writer.avatarId,
              toId: reviewer1.id,
              toName: reviewer1.displayName,
              toRole: 'reviewer1',
              kind: 'draft',
              round: attempt + 2,
              modelLabel: `${writer.selection.backendId}/${writer.selection.model}`,
              content: `已完成${suffixTag}第 ${rp.baseDraftTask.revisionCount} 次返修并更新磁盘 \`${rp.targetRelPath}\`，@${reviewer1.displayName} 请复审。`
            })
            currentReview1Task = nextR1Task
          }
        }

        // 5. Reviewer 2 loop (advanced mode only) — reads disk .md first & talks directly with @writer
        if (reviewer2 && rp.r2Task) {
          currentStage = 'review'
          currentSubStage = 'review'
          let currentReview2Task = rp.r2Task
          for (let attempt = 0; attempt <= maxRevisions; attempt++) {
            const r2Start = Date.now()
            syncLiveStep(
              currentReview2Task.id,
              { status: 'in_progress', startedAt: r2Start },
              currentReview2Task.title
            )

            const r2Res = await this.invokeReviewerWithDiskHandoff({
              session,
              reviewer: reviewer2,
              reviewMode,
              round: 2,
              artifactStage: 'draft',
              title,
              mode,
              subTemplate,
              projectRoot,
              primaryRelPaths: [rp.targetRelPath],
              fallbackInlineText: draftText,
              chapterDirective: chapterDeliveryDirective,
              attempt: attempt + 1,
              taskTitle: `${labelPrefix}二审第 ${attempt + 1} 轮`,
              onStreamEvent: cfg.onStreamEvent
            })
            workflowToolLogs.push(...r2Res.toolLogs)
            if (r2Res.thinkingText) workflowThinkingParts.push(`【${reviewer2.displayName}】${r2Res.thinkingText}`)

            const parsed2 = parseReviewOutput(r2Res.fullText)
            reviewLogs.push(`${labelPrefix}二审第${attempt + 1}轮：${parsed2.verdict} — ${parsed2.summary}`)

            const r2End = Date.now()
            if (parsed2.verdict === 'PASS' || attempt === maxRevisions) {
              syncLiveStep(currentReview2Task.id, {
                status: 'completed',
                finishedAt: r2End,
                durationMs: r2End - r2Start,
                detail: parsed2.summary
              })
              this.pushBoardMessage(session, {
                fromId: reviewer2.id,
                fromName: reviewer2.displayName,
                fromRole: 'reviewer2',
                fromAvatarId: reviewer2.avatarId,
                toId: coordinator.id,
                toName: coordinator.displayName,
                toRole: 'coordinator',
                kind: parsed2.verdict === 'PASS' ? 'review-pass' : 'review-revise',
                round: attempt + 1,
                modelLabel: `${reviewer2.selection.backendId}/${reviewer2.selection.model}`,
                content:
                  parsed2.verdict === 'PASS'
                    ? `${labelPrefix}二审终审通过：${parsed2.summary}`
                    : `${labelPrefix}二审完成（已达上限轮次）：${parsed2.summary}`
              })
              break
            }

            rp.baseDraftTask.revisionCount += 1
            if (rp.baseDraftTask !== draftTask) draftTask.revisionCount += 1
            currentReview2Task.revisionCount += 1
            syncLiveStep(currentReview2Task.id, {
              status: 'revise',
              finishedAt: r2End,
              durationMs: r2End - r2Start,
              detail: parsed2.summary
            })

            this.pushBoardMessage(session, {
              fromId: reviewer2.id,
              fromName: reviewer2.displayName,
              fromRole: 'reviewer2',
              fromAvatarId: reviewer2.avatarId,
              toId: writer.id,
              toName: writer.displayName,
              toRole: 'writer',
              kind: 'review-revise',
              round: attempt + 1,
              modelLabel: `${reviewer2.selection.backendId}/${reviewer2.selection.model}`,
              content: `@${writer.displayName} ${labelPrefix}二审打回精修（第 ${attempt + 1} 轮）：${parsed2.summary}`
            })
            pushCoordinatorReceipt(
              `正文${suffixTag}终审需精修（第 ${attempt + 1} 轮：${parsed2.summary}），已退回「${writer.displayName}」修订。`
            )

            const shortNote2 = parsed2.summary ? `（${parsed2.summary.slice(0, 18)}）` : ''
            const revise2StepId = `task_rev2_${attempt + 1}_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`
            const nextRev2StepId = `task_r2_round_${attempt + 2}_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`
            appendDynamicWorkflowNode({
              id: revise2StepId,
              title: `作者正在精修${suffixTag}文风（第 ${rp.baseDraftTask.revisionCount} 版）${shortNote2}`,
              description: parsed2.summary,
              ownerRole: 'writer',
              ownerName: writer.displayName,
              blockedBy: [currentReview2Task.id],
              status: 'in_progress',
              targetRelPath: rp.targetRelPath,
              insertAfterId: currentReview2Task.id
            })
            const nextR2Task = appendDynamicWorkflowNode({
              id: nextRev2StepId,
              title: `${labelPrefix}二审复审中（第 ${attempt + 2} 轮）`,
              description: '复核文风声口与读者体感',
              ownerRole: 'reviewer2',
              ownerName: reviewer2.displayName,
              blockedBy: [revise2StepId],
              status: 'pending',
              targetRelPath: rp.targetRelPath,
              insertAfterId: revise2StepId
            })

            const rev2Start = Date.now()
            const revise2Res = await this.invokeMember({
              session,
              member: writer,
              systemPrompt: writerSystem,
              userPrompt: `二审主编 @${reviewer2.displayName} 要求${suffixTag}文风与节奏精修：${parsed2.summary}\n建议：\n${parsed2.issues.join('\n')}\n\n请保持一审硬逻辑并输出完整精修稿：\n${draftText}`,
              taskTitle: `作者正在精修${suffixTag}（第 ${rp.baseDraftTask.revisionCount} 次）`,
              onStreamEvent: cfg.onStreamEvent
            })
            workflowToolLogs.push(...revise2Res.toolLogs)

            draftText =
              stripAgentMarkupPreservingMarkdown(revise2Res.fullText).trim() || revise2Res.fullText
            this.tools.novel_write_asset(
              session.id,
              projectRoot,
              rp.targetRelPath,
              draftText,
              `${labelPrefix}二审精修第 ${rp.baseDraftTask.revisionCount} 版`,
              writer.role
            )
            changedFiles.add(rp.targetRelPath)
            syncScaffoldAtStage('draft', { draftText, draftRelPath: rp.targetRelPath })
            const rev2End = Date.now()
            syncLiveStep(revise2StepId, {
              status: 'completed',
              title: `作者完成${suffixTag}第 ${rp.baseDraftTask.revisionCount} 版精修`,
              finishedAt: rev2End,
              durationMs: rev2End - rev2Start
            })

            this.pushBoardMessage(session, {
              fromId: writer.id,
              fromName: writer.displayName,
              fromRole: 'writer',
              fromAvatarId: writer.avatarId,
              toId: reviewer2.id,
              toName: reviewer2.displayName,
              toRole: 'reviewer2',
              kind: 'draft',
              round: attempt + 2,
              modelLabel: `${writer.selection.backendId}/${writer.selection.model}`,
              content: `已完成${suffixTag}二审精修并更新磁盘 \`${rp.targetRelPath}\`，@${reviewer2.displayName} 请复审。`
            })
            currentReview2Task = nextR2Task
          }
        }

        return draftText
      }

      const resolvePerChapterBatchCount = (): number => {
        if (proseReviewTiming !== 'per-chapter' || !runWriter) return 1
        if (session.creationParams.deliveryBatchMode === 'custom-chapters') {
          return Math.max(1, Math.min(20, Math.round(session.creationParams.deliveryChapterCount || 1)))
        }
        if (session.creationParams.chapterAllocationMode === 'by-chapter-count') {
          return Math.max(1, Math.min(20, Math.round(session.creationParams.plannedChapterCount || 1)))
        }
        return 1
      }
      const perChapterBatchCount = resolvePerChapterBatchCount()

      if (proseReviewTiming === 'per-chapter' && runWriter && perChapterBatchCount >= 2) {
        const unitWord = mode === 'drama-script' ? '集' : '章'
        let prevChapterSnippet = ''
        for (let ch = 1; ch <= perChapterBatchCount; ch++) {
          const unitLabel = `第 ${ch} ${unitWord}`
          const chRelPath = resolveChapterRelPath(mode, ch, draftRelPath)
          const chDraftTask: SwarmTaskNode =
            ch === 1
              ? draftTask
              : appendDynamicWorkflowNode({
                  id: `task_draft_ch${ch}_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
                  title: `作者撰写${unitLabel}`,
                  description: `逐${unitWord}写作与审查：${unitLabel}`,
                  ownerRole: 'writer',
                  ownerName: writer.displayName,
                  blockedBy: [],
                  status: 'pending',
                  targetRelPath: chRelPath
                })
          const chR1Task: SwarmTaskNode | undefined =
            ch === 1
              ? review1Task
              : reviewer1
                ? appendDynamicWorkflowNode({
                    id: `task_r1_ch${ch}_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
                    title: `${unitLabel}${reviewMode === 'advanced' ? '一审审查中' : '审查中'}`,
                    description: `检查${unitLabel}逻辑一致性、节奏与规范`,
                    ownerRole: 'reviewer1',
                    ownerName: reviewer1.displayName,
                    blockedBy: [chDraftTask.id],
                    status: 'pending',
                    targetRelPath: chRelPath,
                    insertAfterId: chDraftTask.id
                  })
                : undefined
          const chR2Task: SwarmTaskNode | undefined =
            ch === 1
              ? review2Task
              : reviewer2
                ? appendDynamicWorkflowNode({
                    id: `task_r2_ch${ch}_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
                    title: `${unitLabel}终审文风与节奏`,
                    description: `精修${unitLabel}文风声口与呼吸感`,
                    ownerRole: 'reviewer2',
                    ownerName: reviewer2.displayName,
                    blockedBy: [chR1Task?.id ?? chDraftTask.id],
                    status: 'pending',
                    targetRelPath: chRelPath,
                    insertAfterId: chR1Task?.id ?? chDraftTask.id
                  })
                : undefined

          currentStage = 'draft'
          currentSubStage = 'draft'
          const chStart = Date.now()
          syncLiveStep(chDraftTask.id, { status: 'in_progress', startedAt: chStart }, `作者撰写${unitLabel}`)
          const chPrompt =
            ch === 1
              ? `请根据以下企划与磁盘规划，先专注撰写《${title}》${unitLabel}（共 ${perChapterBatchCount} ${unitWord}，采用每${unitWord}写完检查一次策略，本轮仅输出${unitLabel}完整正文）：\n${distilledBrief || executePrompt}${architectContext}`
              : `上一${unitWord}已完成落盘与检查，请紧接前文继续撰写《${title}》${unitLabel}（共 ${perChapterBatchCount} ${unitWord}，本轮仅输出${unitLabel}完整正文）。\n【上一${unitWord}末尾衔接参考】\n${prevChapterSnippet}`
          const chRes = await this.invokeMember({
            session,
            member: writer,
            systemPrompt: writerSystem,
            userPrompt: chPrompt,
            taskTitle: `作者撰写${unitLabel}`,
            onStreamEvent: cfg.onStreamEvent
          })
          workflowToolLogs.push(...chRes.toolLogs)
          if (chRes.thinkingText) {
            workflowThinkingParts.push(`【${writer.displayName}·${unitLabel}】${chRes.thinkingText}`)
          }
          await resolvePeerConsultations(writer, chRes.fullText)

          currentDraft =
            stripAgentMarkupPreservingMarkdown(chRes.fullText).trim() || chRes.fullText
          this.tools.novel_write_asset(
            session.id,
            projectRoot,
            chRelPath,
            currentDraft,
            `${unitLabel}初稿写入`,
            writer.role
          )
          changedFiles.add(chRelPath)
          syncScaffoldAtStage('draft', { draftText: currentDraft, draftRelPath: chRelPath })
          const chEnd = Date.now()
          syncLiveStep(chDraftTask.id, {
            status: 'completed',
            finishedAt: chEnd,
            durationMs: chEnd - chStart
          })

          this.pushBoardMessage(session, {
            fromId: writer.id,
            fromName: writer.displayName,
            fromRole: 'writer',
            fromAvatarId: writer.avatarId,
            toId: reviewer1 ? reviewer1.id : coordinator.id,
            toName: reviewer1 ? reviewer1.displayName : coordinator.displayName,
            toRole: reviewer1 ? 'reviewer1' : 'coordinator',
            kind: 'draft',
            round: ch,
            modelLabel: `${writer.selection.backendId}/${writer.selection.model}`,
            content: reviewer1
              ? `已完成${unitLabel}并写入磁盘文件 \`${chRelPath}\`（${currentDraft.replace(/\s+/g, '').length} 字），@${reviewer1.displayName} 请优先读取磁盘 .md 文件执行单${unitWord}检查。`
              : `已完成${unitLabel}并写入磁盘文件 \`${chRelPath}\`（${currentDraft.replace(/\s+/g, '').length} 字），已按自审规范定稿。`
          })
          if (reviewer1) {
            pushCoordinatorReceipt(`已完成${unitLabel}撰写（已落盘 \`${chRelPath}\`），正在执行单${unitWord}检查。`)
            currentDraft = await runProseReviewPass({
              targetRelPath: chRelPath,
              initialDraft: currentDraft,
              baseDraftTask: chDraftTask,
              r1Task: chR1Task,
              r2Task: chR2Task,
              unitLabel
            })
          }
          prevChapterSnippet = currentDraft.slice(-800)
        }
      } else {
        if (runWriter) {
          currentStage = 'draft'
          currentSubStage = 'draft'
          // 3. Writer full-work / batch draft (no forced per-chapter review stop)
          const draftStart = Date.now()
          syncLiveStep(draftTask.id, { status: 'in_progress', startedAt: draftStart }, draftTask.title)
          const initialDraftRes = await this.invokeMember({
            session,
            member: writer,
            systemPrompt: writerSystem,
            userPrompt: `请根据以下企划与磁盘规划撰写《${title}》正文稿件：\n${distilledBrief || executePrompt}${architectContext}`,
            taskTitle: draftTask.title,
            onStreamEvent: cfg.onStreamEvent
          })
          workflowToolLogs.push(...initialDraftRes.toolLogs)
          if (initialDraftRes.thinkingText) {
            workflowThinkingParts.push(`【${writer.displayName}】${initialDraftRes.thinkingText}`)
          }
          await resolvePeerConsultations(writer, initialDraftRes.fullText)

          currentDraft =
            stripAgentMarkupPreservingMarkdown(initialDraftRes.fullText).trim() ||
            initialDraftRes.fullText
          this.tools.novel_write_asset(
            session.id,
            projectRoot,
            draftRelPath,
            currentDraft,
            '首稿写入',
            writer.role
          )
          changedFiles.add(draftRelPath)
          syncScaffoldAtStage('draft', { draftText: currentDraft, draftRelPath })
          const draftEnd = Date.now()
          syncLiveStep(draftTask.id, {
            status: 'completed',
            finishedAt: draftEnd,
            durationMs: draftEnd - draftStart
          })

          this.pushBoardMessage(session, {
            fromId: writer.id,
            fromName: writer.displayName,
            fromRole: 'writer',
            fromAvatarId: writer.avatarId,
            toId: reviewer1 ? reviewer1.id : coordinator.id,
            toName: reviewer1 ? reviewer1.displayName : coordinator.displayName,
            toRole: reviewer1 ? 'reviewer1' : 'coordinator',
            kind: 'draft',
            round: 1,
            modelLabel: `${writer.selection.backendId}/${writer.selection.model}`,
            content: reviewer1
              ? `已完成正文并写入磁盘文件 \`${draftRelPath}\`（${currentDraft.replace(/\s+/g, '').length} 字），@${reviewer1.displayName} 请优先读取磁盘 .md 文件执行统一审查。`
              : `已完成正文并写入磁盘文件 \`${draftRelPath}\`（${currentDraft.replace(/\s+/g, '').length} 字），已按自审规范定稿。`
          })
          if (reviewer1) {
            pushCoordinatorReceipt(`已完成正文撰写（已落盘 \`${draftRelPath}\`），正在提交统一审查。`)
          } else {
            pushCoordinatorReceipt(`已完成正文撰写与自审（已落盘 \`${draftRelPath}\`），正在汇总交付成果。`)
          }
        }

        currentDraft = await runProseReviewPass({
          targetRelPath: draftRelPath,
          initialDraft: currentDraft,
          baseDraftTask: draftTask,
          r1Task: review1Task,
          r2Task: review2Task
        })
      }

    // 6. Coordinator final delivery
    if (reviewer1) {
      pushCoordinatorReceipt('已完成正文审查（PASS），总管正在汇总交付成果。')
    }
    const delivStart = Date.now()
    syncLiveStep(deliveryTask.id, { status: 'in_progress', startedAt: delivStart }, deliveryTask.title)
    const deliveredFiles = Array.from(changedFiles)
    const selectedAssets = selectDeliverableAssets(projectRoot, deliveredFiles)
    const primaryArtifact = deliveredFiles[deliveredFiles.length - 1] || draftRelPath
    const docxDeliverable = await this.generateDeliverableDocx({
      projectRoot,
      title,
      mode,
      deliveredFiles
    })
    const effectiveSummaryLine =
      selectedAssets.files.length > 0
        ? `- 本轮有效产出：${selectedAssets.files.map((f) => `\`${f.relPath}\`（约 ${f.wordCount.toLocaleString()} 字）`).join('、')}`
        : `- 产物路径：\`${primaryArtifact}\`${runWriter ? `（约 ${currentDraft.replace(/\s+/g, '').length} 字）` : ''}`
    const summaryText = [
      `《${title}》本轮协同创作已交付：`,
      effectiveSummaryLine,
      ...(docxDeliverable
        ? [
            `- 成稿文档：\`${docxDeliverable.fileName}\`（${docxDeliverable.chapterCount ?? selectedAssets.files.length} 篇有效资产 · 约 ${(docxDeliverable.wordCount ?? selectedAssets.files.reduce((sum, f) => sum + f.wordCount, 0)).toLocaleString()} 字，点击下方卡片可直接用默认软件查看，右下角标支持复制文件与另存为）`
          ]
        : []),
      `- 篇幅与交付规划：${allocationSummary.label}`,
      reviewLogs.length
        ? `- 审查轨迹：\n  ${reviewLogs.join('\n  ')}`
        : reviewMode === 'self'
          ? '- 审查模式：作者自审完成'
          : '- 审查模式：已完成对应工程师交付',
      `- 常驻成员均已进入待命（waiting）状态，可随时继续下达指令或点名某位成员。`
    ].join('\n')

    const delivEnd = Date.now()
    syncLiveStep(deliveryTask.id, {
      status: 'completed',
      finishedAt: delivEnd,
      durationMs: Math.max(delivEnd - delivStart, 1)
    })

    if (projectCardMsg?.projectCard) {
      projectCardMsg.projectCard.changedFiles = deliveredFiles
    }

    const totalWorkflowMs = Math.max(Date.now() - (session.workflowStartedAt ?? now), 1)
    const persistedSteps = workflowSteps.map((s) => ({ ...s }))
    session.messages.push({
      id: `msg_deliv_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
      role: 'assistant',
      kind: 'text',
      content: summaryText,
      ...(docxDeliverable ? { docxDeliverable } : {}),
      ...(workflowThinkingParts.length > 0 ? { thinking: workflowThinkingParts.join('\n\n') } : {}),
      ...(workflowToolLogs.length > 0 ? { toolLogs: workflowToolLogs } : {}),
      workflowSteps: persistedSteps,
      durationMs: totalWorkflowMs,
      elapsedMs: totalWorkflowMs,
      timestamp: Date.now()
    })
    session.workflowStartedAt = undefined
    session.liveWorkflowSteps = undefined

      this.pushBoardMessage(session, {
        fromId: coordinator.id,
        fromName: coordinator.displayName,
        fromRole: 'coordinator',
        fromAvatarId: coordinator.avatarId,
        toId: 'all',
        toName: '全员',
        toRole: 'all',
        kind: 'system',
        modelLabel: `${coordinator.selection.backendId}/${coordinator.selection.model}`,
        content: `交付完成：${primaryArtifact}（共返修 ${draftTask.revisionCount} 次），团队保持常驻待命。`
      })

      return this.persistAndEmit(session)
    } catch (err) {
      if (err instanceof PipelineAbortedError && err.reasonKind === 'preempted') {
        this.preemptedPipelineSessionIds.delete(session.id)
        for (const m of session.members) {
          if (m.role !== 'coordinator' && m.state === 'working') {
            m.state = 'waiting'
            m.currentTaskTitle = undefined
            m.updatedAt = Date.now()
          }
        }
        session.workflowStartedAt = undefined
        session.liveWorkflowSteps = undefined
        this.clearStaleInProgressTasks(session)
        return this.persistAndEmit(session)
      }

      if (
        (err instanceof PipelineAbortedError && err.reasonKind === 'stopped') ||
        this.pausedPipelineSessionIds.has(session.id)
      ) {
        this.pausedPipelineSessionIds.delete(session.id)
        const pausedStepsSnapshot = workflowSteps.map((s) => ({ ...s }))
        session.workflowStartedAt = undefined
        session.liveWorkflowSteps = undefined
        this.clearStaleInProgressTasks(session)
        if (projectCardMsg?.projectCard) {
          projectCardMsg.projectCard.changedFiles = Array.from(changedFiles)
        }
        for (const m of session.members) {
          if (m.state === 'working') {
            m.state = 'stopped'
            m.currentTaskTitle = undefined
            m.updatedAt = Date.now()
          }
        }
        const pausedMember =
          (err instanceof PipelineAbortedError ? err.failedMember : undefined) ??
          session.members.find((m) => m.state === 'stopped' && m.role !== 'coordinator') ??
          coordinator
        const pausedPayload: PausedWorkflowPayload = {
          id: `pause_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
          pausedAt: Date.now(),
          pausedStage: currentStage,
          pausedMemberId: pausedMember.id,
          pausedMemberRole: pausedMember.role,
          pausedMemberName: pausedMember.displayName,
          reason:
            err instanceof PipelineAbortedError && err.message
              ? err.message
              : '作者手动暂停了当前创作流程，可随时点击「继续」从断点恢复。',
          status: 'paused',
          resumeConfig: {
            title,
            mode,
            subTemplate,
            reviewMode,
            worldOutlineReviewPolicy,
            proseReviewTiming,
            projectRoot,
            entryRelPath,
            executePrompt,
            planSummary: cfg.planSummary,
            needsWorldArchitect: currentStage === 'world',
            skipWorldWriting: currentSubStage === 'world-review',
            needsOutlineArchitect:
              currentStage === 'world' ? Boolean(outlineArch) : currentStage === 'outline',
            skipOutlineWriting: currentSubStage === 'outline-review',
            runWriter: currentStage === 'review' ? false : runWriter,
            runReview,
            maxRevisions,
            stopAfterStage,
            customStepTitles: cfg.customStepTitles
          }
        }
        session.pausedWorkflow = pausedPayload
        session.messages.push({
          id: `msg_pause_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
          role: 'assistant',
          kind: 'paused-workflow',
          actionExecuted: false,
          content: '',
          pausedWorkflowCard: pausedPayload,
          workflowSteps: pausedStepsSnapshot,
          timestamp: Date.now()
        })
        cfg.onStreamEvent?.({
          requestId: `wf_clear_${Date.now()}`,
          type: 'workflow_steps',
          steps: [],
          swarmSessionId: session.id
        })
        return this.persistAndEmit(session)
      }

      if (this.preemptedPipelineSessionIds.delete(session.id)) {
        session.workflowStartedAt = undefined
        session.liveWorkflowSteps = undefined
        this.clearStaleInProgressTasks(session)
        return this.persistAndEmit(session)
      }

      // Unified recovery for monitor aborts and general worker execution errors
      const isMonitorAbort = err instanceof PipelineAbortedError && err.reasonKind === 'monitor'
      const errMsg = err instanceof Error ? err.message : String(err)
      const stageOwnerMember =
        currentStage === 'world'
          ? worldArch
          : currentStage === 'outline'
            ? outlineArch
            : currentStage === 'draft'
              ? writer
              : reviewer1 ?? reviewer2
      const failedMember =
        (err instanceof PipelineAbortedError ? err.failedMember : undefined) ??
        session.members.find((m) => m.state === 'error' && m.role !== 'coordinator') ??
        stageOwnerMember ??
        coordinator
      const anomaly = err instanceof PipelineAbortedError ? err.anomaly : undefined
      const anomalyKind: MonitorRecoveryCardPayload['anomalyKind'] = isMonitorAbort
        ? anomaly?.kind ?? 'thinking-loop'
        : isEmptyOutputError(err)
          ? 'empty-output'
          : 'execution-error'

      if (!isMonitorAbort) {
        if (failedMember.state !== 'error') {
          failedMember.state = 'error'
        }
        failedMember.lastError = errMsg.slice(0, 300)
        failedMember.currentTaskTitle = undefined
        failedMember.updatedAt = Date.now()
        for (const step of workflowSteps) {
          if (step.status === 'in_progress') {
            step.status = 'failed'
            step.detail = errMsg.slice(0, 200)
            step.finishedAt = Date.now()
          }
        }
        const activeTask = [...session.tasks]
          .reverse()
          .find((t) => t.ownerRole === failedMember.role && t.status === 'in_progress')
        if (activeTask) {
          activeTask.status = 'revise'
          activeTask.updatedAt = Date.now()
        }
        this.pushBoardMessage(session, {
          fromId: 'monitor',
          fromName: '监察哨',
          fromRole: 'monitor',
          toId: 'all',
          toName: '创作组全员',
          toRole: 'all',
          kind: 'system',
          modelLabel: `${failedMember.selection.backendId}/${failedMember.selection.model}`,
          content: `[成员执行异常] ${failedMember.displayName} 执行失败：${errMsg}`
        })
      }

      const failedStepsSnapshot = workflowSteps.map((s) => ({ ...s }))
      this.clearStaleInProgressTasks(session)
      session.workflowStartedAt = undefined
      session.liveWorkflowSteps = undefined
      if (projectCardMsg?.projectCard) {
        projectCardMsg.projectCard.changedFiles = Array.from(changedFiles)
      }
      this.persistAndEmit(session)
      cfg.onStreamEvent?.({
        requestId: `wf_clear_${Date.now()}`,
        type: 'workflow_steps',
        steps: [],
        swarmSessionId: session.id
      })

      const availableModelsNote = this.buildAvailableModelsNote(session)
      const stepWakeKey = `${session.id}::${failedMember.id}::${anomalyKind}`
      if (!this.monitorWakeupSteps.has(stepWakeKey) && failedMember.role !== 'coordinator') {
        this.monitorWakeupSteps.add(stepWakeKey)
        const alertMsg: ChatMessage = {
          id: `msg_mon_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
          role: 'user',
          kind: 'text',
          content: isMonitorAbort
            ? `[系统监察哨异常通报] 成员「${failedMember.displayName}」（${failedMember.selection.backendId}/${failedMember.selection.model}）已自动尝试降档重试后仍触发 ${anomalyKind} 熔断：${errMsg}。\n当前已就绪可用模型清单：${availableModelsNote}。\n请向作者客观汇报故障原因与已暂停环节。仅当你确认要切换到的具体 backendId 与 model 都在上述可用清单中时，才可输出完整 XML 指令 \`<inknexus_crew_action>{"action":"replace_model","targetRole":"...","backendId":"...","model":"...","reason":"..."}</inknexus_crew_action>\`；若无合适备选模型或不确定目标模型，严禁输出裸 JSON 或宣称「已切换模型并恢复」，请提示作者使用下方恢复卡片直接重跑或换模型续跑。`
            : `[成员执行异常通报] 成员「${failedMember.displayName}」（${failedMember.selection.backendId}/${failedMember.selection.model}）执行当前环节失败：${errMsg}。\n当前已就绪可用模型清单：${availableModelsNote}。\n请向作者客观说明故障原因与已暂停的环节，严禁伪造产出；仅当确认上述清单中有可用备选模型时才可使用 \`<inknexus_crew_action>{"action":"replace_model","targetRole":"...","backendId":"...","model":"...","reason":"..."}</inknexus_crew_action>\`，否则提示作者检查配置或使用下方恢复卡片重试/换模型续跑。`,
          timestamp: Date.now()
        }
        try {
          const latestBeforeCoord = this.requireSession(session.id)
          const prior = [...latestBeforeCoord.messages]
          await this.executeCoordinatorResponse({
            session: latestBeforeCoord,
            userChatMsg: alertMsg,
            priorMessages: prior,
            crewStatusNote: this.buildCrewStatusSnapshot(latestBeforeCoord),
            onStreamEvent: cfg.onStreamEvent
          })
        } catch {
          const fallbackSess = this.requireSession(session.id)
          fallbackSess.messages.push({
            id: `msg_mon_fb_${Date.now()}`,
            role: 'assistant',
            kind: 'text',
            content: `⚠️ 成员 **${failedMember.displayName}** 运行异常（${errMsg}），当前步骤已安全暂停并保留上下文。你可以使用下方恢复卡片重试或切换其他模型从断点续跑。`,
            timestamp: Date.now()
          })
          this.persistAndEmit(fallbackSess)
        }
      }

      const latestSess = this.requireSession(session.id)
      latestSess.workflowStartedAt = undefined
      latestSess.liveWorkflowSteps = undefined

      const targetMember =
        latestSess.members.find((m) => m.id === failedMember.id) ??
        latestSess.members.find((m) => m.state === 'error' && m.role !== 'coordinator') ??
        coordinator

      const recoveryCard: MonitorRecoveryCardPayload = {
        id: `rec_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
        failedMemberId: targetMember.id,
        failedMemberRole: targetMember.role,
        failedMemberName: targetMember.displayName,
        failedStage: currentStage,
        anomalyKind,
        reason: errMsg,
        attemptedReasoningLevels:
          err instanceof PipelineAbortedError && err.attemptedReasoningLevels
            ? err.attemptedReasoningLevels
            : [targetMember.selection.reasoning],
        currentSelection: { ...targetMember.selection },
        status: 'pending',
        resumeConfig: {
          title,
          mode,
          subTemplate,
          reviewMode,
          worldOutlineReviewPolicy,
          proseReviewTiming,
          projectRoot,
          entryRelPath,
          executePrompt,
          planSummary: cfg.planSummary,
          needsWorldArchitect: currentStage === 'world',
          skipWorldWriting: currentSubStage === 'world-review',
          needsOutlineArchitect:
            currentStage === 'world' ? Boolean(outlineArch) : currentStage === 'outline',
          skipOutlineWriting: currentSubStage === 'outline-review',
          runWriter: currentStage === 'review' ? false : runWriter,
          runReview,
          maxRevisions,
          stopAfterStage,
          customStepTitles: cfg.customStepTitles
        }
      }

      latestSess.messages.push({
        id: `msg_rec_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
        role: 'assistant',
        kind: 'recovery-card',
        actionExecuted: false,
        content: '',
        recoveryCard,
        workflowSteps: failedStepsSnapshot,
        timestamp: Date.now()
      })

      return this.persistAndEmit(latestSess)
    } finally {
      this.activePipelineSessionIds.delete(session.id)
      this.pausedPipelineSessionIds.delete(session.id)
    }
  }

  async resumeFromMonitorRecovery(input: ResumeMonitorRecoveryInput): Promise<AgentSessionRecord> {
    let session = this.requireSession(input.sessionId)
    const msg = session.messages.find((m) => m.recoveryCard?.id === input.recoveryId)
    if (!msg?.recoveryCard) {
      throw new Error(`未找到熔断恢复卡片：${input.recoveryId}`)
    }
    const card = msg.recoveryCard
    if (card.status !== 'pending') {
      return session
    }

    const member =
      session.members.find((m) => m.id === card.failedMemberId && m.state !== 'killed') ??
      session.members.find((m) => m.role === card.failedMemberRole && m.state !== 'killed')

    if (input.action === 'dismiss') {
      card.status = 'dismissed'
      msg.actionExecuted = true
      if (member && member.state === 'error') {
        member.state = 'waiting'
        member.currentTaskTitle = undefined
        member.lastError = undefined
        member.updatedAt = Date.now()
      }
      return this.persistAndEmit(session)
    }

    const prefix = `${session.id}::`
    for (const k of Array.from(this.monitorWakeupSteps)) {
      if (k.startsWith(prefix)) this.monitorWakeupSteps.delete(k)
    }

    if (member) {
      let nextSelection: AgentSelection
      if (input.action === 'switch-model-and-resume' && input.selection) {
        nextSelection = { ...input.selection }
      } else {
        const supported = this.resolveMemberSupportedReasoning(member.selection)
        const stepped =
          stepDownReasoningLevel(member.selection.reasoning, supported) ?? supported[0] ?? 'off'
        nextSelection = { ...member.selection, reasoning: stepped }
      }
      if (
        nextSelection.backendId !== member.selection.backendId ||
        nextSelection.model !== member.selection.model ||
        nextSelection.reasoning !== member.selection.reasoning
      ) {
        this.switchMemberModel(session.id, member.id, nextSelection)
        session = this.requireSession(input.sessionId)
      }
      const refreshedMember =
        session.members.find((m) => m.id === member.id) ??
        session.members.find((m) => m.role === card.failedMemberRole && m.state !== 'killed')
      if (refreshedMember) {
        refreshedMember.state = 'waiting'
        refreshedMember.currentTaskTitle = undefined
        refreshedMember.lastError = undefined
        refreshedMember.updatedAt = Date.now()
      }
    }

    const refreshedMsg = session.messages.find((m) => m.recoveryCard?.id === input.recoveryId)
    if (refreshedMsg?.recoveryCard) {
      refreshedMsg.recoveryCard.status = 'resumed'
      refreshedMsg.actionExecuted = true
    }

    this.pushBoardMessage(session, {
      fromId: 'user',
      fromName: '作者',
      fromRole: 'user',
      toId: 'all',
      toName: '创作组全员',
      toRole: 'all',
      kind: 'dispatch',
      content: `作者已确认从「${card.failedStage}」断点恢复继续执行（目标成员：${card.failedMemberName}）。`
    })
    this.persistAndEmit(session)

    return this.executeCrewPipeline({
      session,
      ...card.resumeConfig,
      onStreamEvent: input.onStreamEvent
    })
  }

  async resumePausedWorkflow(input: ResumePausedWorkflowInput): Promise<AgentSessionRecord> {
    const session = this.requireSession(input.sessionId)
    const msg = input.pausedId
      ? session.messages.find((m) => m.pausedWorkflowCard?.id === input.pausedId)
      : [...session.messages].reverse().find((m) => m.pausedWorkflowCard?.status === 'paused')
    const paused =
      msg?.pausedWorkflowCard ??
      (session.pausedWorkflow &&
      (!input.pausedId || session.pausedWorkflow.id === input.pausedId)
        ? session.pausedWorkflow
        : null)

    if (!paused || paused.status !== 'paused') {
      return session
    }

    if (input.action === 'discard') {
      paused.status = 'discarded'
      if (msg?.pausedWorkflowCard) {
        msg.pausedWorkflowCard.status = 'discarded'
        msg.actionExecuted = true
      }
      session.pausedWorkflow = undefined
      for (const m of session.members) {
        if (m.state === 'stopped') {
          m.state = 'waiting'
          m.currentTaskTitle = undefined
          m.updatedAt = Date.now()
        }
      }
      return this.persistAndEmit(session)
    }

    paused.status = 'resumed'
    if (msg?.pausedWorkflowCard) {
      msg.pausedWorkflowCard.status = 'resumed'
      msg.actionExecuted = true
    }
    session.pausedWorkflow = undefined
    for (const m of session.members) {
      if (m.state === 'stopped') {
        m.state = 'waiting'
        m.currentTaskTitle = undefined
        m.updatedAt = Date.now()
      }
    }

    const stageLabelMap: Record<PausedWorkflowPayload['pausedStage'], string> = {
      world: '世界观设定',
      outline: '故事大纲规划',
      draft: '正文撰写',
      review: '审校核验'
    }
    const stageLabel = stageLabelMap[paused.pausedStage] ?? paused.pausedStage
    const appendedPrompt = input.extraNote?.trim()
      ? `${paused.resumeConfig.executePrompt}\n\n【作者暂停后补充说明】\n${input.extraNote.trim()}`
      : paused.resumeConfig.executePrompt

    session.messages.push({
      id: `msg_resume_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
      role: 'assistant',
      kind: 'text',
      content: `已唤醒之前暂停的创作流程，继续推进「${stageLabel}」。`,
      timestamp: Date.now()
    })

    this.pushBoardMessage(session, {
      fromId: 'user',
      fromName: '作者',
      fromRole: 'user',
      toId: 'all',
      toName: '创作组全员',
      toRole: 'all',
      kind: 'dispatch',
      content: `作者已恢复之前暂停的创作流程，从「${stageLabel}」继续执行。`
    })
    this.persistAndEmit(session)

    return this.executeCrewPipeline({
      session,
      ...paused.resumeConfig,
      executePrompt: appendedPrompt,
      onStreamEvent: input.onStreamEvent
    })
  }

  /**
   * Direct multi-turn message to a specific persistent resident member.
   */
  async sendMessageToMember(input: SendMessageToMemberInput): Promise<{
    session: AgentSessionRecord
    member: SwarmMemberRecord
    reply: string
  }> {
    const session = this.requireSession(input.sessionId)
    const member = session.members.find((m) => m.id === input.memberId)
    if (!member) {
      throw new Error(`未找到团队成员：${input.memberId}`)
    }
    if (member.state === 'killed') {
      throw new Error(`成员「${member.displayName}」已被终止，无法接收新消息。`)
    }

    const compactCmd = parseCompactSlashCommand(input.message)
    if (compactCmd) {
      const compactRes = await this.compactSessionContext({
        sessionId: session.id,
        targetMemberId:
          compactCmd.targetRole && compactCmd.targetRole !== 'all' ? undefined : member.id,
        targetRole: compactCmd.targetRole,
        focusInstructions: compactCmd.focusInstructions,
        trigger: 'manual',
        onStreamEvent: input.onStreamEvent
      })
      const updatedMember =
        compactRes.session.members.find((m) => m.id === member.id) ?? member
      const replyText = compactRes.notice
        ? `已完成「${updatedMember.displayName}」上下文压缩（${Math.round(
            compactRes.notice.beforeRatio * 100
          )}% → ${Math.round(compactRes.notice.afterRatio * 100)}%）。`
        : `「${member.displayName}」当前尚无需要压缩的历史工作记忆。`
      return {
        session: compactRes.session,
        member: updatedMember,
        reply: replyText
      }
    }

    this.pushBoardMessage(session, {
      fromId: 'user',
      fromName: '作者',
      fromRole: 'user',
      toId: member.id,
      toName: member.displayName,
      toRole: member.role,
      kind: 'user-note',
      content: input.message
    })

    const rolePrompt = `你是墨枢 InkNexus Studio 常驻团队成员「${member.displayName}」（角色：${member.role}）。请结合你的历史工作记忆直接回应作者的指示。`
    const res = await this.invokeMember({
      session,
      member,
      systemPrompt: rolePrompt,
      userPrompt: input.message,
      taskTitle: `回应作者点名沟通`,
      onStreamEvent: input.onStreamEvent
    })

    this.pushBoardMessage(session, {
      fromId: member.id,
      fromName: member.displayName,
      fromRole: member.role,
      fromAvatarId: member.avatarId,
      toId: 'user',
      toName: '作者',
      toRole: 'user',
      kind: member.role.startsWith('reviewer') ? 'question' : 'draft',
      modelLabel: `${member.selection.backendId}/${member.selection.model}`,
      content: res.fullText
    })

    this.persistAndEmit(session)
    return { session, member, reply: res.fullText }
  }

  /**
   * Switch a member's model/backend/reasoning while keeping its full conversation transcript intact.
   */
  switchMemberModel(
    sessionId: string,
    memberId: string,
    selection: AgentSelection
  ): AgentSessionRecord {
    const session = this.requireSession(sessionId)
    const member = session.members.find((m) => m.id === memberId)
    if (!member) {
      throw new Error(`未找到团队成员：${memberId}`)
    }
    if (member.state === 'killed') {
      throw new Error(`成员「${member.displayName}」已被终止，无法切换模型。`)
    }

    const prevLabel = `${member.selection.backendId}/${member.selection.model}`
    if (
      member.selection.backendId !== selection.backendId ||
      member.selection.model !== selection.model
    ) {
      member.sessionId = undefined
      member.systemPromptHash = undefined
    }
    member.selection = { ...selection }
    if (member.state === 'error') {
      member.state = 'waiting'
      member.lastError = undefined
    }
    member.updatedAt = Date.now()
    if (member.role === 'coordinator') {
      session.coordinatorSelection = { ...selection }
    }

    this.pushBoardMessage(session, {
      fromId: member.id,
      fromName: member.displayName,
      fromRole: member.role,
      fromAvatarId: member.avatarId,
      toId: 'all',
      toName: '全员',
      toRole: 'all',
      kind: 'system',
      modelLabel: `${selection.backendId}/${selection.model}`,
      content: `${member.displayName} 已切换模型：${prevLabel} → ${selection.backendId}/${selection.model}（历史对话记忆已完整保留）`
    })

    return this.persistAndEmit(session)
  }

  interruptMember(sessionId: string, memberId: string): AgentSessionRecord {
    const session = this.requireSession(sessionId)
    const member = session.members.find((m) => m.id === memberId)
    if (!member) {
      throw new Error(`未找到团队成员：${memberId}`)
    }
    if (member.state === 'killed') return session

    this.cancelMemberTimers(sessionId, memberId, session)
    const key = this.controllerKey(sessionId, memberId)
    this.steeringAbortKeys.delete(key)
    const ctrl = this.activeControllers.get(key)
    if (this.activePipelineSessionIds.has(sessionId) && member.role !== 'coordinator') {
      this.pausedPipelineSessionIds.add(sessionId)
      ctrl?.abort(new PipelineAbortedError('stopped', `作者手动暂停了「${member.displayName}」`, member))
    } else {
      ctrl?.abort()
    }
    this.activeControllers.delete(key)

    member.state = 'stopped'
    member.currentTaskTitle = undefined
    member.updatedAt = Date.now()
    this.clearStaleInProgressTasks(session, member.role)

    this.pushBoardMessage(session, {
      fromId: 'user',
      fromName: '作者',
      fromRole: 'user',
      toId: member.id,
      toName: member.displayName,
      toRole: member.role,
      kind: 'system',
      content: `已中断 ${member.displayName} 当前执行。`
    })

    return this.persistAndEmit(session)
  }

  killMember(sessionId: string, memberId: string): AgentSessionRecord {
    const session = this.requireSession(sessionId)
    const member = session.members.find((m) => m.id === memberId)
    if (!member) {
      throw new Error(`未找到团队成员：${memberId}`)
    }
    if (member.role === 'coordinator') {
      throw new Error('总管（coordinator）为会话常驻核心成员，不可终止。')
    }

    this.cancelMemberTimers(sessionId, memberId, session)
    const key = this.controllerKey(sessionId, memberId)
    this.steeringAbortKeys.delete(key)
    const ctrl = this.activeControllers.get(key)
    ctrl?.abort()
    this.activeControllers.delete(key)
    member.state = 'killed'
    member.currentTaskTitle = undefined
    member.updatedAt = Date.now()

    this.pushBoardMessage(session, {
      fromId: 'user',
      fromName: '作者',
      fromRole: 'user',
      toId: member.id,
      toName: member.displayName,
      toRole: member.role,
      kind: 'system',
      content: `已永久终止成员 ${member.displayName}。`
    })

    return this.persistAndEmit(session)
  }

  // --- Autonomous Member Timer & Wakeup Loop (with runaway guardrails) ---
  scheduleMemberTimer(input: ScheduleMemberTimerInput): SwarmAgentTimerRecord {
    const session = this.requireSession(input.sessionId)
    const member = session.members.find((m) => m.id === input.memberId)
    if (!member || member.state === 'killed') {
      throw new Error('目标成员不存在或已终止，无法设置计时器。')
    }
    if (input.onStreamEvent) {
      this.timerStreamCallbacks.set(session.id, input.onStreamEvent)
    }

    const activeTimers = (session.activeTimers ?? []).filter(
      (t) => t.status === 'scheduled' || t.status === 'running'
    )
    if (activeTimers.length >= this.maxConcurrentTimersPerSession) {
      throw new Error(`当前会话活跃计时器已达上限（${this.maxConcurrentTimersPerSession} 个）`)
    }

    const sessWakeups = this.sessionWakeupCounts.get(session.id) ?? 0
    if (sessWakeups >= this.maxAutoWakeupsPerSession) {
      throw new Error(`当前会话自动唤醒次数已达安全上限（${this.maxAutoWakeupsPerSession} 次）`)
    }

    const delayMs = Math.max(this.minTimerDelayMs, Math.min(3600_000, Math.round(input.delayMs)))
    const mode: 'once' | 'interval' = input.mode === 'interval' ? 'interval' : 'once'
    const maxFires = mode === 'once' ? 1 : Math.max(1, Math.min(3, Math.round(input.maxFires ?? 2)))
    const now = Date.now()

    const timer: SwarmAgentTimerRecord = {
      id: `tmr_${now}_${crypto.randomBytes(3).toString('hex')}`,
      sessionId: session.id,
      memberId: member.id,
      memberRole: member.role,
      memberName: member.displayName,
      reason: input.reason.trim() || '定时推进与状态巡检',
      prompt: input.prompt.trim(),
      delayMs,
      mode,
      fireAt: now + delayMs,
      createdAt: now,
      firedCount: 0,
      maxFires,
      status: 'scheduled'
    }

    session.activeTimers = [...activeTimers, timer]
    this.pushBoardMessage(session, {
      fromId: member.id,
      fromName: member.displayName,
      fromRole: member.role,
      fromAvatarId: member.avatarId,
      toId: 'all',
      toName: '全员',
      toRole: 'all',
      kind: 'system',
      content: `${member.displayName} 设置了自唤醒计时器（${Math.max(1, Math.round(delayMs / 1000))} 秒后）：${timer.reason}`
    })
    this.persistAndEmit(session)

    this.armTimerHandle(session.id, timer.id, delayMs)
    return timer
  }

  private armTimerHandle(sessionId: string, timerId: string, delayMs: number, deferCount = 0): void {
    const existing = this.timerHandles.get(timerId)
    if (existing) clearTimeout(existing)

    const handle = setTimeout(() => {
      this.timerHandles.delete(timerId)
      void this.triggerMemberTimer(sessionId, timerId, deferCount)
    }, delayMs)
    handle.unref?.()
    this.timerHandles.set(timerId, handle)
  }

  private async triggerMemberTimer(sessionId: string, timerId: string, deferCount = 0): Promise<void> {
    const session = this.store.getAgentSession(sessionId)
    if (!session) return
    const timer = (session.activeTimers ?? []).find((t) => t.id === timerId)
    if (!timer || timer.status !== 'scheduled') return

    const member = session.members.find((m) => m.id === timer.memberId)
    if (!member || member.state === 'killed') {
      timer.status = 'cancelled'
      session.activeTimers = (session.activeTimers ?? []).filter((t) => t.id !== timerId)
      this.persistAndEmit(session)
      return
    }

    if (member.state === 'working') {
      if (deferCount < 2) {
        const retryDelay = Math.max(this.minTimerDelayMs, Math.min(5000, timer.delayMs))
        timer.fireAt = Date.now() + retryDelay
        this.persistAndEmit(session)
        this.armTimerHandle(sessionId, timerId, retryDelay, deferCount + 1)
        return
      }
      timer.status = 'cancelled'
      session.activeTimers = (session.activeTimers ?? []).filter((t) => t.id !== timerId)
      this.persistAndEmit(session)
      return
    }

    const memberKey = this.controllerKey(sessionId, member.id)
    const memberWakeups = this.memberWakeupCounts.get(memberKey) ?? 0
    const sessionWakeups = this.sessionWakeupCounts.get(sessionId) ?? 0
    if (
      memberWakeups >= this.maxAutoWakeupsPerMember ||
      sessionWakeups >= this.maxAutoWakeupsPerSession
    ) {
      timer.status = 'completed'
      session.activeTimers = (session.activeTimers ?? []).filter((t) => t.id !== timerId)
      this.pushBoardMessage(session, {
        fromId: member.id,
        fromName: member.displayName,
        fromRole: member.role,
        toId: 'all',
        toName: '全员',
        toRole: 'all',
        kind: 'system',
        content: `${member.displayName} 连续自动唤醒已达安全上限，计时器已自动收束停止。`
      })
      this.persistAndEmit(session)
      return
    }

    this.memberWakeupCounts.set(memberKey, memberWakeups + 1)
    this.sessionWakeupCounts.set(sessionId, sessionWakeups + 1)
    timer.status = 'running'
    timer.firedCount += 1
    this.persistAndEmit(session)

    try {
      const roleSystem = `你是墨枢 InkNexus Studio 常驻成员「${member.displayName}」（角色：${member.role}）。你之前自主设置的唤醒计时器已到期，原因：${timer.reason}。请检查当前任务与看板状态，推进后续步骤或简明汇报。`
      const res = await this.invokeMember({
        session,
        member,
        systemPrompt: roleSystem,
        userPrompt: timer.prompt,
        pureDialogue: member.role === 'coordinator',
        taskTitle: `定时唤醒：${timer.reason}`,
        onStreamEvent: this.timerStreamCallbacks.get(sessionId)
      })

      const latestSession = this.store.getAgentSession(sessionId)
      if (!latestSession) return
      const latestTimer = (latestSession.activeTimers ?? []).find((t) => t.id === timerId)
      if (!latestTimer || latestTimer.status === 'cancelled') return

      const cleanSummary = stripAgentMarkupPreservingMarkdown(res.fullText).trim()
      if (cleanSummary) {
        latestSession.messages.push({
          id: `msg_tmr_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
          role: 'assistant',
          kind: 'text',
          content: cleanSummary,
          thinking: res.thinkingText || undefined,
          toolLogs: res.toolLogs.length > 0 ? res.toolLogs : undefined,
          durationMs: res.durationMs,
          timestamp: Date.now()
        })
      }

      this.pushBoardMessage(latestSession, {
        fromId: member.id,
        fromName: member.displayName,
        fromRole: member.role,
        fromAvatarId: member.avatarId,
        toId: 'all',
        toName: '全员',
        toRole: 'all',
        kind: 'brief',
        modelLabel: `${member.selection.backendId}/${member.selection.model}`,
        content: `定时自唤醒完成（${timer.reason}）：${stripAgentMarkupForDisplay(res.fullText).slice(0, 160)}`
      })

      const nextMemberWakeups = this.memberWakeupCounts.get(memberKey) ?? 0
      const nextSessWakeups = this.sessionWakeupCounts.get(sessionId) ?? 0
      if (
        latestTimer.mode === 'interval' &&
        latestTimer.firedCount < latestTimer.maxFires &&
        nextMemberWakeups < this.maxAutoWakeupsPerMember &&
        nextSessWakeups < this.maxAutoWakeupsPerSession
      ) {
        latestTimer.status = 'scheduled'
        latestTimer.fireAt = Date.now() + latestTimer.delayMs
        this.persistAndEmit(latestSession)
        this.armTimerHandle(sessionId, timerId, latestTimer.delayMs)
      } else {
        latestTimer.status = 'completed'
        latestSession.activeTimers = (latestSession.activeTimers ?? []).filter((t) => t.id !== timerId)
        this.persistAndEmit(latestSession)
      }
    } catch {
      const latestSession = this.store.getAgentSession(sessionId)
      if (!latestSession) return
      latestSession.activeTimers = (latestSession.activeTimers ?? []).filter((t) => t.id !== timerId)
      this.persistAndEmit(latestSession)
    }
  }

  cancelMemberTimer(sessionId: string, timerId: string): AgentSessionRecord {
    const session = this.requireSession(sessionId)
    const handle = this.timerHandles.get(timerId)
    if (handle) {
      clearTimeout(handle)
      this.timerHandles.delete(timerId)
    }
    session.activeTimers = (session.activeTimers ?? []).filter((t) => t.id !== timerId)
    return this.persistAndEmit(session)
  }

  private cancelMemberTimers(sessionId: string, memberId: string, targetSession?: AgentSessionRecord): void {
    const session = targetSession ?? this.store.getAgentSession(sessionId)
    if (!session) return
    const nextTimers: SwarmAgentTimerRecord[] = []
    for (const t of session.activeTimers ?? []) {
      if (t.memberId === memberId) {
        const handle = this.timerHandles.get(t.id)
        if (handle) {
          clearTimeout(handle)
          this.timerHandles.delete(t.id)
        }
      } else {
        nextTimers.push(t)
      }
    }
    session.activeTimers = nextTimers
    if (!targetSession) {
      this.persistAndEmit(session)
    }
  }

  private cancelAllSessionTimers(sessionId: string): void {
    const session = this.store.getAgentSession(sessionId)
    for (const t of session?.activeTimers ?? []) {
      const handle = this.timerHandles.get(t.id)
      if (handle) {
        clearTimeout(handle)
        this.timerHandles.delete(t.id)
      }
    }
    if (session && session.activeTimers && session.activeTimers.length > 0) {
      session.activeTimers = []
      this.persistAndEmit(session)
    }
  }

  stopAllSessionWork(sessionId: string): AgentSessionRecord {
    const session = this.requireSession(sessionId)
    const hasActivePipeline = this.activePipelineSessionIds.has(sessionId)
    if (hasActivePipeline) {
      this.pausedPipelineSessionIds.add(sessionId)
    }
    for (const t of session.activeTimers ?? []) {
      const handle = this.timerHandles.get(t.id)
      if (handle) {
        clearTimeout(handle)
        this.timerHandles.delete(t.id)
      }
    }
    session.activeTimers = []
    session.workflowStartedAt = undefined
    session.liveWorkflowSteps = undefined
    this.clearStaleInProgressTasks(session)
    this.resetWakeupCounters(sessionId)

    for (const m of session.members) {
      const key = this.controllerKey(sessionId, m.id)
      this.steeringAbortKeys.delete(key)
      const ctrl = this.activeControllers.get(key)
      if (ctrl) {
        if (hasActivePipeline) {
          ctrl.abort(new PipelineAbortedError('stopped', '作者手动暂停了当前创作流程', m))
        } else {
          ctrl.abort()
        }
        this.activeControllers.delete(key)
      }
      if (m.state === 'working') {
        m.state = 'stopped'
        m.currentTaskTitle = undefined
        m.updatedAt = Date.now()
      }
    }

    this.pushBoardMessage(session, {
      fromId: 'user',
      fromName: '作者',
      fromRole: 'user',
      toId: 'all',
      toName: '全员',
      toRole: 'all',
      kind: 'system',
      content: '作者已暂停当前会话的所有协作任务与活跃计时器。'
    })
    return this.persistAndEmit(session)
  }

  // --- Queued Messages & Live Steering during Long Workflows ---
  enqueueUserMessage(
    sessionId: string,
    payload: { content: string; imageAttachments?: ChatImageAttachment[]; quote?: ChatQuoteRef }
  ): AgentSessionRecord {
    const session = this.requireSession(sessionId)
    const clean = payload.content.trim()
    if (!clean && (!payload.imageAttachments || payload.imageAttachments.length === 0)) {
      throw new Error('排队消息不能为空')
    }
    const item: QueuedUserMessage = {
      id: `q_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
      content: clean,
      ...(payload.imageAttachments?.length ? { imageAttachments: payload.imageAttachments } : {}),
      ...(payload.quote ? { quote: payload.quote } : {}),
      createdAt: Date.now()
    }
    session.queuedMessages = [...(session.queuedMessages ?? []), item]
    return this.persistAndEmit(session)
  }

  updateQueuedMessage(sessionId: string, queueId: string, newContent: string): AgentSessionRecord {
    const session = this.requireSession(sessionId)
    const clean = newContent.trim()
    if (!clean) {
      throw new Error('排队消息内容不能为空')
    }
    session.queuedMessages = (session.queuedMessages ?? []).map((q) =>
      q.id === queueId ? { ...q, content: clean } : q
    )
    return this.persistAndEmit(session)
  }

  removeQueuedMessage(sessionId: string, queueId: string): AgentSessionRecord {
    const session = this.requireSession(sessionId)
    session.queuedMessages = (session.queuedMessages ?? []).filter((q) => q.id !== queueId)
    return this.persistAndEmit(session)
  }

  promoteQueuedMessage(sessionId: string, queueId: string): AgentSessionRecord {
    const session = this.requireSession(sessionId)
    const list = session.queuedMessages ?? []
    const target = list.find((q) => q.id === queueId)
    if (!target) return session
    session.queuedMessages = [target, ...list.filter((q) => q.id !== queueId)]
    return this.persistAndEmit(session)
  }

  consumeNextQueuedMessage(sessionId: string): {
    session: AgentSessionRecord
    item: QueuedUserMessage | null
  } {
    const session = this.requireSession(sessionId)
    const list = session.queuedMessages ?? []
    if (list.length === 0) {
      return { session, item: null }
    }
    const [head, ...rest] = list
    session.queuedMessages = rest
    return { session: this.persistAndEmit(session), item: head }
  }

  async injectSteeringMessage(input: InjectSteeringMessageInput): Promise<AgentSessionRecord> {
    const session = this.requireSession(input.sessionId)
    this.resetWakeupCounters(input.sessionId)
    const clean = input.content.trim()
    if (!clean && (!input.imageAttachments || input.imageAttachments.length === 0)) {
      throw new Error('引导消息不能为空')
    }
    const effectiveContent =
      clean || `【作者补充图片参考 x${input.imageAttachments?.length ?? 1}】请结合这些新图调整后续创作。`

    // Preempt any running sub-members & halt current pipeline cleanly before waking Coordinator
    const workingMembers = session.members.filter((m) => m.state === 'working')
    const workingWorkers = workingMembers.filter((m) => m.role !== 'coordinator')
    const workingCoord = workingMembers.find((m) => m.role === 'coordinator')
    if (workingWorkers.length > 0) {
      this.preemptedPipelineSessionIds.add(session.id)
      for (const worker of workingWorkers) {
        this.cancelMemberTimers(session.id, worker.id, session)
        const key = this.controllerKey(session.id, worker.id)
        const ctrl = this.activeControllers.get(key)
        if (ctrl) {
          ctrl.abort(new PipelineAbortedError('preempted', '作者即时引导接管', worker))
          this.activeControllers.delete(key)
        }
        worker.state = 'waiting'
        worker.currentTaskTitle = undefined
        worker.updatedAt = Date.now()
      }
      session.workflowStartedAt = undefined
      session.liveWorkflowSteps = undefined
    }

    // Clear passive steeringNotes queue — steer is now a direct turn to Coordinator
    session.steeringNotes = []

    const priorMessages = [...session.messages]
    const userMsg: ChatMessage = {
      id: `msg_steer_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
      role: 'user',
      kind: 'text',
      content: effectiveContent,
      ...(input.imageAttachments?.length ? { imageAttachments: input.imageAttachments } : {}),
      ...(input.quote ? { quote: input.quote } : {}),
      timestamp: Date.now()
    }
    session.messages.push(userMsg)

    const targetMember = input.targetMemberId
      ? session.members.find((m) => m.id === input.targetMemberId)
      : undefined
    this.pushBoardMessage(session, {
      fromId: 'user',
      fromName: '作者',
      fromRole: 'user',
      toId: targetMember?.id ?? 'coordinator',
      toName: targetMember?.displayName ?? ROLE_DISPLAY_NAMES.coordinator,
      toRole: targetMember?.role ?? 'coordinator',
      kind: 'user-note',
      content: workingWorkers.length > 0
        ? `[作者插话接管] ${effectiveContent}（已暂停子成员，转交总管处理）`
        : `[作者直达总管] ${effectiveContent}`
    })
    this.persistAndEmit(session)

    if (workingCoord) {
      const key = this.controllerKey(session.id, workingCoord.id)
      const ctrl = this.activeControllers.get(key)
      if (ctrl) {
        this.steeringAbortKeys.add(key)
        ctrl.abort()
      }
      return session
    }

    const crewStatusNote = this.buildCrewStatusSnapshot(session)
    await this.executeCoordinatorResponse({
      session,
      userChatMsg: userMsg,
      priorMessages,
      crewStatusNote,
      webSearchEnabled: input.webSearchEnabled,
      skillPromptSnippet: input.skillPromptSnippet,
      onStreamEvent: input.onStreamEvent
    })
    return this.requireSession(session.id)
  }

  dispose(): void {
    for (const handle of this.timerHandles.values()) {
      clearTimeout(handle)
    }
    this.timerHandles.clear()
    this.timerStreamCallbacks.clear()
    this.steeringAbortKeys.clear()
    this.memberWakeupCounts.clear()
    this.sessionWakeupCounts.clear()
    for (const ctrl of this.activeControllers.values()) {
      ctrl.abort()
    }
    this.activeControllers.clear()
  }
}
