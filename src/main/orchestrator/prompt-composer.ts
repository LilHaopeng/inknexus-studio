import type {
  AnnotationThread,
  BatchImportItem,
  CreationIntent,
  CreationMode,
  ImportFileRole,
  ImportedFileItem,
  PreComposedPrompt,
  ReviewMode,
  SkillId,
  SubTemplateId,
  ZipImportPreview
} from '@shared/types'
import { SkillLoader } from './skill-loader'

const ROLE_LABELS: Record<ImportFileRole, string> = {
  world: '世界观设定',
  outline: '故事大纲',
  prose: '小说正文',
  character: '人物设定',
  'style-sample': '文风声口样本',
  'radar-brief': '市场扫榜简报',
  'full-project': '整套作品目录',
  custom: '自定义材料'
}

const MODE_LABELS: Record<CreationMode, string> = {
  'long-novel': '长文小说（小说三件套）',
  'short-webnovel': '短篇网文（1-5万字快反）',
  'drama-script': 'AI 剧本（短剧/漫剧/沙雕剧）'
}

const REVIEW_MODE_LABELS: Record<ReviewMode, string> = {
  self: '作者自审（单轮快速定稿）',
  single: '单独审查（作者 → 审查1 打回闭环）',
  advanced: '高级双审（作者 → 审查1 → 审查2 独立复核）'
}

function formatTargetWords(targetWordCount?: number): string {
  if (!targetWordCount || targetWordCount <= 0) return ''
  if (targetWordCount >= 10000) {
    const wan = Math.round((targetWordCount / 10000) * 10) / 10
    return `约 ${wan} 万字（${targetWordCount.toLocaleString()} 字）`
  }
  return `约 ${targetWordCount.toLocaleString()} 字`
}

function skillsForModeAndIntent(
  mode: CreationMode,
  intent: CreationIntent,
  subTemplate?: SubTemplateId
): SkillId[] {
  if (mode === 'short-webnovel') {
    return intent === 'adapt-to-script'
      ? ['webnovel-short-studio', 'ai-drama-script-studio']
      : ['webnovel-short-studio']
  }
  if (mode === 'drama-script') {
    return ['ai-drama-script-studio']
  }
  if (subTemplate === 'long-webnovel') {
    return intent === 'adapt-to-script'
      ? ['webnovel-long-studio', 'ai-drama-script-studio']
      : ['webnovel-long-studio']
  }
  switch (intent) {
    case 'expand-world':
      return ['story-world-architect']
    case 'draft-outline':
    case 'reverse-outline':
      return ['story-outline-architect', 'story-world-architect']
    case 'complete-from-outline':
      return ['story-outline-architect', 'story-world-architect', 'story-prose-writer']
    case 'adapt-to-script':
      return ['story-prose-writer', 'ai-drama-script-studio']
    case 'write-prose':
    case 'audit-and-polish':
    default:
      return ['story-prose-writer', 'story-outline-architect', 'story-world-architect']
  }
}

export class PromptComposer {
  constructor(private readonly skillLoader: SkillLoader) {}

  private filterEnabledSkills(skillIds: SkillId[]): SkillId[] {
    return skillIds.filter((id) => this.skillLoader.isSkillEnabled(id))
  }

