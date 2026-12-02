import type {
  ChapterAllocationMode,
  CreationMode,
  DeliveryBatchMode,
  ProseReviewTiming,
  ReviewMode,
  SubTemplateId,
  WordCountToleranceMode,
  WorldOutlineReviewPolicy
} from './types'

export interface CreationSpecSnapshot {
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
  reviewMode: ReviewMode
  worldOutlineReviewPolicy?: WorldOutlineReviewPolicy
  proseReviewTiming?: ProseReviewTiming
  writingStyle?: string
  writingStyleCustom?: string
}

export const DELIVERY_BATCH_OPTIONS: Array<{ id: DeliveryBatchMode; label: string; hint: string }> = [
  { id: 'full-work', label: '一次写全文', hint: '一轮流水线连续推进全部规划章节并统一验收' },
  { id: 'custom-chapters', label: '自定义写几章验收', hint: '先写指定前 N 章落盘并经审查后暂停验收' }
]

export const CHAPTER_ALLOCATION_OPTIONS: Array<{ id: ChapterAllocationMode; label: string }> = [
  { id: 'auto', label: '由 Agent 自动规划' },
  { id: 'by-chapter-count', label: '指定总章节数（自动算每章字数）' },
  { id: 'by-words-per-chapter', label: '指定每章字数（自动算总章节数）' }
]

export function computeChapterAllocationSummary(params: {
  targetWordCount: number
  chapterAllocationMode?: ChapterAllocationMode
  plannedChapterCount?: number
  wordsPerChapter?: number
}): {
  mode: ChapterAllocationMode
  chapterCount?: number
  wordsPerChapter?: number
  label: string
} {
  const totalWords = Math.max(500, Math.round(params.targetWordCount || 10000))
  const allocMode = params.chapterAllocationMode ?? 'auto'
  if (allocMode === 'by-chapter-count') {
    const ch = Math.max(1, Math.min(2000, Math.round(params.plannedChapterCount || 10)))
    const perCh = Math.max(300, Math.round(totalWords / ch))
    return {
      mode: allocMode,
      chapterCount: ch,
      wordsPerChapter: perCh,
      label: `共 ${ch} 章 · 约 ${perCh.toLocaleString()} 字/章`
    }
  }
  if (allocMode === 'by-words-per-chapter') {
    const perCh = Math.max(300, Math.min(50000, Math.round(params.wordsPerChapter || 3000)))
    const ch = Math.max(1, Math.round(totalWords / perCh))
    return {
      mode: allocMode,
      chapterCount: ch,
      wordsPerChapter: perCh,
      label: `约 ${ch} 章 · 每章约 ${perCh.toLocaleString()} 字`
    }
  }
  return {
    mode: 'auto',
    label: '章节数与单章字数由 Agent 按节奏自动规划'
  }
}

export function buildChapterDeliveryDirective(params: {
  targetWordCount: number
  deliveryBatchMode?: DeliveryBatchMode
  deliveryChapterCount?: number
  chapterAllocationMode?: ChapterAllocationMode
  plannedChapterCount?: number
  wordsPerChapter?: number
  proseReviewTiming?: ProseReviewTiming
}): string {
  const batchMode = params.deliveryBatchMode ?? 'full-work'
  const batchLine =
    batchMode === 'custom-chapters'
      ? `交付验收节奏：自定义分段交付——本轮先撰写并落盘前 ${Math.max(
          1,
          Math.min(100, Math.round(params.deliveryChapterCount || 3))
        )} 章，完成后交付给作者验收，再继续后续章节。`
      : '交付验收节奏：一次写全文——按规划结构完整写出全部目标章节并统一交付。'

  const alloc = computeChapterAllocationSummary(params)
  const allocLine =
    alloc.mode === 'by-chapter-count'
      ? `章节篇幅分配：作者指定总计 ${alloc.chapterCount} 章；依据总目标字数 ${Math.round(
          params.targetWordCount || 10000
        ).toLocaleString()} 字，请严格按每章约 ${alloc.wordsPerChapter?.toLocaleString()} 字分配各章剧情体量。`
      : alloc.mode === 'by-words-per-chapter'
        ? `章节篇幅分配：作者指定单章目标约 ${alloc.wordsPerChapter?.toLocaleString()} 字；依据总目标字数 ${Math.round(
            params.targetWordCount || 10000
          ).toLocaleString()} 字，请统筹规划为约 ${alloc.chapterCount} 章。`
        : '章节篇幅分配：结合总目标字数与模板节奏，由大纲/作者合理拆解章节数量与单章字数。'

  const timingLine =
    params.proseReviewTiming === 'per-chapter'
      ? '正文审查时机：每章写完检查一次——每完成一章即进行一次检查/审查，通过后再继续下一章。'
      : '正文审查时机：完整写完后审查——不强制每章单独审查，完整写完本轮全部目标章节后再统一执行审查。'

  return `${batchLine}\n${allocLine}\n${timingLine}`
}

