import React, { useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useContainerWidth } from '../../hooks/useContainerWidth'
import {
  AlertCircle,
  AtSign,
  CheckCircle2,
  Clock,
  Cpu,
  ListChecks,
  MessageSquare,
  PauseCircle,
  PlayCircle,
  RotateCcw,
  Send,
  Sparkles,
  Users,
  X
} from 'lucide-react'
import type {
  AgentSelection,
  AgentSessionRecord,
  SwarmBoardMessage,
  SwarmMemberRecord,
  SwarmMemberRole,
  SwarmTaskNode
} from '@shared/types'
import { stripAgentMarkupForDisplay } from '@shared/agent-markup-filter'
import { formatModelDisplayName } from '@shared/model-families'
import { useStudioStore } from '../../store/useStudioStore'
import { useI18n } from '../../i18n'
import { PaperDollAvatar, type PaperDollRole } from './PaperDollAvatar'
import { CreationRoomSvg } from './CreationRoomSvg'
import { AgentSelectorBar } from '../ui/AgentSelectorBar'

interface CrewSwarmPanelProps {
  session: AgentSessionRecord | null
  onSendToMember: (memberId: string, message: string) => Promise<void> | void
  onSwitchMemberModel: (memberId: string, selection: AgentSelection) => Promise<void> | void
  onInterruptMember: (memberId: string) => Promise<void> | void
  onResumePausedWorkflow?: () => Promise<void> | void
  onRetryFailedMember?: (memberId: string) => Promise<void> | void
}

const ROLE_LABELS: Record<SwarmMemberRole, string> = {
  coordinator: '总管',
  writer: '作者',
  reviewer1: '审查1',
  reviewer2: '审查2',
  'world-architect': '世界观工程师',
  'outline-architect': '大纲工程师'
}

const BOARD_ROLE_LABELS: Record<SwarmMemberRole | 'monitor', string> = {
  ...ROLE_LABELS,
  monitor: '监察哨'
}

const ROLE_COLORS: Record<SwarmMemberRole, string> = {
  coordinator: 'bg-accent-soft text-accent border-accent/30',
  writer: 'bg-sky-500/12 text-sky-600 dark:text-sky-300 border-sky-500/30',
  reviewer1: 'bg-emerald-500/12 text-emerald-600 dark:text-emerald-300 border-emerald-500/30',
  reviewer2: 'bg-amber-500/12 text-amber-600 dark:text-amber-300 border-amber-500/30',
  'world-architect': 'bg-violet-500/12 text-violet-600 dark:text-violet-300 border-violet-500/30',
  'outline-architect': 'bg-cyan-500/12 text-cyan-600 dark:text-cyan-300 border-cyan-500/30'
}

function getStateMeta(state: SwarmMemberRecord['state']): {
  label: string
  dotClass: string
  pillClass: string
} {
  switch (state) {
    case 'working':
      return {
        label: '工作中',
        dotClass: 'bg-accent animate-pulse',
        pillClass: 'bg-accent-soft text-accent'
      }
    case 'waiting':
      return {
        label: '待命休眠',
        dotClass: 'bg-success',
        pillClass: 'bg-success-soft/80 text-success'
      }
    case 'error':
      return {
        label: '异常',
        dotClass: 'bg-danger',
        pillClass: 'bg-danger-soft text-danger'
      }
    case 'killed':
    case 'stopped':
    default:
      return {
        label: '已停',
        dotClass: 'bg-text-muted',
        pillClass: 'bg-surface text-text-muted'
      }
  }
}

function getTaskStatusMeta(status: SwarmTaskNode['status']): {
  label: string
  className: string
} {
  switch (status) {
    case 'in_progress':
      return { label: '进行中', className: 'bg-accent-soft text-accent' }
    case 'revise':
      return { label: '待返工', className: 'bg-amber-500/15 text-amber-700 dark:text-amber-300' }
    case 'completed':
      return { label: '已完成', className: 'bg-success-soft text-success' }
    case 'blocked':
      return { label: '等待前置', className: 'bg-surface text-text-muted' }
    case 'pending':
    default:
      return { label: '待开始', className: 'bg-surface text-text-secondary' }
  }
}

