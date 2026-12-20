import React, { useMemo } from 'react'
import type { ActiveWorkEntry, AgentRoleId, SwarmJob } from '@shared/types'
import { deriveActiveWorksFromSessions } from '@shared/workspace-activity'
import { useStudioStore } from '../store/useStudioStore'
import { useI18n } from '../i18n'
import { Activity, ExternalLink, Sparkles } from 'lucide-react'
import { toast } from 'sonner'
import { BookRuns, FileJobs } from './ProductionQueue'

const STAGE_LABEL_MAP: Record<ActiveWorkEntry['stage'], string> = {
  idle: '待命',
  planning: '主控构思中',
  completing: '补全资产中',
  writing: '写作中',
  reviewing: '审查中',
  revising: '按批注修改中'
}

export const SwarmQueuePage: React.FC<{
  onOpenJobInWorkbench: (job: SwarmJob) => void
  onOpenProjectInWorkbench?: (projectRoot: string, entryRelPath?: string) => void
}> = ({ onOpenProjectInWorkbench, onOpenJobInWorkbench }) => {
  const {
    activeWorks,
    agentSessions,
    swarmJobs,
    config,
    setConfig,
    projects,
    setActiveAgentSessionId,
    setPage
  } = useStudioStore()
  const { t } = useI18n()

  const roleLabels: Record<AgentRoleId, string> = {
    coordinator: t('role.coordinator'),
    writer: t('role.writer'),
    reviewer1: t('role.reviewer1'),
    reviewer2: t('role.reviewer2'),
    'world-architect': t('role.world-architect'),
    'outline-architect': t('role.outline-architect')
  }

  // Production runs have their own cards. Keep the live tracker for ad-hoc work.
  const activeWorkList = useMemo(
    () => {
      const otherSessions = agentSessions.filter((s) => !s.productionRun || ['completed', 'cancelled'].includes(s.productionRun.status))
      return deriveActiveWorksFromSessions(otherSessions, projects, activeWorks).filter((w) => w.stage !== 'idle')
    },
    [agentSessions, projects, activeWorks]
  )
  const hasQueue = swarmJobs.length > 0 || agentSessions.some((s) => s.productionRun || s.messages.some((m) => m.confirmCard?.status === 'pending'))
  const changeLimit = async (value: number) => {
    try {
      await window.inknexus.swarm.setConcurrency(value)
      setConfig(await window.inknexus.config.get())
    } catch (error) {
      toast.error(`无法调整并发数，${error instanceof Error ? error.message : String(error)}`)
    }
  }

  return (
    <div className="relative z-10 h-full overflow-y-auto px-8 py-6">
      <div className="mx-auto max-w-6xl space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold text-text-primary">{t('workspace.title')}</h1>
            <p className="mt-1 text-sm text-text-secondary">{t('workspace.subtitle')}</p>
          </div>
          <label className="flex items-center gap-2 text-xs text-text-secondary" title="包括创作组重试，达到上限将暂停。每次成员调用可能包含多次接口请求。">
            每批成员调用上限
            <select
              value={config?.productionCallLimit ?? 0}
              className="rounded-lg border border-border bg-surface-raised px-2.5 py-1.5 text-text-primary"
              onChange={(e) => void window.inknexus.config.save({productionCallLimit: Number(e.target.value)})
                .then(setConfig).catch(() => toast.error('调用上限保存失败'))}
            >
              <option value={0}>不限</option>
              {[5, 10, 20, 50, 100, 200, 500, 1000].map(n => <option value={n} key={n}>{n} 次</option>)}
            </select>
          </label>
          <label className="flex items-center gap-2 text-xs text-text-secondary">
            同时执行上限
            <select
              value={config?.maxSwarmConcurrency ?? 3}
              onChange={(e) => void changeLimit(Number(e.target.value))}
              className="rounded-lg border border-border bg-surface-raised px-2.5 py-1.5 text-text-primary"
            >
              {[1, 2, 3, 4, 5, 6].map((n) => <option key={n} value={n}>{n} 部</option>)}
            </select>
          </label>
        </div>

        <BookRuns sessions={agentSessions} />
        <FileJobs jobs={swarmJobs} onOpen={onOpenJobInWorkbench} />
        {(!hasQueue || activeWorkList.length > 0) && (
        <div className="space-y-3" data-testid="workspace-active-list">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 text-xs font-semibold text-text-primary">
              <Activity className="h-4 w-4 text-accent" />
              <span>{t('workspace.activeSection', { count: activeWorkList.length })}</span>
            </div>
          </div>

          {activeWorkList.length === 0 ? (
            <div
              data-testid="workspace-empty-active"
              className="glass-card p-8 text-center text-xs text-text-muted"
            >
              {t('workspace.emptyActive')}
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              {activeWorkList.map((work) => (
                <div
                  key={work.projectRoot || work.sessionId}
                  data-testid="workspace-active-card"
                  className="glass-card active-work-card flex flex-col justify-between p-4 transition"
                >
                  <div className="space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-semibold text-text-primary">{work.title}</span>
                        <span className="inline-flex items-center gap-1 rounded-full bg-accent px-2 py-0.5 text-[0.75rem] font-medium text-on-accent">
                          <Sparkles className="h-2.5 w-2.5 animate-pulse" />
                          {STAGE_LABEL_MAP[work.stage]}
                        </span>
                      </div>
                      <span className="rounded-md bg-accent-soft px-2 py-0.5 text-[0.75rem] font-medium text-accent">
                        {t('workspace.currentRole', {
                          role: roleLabels[work.activeRole] ?? work.activeRole
                        })}
                      </span>
                    </div>

                    <div className="rounded-lg border border-border/60 bg-surface/65 px-2.5 py-1.5 text-xs text-text-secondary">
                      {work.statusLabel}
                    </div>
                  </div>

                  <div className="mt-3 flex items-center justify-between text-xs text-text-muted">
                    <span>
                      {t('workspace.updatedAt', {
                        time: new Date(work.updatedAt).toLocaleTimeString()
                      })}
                    </span>
                    <div className="flex items-center gap-1.5">
                      {work.sessionId && (
                        <button
                          type="button"
                          onClick={() => {
                            setActiveAgentSessionId(work.sessionId!)
                            setPage('home')
                          }}
                          className="inline-flex items-center gap-1 rounded-lg border border-border bg-surface-raised px-2.5 py-1 text-xs font-medium text-text-primary hover:border-accent"
                        >
                          {t('workspace.backToChat')}
                        </button>
                      )}
                      {work.projectRoot && !work.projectRoot.startsWith('session:') && (
                        <button
                          type="button"
                          onClick={() => {
                            if (onOpenProjectInWorkbench) {
                              onOpenProjectInWorkbench(work.projectRoot)
                            }
                          }}
                          className="inline-flex items-center gap-1 rounded-lg bg-accent px-2.5 py-1 text-xs font-medium text-on-accent hover:bg-accent-hover"
                        >
                          <ExternalLink className="h-3 w-3" />
                          {t('workspace.openWorkbench')}
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
        )}
      </div>
    </div>
  )
}
