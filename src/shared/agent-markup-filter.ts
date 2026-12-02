import type {
  ChapterAllocationMode,
  CreationMode,
  DeliveryBatchMode,
  MilestoneStopAt,
  ProseReviewTiming,
  ReviewMode,
  SubTemplateId,
  SwarmCrewActionDirective,
  SwarmMemberRole,
  WordCountToleranceMode,
  WorldOutlineReviewPolicy
} from './types'

/**
 * Helpers for hiding internal Agent / Skill engineering metadata tags
 * (such as L0/L1/L2, Status, ID: CH-001, ARC-001, SEQ-001, RULE-NNN,
 * and `<inknexus_confirm_plan>...</inknexus_confirm_plan>` control blocks)
 * from clean user-facing reading, review reports, and chat transcripts,
 * while preserving original metadata safely when saving edited files.
 */

export interface ParsedConfirmPlanDirective {
  title?: string
  summary?: string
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
  reviewMode?: ReviewMode
  worldOutlineReviewPolicy?: WorldOutlineReviewPolicy
  proseReviewTiming?: ProseReviewTiming
  workflowSteps?: string[]
}

export interface ParsedDispatchDirective {
  taskSummary: string
  targetRelPath?: string
  needsWorldArchitect?: boolean
  needsOutlineArchitect?: boolean
  needsWriter?: boolean
  needsReview?: boolean
  deliveryBatchMode?: DeliveryBatchMode
  deliveryChapterCount?: number
  chapterAllocationMode?: ChapterAllocationMode
  plannedChapterCount?: number
  wordsPerChapter?: number
}

export interface ParsedPeerMessageDirective {
  to: SwarmMemberRole
  message: string
}

export interface ParsedStepDirective {
  action: 'add' | 'update' | 'complete' | 'revise'
  id?: string
  title: string
  detail?: string
}

const CONTROL_TAG_NAMES = [
  'inknexus_confirm_plan',
  'inknexus_timer',
  'inknexus_step',
  'inknexus_dispatch',
  'inknexus_peer',
  'inknexus_crew_action'
] as const

type ControlTagName = (typeof CONTROL_TAG_NAMES)[number]

function scanBalancedBraceEnd(text: string, openBraceIdx: number): number {
  if (text[openBraceIdx] !== '{') return -1
  let depth = 0
  let inString = false
  let escaped = false
  for (let i = openBraceIdx; i < text.length; i++) {
    const ch = text[i]
    if (inString) {
      if (escaped) {
        escaped = false
      } else if (ch === '\\') {
        escaped = true
      } else if (ch === '"') {
        inString = false
      }
      continue
    }
    if (ch === '"') {
      inString = true
      continue
    }
    if (ch === '{') {
      depth += 1
    } else if (ch === '}') {
      depth -= 1
      if (depth === 0) return i
    }
  }
  return -1
}

function escapeRawNewlinesInJsonStrings(input: string): string {
  let out = ''
  let inString = false
  let escaped = false
  for (let i = 0; i < input.length; i++) {
    const ch = input[i]
    if (inString) {
      if (escaped) {
        out += ch
        escaped = false
      } else if (ch === '\\') {
        out += ch
        escaped = true
      } else if (ch === '"') {
        out += ch
        inString = false
      } else if (ch === '\n') {
        out += '\\n'
      } else if (ch === '\r') {
        // drop raw CR inside JSON string
      } else {
        out += ch
      }
      continue
    }
    if (ch === '"') inString = true
    out += ch
  }
  return out
}

