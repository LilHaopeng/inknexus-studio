import { Context } from '@deepseek-ai/cordis'
import type {
  AgentSessionRecord,
  AgentTelemetrySnapshot,
  PermissionApprovalCardPayload,
  ProjectCardPayload,
  SessionPermissionPolicy
} from '@shared/types'

declare module '@deepseek-ai/cordis' {
  interface Events {
    'novel/permission-updated'(sessionId: string, policy: SessionPermissionPolicy): void
    'novel/project-delivered'(sessionId: string, card: ProjectCardPayload): void
    'novel/swarm-updated'(sessionId: string, session: AgentSessionRecord): void
    'novel/telemetry'(sessionId: string, telemetry: AgentTelemetrySnapshot): void
    'novel/approval-requested'(sessionId: string, approval: PermissionApprovalCardPayload): void
  }
}

export type NovelKernelEventName =
  | 'novel/permission-updated'
  | 'novel/project-delivered'
  | 'novel/swarm-updated'
  | 'novel/telemetry'
  | 'novel/approval-requested'

export interface NovelKernelEventMap {
  'novel/permission-updated': [sessionId: string, policy: SessionPermissionPolicy]
  'novel/project-delivered': [sessionId: string, card: ProjectCardPayload]
  'novel/swarm-updated': [sessionId: string, session: AgentSessionRecord]
  'novel/telemetry': [sessionId: string, telemetry: AgentTelemetrySnapshot]
  'novel/approval-requested': [sessionId: string, approval: PermissionApprovalCardPayload]
}

/**
 * Cordis-backed runtime kernel for InkNexus Studio novel harness services and events.
 */
export class NovelCordisKernel {
  public readonly ctx: Context
  private readonly cleanups: Array<() => void | Promise<void>> = []
  private disposed = false

  constructor() {
    this.ctx = new Context()
  }

  get isDisposed(): boolean {
    return this.disposed
  }

  on<K extends NovelKernelEventName>(
    event: K,
    listener: (...args: NovelKernelEventMap[K]) => void
  ): () => boolean {
    if (this.disposed) {
      return () => false
    }
    return this.ctx.on(event, listener as never)
  }

  emit<K extends NovelKernelEventName>(event: K, ...args: NovelKernelEventMap[K]): void {
    if (this.disposed) return
    ;(this.ctx.emit as (name: K, ...eventArgs: NovelKernelEventMap[K]) => void)(event, ...args)
  }

  provideService<T>(name: string, service: T): () => void {
    if (this.disposed) {
      throw new Error(`Cannot provide Cordis service "${name}" on a disposed kernel.`)
    }
    const disposer = this.ctx.reflect.provide(name, service)
    if (typeof disposer === 'function') {
      this.cleanups.push(disposer)
      return disposer
    }
    return () => undefined
  }

  getService<T>(name: string): T | undefined {
    if (this.disposed) return undefined
    return this.ctx.reflect.get(name) as T | undefined
  }

  registerCleanup(cleanup: () => void | Promise<void>): void {
    if (this.disposed) {
      void cleanup()
      return
    }
    this.cleanups.push(cleanup)
  }

  async dispose(): Promise<void> {
    if (this.disposed) return
    this.disposed = true

    const tasks = this.cleanups.splice(0, this.cleanups.length).reverse()
    for (const cleanup of tasks) {
      try {
        await cleanup()
      } catch {
        // Best-effort cleanup during kernel teardown
      }
    }

    try {
      if (this.ctx.fiber && typeof this.ctx.fiber.dispose === 'function') {
        await this.ctx.fiber.dispose()
      }
    } catch {
      // Ignore already-disposed root fiber errors
    }
  }
}

export function createNovelCordisKernel(): NovelCordisKernel {
  return new NovelCordisKernel()
}
