import crypto from 'crypto'
import fs from 'fs'
import path from 'path'
import type { ProductionRun, ProductionUnit, SessionCreationParams } from '@shared/types'
import { computeChapterAllocationSummary } from '@shared/creation-spec'
import { stripAgentMarkupPreservingMarkdown } from '@shared/agent-markup-filter'
import { countSubstantiveBodyChars, parseStoryOrdinal, scanExportableAssets } from '../workspace/project-export'

export class NeedsAttention extends Error {}

export function contentVersion(content: string | null): string | null {
  return content === null ? null : crypto.createHash('sha256').update(content).digest('hex')
}

export function bodyOf(raw: string): string {
  const body = stripAgentMarkupPreservingMarkdown(raw).trim()
  if (!body || countSubstantiveBodyChars(body) === 0) {
    throw new Error('模型未返回有效正文，已保留原文件。')
  }
  return body
}

export function requestedUnit(input: string): number | undefined {
  const n = input.match(/第\s*([零〇一二两三四五六七八九十百千万\d]+)\s*[章节集回]/)?.[1]
  return n ? parseStoryOrdinal(n) : undefined
}

export function dispatchIntent(input: string, writer: boolean, review: boolean): ProductionRun['intent'] {
  if (/只(?:需|做|要)?(?:审|读|检查|校对|给出?意见)|(?:不要|不得|禁止|不许|无需|别)(?:再)?(?:续写|接着写|继续写|往下写|写)/.test(input)) return 'review'
  if (!writer) return review ? 'review' : 'planning'
  if (/(?:^|[，。；、,;\s])(?:请)?(?:续写|接着写|继续写|往下写)/.test(input)) return 'append'
  if (/(?:不要|不得|禁止|不许|无需|别)(?:改|修|动)/.test(input)) return 'review'
  return /重写|改写|润色|修订|返修|精修|修改|重做|重编|重构/.test(input) ? 'rewrite' : 'append'
}

export function readTarget(root: string, rel: string): string | null {
  const file = path.resolve(root, rel)
  if (path.relative(root, file).startsWith('..') || path.isAbsolute(path.relative(root, file))) {
    throw new NeedsAttention('章节路径不在当前项目内。')
  }
  try { return fs.readFileSync(file, 'utf8') }
  catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw err
  }
}