export function safeParseDirectiveJson(raw: string): Record<string, unknown> | null {
  if (!raw) return null
  const trimmed = raw
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/```\s*$/i, '')
    .trim()
  if (!trimmed) return null

  const tryParse = (s: string): Record<string, unknown> | null => {
    try {
      const parsed = JSON.parse(s) as unknown
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>
      }
    } catch {
      // ignore
    }
    return null
  }

  const direct = tryParse(trimmed)
  if (direct) return direct

  const repaired = escapeRawNewlinesInJsonStrings(trimmed)
    .replace(/,\s*([}\]])/g, '$1')
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
  const parsedRepaired = tryParse(repaired)
  if (parsedRepaired) return parsedRepaired

  // Fallback: strip trailing commas again after extracting outermost {...}
  const firstBrace = repaired.indexOf('{')
  const lastBrace = repaired.lastIndexOf('}')
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    return tryParse(repaired.slice(firstBrace, lastBrace + 1).replace(/,\s*([}\]])/g, '$1'))
  }
  return null
}

interface ControlDirectiveMatch {
  start: number
  end: number
  innerText: string
}

function findControlDirectiveBlocks(rawText: string, tagName: ControlTagName): ControlDirectiveMatch[] {
  if (!rawText) return []
  const matches: ControlDirectiveMatch[] = []
  const tagLower = tagName.toLowerCase()
  const lower = rawText.toLowerCase()

  const overlapsExisting = (start: number, end: number) =>
    matches.some((m) => Math.max(m.start, start) < Math.min(m.end, end))

  // 1. Standard or full-width XML tags: <tag>...</tag> or ＜tag＞...＜/tag＞
  const xmlRe = new RegExp(
    `[<＜]\\s*${tagName}\\s*[>＞]([\\s\\S]*?)[<＜]\\s*\\/\\s*${tagName}\\s*[>＞]`,
    'gi'
  )
  let m: RegExpExecArray | null
  while ((m = xmlRe.exec(rawText)) !== null) {
    matches.push({
      start: m.index,
      end: m.index + m[0].length,
      innerText: m[1] ?? ''
    })
  }

  // 2. Fenced code block: ```tagName\n{...}\n```
  const fenceRe = new RegExp(`\`\`\`\\s*${tagName}\\b([\\s\\S]*?)\`\`\``, 'gi')
  while ((m = fenceRe.exec(rawText)) !== null) {
    const start = m.index
    const end = m.index + m[0].length
    if (!overlapsExisting(start, end)) {
      matches.push({ start, end, innerText: m[1] ?? '' })
    }
  }

  // 3. Unclosed XML tag, inline backtick (`tagName{...}`), or bare prefix (tagName{...})
  let searchPos = 0
  while (searchPos < lower.length) {
    const idx = lower.indexOf(tagLower, searchPos)
    if (idx === -1) break
    searchPos = idx + tagLower.length

    // Skip if this occurrence is part of a closing tag (`</tagName>`) or already matched
    let prefixStart = idx
    let hasOpenBacktick = false
    let lookBack = idx - 1
    while (lookBack >= 0 && /\s/.test(rawText[lookBack])) lookBack--
    if (lookBack >= 0 && rawText[lookBack] === '/') {
      continue
    }
    if (lookBack >= 0 && (rawText[lookBack] === '<' || rawText[lookBack] === '＜')) {
      prefixStart = lookBack
      if (lookBack - 1 >= 0 && rawText[lookBack - 1] === '`') {
        prefixStart = lookBack - 1
        hasOpenBacktick = true
      }
    } else if (lookBack >= 0 && rawText[lookBack] === '`') {
      prefixStart = lookBack
      hasOpenBacktick = true
    } else if (idx > 0 && /[a-z0-9_]/i.test(rawText[idx - 1])) {
      // Avoid matching inside a longer identifier
      continue
    }

    let cursor = idx + tagLower.length
    // Ensure tag name ends cleanly (not part of a longer identifier)
    if (cursor < rawText.length && /[a-z0-9_]/i.test(rawText[cursor])) {
      continue
    }
    while (cursor < rawText.length && /\s/.test(rawText[cursor])) cursor++
    if (rawText[cursor] === '>' || rawText[cursor] === '＞') {
      cursor += 1
    }
    while (cursor < rawText.length && /[\s:：]/.test(rawText[cursor])) cursor++
    if (rawText.slice(cursor, cursor + 7).toLowerCase() === '```json') {
      cursor += 7
      while (cursor < rawText.length && /\s/.test(rawText[cursor])) cursor++
    } else if (rawText.slice(cursor, cursor + 3) === '```') {
      cursor += 3
      while (cursor < rawText.length && /\s/.test(rawText[cursor])) cursor++
    }

    if (rawText[cursor] !== '{') continue
    const closeBrace = scanBalancedBraceEnd(rawText, cursor)
    if (closeBrace === -1) continue

    let end = closeBrace + 1
    const tail = rawText.slice(end)
    const closeTailMatch = tail.match(
      new RegExp(`^\\s*(?:\`\`\`|\\\`|[<＜]\\s*\\/\\s*${tagName}\\s*[>＞])`, 'i')
    )
    if (closeTailMatch) {
      end += closeTailMatch[0].length
    } else if (hasOpenBacktick) {
      const bt = tail.match(/^\s*`/)
      if (bt) end += bt[0].length
    }

    if (!overlapsExisting(prefixStart, end)) {
      matches.push({
        start: prefixStart,
        end,
        innerText: rawText.slice(cursor, closeBrace + 1)
      })
    }
  }

  return matches.sort((a, b) => a.start - b.start)
}

function stripIncompleteControlTagTails(text: string): string {
  let out = text
  for (const tag of CONTROL_TAG_NAMES) {
    // Unclosed <tag... or ＜tag... or ```tag... or `tag{... or bare tag{...
    const unclosedRe = new RegExp(
      `(?:\\\`\\\`\\\`\\s*|\\\`\\s*|[<＜]\\s*)?${tag}\\b[\\s\\S]*$`,
      'i'
    )
    const m = out.match(unclosedRe)
    if (m && m.index !== undefined) {
      const tail = m[0]
      // Only strip bare prefix when followed by '<', '>', '{', ':', or '`', or at the very end as streaming prefix
      if (/^[`＜<]/.test(tail) || new RegExp(`^${tag}\\s*(?:[>＞:：{]|$)`, 'i').test(tail)) {
        out = out.slice(0, m.index)
      }
    }
  }
  // Partial streaming opening prefix like `<inknexus_confirm` or `` `inknexus_confirm ``
  out = out.replace(
    /(?:```|\`|<|＜)\/?ink(?:n(?:e(?:x(?:u(?:s(?:_[a-z_]*)?)?)?)?)?)?$/i,
    ''
  )
  // Unclosed thinking tag or partial `<th...` streaming prefix
  out = out.replace(/<(?:think|thinking|thought)\s*>[\s\S]*$/i, '')
  out = out.replace(
    /<th(?:i(?:n(?:k(?:i(?:n(?:g)?)?)?)?)?|o(?:u(?:g(?:h(?:t)?)?)?)?)?\s*$/i,
    ''
  )
  return out
}

export function parseAgentStepDirectives(rawText: string): ParsedStepDirective[] {
  if (!rawText) return []
  const out: ParsedStepDirective[] = []
  for (const m of findControlDirectiveBlocks(rawText, 'inknexus_step')) {
    const obj = safeParseDirectiveJson(m.innerText)
    if (!obj) continue
    const title = typeof obj.title === 'string' ? obj.title.trim() : ''
    if (!title) continue
    const rawAction = typeof obj.action === 'string' ? obj.action.toLowerCase() : 'add'
    const action: ParsedStepDirective['action'] =
      rawAction === 'update' || rawAction === 'complete' || rawAction === 'revise'
        ? rawAction
        : 'add'
    out.push({
      action,
      id: typeof obj.id === 'string' && obj.id.trim() ? obj.id.trim() : undefined,
      title: title.slice(0, 48),
      detail: typeof obj.detail === 'string' && obj.detail.trim() ? obj.detail.trim().slice(0, 80) : undefined
    })
  }
  return out
}

export interface ParsedTimerDirective {
  delayMs: number
  reason: string
  prompt: string
  mode: 'once' | 'interval'
  maxFires: number
}

export function parseAgentTimerDirectives(rawText: string): ParsedTimerDirective[] {
  if (!rawText) return []
  const out: ParsedTimerDirective[] = []
  for (const m of findControlDirectiveBlocks(rawText, 'inknexus_timer')) {
    const obj = safeParseDirectiveJson(m.innerText)
    if (!obj) continue
    const delayMsRaw =
      typeof obj.delayMs === 'number' && Number.isFinite(obj.delayMs)
        ? obj.delayMs
        : typeof obj.delaySeconds === 'number' && Number.isFinite(obj.delaySeconds)
          ? obj.delaySeconds * 1000
          : 0
    const prompt = typeof obj.prompt === 'string' ? obj.prompt.trim() : ''
    const reason =
      typeof obj.reason === 'string' && obj.reason.trim()
        ? obj.reason.trim()
        : '定时推进与状态复核'
    if (delayMsRaw <= 0 || !prompt) continue
    const mode: 'once' | 'interval' = obj.mode === 'interval' ? 'interval' : 'once'
    const maxFiresRaw =
      typeof obj.maxFires === 'number' && Number.isFinite(obj.maxFires) && obj.maxFires > 0
        ? Math.min(3, Math.round(obj.maxFires))
        : 1
    out.push({
      delayMs: Math.round(delayMsRaw),
      reason,
      prompt,
      mode,
      maxFires: mode === 'once' ? 1 : maxFiresRaw
    })
  }
  return out
}

export function parseAgentDispatchDirective(rawText: string): ParsedDispatchDirective | null {
  if (!rawText) return null
  const blocks = findControlDirectiveBlocks(rawText, 'inknexus_dispatch')
  for (const m of blocks) {
    const obj = safeParseDirectiveJson(m.innerText)
    if (!obj) continue
    const taskSummary =
      typeof obj.taskSummary === 'string' && obj.taskSummary.trim()
        ? obj.taskSummary.trim()
        : typeof obj.goal === 'string' && obj.goal.trim()
          ? obj.goal.trim()
          : typeof obj.summary === 'string' && obj.summary.trim()
            ? obj.summary.trim()
            : ''
    if (!taskSummary) continue
    return {
      taskSummary,
      ...(typeof obj.targetRelPath === 'string' && obj.targetRelPath.trim()
        ? { targetRelPath: obj.targetRelPath.trim() }
        : {}),
      ...(typeof obj.needsWorldArchitect === 'boolean'
        ? { needsWorldArchitect: obj.needsWorldArchitect }
        : {}),
      ...(typeof obj.needsOutlineArchitect === 'boolean'
        ? { needsOutlineArchitect: obj.needsOutlineArchitect }
        : {}),
      ...(typeof obj.needsWriter === 'boolean' ? { needsWriter: obj.needsWriter } : {}),
      ...(typeof obj.needsReview === 'boolean' ? { needsReview: obj.needsReview } : {}),
      ...(obj.deliveryBatchMode === 'full-work' || obj.deliveryBatchMode === 'custom-chapters'
        ? { deliveryBatchMode: obj.deliveryBatchMode }
        : {}),
      ...(typeof obj.deliveryChapterCount === 'number' && obj.deliveryChapterCount > 0
        ? { deliveryChapterCount: Math.round(obj.deliveryChapterCount) }
        : {}),
      ...(obj.chapterAllocationMode === 'auto' ||
      obj.chapterAllocationMode === 'by-chapter-count' ||
      obj.chapterAllocationMode === 'by-words-per-chapter'
        ? { chapterAllocationMode: obj.chapterAllocationMode }
        : {}),
      ...(typeof obj.plannedChapterCount === 'number' && obj.plannedChapterCount > 0
        ? { plannedChapterCount: Math.round(obj.plannedChapterCount) }
        : {}),
      ...(typeof obj.wordsPerChapter === 'number' && obj.wordsPerChapter > 0
        ? { wordsPerChapter: Math.round(obj.wordsPerChapter) }
        : {})
    }
  }
  return null
}

export function parseAgentPeerMessages(rawText: string): ParsedPeerMessageDirective[] {
  if (!rawText) return []
  const out: ParsedPeerMessageDirective[] = []
  const roleMap: Record<string, SwarmMemberRole> = {
    'world-architect': 'world-architect',
    world: 'world-architect',
    世界观工程师: 'world-architect',
    世界观策划: 'world-architect',
    'outline-architect': 'outline-architect',
    outline: 'outline-architect',
    大纲工程师: 'outline-architect',
    大纲策划: 'outline-architect',
    writer: 'writer',
    作者: 'writer',
    reviewer1: 'reviewer1',
    '审查1': 'reviewer1',
    审查: 'reviewer1',
    reviewer2: 'reviewer2',
    '审查2': 'reviewer2',
    coordinator: 'coordinator',
    总管: 'coordinator'
  }
  for (const m of findControlDirectiveBlocks(rawText, 'inknexus_peer')) {
    const obj = safeParseDirectiveJson(m.innerText)
    if (!obj) continue
    const toRaw = typeof obj.to === 'string' ? obj.to.trim().toLowerCase() : ''
    const message = typeof obj.message === 'string' ? obj.message.trim() : ''
    if (!message) continue
    const mapped = roleMap[toRaw]
    if (mapped) {
      out.push({ to: mapped, message })
    }
  }
  return out
}

function normalizeRoleAlias(rawRole: unknown): SwarmMemberRole | undefined {
  if (typeof rawRole !== 'string') return undefined
  const key = rawRole.trim().toLowerCase()
  const roleMap: Record<string, SwarmMemberRole> = {
    'world-architect': 'world-architect',
    world: 'world-architect',
    世界观工程师: 'world-architect',
    世界观策划: 'world-architect',
    'outline-architect': 'outline-architect',
    outline: 'outline-architect',
    大纲工程师: 'outline-architect',
    大纲策划: 'outline-architect',
    writer: 'writer',
    作者: 'writer',
    reviewer1: 'reviewer1',
    '审查1': 'reviewer1',
    审查: 'reviewer1',
    reviewer2: 'reviewer2',
    '审查2': 'reviewer2',
    coordinator: 'coordinator',
    总管: 'coordinator'
  }
  return roleMap[key]
}

const BARE_CREW_ACTION_RE = /\{\s*"action"\s*:\s*"(?:interrupt|kill|replace_model|resume)"/gi

function findBareCrewActionJsonBlocks(rawText: string): ControlDirectiveMatch[] {
  if (!rawText) return []
  const matches: ControlDirectiveMatch[] = []
  BARE_CREW_ACTION_RE.lastIndex = 0
  let m: RegExpExecArray | null
  while ((m = BARE_CREW_ACTION_RE.exec(rawText)) !== null) {
    const startBrace = m.index
    const endBrace = scanBalancedBraceEnd(rawText, startBrace)
    if (endBrace === -1) continue
    const slice = rawText.slice(startBrace, endBrace + 1)
    const obj = safeParseDirectiveJson(slice)
    if (!obj) continue
    const hasCrewKey =
      typeof obj.targetRole === 'string' ||
      typeof obj.role === 'string' ||
      typeof obj.targetMemberId === 'string' ||
      typeof obj.reason === 'string' ||
      typeof obj.backendId === 'string'
    if (!hasCrewKey) continue

    let start = startBrace
    let end = endBrace + 1
    // Expand over surrounding ```json ... ``` fence if it wraps only this bare object
    const before = rawText.slice(0, start)
    const after = rawText.slice(end)
    const openFence = before.match(/```(?:json)?\s*$/i)
    const closeFence = after.match(/^\s*```/)
    if (openFence && closeFence) {
      start -= openFence[0].length
      end += closeFence[0].length
    }
    matches.push({ start, end, innerText: slice })
  }
  return matches
}

export function parseAgentCrewActions(rawText: string): SwarmCrewActionDirective[] {
  if (!rawText) return []
  const out: SwarmCrewActionDirective[] = []
  const xmlBlocks = findControlDirectiveBlocks(rawText, 'inknexus_crew_action')
  const blocks = xmlBlocks.length > 0 ? xmlBlocks : findBareCrewActionJsonBlocks(rawText)
  for (const m of blocks) {
    const obj = safeParseDirectiveJson(m.innerText)
    if (!obj) continue
    const actionRaw = typeof obj.action === 'string' ? obj.action.trim().toLowerCase() : ''
    if (
      actionRaw !== 'interrupt' &&
      actionRaw !== 'kill' &&
      actionRaw !== 'replace_model' &&
      actionRaw !== 'resume'
    ) {
      continue
    }
    out.push({
      action: actionRaw,
      targetRole: normalizeRoleAlias(obj.targetRole ?? obj.role),
      targetMemberId:
        typeof obj.targetMemberId === 'string' && obj.targetMemberId.trim()
          ? obj.targetMemberId.trim()
          : undefined,
      backendId:
        typeof obj.backendId === 'string' && obj.backendId.trim() ? obj.backendId.trim() : undefined,
      model: typeof obj.model === 'string' && obj.model.trim() ? obj.model.trim() : undefined,
      reason: typeof obj.reason === 'string' && obj.reason.trim() ? obj.reason.trim() : undefined
    })
  }
  return out
}

export type ThinkingTagName = 'think' | 'thinking' | 'thought'

export interface ParsedThinkingChunk {
  kind: 'text' | 'thinking'
  delta: string
}

const THINKING_OPEN_RE = /<(think|thinking|thought)\s*>/i
const THINKING_PARTIAL_OPEN_RE =
  /^<(?:t(?:h(?:i(?:n(?:k(?:(?:ing)?\s*|in?)?)?)?|o(?:u(?:g(?:h(?:t\s*)?)?)?)?)?)?)?$/i

function isPartialThinkingCloseTag(tail: string, activeTag: ThinkingTagName): boolean {
  if (tail === '<' || tail === '</') return true
  const closePrefix = `</${activeTag}`
  const lower = tail.toLowerCase()
  if (closePrefix.startsWith(lower)) return true
  return new RegExp(`^</${activeTag}\\s*$`, 'i').test(tail)
}

/**
 * Stateful streaming splitter that isolates `<think>`, `<thinking>`, and `<thought>`
 * blocks across arbitrary stream chunk boundaries so model reasoning never leaks into public text.
 */
export class StreamingThinkingTagParser {
  private activeTag: ThinkingTagName | null = null
  private buffer = ''
  private hasEmittedText = false

  private formatTextSegment(raw: string): string {
    if (!raw) return ''
    let next = raw
    if (!this.hasEmittedText) {
      next = next.replace(/^(?:\r?\n)+/, '')
      if (!next) return ''
      if (/\S/.test(next)) {
        this.hasEmittedText = true
      }
    }
    return next
  }

  push(chunk: string): ParsedThinkingChunk[] {
    if (!chunk) return []
    this.buffer += chunk
    const out: ParsedThinkingChunk[] = []

    const pushChunk = (kind: 'text' | 'thinking', delta: string) => {
      if (!delta) return
      const prev = out[out.length - 1]
      if (prev && prev.kind === kind) {
        prev.delta += delta
      } else {
        out.push({ kind, delta })
      }
    }

    while (this.buffer.length > 0) {
      if (this.activeTag === null) {
        const match = THINKING_OPEN_RE.exec(this.buffer)
        if (match && match.index !== undefined) {
          pushChunk('text', this.formatTextSegment(this.buffer.slice(0, match.index)))
          this.activeTag = match[1].toLowerCase() as ThinkingTagName
          this.buffer = this.buffer.slice(match.index + match[0].length)
          continue
        }

        const lastLt = this.buffer.lastIndexOf('<')
        if (lastLt !== -1 && this.buffer.length - lastLt <= 14) {
          const tail = this.buffer.slice(lastLt)
          if (THINKING_PARTIAL_OPEN_RE.test(tail)) {
            pushChunk('text', this.formatTextSegment(this.buffer.slice(0, lastLt)))
            this.buffer = tail
            break
          }
        }

        pushChunk('text', this.formatTextSegment(this.buffer))
        this.buffer = ''
        break
      }

      const closeRe = new RegExp(`</${this.activeTag}\\s*>`, 'i')
      const closeMatch = closeRe.exec(this.buffer)
      if (closeMatch && closeMatch.index !== undefined) {
        pushChunk('thinking', this.buffer.slice(0, closeMatch.index))
        this.activeTag = null
        this.buffer = this.buffer.slice(closeMatch.index + closeMatch[0].length)
        continue
      }

      const lastLt = this.buffer.lastIndexOf('<')
      if (lastLt !== -1 && this.buffer.length - lastLt <= this.activeTag.length + 6) {
        const tail = this.buffer.slice(lastLt)
        if (isPartialThinkingCloseTag(tail, this.activeTag)) {
          pushChunk('thinking', this.buffer.slice(0, lastLt))
          this.buffer = tail
          break
        }
      }

      pushChunk('thinking', this.buffer)
      this.buffer = ''
      break
    }

    return out
  }

  flush(): ParsedThinkingChunk[] {
    if (!this.buffer) return []
    const remaining = this.buffer
    this.buffer = ''
    if (this.activeTag !== null) {
      return [{ kind: 'thinking', delta: remaining }]
    }
    const clean = this.formatTextSegment(remaining)
    return clean ? [{ kind: 'text', delta: clean }] : []
  }
}

export function extractThinkingTags(rawText: string): { text: string; thinking: string } {
  if (!rawText) return { text: '', thinking: '' }
  const parser = new StreamingThinkingTagParser()
  const parts = [...parser.push(rawText), ...parser.flush()]
  let text = ''
  let thinking = ''
  for (const part of parts) {
    if (part.kind === 'thinking') thinking += part.delta
    else text += part.delta
  }
  return { text, thinking }
}

function stripInternalControlTags(rawText: string): string {
  const withoutThinking = extractThinkingTags(rawText).text
  const ranges: Array<{ start: number; end: number }> = []
  for (const tag of CONTROL_TAG_NAMES) {
    for (const m of findControlDirectiveBlocks(withoutThinking, tag)) {
      ranges.push({ start: m.start, end: m.end })
    }
  }
  for (const m of findBareCrewActionJsonBlocks(withoutThinking)) {
    const overlaps = ranges.some((r) => Math.max(r.start, m.start) < Math.min(r.end, m.end))
    if (!overlaps) {
      ranges.push({ start: m.start, end: m.end })
    }
  }
  ranges.sort((a, b) => a.start - b.start)
  let cleaned = ''
  let cursor = 0
  for (const r of ranges) {
    if (r.start > cursor) {
      cleaned += withoutThinking.slice(cursor, r.start)
    }
    if (r.end > cursor) {
      cursor = r.end
    }
  }
  cleaned += withoutThinking.slice(cursor)
  return stripIncompleteControlTagTails(cleaned)
}

export function parseAgentConfirmPlanBlock(rawText: string): ParsedConfirmPlanDirective | null {
  if (!rawText) return null
  const blocks = findControlDirectiveBlocks(rawText, 'inknexus_confirm_plan')
  for (const m of blocks) {
    const obj = safeParseDirectiveJson(m.innerText)
    if (!obj) continue
    const out: ParsedConfirmPlanDirective = {}
    if (typeof obj.title === 'string' && obj.title.trim()) out.title = obj.title.trim().replace(/[《》]/g, '')
    if (typeof obj.suggestedTitle === 'string' && obj.suggestedTitle.trim() && !out.title) {
      out.title = obj.suggestedTitle.trim().replace(/[《》]/g, '')
    }
    if (typeof obj.summary === 'string' && obj.summary.trim()) out.summary = obj.summary.trim()
    if (obj.mode === 'long-novel' || obj.mode === 'short-webnovel' || obj.mode === 'drama-script') {
      out.mode = obj.mode
    }
    if (
      typeof obj.subTemplate === 'string' &&
      [
        'long-webnovel',
        'long-standard',
        'long-deep',
        'short-flash',
        'short-microdrama',
        'drama-ai-real',
        'drama-comic',
        'drama-shadiao'
      ].includes(obj.subTemplate)
    ) {
      out.subTemplate = obj.subTemplate as SubTemplateId
    }
    if (typeof obj.targetWordCount === 'number' && Number.isFinite(obj.targetWordCount) && obj.targetWordCount > 0) {
      out.targetWordCount = Math.round(obj.targetWordCount)
    }
    if (
      obj.wordCountToleranceMode === 'pm-10' ||
      obj.wordCountToleranceMode === 'pm-20' ||
      obj.wordCountToleranceMode === 'pm-custom' ||
      obj.wordCountToleranceMode === 'at-least' ||
      obj.wordCountToleranceMode === 'at-most' ||
      obj.wordCountToleranceMode === 'unlimited'
    ) {
      out.wordCountToleranceMode = obj.wordCountToleranceMode
    }
    if (
      typeof obj.wordCountTolerancePct === 'number' &&
      Number.isFinite(obj.wordCountTolerancePct) &&
      obj.wordCountTolerancePct > 0
    ) {
      out.wordCountTolerancePct = Math.round(obj.wordCountTolerancePct)
    }
    if (obj.deliveryBatchMode === 'full-work' || obj.deliveryBatchMode === 'custom-chapters') {
      out.deliveryBatchMode = obj.deliveryBatchMode
    }
    if (
      typeof obj.deliveryChapterCount === 'number' &&
      Number.isFinite(obj.deliveryChapterCount) &&
      obj.deliveryChapterCount > 0
    ) {
      out.deliveryChapterCount = Math.round(obj.deliveryChapterCount)
    }
    if (
      obj.chapterAllocationMode === 'auto' ||
      obj.chapterAllocationMode === 'by-chapter-count' ||
      obj.chapterAllocationMode === 'by-words-per-chapter'
    ) {
      out.chapterAllocationMode = obj.chapterAllocationMode
    }
    if (
      typeof obj.plannedChapterCount === 'number' &&
      Number.isFinite(obj.plannedChapterCount) &&
      obj.plannedChapterCount > 0
    ) {
      out.plannedChapterCount = Math.round(obj.plannedChapterCount)
    }
    if (
      typeof obj.wordsPerChapter === 'number' &&
      Number.isFinite(obj.wordsPerChapter) &&
      obj.wordsPerChapter > 0
    ) {
      out.wordsPerChapter = Math.round(obj.wordsPerChapter)
    }
    if (typeof obj.needsWorldArchitect === 'boolean') {
      out.needsWorldArchitect = obj.needsWorldArchitect
    }
    if (typeof obj.needsOutlineArchitect === 'boolean') {
      out.needsOutlineArchitect = obj.needsOutlineArchitect
    }
    if (
      obj.stopAfterStage === 'world' ||
      obj.stopAfterStage === 'outline' ||
      obj.stopAfterStage === 'full'
    ) {
      out.stopAfterStage = obj.stopAfterStage
    }
    if (typeof obj.writingStyle === 'string' && obj.writingStyle.trim()) {
      out.writingStyle = obj.writingStyle.trim()
    }
    if (typeof obj.writingStyleCustom === 'string' && obj.writingStyleCustom.trim()) {
      out.writingStyleCustom = obj.writingStyleCustom.trim()
    }
    if (obj.reviewMode === 'self' || obj.reviewMode === 'single' || obj.reviewMode === 'advanced') {
      out.reviewMode = obj.reviewMode
    }
    if (obj.worldOutlineReviewPolicy === 'follow' || obj.worldOutlineReviewPolicy === 'skip') {
      out.worldOutlineReviewPolicy = obj.worldOutlineReviewPolicy
    }
    if (obj.proseReviewTiming === 'after-complete' || obj.proseReviewTiming === 'per-chapter') {
      out.proseReviewTiming = obj.proseReviewTiming
    }
    if (Array.isArray(obj.workflowSteps)) {
      const steps = obj.workflowSteps
        .map((s) => (typeof s === 'string' ? s.trim() : ''))
        .filter(Boolean)
        .slice(0, 8)
      if (steps.length > 0) out.workflowSteps = steps
    }
    return out
  }
  return null
}

const AGENT_META_LINE_RE =
  /^\s*(?:[-*•]\s*)?(?:ID|状态|Status|所属故事弧|所属剧情段|读取世界观|拟议世界状态变化|未闭环|章节节奏类型|Agent标记|Track|Pipeline|Stage)\s*[：:]\s*.*$/i

const AGENT_INLINE_TAG_RE =
  /\[(?:L[0-5]|Status|OK|待确认|数据稀疏|内置参考降级|ERROR|WARN|FAIL|INFO)\]/gi

const AGENT_CODE_PREFIX_RE = /\b(?:L[0-5]|CH-\d+|ARC-\d+|SEQ-\d+|RULE-\d+|CON-\d+|SEED-\d+|CHAR-\d+|WLOOP-\d+|LOOP-\d+|WCR-\d+|CR-\d+)\b/g

export function splitHiddenAgentMetadata(markdown: string): {
  hiddenHeader: string
  cleanBody: string
} {
  if (!markdown) return { hiddenHeader: '', cleanBody: '' }

  let remaining = markdown
  const hiddenParts: string[] = []

  // 1. YAML frontmatter
  const fmMatch = remaining.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/)
  if (fmMatch) {
    hiddenParts.push(fmMatch[0].trimEnd())
    remaining = remaining.slice(fmMatch[0].length)
  }

  // 2. Leading HTML comments or L0/L1/Status lines
  const lines = remaining.split(/\r?\n/)
  const keptLines: string[] = []
  let inCommentBlock = false

  for (const line of lines) {
    const trimmed = line.trim()
    if (trimmed.startsWith('<!--')) {
      hiddenParts.push(line)
      if (!trimmed.includes('-->')) inCommentBlock = true
      continue
    }
    if (inCommentBlock) {
      hiddenParts.push(line)
      if (trimmed.includes('-->')) inCommentBlock = false
      continue
    }
    if (AGENT_META_LINE_RE.test(line)) {
      hiddenParts.push(line)
      continue
    }
    if (/^\s*(?:[-*]\s*)?L[0-5]\s*[：:]/.test(trimmed)) {
      hiddenParts.push(line)
      continue
    }
    keptLines.push(line)
  }

  // Collapse extra leading blank lines
  const cleanBody = keptLines.join('\n').replace(/^\n{2,}/, '')
  return {
    hiddenHeader: hiddenParts.join('\n'),
    cleanBody
  }
}

export function mergeHiddenAgentMetadata(hiddenHeader: string, editedCleanBody: string): string {
  if (!hiddenHeader.trim()) return editedCleanBody
  return `${hiddenHeader.trimEnd()}\n\n${editedCleanBody.replace(/^\n+/, '')}`
}

export function stripAgentMarkupForDisplay(rawText: string): string {
  if (!rawText) return ''
  // Strip agent control directives (closed tags, open streaming tails, and partial opening tag prefixes)
  let cleaned = stripInternalControlTags(rawText)
  // Remove JSON code blocks (e.g., review verdict JSON blocks)
  cleaned = cleaned.replace(/```json[\s\S]*?```/gi, '')
  cleaned = cleaned.replace(/```[\s\S]*?```/g, (block) =>
    block.replace(/^```[a-zA-Z0-9_-]*\r?\n?/, '').replace(/```\s*$/, '')
  )

  const lines = cleaned.split(/\r?\n/)
  const outLines: string[] = []
  for (let line of lines) {
    if (AGENT_META_LINE_RE.test(line)) continue
    if (/^\s*(?:[-*]\s*)?L[0-5]\s*[：:]/.test(line)) continue
    if (/^\s*---+\s*$/.test(line)) continue

    // Strip markdown heading hashes, bold/italic markers, backticks, blockquote '>'
    line = line
      .replace(/^#{1,6}\s+/, '')
      .replace(/^\s*>\s?/, '')
      .replace(/\*\*(.*?)\*\*/g, '$1')
      .replace(/__(.*?)__/g, '$1')
      .replace(/`([^`]+)`/g, '$1')
      .replace(AGENT_INLINE_TAG_RE, '')
      .replace(AGENT_CODE_PREFIX_RE, '')
      .replace(/\s{2,}/g, ' ')
      .trim()

    if (line) outLines.push(line)
  }

  return outLines.join('\n')
}

/**
 * Strips internal agent control tags (`<inknexus_confirm_plan>`, L0-L5 metadata lines,
 * inline `[Status]` tags, and `CH-001` code prefixes) while preserving user-facing
 * Markdown formatting (headings, bold/italic, lists, blockquotes, hr, code blocks, blank lines)
 * for rich rendering in `<ChatMarkdown />`.
 */
export function stripAgentMarkupPreservingMarkdown(rawText: string): string {
  if (!rawText) return ''
  const cleaned = stripInternalControlTags(rawText)

  const lines = cleaned.split(/\r?\n/)
  const outLines: string[] = []
  let inCodeFence = false

  for (const rawLine of lines) {
    const trimmed = rawLine.trim()
    if (/^```/.test(trimmed)) {
      inCodeFence = !inCodeFence
      outLines.push(rawLine)
      continue
    }
    if (inCodeFence) {
      outLines.push(rawLine)
      continue
    }
    if (AGENT_META_LINE_RE.test(rawLine)) continue
    if (/^\s*(?:[-*]\s*)?L[0-5]\s*[：:]/.test(rawLine)) continue

    const line = rawLine
      .replace(AGENT_INLINE_TAG_RE, '')
      .replace(AGENT_CODE_PREFIX_RE, '')
      .replace(/[ \t]+$/, '')

    // If a non-empty line became whitespace-only after removing internal tags, drop it.
    if (trimmed.length > 0 && line.trim().length === 0) continue
    outLines.push(line)
  }

  return outLines
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}
