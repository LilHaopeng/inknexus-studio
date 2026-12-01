import type { ReasoningLevel } from '@shared/types'

export type MonitorAnomalyKind =
  | 'thinking-loop'
  | 'text-loop'
  | 'idle-stall'
  | 'thinking-overflow'

export function resolveAdaptiveThinkingOverflowLimit(
  reasoning: ReasoningLevel | undefined,
  explicitLimit?: number
): number {
  if (typeof explicitLimit === 'number' && Number.isFinite(explicitLimit) && explicitLimit > 0) {
    return explicitLimit
  }
  switch (reasoning) {
    case 'off':
      return 8_000
    case 'low':
      return 14_000
    case 'medium':
      return 18_000
    case 'high':
      return 26_000
    case 'xhigh':
    case 'max':
      return 32_000
    default:
      return 18_000
  }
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
 * Detects Spark-style chain-of-thought or prose infinite repetition loops over
 * the trailing 2800 characters of accumulated output.
 */
export function detectRepetitionLoop(text: string): RepetitionCheckResult {
  if (!text || text.length < 96) {
    return { looped: false }
  }
  const tail = text.slice(-2800)

  // 1. Check repeated normalized sentences/clauses in tail segments
  const rawSegments = tail
    .split(/[。！？；\n.!?;]+/)
    .map((s) => s.replace(/\s+/g, ' ').trim())
    .filter((s) => s.length >= 12)

  if (rawSegments.length >= 3) {
    // 3 consecutive identical segments
    for (let i = 0; i <= rawSegments.length - 3; i++) {
      if (rawSegments[i] === rawSegments[i + 1] && rawSegments[i + 1] === rawSegments[i + 2]) {
        return {
          looped: true,
          reason: `连续重复同一思考/语句片段 3 次（${rawSegments[i].slice(0, 32)}…）`,
          repeatedSnippet: rawSegments[i].slice(0, 80)
        }
      }
    }
    // >= 4 repeats within the trailing 16 segments
    const windowSegs = rawSegments.slice(-16)
    const counts = new Map<string, number>()
    for (const seg of windowSegs) {
      const next = (counts.get(seg) ?? 0) + 1
      counts.set(seg, next)
      if (next >= 4) {
        return {
          looped: true,
          reason: `尾部高频重复同一句段达 ${next} 次（${seg.slice(0, 32)}…）`,
          repeatedSnippet: seg.slice(0, 80)
        }
      }
    }
  }

  // 2. Sliding n-gram block check for punctuation-free or structural loops
  const blockLengths = [120, 80, 48, 24]
  for (const len of blockLengths) {
    const windowSize = Math.min(tail.length, len * 6)
    if (windowSize < len * 3) continue
    const slice = tail.slice(-windowSize)
    const anchor = slice.slice(-len)
    if (anchor.trim().length < Math.floor(len * 0.6)) continue
    let occurrences = 0
    let idx = 0
    while (idx <= slice.length - len) {
      const found = slice.indexOf(anchor, idx)
      if (found === -1) break
      occurrences += 1
      idx = found + Math.max(1, Math.floor(len * 0.5))
      if (occurrences >= 3) {
        return {
          looped: true,
          reason: `检测到定长文本块重复循环 ${occurrences} 次（${anchor.trim().slice(0, 32)}…）`,
          repeatedSnippet: anchor.trim().slice(0, 80)
        }
      }
    }
  }

  return { looped: false }
}

/**
 * Per-invocation Swarm Monitor Watchdog that catches repetition loops,
 * oversized thinking-only stalls, and stream idle timeouts.
 */
export class MemberWatchdog {
  private readonly idleTimeoutMs: number
  private readonly maxThinkingCharsWithoutText: number
  private readonly checkIntervalMs: number
  private readonly onAnomaly: (anomaly: MonitorAnomalyEvent) => void

  private lastActivityAt = Date.now()
  private thinkingBuf = ''
  private textBuf = ''
  private lastThinkingCheckedLen = 0
  private lastTextCheckedLen = 0
  private timer: ReturnType<typeof setInterval> | null = null
  private triggered = false

  constructor(opts: MemberWatchdogOptions) {
    this.idleTimeoutMs = opts.idleTimeoutMs ?? 90_000
    this.maxThinkingCharsWithoutText = opts.maxThinkingCharsWithoutText ?? 12_000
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
    this.thinkingBuf += delta
    if (this.thinkingBuf.length > 16_000 && this.textBuf.trim().length > 0) {
      this.thinkingBuf = this.thinkingBuf.slice(-4000)
    }

    if (
      this.maxThinkingCharsWithoutText > 0 &&
      this.textBuf.trim().length === 0 &&
      this.thinkingBuf.length >= this.maxThinkingCharsWithoutText
    ) {
      this.trigger({
        kind: 'thinking-overflow',
        message: `模型连续思考超过 ${this.maxThinkingCharsWithoutText} 字符仍未输出正文，疑似陷入无效推演`
      })
      return
    }

    if (this.thinkingBuf.length - this.lastThinkingCheckedLen >= 120) {
      this.lastThinkingCheckedLen = this.thinkingBuf.length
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
    this.textBuf += delta
    if (this.textBuf.length > 8000) {
      this.textBuf = this.textBuf.slice(-4000)
    }
    if (this.textBuf.length - this.lastTextCheckedLen >= 120) {
      this.lastTextCheckedLen = this.textBuf.length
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
