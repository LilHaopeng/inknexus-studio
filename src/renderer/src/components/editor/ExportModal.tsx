import React, { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { toast } from 'sonner'
import {
  Archive,
  BookOpen,
  Check,
  Download,
  FileText,
  FolderOpen,
  Globe2,
  Loader2,
  X
} from 'lucide-react'
import type {
  CreationMode,
  ExportFormat,
  ExportScope,
  ProjectExportAvailability,
  ProjectSummary
} from '@shared/types'
import { useStudioStore } from '../../store/useStudioStore'

interface ExportModalProps {
  open?: boolean
  isOpen?: boolean
  project?: ProjectSummary | null
  projectRoot?: string
  projectTitle?: string
  mode?: CreationMode
  onClose: () => void
}

const SCOPE_ITEMS: Array<{
  id: ExportScope
  title: string
  subtitle: string
  emptyLabel: string
  icon: React.FC<{ className?: string }>
}> = [
  {
    id: 'full',
    title: '全部正文',
    subtitle: '合并或整编正文卷章为出版级成稿',
    emptyLabel: '暂无正文数据',
    icon: BookOpen
  },
  {
    id: 'world',
    title: '世界观设定集',
    subtitle: '导出世界规则、势力地图与角色设定档案',
    emptyLabel: '暂无世界观数据',
    icon: Globe2
  },
  {
    id: 'outline',
    title: '故事大纲合集',
    subtitle: '导出 Story DNA、故事弧与分章细纲',
    emptyLabel: '暂无大纲数据',
    icon: FileText
  },
  {
    id: 'project-zip',
    title: '完整作品打包 (.zip)',
    subtitle: '包含全部目录文件、设定与批注备份，便于迁移归档',
    emptyLabel: '',
    icon: Archive
  }
]

const FORMAT_ITEMS: Array<{ id: Exclude<ExportFormat, 'zip'>; label: string; desc: string }> = [
  { id: 'docx', label: 'Docx (.docx)', desc: '排版精装 Word 文档' },
  { id: 'pdf', label: 'PDF (.pdf)', desc: 'A4 书稿印刷版式' },
  { id: 'txt', label: 'TXT (.txt)', desc: '纯净 UTF-8 纯文本' }
]

export const ExportModal: React.FC<ExportModalProps> = ({
  open,
  isOpen,
  project,
  projectRoot,
  projectTitle,
  mode,
  onClose
}) => {
  const activeProject = useStudioStore((s) => s.activeProject)
  const visible = Boolean(isOpen ?? open)
  const targetRoot = projectRoot ?? project?.rootPath ?? activeProject?.rootPath ?? ''
  const targetTitle = projectTitle ?? project?.title ?? activeProject?.title ?? '未命名作品'
  const targetMode = mode ?? project?.mode ?? activeProject?.mode ?? 'long-novel'

  const [availability, setAvailability] = useState<ProjectExportAvailability | null>(null)
  const [loadingAvail, setLoadingAvail] = useState(false)
  const [scope, setScope] = useState<ExportScope>('full')
  const [format, setFormat] = useState<Exclude<ExportFormat, 'zip'>>('docx')
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<{
    ok: boolean
    outputPath?: string
    outputDir: string
    message: string
  } | null>(null)

  useEffect(() => {
    if (!visible) return
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [visible, onClose])

  useEffect(() => {
    if (!visible || !targetRoot) return
    let cancelled = false
    setResult(null)
    setLoadingAvail(true)

    void window.inknexus.projects
      .exportAvailability(targetRoot)
      .then((avail: ProjectExportAvailability) => {
        if (cancelled) return
        setAvailability(avail)
        if (avail.hasProse) {
          setScope('full')
        } else if (avail.hasWorld) {
          setScope('world')
        } else if (avail.hasOutline) {
          setScope('outline')
        } else {
          setScope('project-zip')
        }
      })
      .catch((err: unknown) => {
        if (cancelled) return
        setAvailability({
          hasWorld: false,
          hasOutline: false,
          hasProse: false,
          worldCount: 0,
          outlineCount: 0,
          proseCount: 0
        })
        setScope('project-zip')
        toast.error(`检测可导出内容失败：${err instanceof Error ? err.message : String(err)}`)
      })
      .finally(() => {
        if (!cancelled) setLoadingAvail(false)
      })

    return () => {
      cancelled = true
    }
  }, [visible, targetRoot])

  if (!visible || !targetRoot) return null

  const isScopeDisabled = (itemScope: ExportScope): boolean => {
    if (itemScope === 'project-zip') return false
    if (!availability) return false
    if (itemScope === 'full') return !availability.hasProse
    if (itemScope === 'world') return !availability.hasWorld
    if (itemScope === 'outline') return !availability.hasOutline
    return false
  }

  const getScopeCountLabel = (itemScope: ExportScope): string | null => {
    if (!availability) return null
    if (itemScope === 'full' && availability.hasProse) return `${availability.proseCount} 篇正文`
    if (itemScope === 'world' && availability.hasWorld) return `${availability.worldCount} 份设定`
    if (itemScope === 'outline' && availability.hasOutline) return `${availability.outlineCount} 份大纲`
    if (itemScope === 'project-zip') return '全量打包'
    return null
  }

  const modeLabel =
    targetMode === 'short-webnovel'
      ? '短篇网文'
      : targetMode === 'drama-script'
        ? 'AI 剧本'
        : '长文小说'

  const handleExport = async () => {
    if (isScopeDisabled(scope)) return
    setBusy(true)
    setResult(null)
    try {
      const pickedDir = await window.inknexus.projects.pickExportDir(targetRoot)
      if (!pickedDir) {
        return
      }
      const res = await window.inknexus.projects.exportEnhanced({
        projectRoot: targetRoot,
        title: targetTitle,
        scope,
        format: scope === 'project-zip' ? 'zip' : format,
        outputDir: pickedDir
      })
      setResult(res)
      if (res.ok) {
        toast.success(`${res.message || '导出完成'}（已保存至 ${res.outputDir}）`, {
          action: {
            label: '打开所在目录',
            onClick: () => void window.inknexus.projects.openFolder(res.outputDir)
          }
        })
      } else {
        toast.error(res.message || '导出遇到问题')
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setResult({
        ok: false,
        outputDir: `${targetRoot}\\交付`,
        message: msg
      })
      toast.error(`导出失败：${msg}`)
    } finally {
      setBusy(false)
    }
  }

  return createPortal(
    <div
      onClick={onClose}
      className="no-drag fixed inset-0 z-[80] flex items-center justify-center bg-black/45 p-4 backdrop-blur-xs"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-lg rounded-2xl border border-border bg-surface p-5 shadow-2xl"
      >
        <div className="mb-4 flex items-center justify-between">
          <div className="min-w-0">
            <h3 className="text-base font-semibold text-text-primary">导出交付稿与作品包</h3>
            <p className="mt-0.5 truncate text-xs text-text-muted">
              目标作品：《{targetTitle}》 · {modeLabel}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-text-muted hover:bg-surface-raised hover:text-text-primary"
            aria-label="关闭导出弹窗"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-4 text-xs">
          <div>
            <div className="mb-2 flex items-center justify-between">
              <label className="font-medium text-text-secondary">选择导出范围</label>
              {loadingAvail && (
                <span className="inline-flex items-center gap-1 text-xs text-text-muted">
                  <Loader2 className="h-3 w-3 animate-spin" />
                  正在扫描作品内容...
                </span>
              )}
            </div>

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {SCOPE_ITEMS.map((item) => {
                const Icon = item.icon
                const disabled = isScopeDisabled(item.id)
                const active = scope === item.id
                const countLabel = getScopeCountLabel(item.id)

                return (
                  <button
                    key={item.id}
                    type="button"
                    disabled={disabled}
                    onClick={() => setScope(item.id)}
                    className={`relative flex flex-col justify-between rounded-xl border p-3 text-left transition ${
                      disabled
                        ? 'cursor-not-allowed border-border/60 bg-surface-raised/40 opacity-60'
                        : active
                          ? 'border-accent bg-accent-soft/80 text-accent shadow-xs'
                          : 'border-border bg-surface-raised text-text-primary hover:border-accent/45'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-1.5 font-semibold">
                        <Icon className="h-4 w-4 shrink-0" />
                        <span>{item.title}</span>
                      </div>
                      {disabled ? (
                        <span className="shrink-0 rounded-full border border-border bg-surface px-1.5 py-0.5 text-[0.75rem] font-medium text-text-muted">
                          {item.emptyLabel}
                        </span>
                      ) : countLabel ? (
                        <span className="shrink-0 rounded-full bg-surface px-1.5 py-0.5 text-[0.75rem] font-medium text-text-secondary">
                          {countLabel}
                        </span>
                      ) : null}
                    </div>
                    <p className="mt-1.5 text-xs leading-snug text-text-muted">{item.subtitle}</p>
                    {active && !disabled && (
                      <Check className="absolute right-2.5 bottom-2.5 h-3.5 w-3.5 text-accent" />
                    )}
                  </button>
                )
              })}
            </div>
          </div>

          {scope !== 'project-zip' && (
            <div>
              <label className="mb-2 block font-medium text-text-secondary">导出文件格式</label>
              <div className="grid grid-cols-3 gap-2">
                {FORMAT_ITEMS.map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => setFormat(f.id)}
                    className={`rounded-xl border px-3 py-2 text-left transition ${
                      format === f.id
                        ? 'border-accent bg-accent-soft text-accent'
                        : 'border-border bg-surface-raised text-text-primary hover:border-accent/40'
                    }`}
                  >
                    <div className="font-semibold">{f.label}</div>
                    <div className="mt-0.5 text-[0.75rem] text-text-muted">{f.desc}</div>
                  </button>
                ))}
              </div>
            </div>
          )}

          {result && (
            <div
              className={`rounded-xl border p-3 ${
                result.ok ? 'border-success/40 bg-success-soft/60' : 'border-danger/40 bg-danger-soft/60'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-text-primary">
                  {result.ok ? '导出完成' : '导出遇到问题'}
                </span>
                <button
                  type="button"
                  onClick={() => void window.inknexus.projects.openFolder(result.outputDir)}
                  className="inline-flex items-center gap-1 rounded-lg border border-border bg-surface px-2 py-1 text-xs font-medium text-text-primary hover:border-accent hover:text-accent"
                >
                  <FolderOpen className="h-3 w-3" />
                  打开所在目录
                </button>
              </div>
              {result.outputPath && (
                <div className="mt-1.5 truncate font-mono text-xs text-text-secondary">
                  {result.outputPath}
                </div>
              )}
              {result.message && (
                <p className="mt-1 text-xs leading-relaxed text-text-secondary">{result.message}</p>
              )}
            </div>
          )}
        </div>

        <div className="mt-5 flex items-center justify-end gap-2 border-t border-border/70 pt-4">
          <button
            type="button"
            onClick={() => void window.inknexus.projects.openFolder(result?.outputDir || `${targetRoot}\\交付`)}
            className="inline-flex items-center gap-1 rounded-xl border border-border px-3 py-2 text-xs text-text-secondary hover:bg-surface-raised hover:text-text-primary"
          >
            <FolderOpen className="h-3.5 w-3.5" />
            打开交付目录
          </button>
          <button
            type="button"
            disabled={busy || loadingAvail || isScopeDisabled(scope)}
            onClick={() => void handleExport()}
            className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-[#7855DA] to-[#684BD2] px-4 py-2 text-xs font-semibold text-white shadow-sm transition hover:opacity-95 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
            {busy ? '正在生成...' : scope === 'project-zip' ? '立即打包导出' : '立即导出'}
          </button>
        </div>
      </div>
    </div>,
    document.body
  )
}
