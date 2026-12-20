import React, { useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { autoPlanNotice, listPendingPlans, type PendingBookPlan } from '@shared/batch-plans'
import { normalizeRootPathKey } from '@shared/workspace-activity'
import type { AgentSessionRecord, ProductionRun, SwarmJob } from '@shared/types'
import { useStudioStore } from '../store/useStudioStore'
import { DiffReviewOverlay } from '../components/editor/DiffReviewOverlay'
import { SessionTargetPicker } from '../components/agent/SessionTargetPicker'

const button = 'rounded-lg border border-border bg-surface-raised px-3 py-1.5 text-xs text-text-primary hover:border-accent disabled:opacity-50'
const primary = 'rounded-lg bg-accent px-3 py-1.5 text-xs font-medium text-on-accent hover:bg-accent-hover disabled:opacity-50'
const bookStatus: Record<ProductionRun['status'], string> = {
  queued: '排队中', running: '执行中', paused: '已暂停', failed: '待处理',
  awaiting_user: '待验收', completed: '已完成', cancelled: '已取消'
}

function openSession(id: string) {
  const store = useStudioStore.getState()
  store.setActiveAgentSessionId(id)
  store.setPage('home')
}

function warn(error: unknown) {
  toast.error(error instanceof Error ? error.message : String(error))
}

// The session update event is available before the IPC caller receives the
// final result. Never recreate deleted sessions or replace newer UI state.
function publish(updated: AgentSessionRecord) {
  const store = useStudioStore.getState()
  const current = store.agentSessions.find((s) => s.id === updated.id)
  if (current && current.updatedAt < updated.updatedAt) store.upsertAgentSession(updated)
}

function pendingEdits(root: string) {
  const state = useStudioStore.getState()
  const match = (entry?: string) => normalizeRootPathKey(entry) === normalizeRootPathKey(root)
  if (match(state.activeProject?.rootPath)) return state.openTabs.some((tab) => tab.dirty)
  const project = state.projects.find((p) => match(p.rootPath))
  return project && state.detachedDrafts[project.id]?.some((tab) => tab.dirty)
}

function BatchPlans({ plans }: { plans: PendingBookPlan[] }) {
  const [checked, setChecked] = useState<string[]>([])
  const submitting = useRef(new Set<string>())
  if (!plans.length) return null
  const selected = plans.filter((p) => !p.blocked && checked.includes(p.key))
  const destinations = selected.map((p) => normalizeRootPathKey(p.projectRoot)).filter(Boolean)
  const conflict = new Set(destinations).size < destinations.length
  const start = () => {
    if (conflict || !selected.length) return
    setChecked([])
    for (const plan of selected) {
      if (submitting.current.has(plan.key)) continue
      if (plan.projectRoot && pendingEdits(plan.projectRoot)) {
        toast.error(`《${plan.title}》有未保存的修改，请保存后重试。`)
        continue
      }
      submitting.current.add(plan.key)
      // Each promise completes independently. The main process owns book
      // ordering, the global limit and durable queued/running status.
      void window.inknexus.swarmBoard.confirmAndDispatch({
        sessionId: plan.sessionId, planId: plan.card.id, title: plan.title,
        confirmed: true, reviewMode: plan.card.reviewMode
      }).then(publish).catch((error) => {
        toast.error(`《${plan.title}》${error instanceof Error ? error.message : String(error)}`)
      }).finally(() => submitting.current.delete(plan.key))
    }
  }
  return (
    <section className="glass-card space-y-3 p-4" data-testid="batch-plans">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold text-text-primary">待确认企划 · {plans.length}</h2>
        <button className={primary} type="button" disabled={!selected.length || conflict} onClick={start}>
          确认并启动所选 {selected.length} 部
        </button>
      </div>
      <p className="text-xs text-text-secondary">按各会话最近一张企划卡的已保存设置启动，将调用所选模型。需要调整时请先回到对话。</p>
      {conflict && <p role="alert" className="text-xs text-danger">同一作品有多份企划，本批请选择其中一份。</p>}
      {plans.map((plan) => {
        const { card } = plan
        const estimate = autoPlanNotice(card)
        const perBatch = card.deliveryBatchMode === 'custom-chapters'
        const unit = card.mode === 'drama-script' ? '集' : '章'
        const stop = card.stopAfterStage === 'world' ? '世界观后暂停' : card.stopAfterStage === 'outline' ? '大纲后暂停' : ''
        return (
          <div key={plan.key} className="flex items-start gap-3 border-t border-border pt-3">
            <label className="flex min-w-0 flex-1 items-start gap-2 text-xs text-text-secondary">
              <input type="checkbox" className="mt-0.5" checked={checked.includes(plan.key) && !plan.blocked}
                disabled={!!plan.blocked || submitting.current.has(plan.key)}
                onChange={(e) => setChecked(e.target.checked ? [...checked, plan.key] : checked.filter((k) => k !== plan.key))} />
              <span className="min-w-0 space-y-1">
                <strong className="block break-words text-sm text-text-primary">{plan.title}</strong>
                <span className="block">{card.targetWordCount?.toLocaleString() ?? '按企划'} 字 · {perBatch ? `本批 ${card.deliveryChapterCount ?? 3} ${unit}` : '全文'} · {{ self: '作者自审', single: '单审', advanced: '双审' }[card.reviewMode]}{stop && ` · ${stop}`}</span>
                {estimate && <span className="block leading-5">{estimate}</span>}
                <span className="block break-all">{plan.projectRoot || (!plan.blocked && '新建作品')}</span>
                {plan.duplicate && <span className="block text-accent">存在同名作品或企划，新建时将分配独立目录。</span>}
                {plan.blocked && <span className="block text-danger">{plan.blocked}</span>}
              </span>
            </label>
            <div className="flex max-w-[45%] flex-wrap items-center justify-end gap-2">
              <SessionTargetPicker sessionId={plan.sessionId} />
              <button type="button" className={button} onClick={() => openSession(plan.sessionId)}>查看企划</button>
            </div>
          </div>
        )
      })}
    </section>
  )
}

export function BookRuns({ sessions }: { sessions: AgentSessionRecord[] }) {
  const projects = useStudioStore((state) => state.projects)
  const plans = useMemo(() => listPendingPlans(sessions, projects), [sessions, projects])
  const runs = sessions.filter((s) => s.productionRun)
  const history = runs.filter((s) => ['completed', 'cancelled'].includes(s.productionRun!.status))
  const pending = runs.filter((s) => !['completed', 'cancelled'].includes(s.productionRun!.status))
  const renderRun = (session: AgentSessionRecord) => {
    const run = session.productionRun!
    const approved = run.units.filter((u) => u.status === 'approved').length
    const written = run.units.filter((u) => u.status !== 'pending').length
    const words = run.units.reduce((total, u) => total + (u.wordCount ?? 0), 0)
    const current = session.liveWorkflowSteps?.find((s) => s.status === 'in_progress')?.title
    const suffix = run.spec.mode === 'drama-script' ? '集' : '章'
    const paused = session.pausedWorkflow
    const pause = () => void window.inknexus.swarmBoard.stopAll(session.id).then(publish).catch(warn)
    const resume = () => {
      if (pendingEdits(run.projectRoot)) return toast.error('请先保存本书的编辑内容。')
      void window.inknexus.swarmBoard.resumePausedWorkflow({
        sessionId: session.id, pausedId: paused?.id, action: 'resume'
      }).then(publish).catch(warn)
    }
    return (
      <article key={session.id} className="glass-card space-y-2 p-4 text-xs text-text-secondary" data-testid="production-run">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="break-words text-sm font-semibold text-text-primary">{run.title}</h3>
          <span className={run.status === 'failed' ? 'text-danger' : 'text-accent'}>
            {run.status === 'awaiting_user' && !run.detail?.endsWith('待验收') ? '待处理' : bookStatus[run.status]}
          </span>
        </div>
        {run.units.length > 0 && (
          <>
            <div className="flex flex-wrap gap-x-3 gap-y-1">
              <span>本批 {written}/{run.units.length} {suffix}</span>
              <span>已核验 {approved} {suffix}</span>
              <span>{words.toLocaleString()} 字</span>
            </div>
            <progress aria-label="本批核验进度" className="h-1.5 w-full accent-accent" value={approved} max={run.units.length} />
          </>
        )}
        {(run.detail || current) && <p className="break-words">{run.status === 'running' ? current || run.detail : run.detail}</p>}
        {run.usage && (
          <p className="text-text-muted" title="输入和输出只统计已返回用量的成员任务，以模型提供商账单为准">
            本批成员调用 {run.usage.calls} 次 · {run.usage.estimated ? '估算' : ''}输入 {run.usage.input.toLocaleString()} / 输出 {run.usage.output.toLocaleString()} Token
          </p>
        )}
        <p className="break-all text-text-muted">{run.projectRoot}</p>
        <div className="flex flex-wrap gap-2">
          {['queued', 'running'].includes(run.status) && <button type="button" className={button} onClick={pause}>暂停</button>}
          {run.status === 'paused' && paused?.status === 'paused' && <button type="button" className={primary} onClick={resume}>从断点继续</button>}
          {run.hasCandidates && (
            <button type="button" className={button} onClick={() => void window.inknexus.swarmBoard.openCandidateFolder(session.id).catch(warn)}>
              查看候选稿
            </button>
          )}
          <button type="button" className={button} onClick={() => openSession(session.id)}>回到对话</button>
        </div>
      </article>
    )
  }
  return (
    <>
      <BatchPlans plans={plans} />
      {!!pending.length && (
        <section className="space-y-3">
          <h2 className="text-sm font-semibold text-text-primary">作品进度 · {pending.length}</h2>
          <div className="grid gap-3 md:grid-cols-2">{pending.map(renderRun)}</div>
        </section>
      )}
      {!!history.length && (
        <details>
          <summary className="cursor-pointer text-sm text-text-secondary">已结束的创作任务 · {history.length}</summary>
          <div className="mt-3 grid gap-3 md:grid-cols-2">{history.map(renderRun)}</div>
        </details>
      )}
    </>
  )
}

export function FileJobs({ jobs, onOpen }: { jobs: SwarmJob[]; onOpen: (job: SwarmJob) => void }) {
  const [reviewing, setReviewing] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const pending = jobs.filter((job) => !['cancelled', 'applied', 'rejected'].includes(job.stage))
  const history = jobs.filter((job) => ['cancelled', 'applied', 'rejected'].includes(job.stage))
  if (!jobs.length) return null
  const decide = async (job: SwarmJob, decision: 'applied' | 'rejected', text?: string) => {
    if (!job.proposal || saving) return
    const { projectRoot, targetRelPath } = job.config
    if (decision === 'applied' && pendingEdits(projectRoot)) return toast.error('请先保存本书的编辑内容。')
    setSaving(true)
    try {
      await window.inknexus.swarm.resolveProposal(job.id, job.proposal.id, decision, text)
      setReviewing(null)
      const store = useStudioStore.getState()
      if (decision === 'applied' && normalizeRootPathKey(store.activeProject?.rootPath) === normalizeRootPathKey(projectRoot)) {
        if (!pendingEdits(projectRoot)) store.updateTabContent(targetRelPath, text ?? job.proposal.proposedText, true, store.activeProject?.id)
      }
      toast.success(decision === 'applied' ? '修订已保存' : '已拒绝修订，原稿保留')
    } catch (error) {
      warn(error)
    } finally {
      setSaving(false)
    }
  }
  return (
    <section className="space-y-3 text-xs text-text-secondary">
      {!!pending.length && <h2 className="text-sm font-semibold text-text-primary">单篇任务 · {pending.length}</h2>}
      {pending.map((job) => {
        const ready = job.stage === 'awaiting_user'
        const stopped = job.stage === 'failed' || job.stage === 'paused'
        const action = (name: 'pause' | 'resume' | 'cancel') => void window.inknexus.swarm[name](job.id).catch(warn)
        return (
          <article key={job.id} className="glass-card space-y-2 p-4" data-testid="file-job">
            <h3 className="break-all text-sm font-semibold text-text-primary">{job.config.title} · {job.config.targetRelPath}</h3>
            <p className="break-words">{ready ? '待验收' : job.progressLabel}</p>
            <div className="flex flex-wrap gap-2">
              {ready && job.proposal && <button type="button" className={primary} onClick={() => setReviewing(reviewing === job.id ? null : job.id)}>{reviewing === job.id ? '收起对比' : '验收候选稿'}</button>}
              {!ready && (stopped
                ? <button type="button" className={primary} onClick={() => action('resume')}>{job.stage === 'failed' ? '重试当前步骤' : '继续'}</button>
                : <button type="button" className={button} onClick={() => action('pause')}>暂停</button>)}
              <button type="button" className={button} onClick={() => onOpen(job)}>查看原稿</button>
              {!ready && <button type="button" className={button} onClick={() => action('cancel')}>取消任务</button>}
            </div>
            {stopped && job.draftOutput && (
              <details><summary className="cursor-pointer">查看已保存的候选稿</summary>
                <pre className="mt-2 max-h-64 select-text overflow-y-auto whitespace-pre-wrap">{job.draftOutput}</pre>
              </details>
            )}
            {ready && job.proposal && reviewing === job.id && (
              <fieldset disabled={saving}>
                <DiffReviewOverlay key={job.proposal.id} proposal={job.proposal}
                  onAcceptAll={() => void decide(job, 'applied')}
                  onApplyPartial={(text) => void decide(job, 'applied', text)}
                  onRejectAll={() => void decide(job, 'rejected')} />
              </fieldset>
            )}
          </article>
        )
      })}
      {!!history.length && (
        <details><summary className="cursor-pointer">已结束的单篇任务 · {history.length}</summary>
          {history.map((job) => <p className="mt-2" key={job.id}>{job.config.title} · {job.config.targetRelPath} · {job.progressLabel}</p>)}
        </details>
      )}
    </section>
  )
}
