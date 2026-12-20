import fs from 'fs'
import path from 'path'
import type { AppDataStore } from '../storage/appdata-store'

interface BookRequest {
  projectRoot: string
  sessionId: string
  signal?: AbortSignal
}

interface Waiter {
  key: string
  sessionId: string
  begin(): void
  cancel(): void
}

function projectKey(root: string): string {
  // Directory aliases (including Windows junctions) share a single writer.
  let resolved = path.resolve(root)
  try {
    resolved = fs.realpathSync.native(resolved)
  } catch {
    // A planned destination may not exist yet.
  }
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

export function normalizeConcurrency(value: number): number {
  return Number.isFinite(value) ? Math.max(1, Math.min(6, Math.trunc(value))) : 1
}

/** Main-process admission for both group pipelines and single-file jobs.
 * Pending work is persisted by its owner. A running slot is held until the
 * callback settles, even when cancellation reaches a slow adapter first.
 */
export class BookScheduler {
  private readonly waiting: Waiter[] = []
  private readonly projects = new Set<string>()
  private readonly sessions = new Set<string>()

  constructor(private readonly store: AppDataStore) {}

  run<T>({ projectRoot, sessionId, signal }: BookRequest, work: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const key = projectKey(projectRoot)
      const waiter: Waiter = {
        key,
        sessionId,
        cancel: () => {
          const index = this.waiting.indexOf(waiter)
          if (index < 0) return
          this.waiting.splice(index, 1)
          signal?.removeEventListener('abort', waiter.cancel)
          reject(new DOMException('任务已从等待队列移除', 'AbortError'))
        },
        begin: () => {
          signal?.removeEventListener('abort', waiter.cancel)
          this.projects.add(key)
          this.sessions.add(sessionId)
          const execute = async () => {
            try {
              resolve(await work())
            } catch (error) {
              reject(error)
            } finally {
              this.projects.delete(key)
              this.sessions.delete(sessionId)
              this.pump()
            }
          }
          void execute()
        }
      }
      this.waiting.push(waiter)
      if (signal?.aborted) return waiter.cancel()
      signal?.addEventListener('abort', waiter.cancel, { once: true })
      this.pump()
    })
  }

  cancelWaiting(sessionId: string): void {
    for (const waiter of [...this.waiting]) {
      if (waiter.sessionId === sessionId) waiter.cancel()
    }
  }

  isBusy(projectRoot: string): boolean {
    return this.projects.has(projectKey(projectRoot))
  }

  pump(): void {
    if (!this.waiting.length) return
    const limit = normalizeConcurrency(this.store.getConfig().maxSwarmConcurrency)
    while (this.projects.size < limit) {
      const index = this.waiting.findIndex(
        (w) => !this.projects.has(w.key) && !this.sessions.has(w.sessionId)
      )
      if (index < 0) return
      const [waiter] = this.waiting.splice(index, 1)
      waiter.begin()
    }
  }
}

const schedulers = new WeakMap<AppDataStore, BookScheduler>()

export function getBookScheduler(store: AppDataStore): BookScheduler {
  let scheduler = schedulers.get(store)
  if (!scheduler) {
    scheduler = new BookScheduler(store)
    schedulers.set(store, scheduler)
  }
  return scheduler
}