export type PipelinePromptStage = 'world' | 'outline' | 'writer'

/**
 * Stage-scoped delivery and scale directive so World & Outline engineers never
 * mistake the Writer's chapter-batch goal ("先撰写并落盘前 N 章") for a
 * command to write chapters or outlines out of role boundary.
 */
export function buildStageDeliveryDirective(
  params: {
    targetWordCount: number
    deliveryBatchMode?: DeliveryBatchMode
    deliveryChapterCount?: number
    chapterAllocationMode?: ChapterAllocationMode
    plannedChapterCount?: number
    wordsPerChapter?: number
    proseReviewTiming?: ProseReviewTiming
  },
  stage: PipelinePromptStage
): string {
  if (stage === 'writer') {
    return buildChapterDeliveryDirective(params)
  }

  const totalWords = Math.round(params.targetWordCount || 10000)
  const alloc = computeChapterAllocationSummary(params)

  if (stage === 'world') {
    return [
      `全书规模参考：总目标体量约 ${totalWords.toLocaleString()} 字（${alloc.label}）。该体量信息仅用于评估世界观复杂度、核心势力数量与设定颗粒度。`,
      '严格职责边界：你只负责搭建世界观规则、力量/代价体系、阵营与核心资产表；严禁编写分章/分集剧情大纲，严禁撰写任何小说正文或剧本台词。'
    ].join('\n')
  }

  const allocLine =
    alloc.mode === 'by-chapter-count'
      ? `章节篇幅规划：全书总计 ${alloc.chapterCount} 章，依据总目标字数 ${totalWords.toLocaleString()} 字，按每章约 ${alloc.wordsPerChapter?.toLocaleString()} 字规划各章信息密度与情节体量。`
      : alloc.mode === 'by-words-per-chapter'
        ? `章节篇幅规划：单章目标约 ${alloc.wordsPerChapter?.toLocaleString()} 字，依据总目标字数 ${totalWords.toLocaleString()} 字，统筹规划全书约 ${alloc.chapterCount} 章。`
        : `章节篇幅规划：结合总目标字数约 ${totalWords.toLocaleString()} 字与作品节奏，合理拆解全书章节数量与单章体量。`

  const batchMode = params.deliveryBatchMode ?? 'full-work'
  const chCount = Math.max(1, Math.min(100, Math.round(params.deliveryChapterCount || 3)))
  const focusLine =
    batchMode === 'custom-chapters'
      ? `重点拆解范围：本轮后续正文将先交付前 ${chCount} 章，请确保全书整体脉络完整的同时，对前 ${chCount} 章拆出更细的剧情节拍、冲突升级与章末钩子。`
      : ''

  return [
    allocLine,
    focusLine,
    '严格职责边界：你只负责故事架构、分章/分集大纲与篇幅节奏规划；严禁代写完整正文或具体对白稿。'
  ]
    .filter(Boolean)
    .join('\n')
}

export interface WritingStyleOption {
  id: string
  label: string
  hint: string
}

export const CREATION_MODE_META: Array<{
  id: CreationMode
  label: string
  subTemplates: Array<{ id: SubTemplateId; label: string; hint: string }>
}> = [
  {
    id: 'long-novel',
    label: '长文小说',
    subTemplates: [
      { id: 'long-webnovel', label: '商业连载长篇网文', hint: '长篇连载节奏与四表防崩体系 5万–200万字+' },
      { id: 'long-standard', label: '传统出版长篇', hint: '小说三件套 · 六层大纲' },
      { id: 'long-deep', label: '深度制度推演', hint: '厚重世界观与因果推演' }
    ]
  },
  {
    id: 'short-webnovel',
    label: '短篇网文',
    subTemplates: [
      { id: 'short-flash', label: '超短篇脑洞', hint: '0.8–3万字 强反转情绪流短篇' },
      { id: 'short-microdrama', label: '微短剧式短中篇', hint: '2–5万字 强卡点反转' }
    ]
  },
  {
    id: 'drama-script',
    label: 'AI 剧本',
    subTemplates: [
      { id: 'drama-ai-real', label: '仿真人 AI 短剧', hint: '高表现力控算力分集' },
      { id: 'drama-comic', label: '高奇观 AI 漫剧', hint: '多季高燃奇观漫剧' },
      { id: 'drama-shadiao', label: '高频反转沙雕短剧', hint: '高频笑点与反转节奏' }
    ]
  }
]

