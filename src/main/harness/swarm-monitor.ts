import type { ReasoningLevel } from '@shared/types'

export type MonitorAnomalyKind =
  | 'thinking-loop'
  | 'text-loop'
  | 'idle-stall'
  | 'thinking-overflow'

export function resolveAdaptiveThinkingOverflowLimit(
  _reasoning: ReasoningLevel | undefined,
  explicitLimit?: number
): number {
  if (typeof explicitLimit === 'number' && Number.isFinite(explicitLimit) && explicitLimit > 0) {
    return explicitLimit
  }
  // Do not hard-cap thinking character length by default: long-reasoning models
  // (e.g. DeepSeek Reasoner/Pro) can legitimately think well past 14k chars while
  // drafting or reviewing long fiction. Only excessive exact-overlap repetition loops
  // or stream idle stalls should interrupt the run.
  return 0
}

export interface RepetitionCheckResult {
  looped: boolean
  reason?: string
  repeatedSnippet?: string
}

export interface MonitorAnomalyEvent {
  kind: MonitorAnomalyKind
  message: string
  repeatedSnippet?: string
}

export interface MemberWatchdogConfig {
  idleTimeoutMs?: number
  maxThinkingCharsWithoutText?: number
  checkIntervalMs?: number
}

export interface MemberWatchdogOptions extends MemberWatchdogConfig {
  onAnomaly: (anomaly: MonitorAnomalyEvent) => void
}

/**
 * Detects excessive exact-overlap chain-of-thought or prose infinite repetition loops
 * over the trailing 3600 characters of accumulated output, avoiding false positives
 * on legitimate long-form reasoning or structured multi-dimension reviews.
 */
export function detectRepetitionLoop(text: string): RepetitionCheckResult {
  if (!text || text.length < 112) {
    return { looped: false }
  }
  const tail = text.slice(-3600)

  // 1. Check strictly identical normalized sentences/clauses in tail segments
  const rawSegments = tail
    .split(/[。！？；\n.!?;]+/)
    .map((s) => s.replace(/\s+/g, ' ').trim())
    .filter((s) => s.length >= 18)

  if (rawSegments.length >= 3) {
    // 3+ consecutive verbatim long segments (>= 36 chars) or 4+ consecutive identical segments (>= 18 chars)
    let runLen = 1
    for (let i = 1; i < rawSegments.length; i++) {
      if (rawSegments[i] === rawSegments[i - 1]) {
        runLen += 1
        const threshold = rawSegments[i].length >= 36 ? 3 : 4
        if (runLen >= threshold) {
          return {
            looped: true,
            reason: `连续完全重复同一思考/语句片段 ${runLen} 次（${rawSegments[i].slice(0, 32)}…）`,
            repeatedSnippet: rawSegments[i].slice(0, 80)
          }
        }
      } else {
        runLen = 1
      }
    }

    // >= 6 exact repeats of a substantial segment (>= 24 chars) within the trailing 20 segments
    const windowSegs = rawSegments.slice(-20)
    const counts = new Map<string, number>()
    for (const seg of windowSegs) {
      if (seg.length < 24) continue
      const next = (counts.get(seg) ?? 0) + 1
      counts.set(seg, next)
      if (next >= 6) {
        return {
          looped: true,
          reason: `尾部过度完全重复同一句段达 ${next} 次（${seg.slice(0, 32)}…）`,
          repeatedSnippet: seg.slice(0, 80)
        }
      }
    }
  }

  // 2. Non-overlapping exact block check for punctuation-free or structural dead loops
  const blockLengths = [160, 100, 60, 28]
  for (const len of blockLengths) {
    const windowSize = Math.min(tail.length, len * 8)
    if (windowSize < len * 4) continue
    const slice = tail.slice(-windowSize)
    const anchor = slice.slice(-len)
    if (anchor.trim().length < Math.floor(len * 0.7)) continue
    let occurrences = 0
    let idx = 0
    while (idx <= slice.length - len) {
      const found = slice.indexOf(anchor, idx)
      if (found === -1) break
      occurrences += 1
      idx = found + len
      if (occurrences >= 4) {
        return {
          looped: true,
          reason: `检测到完全重合的定长文本块死循环 ${occurrences} 次（${anchor.trim().slice(0, 32)}…）`,
          repeatedSnippet: anchor.trim().slice(0, 80)
        }
      }
    }
  }

  return { looped: false }
}

