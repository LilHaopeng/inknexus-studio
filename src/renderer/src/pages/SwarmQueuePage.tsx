import React, { useMemo } from 'react'
import type { ActiveWorkEntry, AgentRoleId, SwarmJob } from '@shared/types'
import { deriveActiveWorksFromSessions } from '@shared/workspace-activity'
import { useStudioStore } from '../store/useStudioStore'
import { useI18n } from '../i18n'
import { Activity, ExternalLink, Sparkles } from 'lucide-react'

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
}> = ({ onOpenProjectInWorkbench }) => {
  const {
    activeWorks,
    agentSessions,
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

  // Only show works/sessions actively running right now; hide idle/inactive projects cleanly.
  const activeWorkList = useMemo(
    () =>
      deriveActiveWorksFromSessions(agentSessions, projects, activeWorks).filter(
        (w) => w.stage !== 'idle'
      ),
    [agentSessions, projects, activeWorks]
  )

  return (
    <div className="relative z-10 h-full overflow-y-auto px-8 py-6">
      <div className="mx-auto max-w-6xl space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold text-text-primary">{t('workspace.title')}</h1>
            <p className="mt-1 text-sm text-text-secondary">{t('workspace.subtitle')}</p>
          </div>
        </div>

        {/* 实时工作区小说追踪（仅展示正在活跃创作/审查的项目） */}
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
                  key={work.projectRoot}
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
                      {!work.projectRoot.startsWith('session:') && (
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
      </div>
    </div>
  )
}