const AUTO_STYLE_OPTION: WritingStyleOption = {
  id: 'auto',
  label: '跟随 Skill 自动',
  hint: '按当前创作模板对应的 Skill 规范自动定调'
}

const CUSTOM_STYLE_OPTION: WritingStyleOption = {
  id: 'custom',
  label: '自定义',
  hint: '自由输入文风要求；若留空则在动笔前二次确认，仍未回复由作者自主决定'
}

const LONG_NOVEL_STYLES: WritingStyleOption[] = [
  { id: 'cold-sketch', label: '冷硬白描', hint: '短句精准、少修饰，重器物感与利落动词（权谋/硬科幻/刑侦/战争）' },
  { id: 'cool-restraint', label: '清冷克制叙事', hint: '呼吸舒缓、留白多于倾诉，情绪藏于动作与细节（严肃/救赎/日常）' },
  { id: 'fast-propulsion', label: '快节奏强推进', hint: '短段气口与密集情绪筹码，反击利落（悬疑急攻/升级破局）' },
  { id: 'classical-hearth', label: '古典雅致烟火', hint: '长短错落、物候礼数与话留三分（架空历史/古言/世家群像）' },
  { id: 'suspense-psych', label: '悬疑冷峻心理', hint: '限知蓄压、微细节反常与骤切短句（推理/怪谈/心理惊悚）' },
  { id: 'lightnovel-elastic', label: '轻小说灵动', hint: '轻快有弹性、反差感与自然接梗（奇幻冒险/反套路脑洞）' },
  { id: 'market-realism', label: '市井现实质感', hint: '朴实筋道、行话口语与烟火人情（年代/行业/家族浮沉）' },
  { id: 'epic-ensemble', label: '史诗厚重群像', hint: '句法沉稳、叙述饱满、多 POV 声口分明（奇幻史诗/多线长篇）' }
]

const SHORT_WEBNOVEL_STYLES: WritingStyleOption[] = [
  { id: 'short-dialogue', label: '强对话交锋', hint: '短促台词交锋 + 动作神态锚点（职场家庭对抗/爽点反转）' },
  { id: 'short-first-person', label: '第一人称强叙述', hint: '强烈主观口吻 + 犀利吐槽 + 密集翻转' },
  { id: 'short-rules', label: '规则悬疑信息流', hint: '冷峻观察 + 规则条目与细思极恐破绽（规则怪谈/无限流）' },
  { id: 'fast-propulsion', label: '快节奏强推进', hint: '竖屏短段强气口，钩子密集推进' },
  { id: 'suspense-psych', label: '悬疑冷峻心理', hint: '限知蓄压、微细节反常与陡然反转' },
  { id: 'lightnovel-elastic', label: '轻小说灵动', hint: '明快反套路吐槽与节奏弹性' }
]

const DRAMA_SCRIPT_STYLES: WritingStyleOption[] = [
  { id: 'drama-realistic-dialogue', label: '写实电影口型对白', hint: '强现场口型对白推进（旁白 OS ≤ 20%）' },
  { id: 'drama-comic-spectacle', label: '高燃漫剧快切', hint: '高奇观视效锚点 + 高频爽点卡点节奏' },
  { id: 'drama-shadiao-twist', label: '沙雕高频反转', hint: '高密度吐槽、魔性节奏与荒诞反转' }
]

export const WORD_COUNT_TOLERANCE_OPTIONS: Array<{
  id: WordCountToleranceMode
  label: string
  shortLabel: string
}> = [
  { id: 'pm-10', label: '允许上下浮动 ±10%', shortLabel: '±10%' },
  { id: 'pm-20', label: '允许上下浮动 ±20%', shortLabel: '±20%' },
  { id: 'pm-custom', label: '自定义上下浮动 %', shortLabel: '自定义%' },
  { id: 'at-least', label: '只允许更多（不少于目标）', shortLabel: '不少于目标' },
  { id: 'at-most', label: '不得超过目标字数', shortLabel: '不超过目标' },
  { id: 'unlimited', label: '不限字数', shortLabel: '不限' }
]

