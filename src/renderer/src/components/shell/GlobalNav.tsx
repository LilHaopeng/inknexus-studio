import React, { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useShallow } from 'zustand/react/shallow'
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  ExternalLink,
  FolderKanban,
  Github,
  Home,
  MessageSquareText,
  Pencil,
  Plus,
  RefreshCw,
  RotateCw,
  Settings,
  Sparkles,
  Trash2,
  Workflow,
  X
} from 'lucide-react'
import { toast } from 'sonner'
import type { AgentSessionRecord, CreationMode, ProjectSummary, ReviewMode, SubTemplateId } from '@shared/types'
import { computeSessionTitle } from '@shared/session-title'
import { deriveActiveWorksFromSessions } from '@shared/workspace-activity'
import navLogo from '../../assets/brand/nav-logo.png'
import { useStudioStore, type NavPage } from '../../store/useStudioStore'
import { useI18n } from '../../i18n'

interface AgentSessionsBridge {
  list?: () => Promise<AgentSessionRecord[]>
  create?: (params?: {
    title?: string
    mode?: CreationMode
    subTemplate?: SubTemplateId
    targetWordCount?: number
    reviewMode?: ReviewMode
  }) => Promise<AgentSessionRecord>
  rename?: (id: string, title: string) => Promise<AgentSessionRecord>
  duplicate?: (id: string) => Promise<AgentSessionRecord>
  delete?: (id: string) => Promise<void>
}

interface NavItem {
  id: NavPage
  label: string
  icon: React.FC<{ className?: string }>
  badge?: number
}

function getSessionsBridge(): AgentSessionsBridge | undefined {
  return (window.inknexus as unknown as { agentSessions?: AgentSessionsBridge } | undefined)
    ?.agentSessions
}

function normalizeRootKey(root: string): string {
  return (root || '').replace(/[\\/]+$/, '').toLowerCase()
}

function formatSessionTitle(session: AgentSessionRecord, projects?: ProjectSummary[]): string {
  const resolveTitle =
    projects && projects.length > 0
      ? (root: string) => {
          const target = normalizeRootKey(root)
          return projects.find((p) => normalizeRootKey(p.rootPath) === target)?.title ?? ''
        }
      : undefined
  const computed = computeSessionTitle(session, resolveTitle)
  if (computed !== '新创作会话') return computed
  const raw = session.title?.trim()
  if (raw && raw !== '新创作会话' && !/^(sess|session)[_-]/i.test(raw)) return raw
  return '新创作会话'
}

function formatShortTime(ts: number): string {
  if (!ts) return ''
  const d = new Date(ts)
  const now = new Date()
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate()
  if (sameDay) {
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  }
  return `${d.getMonth() + 1}/${d.getDate()}`
}