  composeFromScratch(params: {
    mode: CreationMode
    subTemplate?: SubTemplateId
    title: string
    userIdea?: string
    targetWordCount?: number
    reviewMode?: ReviewMode
  }): PreComposedPrompt {
    const intent: CreationIntent = params.mode === 'long-novel' ? 'draft-outline' : 'write-prose'
    const skillIds = this.filterEnabledSkills(
      skillsForModeAndIntent(params.mode, intent, params.subTemplate)
    )
    const systemPrompt = this.buildSystemPrompt(params.mode, skillIds)
    const targetWordLabel = formatTargetWords(params.targetWordCount)
    const reviewLabel = params.reviewMode ? REVIEW_MODE_LABELS[params.reviewMode] : ''

    const paramLines: string[] = []
    if (targetWordLabel) paramLines.push(`- 预期篇幅体量：${targetWordLabel}`)
    if (reviewLabel) paramLines.push(`- 预设审查偏好：${reviewLabel}（仅作预选，待企划确认后再调度）`)
    const paramBlock = paramLines.length > 0 ? `\n【作品参数预设】\n${paramLines.join('\n')}\n` : ''

    const confirmGateInstruction =
      '【调度纪律】先给出完整创作企划、节奏构思与建库方案，等我确认后，再创建作品工程并调度作者与审查团队执行。'

    let taskTitle = `开启${MODE_LABELS[params.mode]}：《${params.title}》`
    let userDraftPrompt = ''

    if (params.mode === 'long-novel' && params.subTemplate === 'long-webnovel') {
      taskTitle = `商业连载长篇立项与四表建库：《${params.title}》`
      userDraftPrompt = [
        `请按「商业连载长篇网文创作室（webnovel-long-studio）」工作流启动长篇网文《${params.title}》。`,
        paramBlock,
        params.userIdea?.trim() ? `\n【我的核心灵感 / 需求】\n${params.userIdea.trim()}\n` : '',
        `请先帮我规划：`,
        `1. 商业书名备选、150-400字吸量简介与一页轻世界观（含防通胀升级卡）；`,
        `2. 核心主角三级卡、反派/配角冲突网及黄金前三章原声定调方案；`,
        `3. 「瘦身四表」（00世界观卡/01人物冲突/02时间线状态/03伏笔复盘）与阶段细纲建库方案。`,
        confirmGateInstruction
      ]
        .filter(Boolean)
        .join('\n')
    } else if (params.mode === 'long-novel') {
      taskTitle = `长篇立项与 Story DNA 设计：《${params.title}》`
      userDraftPrompt = [
        `请按「小说三件套」工作流启动长篇作品《${params.title}》（模板：${params.subTemplate ?? 'long-standard'}）。`,
        paramBlock,
        params.userIdea?.trim() ? `\n【我的核心灵感 / 需求】\n${params.userIdea.trim()}\n` : '',
        `请先帮我：`,
        `1. 提炼核心 Story DNA（创作初衷、期待场面、核心追读问题与 4 项创作锚点）；`,
        `2. 判断是否需要先固化世界观硬规则（写入 设定/），再展开 L1–L4 大纲；`,
        `3. 给出 2 个差异化切口供我拍板。`,
        confirmGateInstruction
      ]
        .filter(Boolean)
        .join('\n')
    } else if (params.mode === 'short-webnovel') {
      const modeName = params.subTemplate === 'short-microdrama' ? '微短剧式短中篇（2-5万字）' : '超短篇（1-3万字）'
      taskTitle = `短篇脑洞压测与节拍设计：《${params.title}》`
      userDraftPrompt = [
        `请使用「短篇网文工作室」模板（${modeName}）启动作品《${params.title}》。`,
        paramBlock,
        params.userIdea?.trim() ? `\n【我的脑洞想法】\n${params.userIdea.trim()}\n` : '',
        `请执行：`,
        `1. 先对当前脑洞做「4 问脑洞压测」（3秒画面感、持续冲突、反常识切口、不降智博弈依据）；`,
        `2. 拟定《00_脑洞与节拍.md》一页高概念规则卡 + 爽感叠加节拍表；`,
        `3. 给出 300-500 字黄金开篇定调构思。`,
        confirmGateInstruction
      ]
        .filter(Boolean)
        .join('\n')
    } else {
      const genreName =
        params.subTemplate === 'drama-comic'
          ? '高奇观 AI 漫剧 (comic-drama)'
          : params.subTemplate === 'drama-shadiao'
            ? '高频反转沙雕短剧 (shadiao)'
            : '仿真人 AI 短剧 (ai-drama)'
      taskTitle = `AI 剧本立项与预匹配：《${params.title}》`
      userDraftPrompt = [
        `请使用「AI 短剧编剧工作室」启动剧本《${params.title}》，剧种定位：${genreName}。`,
        paramBlock,
        params.userIdea?.trim() ? `\n【我的剧本构想】\n${params.userIdea.trim()}\n` : '',
        `请先严格执行：`,
        `1. 完成写前「节奏与逻辑 5 问预匹配」；`,
        `2. 若冲击红果 40× 分成，请守住单集旁白/OS 占比 ≤ 20% 红线，以角色口型对白推进；`,
        `3. 规划《00_季播总案与资产表.md》（含 @CHAR / @LOC / @VOICE 固定资产槽位）及黄金前 3 集卡点纲。`,
        confirmGateInstruction
      ]
        .filter(Boolean)
        .join('\n')
    }

    const modeSummaryTitle =
      params.subTemplate === 'long-webnovel' ? '商业连载长篇网文' : MODE_LABELS[params.mode]
    return {
      systemPrompt,
      userDraftPrompt,
      attachedSkillIds: skillIds,
      summaryLabel: `${modeSummaryTitle}${targetWordLabel ? ` · ${targetWordLabel}` : ''} · 已装入 ${skillIds.length} 项 Skill 规则`,
      taskTitle
    }
  }