export function formatWordCountToleranceLabel(
  mode: WordCountToleranceMode = 'pm-10',
  pct?: number
): string {
  if (mode === 'pm-custom') {
    const clean = Math.max(1, Math.min(200, Math.round(pct || 15)))
    return `允许上下浮动 ±${clean}%`
  }
  return WORD_COUNT_TOLERANCE_OPTIONS.find((o) => o.id === mode)?.label ?? '允许上下浮动 ±10%'
}

export function formatWordCountToleranceShort(
  mode: WordCountToleranceMode = 'pm-10',
  pct?: number
): string {
  if (mode === 'pm-custom') {
    const clean = Math.max(1, Math.min(200, Math.round(pct || 15)))
    return `±${clean}%`
  }
  return WORD_COUNT_TOLERANCE_OPTIONS.find((o) => o.id === mode)?.shortLabel ?? '±10%'
}

export function buildWordCountDirective(
  targetWordCount: number,
  toleranceMode: WordCountToleranceMode = 'pm-10',
  tolerancePct?: number
): string {
  if (toleranceMode === 'unlimited' || !targetWordCount || targetWordCount <= 0) {
    return '体量约束：总篇幅字数不设硬性上限，按剧情自然完整展开即可。'
  }
  const baseLabel = formatWordCountLabel(targetWordCount)
  if (toleranceMode === 'at-least') {
    return `体量约束：目标体量 ${baseLabel}（${targetWordCount.toLocaleString()} 字），只允许更多，全书/当前规划字数不得少于该目标。`
  }
  if (toleranceMode === 'at-most') {
    return `体量约束：目标体量 ${baseLabel}（${targetWordCount.toLocaleString()} 字），严格控制节奏密度，成稿不得超过该字数上限。`
  }
  const pct =
    toleranceMode === 'pm-custom'
      ? Math.max(1, Math.min(200, Math.round(tolerancePct || 15)))
      : toleranceMode === 'pm-20'
        ? 20
        : 10
  const minW = Math.round(targetWordCount * (1 - pct / 100))
  const maxW = Math.round(targetWordCount * (1 + pct / 100))
  return `体量约束：目标体量 ${baseLabel}（${targetWordCount.toLocaleString()} 字），允许上下浮动 ±${pct}%（建议区间 ${formatWordCountLabel(minW)} – ${formatWordCountLabel(maxW)}）。`
}

export function getWritingStyleOptionsForMode(mode: CreationMode): WritingStyleOption[] {
  if (mode === 'short-webnovel') {
    return [AUTO_STYLE_OPTION, ...SHORT_WEBNOVEL_STYLES, CUSTOM_STYLE_OPTION]
  }
  if (mode === 'drama-script') {
    return [AUTO_STYLE_OPTION, ...DRAMA_SCRIPT_STYLES, CUSTOM_STYLE_OPTION]
  }
  return [AUTO_STYLE_OPTION, ...LONG_NOVEL_STYLES, CUSTOM_STYLE_OPTION]
}

/**
 * Returns mode-specific writing style options while preserving a cross-mode
 * style ID (e.g. `cold-sketch` chosen in conversation for `short-webnovel`)
 * so `<select>` controls never silently fall back to `auto`.
 */
export function getWritingStyleOptionsWithSelection(
  mode: CreationMode,
  selectedStyle?: string,
  customText?: string
): WritingStyleOption[] {
  const base = getWritingStyleOptionsForMode(mode)
  const id = (selectedStyle || '').trim()
  if (!id || id === 'auto' || id === 'custom' || base.some((s) => s.id === id)) {
    return base
  }
  return [
    base[0],
    {
      id,
      label: getWritingStyleLabel(id, customText, mode),
      hint: '对话/跨体裁已选文风'
    },
    ...base.slice(1)
  ]
}

export const WORD_COUNT_PRESETS = [
  { label: '1万字', value: 10000 },
  { label: '3万字', value: 30000 },
  { label: '10万字', value: 100000 },
  { label: '50万字+', value: 500000 }
]

export const REVIEW_MODE_OPTIONS: Array<{ id: ReviewMode; label: string }> = [
  { id: 'self', label: '自审' },
  { id: 'single', label: '单独审查' },
  { id: 'advanced', label: '高级审查' }
]

