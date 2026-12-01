import React, { useEffect, useRef, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import {
  Bell,
  Check,
  ChevronDown,
  Cpu,
  Download,
  History,
  Minus,
  Moon,
  RefreshCw,
  Settings,
  Sparkles,
  Sun,
  X
} from 'lucide-react'
import { toast } from 'sonner'
import {
  clampReasoningLevel,
  groupModelsByFamily,
  parseModelEffortVariant
} from '@shared/model-families'
import { deriveActiveWorksFromSessions } from '@shared/workspace-activity'
import { useStudioStore } from '../../store/useStudioStore'
import { useI18n } from '../../i18n'

interface TitleBarProps {
  onOpenExport?: () => void
  onOpenVersions?: () => void
  onOpenOnboarding?: () => void
}

const SingleSquareIcon: React.FC = () => (
  <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
    <rect x="1.5" y="1.5" width="9" height="9" rx="1" stroke="currentColor" strokeWidth="1.25" />
  </svg>
)

const DoubleSquareRestoreIcon: React.FC = () => (
  <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
    <path d="M3.5 3.5V2C3.5 1.72 3.72 1.5 4 1.5H10C10.28 1.5 10.5 1.72 10.5 2V8C10.5 8.28 10.28 8.5 10 8.5H8.5" stroke="currentColor" strokeWidth="1.2" />
    <rect x="1.5" y="3.5" width="7" height="7" rx="1" stroke="currentColor" strokeWidth="1.2" />
  </svg>
)

export const TitleBar: React.FC<TitleBarProps> = React.memo(({
  onOpenExport,
  onOpenVersions,
  onOpenOnboarding
}) => {
  const {
    page,
    activeProject,
    config,
    setConfig,
    activeWorks,
    agentSessions,
    projects,
    setPage,
    agentSelection,
    setAgentSelection,
    agentsDiscovered,
    localAgents,
    setLocalAgents,
    apiConfigs
  } = useStudioStore(
    useShallow((s) => ({
      page: s.page,
      activeProject: s.activeProject,
      config: s.config,
      setConfig: s.setConfig,
      activeWorks: s.activeWorks,
      agentSessions: s.agentSessions,
      projects: s.projects,
      setPage: s.setPage,
      agentSelection: s.agentSelection,
      setAgentSelection: s.setAgentSelection,
      agentsDiscovered: s.agentsDiscovered,
      localAgents: s.localAgents,
      setLocalAgents: s.setLocalAgents,
      apiConfigs: s.apiConfigs
    }))
  )
  const { t } = useI18n()
  const [maximized, setMaximized] = useState(false)
  const [connOpen, setConnOpen] = useState(false)
  const popoverRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    void window.inknexus.window.isMaximized().then(setMaximized).catch(() => {})
    return window.inknexus.window.onMaximizedChanged(setMaximized)
  }, [])

  useEffect(() => {
    const onOutside = (e: MouseEvent) => {
      if (popoverRef.current && !popoverRef.current.contains(e.target as Node)) {
        setConnOpen(false)
      }
    }
    if (connOpen) document.addEventListener('mousedown', onOutside)
    return () => document.removeEventListener('mousedown', onOutside)
  }, [connOpen])

  const runningSwarm = deriveActiveWorksFromSessions(
    agentSessions,
    projects,
    activeWorks
  ).filter((w) => w.stage !== 'idle').length

  const isDark =
    config?.theme === 'aurora-dark' ||
    (config?.theme === 'system' && window.matchMedia?.('(prefers-color-scheme: dark)').matches)

  const toggleTheme = async () => {
    const nextTheme = isDark ? 'aurora-light' : 'aurora-dark'
    const updated = await window.inknexus.config.save({ theme: nextTheme })
    setConfig(updated)
  }

  const availableLocals = localAgents.filter((a) => a.status === 'available')
  const configuredApis = apiConfigs.filter((a) => a.hasApiKey || a.enabled)

  const activeLocal = availableLocals.find((a) => a.id === agentSelection.backendId)
  const activeApi = configuredApis.find((a) => a.presetId === agentSelection.backendId)
  const isConnected = Boolean(activeLocal || activeApi)
  const activeEngineLabel = activeLocal?.name ?? activeApi?.name ?? ''

  return (
    <header className="drag-region relative z-30 flex h-12 shrink-0 items-center justify-between border-b border-border/70 bg-surface/85 px-4 backdrop-blur-md">
      <div className="flex items-center gap-2.5 min-w-0">
        {page === 'workbench' && activeProject && (
          <div className="no-drag flex items-center gap-2 text-xs">
            <span className="inline-flex items-center gap-1.5 rounded-full bg-accent-soft px-2.5 py-1 font-medium text-accent">
              <Sparkles className="h-3.5 w-3.5" />
              {activeProject.title}
            </span>
            <span className="text-text-muted">
              {activeProject.mode === 'short-webnovel'
                ? '短篇网文'
                : activeProject.mode === 'drama-script'
                  ? 'AI 剧本'
                  : '长文小说'}
            </span>
          </div>
        )}

        {/* 可点击切换 CLI / API 连接的状态胶囊 */}
        <div className="no-drag relative" ref={popoverRef}>
          <button
            type="button"
            data-testid="titlebar-connection-pill"
            onClick={() => setConnOpen((o) => !o)}
            className="inline-flex items-center gap-1.5 rounded-full border border-border bg-surface-raised/90 px-3 py-1 text-xs text-text-secondary transition hover:border-accent/50 hover:text-text-primary"
          >
            <span
              className={`h-2 w-2 rounded-full ${
                !agentsDiscovered ? 'bg-text-muted animate-pulse' : isConnected ? 'bg-success' : 'bg-warning'
              }`}
            />
            {!agentsDiscovered ? (
              <span>正在探测本地引擎...</span>
            ) : isConnected ? (
              <>
                <span>{activeApi ? 'API 已连接 ·' : 'CLI 已连接 ·'}</span>
                <strong className="font-medium text-text-primary">{activeEngineLabel}</strong>
              </>
            ) : (
              <span className="font-medium text-warning">API/CLI 未连接</span>
            )}
            <ChevronDown className="h-3.5 w-3.5 text-text-muted" />
          </button>

          {connOpen && (
            <div className="absolute left-0 top-10 z-50 w-[430px] rounded-2xl border border-border bg-surface-raised p-4 shadow-2xl">
              <div className="mb-3 flex items-center justify-between">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-text-primary">
                  <Cpu className="h-4 w-4 text-accent" />
                  <span>快速切换本地 CLI / 预置 API 引擎</span>
                </div>
                <button
                  type="button"
                  onClick={async () => {
                    const list = await window.inknexus.agents.discover()
                    setLocalAgents(list)
                    toast.success('已刷新本地 Agent 连接状态')
                  }}
                  className="inline-flex items-center gap-1 rounded-lg border border-border px-2 py-1 text-xs text-text-secondary hover:border-accent hover:text-accent"
                >
                  <RefreshCw className="h-3 w-3" />
                  刷新检测
                </button>
              </div>

              <div className="space-y-3 text-xs">
                <div>
                  <div className="mb-1.5 text-xs font-medium text-text-muted">已检测到本地 CLI（{availableLocals.length}）</div>
                  {availableLocals.length === 0 ? (
                    <div className="rounded-xl border border-dashed border-border p-2.5 text-xs text-text-muted">
                      未检测到可用的本地 CLI，请安装或在设置中查看外部 Agent 自动对接说明。
                    </div>
                  ) : (
                    <div className="grid grid-cols-2 gap-1.5">
                      {availableLocals.map((a) => {
                        const active = agentSelection.backendId === a.id
                        return (
                          <button
                            key={a.id}
                            type="button"
                            onClick={() => {
                              const families = groupModelsByFamily(a.models ?? [], a.supportedReasoning, {
                                backendId: a.id,
                                modelReasoningMap: a.modelReasoningMap,
                                userOverrides: config?.modelReasoningOverrides
                              })
                              const firstFam = families[0]
                              const nextModel = firstFam?.baseId || parseModelEffortVariant(a.models[0] || '').baseId
                              const clampedReasoning = clampReasoningLevel(
                                agentSelection.reasoning,
                                firstFam?.supportedLevels ?? a.supportedReasoning
                              )
                              setAgentSelection({
                                backendId: a.id,
                                model: nextModel,
                                reasoning: clampedReasoning,
                                contextWindowOverride: config?.cliContextWindows?.[a.id]
                              })
                              void window.inknexus.config.save({
                                defaultAgentId: a.id,
                                defaultModel: nextModel,
                                defaultReasoning: clampedReasoning
                              })
                              toast.success(`已切换主控引擎至 ${a.name}`)
                              setConnOpen(false)
                            }}
                            className={`flex items-center justify-between rounded-xl border px-2.5 py-1.5 text-left transition ${
                              active
                                ? 'border-accent bg-accent-soft/70 font-medium text-accent'
                                : 'border-border bg-surface text-text-primary hover:border-accent/40'
                            }`}
                          >
                            <span className="truncate">{a.name}</span>
                            {active ? (
                              <Check className="h-3.5 w-3.5 shrink-0" />
                            ) : a.authState === 'authenticated' ? (
                              <span className="shrink-0 rounded-full bg-success-soft px-1.5 py-0.5 text-[0.65rem] font-medium text-success">
                                已登录
                              </span>
                            ) : a.authState === 'needs-login' ? (
                              <span className="shrink-0 rounded-full bg-warning-soft px-1.5 py-0.5 text-[0.65rem] font-medium text-warning">
                                需登录
                              </span>
                            ) : (
                              <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent/70" />
                            )}
                          </button>
                        )
                      })}
                    </div>
                  )}
                </div>

                <div>
                  <div className="mb-1.5 text-xs font-medium text-text-muted">
                    已配置 API 供应商（{configuredApis.length}）
                  </div>
                  {configuredApis.length === 0 ? (
                    <div className="rounded-xl border border-dashed border-border p-2.5 text-xs text-text-muted">
                      暂未填写 API Key，请前往设置填写 Key 后自动启用。
                    </div>
                  ) : (
                    <div className="grid grid-cols-2 gap-1.5">
                      {configuredApis.map((api) => {
                        const active = agentSelection.backendId === api.presetId
                        return (
                          <button
                            key={api.presetId}
                            type="button"
                            onClick={() => {
                              const families = groupModelsByFamily(
                                api.models ?? [],
                                api.supportedReasoning,
                                {
                                  backendId: api.presetId,
                                  modelReasoningMap: api.modelReasoningMap,
                                  userOverrides: config?.modelReasoningOverrides,
                                  presetThinkingSupport: api.thinkingSupport,
                                  providerCustomReasoning: api.customSupportedReasoning
                                }
                              )
                              const firstFam = families[0]
                              const nextModel = firstFam?.baseId || parseModelEffortVariant(api.models[0] || '').baseId
                              const clampedReasoning = clampReasoningLevel(
                                agentSelection.reasoning,
                                firstFam?.supportedLevels ?? api.supportedReasoning ?? ['off', 'low', 'medium', 'high']
                              )
                              setAgentSelection({
                                backendId: api.presetId,
                                model: nextModel,
                                reasoning: clampedReasoning,
                                contextWindowOverride: config?.cliContextWindows?.[api.presetId]
                              })
                              void window.inknexus.config.save({
                                defaultAgentId: api.presetId,
                                defaultModel: nextModel,
                                defaultReasoning: clampedReasoning
                              })
                              toast.success(`已切换主控引擎至 ${api.name}`)
                              setConnOpen(false)
                            }}
                            className={`flex items-center justify-between rounded-xl border px-2.5 py-1.5 text-left transition ${
                              active
                                ? 'border-accent bg-accent-soft/70 font-medium text-accent'
                                : 'border-border bg-surface text-text-primary hover:border-accent/40'
                            }`}
                          >
                            <span className="truncate">{api.name}</span>
                            {active && <Check className="h-3.5 w-3.5 shrink-0" />}
                          </button>
                        )
                      })}
                    </div>
                  )}
                </div>

                <div className="flex items-center justify-between border-t border-border/60 pt-2">
                  {onOpenOnboarding ? (
                    <button
                      type="button"
                      onClick={() => {
                        setConnOpen(false)
                        onOpenOnboarding()
                      }}
                      className="inline-flex items-center gap-1 text-xs font-medium text-text-secondary hover:text-accent"
                    >
                      <Sparkles className="h-3 w-3 text-accent" />
                      30 秒连接向导
                    </button>
                  ) : (
                    <span />
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setConnOpen(false)
                      setPage('settings')
                    }}
                    className="inline-flex items-center gap-1 text-xs font-medium text-accent hover:underline"
                  >
                    <Settings className="h-3 w-3" />
                    管理本地 Agent 与 API 供应商 →
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>

      <div className="no-drag flex items-center gap-2">
        {page === 'workbench' && (
          <>
            <button
              type="button"
              onClick={onOpenExport}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border bg-surface-raised px-3 text-xs font-medium text-text-primary transition hover:border-accent/50 hover:text-accent"
            >
              <Download className="h-3.5 w-3.5" />
              导出作品
            </button>
            <button
              type="button"
              onClick={onOpenVersions}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border bg-surface-raised px-3 text-xs font-medium text-text-primary transition hover:border-accent/50 hover:text-accent"
            >
              <History className="h-3.5 w-3.5" />
              版本
            </button>
          </>
        )}

        <button
          type="button"
          onClick={() => setPage('swarm')}
          title={t('workspace.subtitle')}
          className="relative inline-flex h-8 items-center gap-1.5 rounded-lg border border-border bg-surface-raised px-2.5 text-xs text-text-secondary transition hover:border-accent/40 hover:text-text-primary"
        >
          <Bell className="h-3.5 w-3.5" />
          <span>{t('nav.workspace')}</span>
          {runningSwarm > 0 && (
            <span className="inline-flex h-4 min-w-[16px] items-center justify-center rounded-full bg-accent px-1 text-[0.75rem] font-semibold text-on-accent">
              {runningSwarm}
            </span>
          )}
        </button>

        <button
          type="button"
          onClick={() => void toggleTheme()}
          title={isDark ? '切换至 Aurora 浅色主题' : '切换至 Aurora 深色主题'}
          className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-border bg-surface-raised text-text-secondary transition hover:border-accent/40 hover:text-accent"
        >
          {isDark ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
        </button>

        <div className="ml-1 flex items-center gap-1 border-l border-border pl-2">
          <button
            type="button"
            aria-label="最小化"
            onClick={() => void window.inknexus.window.minimize()}
            className="inline-flex h-7 w-7 items-center justify-center rounded-md text-text-secondary transition hover:bg-accent-soft/60 hover:text-text-primary"
          >
            <Minus className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            aria-label={maximized ? '向下还原窗口' : '最大化窗口'}
            title={maximized ? '还原窗口' : '最大化'}
            onClick={async () => setMaximized(await window.inknexus.window.maximize())}
            className="inline-flex h-7 w-7 items-center justify-center rounded-md text-text-secondary transition hover:bg-accent-soft/60 hover:text-text-primary"
          >
            {maximized ? <DoubleSquareRestoreIcon /> : <SingleSquareIcon />}
          </button>
          <button
            type="button"
            aria-label="关闭"
            onClick={() => void window.inknexus.window.close()}
            className="inline-flex h-7 w-7 items-center justify-center rounded-md text-text-secondary transition hover:bg-danger-soft hover:text-danger"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>
    </header>
  )
})
TitleBar.displayName = 'TitleBar'
