import React, { useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertCircle,
  Check,
  ChevronRight,
  Globe,
  PauseCircle,
  Pencil,
  RotateCcw,
  Search,
  Sparkles,
  Timer,
  Users,
  X
} from 'lucide-react'
import type {
  ChatToolLogItem,
  SwarmAgentTimerRecord,
  WorkflowStepRecord
} from '@shared/types'
import { formatCompactElapsed } from '@shared/format-duration'

export interface ChatProcessPanelProps {
  mode: 'live' | 'saved'
  steps: WorkflowStepRecord[]
  startedAt?: number | null
  elapsedMs?: number
  currentAction?: string
  stepStartedAt?: number | null
  thinkingText?: string
  toolLogs?: ChatToolLogItem[]
  activeTimers?: SwarmAgentTimerRecord[]
  defaultExpanded?: boolean
  isCrewWorkflow?: boolean
  onCancelTimer?: (timerId: string) => void
  onOpenCrewPanel?: () => void
  onStopAll?: () => void
}

function renderToolIcon(toolName: string) {
  const lower = (toolName || '').toLowerCase()
  if (/websearch|web_search|search_web/.test(lower)) {
    return <Search className="h-3 w-3 shrink-0 text-accent" />
  }
  if (/webfetch|web_fetch|fetch_webpage/.test(lower)) {
    return <Globe className="h-3 w-3 shrink-0 text-sky-500" />
  }
  if (/write|edit|patch|create|modify|propose_file_edit/.test(lower)) {
    return <Pencil className="h-3 w-3 shrink-0 text-emerald-500" />
  }
  return <Sparkles className="h-3 w-3 shrink-0 text-accent" />
}

function formatToolActionLabel(toolName: string, detail?: string): string {
  const lower = (toolName || '').toLowerCase()
  const suffix = detail ? ` · ${detail.slice(0, 42)}` : ''
  if (/websearch|web_search|search_web/.test(lower)) return `搜索相关资料${suffix}`
  if (/webfetch|web_fetch|fetch_webpage/.test(lower)) return `查阅网页资料${suffix}`
  if (/write|edit|patch|create|modify|propose_file_edit/.test(lower)) return `撰写/修订作品文档${suffix}`
  if (/read|list|glob|grep|view/.test(lower)) return `查阅作品设定${suffix}`
  return `${toolName}${suffix}`
}

const FourDotsSpinner: React.FC = () => (
  <svg
    viewBox="0 0 16 16"
    className="h-3.5 w-3.5 shrink-0 animate-spin text-accent"
    aria-hidden="true"
  >
    <circle cx="8" cy="2.6" r="1.45" fill="currentColor" opacity="0.95" />
    <circle cx="13.4" cy="8" r="1.45" fill="currentColor" opacity="0.7" />
    <circle cx="8" cy="13.4" r="1.45" fill="currentColor" opacity="0.45" />
    <circle cx="2.6" cy="8" r="1.45" fill="currentColor" opacity="0.25" />
  </svg>
)

function renderStepIcon(status: WorkflowStepRecord['status']) {
  switch (status) {
    case 'in_progress':
      return <FourDotsSpinner />
    case 'completed':
      return (
        <span className="inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-full bg-emerald-500/15 text-emerald-600 dark:text-emerald-300">
          <Check className="h-2.5 w-2.5 stroke-[2.5]" />
        </span>
      )
    case 'revise':
      return (
        <span className="inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-full bg-amber-500/15 text-amber-600 dark:text-amber-300">
          <RotateCcw className="h-2.5 w-2.5" />
        </span>
      )
    case 'failed':
      return (
        <span className="inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-full bg-danger/15 text-danger">
          <AlertCircle className="h-2.5 w-2.5" />
        </span>
      )
    case 'pending':
    default:
      return (
        <span
          aria-hidden="true"
          className="inline-block h-3 w-3 shrink-0 rounded-full border border-text-muted/50"
        />
      )
  }
}