export const WORLD_OUTLINE_REVIEW_POLICY_OPTIONS: Array<{
  id: WorldOutlineReviewPolicy
  label: string
  hint: string
}> = [
  {
    id: 'follow',
    label: '跟随审查设置',
    hint: '世界观与大纲阶段按当前审查机制执行（单独/高级审查或自审）'
  },
  {
    id: 'skip',
    label: '不审查',
    hint: '跳过世界观与大纲的独立审查，定稿落盘后直接交接下游'
  }
]

export const PROSE_REVIEW_TIMING_OPTIONS: Array<{
  id: ProseReviewTiming
  label: string
  hint: string
}> = [
  {
    id: 'after-complete',
    label: '完整写完后审查',
    hint: '不强制每章单独审查，写完本轮全部章节后再统一审查（默认）'
  },
  {
    id: 'per-chapter',
    label: '每章写完检查一次',
    hint: '每写完一章立即执行一次检查或审查，通过后再继续下一章'
  }
]

export function getWorldOutlineReviewPolicyLabel(policy?: WorldOutlineReviewPolicy): string {
  return policy === 'skip' ? '不审查' : '跟随审查设置'
}

export function getProseReviewTimingLabel(timing?: ProseReviewTiming): string {
  return timing === 'per-chapter' ? '每章写完检查一次' : '完整写完后审查'
}

export function buildReviewPolicyDirective(params: {
  reviewMode: ReviewMode
  worldOutlineReviewPolicy?: WorldOutlineReviewPolicy
  proseReviewTiming?: ProseReviewTiming
}): string {
  const woPolicy = params.worldOutlineReviewPolicy ?? 'follow'
  const proseTiming = params.proseReviewTiming ?? 'after-complete'
  const woText =
    woPolicy === 'skip'
      ? '大纲与世界观审查：不审查（落盘后直接交接，不触发独立审查）'
      : `大纲与世界观审查：跟随当前审查机制（${getReviewModeLabel(params.reviewMode)}）`
  const proseText =
    proseTiming === 'per-chapter'
      ? '正文审查时机：每章写完检查一次（写完单章即检查/审查，通过后再继续下一章）'
      : '正文审查时机：完整写完后统一审查（不强制每章单独审查，完整写完本轮目标章节后再集中审查）'
  return `${woText}；${proseText}`
}

export function getModeLabel(mode: CreationMode): string {
  return CREATION_MODE_META.find((m) => m.id === mode)?.label ?? mode
}

export function getSubTemplateLabel(subTemplate: SubTemplateId): string {
  for (const m of CREATION_MODE_META) {
    const found = m.subTemplates.find((s) => s.id === subTemplate)
    if (found) return found.label
  }
  return subTemplate
}

export function getReviewModeLabel(reviewMode: ReviewMode): string {
  return REVIEW_MODE_OPTIONS.find((r) => r.id === reviewMode)?.label ?? reviewMode
}

export function getWritingStyleLabel(styleId?: string, customText?: string, mode: CreationMode = 'long-novel'): string {
  const id = (styleId || 'auto').trim() || 'auto'
  if (id === 'custom') {
    const cleanCustom = customText?.trim()
    return cleanCustom ? `自定义：${cleanCustom}` : '自定义（待定/作者自主决定）'
  }
  const all = [
    AUTO_STYLE_OPTION,
    ...LONG_NOVEL_STYLES,
    ...SHORT_WEBNOVEL_STYLES,
    ...DRAMA_SCRIPT_STYLES,
    ...getWritingStyleOptionsForMode(mode)
  ]
  const found = all.find((s) => s.id === id)
  return found?.label ?? id
}

export function buildWritingStyleDirective(
  styleId?: string,
  customText?: string,
  mode: CreationMode = 'long-novel'
): string {
  const id = (styleId || 'auto').trim() || 'auto'
  if (id === 'auto') {
    return '文风要求：跟随当前创作模板对应的 Skill 规范（style-and-anti-ai / mobile-prose-and-voice / prose-craft-and-precheck / genre-templates）自动定调，并在首稿前固化原声切片。'
  }
  if (id === 'custom') {
    const clean = customText?.trim()
    if (clean) {
      return `文风要求（用户自定义）：${clean}。请主控与作者严格对照对应 Skill 的「自定义流派解构与原声固化」规范执行定调并写入声口卡。`
    }
    return '文风要求：用户选择了「自定义」但暂未输入具体描述。请总管及作者 Agent 在正式撰写正文前先向用户进行一次文风二次确认；若用户未回复或未补充，则由作者 Agent 根据题材与开篇脑洞自主决定最契合的文风并锁定原声切片。'
  }
  const label = getWritingStyleLabel(id, customText, mode)
  return `文风要求：${label}。请严格查阅对应 Skill 的文风/声口参考规范文件，按该流派的句法呼吸、感官词汇肌理与叙述距离定调写作。`
}

