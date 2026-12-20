import React, { useEffect, useRef, useState } from 'react'
import {
  AlertTriangle,
  ArrowRight,
  BookOpen,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clapperboard,
  Copy,
  Download,
  ExternalLink,
  FileCode2,
  FileText,
  FolderOpen,
  Link2,
  Maximize2,
  PauseCircle,
  Play,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  XCircle,
  Zap
} from 'lucide-react'
import type {
  AgentSelection,
  ChapterAllocationMode,
  ChatMessage,
  CheckpointCardPayload,
  CompactionNoticePayload,
  ConfirmPlanCardPayload,
  CreationMode,
  DeliveryBatchMode,
  DocxDeliverablePayload,
  MilestoneStopAt,
  MonitorRecoveryCardPayload,
  PausedWorkflowPayload,
  PermissionApprovalCardPayload,
  ProjectCardPayload,
  ProseReviewTiming,
  ReasoningLevel,
  ReviewMode,
  SubTemplateId,
  WordCountToleranceMode,
  WorldOutlineReviewPolicy
} from '@shared/types'
import { REASONING_LABELS } from '@shared/model-families'
import { autoPlanNotice } from '@shared/batch-plans'
import { useI18n } from '../../i18n'
import {
  CHAPTER_ALLOCATION_OPTIONS,
  DELIVERY_BATCH_OPTIONS,
  PROSE_REVIEW_TIMING_OPTIONS,
  WORD_COUNT_TOLERANCE_OPTIONS,
  WORLD_OUTLINE_REVIEW_POLICY_OPTIONS,
  computeChapterAllocationSummary,
  formatWordCountLabel,
  formatWordCountToleranceShort,
  getModeLabel,
  getProseReviewTimingLabel,
  getSubTemplateLabel,
  getWorldOutlineReviewPolicyLabel,
  getWritingStyleLabel,
  getWritingStyleOptionsWithSelection
} from '@shared/creation-spec'

const MODE_LABELS: Record<CreationMode, string> = {
  'long-novel': '长文小说',
  'short-webnovel': '短篇网文',
  'drama-script': 'AI 剧本'
}

const SUB_TEMPLATE_LABELS: Record<SubTemplateId, string> = {
  'long-standard': '传统出版长篇',
  'long-deep': '深度制度推演长篇',
  'long-webnovel': '商业连载长篇网文',
  'short-flash': '超短篇脑洞',
  'short-microdrama': '微短剧式短中篇',
  'drama-ai-real': '仿真人 AI 短剧',
  'drama-comic': '高奇观 AI 漫剧',
  'drama-shadiao': '高频反转沙雕短剧'
}

const REVIEW_LABELS: Record<ReviewMode, string> = {
  self: '自审',
  single: '单独审查',
  advanced: '高级审查'
}

function formatWordTarget(n?: number): string {
  if (!n || n <= 0) return '不限字数'
  if (n >= 10000) return `${(n / 10000).toFixed(n % 10000 === 0 ? 0 : 1)}万字`
  return `${n.toLocaleString()}字`
}

/* 1. ComposedPromptChip */
interface ComposedPromptChipProps {
  meta: NonNullable<ChatMessage['composedMeta']>
}

export const ComposedPromptChip: React.FC<ComposedPromptChipProps> = ({ meta }) => {
  const [expanded, setExpanded] = useState(false)

  return (
    <div className="mb-2 rounded-xl border border-white/25 bg-black/15 px-2.5 py-1.5 text-xs">
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="flex w-full items-center justify-between gap-2 text-left"
      >
        <div className="flex flex-wrap items-center gap-1.5">
          <Sparkles className="h-3 w-3 shrink-0" />
          <span className="font-semibold">{MODE_LABELS[meta.mode] ?? meta.mode}</span>
          <span className="rounded bg-white/15 px-1.5 py-0.5 text-[0.75rem]">
            {SUB_TEMPLATE_LABELS[meta.subTemplate] ?? meta.subTemplate}
          </span>
          <span className="rounded bg-white/15 px-1.5 py-0.5 text-[0.75rem]">
            目标 {formatWordTarget(meta.targetWordCount)}
          </span>
          <span className="rounded bg-white/15 px-1.5 py-0.5 text-[0.75rem]">
            预设 {REVIEW_LABELS[meta.reviewMode]}
          </span>
        </div>
        {expanded ? (
          <ChevronDown className="h-3.5 w-3.5 shrink-0 opacity-80" />
        ) : (
          <ChevronRight className="h-3.5 w-3.5 shrink-0 opacity-80" />
        )}
      </button>

      {expanded && (
        <div className="mt-2 space-y-1.5 border-t border-white/15 pt-2">
          {meta.skillIds.length > 0 && (
            <div className="flex flex-wrap items-center gap-1">
              <span className="text-[0.75rem] opacity-80">已装配 Skill：</span>
              {meta.skillIds.map((sid) => (
                <span key={sid} className="rounded bg-white/20 px-1.5 py-0.5 text-[0.75rem] font-medium">
                  {sid}
                </span>
              ))}
            </div>
          )}
          <pre className="max-h-40 overflow-y-auto whitespace-pre-wrap rounded-lg bg-black/20 p-2 font-sans text-[0.75rem] leading-relaxed opacity-95">
            {meta.fullComposedPrompt}
          </pre>
        </div>
      )}
    </div>
  )
}

/* 2. ConfirmPlanCard */
interface ConfirmPlanCardProps {
  payload: ConfirmPlanCardPayload
  busy?: boolean
  onConfirm: (params: {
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
  }) => Promise<void> | void
}

