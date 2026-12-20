import type { ActiveWorkEntry, AgentRoleId, AgentSessionRecord, ProjectSummary, SwarmJob } from './types'

export function normalizeRootPathKey(rawPath?: string): string {
  return (rawPath || '').trim().replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
}

function inferStageFromSession(session: AgentSessionRecord): {
  stage: ActiveWorkEntry['stage']
  activeRole: AgentRoleId
  statusLabel: string
  workingCount: number
} {
  if (session.pausedWorkflow?.status === 'paused') {
    return {
      stage: 'idle',
      activeRole: 'coordinator',
      statusLabel: '工作流已暂停，等待继续',
      workingCount: 0
    }
  }

  const workingMembers = session.members.filter((m) => m.state === 'working')
  const inProgressStep = session.liveWorkflowSteps?.find((s) => s.status === 'in_progress')
  const inProgressTask = session.tasks.find((t) => t.status === 'in_progress')

  if (workingMembers.length > 0) {
    const primary =
      workingMembers.find((m) => m.role !== 'coordinator') ?? workingMembers[0]
    let stage: ActiveWorkEntry['stage'] = 'planning'
    if (primary.role === 'reviewer1' || primary.role === 'reviewer2') {
      stage = 'reviewing'
    } else if (primary.role === 'writer') {
      stage = /修改|返修|精修/.test(primary.currentTaskTitle || inProgressStep?.title || '')
        ? 'revising'
        : 'writing'
    } else if (primary.role === 'world-architect' || primary.role === 'outline-architect') {
      stage = 'completing'
    }
    const label =
      inProgressStep?.title ||
      primary.currentTaskTitle ||
      inProgressTask?.title ||
      `${primary.displayName}正在协作处理中…`
    return {
      stage,
      activeRole: primary.role,
      statusLabel: label,
      workingCount: workingMembers.length
    }
  }

  if (inProgressStep || (session.workflowStartedAt && inProgressTask)) {
    const owner = (inProgressStep?.ownerRole ?? inProgressTask?.ownerRole ?? 'coordinator') as AgentRoleId
    const stage: ActiveWorkEntry['stage'] =
      owner === 'reviewer1' || owner === 'reviewer2'
        ? 'reviewing'
        : owner === 'writer'
          ? 'writing'
          : owner === 'world-architect' || owner === 'outline-architect'
            ? 'completing'
            : 'planning'
    return {
      stage,
      activeRole: owner,
      statusLabel: inProgressStep?.title || inProgressTask?.title || '协作流执行中…',
      workingCount: 1
    }
  }

  const lastBoard = session.boardMessages[session.boardMessages.length - 1]
  return {
    stage: 'idle',
    activeRole: 'coordinator',
    statusLabel: lastBoard?.content?.slice(0, 72) || '常驻创作组待命，可随时继续沟通',
    workingCount: 0
  }
}

/**
 * Unifies live crew sessions (long-novel, short-webnovel, drama-script) with manual
 * workbench activity entries so the Workspace view & Project Shelf always display
 * real-time collaboration state across all formats.
 */
