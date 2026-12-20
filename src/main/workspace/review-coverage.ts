import crypto from 'crypto'
import type { ReviewHistoryEntry } from '@shared/types'

export type ReviewSource = { relPath: string; text: string }
export type ReviewCoverage = NonNullable<ReviewHistoryEntry['coverage']>
type ReviewRange = Pick<ReviewCoverage['ranges'][number], 'relPath' | 'start' | 'end'>
type ReviewBatch = { text: string; ranges: ReviewRange[] }

export function reviewSourceVersion(text: string): string {
  return crypto.createHash('sha256').update(text).digest('hex')
}

/**
 * Character offsets use JS string indices and half-open intervals, like read_project_file.
 * Keep chapters whole if possible. An oversized chapter is reviewed across consecutive
 * batches without dropping its tail, including when there are no line breaks.
 */
export function buildReviewBatches(files: ReviewSource[], limit = 12000): ReviewBatch[] {
  if (!Number.isSafeInteger(limit) || limit < 2) throw new Error('审稿分段长度无效')
  const batches: ReviewBatch[] = []
  let batch: ReviewBatch = { text: '', ranges: [] }
  let remaining = limit
  const flush = () => {
    if (batch.ranges.length) batches.push(batch)
    batch = { text: '', ranges: [] }
    remaining = limit
  }
  for (const { text, relPath } of files) {
    if (text.length > remaining || batch.ranges.length >= 40) flush()
    let start = 0
    while (start < text.length) {
      let end = Math.min(start + remaining, text.length)
      if (end < text.length) {
        const newline = text.lastIndexOf('\n', end - 1)
        if (newline >= start + remaining / 2) end = newline + 1
        else if (/[\uD800-\uDBFF]/.test(text[end - 1])) end--
      }
      batch.ranges.push({ relPath, start, end })
      batch.text += `\n【${relPath} · 字符 ${start + 1}–${end} / ${text.length}】\n${text.slice(start, end)}\n`
      remaining -= end - start
      start = end
      if (start < text.length || remaining < 2) flush()
    }
  }
  flush()
  return batches
}
