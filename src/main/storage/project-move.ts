import path from 'path'
import type { AgentSessionRecord, ChatMessage } from '@shared/types'

export const sameProject = (left: string, right: string) =>
  path.resolve(left).toLowerCase() === path.resolve(right).toLowerCase()

export function relocatedFile(oldRoot: string, newRoot: string, filePath: string): string {
  const rel = path.relative(oldRoot, path.resolve(oldRoot, filePath))
  if (path.isAbsolute(rel) || rel === '..' || rel.startsWith('..' + path.sep)) return filePath
  return path.resolve(newRoot, rel)
}

/** Only structured path fields move. Never replace substrings in a prompt or manuscript. */
export function remapProjectCards(messages: ChatMessage[], oldRoot: string, newRoot: string): boolean {
  let changed = false
  for (const message of messages) {
    const doc = message.docxDeliverable
    if (doc && sameProject(doc.projectRoot, oldRoot)) doc.filePath = relocatedFile(oldRoot, newRoot, doc.filePath)
    for (const field of [
      message.projectCard, doc, message.approvalCard, message.checkpointCard?.remainingConfig,
      message.recoveryCard?.resumeConfig, message.pausedWorkflowCard?.resumeConfig
    ]) {
      if (!field?.projectRoot || !sameProject(field.projectRoot, oldRoot)) continue
      field.projectRoot = newRoot
      changed = true
    }
  }
  return changed
}

/** Called before moving files, using a detached copy loaded from the session store. */
export function movedSession(record: AgentSessionRecord, oldRoot: string, newRoot: string): AgentSessionRecord | null {
  const session = structuredClone(record)
  let changed = remapProjectCards(session.messages ?? [], oldRoot, newRoot)
  const rewrite = (root: string) => {
    if (!sameProject(root, oldRoot)) return root
    changed = true
    return newRoot
  }
  if (session.activeProjectRoot) session.activeProjectRoot = rewrite(session.activeProjectRoot)
  session.projectRoots = (session.projectRoots ?? []).map(rewrite)
  const p = session.permission
  if (p) {
    p.allowedProjectRoots = (p.allowedProjectRoots ?? []).map(rewrite)
    p.autoGrantedProjectRoots = (p.autoGrantedProjectRoots ?? []).map(rewrite)
    if (p.deniedProjectRoots) p.deniedProjectRoots = p.deniedProjectRoots.map(rewrite)
  }
  for (const field of [
    session.productionRun, session.productionRun?.resume, session.pausedWorkflow?.resumeConfig, session.pendingApproval
  ]) {
    if (field?.projectRoot) field.projectRoot = rewrite(field.projectRoot)
  }
  if (!changed) return null
  if (
    session.members?.some((member) => member.state === 'working') ||
    session.workflowStartedAt || session.pendingApproval?.status === 'pending' ||
    ['running', 'queued'].includes(session.productionRun?.status ?? '') ||
    session.activeTimers?.some((timer) => timer.status === 'running' || timer.status === 'scheduled')
  ) throw new Error('关联会话仍有任务或待处理权限，请在处理完成后再归类作品。')
  // Do not resume provider-side sessions whose working directory is the old book.
  session.dshSessionId = undefined
  for (const member of session.members ?? []) {
    member.sessionId = undefined
    member.systemPromptHash = undefined
  }
  session.updatedAt = Date.now()
  return session
}
