import crypto from 'crypto'
import fs from 'fs'
import path from 'path'
import type { CreationMode, SubTemplateId } from '@shared/types'
import { stripAgentMarkupForDisplay, stripAgentMarkupPreservingMarkdown } from '../../shared/agent-markup-filter'

export const AUTO_SYNC_MARKER_PREFIX = '<!-- inknexus:auto-synced:'

const AUTO_SYNC_MARKER_RE = /\n*<!--\s*inknexus:auto-synced:([a-f0-9]{12})\s*-->\s*$/i
const AUTO_SYNC_ANY_MARKER_RE = /^[ \t]*<!--\s*inknexus:auto-synced:[a-f0-9]{12}\s*-->[ \t]*$/gim

const PLACEHOLDER_TOKEN_RE =
  /\[(?:待填写|待补充|待写作|待定调|试写确认后填入|试写定调后固化|外貌锚点|空间锚点|音色\/语速|TODO|TBD)\]/i

const SCAFFOLD_EXACT_PLACEHOLDER_LINES = new Set([
  '- 当前进度：立项待试写',
  '- 红果 40× 合规红线：单集旁白/OS 占比 ≤ 20%，以角色口型对白推进',
  '- **红果 40× 合规红线**：单集旁白/OS 占比 ≤ 20%，以角色口型对白推进'
])

const SCAFFOLD_META_LINE_RE =
  /^[-*]\s*\*\*(?:体量模板|剧种模板)\*\*\s*[:：]\s*(?:flash\s*\(1-3万字\)|microdrama\s*\(2-5万字\)|ai-drama|comic-drama|shadiao)\s*$/i

export interface ScaffoldSyncParams {
  projectRoot: string
  title: string
  mode: CreationMode
  subTemplate?: SubTemplateId
  stage: 'plan' | 'world' | 'outline' | 'draft'
  briefText?: string
  styleDirective?: string
  planText?: string
  worldText?: string
  outlineText?: string
  draftText?: string
  draftRelPath?: string
}

interface MarkdownSection {
  level: number
  heading: string
  content: string
}

function sha1Prefix(text: string): string {
  return crypto.createHash('sha1').update(text.trim(), 'utf8').digest('hex').slice(0, 12)
}

export function stripAutoSyncMarker(markdown: string): string {
  return markdown.replace(AUTO_SYNC_ANY_MARKER_RE, '').replace(/\n{3,}/g, '\n\n').trimEnd()
}

export function wrapWithAutoSyncMarker(body: string): string {
  const cleanBody = stripAutoSyncMarker(body).trim()
  const hash = sha1Prefix(cleanBody)
  return `${cleanBody}\n\n${AUTO_SYNC_MARKER_PREFIX}${hash} -->\n`
}

export function isAutoSyncedUnmodified(markdown: string): boolean {
  const m = markdown.trimEnd().match(AUTO_SYNC_MARKER_RE)
  if (!m) return false
  const expectedHash = m[1].toLowerCase()
  const stripped = stripAutoSyncMarker(markdown)
  return sha1Prefix(stripped) === expectedHash
}

function isEmptyTableLine(line: string): boolean {
  if (!line.startsWith('|') || !line.endsWith('|')) return false
  const cells = line
    .slice(1, -1)
    .split('|')
    .map((c) => c.trim())
  if (cells.length === 0) return true
  // Header separator row like |---|---|
  if (cells.every((c) => /^:?-{2,}:?$/.test(c))) return true
  // Template header row inside initial scaffold files
  const joined = cells.join('|')
  if (joined === '节次|核心冲突|爽点维度|钩子') return true
  if (joined === '第1节|开篇入局||') return true
  // Row where every cell is empty or a template placeholder
  return cells.every((c) => !c || PLACEHOLDER_TOKEN_RE.test(c))
}