export const GlobalNav: React.FC = React.memo(() => {
  const {
    page,
    setPage,
    swarmJobs,
    activeWorks,
    activeProject,
    projects,
    appInfo,
    agentSessions,
    activeAgentSessionId,
    setActiveAgentSessionId,
    upsertAgentSession,
    removeAgentSession,
    reviewMode,
    startupAppUpdate,
    startupUpdatableSkills,
    pendingAppUpdate,
    setPendingAppUpdate,
    appUpdateDownloadStatus,
    appUpdateProgress,
    setAppUpdateDownloadState,
    updatingAllSkills,
    setUpdatingAllSkills,
    skillsUpdatedNotice,
    setSkillsUpdatedNotice,
    clearUpdatableSkills,
    setSkillRegistry
  } = useStudioStore(
    useShallow((s) => ({
      page: s.page,
      setPage: s.setPage,
      swarmJobs: s.swarmJobs,
      activeWorks: s.activeWorks,
      activeProject: s.activeProject,
      projects: s.projects,
      appInfo: s.appInfo,
      agentSessions: s.agentSessions,
      activeAgentSessionId: s.activeAgentSessionId,
      setActiveAgentSessionId: s.setActiveAgentSessionId,
      upsertAgentSession: s.upsertAgentSession,
      removeAgentSession: s.removeAgentSession,
      reviewMode: s.reviewMode,
      startupAppUpdate: s.startupAppUpdate,
      startupUpdatableSkills: s.startupUpdatableSkills,
      pendingAppUpdate: s.pendingAppUpdate,
      setPendingAppUpdate: s.setPendingAppUpdate,
      appUpdateDownloadStatus: s.appUpdateDownloadStatus,
      appUpdateProgress: s.appUpdateProgress,
      setAppUpdateDownloadState: s.setAppUpdateDownloadState,
      updatingAllSkills: s.updatingAllSkills,
      setUpdatingAllSkills: s.setUpdatingAllSkills,
      skillsUpdatedNotice: s.skillsUpdatedNotice,
      setSkillsUpdatedNotice: s.setSkillsUpdatedNotice,
      clearUpdatableSkills: s.clearUpdatableSkills,
      setSkillRegistry: s.setSkillRegistry
    }))
  )

  const [manualExpanded, setManualExpanded] = useState<boolean | null>(null)
  const [sidebarWidth, setSidebarWidth] = useState<number>(() => {
    try {
      const saved = Number(localStorage.getItem('inknexus:sidebar-width') || '224')
      return Number.isFinite(saved) && saved >= 180 && saved <= 400 ? saved : 224
    } catch {
      return 224
    }
  })
  const [resizingSidebar, setResizingSidebar] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editingTitle, setEditingTitle] = useState('')
  const [creatingSession, setCreatingSession] = useState(false)
  const [sessionMenu, setSessionMenu] = useState<{
    session: AgentSessionRecord
    x: number
    y: number
  } | null>(null)
  const [deleteTargetSession, setDeleteTargetSession] = useState<AgentSessionRecord | null>(null)
  const [deletingSession, setDeletingSession] = useState(false)
  const editInputRef = useRef<HTMLInputElement>(null)
  const sessionMenuRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (editingId) {
      editInputRef.current?.focus()
      editInputRef.current?.select()
    }
  }, [editingId])

  useEffect(() => {
    if (!sessionMenu) return
    const handlePointerDown = (e: MouseEvent) => {
      if (sessionMenuRef.current?.contains(e.target as Node)) return
      setSessionMenu(null)
    }
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSessionMenu(null)
    }
    const handleBlur = () => setSessionMenu(null)
    window.addEventListener('mousedown', handlePointerDown)
    window.addEventListener('keydown', handleKey)
    window.addEventListener('blur', handleBlur)
    return () => {
      window.removeEventListener('mousedown', handlePointerDown)
      window.removeEventListener('keydown', handleKey)
      window.removeEventListener('blur', handleBlur)
    }
  }, [sessionMenu])

  useEffect(() => {
    if (!deleteTargetSession) return
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !deletingSession) setDeleteTargetSession(null)
    }
    window.addEventListener('keydown', handleKey)
    return () => window.removeEventListener('keydown', handleKey)
  }, [deleteTargetSession, deletingSession])

  const handleStartSidebarResize = (e: React.MouseEvent<HTMLDivElement>) => {
    e.preventDefault()
    const startX = e.clientX
    const startWidth = sidebarWidth
    setResizingSidebar(true)
    const onMove = (ev: MouseEvent) => {
      const next = Math.max(180, Math.min(400, Math.round(startWidth + (ev.clientX - startX))))
      setSidebarWidth(next)
      try {
        localStorage.setItem('inknexus:sidebar-width', String(next))
      } catch {
        // ignore storage errors
      }
    }
    const onUp = () => {
      setResizingSidebar(false)
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
  }

  const { t } = useI18n()
  const compact = manualExpanded !== null ? !manualExpanded : page === 'workbench'
  const unifiedActiveWorkCount = deriveActiveWorksFromSessions(
    agentSessions,
    projects,
    activeWorks
  ).filter((w) => w.stage !== 'idle').length

  const items: NavItem[] = [
    { id: 'home', label: t('nav.projects'), icon: Home },
    { id: 'projects', label: t('nav.works'), icon: FolderKanban },
    { id: 'swarm', label: t('nav.workspace'), icon: Workflow, badge: unifiedActiveWorkCount || undefined },
    { id: 'settings', label: t('nav.settings'), icon: Settings }
  ]

  const handleCreateSession = async () => {
    if (creatingSession) return
    setCreatingSession(true)
    try {
      const bridge = getSessionsBridge()
      if (bridge?.create) {
        const curSel = useStudioStore.getState().agentSelection
        const created = await bridge.create({
          mode: 'long-novel',
          subTemplate: 'long-webnovel',
          targetWordCount: 100000,
          reviewMode,
          ...(curSel?.backendId && curSel?.model ? { selection: curSel } : {})
        })
        upsertAgentSession(created)
        setActiveAgentSessionId(created.id)
        setPage('home')
      } else {
        const localSession: AgentSessionRecord = {
          id: `sess_${Date.now()}`,
          title: '新创作会话',
          projectRoots: [],
          permission: {
            scopeMode: 'selected',
            allowedProjectRoots: [],
            autoGrantedProjectRoots: []
          },
          creationParams: {
            mode: 'long-novel',
            subTemplate: 'long-webnovel',
            targetWordCount: 100000,
            reviewMode
          },
          coordinatorSelection: useStudioStore.getState().agentSelection,
          messages: [],
          members: [],
          boardMessages: [],
          tasks: [],
          telemetry: null,
          createdAt: Date.now(),
          updatedAt: Date.now()
        }
        upsertAgentSession(localSession)
        setActiveAgentSessionId(localSession.id)
        setPage('home')
      }
    } catch (err) {
      toast.error(`新建会话失败：${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setCreatingSession(false)
    }
  }

  const openSessionContextMenu = (e: React.MouseEvent, session: AgentSessionRecord) => {
    e.preventDefault()
    e.stopPropagation()
    const menuWidth = 172
    const menuHeight = 132
    setSessionMenu({
      session,
      x: Math.max(8, Math.min(e.clientX, window.innerWidth - menuWidth - 8)),
      y: Math.max(8, Math.min(e.clientY, window.innerHeight - menuHeight - 8))
    })
  }

  const handleDuplicateSession = async (session: AgentSessionRecord) => {
    try {
      const bridge = getSessionsBridge()
      if (bridge?.duplicate) {
        const cloned = await bridge.duplicate(session.id)
        upsertAgentSession(cloned)
        setActiveAgentSessionId(cloned.id)
        setPage('home')
        toast.success(`已复制对话分支：${formatSessionTitle(cloned, projects)}`)
      } else {
        const baseTitle = formatSessionTitle(session, projects)
        const existingTitles = new Set(agentSessions.map((s) => formatSessionTitle(s, projects)))
        let suffix = 2
        let candidate = `${baseTitle}(${suffix})`
        while (existingTitles.has(candidate)) {
          suffix += 1
          candidate = `${baseTitle}(${suffix})`
        }
        const cloned: AgentSessionRecord = {
          ...(JSON.parse(JSON.stringify(session)) as AgentSessionRecord),
          id: `sess_${Date.now()}`,
          customTitle: candidate,
          title: candidate,
          createdAt: Date.now(),
          updatedAt: Date.now()
        }
        upsertAgentSession(cloned)
        setActiveAgentSessionId(cloned.id)
        setPage('home')
        toast.success(`已复制对话分支：${candidate}`)
      }
    } catch (err) {
      toast.error(`复制对话失败：${err instanceof Error ? err.message : String(err)}`)
    }
  }

  const handleStartRename = (session: AgentSessionRecord) => {
    setEditingId(session.id)
    setEditingTitle(formatSessionTitle(session, projects))
  }

  const handleCommitRename = async (session: AgentSessionRecord) => {
    const trimmed = editingTitle.trim()
    setEditingId(null)
    if (!trimmed || trimmed === formatSessionTitle(session, projects)) return
    try {
      const bridge = getSessionsBridge()
      if (bridge?.rename) {
        const updated = await bridge.rename(session.id, trimmed)
        upsertAgentSession(updated)
      } else {
        upsertAgentSession({
          ...session,
          customTitle: trimmed,
          title: trimmed,
          updatedAt: Date.now()
        })
      }
    } catch (err) {
      toast.error(`重命名失败：${err instanceof Error ? err.message : String(err)}`)
    }
  }

  const handleConfirmDeleteSession = async () => {
    if (!deleteTargetSession || deletingSession) return
    setDeletingSession(true)
    try {
      const bridge = getSessionsBridge()
      if (bridge?.delete) {
        await bridge.delete(deleteTargetSession.id)
      }
      removeAgentSession(deleteTargetSession.id)
      setDeleteTargetSession(null)
    } catch (err) {
      toast.error(`删除会话失败：${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setDeletingSession(false)
    }
  }

  const hasAppUpdateAvailable = Boolean(startupAppUpdate?.hasUpdate)
  const hasAppReady = Boolean(pendingAppUpdate) || appUpdateDownloadStatus === 'ready'
  const isAppDownloading = appUpdateDownloadStatus === 'downloading'
  const hasSkillUpdates = startupUpdatableSkills.length > 0
  const showSidebarUpdateCard =
    hasAppUpdateAvailable || hasAppReady || isAppDownloading || hasSkillUpdates || Boolean(skillsUpdatedNotice)

  const handleDownloadAppFromSidebar = async () => {
    if (!startupAppUpdate?.downloadUrl || !startupAppUpdate?.assetName) {
      setPage('settings')
      return
    }
    setAppUpdateDownloadState('downloading', { percent: 5, label: '正在连接下载新版本...' })
    try {
      const pending = await window.inknexus.updater.downloadUpdate({
        version: startupAppUpdate.latestVersion,
        downloadUrl: startupAppUpdate.downloadUrl,
        assetName: startupAppUpdate.assetName
      })
      setPendingAppUpdate(pending)
      toast.success(`v${pending.version} 已下载完成，可点击重启安装，或下次打开时自动安装`)
    } catch (err) {
      setAppUpdateDownloadState('error', null)
      toast.error(`下载更新失败：${err instanceof Error ? err.message : String(err)}`)
    }
  }

  const handleRestartToInstall = async () => {
    try {
      const launched = await window.inknexus.updater.installPendingAndRelaunch()
      if (!launched) {
        toast.error('未找到已下载的安装包，请前往设置页重新下载')
      }
    } catch (err) {
      toast.error(`重启安装失败：${err instanceof Error ? err.message : String(err)}`)
    }
  }

  const handleOneClickUpdateSkills = async () => {
    if (updatingAllSkills) return
    setUpdatingAllSkills(true)
    try {
      const candidateIds = startupUpdatableSkills.map((s) => s.id)
      const res = await window.inknexus.skills.pullAllUpdates(candidateIds)
      setSkillRegistry(res.registry)
      clearUpdatableSkills()
      if (res.updatedIds.length > 0) {
        setSkillsUpdatedNotice(`已更新 ${res.updatedIds.length} 项 Skill（已有对话重启生效）`)
        toast.success(`已一键更新 ${res.updatedIds.length} 个 Skill（已有对话维持旧版，重启应用或新建会话生效）`)
      } else if (res.failed.length > 0) {
        toast.error(`更新失败：${res.failed[0].error}`)
      }
    } catch (err) {
      toast.error(`Skill 一键更新失败：${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setUpdatingAllSkills(false)
    }
  }

  return (
    <aside
      data-testid="global-nav-aside"
      style={compact ? { width: 60 } : { width: sidebarWidth }}
      className={`relative z-20 flex shrink-0 flex-col border-r border-border/70 bg-surface/80 backdrop-blur-md ${
        resizingSidebar ? '' : 'transition-[width] duration-200'
      }`}
    >
      {/* Brand Header */}
      <div className="flex h-14 shrink-0 items-center justify-between px-3">
        <button
          type="button"
          onClick={() => setPage('home')}
          className="flex items-center gap-2.5 text-left"
        >
          <span className="flex h-8 w-8 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-accent/25 bg-[#f7f4ff] shadow-xs">
            <img src={navLogo} alt="墨枢 Logo" className="h-full w-full object-cover" />
          </span>
          {!compact && (
            <div className="leading-tight">
              <div className="text-sm font-semibold tracking-tight text-text-primary">墨枢</div>
              <div className="text-[0.75rem] text-text-muted">InkNexus Studio</div>
            </div>
          )}
        </button>
        {!compact && (
          <button
            type="button"
            title="折叠导航"
            onClick={() => setManualExpanded(false)}
            className="rounded-md p-1 text-text-muted hover:bg-accent-soft/60 hover:text-text-primary"
          >
            <ChevronLeft className="h-4 w-4" />
          </button>
        )}
      </div>

      {compact && (
        <button
          type="button"
          title="展开导航"
          onClick={() => setManualExpanded(true)}
          className="mx-auto mb-2 flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-text-muted hover:bg-accent-soft/60 hover:text-text-primary"
        >
          <ChevronRight className="h-3.5 w-3.5" />
        </button>
      )}

      {/* Top 5 Navigation Buttons */}
      <nav className="shrink-0 space-y-1 px-2 py-2">
        {items.map((item) => {
          const Icon = item.icon
          const isActive = page === item.id || (item.id === 'projects' && page === 'workbench')
          return (
            <button
              key={item.id}
              type="button"
              title={compact ? item.label : undefined}
              onClick={() => {
                if (item.id === 'projects' && activeProject && page !== 'projects' && page !== 'workbench') {
                  setPage('projects')
                } else {
                  setPage(item.id)
                }
              }}
              className={`group relative flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-sm font-medium transition-all duration-150 ${
                isActive
                  ? 'bg-accent-soft text-accent shadow-sm'
                  : 'text-text-secondary hover:bg-surface-raised/70 hover:text-text-primary'
              }`}
            >
              {isActive && <span className="absolute left-0 top-2 bottom-2 w-1 rounded-r-full bg-accent" />}
              <Icon className="h-4 w-4 shrink-0" />
              {!compact && <span className="truncate">{item.label}</span>}
              {item.badge !== undefined && (
                <span
                  className={`${
                    compact
                      ? 'absolute right-1 top-1 h-4 min-w-[16px] text-[0.75rem]'
                      : 'ml-auto px-1.5 py-0.5 text-xs'
                  } inline-flex items-center justify-center rounded-full bg-accent font-semibold text-on-accent`}
                >
                  {item.badge}
                </span>
              )}
            </button>
          )
        })}
      </nav>

      {/* Scrollable Chat / Creation Session History */}
      <div className="flex min-h-0 flex-1 flex-col border-t border-border/60 pt-2">
        {compact ? (
          <div className="flex flex-1 flex-col items-center gap-1.5 overflow-y-auto px-1.5 pb-2">
            <button
              type="button"
              disabled={creatingSession}
              title="新建创作会话"
              onClick={() => void handleCreateSession()}
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-accent/35 bg-accent-soft/70 text-accent transition hover:bg-accent hover:text-on-accent"
            >
              <Plus className="h-4 w-4" />
            </button>
            {agentSessions.slice(0, 8).map((sess) => {
              const title = formatSessionTitle(sess, projects)
              const isSelected = page === 'home' && activeAgentSessionId === sess.id
              const isRunning = sess.members.some((m) => m.state === 'working')
              return (
                <button
                  key={sess.id}
                  type="button"
                  title={`${title}${isRunning ? '（创作组协作中）' : ''}（右键更多操作）`}
                  onClick={() => {
                    setActiveAgentSessionId(sess.id)
                    setPage('home')
                  }}
                  onContextMenu={(e) => openSessionContextMenu(e, sess)}
                  className={`relative flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border text-xs transition ${
                    isRunning
                      ? 'active-work-card text-accent'
                      : isSelected
                        ? 'border-accent/45 bg-accent-soft text-accent'
                        : 'border-transparent text-text-muted hover:bg-surface-raised hover:text-text-primary'
                  }`}
                >
                  <MessageSquareText className="h-3.5 w-3.5" />
                  {isRunning && (
                    <span className="absolute right-1 top-1 h-1.5 w-1.5 animate-pulse rounded-full bg-accent" />
                  )}
                </button>
              )
            })}
          </div>
        ) : (
          <>
            <div className="flex shrink-0 items-center justify-between px-3 pb-1.5">
              <span className="text-xs font-semibold tracking-wide text-text-muted">创作记录</span>
              <button
                type="button"
                disabled={creatingSession}
                onClick={() => void handleCreateSession()}
                className="inline-flex items-center gap-1 rounded-lg border border-accent/30 bg-accent-soft/70 px-2 py-0.5 text-xs font-medium text-accent transition hover:bg-accent hover:text-on-accent disabled:opacity-50"
              >
                <Plus className="h-3 w-3" />
                新建
              </button>
            </div>

            <div className="flex-1 space-y-1 overflow-y-auto px-2 pb-2">
              {agentSessions.length === 0 ? (
                <div className="rounded-xl border border-dashed border-border/70 px-2.5 py-4 text-center text-xs text-text-muted">
                  暂无历史会话，点击「+ 新建」开始创作
                </div>
              ) : (
                agentSessions.map((sess) => {
                  const displayTitle = formatSessionTitle(sess, projects)
                  const isSelected = page === 'home' && activeAgentSessionId === sess.id
                  const isRunning = sess.members.some((m) => m.state === 'working')
                  const isEditing = editingId === sess.id
                  const workCount = sess.projectRoots.length

                  return (
                    <div
                      key={sess.id}
                      data-testid={`session-row-${sess.id}`}
                      onClick={() => {
                        if (isEditing) return
                        setActiveAgentSessionId(sess.id)
                        setPage('home')
                      }}
                      onContextMenu={(e) => openSessionContextMenu(e, sess)}
                      className={`group relative flex cursor-pointer flex-col rounded-xl border px-2.5 py-2 transition-all ${
                        isRunning
                          ? 'active-work-card'
                          : isSelected
                            ? 'border-accent/45 bg-accent-soft/70 shadow-xs'
                            : 'border-transparent hover:border-border/70 hover:bg-surface-raised/80'
                      }`}
                    >
                      {isEditing ? (
                        <div
                          className="flex items-center gap-1"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <input
                            ref={editInputRef}
                            type="text"
                            value={editingTitle}
                            onChange={(e) => setEditingTitle(e.target.value)}
                            onBlur={() => void handleCommitRename(sess)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                e.preventDefault()
                                void handleCommitRename(sess)
                              } else if (e.key === 'Escape') {
                                setEditingId(null)
                              }
                            }}
                            className="min-w-0 flex-1 rounded-md border border-accent bg-surface px-1.5 py-0.5 text-xs text-text-primary outline-none"
                          />
                          <button
                            type="button"
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={() => void handleCommitRename(sess)}
                            className="rounded p-0.5 text-accent hover:bg-accent-soft"
                            title="保存"
                          >
                            <Check className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={() => setEditingId(null)}
                            className="rounded p-0.5 text-text-muted hover:text-text-primary"
                            title="取消"
                          >
                            <X className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      ) : (
                        <>
                          <div className="flex items-center gap-1.5">
                            {isRunning ? (
                              <Sparkles className="h-3 w-3 shrink-0 animate-pulse text-accent" />
                            ) : (
                              <MessageSquareText
                                className={`h-3 w-3 shrink-0 ${
                                  isSelected ? 'text-accent' : 'text-text-muted'
                                }`}
                              />
                            )}
                            <span
                              className={`min-w-0 flex-1 truncate text-xs font-medium ${
                                isSelected || isRunning ? 'text-text-primary' : 'text-text-secondary'
                              }`}
                              title={`${displayTitle}（右键复制、重命名或删除）`}
                            >
                              {displayTitle}
                            </span>
                          </div>

                          <div className="mt-1 flex items-center justify-between text-[0.75rem] text-text-muted">
                            <span className="flex items-center gap-1.5">
                              <span>{formatShortTime(sess.updatedAt || sess.createdAt)}</span>
                              {workCount > 0 && (
                                <span className="rounded bg-surface/90 px-1 py-0.5 text-[0.72rem] text-text-secondary">
                                  {workCount} 部作品
                                </span>
                              )}
                            </span>
                            {isRunning && (
                              <span className="font-medium text-accent">协作中</span>
                            )}
                          </div>
                        </>
                      )}
                    </div>
                  )
                })
              )}
            </div>
          </>
        )}
      </div>

      {/* On-Demand Update Card (Software & Skills) */}
      {showSidebarUpdateCard && (
        <div className="shrink-0 border-t border-border/60 p-2">
          {compact ? (
            <button
              type="button"
              data-testid="sidebar-update-compact-btn"
              title="发现软件或 Skill 更新，点击展开查看"
              onClick={() => setManualExpanded(true)}
              className="relative mx-auto flex h-9 w-9 items-center justify-center rounded-xl border border-accent/40 bg-accent-soft/80 text-accent shadow-xs hover:bg-accent hover:text-on-accent"
            >
              <Download className="h-4 w-4" />
              <span className="absolute top-1 right-1 h-2 w-2 animate-pulse rounded-full bg-accent" />
            </button>
          ) : (
            <div
              data-testid="sidebar-update-card"
              className="space-y-2 rounded-xl border border-accent/35 bg-accent-soft/35 p-2.5 text-xs shadow-xs"
            >
              {(hasAppUpdateAvailable || hasAppReady || isAppDownloading) && (
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-1 font-semibold text-text-primary">
                    <span className="inline-flex items-center gap-1 text-accent">
                      <Download className="h-3.5 w-3.5 shrink-0" />
                      {hasAppReady
                        ? `v${pendingAppUpdate?.version || startupAppUpdate?.latestVersion} 已就绪`
                        : isAppDownloading
                          ? `下载中 ${appUpdateProgress?.percent ?? 0}%`
                          : `新版本 v${startupAppUpdate?.latestVersion}`}
                    </span>
                  </div>

                  {hasAppReady ? (
                    <>
                      <button
                        type="button"
                        data-testid="sidebar-app-restart-btn"
                        onClick={() => void handleRestartToInstall()}
                        className="flex w-full items-center justify-center gap-1 rounded-lg bg-gradient-to-r from-[#7855DA] to-[#684BD2] px-2.5 py-1.5 text-xs font-semibold text-white shadow-xs hover:opacity-95"
                      >
                        <RotateCw className="h-3 w-3" />
                        <span>点击重启并安装</span>
                      </button>
                      <div className="text-[0.75rem] leading-tight text-text-muted">
                        若暂不重启，将在下次打开时自动安装
                      </div>
                    </>
                  ) : isAppDownloading ? (
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-surface">
                      <div
                        className="h-full rounded-full bg-accent transition-all duration-200"
                        style={{ width: `${Math.max(6, appUpdateProgress?.percent ?? 10)}%` }}
                      />
                    </div>
                  ) : (
                    <button
                      type="button"
                      data-testid="sidebar-app-update-btn"
                      onClick={() => void handleDownloadAppFromSidebar()}
                      className="flex w-full items-center justify-center gap-1 rounded-lg bg-accent px-2.5 py-1.5 text-xs font-semibold text-on-accent hover:bg-accent-hover"
                    >
                      <Download className="h-3 w-3" />
                      <span>立即下载更新</span>
                    </button>
                  )}
                </div>
              )}

              {(hasSkillUpdates || skillsUpdatedNotice) &&
                (hasAppUpdateAvailable || hasAppReady || isAppDownloading) && (
                  <div className="border-t border-accent/20 pt-1.5" />
                )}

              {hasSkillUpdates ? (
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-1 text-xs font-medium text-text-primary">
                    <span className="inline-flex items-center gap-1">
                      <RefreshCw className="h-3 w-3 shrink-0 text-accent" />
                      <span>{startupUpdatableSkills.length} 个 Skill 可更新</span>
                    </span>
                  </div>
                  <button
                    type="button"
                    data-testid="sidebar-skill-update-btn"
                    disabled={updatingAllSkills}
                    onClick={() => void handleOneClickUpdateSkills()}
                    className="flex w-full items-center justify-center gap-1 rounded-lg border border-accent/45 bg-surface-raised px-2.5 py-1 text-xs font-semibold text-accent transition hover:bg-accent hover:text-on-accent disabled:opacity-50"
                  >
                    <RefreshCw className={`h-3 w-3 ${updatingAllSkills ? 'animate-spin' : ''}`} />
                    <span>{updatingAllSkills ? '正在更新...' : '一键更新 Skill'}</span>
                  </button>
                </div>
              ) : skillsUpdatedNotice ? (
                <div className="flex items-start justify-between gap-1 rounded-lg bg-success-soft/80 px-2 py-1 text-[0.75rem] text-success">
                  <span className="leading-snug">{skillsUpdatedNotice}</span>
                  <button
                    type="button"
                    aria-label="关闭 Skill 更新提醒"
                    onClick={() => setSkillsUpdatedNotice(null)}
                    className="shrink-0 p-0.5 hover:opacity-75"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
              ) : null}
            </div>
          )}
        </div>
      )}

      {/* Bottom InkNexus & @LilHaopeng GitHub Link */}
      <div className="shrink-0 border-t border-border/60 p-2.5">
        {compact ? (
          <button
            type="button"
            title={`InkNexus ${appInfo.version} · ${appInfo.author} (GitHub)`}
            onClick={() =>
              void window.inknexus.app.openExternal(appInfo.authorUrl || 'https://github.com/LilHaopeng')
            }
            className="mx-auto flex h-8 w-8 items-center justify-center rounded-lg text-text-secondary transition hover:bg-accent-soft hover:text-accent"
          >
            <Github className="h-4 w-4" />
          </button>
        ) : (
          <div className="rounded-xl border border-border/70 bg-surface-raised/65 px-2.5 py-2 text-xs">
            <div className="flex items-center justify-between text-text-secondary">
              <span className="font-semibold text-text-primary">InkNexus {appInfo.version}</span>
            </div>
            <button
              type="button"
              onClick={() =>
                void window.inknexus.app.openExternal(appInfo.authorUrl || 'https://github.com/LilHaopeng')
              }
              className="mt-1 inline-flex items-center gap-1 text-text-muted transition hover:text-accent hover:underline"
            >
              <Github className="h-3 w-3" />
              <span>{appInfo.author}</span>
              <ExternalLink className="h-2.5 w-2.5" />
            </button>
          </div>
        )}
      </div>

      {/* Left Sidebar Horizontal Resize Handle */}
      {!compact && (
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="调整左侧栏宽度"
          data-testid="sidebar-resize-handle"
          onMouseDown={handleStartSidebarResize}
          className={`no-drag absolute top-0 right-0 z-30 h-full w-1.5 cursor-col-resize transition ${
            resizingSidebar ? 'bg-accent/55' : 'bg-transparent hover:bg-accent/35'
          }`}
        />
      )}

      {/* Right-Click Context Menu for Session Rows */}
      {sessionMenu &&
        createPortal(
          <div
            ref={sessionMenuRef}
            data-testid="session-context-menu"
            role="menu"
            style={{ top: sessionMenu.y, left: sessionMenu.x }}
            onClick={(e) => e.stopPropagation()}
            className="no-drag fixed z-[95] min-w-[168px] rounded-xl border border-border bg-surface-raised p-1.5 text-xs shadow-2xl backdrop-blur-md"
          >
            <button
              type="button"
              data-testid="session-menu-duplicate"
              onClick={() => {
                const target = sessionMenu.session
                setSessionMenu(null)
                void handleDuplicateSession(target)
              }}
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left font-medium text-text-primary transition hover:bg-accent-soft hover:text-accent"
            >
              <Copy className="h-3.5 w-3.5 text-accent" />
              <span>复制对话</span>
            </button>
            <button
              type="button"
              data-testid="session-menu-rename"
              onClick={() => {
                const target = sessionMenu.session
                setSessionMenu(null)
                handleStartRename(target)
              }}
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left font-medium text-text-primary transition hover:bg-accent-soft hover:text-accent"
            >
              <Pencil className="h-3.5 w-3.5 text-text-secondary" />
              <span>重命名</span>
            </button>
            <div className="my-1 border-t border-border/60" />
            <button
              type="button"
              data-testid="session-menu-delete"
              onClick={() => {
                const target = sessionMenu.session
                setSessionMenu(null)
                setDeleteTargetSession(target)
              }}
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left font-medium text-danger transition hover:bg-danger-soft"
            >
              <Trash2 className="h-3.5 w-3.5" />
              <span>删除对话</span>
            </button>
          </div>,
          document.body
        )}

      {/* Confirm Delete Session Modal */}
      {deleteTargetSession &&
        createPortal(
          <div
            onClick={() => !deletingSession && setDeleteTargetSession(null)}
            className="no-drag fixed inset-0 z-[95] flex items-center justify-center bg-black/45 p-4 backdrop-blur-xs"
          >
            <div
              data-testid="delete-session-confirm-modal"
              role="dialog"
              aria-label="确认删除对话"
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-sm rounded-2xl border border-border bg-surface-raised p-5 text-text-primary shadow-2xl"
            >
              <h3 className="text-sm font-bold text-text-primary">确认删除对话？</h3>
              <p className="mt-2 text-xs leading-relaxed text-text-secondary">
                将删除会话「
                <span className="font-semibold text-text-primary">
                  {formatSessionTitle(deleteTargetSession, projects)}
                </span>
                」的对话记录与协作面板历史；本地硬盘中已创作的小说工程文件不会被删除。
              </p>
              <div className="mt-4 flex items-center justify-end gap-2">
                <button
                  type="button"
                  disabled={deletingSession}
                  onClick={() => setDeleteTargetSession(null)}
                  className="rounded-xl border border-border px-4 py-1.5 text-xs text-text-secondary hover:bg-surface disabled:opacity-50"
                >
                  取消
                </button>
                <button
                  type="button"
                  data-testid="confirm-delete-session-btn"
                  disabled={deletingSession}
                  onClick={() => void handleConfirmDeleteSession()}
                  className="rounded-xl bg-danger px-4 py-1.5 text-xs font-semibold text-white shadow-xs hover:opacity-95 disabled:opacity-50"
                >
                  {deletingSession ? '删除中...' : '确认删除'}
                </button>
              </div>
            </div>
          </div>,
          document.body
        )}
    </aside>
  )
})
GlobalNav.displayName = 'GlobalNav'