/**
 * Per-invocation Swarm Monitor Watchdog that catches exact repetition dead loops
 * and stream idle timeouts without artificially capping legitimate long thinking.
 */
export class MemberWatchdog {
  private readonly idleTimeoutMs: number
  private readonly maxThinkingCharsWithoutText: number
  private readonly checkIntervalMs: number
  private readonly onAnomaly: (anomaly: MonitorAnomalyEvent) => void

  private lastActivityAt = Date.now()
  private thinkingBuf = ''
  private textBuf = ''
  private totalThinkingChars = 0
  private totalTextChars = 0
  private lastThinkingCheckedLen = 0
  private lastTextCheckedLen = 0
  private timer: ReturnType<typeof setInterval> | null = null
  private triggered = false

  constructor(opts: MemberWatchdogOptions) {
    this.idleTimeoutMs = opts.idleTimeoutMs ?? 240_000
    this.maxThinkingCharsWithoutText = opts.maxThinkingCharsWithoutText ?? 0
    this.checkIntervalMs = opts.checkIntervalMs ?? 2_000
    this.onAnomaly = opts.onAnomaly
  }

  start(): void {
    if (this.timer || this.triggered) return
    this.lastActivityAt = Date.now()
    if (this.idleTimeoutMs <= 0) return
    this.timer = setInterval(() => {
      if (this.triggered) return
      const idleMs = Date.now() - this.lastActivityAt
      if (idleMs >= this.idleTimeoutMs) {
        this.trigger({
          kind: 'idle-stall',
          message: `模型流式响应连续 ${Math.round(idleMs / 1000)} 秒无新输出，判定为卡死超时`
        })
      }
    }, Math.max(15, this.checkIntervalMs))
    if (typeof this.timer === 'object' && 'unref' in this.timer && typeof this.timer.unref === 'function') {
      this.timer.unref()
    }
  }

  feedActivity(): void {
    this.lastActivityAt = Date.now()
  }

  feedThinking(delta: string): void {
    if (this.triggered || !delta) return
    this.lastActivityAt = Date.now()
    this.totalThinkingChars += delta.length
    this.thinkingBuf += delta
    if (this.thinkingBuf.length > 12_000) {
      this.thinkingBuf = this.thinkingBuf.slice(-6000)
    }

    if (
      this.maxThinkingCharsWithoutText > 0 &&
      this.textBuf.trim().length === 0 &&
      this.totalThinkingChars >= this.maxThinkingCharsWithoutText
    ) {
      this.trigger({
        kind: 'thinking-overflow',
        message: `模型连续思考超过 ${this.maxThinkingCharsWithoutText} 字符仍未输出正文，疑似陷入无效推演`
      })
      return
    }

    if (this.totalThinkingChars - this.lastThinkingCheckedLen >= 160) {
      this.lastThinkingCheckedLen = this.totalThinkingChars
      const check = detectRepetitionLoop(this.thinkingBuf)
      if (check.looped) {
        this.trigger({
          kind: 'thinking-loop',
          message: check.reason || '思考链检测到死循环复读',
          repeatedSnippet: check.repeatedSnippet
        })
      }
    }
  }

  feedText(delta: string): void {
    if (this.triggered || !delta) return
    this.lastActivityAt = Date.now()
    this.totalTextChars += delta.length
    this.textBuf += delta
    if (this.textBuf.length > 12_000) {
      this.textBuf = this.textBuf.slice(-6000)
    }
    if (this.totalTextChars - this.lastTextCheckedLen >= 160) {
      this.lastTextCheckedLen = this.totalTextChars
      const check = detectRepetitionLoop(this.textBuf)
      if (check.looped) {
        this.trigger({
          kind: 'text-loop',
          message: check.reason || '输出正文检测到死循环复读',
          repeatedSnippet: check.repeatedSnippet
        })
      }
    }
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = null
    }
  }

  private trigger(anomaly: MonitorAnomalyEvent): void {
    if (this.triggered) return
    this.triggered = true
    this.stop()
    this.onAnomaly(anomaly)
  }
}