export function isScaffoldPlaceholderContent(markdown: string): boolean {
  const withoutComments = markdown.replace(/<!--[\s\S]*?-->/g, '')
  const clean = stripAgentMarkupPreservingMarkdown(withoutComments)
  for (const rawLine of clean.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line) continue
    if (/^#{1,6}\s+/.test(line)) continue
    if (/^[-*_]{3,}\s*$/.test(line)) continue
    if (isEmptyTableLine(line)) continue
    if (SCAFFOLD_EXACT_PLACEHOLDER_LINES.has(line) || SCAFFOLD_META_LINE_RE.test(line)) continue
    // Placeholder key-value line such as `- **创作初衷**：[待填写]` or `- Plot 主线：`
    if (/^[-*]\s*(?:\*\*[^*]+\*\*|[^:：]+)\s*[:：]\s*$/.test(line)) continue
    if (
      /^[-*]\s*(?:\*\*[^*]+\*\*|[^:：]+)\s*[:：]\s*\[?(?:待填写|待补充|待写作|待定调|试写确认后填入|试写定调后固化|外貌锚点|空间锚点|音色\/语速|TODO|TBD)\]?\s*$/i.test(
        line
      )
    ) {
      continue
    }
    if (PLACEHOLDER_TOKEN_RE.test(line) && line.replace(PLACEHOLDER_TOKEN_RE, '').replace(/[-*:\s`"'()（）]/g, '').length < 6) {
      continue
    }
    return false
  }
  return true
}

function parseMarkdownSections(markdown: string): MarkdownSection[] {
  const clean = stripAutoSyncMarker(stripAgentMarkupPreservingMarkdown(markdown)).replace(/\r\n/g, '\n')
  const lines = clean.split('\n')
  const sections: MarkdownSection[] = []
  let current: MarkdownSection | null = null
  const buffer: string[] = []

  const flush = () => {
    if (current) {
      current.content = buffer.join('\n').trim()
      if (current.content || current.heading) {
        sections.push(current)
      }
      buffer.length = 0
    }
  }

  for (const line of lines) {
    const m = line.match(/^(#{2,3})\s+(.+?)\s*$/)
    if (m) {
      flush()
      current = {
        level: m[1].length,
        heading: m[2].replace(/\*\*/g, '').trim(),
        content: ''
      }
    } else if (current) {
      buffer.push(line)
    }
  }
  flush()
  return sections
}

function findSections(sections: MarkdownSection[], pattern: RegExp): MarkdownSection[] {
  return sections.filter((s) => s.content.trim().length > 0 && pattern.test(s.heading))
}

function cleanTextSnippet(text: string, maxChars = 600): string {
  const clean = stripAutoSyncMarker(stripAgentMarkupPreservingMarkdown(text))
    .replace(/\r\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  if (clean.length <= maxChars) return clean
  return `${clean.slice(0, maxChars).trimEnd()}…`
}

function compactSummaryParagraph(text: string, maxChars = 220): string {
  const flat = stripAutoSyncMarker(stripAgentMarkupForDisplay(text))
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/\|[^\n]+\|/g, ' ')
    .replace(/^#{1,6}\s+.*$/gm, ' ')
    .replace(/^>\s*/gm, '')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\s+/g, ' ')
    .trim()
  if (!flat) return ''
  if (flat.length <= maxChars) return flat
  return `${flat.slice(0, maxChars).trimEnd()}…`
}

function extractBulletsOrLines(text: string, limit = 8): string[] {
  const out: string[] = []
  for (const raw of text.replace(/\r\n/g, '\n').split('\n')) {
    const t = raw.trim()
    if (!t || /^#{1,6}\s+/.test(t) || /^[-*_]{3,}$/.test(t) || t.startsWith('|')) continue
    if (/^(?:[-*]|\d+\.)\s+/.test(t)) {
      out.push(t)
    } else if (out.length === 0) {
      out.push(t)
    }
    if (out.length >= limit) break
  }
  return out
}

function extractMarkdownTable(text: string, maxDataRows = 16): string | null {
  const lines = text.replace(/\r\n/g, '\n').split('\n')
  for (let i = 0; i < lines.length - 1; i++) {
    const header = lines[i].trim()
    const sep = lines[i + 1].trim()
    if (header.startsWith('|') && header.endsWith('|') && /^\|[\s:|-]+\|$/.test(sep)) {
      const tableLines = [header, sep]
      for (let j = i + 2; j < lines.length && tableLines.length - 2 < maxDataRows; j++) {
        const row = lines[j].trim()
        if (!row.startsWith('|') || !row.endsWith('|')) break
        tableLines.push(row)
      }
      if (tableLines.length >= 3) {
        return tableLines.join('\n')
      }
    }
  }
  return null
}

function extractTableRowTitles(markdown: string, limit = 6): string[] {
  const table = extractMarkdownTable(markdown, limit)
  if (!table) return []
  return table
    .split('\n')
    .slice(2)
    .map((line) =>
      (line.slice(1, -1).split('|')[0] ?? '')
        .replace(/\*\*/g, '')
        .trim()
    )
    .filter(Boolean)
}

function extractPlanMetaValue(planText: string, labelPattern: RegExp): string {
  for (const raw of planText.replace(/\r\n/g, '\n').split('\n')) {
    const trimmed = raw.trim().replace(/^[-*]\s*/, '')
    const colonIdx = trimmed.search(/[:：]/)
    if (colonIdx <= 0) continue
    const label = trimmed.slice(0, colonIdx).replace(/\*\*/g, '').trim()
    if (labelPattern.test(label)) {
      return trimmed.slice(colonIdx + 1).trim()
    }
  }
  return ''
}

function extractPlanCoreRequirement(planText: string): string {
  const m = planText.replace(/\r\n/g, '\n').match(/##\s*核心创作要求\s*\n+([\s\S]*)$/)
  if (m && m[1].trim()) return m[1].trim()
  return ''
}

function extractChapterHooks(outlineText: string, limit = 20): string[] {
  const hooks: string[] = []
  const lines = outlineText.replace(/\r\n/g, '\n').split('\n')
  let currentChapter = ''
  for (const raw of lines) {
    const t = raw.trim()
    const chHeading = t.match(/^(?:#{2,4}\s+|[-*]\s+\*\*)(第\s*\d+\s*[章集节回][^*\n]*)/)
    if (chHeading) {
      currentChapter = chHeading[1].replace(/\*\*/g, '').trim()
      continue
    }
    const hookMatch = t.match(/^[-*]?\s*\*{0,2}(?:章末钩子|集末硬卡点|本节钩子|悬念钩子|核心钩子)\*{0,2}\s*[:：]\s*(.+)$/)
    if (hookMatch && hookMatch[1].trim()) {
      const prefix = currentChapter ? `**${currentChapter}**：` : ''
      hooks.push(`- ${prefix}${hookMatch[1].trim()}`)
      if (hooks.length >= limit) break
    }
  }
  return hooks
}

function findLatestSubstantiveProseFile(
  projectRoot: string,
  mode: CreationMode
): { relPath: string; content: string } | null {
  const dirs = mode === 'drama-script' ? ['剧本', '正文'] : ['正文']
  for (const dirName of dirs) {
    const absDir = path.join(projectRoot, dirName)
    if (!fs.existsSync(absDir)) continue
    const files = fs
      .readdirSync(absDir, { withFileTypes: true })
      .filter((e) => e.isFile() && /\.(md|txt)$/i.test(e.name) && !/(声口卡|状态|总案|节拍)/.test(e.name))
      .map((e) => e.name)
      .sort((a, b) => b.localeCompare(a, 'zh-CN'))
    for (const fileName of files) {
      const abs = path.join(absDir, fileName)
      try {
        const raw = fs.readFileSync(abs, 'utf8')
        if (!isScaffoldPlaceholderContent(raw) && countPlainChars(raw) >= 80) {
          return {
            relPath: `${dirName}/${fileName}`,
            content: stripAutoSyncMarker(stripAgentMarkupPreservingMarkdown(raw)).trim()
          }
        }
      } catch {
        // ignore unreadable chapter candidate
      }
    }
  }
  return null
}

function countPlainChars(markdown: string): number {
  return stripAutoSyncMarker(stripAgentMarkupForDisplay(markdown))
    .replace(/^#{1,6}\s+.*$/gm, '')
    .replace(/\s+/g, '').length
}

function extractProseBodyExcerpt(prose: string, fromEnd = false, targetLen = 220): string {
  const bodyLines = stripAutoSyncMarker(stripAgentMarkupForDisplay(prose))
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => Boolean(l) && !/^#{1,6}\s+/.test(l) && !/^[-*_]{3,}$/.test(l) && !l.startsWith('>'))
  const joined = bodyLines.join('\n')
  if (!joined) return ''
  if (joined.length <= targetLen) return joined
  return fromEnd ? `…${joined.slice(-targetLen).trimStart()}` : `${joined.slice(0, targetLen).trimEnd()}…`
}

function readOptionalRelFile(projectRoot: string, candidates: string[]): string {
  for (const rel of candidates) {
    try {
      const abs = path.resolve(projectRoot, ...rel.split('/'))
      if (!abs.toLowerCase().startsWith(path.resolve(projectRoot).toLowerCase() + path.sep)) continue
      if (fs.existsSync(abs) && fs.statSync(abs).isFile()) {
        const content = fs.readFileSync(abs, 'utf8').trim()
        if (content) return content
      }
    } catch {
      // ignore missing file
    }
  }
  return ''
}

function formatSyncSourceLabel(stage: ScaffoldSyncParams['stage']): string {
  switch (stage) {
    case 'plan':
      return '总管策划（规划/plan.md）'
    case 'world':
      return '世界观工程师（设定/世界观/00_核心规则.md）'
    case 'outline':
      return '大纲工程师（大纲/01_故事架构.md）'
    case 'draft':
      return '正文创作阶段'
  }
}

function buildLongNovelStoryDna(ctx: {
  title: string
  stage: ScaffoldSyncParams['stage']
  briefText: string
  planText: string
  worldText: string
  outlineText: string
}): string | null {
  const { title, stage, briefText, planText, worldText, outlineText } = ctx
  if (!planText && !worldText && !outlineText && !briefText.trim()) return null

  const outlineSections = outlineText ? parseMarkdownSections(outlineText) : []
  const worldSections = worldText ? parseMarkdownSections(worldText) : []

  const positioningSec =
    findSections(outlineSections, /商业定位|核心卖点|故事总纲|体裁规格/)[0] ??
    findSections(worldSections, /世界观总纲|时代背景|总纲/)[0]
  const hookStructureSec = findSections(
    outlineSections,
    /爽笑结构|双轨反差|双线|核心矛盾|期待|钩子|重点精细拆解/
  ).find((s) => s !== positioningSec)
  const volumeSec = findSections(outlineSections, /卷域|宏观结构|三卷|篇幅总控|故事架构|分卷/)[0]
  const characterSec =
    findSections(outlineSections, /核心人物|人物出场|成长弧光|角色/)[0] ??
    findSections(worldSections, /双流派|核心人物|角色|势力/)[0]
  const foreshadowSec = findSections(outlineSections, /伏笔|回收矩阵|暗线/)[0]

  const scalePlan = extractPlanMetaValue(planText, /篇幅与章节规划|篇幅|规模/)
  const deliveryRule = extractPlanMetaValue(planText, /交付与字数约束|交付/)
  const tonePlan = extractPlanMetaValue(planText, /文风基调|文风/)
  const planReq = extractPlanCoreRequirement(planText) || briefText.trim()

  const premSource = positioningSec?.content || planReq || worldText || outlineText
  const premBullets = extractBulletsOrLines(premSource, 5)
  const premiseBlock =
    premBullets.length > 0
      ? premBullets.join('\n')
      : `- ${compactSummaryParagraph(premSource, 260)}`

  const chHooks = outlineText ? extractChapterHooks(outlineText, 5) : []
  const worldHighlights = findSections(worldSections, /反差|代价|铁律|禁令|双流派/)
    .slice(0, 3)
    .map((s) => `- **${s.heading}**：${compactSummaryParagraph(s.content, 150)}`)
    .filter((line) => !line.endsWith('：'))
  const hookLines = hookStructureSec
    ? extractBulletsOrLines(hookStructureSec.content, 6)
    : chHooks.length > 0
      ? chHooks
      : worldHighlights
  const expectBlock =
    hookLines.length > 0
      ? hookLines.join('\n')
      : `- **核心看点**：围绕「${compactSummaryParagraph(planReq || title, 160)}」持续升级冲突与爽点闭环。`

  const worldIntroSec = findSections(worldSections, /时代背景|世界观总纲|双轨反差/)[0]
  const rawCoreSnippets = [
    compactSummaryParagraph(worldIntroSec?.content || '', 120),
    compactSummaryParagraph(planReq || positioningSec?.content || '', 140),
    compactSummaryParagraph(hookStructureSec?.content || '', 100)
  ].filter(Boolean)
  const coreStoryParts: string[] = []
  for (const part of rawCoreSnippets) {
    if (!coreStoryParts.some((prev) => prev.includes(part.slice(0, 24)) || part.includes(prev.slice(0, 24)))) {
      coreStoryParts.push(part)
    }
  }
  const coreStory =
    compactSummaryParagraph(coreStoryParts.join(' '), 240) ||
    compactSummaryParagraph(outlineText || worldText || planReq, 220) ||
    `《${title}》主线围绕核心冲突展开。`

  const questionBullets: string[] = []
  if (scalePlan) questionBullets.push(`- **篇幅与节奏规格**：${scalePlan}`)
  if (tonePlan) questionBullets.push(`- **文风与爽感调性**：${tonePlan}`)
  if (deliveryRule) questionBullets.push(`- **阶段交付规划**：${compactSummaryParagraph(deliveryRule, 140)}`)
  if (foreshadowSec) {
    const foreshadowSummary =
      compactSummaryParagraph(foreshadowSec.content, 180) ||
      extractTableRowTitles(foreshadowSec.content, 6).join('；')
    if (foreshadowSummary) {
      questionBullets.push(`- **核心悬念与伏笔回收**：${foreshadowSummary}`)
    }
  }
  if (!foreshadowSec || !questionBullets.some((b) => b.includes('核心悬念与伏笔回收'))) {
    const openingHooks = extractChapterHooks(outlineText, 3)
    if (openingHooks.length > 0) {
      questionBullets.push(`- **开篇强追读钩子**：`)
      questionBullets.push(...openingHooks.map((h) => `  ${h}`))
    }
  }
  if (questionBullets.length === 0) {
    questionBullets.push(`- **主线追读锚点**：围绕《${title}》核心目标推进破局、身份/实力跃迁与悬念回收。`)
  }

  const lines: string[] = [
    `# 《${title}》Story DNA`,
    '',
    `> 自动提炼自：${formatSyncSourceLabel(stage)}（可直接手动修改；一旦人工编辑，系统将完整保留你的修改不再覆盖）`,
    '',
    '## 创作初衷与商业定位',
    premiseBlock,
    '',
    '## 核心期待场面与爽点引擎',
    expectBlock,
    '',
    '## 百字核心故事',
    coreStory,
    '',
    '## 核心追读问题与主线驱动',
    ...questionBullets
  ]

  if (volumeSec) {
    const volBody = extractMarkdownTable(volumeSec.content, 8) || cleanTextSnippet(volumeSec.content, 600)
    if (volBody.trim()) {
      lines.push('', '## 卷域与篇幅蓝图', volBody)
    }
  }

  if (characterSec) {
    const charBullets = extractBulletsOrLines(characterSec.content, 8)
    if (charBullets.length > 0) {
      lines.push('', '## 核心人物速览', ...charBullets)
    }
  }

  return lines.join('\n')
}

function buildStyleVoiceCard(ctx: {
  title: string
  stage: ScaffoldSyncParams['stage']
  styleDirective: string
  planText: string
  worldText: string
  outlineText: string
  draftText: string
}): string | null {
  const { title, stage, styleDirective, planText, worldText, outlineText, draftText } = ctx
  const tonePlan = extractPlanMetaValue(planText, /文风基调|文风/)
  if (!tonePlan && !styleDirective.trim() && !worldText && !outlineText && !draftText) return null

  const worldSections = worldText ? parseMarkdownSections(worldText) : []
  const outlineSections = outlineText ? parseMarkdownSections(outlineText) : []

  const antiContrastSec =
    findSections(worldSections, /双轨反差|风格锚点|美学法则/)[0] ??
    findSections(outlineSections, /商业定位|双轨反差|执行标准/)[0]
  const lexiconSec = findSections(worldSections, /对照词典|术语|黑话|名词/)[0]
  const execStdSec = findSections(outlineSections, /执行标准|重点精细拆解/)[0]

  const styleBody =
    tonePlan ||
    compactSummaryParagraph(antiContrastSec?.content || styleDirective, 260) ||
    '结合作品题材与目标读者爽感节奏，保持叙事流畅、人物口吻鲜明、冲突紧凑。'

  const constraintLines: string[] = []
  if (styleDirective.trim()) {
    constraintLines.push(...extractBulletsOrLines(styleDirective, 6))
  }
  if (antiContrastSec) {
    constraintLines.push(...extractBulletsOrLines(antiContrastSec.content, 4))
  }
  if (execStdSec) {
    const execSummary = compactSummaryParagraph(execStdSec.content, 200)
    if (execSummary) constraintLines.push(`- **节奏与场景执行基准**：${execSummary}`)
  }

  const proseExcerpt = draftText ? extractProseBodyExcerpt(draftText, false, 230) : ''

  const lines: string[] = [
    `# 《${title}》文风与声口卡`,
    '',
    `> 自动同步自：${formatSyncSourceLabel(stage)}（若你手动调整声口标准或定调切片，系统将尊重并保留你的版本）`,
    '',
    '## 叙事声口与文风定位',
    `- **核心声口定调**：${styleBody}`
  ]

  if (constraintLines.length > 0) {
    lines.push('', '## 核心表达规范与禁忌', ...Array.from(new Set(constraintLines)).slice(0, 8))
  }

  if (lexiconSec) {
    const lexTable = extractMarkdownTable(lexiconSec.content, 12)
    if (lexTable) {
      lines.push('', '## 标志性术语与语境锚点', lexTable)
    }
  }

  lines.push(
    '',
    '## 定调原文切片（150-250字）',
    proseExcerpt ||
      `已按「${compactSummaryParagraph(styleBody, 80)}」锁定开篇叙事声口，待第 1 章正文落盘后将自动抽取实写原文切片替换此处。`
  )

  return lines.join('\n')
}

function buildCharacterLedger(ctx: {
  title: string
  stage: ScaffoldSyncParams['stage']
  worldText: string
  outlineText: string
  planText: string
}): string | null {
  const { title, stage, worldText, outlineText, planText } = ctx
  const outlineSections = outlineText ? parseMarkdownSections(outlineText) : []
  const worldSections = worldText ? parseMarkdownSections(worldText) : []

  const outlineCharSec = findSections(outlineSections, /核心人物|人物出场|成长弧光|人物档案/)
  const worldCharSec = findSections(worldSections, /双流派|核心人物|人物|群像|执律|角色/)
  const planReq = extractPlanCoreRequirement(planText)

  if (outlineCharSec.length === 0 && worldCharSec.length === 0) return null

  const blocks: string[] = [
    `# 《${title}》角色状态台账`,
    '',
    `> 自动汇总自：${formatSyncSourceLabel(stage)}（含主角与核心群像初始状态、流派锚点与出场轨迹）`
  ]

  for (const sec of outlineCharSec.slice(0, 2)) {
    blocks.push('', `## ${sec.heading}`, cleanTextSnippet(sec.content, 2400))
  }

  if (outlineCharSec.length === 0) {
    for (const sec of worldCharSec.slice(0, 2)) {
      blocks.push('', `## ${sec.heading}`, cleanTextSnippet(sec.content, 1800))
    }
  } else {
    const contrastSec = worldCharSec.find((s) => /对比|双流派|镜像/.test(s.heading))
    const table = contrastSec ? extractMarkdownTable(contrastSec.content, 8) : null
    if (contrastSec && table) {
      blocks.push('', `## ${contrastSec.heading}`, table)
    }
  }

  if (planReq && /新角色|主角|人物/.test(planReq)) {
    blocks.push('', '## 本轮角色补充要点', compactSummaryParagraph(planReq, 220))
  }

  return blocks.join('\n')
}

function buildForeshadowingLedger(ctx: {
  title: string
  stage: ScaffoldSyncParams['stage']
  outlineText: string
  worldText: string
}): string | null {
  const { title, stage, outlineText, worldText } = ctx
  if (!outlineText && !worldText) return null

  const outlineSections = outlineText ? parseMarkdownSections(outlineText) : []
  const matrixSec = findSections(outlineSections, /伏笔|回收矩阵|角色资产|笑点回收/)[0]
  const hooks = outlineText ? extractChapterHooks(outlineText, 15) : []

  if (!matrixSec && hooks.length === 0) return null

  const lines: string[] = [
    `# 《${title}》伏笔台账`,
    '',
    `> 自动同步自：${formatSyncSourceLabel(stage)}`
  ]

  if (matrixSec) {
    lines.push('', `## ${matrixSec.heading}`, cleanTextSnippet(matrixSec.content, 3000))
  }

  if (hooks.length > 0) {
    lines.push('', '## 分章悬念与章末钩子追踪', ...hooks)
  }

  return lines.join('\n')
}

function buildChapterHandoffCard(ctx: {
  title: string
  stage: ScaffoldSyncParams['stage']
  outlineText: string
  draftText: string
  draftRelPath: string
}): string | null {
  const { title, stage, outlineText, draftText, draftRelPath } = ctx
  if (draftText && countPlainChars(draftText) >= 80) {
    const excerpt = extractProseBodyExcerpt(draftText, true, 240)
    return [
      `# 《${title}》章节交接卡`,
      '',
      `> 自动同步自：${formatSyncSourceLabel(stage)}`,
      '',
      `- **最新已落盘章节**：\`${draftRelPath || '正文/第001章_序幕.md'}\``,
      `- **当前篇幅统计**：约 ${countPlainChars(draftText).toLocaleString()} 字`,
      '',
      '## 尾段上下文交接切片',
      excerpt
    ].join('\n')
  }

  if (!outlineText) return null
  const outlineSections = parseMarkdownSections(outlineText)
  const ch1Sec =
    findSections(outlineSections, /^第\s*0*1\s*[章集节回]/)[0] ??
    findSections(outlineSections, /重点精细拆解|前\s*\d+\s*章/)[0]
  if (!ch1Sec) return null

  return [
    `# 《${title}》章节交接卡`,
    '',
    `> 自动同步自：${formatSyncSourceLabel(stage)}`,
    '',
    '- **当前进度**：已完成世界观与大纲蓝图，待进入第 1 章正文创作',
    `- **下一执行节点**：\`正文/第001章_序幕.md\``,
    '',
    '## 开篇第 1 章动笔交接基准',
    cleanTextSnippet(ch1Sec.content, 1200)
  ].join('\n')
}

function buildShortWebnovelScaffold(ctx: {
  title: string
  stage: ScaffoldSyncParams['stage']
  subTemplate?: SubTemplateId
  briefText: string
  styleDirective: string
  planText: string
  worldText: string
  outlineText: string
  draftText: string
}): { conceptCard: string | null; statusCard: string | null } {
  const { title, stage, subTemplate, briefText, styleDirective, planText, worldText, outlineText, draftText } = ctx
  if (!planText && !worldText && !outlineText && !briefText.trim()) {
    return { conceptCard: null, statusCard: null }
  }

  const outlineSections = outlineText ? parseMarkdownSections(outlineText) : []
  const worldSections = worldText ? parseMarkdownSections(worldText) : []
  const beatTable = outlineText ? extractMarkdownTable(outlineText, 16) : null
  const ruleSec = findSections(worldSections, /规则|代价|约束|核心设定/)[0]
  const planReq = extractPlanCoreRequirement(planText) || briefText.trim()
  const scaleLabel = subTemplate === 'short-microdrama' ? 'microdrama (2-5万字)' : 'flash (1-3万字)'
  const excerpt = draftText ? extractProseBodyExcerpt(draftText, false, 260) : ''

  const conceptLines = [
    `# 《${title}》脑洞与节拍卡`,
    '',
    `> 自动同步自：${formatSyncSourceLabel(stage)}（若你手动编辑本文件，后续流程不会覆盖）`,
    '',
    `- **体量模板**：${scaleLabel}`,
    `- **核心脑洞规则**：${compactSummaryParagraph(planReq || outlineText || worldText, 240)}`,
    `- **规则约束/代价**：${compactSummaryParagraph(ruleSec?.content || worldText || styleDirective, 220) || '遵循开篇核心矛盾与代价闭环'}`,
    `- **单篇声口切片（200-300字）**：${excerpt || `已锁定文风基调：${compactSummaryParagraph(extractPlanMetaValue(planText, /文风/) || styleDirective, 120) || '强节奏直给爽感'}`}`,
    '',
    '## 爽感叠加节拍表',
    '',
    beatTable || cleanTextSnippet(outlineSections[0]?.content || planReq, 800)
  ]

  const charSec = findSections(outlineSections, /人物|角色/)[0] ?? findSections(worldSections, /人物|角色/)[0]
  const hooks = extractChapterHooks(outlineText, 6)
  const statusLines = [
    `# 《${title}》轻量状态卡`,
    '',
    `- **当前进度**：${draftText ? '已落盘正文并完成阶段同步' : outlineText ? '大纲节拍已就绪，待开篇写作' : '企划与规则已确立'}`,
    `- **已明牌线索**：${hooks.length > 0 ? hooks.map((h) => h.replace(/^-\s*/, '')).join('；') : compactSummaryParagraph(planReq, 160)}`,
    `- **人物当前状态**：${compactSummaryParagraph(charSec?.content || worldText || planReq, 220) || '主要角色已建档待出场'}`
  ]

  return {
    conceptCard: conceptLines.join('\n'),
    statusCard: statusLines.join('\n')
  }
}

function buildDramaScaffold(ctx: {
  title: string
  stage: ScaffoldSyncParams['stage']
  subTemplate?: SubTemplateId
  briefText: string
  styleDirective: string
  planText: string
  worldText: string
  outlineText: string
  draftText: string
}): { masterCard: string | null; beatCard: string | null } {
  const { title, stage, subTemplate, briefText, styleDirective, planText, worldText, outlineText, draftText } = ctx
  if (!planText && !worldText && !outlineText && !briefText.trim()) {
    return { masterCard: null, beatCard: null }
  }

  const genre =
    subTemplate === 'drama-comic' ? 'comic-drama' : subTemplate === 'drama-shadiao' ? 'shadiao' : 'ai-drama'
  const worldSections = worldText ? parseMarkdownSections(worldText) : []
  const outlineSections = outlineText ? parseMarkdownSections(outlineText) : []
  const charSec = findSections(worldSections, /资产|人物|角色|声线|场景/)[0] ?? findSections(outlineSections, /人物|角色/)[0]
  const planReq = extractPlanCoreRequirement(planText) || briefText.trim()
  const excerpt = draftText ? extractProseBodyExcerpt(draftText, false, 220) : ''

  const masterCard = [
    `# 《${title}》季播总案与控算力资产表`,
    '',
    `> 自动同步自：${formatSyncSourceLabel(stage)}`,
    '',
    `- **剧种模板**：${genre}`,
    '- **红果 40× 合规红线**：单集旁白/OS 占比 ≤ 20%，以角色口型对白推进',
    `- **核心季播卖点**：${compactSummaryParagraph(planReq || outlineText, 240)}`,
    '',
    '## 固定资产槽位',
    charSec ? cleanTextSnippet(charSec.content, 1000) : `- \`@CHAR-01\` 核心人物与场景资产：${compactSummaryParagraph(worldText || planReq, 240)}`,
    '',
    '## 单剧声口切片',
    excerpt || compactSummaryParagraph(extractPlanMetaValue(planText, /文风/) || styleDirective || planReq, 180)
  ].join('\n')

  const epSec = findSections(outlineSections, /第\s*0*1\s*集|黄金|分集|卡点/)[0] ?? outlineSections[0]
  const beatCard = epSec
    ? [
        `# 《${title}》分集卡点纲`,
        '',
        `> 自动同步自：${formatSyncSourceLabel(stage)}`,
        '',
        `## ${epSec.heading}`,
        cleanTextSnippet(epSec.content, 2000)
      ].join('\n')
    : null

  return { masterCard, beatCard }
}

export function syncProjectScaffoldFiles(params: ScaffoldSyncParams): string[] {
  const projectRoot = path.resolve(params.projectRoot)
  if (!projectRoot || !fs.existsSync(projectRoot)) return []

  const planText = (params.planText ?? readOptionalRelFile(projectRoot, ['规划/plan.md'])).trim()
  const worldText = (
    params.worldText ??
    readOptionalRelFile(projectRoot, ['设定/世界观/00_核心规则.md', '规划/worldplan.md'])
  ).trim()
  const outlineText = (
    params.outlineText ??
    readOptionalRelFile(projectRoot, ['大纲/01_故事架构.md', '规划/outlineplan.md'])
  ).trim()
  const latestProse = params.draftText?.trim()
    ? {
        relPath: params.draftRelPath || '正文/第001章_序幕.md',
        content: stripAutoSyncMarker(stripAgentMarkupForDisplay(params.draftText)).trim()
      }
    : findLatestSubstantiveProseFile(projectRoot, params.mode)
  const draftText = latestProse?.content ?? ''
  const draftRelPath = latestProse?.relPath ?? params.draftRelPath ?? '正文/第001章_序幕.md'
  const briefText = (params.briefText ?? '').trim()
  const styleDirective = (params.styleDirective ?? '').trim()

  const updated: string[] = []

  const writeScaffoldIfAllowed = (relPath: string, body: string | null) => {
    if (!body || !body.trim()) return
    const normRel = relPath.replace(/\\/g, '/')
    const absPath = path.resolve(projectRoot, ...normRel.split('/'))
    if (!absPath.toLowerCase().startsWith(projectRoot.toLowerCase() + path.sep)) return

    if (fs.existsSync(absPath) && fs.statSync(absPath).isFile()) {
      const existing = fs.readFileSync(absPath, 'utf8')
      if (!isScaffoldPlaceholderContent(existing) && !isAutoSyncedUnmodified(existing)) {
        // User manually customized this file; preserve their edits untouched.
        return
      }
      const nextRaw = wrapWithAutoSyncMarker(body)
      if (stripAutoSyncMarker(existing).trim() === stripAutoSyncMarker(nextRaw).trim()) {
        return
      }
      fs.writeFileSync(absPath, nextRaw, 'utf8')
      updated.push(normRel)
      return
    }

    fs.mkdirSync(path.dirname(absPath), { recursive: true })
    fs.writeFileSync(absPath, wrapWithAutoSyncMarker(body), 'utf8')
    updated.push(normRel)
  }

  if (params.mode === 'short-webnovel') {
    const res = buildShortWebnovelScaffold({
      title: params.title,
      stage: params.stage,
      subTemplate: params.subTemplate,
      briefText,
      styleDirective,
      planText,
      worldText,
      outlineText,
      draftText
    })
    writeScaffoldIfAllowed('00_脑洞与节拍.md', res.conceptCard)
    writeScaffoldIfAllowed('01_轻量状态.md', res.statusCard)
    return updated
  }

  if (params.mode === 'drama-script') {
    const res = buildDramaScaffold({
      title: params.title,
      stage: params.stage,
      subTemplate: params.subTemplate,
      briefText,
      styleDirective,
      planText,
      worldText,
      outlineText,
      draftText
    })
    writeScaffoldIfAllowed('00_季播总案与资产表.md', res.masterCard)
    writeScaffoldIfAllowed('01_分集卡点纲.md', res.beatCard)
    return updated
  }

  // Default: long-novel workspace
  writeScaffoldIfAllowed(
    '大纲/00_故事DNA.md',
    buildLongNovelStoryDna({
      title: params.title,
      stage: params.stage,
      briefText,
      planText,
      worldText,
      outlineText
    })
  )

  writeScaffoldIfAllowed(
    '正文/00_文风与声口卡.md',
    buildStyleVoiceCard({
      title: params.title,
      stage: params.stage,
      styleDirective,
      planText,
      worldText,
      outlineText,
      draftText
    })
  )

  writeScaffoldIfAllowed(
    '追踪/角色状态.md',
    buildCharacterLedger({
      title: params.title,
      stage: params.stage,
      worldText,
      outlineText,
      planText
    })
  )

  writeScaffoldIfAllowed(
    '追踪/伏笔.md',
    buildForeshadowingLedger({
      title: params.title,
      stage: params.stage,
      outlineText,
      worldText
    })
  )

  writeScaffoldIfAllowed(
    '追踪/章节交接.md',
    buildChapterHandoffCard({
      title: params.title,
      stage: params.stage,
      outlineText,
      draftText,
      draftRelPath
    })
  )

  return updated
}
