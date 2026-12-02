import React, { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { AlertTriangle, BookOpen, Clapperboard, Lock, Send, Unlock, X, Zap } from 'lucide-react'
import type {
  ChapterAllocationMode,
  CreationMode,
  DeliveryBatchMode,
  ProseReviewTiming,
  ReviewMode,
  SubTemplateId,
  WorldOutlineReviewPolicy
} from '@shared/types'
import {
  CHAPTER_ALLOCATION_OPTIONS,
  CREATION_MODE_META,
  DELIVERY_BATCH_OPTIONS,
  PROSE_REVIEW_TIMING_OPTIONS,
  REVIEW_MODE_OPTIONS,
  WORD_COUNT_PRESETS,
  WORD_COUNT_TOLERANCE_OPTIONS,
  WORLD_OUTLINE_REVIEW_POLICY_OPTIONS,
  buildSpecChangePrompt,
  buildWordCountDirective,
  computeChapterAllocationSummary,
  formatWordCountLabel,
  formatWordCountToleranceLabel,
  formatWordCountToleranceShort,
  getModeLabel,
  getReviewModeLabel,
  getSubTemplateLabel,
  getWritingStyleLabel,
  getWritingStyleOptionsForMode,
  getWritingStyleOptionsWithSelection,
  type CreationSpecSnapshot
} from '@shared/creation-spec'

export {
  REVIEW_MODE_OPTIONS,
  WORD_COUNT_PRESETS,
  WORD_COUNT_TOLERANCE_OPTIONS,
  buildSpecChangePrompt,
  buildWordCountDirective,
  formatWordCountLabel,
  formatWordCountToleranceLabel,
  formatWordCountToleranceShort,
  getModeLabel,
  getReviewModeLabel,
  getSubTemplateLabel,
  getWritingStyleLabel,
  getWritingStyleOptionsForMode,
  type CreationSpecSnapshot
}

const MODE_ICON_MAP: Record<CreationMode, React.FC<{ className?: string }>> = {
  'long-novel': BookOpen,
  'short-webnovel': Zap,
  'drama-script': Clapperboard
}

export const CREATION_MODE_OPTIONS: Array<{
  id: CreationMode
  label: string
  icon: React.FC<{ className?: string }>
  subTemplates: Array<{ id: SubTemplateId; label: string; hint: string }>
}> = CREATION_MODE_META.map((m) => ({
  ...m,
  icon: MODE_ICON_MAP[m.id]
}))

interface CreationSpecModalProps {
  open: boolean
  initialSpec: CreationSpecSnapshot
  onClose: () => void
  onConfirmAndSend: (nextSpec: CreationSpecSnapshot, promptText: string) => void
}

export const CreationSpecModal: React.FC<CreationSpecModalProps> = ({
  open,
  initialSpec,
  onClose,
  onConfirmAndSend
}) => {
  const [nextMode, setNextMode] = useState<CreationMode>(initialSpec.mode)
  const [nextSubTemplate, setNextSubTemplate] = useState<SubTemplateId>(initialSpec.subTemplate)
  const [nextWordCount, setNextWordCount] = useState<number>(initialSpec.targetWordCount)
  const [wordInput, setWordInput] = useState<string>(String(initialSpec.targetWordCount))
  const [nextToleranceMode, setNextToleranceMode] = useState<NonNullable<CreationSpecSnapshot['wordCountToleranceMode']>>(
    initialSpec.wordCountToleranceMode || 'pm-10'
  )
  const [nextTolerancePct, setNextTolerancePct] = useState<number>(initialSpec.wordCountTolerancePct || 15)
  const [nextDeliveryBatchMode, setNextDeliveryBatchMode] = useState<DeliveryBatchMode>(
    initialSpec.deliveryBatchMode || 'full-work'
  )
  const [nextDeliveryChapters, setNextDeliveryChapters] = useState<number>(
    initialSpec.deliveryChapterCount || 3
  )
  const [nextAllocMode, setNextAllocMode] = useState<ChapterAllocationMode>(
    initialSpec.chapterAllocationMode || 'auto'
  )
  const [nextPlannedChapters, setNextPlannedChapters] = useState<number>(
    initialSpec.plannedChapterCount || 30
  )
  const [nextWordsPerChapter, setNextWordsPerChapter] = useState<number>(
    initialSpec.wordsPerChapter || 3000
  )
  const [nextReview, setNextReview] = useState<ReviewMode>(initialSpec.reviewMode)
  const [nextWoReviewPolicy, setNextWoReviewPolicy] = useState<WorldOutlineReviewPolicy>(
    initialSpec.worldOutlineReviewPolicy || 'follow'
  )
  const [nextProseTiming, setNextProseTiming] = useState<ProseReviewTiming>(
    initialSpec.proseReviewTiming || 'after-complete'
  )
  const [nextStyle, setNextStyle] = useState<string>(initialSpec.writingStyle || 'auto')
  const [nextStyleCustom, setNextStyleCustom] = useState<string>(initialSpec.writingStyleCustom || '')
  const [extraNote, setExtraNote] = useState('')
  const [promptText, setPromptText] = useState('')
  const [promptDirty, setPromptDirty] = useState(false)
  const [warnHovered, setWarnHovered] = useState(false)
  const wasOpenRef = useRef(false)

  useEffect(() => {
    const justOpened = open && !wasOpenRef.current
    wasOpenRef.current = open
    if (!justOpened) return
    setNextMode(initialSpec.mode)
    setNextSubTemplate(initialSpec.subTemplate)
    setNextWordCount(initialSpec.targetWordCount)
    setWordInput(String(initialSpec.targetWordCount))
    setNextToleranceMode(initialSpec.wordCountToleranceMode || 'pm-10')
    setNextTolerancePct(initialSpec.wordCountTolerancePct || 15)
    setNextDeliveryBatchMode(initialSpec.deliveryBatchMode || 'full-work')
    setNextDeliveryChapters(initialSpec.deliveryChapterCount || 3)
    setNextAllocMode(initialSpec.chapterAllocationMode || 'auto')
    setNextPlannedChapters(initialSpec.plannedChapterCount || 30)
    setNextWordsPerChapter(initialSpec.wordsPerChapter || 3000)
    setNextReview(initialSpec.reviewMode)
    setNextWoReviewPolicy(initialSpec.worldOutlineReviewPolicy || 'follow')
    setNextProseTiming(initialSpec.proseReviewTiming || 'after-complete')
    setNextStyle(initialSpec.writingStyle || 'auto')
    setNextStyleCustom(initialSpec.writingStyleCustom || '')
    setExtraNote('')
    setPromptDirty(false)
    setPromptText(
      buildSpecChangePrompt({
        prev: initialSpec,
        next: initialSpec
      })
    )
  }, [open, initialSpec])

  const draftSpec: CreationSpecSnapshot = useMemo(
    () => ({
      mode: nextMode,
      subTemplate: nextSubTemplate,
      targetWordCount: nextWordCount,
      wordCountToleranceMode: nextToleranceMode,
      wordCountTolerancePct: nextToleranceMode === 'pm-custom' ? nextTolerancePct : undefined,
      deliveryBatchMode: nextDeliveryBatchMode,
      deliveryChapterCount:
        nextDeliveryBatchMode === 'custom-chapters' ? nextDeliveryChapters : undefined,
      chapterAllocationMode: nextAllocMode,
      plannedChapterCount:
        nextAllocMode === 'by-chapter-count' ? nextPlannedChapters : undefined,
      wordsPerChapter:
        nextAllocMode === 'by-words-per-chapter' ? nextWordsPerChapter : undefined,
      reviewMode: nextReview,
      worldOutlineReviewPolicy: nextWoReviewPolicy,
      proseReviewTiming: nextProseTiming,
      writingStyle: nextStyle,
      writingStyleCustom: nextStyle === 'custom' ? nextStyleCustom : ''
    }),
    [
      nextMode,
      nextSubTemplate,
      nextWordCount,
      nextToleranceMode,
      nextTolerancePct,
      nextDeliveryBatchMode,
      nextDeliveryChapters,
      nextAllocMode,
      nextPlannedChapters,
      nextWordsPerChapter,
      nextReview,
      nextWoReviewPolicy,
      nextProseTiming,
      nextStyle,
      nextStyleCustom
    ]
  )

  useEffect(() => {
    if (!open || promptDirty) return
    setPromptText(
      buildSpecChangePrompt({
        prev: initialSpec,
        next: draftSpec,
        extraNote
      })
    )
  }, [open, promptDirty, initialSpec, draftSpec, extraNote])

  if (!open) return null

  const activeModeObj =
    CREATION_MODE_OPTIONS.find((m) => m.id === nextMode) ?? CREATION_MODE_OPTIONS[0]
  const styleOptions = getWritingStyleOptionsWithSelection(nextMode, nextStyle, nextStyleCustom)

  return createPortal(
    <div
      onClick={onClose}
      className="no-drag fixed inset-0 z-[80] flex items-center justify-center bg-black/45 p-4 backdrop-blur-xs"
    >
      <div
        data-testid="creation-spec-edit-modal"
        role="dialog"
        aria-label="解锁并修改创作配置"
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[88vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-border bg-surface-raised text-text-primary shadow-2xl"
      >
        <div className="flex items-center justify-between border-b border-border/80 bg-surface px-5 py-3.5">
          <div className="flex items-center gap-2">
            <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-accent-soft text-accent">
              <Unlock className="h-4 w-4" />
            </span>
            <div>
              <h3 className="text-sm font-bold text-text-primary">解锁修改创作规格</h3>
              <p className="text-xs text-text-muted">
                确认后将锁定新规格，并自动整理成变更提示词发送给主控 Agent
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-text-muted hover:bg-surface-raised hover:text-text-primary"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto p-5 text-xs">
          {/* 1. 作品类型 */}
          <div className="space-y-1.5">
            <div className="font-semibold text-text-secondary">作品类型</div>
            <div className="flex flex-wrap gap-2">
              {CREATION_MODE_OPTIONS.map((opt) => {
                const Icon = opt.icon
                const active = nextMode === opt.id
                return (
                  <button
                    key={opt.id}
                    type="button"
                    data-testid={`spec-modal-mode-${opt.id}`}
                    onClick={() => {
                      setNextMode(opt.id)
                      setNextSubTemplate(opt.subTemplates[0].id)
                      const nextStyles = getWritingStyleOptionsForMode(opt.id)
                      if (!nextStyles.some((s) => s.id === nextStyle)) {
                        setNextStyle('auto')
                      }
                      setPromptDirty(false)
                    }}
                    className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 font-medium transition ${
                      active
                        ? 'border-accent bg-accent text-on-accent shadow-sm'
                        : 'border-border bg-surface text-text-secondary hover:border-accent/40 hover:text-text-primary'
                    }`}
                  >
                    <Icon className="h-3.5 w-3.5" />
                    <span>{opt.label}</span>
                  </button>
                )
              })}
            </div>
          </div>

          {/* 2. 风格与流派模板 */}
          <div className="space-y-1.5">
            <div className="font-semibold text-text-secondary">风格与流派模板</div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              {activeModeObj.subTemplates.map((st) => {
                const active = nextSubTemplate === st.id
                return (
                  <button
                    key={st.id}
                    type="button"
                    onClick={() => {
                      setNextSubTemplate(st.id)
                      setPromptDirty(false)
                    }}
                    className={`rounded-xl border p-2.5 text-left transition ${
                      active
                        ? 'border-accent bg-accent-soft/80 text-accent shadow-sm'
                        : 'border-border bg-surface text-text-secondary hover:border-accent/40 hover:text-text-primary'
                    }`}
                  >
                    <div className="font-semibold">{st.label}</div>
                    <div className="mt-0.5 text-[0.75rem] opacity-80">{st.hint}</div>
                  </button>
                )
              })}
            </div>
          </div>

          {/* 2.5 文风设定（Skill 预设矩阵 + 自定义） */}
          <div className="space-y-1.5">
            <div className="font-semibold text-text-secondary">文风设定（依据 Skill 规范定调）</div>
            <select
              aria-label="选择文风"
              value={nextStyle}
              onChange={(e) => {
                setNextStyle(e.target.value)
                setPromptDirty(false)
              }}
              className="h-9 w-full rounded-xl border border-border bg-surface px-3 text-xs text-text-primary outline-none focus:border-accent"
            >
              {styleOptions.map((st) => (
                <option key={st.id} value={st.id}>
                  {st.label} — {st.hint}
                </option>
              ))}
            </select>
            {nextStyle === 'custom' && (
              <input
                type="text"
                value={nextStyleCustom}
                onChange={(e) => {
                  setNextStyleCustom(e.target.value)
                  setPromptDirty(false)
                }}
                placeholder="填写自定义文风要求（若留空，写作前将向你二次确认，未回复则由作者 Agent 自主决定）"
                className="h-9 w-full rounded-xl border border-accent/45 bg-surface px-3 text-xs text-text-primary outline-none focus:border-accent"
              />
            )}
          </div>

          {/* 3. 目标体量 + 预设审查 */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <div className="font-semibold text-text-secondary">目标体量</div>
              <div className="flex flex-wrap items-center gap-1.5">
                {WORD_COUNT_PRESETS.map((preset) => (
                  <button
                    key={preset.value}
                    type="button"
                    onClick={() => {
                      setNextWordCount(preset.value)
                      setWordInput(String(preset.value))
                      setPromptDirty(false)
                    }}
                    className={`rounded-lg border px-2.5 py-1 text-xs font-medium transition ${
                      nextWordCount === preset.value
                        ? 'border-accent bg-accent-soft text-accent'
                        : 'border-border bg-surface text-text-secondary hover:border-accent/40'
                    }`}
                  >
                    {preset.label}
                  </button>
                ))}
                <div className="inline-flex items-center rounded-lg border border-border bg-surface px-2 py-1">
                  <input
                    type="number"
                    min={1000}
                    step={5000}
                    value={wordInput}
                    onChange={(e) => {
                      setWordInput(e.target.value)
                      const parsed = Number(e.target.value)
                      if (Number.isFinite(parsed) && parsed >= 500) {
                        setNextWordCount(parsed)
                        setPromptDirty(false)
                      }
                    }}
                    className="w-20 bg-transparent text-right text-xs text-text-primary outline-none"
                  />
                  <span className="ml-1 text-xs text-text-muted">字</span>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-1.5 pt-1">
                <select
                  aria-label="体量浮动规则"
                  value={nextToleranceMode}
                  onChange={(e) => {
                    setNextToleranceMode(e.target.value as NonNullable<CreationSpecSnapshot['wordCountToleranceMode']>)
                    setPromptDirty(false)
                  }}
                  className="h-8 rounded-lg border border-border bg-surface px-2 text-xs text-text-primary outline-none focus:border-accent"
                >
                  {WORD_COUNT_TOLERANCE_OPTIONS.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      {opt.label}
                    </option>
                  ))}
                </select>
                {nextToleranceMode === 'pm-custom' && (
                  <div className="inline-flex h-8 items-center rounded-lg border border-border bg-surface px-2">
                    <span className="text-xs text-text-muted">±</span>
                    <input
                      type="number"
                      min={1}
                      max={200}
                      value={nextTolerancePct}
                      onChange={(e) => {
                        const n = Number(e.target.value)
                        if (Number.isFinite(n) && n >= 1) {
                          setNextTolerancePct(Math.min(200, Math.round(n)))
                          setPromptDirty(false)
                        }
                      }}
                      className="w-12 bg-transparent text-right text-xs text-text-primary outline-none"
                    />
                    <span className="ml-0.5 text-xs text-text-muted">%</span>
                  </div>
                )}
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center gap-1.5 font-semibold text-text-secondary">
                <span>预设审查级别</span>
                {nextReview === 'advanced' && (
                  <span
                    className="relative inline-flex cursor-help items-center text-amber-500"
                    onMouseEnter={() => setWarnHovered(true)}
                    onMouseLeave={() => setWarnHovered(false)}
                    title="该模式下消耗较高"
                  >
                    <AlertTriangle className="h-3.5 w-3.5" />
                    {warnHovered && (
                      <span className="pointer-events-none absolute bottom-full left-1/2 z-[95] mb-1.5 -translate-x-1/2 whitespace-nowrap rounded-lg bg-[#24262e] px-2.5 py-1 text-xs font-medium text-white shadow-lg">
                        该模式下消耗较高
                      </span>
                    )}
                  </span>
                )}
              </div>
              <div className="inline-flex items-center rounded-xl border border-border bg-surface p-0.5">
                {REVIEW_MODE_OPTIONS.map((r) => (
                  <button
                    key={r.id}
                    type="button"
                    onClick={() => {
                      setNextReview(r.id)
                      setPromptDirty(false)
                    }}
                    className={`rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                      nextReview === r.id
                        ? 'bg-accent text-on-accent'
                        : 'text-text-secondary hover:text-text-primary'
                    }`}
                  >
                    {r.label}
                  </button>
                ))}
              </div>
              <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
                <div className="space-y-1">
                  <div className="text-[0.75rem] font-medium text-text-muted">大纲 / 世界观审查</div>
                  <div className="flex flex-wrap gap-1">
                    {WORLD_OUTLINE_REVIEW_POLICY_OPTIONS.map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        title={opt.hint}
                        data-testid={`spec-modal-wo-review-${opt.id}`}
                        onClick={() => {
                          setNextWoReviewPolicy(opt.id)
                          setPromptDirty(false)
                        }}
                        className={`rounded-lg border px-2 py-1 text-[0.75rem] font-medium transition ${
                          nextWoReviewPolicy === opt.id
                            ? 'border-accent bg-accent text-on-accent'
                            : 'border-border bg-surface text-text-secondary hover:border-accent/40'
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="space-y-1">
                  <div className="text-[0.75rem] font-medium text-text-muted">正文审查时机</div>
                  <div className="flex flex-wrap gap-1">
                    {PROSE_REVIEW_TIMING_OPTIONS.map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        title={opt.hint}
                        data-testid={`spec-modal-prose-timing-${opt.id}`}
                        onClick={() => {
                          setNextProseTiming(opt.id)
                          setPromptDirty(false)
                        }}
                        className={`rounded-lg border px-2 py-1 text-[0.75rem] font-medium transition ${
                          nextProseTiming === opt.id
                            ? 'border-accent bg-accent text-on-accent'
                            : 'border-border bg-surface text-text-secondary hover:border-accent/40'
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* 3.5 交付验收方式与章节分配（二选一） */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <div className="font-semibold text-text-secondary">交付验收方式</div>
              <div className="flex flex-wrap items-center gap-1.5">
                {DELIVERY_BATCH_OPTIONS.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    data-testid={`spec-modal-batch-${opt.id}`}
                    onClick={() => {
                      setNextDeliveryBatchMode(opt.id)
                      setPromptDirty(false)
                    }}
                    className={`rounded-lg border px-2.5 py-1.5 text-xs font-medium transition ${
                      nextDeliveryBatchMode === opt.id
                        ? 'border-accent bg-accent text-on-accent'
                        : 'border-border bg-surface text-text-secondary hover:border-accent/40'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
                {nextDeliveryBatchMode === 'custom-chapters' && (
                  <div className="inline-flex items-center gap-1 rounded-lg border border-border bg-surface px-2 py-1">
                    <span className="text-text-muted">先写</span>
                    <input
                      type="number"
                      min={1}
                      max={100}
                      value={nextDeliveryChapters}
                      onChange={(e) => {
                        const n = Number(e.target.value)
                        if (Number.isFinite(n) && n >= 1) {
                          setNextDeliveryChapters(Math.min(100, Math.round(n)))
                          setPromptDirty(false)
                        }
                      }}
                      className="w-12 bg-transparent text-right text-xs text-text-primary outline-none"
                    />
                    <span className="text-text-muted">章</span>
                  </div>
                )}
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-text-secondary">章节字数分配（二选一）</span>
                <span className="text-[0.72rem] text-accent">
                  {
                    computeChapterAllocationSummary({
                      targetWordCount: nextWordCount,
                      chapterAllocationMode: nextAllocMode,
                      plannedChapterCount: nextPlannedChapters,
                      wordsPerChapter: nextWordsPerChapter
                    }).label
                  }
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <select
                  aria-label="章节字数分配模式"
                  value={nextAllocMode}
                  onChange={(e) => {
                    setNextAllocMode(e.target.value as ChapterAllocationMode)
                    setPromptDirty(false)
                  }}
                  className="h-8 min-w-[140px] flex-1 rounded-lg border border-border bg-surface px-2 text-xs text-text-primary outline-none focus:border-accent"
                >
                  {CHAPTER_ALLOCATION_OPTIONS.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      {opt.label}
                    </option>
                  ))}
                </select>
                {nextAllocMode === 'by-chapter-count' && (
                  <div className="inline-flex h-8 items-center gap-1 rounded-lg border border-border bg-surface px-2">
                    <input
                      type="number"
                      min={1}
                      max={2000}
                      value={nextPlannedChapters}
                      onChange={(e) => {
                        const n = Number(e.target.value)
                        if (Number.isFinite(n) && n >= 1) {
                          setNextPlannedChapters(Math.min(2000, Math.round(n)))
                          setPromptDirty(false)
                        }
                      }}
                      className="w-14 bg-transparent text-right text-xs text-text-primary outline-none"
                    />
                    <span className="text-text-muted">章</span>
                  </div>
                )}
                {nextAllocMode === 'by-words-per-chapter' && (
                  <div className="inline-flex h-8 items-center gap-1 rounded-lg border border-border bg-surface px-2">
                    <input
                      type="number"
                      min={300}
                      max={50000}
                      step={500}
                      value={nextWordsPerChapter}
                      onChange={(e) => {
                        const n = Number(e.target.value)
                        if (Number.isFinite(n) && n >= 300) {
                          setNextWordsPerChapter(Math.min(50000, Math.round(n)))
                          setPromptDirty(false)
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

          {/* 4. 补充说明 */}
          <div className="space-y-1.5">
            <label className="block font-semibold text-text-secondary">补充调整说明（可选）</label>
            <input
              type="text"
              value={extraNote}
              onChange={(e) => {
                setExtraNote(e.target.value)
                setPromptDirty(false)
              }}
              placeholder="例如：希望加快前三章节奏，减少旁白铺垫，突出双强对手戏..."
              className="h-9 w-full rounded-xl border border-border bg-surface px-3 text-xs text-text-primary outline-none focus:border-accent"
            />
          </div>

          {/* 5. 自动编辑的变更提示词预览 */}
          <div className="space-y-1.5 rounded-xl border border-border bg-surface p-3">
            <div className="flex items-center justify-between">
              <span className="inline-flex items-center gap-1 font-semibold text-accent">
                <Lock className="h-3 w-3" />
                将自动发送给主控 Agent 的配置变更提示词
              </span>
              {promptDirty && (
                <button
                  type="button"
                  onClick={() => {
                    setPromptDirty(false)
                    setPromptText(
                      buildSpecChangePrompt({
                        prev: initialSpec,
                        next: draftSpec,
                        extraNote
                      })
                    )
                  }}
                  className="text-xs font-medium text-accent hover:underline"
                >
                  重置自动生成文案
                </button>
              )}
            </div>
            <textarea
              data-testid="spec-change-prompt-preview"
              rows={5}
              value={promptText}
              onChange={(e) => {
                setPromptDirty(true)
                setPromptText(e.target.value)
              }}
              className="w-full resize-y rounded-lg border border-border/80 bg-surface-raised p-2.5 text-xs leading-relaxed text-text-primary outline-none focus:border-accent"
            />
          </div>
        </div>

        <div className="flex items-center justify-end gap-2.5 border-t border-border/80 bg-surface px-5 py-3">
          <button
            type="button"
            onClick={onClose}
            className="h-9 rounded-xl border border-border bg-surface-raised px-4 text-xs font-medium text-text-secondary hover:border-accent/40 hover:text-text-primary"
          >
            取消
          </button>
          <button
            type="button"
            data-testid="confirm-spec-edit-send-btn"
            disabled={!promptText.trim()}
            onClick={() => {
              onConfirmAndSend(draftSpec, promptText.trim())
            }}
            className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-gradient-to-r from-[#7855DA] to-[#684BD2] px-4 text-xs font-semibold text-white shadow-sm hover:opacity-95 disabled:opacity-45"
          >
            <Send className="h-3.5 w-3.5" />
            <span>发送</span>
          </button>
        </div>
      </div>
    </div>,
    document.body
  )
}