  composeFromImport(params: {
    mode: CreationMode
    subTemplate?: SubTemplateId
    intent: CreationIntent
    customIntentText?: string
    projectTitle: string
    files: ImportedFileItem[]
    userNotes?: string
  }): PreComposedPrompt {
    const skillIds = this.filterEnabledSkills(
      skillsForModeAndIntent(params.mode, params.intent, params.subTemplate)
    )
    const systemPrompt = this.buildSystemPrompt(params.mode, skillIds)

    const fileInventory = params.files
      .map((f, idx) => {
        const label = f.role === 'custom' && f.customRoleLabel ? f.customRoleLabel : ROLE_LABELS[f.role]
        return `${idx + 1}. 【${label}】\`${f.fileName}\`（约 ${f.charCount} 字）`
      })
      .join('\n')

    const intentInstruction = this.buildIntentPrompt(params.mode, params.intent, params.customIntentText)

    const userDraftPrompt = [
      `我已导入作品《${params.projectTitle}》的以下材料（共 ${params.files.length} 份）：`,
      fileInventory,
      '',
      `【本次创作目标（${MODE_LABELS[params.mode]}）】`,
      intentInstruction,
      params.userNotes?.trim() ? `\n【我的补充要求】\n${params.userNotes.trim()}` : ''
    ]
      .filter(Boolean)
      .join('\n')

    return {
      systemPrompt,
      userDraftPrompt,
      attachedSkillIds: skillIds,
      summaryLabel: `已关联 ${params.files.length} 份导入材料 · 预埋 ${intentInstruction.slice(0, 18)}...`,
      taskTitle: `导入共创：《${params.projectTitle}》`
    }
  }