export const ConfirmPlanCard: React.FC<ConfirmPlanCardProps> = ({
  payload,
  busy = false,
  onConfirm
}) => {
  const [selectedTitle, setSelectedTitle] = useState(payload.suggestedTitle || '')
  const [selectedWords, setSelectedWords] = useState<number>(payload.targetWordCount || 100000)
  const [selectedTolMode, setSelectedTolMode] = useState<WordCountToleranceMode>(
    payload.wordCountToleranceMode || 'pm-10'
  )
  const [selectedTolPct, setSelectedTolPct] = useState<number>(payload.wordCountTolerancePct || 15)
  const [selectedBatchMode, setSelectedBatchMode] = useState<DeliveryBatchMode>(
    payload.deliveryBatchMode || 'full-work'
  )
  const [selectedBatchChapters, setSelectedBatchChapters] = useState<number>(
    payload.deliveryChapterCount || 3
  )
  const [selectedAllocMode, setSelectedAllocMode] = useState<ChapterAllocationMode>(
    payload.chapterAllocationMode || 'auto'
  )
  const [selectedPlannedChapters, setSelectedPlannedChapters] = useState<number>(
    payload.plannedChapterCount || (payload.mode === 'short-webnovel' ? 8 : 30)
  )
  const [selectedWordsPerChapter, setSelectedWordsPerChapter] = useState<number>(
    payload.wordsPerChapter || (payload.mode === 'short-webnovel' ? 2500 : 3000)
  )
  const [needsWorldArch, setNeedsWorldArch] = useState<boolean>(Boolean(payload.needsWorldArchitect))
  const [needsOutlineArch, setNeedsOutlineArch] = useState<boolean>(
    Boolean(payload.needsOutlineArchitect)
  )
  const [selectedStopStage, setSelectedStopStage] = useState<MilestoneStopAt>(
    payload.stopAfterStage || 'full'
  )
  const [selectedStyle, setSelectedStyle] = useState<string>(payload.writingStyle || 'auto')
  const [selectedStyleCustom, setSelectedStyleCustom] = useState<string>(payload.writingStyleCustom || '')
  const [selectedReview, setSelectedReview] = useState<ReviewMode>(payload.reviewMode || 'single')
  const [selectedWoReviewPolicy, setSelectedWoReviewPolicy] = useState<WorldOutlineReviewPolicy>(
    payload.worldOutlineReviewPolicy || 'follow'
  )
  const [selectedProseTiming, setSelectedProseTiming] = useState<ProseReviewTiming>(
    payload.proseReviewTiming || 'after-complete'
  )
  const [extraNote, setExtraNote] = useState('')
  const { t } = useI18n()

  const isPending = payload.status === 'pending'
  const effectiveStopStage: MilestoneStopAt =
    selectedStopStage === 'world' && !needsWorldArch
      ? 'full'
      : selectedStopStage === 'outline' && !needsOutlineArch
        ? 'full'
        : selectedStopStage
  const styleOptions = getWritingStyleOptionsWithSelection(
    payload.mode,
    selectedStyle,
    selectedStyleCustom
  )
  const allocSummary = computeChapterAllocationSummary({
    targetWordCount: selectedWords,
    chapterAllocationMode: selectedAllocMode,
    plannedChapterCount: selectedPlannedChapters,
    wordsPerChapter: selectedWordsPerChapter
  })
  const invocationNotice = autoPlanNotice({
    mode: payload.mode,
    deliveryBatchMode: selectedBatchMode,
    chapterAllocationMode: selectedAllocMode,
    targetWordCount: selectedWords,
    wordCountToleranceMode: selectedTolMode
  })

  return (
    <div
      data-testid="confirm-plan-card"
      className="mt-3 rounded-2xl border border-accent/40 bg-surface/90 p-3.5 shadow-md"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="flex h-7 w-7 items-center justify-center rounded-xl bg-accent-soft text-accent">
            <Sparkles className="h-4 w-4" />
          </span>
          <div>
            <div className="text-xs font-semibold text-text-primary">
              {payload.title || '创作企划确认单'}
            </div>
            <div className="text-[0.75rem] text-text-muted">
              拟定书名：《{selectedTitle || payload.suggestedTitle}》 · {getModeLabel(payload.mode)}
              {payload.subTemplate ? ` · ${getSubTemplateLabel(payload.subTemplate)}` : ''}
              {` · 目标 ${formatWordCountLabel(selectedWords)} (${formatWordCountToleranceShort(selectedTolMode, selectedTolPct)})`}
              {` · ${getWritingStyleLabel(selectedStyle, selectedStyleCustom, payload.mode)}`}
              {` · 审查：${REVIEW_LABELS[selectedReview]}（大纲/世界观：${getWorldOutlineReviewPolicyLabel(selectedWoReviewPolicy)}｜正文：${getProseReviewTimingLabel(selectedProseTiming)}）`}
            </div>
          </div>
        </div>

        {payload.status === 'confirmed' && (
          <span className="inline-flex items-center gap-1 rounded-full bg-success-soft px-2.5 py-0.5 text-[0.75rem] font-semibold text-success">
            <CheckCircle2 className="h-3 w-3" />
            已确认并调度执行
          </span>
        )}
        {payload.status === 'cancelled' && (
          <span className="inline-flex items-center gap-1 rounded-full bg-surface-raised px-2.5 py-0.5 text-[0.75rem] font-medium text-text-muted">
            <XCircle className="h-3 w-3" />
            已暂缓 · 继续对话
          </span>
        )}
      </div>

      {payload.summary && (
        <p className="mt-2.5 rounded-xl border border-border/70 bg-surface-raised/80 p-2.5 text-xs leading-relaxed text-text-secondary whitespace-pre-wrap">
          {payload.summary}
        </p>
      )}

      {isPending && (
        <div className="mt-3 space-y-2.5 border-t border-border/60 pt-3">
          {/* Pre-filled editable specs from the conversation */}
          <div className="grid gap-2 sm:grid-cols-2">
            <label className="block space-y-1 text-xs">
              <span className="font-medium text-text-secondary">作品书名</span>
              <input
                type="text"
                data-testid="confirm-card-title-input"
                value={selectedTitle}
                onChange={(e) => setSelectedTitle(e.target.value)}
                placeholder="输入最终书名"
                className="w-full rounded-xl border border-border bg-surface-raised px-2.5 py-1.5 text-xs text-text-primary outline-none focus:border-accent"
              />
            </label>
            <div className="space-y-1 text-xs">
              <span className="font-medium text-text-secondary">目标体量与浮动</span>
              <div className="flex items-center gap-1.5">
                <input
                  type="number"
                  min={1000}
                  step={5000}
                  value={selectedWords}
                  onChange={(e) => {
                    const v = Number(e.target.value)
                    if (Number.isFinite(v) && v >= 500) setSelectedWords(Math.round(v))
                  }}
                  className="w-24 rounded-xl border border-border bg-surface-raised px-2 py-1.5 text-right text-xs text-text-primary outline-none focus:border-accent"
                />
                <select
                  value={selectedTolMode}
                  onChange={(e) => setSelectedTolMode(e.target.value as WordCountToleranceMode)}
                  className="min-w-0 flex-1 rounded-xl border border-border bg-surface-raised px-2 py-1.5 text-xs text-text-primary outline-none focus:border-accent"
                >
                  {WORD_COUNT_TOLERANCE_OPTIONS.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      {opt.label}
                    </option>
                  ))}
                </select>
                {selectedTolMode === 'pm-custom' && (
                  <div className="inline-flex items-center rounded-xl border border-border bg-surface-raised px-2 py-1.5">
                    <span className="text-xs text-text-muted">±</span>
                    <input
                      type="number"
                      min={1}
                      max={200}
                      value={selectedTolPct}
                      onChange={(e) => {
                        const n = Number(e.target.value)
                        if (Number.isFinite(n) && n >= 1) {
                          setSelectedTolPct(Math.min(200, Math.round(n)))
                        }
                      }}
                      className="w-10 bg-transparent text-right text-xs text-text-primary outline-none"
                    />
                    <span className="ml-0.5 text-xs text-text-muted">%</span>
                  </div>
                )}
              </div>
            </div>
          </div>

          <div className="space-y-1 text-xs">
            <span className="font-medium text-text-secondary">文风定调</span>
            <div className="flex flex-wrap gap-1.5">
              <select
                value={selectedStyle}
                onChange={(e) => setSelectedStyle(e.target.value)}
                className="min-w-[180px] flex-1 rounded-xl border border-border bg-surface-raised px-2.5 py-1.5 text-xs text-text-primary outline-none focus:border-accent"
              >
                {styleOptions.map((st) => (
                  <option key={st.id} value={st.id}>
                    {st.label} — {st.hint}
                  </option>
                ))}
              </select>
              {selectedStyle === 'custom' && (
                <input
                  type="text"
                  value={selectedStyleCustom}
                  onChange={(e) => setSelectedStyleCustom(e.target.value)}
                  placeholder="补充自定义文风要求..."
                  className="min-w-[180px] flex-1 rounded-xl border border-border bg-surface-raised px-2.5 py-1.5 text-xs text-text-primary outline-none focus:border-accent"
                />
              )}
            </div>
          </div>

          {/* Delivery Batch & Chapter Allocation + Optional Engineers */}
          <div className="grid gap-2.5 sm:grid-cols-2">
            <div className="space-y-1 text-xs">
              <span className="font-medium text-text-secondary">交付与验收方式</span>
              <div className="flex flex-wrap items-center gap-1.5">
                {DELIVERY_BATCH_OPTIONS.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    disabled={busy}
                    onClick={() => setSelectedBatchMode(opt.id)}
                    className={`rounded-xl border px-2.5 py-1 text-xs font-medium transition ${
                      selectedBatchMode === opt.id
                        ? 'border-accent bg-accent text-on-accent'
                        : 'border-border bg-surface-raised text-text-primary hover:border-accent/45'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
                {selectedBatchMode === 'custom-chapters' && (
                  <div className="inline-flex items-center gap-1 rounded-xl border border-border bg-surface-raised px-2 py-1">
                    <span className="text-text-muted">先写</span>
                    <input
                      type="number"
                      min={1}
                      max={100}
                      value={selectedBatchChapters}
                      onChange={(e) => {
                        const n = Number(e.target.value)
                        if (Number.isFinite(n) && n >= 1) {
                          setSelectedBatchChapters(Math.min(100, Math.round(n)))
                        }
                      }}
                      className="w-10 bg-transparent text-right text-xs text-text-primary outline-none"
                    />
                    <span className="text-text-muted">章</span>
                  </div>
                )}
              </div>
            </div>

            <div className="space-y-1 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium text-text-secondary">章节与篇幅分配（二选一）</span>
                <span className="text-[0.75rem] text-accent">{allocSummary.label}</span>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <select
                  value={selectedAllocMode}
                  onChange={(e) => setSelectedAllocMode(e.target.value as ChapterAllocationMode)}
                  className="min-w-[140px] flex-1 rounded-xl border border-border bg-surface-raised px-2 py-1.5 text-xs text-text-primary outline-none focus:border-accent"
                >
                  {CHAPTER_ALLOCATION_OPTIONS.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      {opt.label}
                    </option>
                  ))}
                </select>
                {selectedAllocMode === 'by-chapter-count' && (
                  <div className="inline-flex items-center gap-1 rounded-xl border border-border bg-surface-raised px-2 py-1">
                    <input
                      type="number"
                      min={1}
                      max={2000}
                      value={selectedPlannedChapters}
                      onChange={(e) => {
                        const n = Number(e.target.value)
                        if (Number.isFinite(n) && n >= 1) {
                          setSelectedPlannedChapters(Math.min(2000, Math.round(n)))
                        }
                      }}
                      className="w-12 bg-transparent text-right text-xs text-text-primary outline-none"
                    />
                    <span className="text-text-muted">章</span>
                  </div>
                )}
                {selectedAllocMode === 'by-words-per-chapter' && (
                  <div className="inline-flex items-center gap-1 rounded-xl border border-border bg-surface-raised px-2 py-1">
                    <input
                      type="number"
                      min={300}
                      max={50000}
                      step={500}
                      value={selectedWordsPerChapter}
                      onChange={(e) => {
                        const n = Number(e.target.value)
                        if (Number.isFinite(n) && n >= 300) {
                          setSelectedWordsPerChapter(Math.min(50000, Math.round(n)))
                        }
                      }}
                      className="w-16 bg-transparent text-right text-xs text-text-primary outline-none"
                    />
                    <span className="text-text-muted">字/章</span>
                  </div>
                )}
              </div>
            </div>
          </div>

          <div className="space-y-2 rounded-xl border border-border/70 bg-surface-raised/65 px-3 py-2 text-xs">
            <div className="flex flex-wrap items-center gap-3">
              <span className="font-medium text-text-secondary">按需协同工程师：</span>
              <label className="inline-flex cursor-pointer items-center gap-1.5 text-text-primary">
                <input
                  type="checkbox"
                  checked={needsWorldArch}
                  onChange={(e) => {
                    const next = e.target.checked
                    setNeedsWorldArch(next)
                    if (!next && selectedStopStage === 'world') setSelectedStopStage('full')
                  }}
                  className="accent-accent"
                />
                <span>{t('role.world-architect')}</span>
              </label>
              <label className="inline-flex cursor-pointer items-center gap-1.5 text-text-primary">
                <input
                  type="checkbox"
                  checked={needsOutlineArch}
                  onChange={(e) => {
                    const next = e.target.checked
                    setNeedsOutlineArch(next)
                    if (!next && selectedStopStage === 'outline') setSelectedStopStage('full')
                  }}
                  className="accent-accent"
                />
                <span>{t('role.outline-architect')}</span>
              </label>
              <span className="text-[0.75rem] text-text-muted">仅勾选需要独立梳理设定/大纲时拉起</span>
            </div>

            {(needsWorldArch || needsOutlineArch) && (
              <div
                data-testid="confirm-card-stop-stage"
                className="space-y-1.5 border-t border-border/60 pt-2"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium text-text-secondary">{t('plan.stopStage.label')}：</span>
                  <div className="flex flex-wrap items-center gap-1 text-[0.7rem] text-accent">
                    {needsWorldArch && <span className="rounded bg-accent-soft px-1.5 py-0.5">{t('role.world-architect')}</span>}
                    {needsWorldArch && effectiveStopStage === 'world' && (
                      <span className="rounded bg-amber-500/20 px-1.5 py-0.5 font-semibold text-amber-700 dark:text-amber-300">
                        ⏸ 验收断点
                      </span>
                    )}
                    {needsOutlineArch && (
                      <>
                        {needsWorldArch && <span>→</span>}
                        <span className="rounded bg-accent-soft px-1.5 py-0.5">{t('role.outline-architect')}</span>
                      </>
                    )}
                    {needsOutlineArch && effectiveStopStage === 'outline' && (
                      <span className="rounded bg-amber-500/20 px-1.5 py-0.5 font-semibold text-amber-700 dark:text-amber-300">
                        ⏸ 验收断点
                      </span>
                    )}
                    <span>→</span>
                    <span className="rounded bg-surface px-1.5 py-0.5 text-text-secondary">{t('role.writer')}</span>
                  </div>
                </div>
                <div className="grid gap-1.5 sm:grid-cols-3">
                  {(
                    [
                      { id: 'world' as MilestoneStopAt, label: t('plan.stopStage.world'), disabled: !needsWorldArch },
                      { id: 'outline' as MilestoneStopAt, label: t('plan.stopStage.outline'), disabled: !needsOutlineArch },
                      { id: 'full' as MilestoneStopAt, label: t('plan.stopStage.full'), disabled: false }
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      disabled={busy || opt.disabled}
                      onClick={() => setSelectedStopStage(opt.id)}
                      className={`rounded-lg border px-2 py-1 text-left text-[0.72rem] font-medium transition ${
                        effectiveStopStage === opt.id
                          ? 'border-accent bg-accent text-on-accent'
                          : 'border-border bg-surface text-text-primary hover:border-accent/45 disabled:opacity-40'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>

          <div>
            <div className="mb-1.5 flex items-center justify-between text-xs">
              <span className="font-semibold text-text-secondary">确认本次创作组的审查机制</span>
              <span className="text-[0.75rem] text-text-muted">确认后将自动建库并派发作者与审查执行</span>
            </div>
            <div className="grid grid-cols-3 gap-1.5">
              {(['self', 'single', 'advanced'] as ReviewMode[]).map((m) => (
                <button
                  key={m}
                  type="button"
                  disabled={busy}
                  onClick={() => setSelectedReview(m)}
                  className={`rounded-xl border px-2.5 py-1.5 text-xs font-medium transition ${
                    selectedReview === m
                      ? 'border-accent bg-accent text-on-accent shadow-xs'
                      : 'border-border bg-surface-raised text-text-primary hover:border-accent/45'
                  }`}
                >
                  {REVIEW_LABELS[m]}
                </button>
              ))}
            </div>
            {selectedReview === 'advanced' && (
              <div className="mt-1.5 flex items-center gap-1.5 rounded-lg border border-amber-400/50 bg-amber-500/10 px-2.5 py-1 text-xs text-amber-700 dark:text-amber-300">
                <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-500" />
                <span>高级审查会调度「审查1 + 审查2」双轮独立复核，将消耗较多 Token 额度</span>
              </div>
            )}

            <div className="mt-2 grid grid-cols-1 gap-2 rounded-xl border border-border/70 bg-surface-raised/60 p-2.5 sm:grid-cols-2">
              <div className="space-y-1">
                <div className="text-[0.75rem] font-medium text-text-secondary">大纲 / 世界观审查</div>
                <div className="grid grid-cols-2 gap-1">
                  {WORLD_OUTLINE_REVIEW_POLICY_OPTIONS.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      disabled={busy}
                      title={opt.hint}
                      data-testid={`confirm-wo-review-${opt.id}`}
                      onClick={() => setSelectedWoReviewPolicy(opt.id)}
                      className={`rounded-lg border px-2 py-1 text-[0.75rem] font-medium transition ${
                        selectedWoReviewPolicy === opt.id
                          ? 'border-accent bg-accent text-on-accent'
                          : 'border-border bg-surface text-text-secondary hover:border-accent/45 hover:text-text-primary'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>
              <div className="space-y-1">
                <div className="text-[0.75rem] font-medium text-text-secondary">正文审查时机</div>
                <div className="grid grid-cols-2 gap-1">
                  {PROSE_REVIEW_TIMING_OPTIONS.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      disabled={busy}
                      title={opt.hint}
                      data-testid={`confirm-prose-timing-${opt.id}`}
                      onClick={() => setSelectedProseTiming(opt.id)}
                      className={`rounded-lg border px-2 py-1 text-[0.75rem] font-medium transition ${
                        selectedProseTiming === opt.id
                          ? 'border-accent bg-accent text-on-accent'
                          : 'border-border bg-surface text-text-secondary hover:border-accent/45 hover:text-text-primary'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </div>

          <input
            type="text"
            value={extraNote}
            onChange={(e) => setExtraNote(e.target.value)}
            placeholder="补充修改意见（可选，例如：主角性格再冷峻一点，开篇直接切入冲突）..."
            className="w-full rounded-xl border border-border bg-surface-raised px-3 py-2 text-xs text-text-primary outline-none focus:border-accent"
          />

          {invocationNotice && <p className="rounded-lg bg-accent-soft px-3 py-2 text-xs leading-5 text-text-primary" data-testid="auto-plan-estimate">{invocationNotice}</p>}
          <div className="flex flex-wrap items-center justify-end gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                void onConfirm({
                  planId: payload.id,
                  confirmed: false,
                  reviewMode: selectedReview,
                  worldOutlineReviewPolicy: selectedWoReviewPolicy,
                  proseReviewTiming: selectedProseTiming,
                  extraNote: extraNote.trim() || undefined
                })
              }
              className="rounded-xl border border-border bg-surface-raised px-3.5 py-1.5 text-xs font-medium text-text-secondary hover:border-accent/40 hover:text-text-primary disabled:opacity-45"
            >
              暂不执行 / 继续讨论
            </button>
            <button
              type="button"
              data-testid="confirm-plan-dispatch-btn"
              disabled={busy}
              onClick={() =>
                void onConfirm({
                  planId: payload.id,
                  confirmed: true,
                  reviewMode: selectedReview,
                  worldOutlineReviewPolicy: selectedWoReviewPolicy,
                  proseReviewTiming: selectedProseTiming,
                  title: selectedTitle.trim() || payload.suggestedTitle,
                  mode: payload.mode,
                  subTemplate: payload.subTemplate,
                  targetWordCount: selectedWords,
                  wordCountToleranceMode: selectedTolMode,
                  wordCountTolerancePct: selectedTolMode === 'pm-custom' ? selectedTolPct : undefined,
                  deliveryBatchMode: selectedBatchMode,
                  deliveryChapterCount:
                    selectedBatchMode === 'custom-chapters' ? selectedBatchChapters : undefined,
                  chapterAllocationMode: selectedAllocMode,
                  plannedChapterCount:
                    selectedAllocMode === 'by-chapter-count' ? selectedPlannedChapters : undefined,
                  wordsPerChapter:
                    selectedAllocMode === 'by-words-per-chapter' ? selectedWordsPerChapter : undefined,
                  needsWorldArchitect: needsWorldArch,
                  needsOutlineArchitect: needsOutlineArch,
                  stopAfterStage: effectiveStopStage,
                  writingStyle: selectedStyle,
                  writingStyleCustom: selectedStyle === 'custom' ? selectedStyleCustom.trim() : '',
                  extraNote: extraNote.trim() || undefined
                })
              }
              className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-[#7855DA] to-[#684BD2] px-4 py-1.5 text-xs font-semibold text-white shadow-md transition hover:opacity-95 disabled:opacity-45"
            >
              <Play className="h-3.5 w-3.5" />
              确认方案并调度创作组执行
            </button>
          </div>
        </div>
      )}
    </div>
  )
}

/* 3. ApprovalRequestCard */
interface ApprovalRequestCardProps {
  payload: PermissionApprovalCardPayload
  busy?: boolean
  onResolve: (
    approvalId: string,
    decision: 'allowed-once' | 'allowed-session' | 'rejected'
  ) => Promise<void> | void
}

const OP_LABELS: Record<PermissionApprovalCardPayload['operation'], string> = {
  write: '写入文件',
  edit: '修订文件',
  delete: '删除文件',
  mkdir: '创建目录'
}

export const ApprovalRequestCard: React.FC<ApprovalRequestCardProps> = ({
  payload,
  busy = false,
  onResolve
}) => {
  const isPending = payload.status === 'pending'

  return (
    <div className="mt-3 rounded-2xl border border-amber-400/50 bg-amber-500/8 p-3.5 shadow-sm">
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-start gap-2.5">
          <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-xl bg-amber-500/15 text-amber-600 dark:text-amber-300">
            <ShieldAlert className="h-4 w-4" />
          </span>
          <div className="text-xs">
            <div className="font-semibold text-text-primary">
              请求授权访问作品《{payload.projectTitle}》
            </div>
            <div className="mt-0.5 text-xs text-text-secondary">
              成员 <strong>{payload.requestedBy}</strong> 申请对该作品执行{' '}
              <span className="font-medium text-amber-700 dark:text-amber-300">
                {OP_LABELS[payload.operation] ?? payload.operation}
              </span>
              ：
              <code className="ml-1 rounded bg-surface px-1.5 py-0.5 text-[0.75rem] text-text-primary">
                {payload.relPath}
              </code>
            </div>
          </div>
        </div>

        {!isPending && (
          <span
            className={`shrink-0 rounded-full px-2.5 py-0.5 text-[0.75rem] font-semibold ${
              payload.status === 'rejected'
                ? 'bg-danger-soft text-danger'
                : 'bg-success-soft text-success'
            }`}
          >
            {payload.status === 'allowed-once'
              ? '已允许本次'
              : payload.status === 'allowed-session'
                ? '已加入本会话授权'
                : '已拒绝'}
          </span>
        )}
      </div>

      {isPending && (
        <div className="mt-3 flex flex-wrap items-center justify-end gap-2 border-t border-amber-400/25 pt-2.5">
          <button
            type="button"
            disabled={busy}
            onClick={() => void onResolve(payload.id, 'rejected')}
            className="rounded-xl border border-danger/35 bg-danger-soft/70 px-3 py-1.5 text-xs font-medium text-danger hover:bg-danger hover:text-white disabled:opacity-45"
          >
            拒绝
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void onResolve(payload.id, 'allowed-once')}
            className="rounded-xl border border-border bg-surface-raised px-3 py-1.5 text-xs font-medium text-text-primary hover:border-accent hover:text-accent disabled:opacity-45"
          >
            允许本次
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void onResolve(payload.id, 'allowed-session')}
            className="inline-flex items-center gap-1 rounded-xl bg-accent px-3.5 py-1.5 text-xs font-semibold text-on-accent hover:bg-accent-hover disabled:opacity-45"
          >
            <ShieldCheck className="h-3.5 w-3.5" />
            加入本次会话授权
          </button>
        </div>
      )}
    </div>
  )
}