/** An explicit list, never a guess based on the number of files in the entire workspace. */
export function planUnits(run: ProductionRun, first: string, name: (n: number) => string): ProductionUnit[] {
  const spec = run.spec
  const books = new Map<number, string>()
  const dir = spec.mode === 'drama-script' ? '剧本/' : '正文/'
  const placeholders = new Map<number, string>()
  for (const item of scanExportableAssets(run.projectRoot, {strict: true})) {
    if (item.category !== 'prose') continue
    const rel = item.relPath.replace(/\\/g, '/')
    const base = path.basename(rel)
    const index = rel === first ? 1 : requestedUnit(base) ?? Number(base.match(/^(\d+)[._ -]/)?.[1])
    const content = readTarget(run.projectRoot, rel)
    if (content === null) throw new NeedsAttention('清点章节期间文件已变更，请重新核对。')
    if (!index || books.has(index) || placeholders.has(index)) {
      throw new NeedsAttention(`无法唯一确定章号，请先核对「${rel}」与同卷、跨卷同号章节。`)
    }
    if (countSubstantiveBodyChars(content)) books.set(index, rel)
    else placeholders.set(index, rel)
  }
  const last = Math.max(0, ...books.keys())
  const existing = run.intent === 'review' || run.intent === 'rewrite'
  const allocation = computeChapterAllocationSummary(spec)
  let count = 1
  let start = last + 1
  if (existing) {
    start = run.targetIndex ?? (books.size === 1 ? last : 0)
    if (!books.has(start)) throw new NeedsAttention('请明确指定已有的目标章节，再进行审查或改稿。')
  } else {
    if (run.targetIndex !== undefined && run.targetIndex !== start) {
      throw new NeedsAttention(`指定的章节与现有稿件冲突。下一章为第 ${start} 章，已有正文请明确指定重写。`)
    }
    if (books.size !== last) throw new NeedsAttention('已有章节中间缺号，已停止自动续写，请核对章节顺序。')
    const full = spec.deliveryBatchMode !== 'custom-chapters'
    if (run.intent === 'create' && full) {
      // Use a numbered outline when available. Otherwise split a long automatic work
      // into bounded writer requests instead of asking a model for an entire novel.
      const outline = readTarget(run.projectRoot, '规划/outlineplan.md') ?? ''
      const outlineUnits = new Set(outline.split('\n').filter(s => /^\s*(?:[#*-]+\s*)?第.+?[章节集]/.test(s)).map(requestedUnit).filter(Boolean))
      const estimated = spec.wordCountToleranceMode === 'unlimited' ? 1 : Math.max(1, Math.ceil(spec.targetWordCount / 3000))
      run.expectedTotal = allocation.chapterCount ?? (outlineUnits.size > 1 ? outlineUnits.size : estimated)
      count = run.expectedTotal - last
    } else if (!full && !run.targetIndex) {
      count = Math.max(1, Math.round(spec.deliveryChapterCount ?? 3))
      if (allocation.chapterCount) count = Math.min(count, allocation.chapterCount - last)
    }
    if (!Number.isSafeInteger(count) || count < 1 || count > 2000) {
      throw new NeedsAttention('计划章数已完成或超出可执行范围，请核对本批目标。')
    }
  }
  const lastDir = path.posix.dirname(books.get(last) ?? first)
  return Array.from({length: count}, (_, offset) => {
    const index = start + offset
    const next = name(index)
    const relPath = books.get(index) ?? placeholders.get(index) ??
      (lastDir.startsWith(dir) ? path.posix.join(lastDir, path.basename(next)) : next)
    const original = readTarget(run.projectRoot, relPath)
    const emptyTemplate = relPath === first && ['', '# 第一节', '# 第001集', '# 第001章 序幕'].includes(original?.trim() ?? '')
    if (!existing && original !== null && !emptyTemplate) {
      throw new NeedsAttention(`目标 ${relPath} 已存在，未覆盖。请核对章节。`)
    }
    return {index, relPath, status: 'pending', baseVersion: contentVersion(original), revisions: 0, passedRounds: []}
  })
}

export function verifyTarget(run: ProductionRun, unit: ProductionUnit): string | null {
  const current = readTarget(run.projectRoot, unit.relPath)
  const version = contentVersion(current)
  if (unit.version && unit.status === 'approved' && version === unit.version) unit.committed = true
  if (version !== (unit.committed ? unit.version : unit.baseVersion)) {
    throw new NeedsAttention(`${unit.relPath} 在创作期间被修改。已保留手稿和候选稿，未覆盖磁盘版本。`)
  }
  return current
}

export function wordRange(spec: SessionCreationParams): [number, number] {
  const mode = spec.wordCountToleranceMode ?? 'pm-10'
  const goal = spec.targetWordCount
  if (mode === 'unlimited' || goal <= 0) return [0, Infinity]
  if (mode === 'at-least') return [goal, Infinity]
  if (mode === 'at-most') return [0, goal]
  const pct = mode === 'pm-custom' ? Math.min(200, Math.max(1, Math.round(spec.wordCountTolerancePct || 15))) : mode === 'pm-20' ? 20 : 10
  return [Math.max(0, Math.round(goal * (1 - pct / 100))), Math.round(goal * (1 + pct / 100))]
}

export function checkWordCount(run: ProductionRun, count: number): void {
  const [min, max] = wordRange(run.spec)
  if (count < min || count > max) {
    const bound = min === 0 ? '至多 ' + max : max === Infinity ? '至少 ' + min : min + ' 至 ' + max
    throw new NeedsAttention(`正文净字数 ${count}，全书要求 ${bound} 字。草稿已保存，未通过交付检查。`)
  }
}

// Immutable files keep all prior revision candidates out of the book and of session IPC payloads.
export function candidateFile(dataRoot: string, run: ProductionRun, index: number, version: string): string {
  if (!/^book_[a-f0-9]+$/.test(run.id) || !/^[a-f0-9]{64}$/.test(version) || !Number.isSafeInteger(index)) {
    throw new Error('候选稿版本或任务编号无效。')
  }
  return path.join(dataRoot, 'production', run.id, index + '-' + version + '.md')
}

export function saveCandidate(dataRoot: string, run: ProductionRun, unit: ProductionUnit, body: string) {
  const version = contentVersion(body)!
  const file = candidateFile(dataRoot, run, unit.index, version)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  if (!fs.existsSync(file)) {
    const tmp = file + '.' + crypto.randomUUID() + '.tmp'
    fs.writeFileSync(tmp, body, { encoding: 'utf8', flag: 'wx' })
    fs.renameSync(tmp, file)
  }
  unit.version = version
  run.hasCandidates = true
  unit.wordCount = countSubstantiveBodyChars(body)
  unit.status = 'written'
  unit.passedRounds = []
  unit.feedback = undefined
}

export function getCandidate(dataRoot: string, run: ProductionRun, unit: ProductionUnit): string {
  const text = fs.readFileSync(candidateFile(dataRoot, run, unit.index, unit.version!), 'utf8')
  if (contentVersion(text) !== unit.version) throw new NeedsAttention(`第 ${unit.index} 章候选稿已变化，需人工核对。`)
  return text
}