export function formatWordCountLabel(words: number): string {
  const n = Number(words)
  if (!Number.isFinite(n) || n <= 0) return '10万字'
  if (n >= 10000) {
    const wan = n / 10000
    return Number.isInteger(wan) ? `${wan}万字` : `${Number(wan.toFixed(2))}万字`
  }
  return `${Math.round(n)}字`
}

export function buildSpecChangePrompt(params: {
  prev: CreationSpecSnapshot
  next: CreationSpecSnapshot
  extraNote?: string
}): string {
  const { prev, next, extraNote } = params
  const fmtDiff = (oldLabel: string, newLabel: string) =>
    oldLabel === newLabel ? `${newLabel}（保持不变）` : `${oldLabel} → ${newLabel}`

  const prevStyle = getWritingStyleLabel(prev.writingStyle, prev.writingStyleCustom, prev.mode)
  const nextStyle = getWritingStyleLabel(next.writingStyle, next.writingStyleCustom, next.mode)
  const prevWordSummary = `${formatWordCountLabel(prev.targetWordCount)}（${formatWordCountToleranceLabel(prev.wordCountToleranceMode, prev.wordCountTolerancePct)}）`
  const nextWordSummary = `${formatWordCountLabel(next.targetWordCount)}（${formatWordCountToleranceLabel(next.wordCountToleranceMode, next.wordCountTolerancePct)}）`

  const prevBatch =
    prev.deliveryBatchMode === 'custom-chapters'
      ? `自定义先写 ${Math.max(1, prev.deliveryChapterCount || 3)} 章验收`
      : '一次写全文'
  const nextBatch =
    next.deliveryBatchMode === 'custom-chapters'
      ? `自定义先写 ${Math.max(1, next.deliveryChapterCount || 3)} 章验收`
      : '一次写全文'
  const prevAlloc = computeChapterAllocationSummary(prev).label
  const nextAlloc = computeChapterAllocationSummary(next).label

  const lines = [
    '【创作配置变更通知】我已手动解锁并调整了当前会话的创作规格，请主控 Agent 同步更新后续企划与写作规范：',
    `- 作品类型：${fmtDiff(getModeLabel(prev.mode), getModeLabel(next.mode))}`,
    `- 风格模板：${fmtDiff(getSubTemplateLabel(prev.subTemplate), getSubTemplateLabel(next.subTemplate))}`,
    `- 文风设定：${fmtDiff(prevStyle, nextStyle)}`,
    `- 目标体量与浮动：${fmtDiff(prevWordSummary, nextWordSummary)}`,
    `- 交付验收方式：${fmtDiff(prevBatch, nextBatch)}`,
    `- 章节字数分配：${fmtDiff(prevAlloc, nextAlloc)}`,
    `- 预设审查：${fmtDiff(getReviewModeLabel(prev.reviewMode), getReviewModeLabel(next.reviewMode))}`,
    `- 大纲/世界观审查：${fmtDiff(
      getWorldOutlineReviewPolicyLabel(prev.worldOutlineReviewPolicy),
      getWorldOutlineReviewPolicyLabel(next.worldOutlineReviewPolicy)
    )}`,
    `- 正文审查时机：${fmtDiff(
      getProseReviewTimingLabel(prev.proseReviewTiming),
      getProseReviewTimingLabel(next.proseReviewTiming)
    )}`
  ]

  lines.push(`- ${buildWordCountDirective(next.targetWordCount, next.wordCountToleranceMode, next.wordCountTolerancePct)}`)
  lines.push(`- ${buildChapterDeliveryDirective(next).replace(/\n/g, '；')}`)

  if (next.writingStyle === 'custom' && !next.writingStyleCustom?.trim()) {
    lines.push('- 自定义文风提示：暂未填写具体文风描述，请在正式撰写正文前向我二次确认；若我未回复，则由作者 Agent 自主决定最契合本篇的文风。')
  }

  if (extraNote && extraNote.trim()) {
    lines.push(`- 补充调整说明：${extraNote.trim()}`)
  }

  lines.push('请先确认收到以上新规格，并简要说明对现有大纲或后续章节节奏的调整方案，再继续执行。')
  return lines.join('\n')
}