/* 4. ProjectDeliverableCard */
interface ProjectDeliverableCardProps {
  payload: ProjectCardPayload
  onOpenInRightEditor: (projectRoot: string, entryRelPath?: string) => void
  onOpenFullWorkbench: (projectRoot: string, entryRelPath?: string) => void
}

export const ProjectDeliverableCard: React.FC<ProjectDeliverableCardProps> = ({
  payload,
  onOpenInRightEditor,
  onOpenFullWorkbench
}) => {
  const ModeIcon =
    payload.mode === 'short-webnovel'
      ? Zap
      : payload.mode === 'drama-script'
        ? Clapperboard
        : BookOpen

  return (
    <div className="mt-3 overflow-hidden rounded-2xl border border-accent/40 bg-gradient-to-br from-surface-raised via-surface-raised to-accent-soft/40 p-3.5 shadow-md">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex items-center gap-2.5 min-w-0">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-[#7855DA] to-[#4A74F5] text-white shadow-sm">
            <ModeIcon className="h-5 w-4.5" />
          </span>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="truncate text-sm font-semibold text-text-primary">
                《{payload.title}》
              </span>
              <span className="rounded-md bg-accent-soft px-1.5 py-0.5 text-[0.75rem] font-semibold text-accent">
                {MODE_LABELS[payload.mode] ?? payload.mode}
              </span>
              {(payload.autoGranted || payload.isNewProject) && (
                <span className="inline-flex items-center gap-0.5 rounded-full bg-success-soft px-2 py-0.5 text-[0.75rem] font-medium text-success">
                  <Sparkles className="h-2.5 w-2.5" />
                  首创自动授权
                </span>
              )}
            </div>
            <div className="mt-0.5 truncate text-[0.75rem] text-text-muted">
              {payload.entryRelPath || payload.projectRoot}
            </div>
          </div>
        </div>
      </div>

      {payload.changedFiles && payload.changedFiles.length > 0 && (
        <div className="mt-2.5 flex flex-wrap gap-1.5">
          {payload.changedFiles.slice(0, 6).map((f) => (
            <span
              key={f}
              className="inline-flex items-center gap-1 rounded-lg border border-border/80 bg-surface px-2 py-0.5 text-[0.75rem] text-text-secondary"
            >
              <FileCode2 className="h-3 w-3 text-accent/80" />
              <span className="max-w-[160px] truncate">{f}</span>
            </span>
          ))}
          {payload.changedFiles.length > 6 && (
            <span className="rounded-lg bg-surface px-2 py-0.5 text-[0.75rem] text-text-muted">
              +{payload.changedFiles.length - 6} 份文件
            </span>
          )}
        </div>
      )}

      <div className="mt-3 flex flex-wrap items-center justify-end gap-2 border-t border-border/60 pt-2.5">
        <button
          type="button"
          onClick={() => onOpenFullWorkbench(payload.projectRoot, payload.entryRelPath)}
          className="inline-flex items-center gap-1 rounded-xl border border-border bg-surface-raised px-3 py-1.5 text-xs font-medium text-text-secondary transition hover:border-accent/50 hover:text-accent"
        >
          <Maximize2 className="h-3.5 w-3.5" />
          独立工作台全屏
        </button>
        <button
          type="button"
          onClick={() => onOpenInRightEditor(payload.projectRoot, payload.entryRelPath)}
          className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-[#7855DA] to-[#684BD2] px-3.5 py-1.5 text-xs font-semibold text-white shadow-sm transition hover:opacity-95"
        >
          <span>打开作品工程</span>
          <ArrowRight className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  )
}

/* 5. CheckpointCard — Stage Milestone Review Gate */
interface CheckpointCardProps {
  payload: CheckpointCardPayload
  busy?: boolean
  onContinue: (params: {
    checkpointId: string
    decision: 'continue' | 'revise'
    extraNote?: string
  }) => Promise<void> | void
  onOpenFile?: (projectRoot: string, relPath: string) => void
}

export const CheckpointCard: React.FC<CheckpointCardProps> = ({
  payload,
  busy = false,
  onContinue,
  onOpenFile
}) => {
  const { t } = useI18n()
  const [extraNote, setExtraNote] = useState('')
  const isPending = payload.status === 'pending'

  return (
    <div
      data-testid="checkpoint-card"
      className="mt-3 rounded-2xl border border-accent/45 bg-gradient-to-br from-surface-raised via-surface-raised to-amber-500/8 p-3.5 shadow-md"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex items-start gap-2.5">
          <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-xl bg-accent-soft text-accent">
            <CheckCircle2 className="h-4 w-4" />
          </span>
          <div className="text-xs">
            <div className="font-semibold text-text-primary">{payload.title}</div>
            <div className="mt-0.5 text-[0.75rem] text-text-secondary">
              {payload.summary}
            </div>
          </div>
        </div>

        {payload.status === 'continued' && (
          <span className="shrink-0 rounded-full bg-success-soft px-2.5 py-0.5 text-[0.75rem] font-semibold text-success">
            {t('checkpoint.doneBadge')}
          </span>
        )}
        {payload.status === 'revising' && (
          <span className="shrink-0 rounded-full bg-amber-500/15 px-2.5 py-0.5 text-[0.75rem] font-semibold text-amber-700 dark:text-amber-300">
            {t('checkpoint.reviseBadge')}
          </span>
        )}
      </div>

      {payload.artifactPaths.length > 0 && (
        <div className="mt-2.5 flex flex-wrap gap-1.5">
          {payload.artifactPaths.map((relPath) => (
            <button
              key={relPath}
              type="button"
              onClick={() => onOpenFile?.(payload.remainingConfig.projectRoot, relPath)}
              className="inline-flex items-center gap-1 rounded-lg border border-border/80 bg-surface px-2 py-0.5 text-[0.75rem] text-accent transition hover:border-accent"
            >
              <FileCode2 className="h-3 w-3" />
              <span>{relPath}</span>
            </button>
          ))}
        </div>
      )}

      {isPending && (
        <div className="mt-3 space-y-2 border-t border-border/60 pt-2.5">
          <input
            type="text"
            value={extraNote}
            onChange={(e) => setExtraNote(e.target.value)}
            placeholder="补充下一阶段要求或修改意见（可选）..."
            className="w-full rounded-xl border border-border bg-surface px-3 py-1.5 text-xs text-text-primary outline-none focus:border-accent"
          />
          <div className="flex flex-wrap items-center justify-end gap-2">
            <button
              type="button"
              data-testid="checkpoint-revise-btn"
              disabled={busy}
              onClick={() =>
                void onContinue({
                  checkpointId: payload.id,
                  decision: 'revise',
                  extraNote: extraNote.trim() || undefined
                })
              }
              className="rounded-xl border border-border bg-surface px-3 py-1.5 text-xs font-medium text-text-secondary hover:border-accent/45 hover:text-text-primary disabled:opacity-45"
            >
              {t('checkpoint.revise')}
            </button>
            <button
              type="button"
              data-testid="checkpoint-continue-btn"
              disabled={busy}
              onClick={() =>
                void onContinue({
                  checkpointId: payload.id,
                  decision: 'continue',
                  extraNote: extraNote.trim() || undefined
                })
              }
              className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-[#7855DA] to-[#684BD2] px-3.5 py-1.5 text-xs font-semibold text-white shadow-sm hover:opacity-95 disabled:opacity-45"
            >
              <Play className="h-3.5 w-3.5" />
              {t('checkpoint.continue')}
            </button>
          </div>
        </div>
      )}
    </div>
  )
}

/* 6. MonitorRecoveryCard — Pipeline Break Recovery Gate */
export interface RecoveryModelOption {
  backendId: string
  backendName: string
  model: string
  defaultReasoning: ReasoningLevel
}

interface MonitorRecoveryCardProps {
  payload: MonitorRecoveryCardPayload
  busy?: boolean
  availableSelections: RecoveryModelOption[]
  onRecover: (params: {
    recoveryId: string
    action: 'retry-lower-or-off' | 'switch-model-and-resume' | 'dismiss'
    selection?: AgentSelection
  }) => Promise<void> | void
}

const STAGE_LABELS: Record<MonitorRecoveryCardPayload['failedStage'], string> = {
  world: '世界观构建阶段',
  outline: '大纲规划阶段',
  draft: '正文写作阶段',
  review: '审校核验阶段'
}

const ANOMALY_TITLES: Record<MonitorRecoveryCardPayload['anomalyKind'], string> = {
  'thinking-loop': '监察哨熔断保护',
  'text-loop': '监察哨熔断保护',
  'idle-stall': '监察哨熔断保护',
  'thinking-overflow': '监察哨熔断保护',
  'empty-output': '未产出正文异常',
  'execution-error': '成员执行异常'
}

export const MonitorRecoveryCard: React.FC<MonitorRecoveryCardProps> = ({
  payload,
  busy = false,
  availableSelections,
  onRecover
}) => {
  const initialOpt =
    availableSelections.find(
      (s) =>
        s.backendId !== payload.currentSelection.backendId ||
        s.model !== payload.currentSelection.model
    ) ??
    availableSelections[0] ?? {
      backendId: payload.currentSelection.backendId,
      backendName: payload.currentSelection.backendId,
      model: payload.currentSelection.model,
      defaultReasoning: 'low' as ReasoningLevel
    }

  const [selectedKey, setSelectedKey] = useState(`${initialOpt.backendId}:::${initialOpt.model}`)
  const isPending = payload.status === 'pending'

  const chosenOption =
    availableSelections.find((s) => `${s.backendId}:::${s.model}` === selectedKey) ?? initialOpt

  const attemptedTrace =
    payload.attemptedReasoningLevels.length > 0
      ? payload.attemptedReasoningLevels.map((l) => REASONING_LABELS[l] ?? l).join(' → ')
      : REASONING_LABELS[payload.currentSelection.reasoning] ?? payload.currentSelection.reasoning

  return (
    <div
      data-testid="monitor-recovery-card"
      className="mt-3 rounded-2xl border border-amber-500/45 bg-gradient-to-br from-surface-raised via-surface-raised to-amber-500/10 p-3.5 shadow-md"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex items-start gap-2.5">
          <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-xl bg-amber-500/15 text-amber-600 dark:text-amber-300">
            <ShieldAlert className="h-4 w-4" />
          </span>
          <div className="text-xs">
            <div className="font-semibold text-text-primary">
              {ANOMALY_TITLES[payload.anomalyKind] ?? '监察哨熔断保护'} · {payload.failedMemberName}（{STAGE_LABELS[payload.failedStage]}）
            </div>
            <div className="mt-0.5 text-[0.75rem] text-text-secondary">{payload.reason}</div>
            <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[0.72rem] text-text-muted">
              <span className="rounded bg-surface px-1.5 py-0.5">
                模型：{payload.currentSelection.backendId}/{payload.currentSelection.model}
              </span>
              <span className="rounded bg-surface px-1.5 py-0.5">
                已尝试思考档位：{attemptedTrace}
              </span>
            </div>
          </div>
        </div>

        {payload.status === 'resumed' && (
          <span className="shrink-0 rounded-full bg-success-soft px-2.5 py-0.5 text-[0.75rem] font-semibold text-success">
            已触发断点续跑
          </span>
        )}
        {payload.status === 'dismissed' && (
          <span className="shrink-0 rounded-full bg-surface px-2.5 py-0.5 text-[0.75rem] font-semibold text-text-muted">
            已暂缓手动处理
          </span>
        )}
      </div>

      {isPending && (
        <div className="mt-3 space-y-2.5 border-t border-border/60 pt-2.5">
          {availableSelections.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="shrink-0 text-text-muted">备选模型：</span>
              <select
                aria-label="选择备选模型并从断点续跑"
                value={selectedKey}
                disabled={busy}
                onChange={(e) => setSelectedKey(e.target.value)}
                className="h-8 min-w-[200px] flex-1 rounded-xl border border-border bg-surface px-2.5 text-xs text-text-primary outline-none focus:border-accent"
              >
                {availableSelections.map((opt) => (
                  <option
                    key={`${opt.backendId}:::${opt.model}`}
                    value={`${opt.backendId}:::${opt.model}`}
                  >
                    {opt.backendName} · {opt.model}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-end gap-2">
            <button
              type="button"
              data-testid="recovery-dismiss-btn"
              disabled={busy}
              onClick={() =>
                void onRecover({
                  recoveryId: payload.id,
                  action: 'dismiss'
                })
              }
              className="rounded-xl border border-border bg-surface px-3 py-1.5 text-xs font-medium text-text-secondary hover:border-accent/45 hover:text-text-primary disabled:opacity-45"
            >
              暂缓处理
            </button>
            <button
              type="button"
              data-testid="recovery-retry-off-btn"
              disabled={busy}
              onClick={() =>
                void onRecover({
                  recoveryId: payload.id,
                  action: 'retry-lower-or-off'
                })
              }
              className="rounded-xl border border-amber-500/45 bg-amber-500/12 px-3 py-1.5 text-xs font-semibold text-amber-700 hover:bg-amber-500/20 disabled:opacity-45 dark:text-amber-200"
            >
              关闭思考重试本环节
            </button>
            {availableSelections.length > 0 && (
              <button
                type="button"
                data-testid="recovery-switch-resume-btn"
                disabled={busy}
                onClick={() =>
                  void onRecover({
                    recoveryId: payload.id,
                    action: 'switch-model-and-resume',
                    selection: {
                      backendId: chosenOption.backendId,
                      model: chosenOption.model,
                      reasoning: chosenOption.defaultReasoning
                    }
                  })
                }
                className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-[#7855DA] to-[#684BD2] px-3.5 py-1.5 text-xs font-semibold text-white shadow-sm hover:opacity-95 disabled:opacity-45"
              >
                <Play className="h-3.5 w-3.5" />
                切换所选模型并断点续跑
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  )
}

interface PausedWorkflowCardProps {
  payload: PausedWorkflowPayload
  busy?: boolean
  onResume: (params: {
    pausedId: string
    action: 'resume' | 'discard'
    extraNote?: string
  }) => Promise<void> | void
}

export const PausedWorkflowCard: React.FC<PausedWorkflowCardProps> = ({
  payload,
  busy = false,
  onResume
}) => {
  const [extraNote, setExtraNote] = useState('')
  const isPaused = payload.status === 'paused'

  return (
    <div
      data-testid="paused-workflow-card"
      className="mt-3 rounded-2xl border border-amber-500/45 bg-gradient-to-br from-surface-raised via-surface-raised to-amber-500/8 p-3.5 shadow-md"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex items-start gap-2.5">
          <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-xl bg-amber-500/15 text-amber-600 dark:text-amber-300">
            <PauseCircle className="h-4 w-4" />
          </span>
          <div className="text-xs">
            <div className="font-semibold text-text-primary">
              工作流已暂停 · {payload.pausedMemberName}（{STAGE_LABELS[payload.pausedStage]}）
            </div>
            <div className="mt-0.5 text-[0.75rem] text-text-secondary">{payload.reason}</div>
          </div>
        </div>

        {payload.status === 'resumed' && (
          <span className="shrink-0 rounded-full bg-success-soft px-2.5 py-0.5 text-[0.75rem] font-semibold text-success">
            已唤醒并继续执行
          </span>
        )}
        {payload.status === 'discarded' && (
          <span className="shrink-0 rounded-full bg-surface px-2.5 py-0.5 text-[0.75rem] font-semibold text-text-muted">
            已放弃此流程
          </span>
        )}
      </div>

      {isPaused && (
        <div className="mt-3 space-y-2 border-t border-border/60 pt-2.5">
          <input
            type="text"
            value={extraNote}
            onChange={(e) => setExtraNote(e.target.value)}
            placeholder="补充修改意见或说明（可选），然后点击继续…"
            className="w-full rounded-xl border border-border bg-surface px-3 py-1.5 text-xs text-text-primary outline-none focus:border-accent"
          />
          <div className="flex flex-wrap items-center justify-end gap-2">
            <button
              type="button"
              data-testid="paused-workflow-discard-btn"
              disabled={busy}
              onClick={() =>
                void onResume({
                  pausedId: payload.id,
                  action: 'discard'
                })
              }
              className="rounded-xl border border-border bg-surface px-3 py-1.5 text-xs font-medium text-text-secondary hover:border-accent/45 hover:text-text-primary disabled:opacity-45"
            >
              放弃此流程
            </button>
            <button
              type="button"
              data-testid="paused-workflow-resume-btn"
              disabled={busy}
              onClick={() =>
                void onResume({
                  pausedId: payload.id,
                  action: 'resume',
                  extraNote: extraNote.trim() || undefined
                })
              }
              className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-[#7855DA] to-[#684BD2] px-3.5 py-1.5 text-xs font-semibold text-white shadow-sm hover:opacity-95 disabled:opacity-45"
            >
              <Play className="h-3.5 w-3.5" />
              继续之前的工作流
            </button>
          </div>
        </div>
      )}
    </div>
  )
}

function formatCompactCount(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) return '0'
  if (tokens >= 1000) {
    const k = tokens / 1000
    return Number.isInteger(k) ? `${k}k` : `${k.toFixed(1)}k`
  }
  return `${Math.round(tokens)}`
}

interface CompactionNoticeCardProps {
  payload: CompactionNoticePayload
}

export const CompactionNoticeCard: React.FC<CompactionNoticeCardProps> = ({ payload }) => {
  const [expanded, setExpanded] = useState(false)
  const beforePct = Math.round(Math.min(100, Math.max(0, payload.beforeRatio * 100)))
  const afterPct = Math.round(Math.min(100, Math.max(0, payload.afterRatio * 100)))

  return (
    <div
      data-testid="compaction-notice-card"
      className="mt-2 rounded-2xl border border-accent/35 bg-gradient-to-br from-surface-raised via-surface-raised to-accent/5 px-3.5 py-2.5 text-xs shadow-xs"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="inline-flex items-center gap-1 rounded-full bg-accent-soft px-2 py-0.5 text-[0.72rem] font-semibold text-accent">
            <Sparkles className="h-3 w-3" />
            {payload.trigger === 'auto' ? '已自动压缩上下文' : '手动压缩上下文 · /compact'}
          </span>
          <span className="font-medium text-text-primary">
            {payload.targetNames.join(' · ')}
          </span>
        </div>

        <span className="tabular-nums text-[0.74rem] text-text-secondary">
          {beforePct}% → <span className="font-semibold text-accent">{afterPct}%</span>（
          {formatCompactCount(payload.beforeTokens)} → {formatCompactCount(payload.afterTokens)} tokens · 归档{' '}
          {payload.compactedTurnCount} 条）
        </span>
      </div>

      {payload.focusInstructions && (
        <div className="mt-1.5 text-[0.74rem] text-text-secondary">
          保留重点：{payload.focusInstructions}
        </div>
      )}

      {payload.summary && (
        <div className="mt-2 border-t border-border/50 pt-1.5">
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="inline-flex items-center gap-1 text-[0.74rem] font-medium text-text-secondary hover:text-accent"
          >
            {expanded ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
            <span>{expanded ? '收起压缩记忆摘要' : '查看保留的记忆摘要'}</span>
          </button>
          {expanded && (
            <div className="mt-1.5 max-h-60 overflow-y-auto whitespace-pre-wrap rounded-xl border border-border/60 bg-surface px-3 py-2 text-[0.75rem] leading-relaxed text-text-secondary">
              {payload.summary}
            </div>
          )}
        </div>
      )}
    </div>
  )
}

function formatFileSizeBytes(bytes?: number): string {
  if (!bytes || !Number.isFinite(bytes) || bytes <= 0) return ''
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

/* 7. DocxDeliverableCard — Default .docx attachment card delivered on writing completion */
interface DocxDeliverableCardProps {
  payload: DocxDeliverablePayload
  onOpenDefault: (filePath: string) => Promise<void> | void
  onCopyFile: (filePath: string) => Promise<void> | void
  onSaveAs: (filePath: string, suggestedName: string) => Promise<void> | void
  onShowInFolder: (filePath: string) => Promise<void> | void
  onCopyPath: (filePath: string) => Promise<void> | void
}

export const DocxDeliverableCard: React.FC<DocxDeliverableCardProps> = ({
  payload,
  onOpenDefault,
  onCopyFile,
  onSaveAs,
  onShowInFolder,
  onCopyPath
}) => {
  const [menuOpen, setMenuOpen] = useState(false)
  const menuWrapRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!menuOpen) return
    const handleOutside = (ev: MouseEvent) => {
      if (menuWrapRef.current && !menuWrapRef.current.contains(ev.target as Node)) {
        setMenuOpen(false)
      }
    }
    const handleKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') setMenuOpen(false)
    }
    document.addEventListener('mousedown', handleOutside)
    document.addEventListener('keydown', handleKey)
    return () => {
      document.removeEventListener('mousedown', handleOutside)
      document.removeEventListener('keydown', handleKey)
    }
  }, [menuOpen])

  const metaParts: string[] = []
  if (payload.chapterCount && payload.chapterCount > 0) {
    metaParts.push(`${payload.chapterCount} 篇`)
  }
  if (payload.wordCount && payload.wordCount > 0) {
    metaParts.push(`约 ${payload.wordCount.toLocaleString()} 字`)
  }
  const sizeLabel = formatFileSizeBytes(payload.sizeBytes)
  if (sizeLabel) metaParts.push(sizeLabel)

  return (
    <div
      data-testid="docx-deliverable-card"
      className="relative mt-3 max-w-md overflow-visible rounded-2xl border border-blue-500/30 bg-gradient-to-br from-surface-raised via-surface-raised to-blue-500/8 shadow-sm transition hover:border-blue-500/55 hover:shadow-md"
    >
      <button
        type="button"
        data-testid="docx-deliverable-open-btn"
        title={`点击使用本机默认软件打开：${payload.filePath}`}
        onClick={() => void onOpenDefault(payload.filePath)}
        className="group flex w-full items-center gap-3 rounded-2xl p-3 pr-11 text-left transition hover:bg-blue-500/5"
      >
        <div className="flex h-11 w-11 shrink-0 flex-col items-center justify-center rounded-xl bg-gradient-to-br from-[#2B6CB0] to-[#1D4ED8] text-white shadow-sm">
          <FileText className="h-4.5 w-4.5" />
          <span className="mt-0.5 text-[0.58rem] font-bold tracking-wider uppercase opacity-95">
            DOCX
          </span>
        </div>

        <div className="min-w-0 flex-1">
          <div className="truncate text-[0.84rem] font-semibold text-text-primary transition group-hover:text-blue-600 dark:group-hover:text-blue-400">
            {payload.fileName}
          </div>
          {metaParts.length > 0 && (
            <div className="mt-0.5 truncate text-[0.74rem] text-text-secondary">
              {metaParts.join(' · ')}
            </div>
          )}
          <div className="mt-0.5 flex items-center gap-1 text-[0.7rem] text-text-muted">
            <ExternalLink className="h-2.5 w-2.5 shrink-0" />
            <span className="truncate">点击使用本机默认软件查看</span>
          </div>
        </div>
      </button>

      {/* Bottom-right corner dropdown trigger (复制文件 / 另存为 / 打开位置等) */}
      <div ref={menuWrapRef} className="absolute right-2 bottom-2 z-20">
        <button
          type="button"
          data-testid="docx-deliverable-menu-btn"
          aria-label="更多文档操作"
          aria-expanded={menuOpen}
          title="更多操作（复制文件、另存为、打开位置）"
          onClick={(e) => {
            e.stopPropagation()
            setMenuOpen((v) => !v)
          }}
          className={`inline-flex h-6 w-6 items-center justify-center rounded-lg border text-text-secondary shadow-xs transition ${
            menuOpen
              ? 'border-accent bg-accent text-on-accent'
              : 'border-border/80 bg-surface/95 hover:border-accent/60 hover:text-accent'
          }`}
        >
          <ChevronDown className={`h-3.5 w-3.5 transition-transform ${menuOpen ? 'rotate-180' : ''}`} />
        </button>

        {menuOpen && (
          <div
            data-testid="docx-deliverable-menu"
            role="menu"
            onClick={(e) => e.stopPropagation()}
            className="absolute right-0 top-full z-40 mt-1.5 w-44 rounded-xl border border-border/90 bg-surface-raised p-1 text-xs shadow-xl backdrop-blur-md"
          >
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setMenuOpen(false)
                void onOpenDefault(payload.filePath)
              }}
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-text-primary transition hover:bg-accent-soft hover:text-accent"
            >
              <ExternalLink className="h-3.5 w-3.5 shrink-0" />
              <span>默认软件打开</span>
            </button>
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setMenuOpen(false)
                void onCopyFile(payload.filePath)
              }}
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-text-primary transition hover:bg-accent-soft hover:text-accent"
            >
              <Copy className="h-3.5 w-3.5 shrink-0" />
              <span>复制文件</span>
            </button>
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setMenuOpen(false)
                void onSaveAs(payload.filePath, payload.fileName)
              }}
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-text-primary transition hover:bg-accent-soft hover:text-accent"
            >
              <Download className="h-3.5 w-3.5 shrink-0" />
              <span>另存为…</span>
            </button>
            <div className="my-1 border-t border-border/60" />
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setMenuOpen(false)
                void onShowInFolder(payload.filePath)
              }}
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-text-secondary transition hover:bg-accent-soft hover:text-accent"
            >
              <FolderOpen className="h-3.5 w-3.5 shrink-0" />
              <span>在文件夹中显示</span>
            </button>
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setMenuOpen(false)
                void onCopyPath(payload.filePath)
              }}
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-text-secondary transition hover:bg-accent-soft hover:text-accent"
            >
              <Link2 className="h-3.5 w-3.5 shrink-0" />
              <span>复制文件路径</span>
            </button>
          </div>
        )}
      </div>
    </div>
  )
}
