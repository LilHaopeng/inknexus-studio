import type { AgentSessionRecord, ConfirmPlanCardPayload, ProjectSummary } from './types'
import { normalizeRootPathKey } from './workspace-activity'

export interface PendingBookPlan {
  key: string
  sessionId: string
  title: string
  projectRoot?: string
  card: ConfirmPlanCardPayload
  blocked?: string
  duplicate?: boolean
}

const titleKey = (title: string) =>
  title.trim().replace(/[\\/:*?"<>|]/g, '_').replace(/[. ]+$/, '').toLowerCase()

/** Only the most recent plan may be submitted from the queue. Earlier pending
 * cards may describe superseded ideas and require explicit review in chat. */
export function listPendingPlans(sessions: AgentSessionRecord[], projects: ProjectSummary[]): PendingBookPlan[] {
  const plans: PendingBookPlan[] = []
  const titles = new Set(projects.map((project) => titleKey(project.title)))
  const firstByTitle = new Map<string, PendingBookPlan>()
  const occupied = new Set(
    sessions.filter((s) => s.productionRun && !['completed', 'cancelled'].includes(s.productionRun.status))
      .map((s) => normalizeRootPathKey(s.productionRun?.projectRoot)).filter(Boolean)
  )
  for (const session of sessions) {
    const message = [...session.messages].reverse().find((m) => m.confirmCard)
    const card = message?.confirmCard
    if (!card || card.status !== 'pending' || message.actionExecuted) continue
    const title = card.suggestedTitle?.trim() || card.title
    const plan: PendingBookPlan = {
      key: JSON.stringify([session.id, card.id, session.activeProjectRoot]),
      sessionId: session.id,
      title,
      projectRoot: session.activeProjectRoot,
      card
    }
    if (session.projectRoots.length > 1 && !session.activeProjectRoot) {
      plan.blocked = '请先选择目标作品'
    } else if (session.productionRun && !['completed', 'cancelled'].includes(session.productionRun.status)) {
      plan.blocked = '请先处理已有创作任务'
    } else if (session.members.some((m) => m.state === 'working') || occupied.has(normalizeRootPathKey(plan.projectRoot))) {
      plan.blocked = '作品正在处理中'
    } else if (session.pausedWorkflow?.status === 'paused') {
      plan.blocked = '请先处理暂停的任务'
    }
    if (!plan.projectRoot && !session.projectRoots.length) {
      const key = titleKey(title)
      const previous = firstByTitle.get(key)
      if (previous) previous.duplicate = true
      plan.duplicate = !!previous || titles.has(key)
      if (!previous) firstByTitle.set(key, plan)
    }
    plans.push(plan)
  }
  return plans
}

export function autoPlanNotice(spec: Pick<ConfirmPlanCardPayload,
  'mode' | 'deliveryBatchMode' | 'chapterAllocationMode' | 'targetWordCount' | 'wordCountToleranceMode'
>): string {
  if (spec.deliveryBatchMode === 'custom-chapters' || spec.chapterAllocationMode && spec.chapterAllocationMode !== 'auto') return ''
  const suffix = spec.mode === 'drama-script' ? '集' : '章'
  const estimate = spec.wordCountToleranceMode === 'unlimited'
    ? `不限字数时默认 1 ${suffix}`
    : spec.targetWordCount
      ? `按每 3,000 字约 1 ${suffix}估算，共约 ${Math.max(1, Math.ceil(spec.targetWordCount / 3000))} ${suffix}`
      : `按每 3,000 字约 1 ${suffix}估算`
  return `全文优先按分${suffix}大纲执行。无分${suffix}大纲时，${estimate}。逐${suffix}写作、审稿和返修可能多次调用模型并产生费用。`
}