export const ChatProcessPanel: React.FC<ChatProcessPanelProps> = React.memo(({
  mode,
  steps,
  startedAt,
  elapsedMs,
  currentAction,
  stepStartedAt,
  thinkingText,
  toolLogs,
  activeTimers,
  defaultExpanded,
  isCrewWorkflow,
  onCancelTimer,
  onOpenCrewPanel,
  onStopAll
}) => {
  const isLive = mode === 'live'
  const [expanded, setExpanded] = useState<boolean>(defaultExpanded ?? isLive)
  const [detailsOpen, setDetailsOpen] = useState<boolean>(false)
  const [now, setNow] = useState<number>(() => Date.now())
  const thinkingScrollRef = useRef<HTMLPreElement>(null)
  const userScrolledUpRef = useRef(false)

  useEffect(() => {
    if (!isLive) return
    setNow(Date.now())
    const timer = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return
      setNow(Date.now())
    }, 1000)
    return () => clearInterval(timer)
  }, [isLive])

  useEffect(() => {
    if (!isLive || !detailsOpen || userScrolledUpRef.current) return
    const el = thinkingScrollRef.current
    if (el) {
      el.scrollTop = el.scrollHeight
    }
  }, [thinkingText, isLive, detailsOpen])

  const totalMs = useMemo(() => {
    if (!isLive && typeof elapsedMs === 'number' && elapsedMs > 0) {
      return elapsedMs
    }
    if (startedAt && startedAt > 0) {
      return Math.max(now - startedAt, 1000)
    }
    return Math.max(elapsedMs ?? 1000, 1000)
  }, [isLive, elapsedMs, startedAt, now])

  const activeStep = useMemo(
    () => steps.find((s) => s.status === 'in_progress') ?? null,
    [steps]
  )

  const currentStepMs = useMemo(() => {
    const anchor = activeStep?.startedAt ?? stepStartedAt ?? startedAt
    if (isLive && anchor && anchor > 0) {
      return Math.max(now - anchor, 1000)
    }
    if (!isLive && activeStep?.durationMs) {
      return activeStep.durationMs
    }
    return totalMs
  }, [isLive, activeStep, stepStartedAt, startedAt, now, totalMs])

  const hasInnerDetails = Boolean(
    (thinkingText && thinkingText.trim().length > 0) || (toolLogs && toolLogs.length > 0)
  )

  const bottomActionLabel = useMemo(() => {
    if (currentAction?.trim()) return currentAction.trim()
    if (activeStep?.title) return activeStep.title
    const runningTool = (toolLogs ?? []).find((t) => t.status === 'running')
    if (runningTool) return formatToolActionLabel(runningTool.toolName, runningTool.detail)
    if (isLive) return thinkingText ? '正在思考推理…' : '正在处理…'
    if (toolLogs?.length && thinkingText?.trim()) {
      return `查看内部思考与 ${toolLogs.length} 步工具记录`
    }
    if (toolLogs?.length) return `查看 ${toolLogs.length} 步工具调用详情`
    if (thinkingText?.trim()) return '查看内部思考过程'
    return `共完成 ${steps.length} 个步骤`
  }, [currentAction, activeStep, toolLogs, isLive, thinkingText, steps.length])

  const displaySteps: WorkflowStepRecord[] = useMemo(() => {
    if (steps.length > 0) return steps
    if (isLive) {
      return [
        {
          id: 'live_default_step',
          title: currentAction?.trim() || '正在思考与分析',
          status: 'in_progress',
          startedAt: startedAt ?? now
        }
      ]
    }
    return []
  }, [steps, isLive, currentAction, startedAt, now])

  return (
    <div data-testid={`process-panel-${mode}`} className="mb-2 space-y-1.5 text-xs">
      {/* 1. Minimalist Collapsible Top Header: `已处理 Xs >` */}
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          data-testid="process-header-toggle"
          onClick={() => setExpanded((v) => !v)}
          className="inline-flex items-center gap-1 rounded-md px-1 py-0.5 text-xs font-medium text-text-muted transition hover:bg-surface hover:text-text-primary"
        >
          {isLive && <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-accent" />}
          <span>已处理 {formatCompactElapsed(totalMs)}</span>
          <ChevronRight
            className={`h-3.5 w-3.5 transition-transform duration-150 ${expanded ? 'rotate-90' : ''}`}
          />
        </button>

        {isCrewWorkflow && (
          <div className="flex items-center gap-1.5">
            {onOpenCrewPanel && (
              <button
                type="button"
                data-testid="crew-open-panel-btn"
                onClick={onOpenCrewPanel}
                className="inline-flex items-center gap-1 rounded-lg border border-border/80 bg-surface px-2 py-0.5 text-[0.72rem] font-medium text-text-secondary transition hover:border-accent/50 hover:text-accent"
              >
                <Users className="h-3 w-3 text-accent" />
                <span>创作组成员</span>
              </button>
            )}
            {onStopAll && (
              <button
                type="button"
                data-testid="crew-stop-all-btn"
                onClick={onStopAll}
                className="inline-flex items-center gap-1 rounded-lg border border-danger/35 bg-danger-soft/50 px-2 py-0.5 text-[0.72rem] font-medium text-danger transition hover:bg-danger hover:text-white"
              >
                <PauseCircle className="h-3 w-3" />
                <span>暂停</span>
              </button>
            )}
          </div>
        )}
      </div>

      {/* 2. Middle Rounded Steps Card */}
      {expanded && (
        <>
          {displaySteps.length > 0 && (
            <div
              data-testid="process-steps-card"
              className="rounded-xl border border-border/80 bg-surface/75 px-3 py-2"
            >
              <div className="space-y-1.5">
                {displaySteps.map((step) => (
                  <div
                    key={step.id}
                    data-testid={`process-step-${step.status}`}
                    className="flex items-center justify-between gap-2 text-xs leading-snug"
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      {renderStepIcon(step.status)}
                      <span
                        className={`truncate ${
                          step.status === 'in_progress'
                            ? 'font-medium text-text-primary'
                            : step.status === 'revise'
                              ? 'font-medium text-amber-700 dark:text-amber-300'
                              : step.status === 'failed'
                                ? 'text-danger'
                                : step.status === 'completed'
                                  ? 'text-text-secondary'
                                  : 'text-text-muted'
                        }`}
                        title={step.detail ? `${step.title} — ${step.detail}` : step.title}
                      >
                        {step.title}
                      </span>
                      {step.status === 'revise' && (
                        <span className="shrink-0 rounded bg-amber-500/15 px-1 py-0.5 text-[0.65rem] font-medium text-amber-700 dark:text-amber-300">
                          打回修改
                        </span>
                      )}
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5 text-[0.72rem] text-text-muted">
                      {step.ownerName && <span className="hidden sm:inline">{step.ownerName}</span>}
                      {step.status === 'in_progress' && step.startedAt ? (
                        <span className="tabular-nums text-accent">
                          {formatCompactElapsed(Math.max(now - step.startedAt, 1000))}
                        </span>
                      ) : step.durationMs ? (
                        <span className="tabular-nums">{formatCompactElapsed(step.durationMs)}</span>
                      ) : null}
                    </div>
                  </div>
                ))}
              </div>

              {activeTimers && activeTimers.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-1.5 border-t border-border/60 pt-1.5">
                  {activeTimers.map((t) => {
                    const remainMs = Math.max(0, t.fireAt - now)
                    return (
                      <span
                        key={t.id}
                        data-testid={`process-timer-pill-${t.id}`}
                        className="inline-flex items-center gap-1 rounded-lg border border-accent/35 bg-accent-soft/50 px-2 py-0.5 text-[0.72rem] text-accent"
                      >
                        <Timer className="h-3 w-3 shrink-0" />
                        <span className="max-w-[200px] truncate">
                          {t.memberName} · {t.reason} · {formatCompactElapsed(remainMs, true)}
                        </span>
                        {onCancelTimer && (
                          <button
                            type="button"
                            title="取消该定时唤醒"
                            onClick={() => onCancelTimer(t.id)}
                            className="ml-0.5 rounded p-0.5 hover:bg-surface hover:text-danger"
                          >
                            <X className="h-2.5 w-2.5" />
                          </button>
                        )}
                      </span>
                    )
                  })}
                </div>
              )}
            </div>
          )}

          {/* 3. Single-line Bottom Action + Step Elapsed Ticker `<action>  <stepElapsed>s >` */}
          <button
            type="button"
            data-testid="process-current-action-row"
            disabled={!hasInnerDetails}
            onClick={() => {
              if (hasInnerDetails) setDetailsOpen((v) => !v)
            }}
            className={`flex w-full items-center justify-between gap-2 rounded-lg px-1.5 py-0.5 text-left text-xs transition ${
              hasInnerDetails
                ? 'cursor-pointer text-text-secondary hover:bg-surface hover:text-text-primary'
                : 'cursor-default text-text-muted'
            }`}
          >
            <span
              data-testid={isLive ? 'codex-shimmer-status' : undefined}
              className={`min-w-0 truncate ${isLive ? 'codex-shimmer-text font-medium' : ''}`}
            >
              {bottomActionLabel}
            </span>
            <span className="inline-flex shrink-0 items-center gap-1 tabular-nums text-text-muted">
              {isLive && <span>{formatCompactElapsed(currentStepMs)}</span>}
              {hasInnerDetails && (
                <ChevronRight
                  className={`h-3.5 w-3.5 transition-transform duration-150 ${detailsOpen ? 'rotate-90' : ''}`}
                />
              )}
            </span>
          </button>

          {/* Optional Inner Details Drawer (Thinking + Tool Arguments) */}
          {detailsOpen && hasInnerDetails && (
            <div
              data-testid="process-details-drawer"
              className="space-y-2 rounded-xl border border-border/70 bg-surface/90 p-2.5 text-xs text-text-secondary"
            >
              {toolLogs && toolLogs.length > 0 && (
                <div className="space-y-1">
                  {toolLogs.map((log, idx) => (
                    <div
                      key={log.id || `${log.toolName}_${idx}`}
                      className="flex items-center justify-between gap-2 rounded-lg border border-border/60 bg-surface-raised/80 px-2 py-1"
                    >
                      <span className="inline-flex min-w-0 items-center gap-1.5">
                        {renderToolIcon(log.toolName)}
                        <span className="truncate font-medium text-text-primary">
                          {formatToolActionLabel(log.toolName, log.detail)}
                        </span>
                      </span>
                      <span
                        className={`shrink-0 text-[0.7rem] ${
                          log.status === 'error'
                            ? 'text-danger'
                            : log.status === 'running'
                              ? 'text-accent'
                              : 'text-emerald-600 dark:text-emerald-300'
                        }`}
                      >
                        {log.status === 'error' ? '失败' : log.status === 'running' ? '进行中' : '完成'}
                      </span>
                    </div>
                  ))}
                </div>
              )}

              {thinkingText && thinkingText.trim().length > 0 && (
                <pre
                  ref={thinkingScrollRef}
                  onScroll={(e) => {
                    const el = e.currentTarget
                    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 20
                    userScrolledUpRef.current = !nearBottom
                  }}
                  className="max-h-48 select-text cursor-text overflow-y-auto whitespace-pre-wrap font-sans text-xs leading-relaxed text-text-secondary"
                >
                  {thinkingText}
                </pre>
              )}
            </div>
          )}
        </>
      )}
    </div>
  )
})
ChatProcessPanel.displayName = 'ChatProcessPanel'
