import type {
  AgentSelection,
  ChatImageAttachment,
  ChatToolLogItem,
  PermissionMode,
  ReasoningLevel,
  StreamChunkEvent
} from '@shared/types'

export interface AgentHistoryMessage {
  role: 'user' | 'assistant'
  content: string
}

export interface AgentExecutionRequest {
  requestId: string
  selection: AgentSelection
  systemPrompt: string
  userPrompt: string
  /** Structured append-only prior turns for API multi-turn messages[] and cache breakpoints. */
  historyMessages?: AgentHistoryMessage[]
  /** Current turn prompt only (plus trailing dynamic notes), used with historyMessages or native CLI resume. */
  deltaUserPrompt?: string
  /** True when resuming an active native CLI session (sessionId) to avoid re-sending prior history/system prefix. */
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
  onEvent: (ev: StreamChunkEvent) => void
}

export interface AgentExecutionResult {
  finishReason?: string
  fullText: string
  thinkingText: string
  sessionId?: string
  toolLogs?: ChatToolLogItem[]
  durationMs?: number
}

export interface AgentRunner {
  execute(req: AgentExecutionRequest): Promise<AgentExecutionResult>
}