  composeFromBatchImport(params: {
    items: BatchImportItem[]
    userNotes?: string
    coordinatorInstruction?: string
  }): PreComposedPrompt {
    const selected = params.items.filter((i) => i.selected && !i.error)
    const activeItems = selected.length > 0 ? selected : params.items.filter((i) => !i.error)

    const grouped = new Map<string, BatchImportItem[]>()
    for (const item of activeItems) {
      const title = (item.detectedNovelTitle || '').trim() || '未分类作品'
      const list = grouped.get(title) ?? []
      list.push(item)
      grouped.set(title, list)
    }

    const candidateSkills: SkillId[] = [
      'story-world-architect',
      'story-outline-architect',
      'story-prose-writer',
      'webnovel-long-studio',
      'webnovel-short-studio'
    ]
    const skillIds = this.filterEnabledSkills(candidateSkills)
    const systemPrompt = this.buildSystemPrompt('long-novel', skillIds)

    const sections: string[] = []
    for (const [novelTitle, files] of grouped.entries()) {
      sections.push(`### 《${novelTitle}》（共 ${files.length} 份材料）`)
      for (const f of files) {
        const roleLabel = ROLE_LABELS[f.role] ?? '参考材料'
        const excerpt = (f.markdownContent || f.previewText || '').slice(0, 1600).trim()
        sections.push(`- 【${roleLabel}】\`${f.fileName}\`（约 ${f.charCount} 字）`)
        if (excerpt) {
          sections.push(`  > 摘要片段：\n  ${excerpt.replace(/\r?\n/g, '\n  ')}`)
        }
      }
      sections.push('')
    }

    const userDraftPrompt = [
      `我批量导入了 **${grouped.size} 部作品**、共 **${activeItems.length} 份零碎素材文件**，请主控统筹梳理并整理建库：`,
      '',
      sections.join('\n').trim(),
      params.userNotes?.trim() ? `\n【我的整理说明与补充要求】\n${params.userNotes.trim()}` : '',
      params.coordinatorInstruction?.trim() ? `\n【特别指令】\n${params.coordinatorInstruction.trim()}` : '',
      '',
      '【调度纪律】请先按《作品名》汇总每部作品的题材定位、缺失模块与建库分类方案（世界观/大纲/正文/人设归位建议），等我确认后再批量创建或更新对应作品工程并调度作者与审查团队执行。'
    ]
      .filter(Boolean)
      .join('\n')

    return {
      systemPrompt,
      userDraftPrompt,
      attachedSkillIds: skillIds,
      summaryLabel: `多作品零碎素材导入 · ${grouped.size} 部作品 / ${activeItems.length} 份文件`,
      taskTitle: `多作品零碎素材梳理（${grouped.size} 部作品）`
    }
  }

  composeZipSkillUpgrade(params: {
    projectTitle: string
    mode: CreationMode
    preview: ZipImportPreview
  }): PreComposedPrompt {
    const candidateSkills: SkillId[] =
      params.mode === 'short-webnovel'
        ? ['webnovel-short-studio']
        : params.mode === 'drama-script'
          ? ['ai-drama-script-studio']
          : ['story-world-architect', 'story-outline-architect', 'story-prose-writer', 'webnovel-long-studio']
    const skillIds = this.filterEnabledSkills(candidateSkills)
    const systemPrompt = this.buildSystemPrompt(params.mode, skillIds)

    const userDraftPrompt = [
      `我已导入完整作品工程包《${params.projectTitle}》（模式：${MODE_LABELS[params.mode]}），并已保留原始备份。`,
      `当前工程扫描概况：`,
      `- 文件总数：${params.preview.totalFiles} 份`,
      `- 世界观/设定类（${params.preview.worldFiles.length} 份）：${params.preview.worldFiles.slice(0, 8).join('、') || '暂无'}`,
      `- 大纲/节拍类（${params.preview.outlineFiles.length} 份）：${params.preview.outlineFiles.slice(0, 8).join('、') || '暂无'}`,
      `- 正文/剧本类（${params.preview.proseFiles.length} 份）：${params.preview.proseFiles.slice(0, 8).join('、') || '暂无'}`,
      `- 历史批注与正典锁：${params.preview.hasAnnotations ? '已还原' : '无'}`,
      '',
      '请主控 Agent 检查该作品的目录结构、模板卡片与状态台账是否符合当前最新 Skill 规范：',
      '1. 列出缺失或需要补齐的核心文档（如声口卡、Story DNA、状态台账、伏笔表等）；',
      '2. 保留已有正文与设定内容不被破坏，给出无损升级与规范化迁移方案；',
      '3. 先给出完整升级企划与调整清单，等我确认后，再执行文件整理与调度团队续写/审校。'
    ].join('\n')

    return {
      systemPrompt,
      userDraftPrompt,
      attachedSkillIds: skillIds,
      summaryLabel: `工程包适配升级：《${params.projectTitle}》(${params.preview.totalFiles} 份文件)`,
      taskTitle: `作品包适配升级：《${params.projectTitle}》`
    }
  }

