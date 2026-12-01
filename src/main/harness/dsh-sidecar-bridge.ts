import { execFileSync } from 'child_process'
import fs from 'fs'
import path from 'path'
import {
  DeepSeekHarness,
  type HarnessNotification,
  type HarnessSession,
  type RunResult
} from '@deepseek-ai/dsh-sdk-client'
import type { PermissionApprovalCardPayload } from '@shared/types'
import { AppDataStore } from '../storage/appdata-store'
import type { NovelWorkspaceGuard } from './workspace-guard-plugin'

export interface DshAvailabilityInfo {
  available: boolean
  command?: string
  dshHome: string
  reason?: string
}

export interface DshSidecarBridgeOptions {
  store: AppDataStore
  workspaceRoot: string
  guard?: NovelWorkspaceGuard
  executablePath?: string
  args?: string[]
  provider?: string
  model?: string
  maxTokens?: number
}

export interface DshApprovalEvent {
  requestId: string
  sessionId: string
  toolName?: string
  targetPath?: string
  rawParams: Record<string, unknown>
}

export interface DshRunTurnOptions {
  sessionId?: string
  prompt: string
  onNotification?: (notification: HarnessNotification) => void
  onApprovalRequest?: (event: DshApprovalEvent) => Promise<'allow' | 'deny'> | 'allow' | 'deny'
}

function probeDshCommand(explicitPath?: string): string | null {
  const candidates: string[] = []
  if (explicitPath?.trim()) {
    candidates.push(explicitPath.trim())
  }
  candidates.push('dsh-jsonrpc-agent', 'dsh')

  for (const candidate of candidates) {
    if (path.isAbsolute(candidate)) {
      if (fs.existsSync(candidate)) return candidate
      continue
    }
    try {
      const locator = process.platform === 'win32' ? 'where' : 'which'
      const out = execFileSync(locator, [candidate], {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 2000,
        stdio: ['ignore', 'pipe', 'ignore']
      })
      const firstLine = out
        .split(/\r?\n/)
        .map((s) => s.trim())
        .find(Boolean)
      if (firstLine) return firstLine
    } catch {
      // candidate not found on PATH
    }
  }
  return null
}

/**
 * Optional sidecar bridge wrapping `@deepseek-ai/dsh-sdk-client` (`DeepSeekHarness`).
 * Isolates DSH runtime home under `<appData>/dsh-home` and degrades gracefully when `dsh` is not installed.
 */
export class DshSidecarBridge {
  public readonly dshHome: string
  private readonly options: DshSidecarBridgeOptions
  private harness: DeepSeekHarness | null = null
  private resolvedCommand: string | null = null
  private disposed = false

  constructor(options: DshSidecarBridgeOptions) {
    this.options = options
    this.dshHome = path.join(options.store.rootDir, 'dsh-home')
  }

  checkAvailability(): DshAvailabilityInfo {
    const command = this.resolvedCommand ?? probeDshCommand(this.options.executablePath)
    this.resolvedCommand = command
    if (!command) {
      return {
        available: false,
        dshHome: this.dshHome,
        reason: '未在本机检测到 DeepSeek Harness (dsh / dsh-jsonrpc-agent) 可执行文件，已自动回退至内置 Cordis 引擎。'
      }
    }
    return {
      available: true,
      command,
      dshHome: this.dshHome
    }
  }

  private ensureHarness(): DeepSeekHarness | null {
    if (this.disposed) return null
    if (this.harness) return this.harness

    const availability = this.checkAvailability()
    if (!availability.available || !availability.command) {
      return null
    }

    fs.mkdirSync(this.dshHome, { recursive: true })
    const childEnv: NodeJS.ProcessEnv = {
      ...process.env,
      DSH_HOME: this.dshHome
    }

    this.harness = new DeepSeekHarness({
      launch: {
        command: availability.command,
        args: this.options.args,
        cwd: this.options.workspaceRoot,
        env: childEnv
      },
      cwd: this.options.workspaceRoot,
      provider: this.options.provider ?? 'deepseek-official',
      model: this.options.model ?? 'deepseek-v4-flash',
      maxTokens: this.options.maxTokens
    })
    return this.harness
  }

  async start(): Promise<boolean> {
    const harness = this.ensureHarness()
    if (!harness) return false
    try {
      await harness.start()
      return true
    } catch {
      await this.dispose()
      return false
    }
  }

  resumeSession(sessionId: string): HarnessSession | null {
    const harness = this.ensureHarness()
    if (!harness) return null
    return harness.session(sessionId)
  }

  async respondApproval(requestId: string, approved: boolean): Promise<void> {
    if (!this.harness) return
    try {
      await this.harness.client.request('approval/respond', {
        requestId,
        approved
      })
    } catch {
      // Ignore if runtime closed or uses a different approval method
    }
  }

  async runTurn(params: DshRunTurnOptions): Promise<RunResult> {
    const harness = this.ensureHarness()
    if (!harness) {
      throw new Error('本机未安装 dsh / dsh-jsonrpc-agent，无法启动 DSH Sidecar 子进程。')
    }

    const session = params.sessionId ? harness.session(params.sessionId) : harness.session()

    return session.run(params.prompt, {
      onNotification: (notification) => {
        params.onNotification?.(notification)
        void this.handleNotification(session.id, notification, params.onApprovalRequest)
      }
    })
  }

  private async handleNotification(
    sessionId: string,
    notification: HarnessNotification,
    onApprovalRequest?: DshRunTurnOptions['onApprovalRequest']
  ): Promise<void> {
    const method = notification.method.toLowerCase()
    if (!method.includes('approval') && !method.includes('permission')) {
      return
    }

    const raw = notification.params ?? {}
    const requestId = String(raw.requestId ?? raw.id ?? '')
    const targetPath = typeof raw.path === 'string'
      ? raw.path
      : typeof raw.filePath === 'string'
        ? raw.filePath
        : undefined
    const toolName = typeof raw.toolName === 'string' ? raw.toolName : undefined

    // Hard containment check via NovelWorkspaceGuard when available
    if (this.options.guard && targetPath) {
      try {
        const abs = path.isAbsolute(targetPath)
          ? targetPath
          : path.resolve(this.options.workspaceRoot, targetPath)
        const access = this.options.guard.canAccessPath(sessionId, abs, 'write', { peek: true })
        if (!access.allowed && access.requiresApproval) {
          const handle = this.options.guard.requestApproval({
            sessionId,
            projectRoot: path.dirname(abs),
            relPath: path.basename(abs),
            operation: 'write' as PermissionApprovalCardPayload['operation'],
            requestedBy: toolName || 'dsh-sidecar'
          })
          const decision = await handle.waitForDecision()
          if (requestId) {
            await this.respondApproval(requestId, decision !== 'rejected')
          }
          return
        }
      } catch {
        // SecurityError (outside workspaceRoot) -> auto-deny immediately
        if (requestId) {
          await this.respondApproval(requestId, false)
        }
        return
      }
    }

    if (onApprovalRequest) {
      const decision = await onApprovalRequest({
        requestId,
        sessionId,
        toolName,
        targetPath,
        rawParams: raw
      })
      if (requestId) {
        await this.respondApproval(requestId, decision === 'allow')
      }
    }
  }

  async dispose(): Promise<void> {
    this.disposed = true
    const current = this.harness
    this.harness = null
    if (!current) return
    try {
      await current.close()
    } catch {
      // Best-effort cleanup
    }
  }
}
