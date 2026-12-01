import crypto from 'crypto'
import fs from 'fs'
import path from 'path'
import type { Context } from '@deepseek-ai/cordis'
import type {
  PermissionApprovalCardPayload,
  SessionPermissionPolicy
} from '@shared/types'
import type { NovelCordisKernel } from './cordis-kernel'

declare module '@deepseek-ai/cordis' {
  interface Context {
    novelWorkspaceGuard: NovelWorkspaceGuard
  }
}

export type WorkspaceOperation = 'read' | 'write' | 'edit' | 'delete' | 'mkdir'
export type ApprovalDecision = 'allowed-once' | 'allowed-session' | 'rejected'

export class SecurityError extends Error {
  public readonly code = 'WORKSPACE_ESCAPE'
  public readonly targetPath: string

  constructor(message: string, targetPath: string) {
    super(message)
    this.name = 'SecurityError'
    this.targetPath = targetPath
  }
}

export interface PathAccessResult {
  allowed: boolean
  resolvedPath: string
  matchedProjectRoot?: string
  grantedOnce?: boolean
  requiresApproval?: boolean
  reason?: string
}

export interface ApprovalRequestHandle {
  card: PermissionApprovalCardPayload
  waitForDecision: () => Promise<ApprovalDecision>
}

export interface NovelWorkspaceGuardOptions {
  workspaceRoot: string | (() => string)
  kernel?: NovelCordisKernel
  ctx?: Context
}

interface PendingApprovalEntry {
  sessionId: string
  absPath: string
  card: PermissionApprovalCardPayload
  resolve: (decision: ApprovalDecision) => void
}