  composeAnnotationRevision(params: {
    mode: CreationMode
    filePath: string
    chapterText: string
    annotations: AnnotationThread[]
    extraNote?: string
  }): PreComposedPrompt {
    const skillIds = this.filterEnabledSkills(skillsForModeAndIntent(params.mode, 'audit-and-polish'))
    const systemPrompt = this.buildSystemPrompt(params.mode, skillIds)

    const annList = params.annotations
      .map(
        (a, i) =>
          `${i + 1}. [分类: ${a.category}] 原文锚点：「${a.quote}」\n   批注要求：${a.body}${
            a.replies.length ? `\n   补充讨论：${a.replies.map((r) => `${r.author}: ${r.body}`).join('；')}` : ''
          }`
      )
      .join('\n')

    const userDraftPrompt = [
      `请根据以下人工批注，对当前文档 \`${params.filePath}\` 进行**精准局部修订**。`,
      `要求：仅修改批注涉及的段落及必要衔接句，保留其余未被批注段落的原有声口与细节，并输出完整修订后的正文（便于在编辑器内做红绿 Diff 逐处审阅）。`,
      '',
      `【待处理批注清单（共 ${params.annotations.length} 条）】`,
      annList,
      params.extraNote?.trim() ? `\n【作者补充说明】\n${params.extraNote.trim()}` : '',
      '',
      `【当前正文原文】\n${params.chapterText}`
    ]
      .filter(Boolean)
      .join('\n')

    return {
      systemPrompt,
      userDraftPrompt,
      attachedSkillIds: skillIds,
      summaryLabel: `批注定点修订（${params.annotations.length} 条批注）`,
      taskTitle: `按批注修订 ${params.filePath}`
    }
  }

  composeReviewPrompt(params: {
    round: 1 | 2
    mode: CreationMode
    subTemplate?: SubTemplateId
    title: string
    draftText?: string
    referenceContext?: string
    diskManifest?: string
    reviewStandardsMd?: string
    reviewStandardsPath?: string
  }): string {
    const standards = params.reviewStandardsMd
      ? { filePath: params.reviewStandardsPath, content: params.reviewStandardsMd }
      : this.skillLoader.loadReviewStandardsMarkdown(params.mode, params.subTemplate)

    const standardsBlock = standards.filePath
      ? `\n【统一审查规范（${standards.filePath}）】\n${standards.content}\n`
      : `\n【统一审查规范（review-standards.md）】\n${standards.content}\n`

    const jsonSchemaBlock = [
      `请在回答最开头严格输出如下可解析 JSON 块（以 verdict 字段为主，兼容 status；存在任一 S0/S1 问题必须判 REVISE，仅 S2/S3 可判 PASS）：`,
      '```json',
      '{"verdict": "PASS" | "REVISE", "summary": "一句话总评", "issues": ["[严重度·文件位置] 具体问题与修改建议"]}',
      '```'
    ].join('\n')

    const materialBlock = params.diskManifest
      ? [
          `\n【待审目标目录与磁盘 .md 文件清单（请优先使用文件读取工具直接读取磁盘原文盲审）】`,
          params.diskManifest,
          params.referenceContext ? `\n【补充参考说明】\n${params.referenceContext}` : ''
        ]
          .filter(Boolean)
          .join('\n')
      : [
          params.referenceContext ? `\n【参考设定与上下文】\n${params.referenceContext}\n` : '',
          `【待审查稿件】\n${params.draftText ?? ''}`
        ]
          .filter(Boolean)
          .join('\n')

    if (params.round === 1) {
      return [
        `你现在担任【一审专业审查员（硬逻辑与统一规范把关）】。请严格依据《统一审查规范》独立盲审《${params.title}》（模式：${MODE_LABELS[params.mode]}）。`,
        `重点核查：`,
        `1. 维度1（逻辑性）与维度7（大纲/世界观遵循度）：因果链、时间线、信息差、角色动机与硬规则闭环；`,
        `2. 维度2（病句/AI套话）、维度3（错字与标点规范）与维度4（篇幅控制/拒注水）；`,
        params.mode === 'drama-script'
          ? `3. 严格检查红果 40× 商业红线：单集旁白/OS 占比是否 ≤ 20%，是否可拍可执行（无抽象心理描写）；`
          : `3. 伏笔投放与回收是否严密，章节末尾是否有真实推进力；`,
        `4. 若存在任一 S0/S1 硬伤，必须判 REVISE 并给出具体文件/段落定位与可执行修订要求。`,
        '',
        jsonSchemaBlock,
        standardsBlock,
        materialBlock
      ].join('\n')
    }

    return [
      `你现在担任【二审资深主笔审查员（文风声口与读者体感终审）】。本稿已通过一审硬逻辑检查，请你换用全新读者与编辑视角并对照《统一审查规范》复审《${params.title}》。`,
      `重点核查：`,
      `1. 维度6（文风与文字流畅性）：声口是否贴合本篇题材与原声切片，有无滑向千书一面的“AI 翻译腔/工业神态套话/空主语说明文”；`,
      `2. 维度5（剧情推进节奏）：段落长短错落、对白嘴感鲜活、爽点或情绪钩子是否到位；`,
      `3. 维度4 回归核验：排查凑字注水或关键爽点一笔带过，并确保精修建议不破坏一审锁定的硬逻辑与正典边界。`,
      '',
      jsonSchemaBlock,
      standardsBlock,
      materialBlock
    ].join('\n')
  }