function getBoardKindBadge(kind: SwarmBoardMessage['kind']): {
  label: string
  arrow: string
  className: string
} {
  switch (kind) {
    case 'review-pass':
      return { label: '审查通过', arrow: '→', className: 'bg-success-soft text-success' }
    case 'review-revise':
      return {
        label: '打回修改',
        arrow: '↩',
        className: 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
      }
    case 'draft':
      return { label: '交稿', arrow: '→', className: 'bg-sky-500/15 text-sky-600 dark:text-sky-300' }
    case 'dispatch':
    case 'brief':
      return { label: '派发', arrow: '→', className: 'bg-accent-soft text-accent' }
    case 'user-note':
      return { label: '作者插话', arrow: '→', className: 'bg-violet-500/15 text-violet-600 dark:text-violet-300' }
    case 'question':
      return { label: '请示', arrow: '→', className: 'bg-warning-soft text-warning' }
    default:
      return { label: '协作', arrow: '→', className: 'bg-surface text-text-muted' }
  }
}

export const CrewSwarmPanel: React.FC<CrewSwarmPanelProps> = React.memo(({
  session,
  onSendToMember,
  onSwitchMemberModel,
  onInterruptMember,
  onResumePausedWorkflow,
  onRetryFailedMember
}) => {
  const localAgents = useStudioStore((s) => s.localAgents)
  const panelRef = useRef<HTMLElement>(null)
  const panelWidth = useContainerWidth(panelRef)
  const isTwoCol = panelWidth >= 520
  const isNarrow = panelWidth > 0 && panelWidth < 370
  const [modelPopoverMemberId, setModelPopoverMemberId] = useState<string | null>(null)
  const [inspectMemberId, setInspectMemberId] = useState<string | null>(null)
  const [targetMemberId, setTargetMemberId] = useState<string>('coordinator')
  const [mentionDraft, setMentionDraft] = useState('')
  const [drawerReply, setDrawerReply] = useState('')
  const [sending, setSending] = useState(false)

  const members = session?.members ?? []
  const tasks = session?.tasks ?? []
  const boardMessages = session?.boardMessages ?? []

  const workingCount = useMemo(
    () => members.filter((m) => m.state === 'working').length,
    [members]
  )
  const readyCount = useMemo(
    () => members.filter((m) => m.state === 'waiting').length,
    [members]
  )

  const inspectedMember = useMemo(
    () => members.find((m) => m.id === inspectMemberId) ?? null,
    [members, inspectMemberId]
  )

  const effectiveTargetId = useMemo(() => {
    if (members.some((m) => m.id === targetMemberId)) return targetMemberId
    return members[0]?.id ?? 'coordinator'
  }, [members, targetMemberId])

  const handleSendMention = async () => {
    const trimmed = mentionDraft.trim()
    if (!trimmed || !session || sending) return
    setSending(true)
    try {
      await onSendToMember(effectiveTargetId, trimmed)
      setMentionDraft('')
    } finally {
      setSending(false)
    }
  }

  const handleSendDrawerReply = async () => {
    const trimmed = drawerReply.trim()
    if (!trimmed || !inspectedMember || sending) return
    setSending(true)
    try {
      await onSendToMember(inspectedMember.id, trimmed)
      setDrawerReply('')
    } finally {
      setSending(false)
    }
  }

  const { t } = useI18n()
  const [showRoom, setShowRoom] = useState(true)

  return (
    <section
      ref={panelRef}
      data-testid="crew-swarm-panel"
      data-narrow={isNarrow ? 'true' : 'false'}
      className="flex h-full min-w-0 flex-col overflow-hidden bg-surface/85"
    >
      {/* Header: Team Readiness + Quick @Mention Pills */}
      <div className="shrink-0 border-b border-border/70 px-3 py-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-accent-soft text-accent">
              <Users className="h-3.5 w-3.5" />
            </span>
            <div className="min-w-0 flex-1">
              <div className="truncate text-xs font-semibold text-text-primary">{t('home.tab.crew')}</div>
              <div className="truncate text-[0.75rem] text-text-muted">
                {members.length === 0
                  ? '等待初始化创作班底'
                  : workingCount > 0
                    ? `${workingCount} 位协作中 · ${readyCount} 位待命`
                    : `${members.length} 位成员待命，随时响应`}
              </div>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {workingCount > 0 && (
              <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full bg-accent-soft px-2 py-0.5 text-[0.72rem] font-semibold text-accent">
                <Sparkles className="h-3 w-3 shrink-0 animate-pulse" />
                协作中
              </span>
            )}
            <button
              type="button"
              onClick={() => setShowRoom((v) => !v)}
              className="shrink-0 whitespace-nowrap rounded-lg border border-border bg-surface-raised px-2 py-0.5 text-[0.72rem] font-medium text-text-secondary hover:border-accent/50 hover:text-accent"
            >
              {showRoom ? t('crew.roomToggleHide') : t('crew.roomToggleShow')}
            </button>
          </div>
        </div>

        {/* Quick @member helper */}
        {members.length > 0 && (
          <div className="mt-2 flex flex-wrap items-center gap-1">
            <span className="inline-flex shrink-0 items-center gap-0.5 whitespace-nowrap text-[0.72rem] text-text-muted">
              <AtSign className="h-3 w-3 shrink-0" />
              直达：
            </span>
            {members.map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => setTargetMemberId(m.id)}
                className={`shrink-0 whitespace-nowrap rounded-md border px-1.5 py-0.5 text-[0.72rem] font-medium transition ${
                  effectiveTargetId === m.id
                    ? 'border-accent bg-accent text-on-accent'
                    : 'border-border bg-surface-raised text-text-secondary hover:border-accent/40 hover:text-accent'
                }`}
              >
                @{m.displayName || ROLE_LABELS[m.role]}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Main Scrollable Body: Pixel Studio Room + Member Cards + Task DAG + Board Feed */}
      <div
        data-testid="crew-panel-scroll-body"
        className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden"
      >
        {showRoom && (
          <div className="border-b border-border/70 px-3 pt-2.5 pb-2">
            <CreationRoomSvg
              sessionId={session?.id}
              members={members}
              boardMessages={boardMessages}
              selectedMemberId={inspectMemberId}
              onSelectMember={(memberId) => setInspectMemberId(memberId)}
            />
          </div>
        )}

        {/* Top Section: Modular Paper-Doll Member Cards */}
        <div className="border-b border-border/70 p-2.5">
          {members.length === 0 ? (
            <div className="rounded-xl border border-dashed border-border p-4 text-center text-xs text-text-muted">
              在左侧发送创作想法后，总管、作者与审查成员将在此列队就位。
            </div>
          ) : (
            <div className={`grid gap-2 ${isTwoCol ? 'grid-cols-2' : 'grid-cols-1'}`}>
              {members.map((member) => {
                const stateMeta = getStateMeta(member.state)
                const roleLabel = member.displayName || ROLE_LABELS[member.role] || member.role
                const isEditingModel = modelPopoverMemberId === member.id

                return (
                  <div
                    key={member.id}
                    onClick={() => setInspectMemberId(member.id)}
                    className={`group relative flex min-w-0 cursor-pointer flex-col rounded-xl border p-2.5 transition ${
                      member.state === 'working'
                        ? 'active-work-card'
                        : 'border-border bg-surface-raised/90 hover:border-accent/45'
                    }`}
                  >
                    <div className="flex min-w-0 items-start gap-2">
                      {/* Randomized Modular SVG Paper-Doll Avatar */}
                      <div className="relative h-9 w-9 shrink-0">
                        <PaperDollAvatar
                          role={member.role}
                          memberId={member.id}
                          avatarId={member.avatarId}
                          state={member.state}
                          size={36}
                        />
                        <span
                          className={`absolute right-0 bottom-0 h-2.5 w-2.5 rounded-full ring-2 ring-surface-raised ${stateMeta.dotClass}`}
                        />
                      </div>

                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-1">
                          <span className="min-w-0 truncate text-xs font-semibold text-text-primary">
                            {roleLabel}
                          </span>
                          <span
                            className={`shrink-0 whitespace-nowrap rounded-full px-1.5 py-0.5 text-[0.72rem] font-semibold ${stateMeta.pillClass}`}
                          >
                            {stateMeta.label}
                          </span>
                        </div>

                        <div className="mt-1 flex min-w-0 items-center gap-1.5">
                          <span
                            className={`inline-flex min-w-0 max-w-full flex-1 items-center gap-1 truncate rounded-md border px-1.5 py-[1px] text-[0.72rem] ${ROLE_COLORS[member.role]}`}
                            title={`${member.selection.backendId} / ${member.selection.model}`}
                          >
                            <Cpu className="h-2.5 w-2.5 shrink-0" />
                            <span className="truncate">
                              {member.selection.model
                                ? formatModelDisplayName(
                                    member.selection.model,
                                    localAgents.find((a) => a.id === member.selection.backendId)?.modelLabels
                                  )
                                : member.selection.backendId || '跟随主控'}
                            </span>
                          </span>
                          {member.roundCount > 0 && (
                            <span className="shrink-0 whitespace-nowrap text-[0.7rem] text-text-muted">
                              第 {member.roundCount} 轮
                            </span>
                          )}
                        </div>
                      </div>
                    </div>

                    {member.currentTaskTitle && (
                      <div className="mt-1.5 truncate rounded-lg bg-surface px-2 py-1 text-[0.72rem] text-text-secondary">
                        当前：{member.currentTaskTitle}
                      </div>
                    )}

                    {member.state === 'error' && member.lastError && (
                      <div
                        title={member.lastError}
                        className="mt-1.5 line-clamp-2 rounded-lg border border-danger/30 bg-danger-soft/60 px-2 py-1 text-[0.7rem] leading-snug text-danger"
                      >
                        异常：{member.lastError}
                      </div>
                    )}

                    {(session?.activeTimers ?? []).some((t) => t.memberId === member.id) && (
                      <div className="mt-1 flex flex-wrap gap-1">
                        {(session?.activeTimers ?? [])
                          .filter((t) => t.memberId === member.id)
                          .map((t) => (
                            <span
                              key={t.id}
                              className="inline-flex max-w-full items-center gap-1 rounded-md border border-accent/30 bg-accent-soft/50 px-1.5 py-0.5 text-[0.68rem] text-accent"
                            >
                              <Clock className="h-2.5 w-2.5 shrink-0" />
                              <span className="truncate">{t.reason}</span>
                            </span>
                          ))}
                      </div>
                    )}

                    {/* Inline Action Row */}
                    <div
                      className="mt-2 flex flex-wrap items-center justify-between gap-1 border-t border-border/50 pt-1.5"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <button
                        type="button"
                        onClick={() =>
                          setModelPopoverMemberId(isEditingModel ? null : member.id)
                        }
                        className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-border bg-surface px-2 py-0.5 text-[0.72rem] font-medium text-text-secondary hover:border-accent/50 hover:text-accent"
                      >
                        <Cpu className="h-2.5 w-2.5 shrink-0" />
                        换模型
                      </button>

                      <div className="flex shrink-0 flex-wrap items-center gap-1">
                        <button
                          type="button"
                          onClick={() => setInspectMemberId(member.id)}
                          className="inline-flex shrink-0 items-center gap-0.5 whitespace-nowrap rounded-lg px-1.5 py-0.5 text-[0.72rem] text-text-muted hover:bg-surface hover:text-accent"
                        >
                          <MessageSquare className="h-2.5 w-2.5 shrink-0" />
                          记录
                        </button>
                        {member.state === 'working' && (
                          <button
                            type="button"
                            title="暂停/中断当前成员"
                            onClick={() => void onInterruptMember(member.id)}
                            className="inline-flex shrink-0 items-center gap-0.5 whitespace-nowrap rounded-lg bg-danger-soft px-1.5 py-0.5 text-[0.72rem] font-medium text-danger hover:bg-danger hover:text-white"
                          >
                            <PauseCircle className="h-2.5 w-2.5 shrink-0" />
                            暂停
                          </button>
                        )}
                        {member.state === 'stopped' &&
                          session?.pausedWorkflow?.status === 'paused' &&
                          onResumePausedWorkflow && (
                            <button
                              type="button"
                              data-testid="crew-member-resume-btn"
                              title="唤醒并继续之前暂停的工作流"
                              onClick={() => void onResumePausedWorkflow()}
                              className="inline-flex shrink-0 items-center gap-0.5 whitespace-nowrap rounded-lg bg-accent-soft px-1.5 py-0.5 text-[0.72rem] font-medium text-accent hover:bg-accent hover:text-white"
                            >
                              <PlayCircle className="h-2.5 w-2.5 shrink-0" />
                              继续
                            </button>
                          )}
                        {member.state === 'error' &&
                          onRetryFailedMember &&
                          (session?.messages ?? []).some(
                            (m) =>
                              m.recoveryCard?.status === 'pending' &&
                              (m.recoveryCard.failedMemberId === member.id ||
                                m.recoveryCard.failedMemberRole === member.role)
                          ) && (
                            <button
                              type="button"
                              data-testid="crew-member-retry-btn"
                              title="从断点重试当前环节"
                              onClick={() => void onRetryFailedMember(member.id)}
                              className="inline-flex shrink-0 items-center gap-0.5 whitespace-nowrap rounded-lg bg-amber-500/15 px-1.5 py-0.5 text-[0.72rem] font-medium text-amber-700 hover:bg-amber-500 hover:text-white dark:text-amber-200"
                            >
                              <RotateCcw className="h-2.5 w-2.5 shrink-0" />
                              重试
                            </button>
                          )}
                      </div>
                    </div>

                    {/* Inline Switch Model Popover */}
                    {isEditingModel && (
                      <div
                        className="mt-2 min-w-0 overflow-hidden rounded-xl border border-accent/40 bg-surface p-2 shadow-lg"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <div className="mb-1.5 flex items-center justify-between gap-1 text-[0.72rem] font-semibold text-text-primary">
                          <span className="min-w-0 truncate">切换「{roleLabel}」模型</span>
                          <button
                            type="button"
                            onClick={() => setModelPopoverMemberId(null)}
                            className="shrink-0 text-text-muted hover:text-text-primary"
                          >
                            <X className="h-3 w-3" />
                          </button>
                        </div>
                        <div className="min-w-0 max-w-full">
                          <AgentSelectorBar
                            value={member.selection}
                            compact
                            onlyReady
                            onChange={(nextSel) => {
                              void onSwitchMemberModel(member.id, nextSel)
                              setModelPopoverMemberId(null)
                            }}
                          />
                        </div>
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          )}
        </div>

        {/* Middle Section: Compact Task DAG Progress */}
        {tasks.length > 0 && (
          <div className="border-b border-border/70 bg-surface-raised/45 px-2.5 py-2">
            <div className="mb-1.5 flex items-center justify-between text-xs font-semibold text-text-secondary">
              <span className="inline-flex items-center gap-1">
                <ListChecks className="h-3.5 w-3.5 shrink-0 text-accent" />
                创作分工进度（{tasks.filter((t) => t.status === 'completed').length}/{tasks.length}）
              </span>
            </div>
            <div className="space-y-1">
              {tasks.map((task) => {
                const st = getTaskStatusMeta(task.status)
                return (
                  <div
                    key={task.id}
                    className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 rounded-lg border border-border/60 bg-surface px-2 py-1.5 text-xs"
                  >
                    <div className="flex min-w-0 flex-1 items-center gap-1.5">
                      {task.status === 'completed' ? (
                        <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-success" />
                      ) : task.status === 'revise' ? (
                        <RotateCcw className="h-3.5 w-3.5 shrink-0 text-amber-500" />
                      ) : task.status === 'blocked' ? (
                        <AlertCircle className="h-3.5 w-3.5 shrink-0 text-text-muted" />
                      ) : (
                        <Clock className="h-3.5 w-3.5 shrink-0 text-accent" />
                      )}
                      <span className="min-w-0 truncate font-medium text-text-primary" title={task.title}>
                        {task.title}
                      </span>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      <span className="max-w-[76px] truncate text-[0.72rem] text-text-muted">
                        {task.ownerName || ROLE_LABELS[task.ownerRole]}
                      </span>
                      {task.revisionCount > 0 && (
                        <span className="whitespace-nowrap rounded bg-amber-500/12 px-1 text-[0.7rem] text-amber-600 dark:text-amber-300">
                          返工×{task.revisionCount}
                        </span>
                      )}
                      <span className={`whitespace-nowrap rounded-full px-1.5 py-0.5 text-[0.7rem] font-semibold ${st.className}`}>
                        {st.label}
                      </span>
                    </div>
                  </div>
                )
              })}
            </div>
          </div>
        )}

        {/* Bottom Section: INS-Group Chronological Board Messages */}
        <div>
          <div className="flex items-center justify-between px-3 pt-2 pb-1 text-xs font-semibold text-text-secondary">
            <span>成员协作动态</span>
            <span className="text-[0.72rem] font-normal text-text-muted">
              {boardMessages.length} 条记录
            </span>
          </div>

          <div className="space-y-2 px-2.5 pb-3 text-xs">
            {boardMessages.length === 0 ? (
              <div className="flex min-h-[110px] flex-col items-center justify-center rounded-xl border border-dashed border-border p-4 text-center text-text-muted">
                <MessageSquare className="mb-1.5 h-5 w-5 opacity-45" />
                <span>总管派单、作者交稿与审查打回记录将在此实时播报。</span>
              </div>
            ) : (
              boardMessages.map((msg) => {
                const badge = getBoardKindBadge(msg.kind)
                const fromLabel =
                  msg.fromName ||
                  (msg.fromRole === 'user' ? '你' : BOARD_ROLE_LABELS[msg.fromRole] || msg.fromRole)
                const toLabel =
                  msg.toName ||
                  (msg.toRole === 'all'
                    ? '全体成员'
                    : msg.toRole === 'user'
                      ? '你'
                      : BOARD_ROLE_LABELS[msg.toRole] || msg.toRole)

                return (
                  <div
                    key={msg.id}
                    className="min-w-0 rounded-xl border border-border/80 bg-surface-raised/90 p-2.5 shadow-xs"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-x-1.5 gap-y-1">
                      <div className="flex min-w-0 flex-1 items-center gap-1.5">
                        {msg.fromRole !== 'user' && (
                          <PaperDollAvatar
                            role={msg.fromRole as PaperDollRole}
                            memberId={msg.fromId}
                            avatarId={msg.fromAvatarId}
                            size={22}
                          />
                        )}
                        <span className="min-w-0 truncate font-semibold text-text-primary">
                          {fromLabel} <span className="text-accent">{badge.arrow}</span> {toLabel}
                        </span>
                      </div>
                      <div className="flex shrink-0 items-center gap-1">
                        <span
                          className={`whitespace-nowrap rounded-full px-1.5 py-0.5 text-[0.7rem] font-semibold ${badge.className}`}
                        >
                          {badge.label}
                        </span>
                        <span className="whitespace-nowrap text-[0.7rem] text-text-muted">
                          {new Date(msg.timestamp).toLocaleTimeString([], {
                            hour: '2-digit',
                            minute: '2-digit'
                          })}
                        </span>
                      </div>
                    </div>
                    <p className="mt-1.5 select-text cursor-text whitespace-pre-wrap break-words leading-relaxed text-text-secondary">
                      {stripAgentMarkupForDisplay(msg.content)}
                    </p>
                  </div>
                )
              })
            )}
          </div>
        </div>
      </div>

      {/* Direct @Member Guidance Input Bar (Fixed at Bottom) */}
      <div className="shrink-0 border-t border-border/70 bg-surface-raised/90 p-2">
        <div className={`flex gap-1.5 ${isNarrow ? 'flex-col' : 'items-center'}`}>
          <select
            aria-label="选择要插话指导的成员"
            value={effectiveTargetId}
            onChange={(e) => setTargetMemberId(e.target.value)}
            className={`h-8 rounded-lg border border-border bg-surface px-2 text-xs font-medium text-accent outline-none focus:border-accent ${
              isNarrow ? 'w-full' : 'max-w-[108px] shrink-0'
            }`}
          >
            {members.length === 0 ? (
              <option value="coordinator">@总管</option>
            ) : (
              members.map((m) => (
                <option key={m.id} value={m.id}>
                  @{m.displayName || ROLE_LABELS[m.role]}
                </option>
              ))
            )}
          </select>
          <div className="flex min-w-0 flex-1 items-center gap-1.5">
            <input
              type="text"
              value={mentionDraft}
              onChange={(e) => setMentionDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.keyCode === 229) return
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault()
                  void handleSendMention()
                }
              }}
              placeholder="向指定成员下达补充指导..."
              className="h-8 min-w-0 flex-1 rounded-lg border border-border bg-surface px-2.5 text-xs text-text-primary outline-none focus:border-accent"
            />
            <button
              type="button"
              disabled={!mentionDraft.trim() || sending || !session}
              onClick={() => void handleSendMention()}
              className="inline-flex h-8 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg bg-accent px-2.5 text-xs font-medium text-on-accent hover:bg-accent-hover disabled:opacity-45"
            >
              <Send className="h-3 w-3 shrink-0" />
              发送
            </button>
          </div>
        </div>
      </div>

      {/* Independent Member Transcript Drawer */}
      {inspectedMember &&
        createPortal(
          <div
            onClick={() => setInspectMemberId(null)}
            className="no-drag fixed inset-0 z-[75] flex justify-end bg-black/40 backdrop-blur-xs"
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="flex h-full w-full max-w-lg flex-col border-l border-border bg-surface shadow-2xl"
            >
              <div className="flex items-center justify-between border-b border-border px-4 py-3">
                <div className="flex items-center gap-2.5">
                  <PaperDollAvatar
                    role={inspectedMember.role}
                    memberId={inspectedMember.id}
                    avatarId={inspectedMember.avatarId}
                    state={inspectedMember.state}
                    size={40}
                  />
                  <div>
                    <div className="flex items-center gap-2 text-sm font-semibold text-text-primary">
                      <span>
                        {inspectedMember.displayName || ROLE_LABELS[inspectedMember.role]}
                      </span>
                      <span
                        className={`rounded-full px-2 py-0.5 text-[0.75rem] font-semibold ${
                          getStateMeta(inspectedMember.state).pillClass
                        }`}
                      >
                        {getStateMeta(inspectedMember.state).label}
                      </span>
                    </div>
                    <div className="text-xs text-text-muted">
                      模型：
                      {inspectedMember.selection.model
                        ? formatModelDisplayName(
                            inspectedMember.selection.model,
                            localAgents.find((a) => a.id === inspectedMember.selection.backendId)?.modelLabels
                          )
                        : inspectedMember.selection.backendId}{' '}
                      · 累计 {inspectedMember.roundCount} 轮对话
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setInspectMemberId(null)}
                  className="rounded-lg p-1.5 text-text-muted hover:bg-surface-raised hover:text-text-primary"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <div className="flex-1 space-y-2.5 overflow-y-auto p-4 text-xs">
                {inspectedMember.transcript.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-border p-8 text-center text-text-muted">
                    该成员尚未产出独立对话记录。
                  </div>
                ) : (
                  inspectedMember.transcript.map((item, idx) => (
                    <div
                      key={`${item.timestamp}_${idx}`}
                      className={`rounded-2xl p-3 leading-relaxed ${
                        item.role === 'user'
                          ? 'ml-6 bg-accent text-on-accent'
                          : item.role === 'system'
                            ? 'border border-border/60 bg-surface-raised/60 text-xs text-text-muted'
                            : 'mr-4 border border-border bg-surface-raised text-text-primary shadow-xs'
                      }`}
                    >
                      <div className="mb-1 flex items-center justify-between text-[0.75rem] opacity-75">
                        <span>
                          {item.role === 'user'
                            ? '派发指令 / 指导'
                            : item.role === 'system'
                              ? '系统记录'
                              : inspectedMember.displayName || ROLE_LABELS[inspectedMember.role]}
                        </span>
                        <span>
                          {new Date(item.timestamp).toLocaleTimeString([], {
                            hour: '2-digit',
                            minute: '2-digit'
                          })}
                        </span>
                      </div>
                      <div className="select-text cursor-text whitespace-pre-wrap">
                        {item.role === 'assistant'
                          ? stripAgentMarkupForDisplay(item.content)
                          : item.content}
                      </div>
                    </div>
                  ))
                )}
              </div>

              <div className="border-t border-border bg-surface-raised p-3">
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    value={drawerReply}
                    onChange={(e) => setDrawerReply(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.nativeEvent.isComposing || e.keyCode === 229) return
                      if (e.key === 'Enter' && !e.shiftKey) {
                        e.preventDefault()
                        void handleSendDrawerReply()
                      }
                    }}
                    placeholder={`直接向「${inspectedMember.displayName || ROLE_LABELS[inspectedMember.role]}」补充要求...`}
                    className="h-9 flex-1 rounded-xl border border-border bg-surface px-3 text-xs text-text-primary outline-none focus:border-accent"
                  />
                  <button
                    type="button"
                    disabled={!drawerReply.trim() || sending}
                    onClick={() => void handleSendDrawerReply()}
                    className="inline-flex h-9 items-center gap-1 rounded-xl bg-accent px-3.5 text-xs font-semibold text-on-accent hover:bg-accent-hover disabled:opacity-45"
                  >
                    <Send className="h-3.5 w-3.5" />
                    发送
                  </button>
                </div>
              </div>
            </div>
          </div>,
          document.body
        )}
    </section>
  )
})
CrewSwarmPanel.displayName = 'CrewSwarmPanel'