function normalizeForCompare(p: string): string {
  const resolved = path.resolve(p)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

function isSameOrChildPath(parent: string, child: string): boolean {
  const normParent = normalizeForCompare(parent)
  const normChild = normalizeForCompare(child)
  if (normChild === normParent) return true
  const sep = normParent.endsWith(path.sep) ? '' : path.sep
  return normChild.startsWith(normParent + sep)
}

function resolveRealAncestorPath(targetPath: string): string {
  const resolved = path.resolve(targetPath)
  const missingSegments: string[] = []
  let current = resolved
  while (!fs.existsSync(current)) {
    const parent = path.dirname(current)
    if (parent === current) break
    missingSegments.unshift(path.basename(current))
    current = parent
  }
  try {
    const realBase = fs.existsSync(current) ? fs.realpathSync(current) : current
    return path.join(realBase, ...missingSegments)
  } catch {
    return resolved
  }
}

function clonePolicy(policy: SessionPermissionPolicy): SessionPermissionPolicy {
  return {
    scopeMode: policy.scopeMode,
    allowedProjectRoots: [...policy.allowedProjectRoots],
    autoGrantedProjectRoots: [...policy.autoGrantedProjectRoots],
    deniedProjectRoots: policy.deniedProjectRoots ? [...policy.deniedProjectRoots] : []
  }
}

function addUniquePath(list: string[], rootPath: string): string[] {
  const resolved = path.resolve(rootPath)
  const norm = normalizeForCompare(resolved)
  if (list.some((item) => normalizeForCompare(item) === norm)) {
    return list
  }
  return [...list, resolved]
}

function removePath(list: string[] | undefined, rootPath: string): string[] {
  if (!list || list.length === 0) return []
  const norm = normalizeForCompare(rootPath)
  return list.filter((item) => normalizeForCompare(item) !== norm)
}

export class NovelWorkspaceGuard {
  private readonly workspaceRootGetter: () => string
  private readonly kernel?: NovelCordisKernel
  private readonly ctx?: Context
  private readonly policies = new Map<string, SessionPermissionPolicy>()
  private readonly onceGrants = new Map<string, Set<string>>()
  private readonly pendingApprovals = new Map<string, PendingApprovalEntry>()

  constructor(options: NovelWorkspaceGuardOptions) {
    this.workspaceRootGetter =
      typeof options.workspaceRoot === 'function'
        ? options.workspaceRoot
        : () => options.workspaceRoot as string
    this.kernel = options.kernel
    this.ctx = options.ctx ?? options.kernel?.ctx
  }

  getWorkspaceRoot(): string {
    return path.resolve(this.workspaceRootGetter())
  }

  /**
   * Hard security boundary: ANY path outside workspaceRoot (Contents/) throws SecurityError immediately,
   * regardless of scopeMode ('selected' or 'all-works').
   */
  assertInsideWorkspace(targetAbsPath: string): string {
    if (!targetAbsPath || typeof targetAbsPath !== 'string') {
      throw new SecurityError('安全拦截：目标路径为空或非法。', String(targetAbsPath ?? ''))
    }
    const wsRoot = this.getWorkspaceRoot()
    const resolvedTarget = path.resolve(targetAbsPath)

    if (!isSameOrChildPath(wsRoot, resolvedTarget)) {
      throw new SecurityError(
        `安全拦截：禁止访问工作区目录 (${wsRoot}) 之外的路径 (${resolvedTarget})`,
        resolvedTarget
      )
    }

    // Also guard against symlink escape pointing outside workspaceRoot
    const realWs = resolveRealAncestorPath(wsRoot)
    const realTarget = resolveRealAncestorPath(resolvedTarget)
    if (!isSameOrChildPath(realWs, realTarget)) {
      throw new SecurityError(
        `安全拦截：检测到符号链接越界，目标实际指向工作区外部 (${realTarget})`,
        resolvedTarget
      )
    }

    return resolvedTarget
  }

  getPolicy(sessionId: string): SessionPermissionPolicy {
    const existing = this.policies.get(sessionId)
    if (existing) return clonePolicy(existing)
    const initial: SessionPermissionPolicy = {
      scopeMode: 'selected',
      allowedProjectRoots: [],
      autoGrantedProjectRoots: [],
      deniedProjectRoots: []
    }
    this.policies.set(sessionId, initial)
    return clonePolicy(initial)
  }

  setPolicy(sessionId: string, policy: SessionPermissionPolicy): SessionPermissionPolicy {
    const normalized: SessionPermissionPolicy = {
      scopeMode: policy.scopeMode === 'all-works' ? 'all-works' : 'selected',
      allowedProjectRoots: (policy.allowedProjectRoots ?? []).map((p) => path.resolve(p)),
      autoGrantedProjectRoots: (policy.autoGrantedProjectRoots ?? []).map((p) => path.resolve(p)),
      deniedProjectRoots: (policy.deniedProjectRoots ?? []).map((p) => path.resolve(p))
    }
    this.policies.set(sessionId, normalized)
    const copy = clonePolicy(normalized)
    this.emitPermissionUpdated(sessionId, copy)
    return copy
  }

  updatePolicy(sessionId: string, patch: Partial<SessionPermissionPolicy>): SessionPermissionPolicy {
    const current = this.getPolicy(sessionId)
    return this.setPolicy(sessionId, {
      scopeMode: patch.scopeMode ?? current.scopeMode,
      allowedProjectRoots: patch.allowedProjectRoots ?? current.allowedProjectRoots,
      autoGrantedProjectRoots: patch.autoGrantedProjectRoots ?? current.autoGrantedProjectRoots,
      deniedProjectRoots: patch.deniedProjectRoots ?? current.deniedProjectRoots
    })
  }

  private onceGrantKey(resolvedPath: string, operation: WorkspaceOperation): string {
    return `${operation}::${normalizeForCompare(resolvedPath)}`
  }

  /**
   * Check whether a session is allowed to perform `operation` on `targetAbsPath`.
   * Always enforces workspaceRoot containment FIRST (throws SecurityError on escape).
   */
  canAccessPath(
    sessionId: string,
    targetAbsPath: string,
    operation: WorkspaceOperation,
    options?: { peek?: boolean }
  ): PathAccessResult {
    const resolvedPath = this.assertInsideWorkspace(targetAbsPath)
    const wsRoot = this.getWorkspaceRoot()

    if (operation === 'delete' && normalizeForCompare(resolvedPath) === normalizeForCompare(wsRoot)) {
      throw new SecurityError('安全拦截：禁止删除工作区根目录。', resolvedPath)
    }

    const policy = this.getPolicy(sessionId)

    // Explicit deny always blocks
    for (const deniedRoot of policy.deniedProjectRoots ?? []) {
      if (isSameOrChildPath(deniedRoot, resolvedPath)) {
        return {
          allowed: false,
          resolvedPath,
          matchedProjectRoot: deniedRoot,
          requiresApproval: false,
          reason: `作品目录「${path.basename(deniedRoot)}」已在当前会话中被禁止访问。`
        }
      }
    }

    if (policy.scopeMode === 'all-works') {
      return {
        allowed: true,
        resolvedPath
      }
    }

    // 'selected' mode: allow any whitelisted or auto-granted project root
    const grantedRoots = [...policy.allowedProjectRoots, ...policy.autoGrantedProjectRoots]
    for (const root of grantedRoots) {
      if (isSameOrChildPath(root, resolvedPath)) {
        return {
          allowed: true,
          resolvedPath,
          matchedProjectRoot: root
        }
      }
    }

    // Check single-use approval grants
    const sessionOnceSet = this.onceGrants.get(sessionId)
    if (sessionOnceSet) {
      const exactKey = this.onceGrantKey(resolvedPath, operation)
      if (sessionOnceSet.has(exactKey)) {
        if (!options?.peek) {
          sessionOnceSet.delete(exactKey)
        }
        return {
          allowed: true,
          resolvedPath,
          grantedOnce: true
        }
      }
    }

    return {
      allowed: false,
      resolvedPath,
      requiresApproval: true,
      reason: `当前会话处于「指定作品权限」模式，访问「${path.basename(resolvedPath)}」需要作者批准。`
    }
  }

  /**
   * Automatically grants full session access to a newly created project root with ZERO prompt.
   */
  autoGrantProject(sessionId: string, projectRoot: string): SessionPermissionPolicy {
    const resolvedRoot = this.assertInsideWorkspace(projectRoot)
    const current = this.getPolicy(sessionId)
    const next: SessionPermissionPolicy = {
      scopeMode: current.scopeMode,
      allowedProjectRoots: current.allowedProjectRoots,
      autoGrantedProjectRoots: addUniquePath(current.autoGrantedProjectRoots, resolvedRoot),
      deniedProjectRoots: removePath(current.deniedProjectRoots, resolvedRoot)
    }
    this.policies.set(sessionId, next)
    const copy = clonePolicy(next)
    this.emitPermissionUpdated(sessionId, copy)
    return copy
  }

  /**
   * Request user approval for accessing an out-of-whitelist existing work in 'selected' mode.
   * Paths outside workspaceRoot still throw SecurityError immediately and can never be approved.
   */
  requestApproval(params: {
    sessionId: string
    projectRoot: string
    projectTitle?: string
    relPath: string
    operation: PermissionApprovalCardPayload['operation']
    requestedBy: string
  }): ApprovalRequestHandle {
    const resolvedRoot = this.assertInsideWorkspace(params.projectRoot)
    const absPath = this.assertInsideWorkspace(path.resolve(resolvedRoot, params.relPath))

    const card: PermissionApprovalCardPayload = {
      id: `appr_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
      projectRoot: resolvedRoot,
      projectTitle: params.projectTitle?.trim() || path.basename(resolvedRoot),
      relPath: params.relPath.replace(/\\/g, '/'),
      operation: params.operation,
      requestedBy: params.requestedBy,
      status: 'pending'
    }

    let resolver!: (decision: ApprovalDecision) => void
    const decisionPromise = new Promise<ApprovalDecision>((resolve) => {
      resolver = resolve
    })

    this.pendingApprovals.set(card.id, {
      sessionId: params.sessionId,
      absPath,
      card,
      resolve: resolver
    })

    this.emitApprovalRequested(params.sessionId, { ...card })

    return {
      card: { ...card },
      waitForDecision: () => decisionPromise
    }
  }

  resolveApproval(approvalId: string, decision: ApprovalDecision): PermissionApprovalCardPayload | null {
    const entry = this.pendingApprovals.get(approvalId)
    if (!entry) return null
    this.pendingApprovals.delete(approvalId)

    entry.card.status = decision

    if (decision === 'allowed-session') {
      const current = this.getPolicy(entry.sessionId)
      const next: SessionPermissionPolicy = {
        scopeMode: current.scopeMode,
        allowedProjectRoots: addUniquePath(current.allowedProjectRoots, entry.card.projectRoot),
        autoGrantedProjectRoots: current.autoGrantedProjectRoots,
        deniedProjectRoots: removePath(current.deniedProjectRoots, entry.card.projectRoot)
      }
      this.policies.set(entry.sessionId, next)
      this.emitPermissionUpdated(entry.sessionId, clonePolicy(next))
    } else if (decision === 'allowed-once') {
      let set = this.onceGrants.get(entry.sessionId)
      if (!set) {
        set = new Set<string>()
        this.onceGrants.set(entry.sessionId, set)
      }
      set.add(this.onceGrantKey(entry.absPath, entry.card.operation))
    }

    entry.resolve(decision)
    return { ...entry.card }
  }

  getPendingApprovals(sessionId?: string): PermissionApprovalCardPayload[] {
    const out: PermissionApprovalCardPayload[] = []
    for (const entry of this.pendingApprovals.values()) {
      if (!sessionId || entry.sessionId === sessionId) {
        out.push({ ...entry.card })
      }
    }
    return out
  }

  clearSession(sessionId: string): void {
    this.policies.delete(sessionId)
    this.onceGrants.delete(sessionId)
    for (const [id, entry] of this.pendingApprovals.entries()) {
      if (entry.sessionId === sessionId) {
        entry.card.status = 'rejected'
        entry.resolve('rejected')
        this.pendingApprovals.delete(id)
      }
    }
  }

  private emitPermissionUpdated(sessionId: string, policy: SessionPermissionPolicy): void {
    if (this.kernel) {
      this.kernel.emit('novel/permission-updated', sessionId, policy)
    } else if (this.ctx) {
      this.ctx.emit('novel/permission-updated', sessionId, policy)
    }
  }

  private emitApprovalRequested(sessionId: string, approval: PermissionApprovalCardPayload): void {
    if (this.kernel) {
      this.kernel.emit('novel/approval-requested', sessionId, approval)
    } else if (this.ctx) {
      this.ctx.emit('novel/approval-requested', sessionId, approval)
    }
  }
}

export function registerWorkspaceGuardPlugin(
  kernel: NovelCordisKernel,
  workspaceRoot: string | (() => string)
): NovelWorkspaceGuard {
  const guard = new NovelWorkspaceGuard({ workspaceRoot, kernel })
  kernel.provideService('novelWorkspaceGuard', guard)
  return guard
}