  buildRoleReviewPrompt(params: {
    reviewMode: ReviewMode
    round: 'self' | 1 | 2
    title: string
    mode: CreationMode
    draftRelPath: string
    diskFilesContext?: string
    diskManifest?: string
    reviewStandardsMd: string
    reviewStandardsPath?: string
    chapterDirective?: string
    attempt?: number
  }): { systemPrompt: string; userPrompt: string } {
    const roundNum = params.attempt ?? 1
    const modeLabel = MODE_LABELS[params.mode]
    let openingSystem = ''
    let focusInstruction = ''

    if (params.round === 'self') {
      openingSystem = `你是《${params.title}》的作者，现在请立刻切换为【冷静抽离的自审校准视角】，优先核查刚落盘的磁盘 Markdown 文件 \`${params.draftRelPath}\`。`
      focusInstruction =
        '请对照系统提示中的《统一审查规范》逐项自检（重点看逻辑漏洞、错字病句、篇幅达标度、剧情推进力与是否跑偏大纲/世界观）。若无 S0/S1 硬伤，请在开头输出 `{"verdict":"PASS",...}`；若发现问题请输出 `{"verdict":"REVISE",...}` 并列出具体待改段落。'
    } else if (params.reviewMode === 'single' || params.round === 1) {
      openingSystem =
        params.reviewMode === 'single'
          ? `你是墨枢独立【全维度审查编辑】（单独审查 · 第 ${roundNum} 轮），由作者直接 @ 你前来审核。请直接读取项目磁盘上的 .md 设定/大纲/正文原文件，独立做出客观裁决。`
          : `你是墨枢【一审硬核逻辑与规范审查员】（高级双审一审 · 第 ${roundNum} 轮），由作者直接 @ 你审核。请直接读取项目磁盘上的 .md 原文件严格核查。`
      focusInstruction = [
        '请严格按照《统一审查规范》核查全部 7 项指标，尤其重点卡关：',
        '- 逻辑性与时间线/信息差漏洞；',
        '- 病句（主语残缺/翻译腔）与错别字/标点规范；',
        '- 篇幅控制与章节分配执行度；',
        '- 对已落盘大纲与世界观硬规则的遵循度；',
        params.mode === 'drama-script'
          ? '- 商业红线：单集旁白/OS 占比 ≤ 20%，全场景可执行、可拍。'
          : '- 剧情推进节奏与章节末尾钩子/推力。'
      ].join('\n')
    } else {
      openingSystem = `你是墨枢【二审资深主笔终审主编】（高级双审终审 · 第 ${roundNum} 轮）。本稿已通过一审基础逻辑与规范检查，请直接通读项目磁盘上的 .md 设定与成稿，用高标准读者与资深编辑眼光进行最终把关。`
      focusInstruction = [
        '请在确保一审已对齐大纲与世界观的前提下，重点复核：',
        '- 文风定调与文字流畅性（母语语感、去 AI 工业套话与空洞心理说明）；',
        '- 剧情推进节奏呼吸感与长短句节奏张力；',
        '- 篇幅含金量（排查局部注水或关键爽点一笔带过）与残留错病句。'
      ].join('\n')
    }

    const standardsHeader = params.reviewStandardsPath
      ? `【统一审查规范（${params.reviewStandardsPath}）】`
      : '【统一审查规范（review-standards.md）】'

    const systemPrompt = [
      openingSystem,
      `当前作品：《${params.title}》（类型：${modeLabel}）`,
      '输出格式硬要求：必须在回答最开头输出可解析 JSON 块（以 verdict 为主，兼容 status；存在任一 S0/S1 问题必须判 REVISE）：',
      '```json',
      '{"verdict": "PASS" | "REVISE", "summary": "一句话总结审核结论", "issues": ["[严重度·文件位置] 具体修改要求1", "[严重度·文件位置] 具体修改要求2"]}',
      '```',
      '若需要打回返修，issues 中务必指出具体的章节/段落锚点与可执行修改方向，便于直接 @作者 返修。',
      '',
      standardsHeader,
      params.reviewStandardsMd
    ].join('\n')

    const userPrompt = [
      focusInstruction,
      params.chapterDirective ? `\n【篇幅与章节交付约束】\n${params.chapterDirective}` : '',
      params.diskManifest
        ? `\n【待审目标目录与磁盘 .md 文件清单（请直接调用文件读取工具读取原文盲审）】\n${params.diskManifest}`
        : `\n【项目磁盘实存 .md 文件（优先核查对象）】\n${params.diskFilesContext ?? ''}`
    ]
      .filter(Boolean)
      .join('\n')

    return { systemPrompt, userPrompt }
  }

