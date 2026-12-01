import type {
  AgentSelection,
  ChatImageAttachment,
  ChatToolLogItem,
  PermissionMode,
  ReasoningLevel,
  StreamChunkEvent
} from '@shared/types'

export interface AgentExecutionRequest {
  requestId: string
  selection: AgentSelection
  systemPrompt: string
  userPrompt: string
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
  fullText: string
  thinkingText: string
  sessionId?: string
  toolLogs?: ChatToolLogItem[]
  durationMs?: number
}

export interface AgentRunner {
  execute(req: AgentExecutionRequest): Promise<AgentExecutionResult>
}
