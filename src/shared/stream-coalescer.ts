import type { StreamChunkEvent } from './types'

type DeltaStreamEvent = Extract<StreamChunkEvent, { type: 'text_delta' | 'thinking_delta' }>

function deltaKey(ev: DeltaStreamEvent): string {
  return `${ev.requestId}|${ev.type}|${ev.swarmSessionId ?? ''}|${ev.memberRole ?? ''}|${ev.memberId ?? ''}`
}

/**
 * Coalesces high-frequency consecutive `text_delta` / `thinking_delta` events
 * from the same stream key within a short interval (default 32 ms) while flushing
 * immediately before any non-delta event (`status`, `tool_call`, `workflow_steps`,
 * `telemetry`, `done`, `error`, etc.) so chronological ordering is strictly preserved.
 */
export class StreamDeltaCoalescer {
  private pending: { key: string; event: DeltaStreamEvent } | null = null
  private timer: ReturnType<typeof setTimeout> | null = null

  constructor(
    private readonly emit: (ev: StreamChunkEvent) => void,
    private readonly flushIntervalMs = 32
  ) {}

  push(ev: StreamChunkEvent): void {
    if (ev.type === 'text_delta' || ev.type === 'thinking_delta') {
      if (!ev.delta) return
      const key = deltaKey(ev)
      if (this.pending && this.pending.key === key) {
        this.pending = {
          key,
          event: { ...this.pending.event, delta: this.pending.event.delta + ev.delta }
        }
      } else {
        if (this.pending) {
          this.flush()
        }
        this.pending = { key, event: { ...ev } }
      }
      if (!this.timer) {
        this.timer = setTimeout(() => {
          this.flush()
        }, this.flushIntervalMs)
        if (typeof this.timer === 'object' && 'unref' in this.timer && typeof this.timer.unref === 'function') {
          this.timer.unref()
        }
      }
      return
    }

    if (this.pending) {
      this.flush()
    }
    this.emit(ev)
  }

  flush(): void {
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
    if (this.pending) {
      const toEmit = this.pending.event
      this.pending = null
      this.emit(toEmit)
    }
  }

  dispose(): void {
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
    this.pending = null
  }
}