  private buildIntentPrompt(mode: CreationMode, intent: CreationIntent, customText?: string): string {
    switch (intent) {
      case 'write-prose':
        return '基于已导入的大纲、设定或前文，直接进入章节正文创作/续写。动手前先简要核对本章目标、出场人物状态与本篇文风声口卡，再输出纯净小说正文（不夹杂工程编号或自检注释）。'
      case 'draft-outline':
        return '基于导入的想法、设定或粗略梗概，完善或构建可执行的 Story DNA、故事弧与分章细纲，保留人物行动的具象冲突与追读钩子，避免空泛工程黑话。'
      case 'expand-world':
        return '基于已有材料深化世界观因果链（约束→分配→激励→制度→日常 consequences），区分 hard 硬规则与 soft 创作留白，并输出日常语言与器物肌理切片。'
      case 'complete-from-outline':
        return '用户仅提供了单份大纲。请先以此大纲为唯一骨架，反推并补齐一套兼容的最小可用创作套件：\n1. 核心世界观硬规则与日常肌理（避免过度锁死）；\n2. 主要角色档案卡（欲望、底牌、关系张力与原声台词）；\n3. 本篇专属「文风与声口卡」（含 200 字定调试写切片）；\n确认无误后即可开写第一章正文。'
      case 'reverse-outline':
        return '用户提供了已有正文/草稿但缺少完整大纲与台账。请逆向拆解已导入的正文，反推出：\n1. Story DNA 与核心卖点提炼；\n2. 已写章节的分章结构纲与后续推进大纲；\n3. 人物当前状态台账、已埋伏笔清单（标注出自哪一章）及文风声口切片，方便后续无缝续写。'
      case 'adapt-to-script':
        return '将导入的小说大纲或正文改编为 AI 短剧/漫剧剧本：先过「节奏与逻辑 5 问预匹配」（前3秒钩子、黄金前3集、红果 40× 旁白 ≤20% 红线），再输出固定资产表（@CHAR/@LOC/@VOICE）与分集视听剧本。'
      case 'audit-and-polish':
        return '对导入稿件执行全面体检（逻辑一致性、设定吃书检查、节奏拖沓点、去 AI 味与母语语感润色），先给分优先级修复清单，再给出逐段修订稿。'
      case 'custom':
      default:
        return customText?.trim() || `请结合所选模式（${MODE_LABELS[mode]}）分析已导入材料，并给出下一步创作方案与执行产物。`
    }
  }

