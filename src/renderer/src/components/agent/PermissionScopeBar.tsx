import React, { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Check, ChevronDown, ChevronUp, FolderLock, Globe2, ShieldAlert, ShieldCheck, Sparkles } from 'lucide-react'
import type { ProjectSummary, SessionPermissionPolicy } from '@shared/types'

interface PermissionScopeBarProps {
  policy: SessionPermissionPolicy
  projects: ProjectSummary[]
  onChangePolicy: (next: SessionPermissionPolicy) => Promise<void> | void
  disabled?: boolean
}

function normRoot(p: string): string {
  return p.replace(/\\/g, '/').toLowerCase()
}

export const PermissionScopeBar: React.FC<PermissionScopeBarProps> = ({
  policy,
  projects,
  onChangePolicy,
  disabled = false
}) => {
  const [open, setOpen] = useState(false)
  const [search, setSearch] = useState('')
  const [coords, setCoords] = useState<{ top: number; left: number; placeAbove: boolean }>({
    top: 0,
    left: 0,
    placeAbove: true
  })
  const triggerRef = useRef<HTMLButtonElement>(null)
  const popoverRef = useRef<HTMLDivElement>(null)

  const autoSet = useMemo(
    () => new Set((policy.autoGrantedProjectRoots ?? []).map(normRoot)),
    [policy.autoGrantedProjectRoots]
  )
  const allowedSet = useMemo(
    () => new Set([...(policy.allowedProjectRoots ?? []), ...(policy.autoGrantedProjectRoots ?? [])].map(normRoot)),
    [policy.allowedProjectRoots, policy.autoGrantedProjectRoots]
  )

  const authorizedProjects = useMemo(() => {
    const matched = projects.filter((p) => allowedSet.has(normRoot(p.rootPath)))
    const knownRoots = new Set(matched.map((p) => normRoot(p.rootPath)))
    const extras = [...(policy.autoGrantedProjectRoots ?? []), ...(policy.allowedProjectRoots ?? [])]
      .filter((r) => !knownRoots.has(normRoot(r)))
      .map((r) => ({
        rootPath: r,
        title: r.replace(/\\/g, '/').split('/').pop() || r,
        isAuto: autoSet.has(normRoot(r))
      }))
    return [
      ...matched.map((p) => ({
        rootPath: p.rootPath,
        title: p.title,
        isAuto: autoSet.has(normRoot(p.rootPath))
      })),
      ...extras
    ]
  }, [projects, allowedSet, autoSet, policy.allowedProjectRoots, policy.autoGrantedProjectRoots])

  const filteredProjects = useMemo(() => {
    const q = search.trim().toLowerCase()
    if (!q) return projects
    return projects.filter(
      (p) => p.title.toLowerCase().includes(q) || p.rootPath.toLowerCase().includes(q)
    )
  }, [projects, search])

  const updatePosition = () => {
    const btn = triggerRef.current
    if (!btn) return
    const rect = btn.getBoundingClientRect()
    const cardWidth = 340
    const estimatedHeight = policy.scopeMode === 'selected' ? 350 : 210
    const placeAbove = rect.top >= estimatedHeight + 16 || window.innerHeight - rect.bottom < estimatedHeight + 24
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - cardWidth - 8))
    const top = placeAbove ? Math.max(8, rect.top - 8) : Math.min(window.innerHeight - 16, rect.bottom + 8)
    setCoords({ top, left, placeAbove })
  }

  useEffect(() => {
    if (!open) return
    updatePosition()
    const onOutside = (e: MouseEvent) => {
      const target = e.target as Node
      if (popoverRef.current?.contains(target) || triggerRef.current?.contains(target)) return
      setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    const onReflow = () => updatePosition()
    document.addEventListener('mousedown', onOutside)
    document.addEventListener('keydown', onKey)
    window.addEventListener('resize', onReflow)
    window.addEventListener('scroll', onReflow, true)
    return () => {
      document.removeEventListener('mousedown', onOutside)
      document.removeEventListener('keydown', onKey)
      window.removeEventListener('resize', onReflow)
      window.removeEventListener('scroll', onReflow, true)
    }
  }, [open, policy.scopeMode, projects.length])

  const handleToggleScopeMode = (scopeMode: 'selected' | 'all-works') => {
    if (disabled || policy.scopeMode === scopeMode) return
    void onChangePolicy({
      ...policy,
      scopeMode
    })
  }

  const handleToggleProject = (rootPath: string) => {
    if (disabled) return
    const key = normRoot(rootPath)
    const isCurrentlyAllowed = allowedSet.has(key)
    const nextAllowed = isCurrentlyAllowed
      ? (policy.allowedProjectRoots ?? []).filter((r) => normRoot(r) !== key)
      : [...(policy.allowedProjectRoots ?? []), rootPath]
    const nextAuto = isCurrentlyAllowed
      ? (policy.autoGrantedProjectRoots ?? []).filter((r) => normRoot(r) !== key)
      : policy.autoGrantedProjectRoots ?? []

    void onChangePolicy({
      ...policy,
      scopeMode: 'selected',
      allowedProjectRoots: nextAllowed,
      autoGrantedProjectRoots: nextAuto
    })
  }

  const triggerLabel =
    policy.scopeMode === 'all-works'
      ? `所有作品 (${projects.length})`
      : authorizedProjects.length > 0
        ? `仅指定 (${authorizedProjects.length})`
        : '仅指定作品'

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        data-testid="permission-menu-trigger"
        title="设置作品读写授权范围（仅限于安全作品库 Contents/ 内）"
        onClick={() => setOpen((v) => !v)}
        className={`inline-flex h-8 items-center gap-1.5 rounded-xl border px-2.5 text-xs font-medium transition disabled:opacity-50 ${
          policy.scopeMode === 'all-works'
            ? 'border-accent/45 bg-accent-soft/65 text-accent'
            : 'border-border/85 bg-surface text-text-secondary hover:border-accent/50 hover:bg-surface-raised hover:text-text-primary'
        }`}
      >
        {policy.scopeMode === 'all-works' ? (
          <Globe2 className="h-3.5 w-3.5 shrink-0 text-accent" />
        ) : (
          <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-success" />
        )}
        <span className="max-w-[140px] truncate">{triggerLabel}</span>
        {open ? (
          <ChevronDown className="h-3.5 w-3.5 shrink-0 text-text-muted" />
        ) : (
          <ChevronUp className="h-3.5 w-3.5 shrink-0 text-text-muted" />
        )}
      </button>

      {open &&
        createPortal(
          <div
            ref={popoverRef}
            data-testid="permission-menu-popover"
            role="dialog"
            aria-label="工作区授权范围"
            style={{
              position: 'fixed',
              left: coords.left,
              top: coords.top,
              transform: coords.placeAbove ? 'translateY(-100%)' : 'translateY(0)',
              width: 340
            }}
            className="no-drag z-[90] rounded-2xl border border-border bg-surface-raised p-2 text-xs text-text-primary shadow-2xl"
          >
            <div className="px-2.5 py-1.5 text-xs font-medium text-text-muted">
              作品库访问权限（安全沙箱隔离）
            </div>

            <div className="space-y-1">
              <button
                type="button"
                data-testid="perm-opt-selected"
                onClick={() => handleToggleScopeMode('selected')}
                className={`flex w-full items-start gap-2.5 rounded-xl px-2.5 py-2 text-left transition ${
                  policy.scopeMode === 'selected'
                    ? 'bg-accent-soft/55 text-text-primary'
                    : 'hover:bg-surface text-text-secondary'
                }`}
              >
                <FolderLock className="mt-0.5 h-4 w-4 shrink-0 text-accent" />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <span className="font-semibold text-text-primary">仅指定作品</span>
                    <span className="rounded-full bg-surface px-1.5 py-0.5 text-[0.7rem] text-text-muted border border-border/70">
                      默认
                    </span>
                  </div>
                  <div className="mt-0.5 text-[0.75rem] leading-snug text-text-muted">
                    新创作首部作品自动授权，跨读旧作品前需经你确认。
                  </div>
                </div>
                {policy.scopeMode === 'selected' && <Check className="mt-0.5 h-4 w-4 shrink-0 text-accent" />}
              </button>

              <button
                type="button"
                data-testid="perm-opt-all-works"
                onClick={() => handleToggleScopeMode('all-works')}
                className={`flex w-full items-start gap-2.5 rounded-xl px-2.5 py-2 text-left transition ${
                  policy.scopeMode === 'all-works'
                    ? 'bg-accent-soft/55 text-text-primary'
                    : 'hover:bg-surface text-text-secondary'
                }`}
              >
                <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-500" />
                <div className="min-w-0 flex-1">
                  <div className="font-semibold text-text-primary">所有作品</div>
                  <div className="mt-0.5 text-[0.75rem] leading-snug text-text-muted">
                    允许主控与创作组直接读写安全作品库 Contents/ 内全部 {projects.length} 部作品。
                  </div>
                </div>
                {policy.scopeMode === 'all-works' && <Check className="mt-0.5 h-4 w-4 shrink-0 text-accent" />}
              </button>
            </div>

            {policy.scopeMode === 'selected' && (
              <div className="mt-2 border-t border-border/75 pt-2 px-1">
                <div className="mb-1.5 flex items-center justify-between px-1.5 text-[0.75rem]">
                  <span className="font-semibold text-text-secondary">已授权作品 ({authorizedProjects.length})</span>
                  <span className="text-text-muted">点选快速增减</span>
                </div>

                {projects.length > 4 && (
                  <input
                    type="text"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="搜索作品名称..."
                    className="mb-1.5 w-full rounded-lg border border-border bg-surface px-2.5 py-1 text-xs text-text-primary outline-none focus:border-accent"
                  />
                )}

                <div className="max-h-44 space-y-1 overflow-y-auto pr-0.5">
                  {filteredProjects.length === 0 ? (
                    <div className="rounded-xl border border-dashed border-border p-3 text-center text-[0.75rem] text-text-muted">
                      暂无已有作品，首创时将自动授予权限
                    </div>
                  ) : (
                    filteredProjects.map((p) => {
                      const key = normRoot(p.rootPath)
                      const checked = allowedSet.has(key)
                      const isAuto = autoSet.has(key)
                      return (
                        <button
                          key={p.id}
                          type="button"
                          onClick={() => handleToggleProject(p.rootPath)}
                          className={`flex w-full items-center justify-between gap-2 rounded-xl border px-2.5 py-1.5 text-left text-xs transition ${
                            checked
                              ? 'border-accent/45 bg-accent-soft/55 text-text-primary'
                              : 'border-transparent bg-surface text-text-secondary hover:border-border'
                          }`}
                        >
                          <div className="flex min-w-0 items-center gap-2">
                            <span
                              className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border ${
                                checked
                                  ? 'border-accent bg-accent text-on-accent'
                                  : 'border-border bg-surface-raised'
                              }`}
                            >
                              {checked && <Check className="h-3 w-3" />}
                            </span>
                            <div className="min-w-0">
                              <div className="truncate font-medium text-text-primary">{p.title}</div>
                              <div className="text-[0.72rem] text-text-muted">
                                {p.chapterCount} 篇 · {(p.wordCount / 10000).toFixed(1)} 万字
                              </div>
                            </div>
                          </div>
                          {isAuto && (
                            <span className="inline-flex shrink-0 items-center gap-0.5 rounded-full bg-accent-soft px-1.5 py-0.5 text-[0.7rem] font-semibold text-accent">
                              <Sparkles className="h-2.5 w-2.5" />
                              首创
                            </span>
                          )}
                        </button>
                      )
                    })
                  )}
                </div>
              </div>
            )}
          </div>,
          document.body
        )}
    </>
  )
}