export function deriveActiveWorksFromSessions(
  sessions: AgentSessionRecord[],
  projects: ProjectSummary[],
  manualActiveWorks: Record<string, ActiveWorkEntry>
): ActiveWorkEntry[] {
  const merged = new Map<string, ActiveWorkEntry>()

  for (const [k, entry] of Object.entries(manualActiveWorks)) {
    const norm = normalizeRootPathKey(entry.projectRoot || k)
    if (!norm) continue
    merged.set(norm, { ...entry })
  }

  const projectByRoot = new Map<string, ProjectSummary>()
  for (const p of projects) {
    projectByRoot.set(normalizeRootPathKey(p.rootPath), p)
  }

  for (const sess of sessions) {
    const roots = sess.activeProjectRoot
      ? [sess.activeProjectRoot]
      : sess.projectRoots.length === 1 ? sess.projectRoots : []
    const { stage, activeRole, statusLabel, workingCount } = inferStageFromSession(sess)
    const steps =
      sess.liveWorkflowSteps && sess.liveWorkflowSteps.length > 0
        ? sess.liveWorkflowSteps
        : sess.tasks
    const totalSteps = steps.length
    const completedSteps = steps.filter((s) => s.status === 'completed').length

    // Also show pre-project coordinator active sessions in Workspace if actively running
    if (roots.length === 0) {
      if (stage === 'idle') continue
      const key = `session:${sess.id}`
      merged.set(key, {
        projectId: sess.id,
        projectRoot: '',
        sessionId: sess.id,
        mode: sess.creationParams.mode,
        title: sess.customTitle || sess.creationParams.projectTitle || sess.title || '新创作会话',
        stage,
        statusLabel,
        activeRole,
        completedSteps,
        totalSteps,
        workingMembersCount: workingCount,
        updatedAt: sess.updatedAt
      })
      continue
    }

    for (const root of roots) {
      const norm = normalizeRootPathKey(root)
      if (!norm) continue
      const proj = projectByRoot.get(norm)
      const prev = merged.get(norm)
      // Keep an active manual workbench entry if the session itself is idle and manual entry is fresher
      if (prev && prev.stage !== 'idle' && stage === 'idle' && prev.updatedAt >= sess.updatedAt) {
        continue
      }
      if (prev && stage === 'idle' && prev.updatedAt > sess.updatedAt) {
        continue
      }
      merged.set(norm, {
        projectId: proj?.id ?? prev?.projectId ?? sess.id,
        projectRoot: proj?.rootPath ?? root,
        sessionId: sess.id,
        mode: proj?.mode ?? sess.creationParams.mode,
        title: proj?.title ?? sess.creationParams.projectTitle ?? sess.title ?? '协作作品',
        stage,
        statusLabel,
        activeRole,
        completedSteps,
        totalSteps,
        workingMembersCount: workingCount,
        updatedAt: Math.max(sess.updatedAt, prev?.updatedAt ?? 0)
      })
    }
  }

  return Array.from(merged.values()).sort((a, b) => {
    const aActive = a.stage !== 'idle'
    const bActive = b.stage !== 'idle'
    if (aActive !== bActive) return aActive ? -1 : 1
    return b.updatedAt - a.updatedAt
  })
}

export function getProjectLiveWork(
  projectRoot: string,
  sessions: AgentSessionRecord[],
  manualActiveWorks: Record<string, ActiveWorkEntry>
): ActiveWorkEntry | null {
  const norm = normalizeRootPathKey(projectRoot)
  if (!norm) return null
  const list = deriveActiveWorksFromSessions(sessions, [], manualActiveWorks)
  return list.find((item) => normalizeRootPathKey(item.projectRoot) === norm) ?? null
}

/**
 * Prevents accidental user overwrites in the embedded/full OfficeEditor while an Agent
 * is actively writing, architecting, or reviewing the same project.
 */
export function isProjectBeingEditedByAgent(
  projectRoot: string | undefined,
  sessions: AgentSessionRecord[],
  manualActiveWorks: Record<string, ActiveWorkEntry>,
  swarmJobs: SwarmJob[]
): { locked: boolean; reason: string; actorName?: string } {
  const norm = normalizeRootPathKey(projectRoot)
  if (!norm) return { locked: false, reason: '' }

  for (const sess of sessions) {
    const target = sess.activeProjectRoot ?? (sess.projectRoots.length === 1 ? sess.projectRoots[0] : undefined)
    const touchesProject = normalizeRootPathKey(target) === norm
    if (!touchesProject) continue

    const editingMember = sess.members.find(
      (m) => m.state === 'working' && m.role !== 'coordinator'
    )
    if (editingMember) {
      return {
        locked: true,
        actorName: editingMember.displayName,
        reason: `${editingMember.displayName}正在协同编辑或审查本作品，为防写入冲突已暂时锁定人工编辑，完成后自动解锁。`
      }
    }

    const activeStep = sess.liveWorkflowSteps?.find(
      (s) => s.status === 'in_progress' && s.ownerRole && s.ownerRole !== 'coordinator'
    )
    if (activeStep) {
      return {
        locked: true,
        actorName: activeStep.ownerName,
        reason: `创作组「${activeStep.title}」执行中，为防写入冲突已暂时锁定人工编辑。`
      }
    }
  }

  const manual = Object.values(manualActiveWorks).find(
    (w) => normalizeRootPathKey(w.projectRoot) === norm && w.stage !== 'idle' && w.stage !== 'planning'
  )
  if (manual) {
    return {
      locked: true,
      reason: `Agent 正在执行（${manual.statusLabel}），暂时锁定人工编辑以防冲突。`
    }
  }

  const activeJob = swarmJobs.find(
    (j) =>
      normalizeRootPathKey(j.config.projectRoot) === norm &&
      ['queued', 'writing', 'linting', 'self_review', 'review_round_1', 'revising_1', 'review_round_2', 'revising_2'].includes(j.stage)
  )
  if (activeJob) {
    return {
      locked: true,
      reason: `后台批量创作任务正在写入（${activeJob.progressLabel}），完成后自动解锁。`
    }
  }

  return { locked: false, reason: '' }
}