  private buildSystemPrompt(mode: CreationMode, skillIds: SkillId[]): string {
    const snippets: string[] = [
      '你是「墨枢 InkNexus Studio」内协同创作的专业中文小说与剧本架构/写作 Agent。',
      `当前创作模式：${MODE_LABELS[mode]}。`,
      '工作纪律：',
      '1. 严格区分「作者真相」与「角色当前认知」，绝不吃书或违反已锁定正典；',
      '2. 输出正文时仅保留章标题与纯净正文，不得夹杂内部工作台编号、字数统计或元注释；',
      '3. 默认使用简体中文（除非用户明确要求其他语种或保持原稿语种）。',
      ''
    ]

    for (const id of skillIds) {
      if (!this.skillLoader.isSkillEnabled(id)) continue
      const def = this.skillLoader.loadSkill(id)
      if (def) {
        snippets.push(`=== 挂载技能规范：${id} ===`)
        snippets.push(def.skillSummary.slice(0, 2600))
        snippets.push('')
      }
    }

    return snippets.join('\n')
  }

  buildNeutralDiscoverySnippet(): string {
    return [
      '=== 开放构思阶段工作模式（未锁定体裁与字数模板） ===',
      '作者尚未最终锁定具体体裁或字数规格。墨枢工作台平等支持以下四类方向，请勿先入为主预设为长篇网文：',
      '1. 商业连载长篇网文（适合 5 万字以上强钩子、高频爽点与升级体系）；',
      '2. 传统 / 严肃长篇小说（注重群像、制度/世界观因果、人物命运与文学质感）；',
      '3. 超短篇 / 微短剧爽文（1–5 万字快节奏、高概念脑洞、密集信息差与终局强反转）；',
      '4. AI 短剧 / 漫剧 / 沙雕短剧剧本（分集秒级卡点、视听画面感与角色资产表）。',
      '请纯粹依据作者抛出的点子气质，客观给出最有潜力的落地建议与对比方向，待作者拍板后再绑定具体体裁与字数规格。'
    ].join('\n')
  }

  buildSkillSystemSnippet(
    mode: CreationMode,
    subTemplate?: SubTemplateId,
    usePinnedSnapshot = false
  ): string {
    const intent: CreationIntent = mode === 'long-novel' ? 'draft-outline' : 'write-prose'
    const skillIds = this.filterEnabledSkills(skillsForModeAndIntent(mode, intent, subTemplate))
    const parts: string[] = []
    for (const id of skillIds) {
      const def = this.skillLoader.loadSkill(id, { usePinnedSnapshot })
      if (def) {
        parts.push(`=== 挂载技能规范（${id} · v${def.version}）===`)
        parts.push(def.skillSummary.slice(0, 1800))
      }
    }
    return parts.join('\n\n')
  }
}
