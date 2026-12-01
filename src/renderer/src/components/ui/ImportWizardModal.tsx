import React, { useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { motion } from 'motion/react'
import { toast } from 'sonner'
import {
  AlertCircle,
  Archive,
  Check,
  CheckSquare,
  FilePlus2,
  FileText,
  FolderArchive,
  Loader2,
  Sparkles,
  Square,
  Trash2,
  Upload,
  X
} from 'lucide-react'
import type {
  BatchImportItem,
  CreationIntent,
  CreationMode,
  ImportFileRole,
  ImportedFileItem,
  PreComposedPrompt,
  ProjectSummary,
  ZipImportPreview
} from '@shared/types'

interface ImportWizardModalProps {
  open?: boolean
  isOpen?: boolean
  initialTab?: 'batch' | 'zip'
  archiveMode?: boolean
  initialFiles?: ImportedFileItem[]
  initialBatchItems?: BatchImportItem[]
  onClose: () => void
  onConfirmBatch?: (params: { items: BatchImportItem[]; userNotes: string; archiveMode?: boolean }) => Promise<void> | void
  onZipImported?: (params: {
    summary: ProjectSummary
    backupDir?: string
    autoUpgradeWithAgent: boolean
    preview: ZipImportPreview
  }) => Promise<void> | void
  onConfirmLaunch?: (params: {
    title: string
    mode: CreationMode
    files: ImportedFileItem[]
    prePrompt: PreComposedPrompt
  }) => Promise<void>
  onComplete?: (params: {
    title: string
    mode: CreationMode
    files: ImportedFileItem[]
    prePrompt: PreComposedPrompt
  }) => Promise<void>
}

const ROLE_OPTIONS: Array<{ id: ImportFileRole; label: string }> = [
  { id: 'world', label: '世界观' },
  { id: 'outline', label: '大纲' },
  { id: 'prose', label: '正文' },
  { id: 'character', label: '人设' },
  { id: 'style-sample', label: '参考' },
  { id: 'radar-brief', label: '扫榜简报' },
  { id: 'full-project', label: '完整作品' },
  { id: 'custom', label: '自定义' }
]

const INTENT_OPTIONS: Array<{ id: CreationIntent; label: string }> = [
  { id: 'write-prose', label: '写正文' },
  { id: 'draft-outline', label: '拟大纲' },
  { id: 'complete-from-outline', label: '补全设定' },
  { id: 'reverse-outline', label: '正文反推大纲' },
  { id: 'adapt-to-script', label: '改剧本' },
  { id: 'audit-and-polish', label: '审校润色' }
]

function inferNovelTitleFromFileName(fileName: string): string {
  const bracketMatch = fileName.match(/《([^》]+)》/)
  if (bracketMatch?.[1]) return bracketMatch[1].trim()
  const base = fileName
    .replace(/\.(pdf|docx|txt|md)$/i, '')
    .replace(/[-_](世界观|大纲|正文|人设|设定|参考|章节|第.+章).*$/i, '')
    .trim()
  return base.slice(0, 24) || '未命名作品'
}

function toBatchItems(initialFiles: ImportedFileItem[]): BatchImportItem[] {
  return initialFiles.map((f) => ({
    id: f.id,
    filePath: f.sourcePath,
    fileName: f.fileName,
    ext: f.ext,
    selected: !f.error,
    detectedNovelTitle: inferNovelTitleFromFileName(f.fileName),
    role: f.role,
    charCount: f.charCount,
    previewText: f.previewText,
    markdownContent: f.markdownContent,
    error: f.error
  }))
}

export const ImportWizardModal: React.FC<ImportWizardModalProps> = ({
  open,
  isOpen,
  initialTab = 'batch',
  archiveMode = false,
  initialFiles = [],
  initialBatchItems,
  onClose,
  onConfirmBatch,
  onZipImported,
  onConfirmLaunch,
  onComplete
}) => {
  const visible = (isOpen ?? open) !== false
  const [activeTab, setActiveTab] = useState<'batch' | 'zip'>(initialTab)

  const [batchItems, setBatchItems] = useState<BatchImportItem[]>(() =>
    initialBatchItems && initialBatchItems.length > 0 ? initialBatchItems : toBatchItems(initialFiles)
  )
  const [selectedId, setSelectedId] = useState<string>(
    () => (initialBatchItems?.[0]?.id ?? initialFiles[0]?.id ?? '')
  )
  const [userNotes, setUserNotes] = useState('')
  const [parsingFiles, setParsingFiles] = useState(false)
  const [draggingOver, setDraggingOver] = useState(false)

  // Legacy single-launch fallback state when caller provides onConfirmLaunch/onComplete without onConfirmBatch
  const [legacyMode, setLegacyMode] = useState<CreationMode>('long-novel')
  const [legacyIntent, setLegacyIntent] = useState<CreationIntent>('write-prose')

  // ZIP import state
  const [zipPreview, setZipPreview] = useState<ZipImportPreview | null>(null)
  const [zipLoading, setZipLoading] = useState(false)
  const [zipTitle, setZipTitle] = useState('')
  const [zipMode, setZipMode] = useState<CreationMode>('long-novel')
  const [autoUpgradeWithAgent, setAutoUpgradeWithAgent] = useState(true)

  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!visible) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [visible, onClose])

  const selectedFile = useMemo(
    () => batchItems.find((item) => item.id === selectedId) ?? batchItems[0] ?? null,
    [batchItems, selectedId]
  )

  const checkedItems = useMemo(
    () => batchItems.filter((item) => item.selected && !item.error),
    [batchItems]
  )

  const groupedNovelCount = useMemo(() => {
    const names = new Set(
      checkedItems.map((item) => item.detectedNovelTitle.trim()).filter(Boolean)
    )
    return names.size
  }, [checkedItems])

  if (!visible) return null

  const mergeParsedPaths = async (paths: string[]) => {
    if (paths.length === 0) return
    setParsingFiles(true)
    try {
      const parsed = await window.inknexus.importer.parseBatch(paths)
      setBatchItems((prev) => {
        const existingPaths = new Set(prev.map((p) => p.filePath.toLowerCase()))
        const next = [...prev]
        for (const item of parsed) {
          if (!existingPaths.has(item.filePath.toLowerCase())) {
            next.push(item)
          }
        }
        return next
      })
      if (!selectedId && parsed[0]) {
        setSelectedId(parsed[0].id)
      }
      toast.success(`已解析 ${parsed.length} 份素材文件`)
    } catch (err) {
      toast.error(`解析文件失败：${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setParsingFiles(false)
    }
  }

  const handlePickBatchFiles = async () => {
    try {
      const paths = await window.inknexus.importer.pickFiles()
      if (paths.length > 0) {
        await mergeParsedPaths(paths)
      }
    } catch (err) {
      toast.error(`选择文件失败：${err instanceof Error ? err.message : String(err)}`)
    }
  }

  const handleDropFiles = async (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault()
    setDraggingOver(false)
    const dropped = Array.from(e.dataTransfer.files)
    const paths = dropped
      .map((file) => window.inknexus.importer.getPathForFile(file))
      .filter(Boolean)
    if (paths.length > 0) {
      await mergeParsedPaths(paths)
    }
  }

  const toggleItemChecked = (id: string) => {
    setBatchItems((prev) =>
      prev.map((item) => (item.id === id && !item.error ? { ...item, selected: !item.selected } : item))
    )
  }

  const toggleAllChecked = () => {
    const valid = batchItems.filter((item) => !item.error)
    const allSelected = valid.length > 0 && valid.every((item) => item.selected)
    setBatchItems((prev) =>
      prev.map((item) => (item.error ? item : { ...item, selected: !allSelected }))
    )
  }

  const updateItemNovelTitle = (id: string, detectedNovelTitle: string) => {
    setBatchItems((prev) =>
      prev.map((item) => (item.id === id ? { ...item, detectedNovelTitle } : item))
    )
  }

  const updateItemRole = (id: string, role: ImportFileRole) => {
    setBatchItems((prev) => prev.map((item) => (item.id === id ? { ...item, role } : item)))
  }

  const removeItem = (id: string) => {
    setBatchItems((prev) => prev.filter((item) => item.id !== id))
  }

  const handleConfirmBatchSubmit = async () => {
    if (checkedItems.length === 0) return
    setBusy(true)
    try {
      if (onConfirmBatch) {
        await onConfirmBatch({ items: checkedItems, userNotes: userNotes.trim(), archiveMode })
        return
      }
      const legacyHandler = onConfirmLaunch ?? onComplete
      if (legacyHandler) {
        const inferredTitle = checkedItems[0]?.detectedNovelTitle.trim() || '导入作品'
        const mappedFiles: ImportedFileItem[] = checkedItems.map((item) => ({
          id: item.id,
          sourcePath: item.filePath,
          fileName: item.fileName,
          ext: item.ext,
          role: item.role,
          previewText: item.previewText,
          markdownContent: item.markdownContent,
          charCount: item.charCount,
          error: item.error
        }))
        const prePrompt = await window.inknexus.prompt.composeImport({
          mode: legacyMode,
          intent: legacyIntent,
          projectTitle: inferredTitle,
          files: mappedFiles,
          userNotes: userNotes.trim()
        })
        await legacyHandler({
          title: inferredTitle,
          mode: legacyMode,
          files: mappedFiles,
          prePrompt
        })
      }
    } catch (err) {
      toast.error(`导入提交失败：${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setBusy(false)
    }
  }

  const handlePickAndPreviewZip = async () => {
    setZipLoading(true)
    try {
      const zipPath = await window.inknexus.importer.pickZip()
      if (!zipPath) return
      const preview = await window.inknexus.importer.previewZip(zipPath)
      setZipPreview(preview)
      setZipTitle(preview.suggestedTitle)
      setZipMode(preview.suggestedMode)
    } catch (err) {
      toast.error(`读取作品包失败：${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setZipLoading(false)
    }
  }

  const handleImportZipSubmit = async () => {
    if (!zipPreview) return
    setBusy(true)
    try {
      const res = await window.inknexus.importer.importZip({
        zipPath: zipPreview.zipPath,
        title: zipTitle.trim() || zipPreview.suggestedTitle,
        mode: zipMode,
        backupOriginal: autoUpgradeWithAgent
      })
      toast.success(`已成功导入作品工程《${res.summary.title}》`)
      await onZipImported?.({
        ...res,
        autoUpgradeWithAgent,
        preview: zipPreview
      })
      onClose()
    } catch (err) {
      toast.error(`导入作品包失败：${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setBusy(false)
    }
  }

  const showLegacyOptions = !onConfirmBatch && Boolean(onConfirmLaunch || onComplete)

  return createPortal(
    <div
      onClick={onClose}
      className="no-drag fixed inset-0 z-[70] flex items-center justify-center bg-black/45 p-4 backdrop-blur-sm"
    >
      <motion.div
        data-testid="import-wizard-modal"
        initial={{ opacity: 0, y: 12, scale: 0.98 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        exit={{ opacity: 0, y: 8 }}
        transition={{ duration: 0.2 }}
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[86vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-border bg-surface shadow-2xl"
      >
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-6 py-4">
          <div>
            <h2 className="text-lg font-semibold text-text-primary">
              {archiveMode ? '上传作品与创作素材' : '添加文件与参考素材'}
            </h2>
            <p className="text-xs text-text-secondary">
              {archiveMode
                ? '支持 .zip 作品包及 PDF / Docx / TXT / MD 文件，归档后立即进入新对话'
                : '支持上传 .zip 作品包及 PDF / Docx / TXT / MD 参考素材'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-text-muted hover:bg-accent-soft hover:text-text-primary"
            aria-label="关闭导入向导"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Unified Single-Column Upload & Checklist */}
        <div
          onDragOver={(e) => {
            e.preventDefault()
            setDraggingOver(true)
          }}
          onDragLeave={() => setDraggingOver(false)}
          onDrop={(e) => void handleDropFiles(e)}
          className={`flex min-h-0 flex-1 flex-col overflow-y-auto p-5 ${
            draggingOver ? 'bg-accent-soft/25' : ''
          }`}
        >
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={toggleAllChecked}
                disabled={batchItems.length === 0}
                className="inline-flex items-center gap-1 rounded-lg border border-border bg-surface px-2.5 py-1 text-xs font-medium text-text-secondary hover:border-accent hover:text-accent disabled:opacity-45"
              >
                {checkedItems.length > 0 && checkedItems.length === batchItems.filter((b) => !b.error).length ? (
                  <CheckSquare className="h-3.5 w-3.5 text-accent" />
                ) : (
                  <Square className="h-3.5 w-3.5" />
                )}
                全选
              </button>
              <span className="text-xs font-medium text-text-secondary">
                已选择 {checkedItems.length} / {batchItems.length} 份
                {groupedNovelCount > 0 ? ` · ${groupedNovelCount} 部作品` : ''}
              </span>
            </div>

            <button
              type="button"
              disabled={parsingFiles}
              onClick={() => void handlePickBatchFiles()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-accent-soft px-3 py-1.5 text-xs font-semibold text-accent hover:bg-accent hover:text-on-accent disabled:opacity-50"
            >
              {parsingFiles ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <FilePlus2 className="h-3.5 w-3.5" />
              )}
              选择文件（ZIP / PDF / Docx / TXT / MD）
            </button>
          </div>

          {batchItems.length === 0 ? (
            <div className="flex flex-1 flex-col items-center justify-center rounded-2xl border border-dashed border-border p-8 text-center">
              <Upload className="mb-2 h-8 w-8 text-accent/70" />
              <div className="text-sm font-medium text-text-primary">
                拖入或选择作品文件（ZIP / PDF / Docx / TXT / MD）
              </div>
              <button
                type="button"
                onClick={() => void handlePickBatchFiles()}
                className="mt-4 rounded-xl bg-accent px-4 py-2 text-xs font-semibold text-on-accent hover:bg-accent-hover"
              >
                浏览本地文件
              </button>
            </div>
          ) : (
            <div className="space-y-2">
              {batchItems.map((item) => (
                <div
                  key={item.id}
                  onClick={() => setSelectedId(item.id)}
                  className="rounded-xl border border-border bg-surface-raised p-3 transition hover:border-accent/40"
                >
                  <div className="flex items-center gap-2.5">
                    <button
                      type="button"
                      disabled={Boolean(item.error)}
                      onClick={(e) => {
                        e.stopPropagation()
                        toggleItemChecked(item.id)
                      }}
                      className="shrink-0 text-accent disabled:opacity-35"
                      aria-label={`勾选 ${item.fileName}`}
                    >
                      {item.selected && !item.error ? (
                        <CheckSquare className="h-4 w-4" />
                      ) : (
                        <Square className="h-4 w-4 text-text-muted" />
                      )}
                    </button>

                    <FileText className="h-4 w-4 shrink-0 text-accent" />
                    <span className="min-w-0 flex-1 truncate text-xs font-semibold text-text-primary">
                      {item.fileName}
                    </span>
                    <span className="shrink-0 text-xs text-text-muted">
                      {item.isZipArchive ? `${item.zipFileCount ?? item.charCount} 份(ZIP)` : `${item.charCount.toLocaleString()} 字`}
                    </span>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation()
                        removeItem(item.id)
                      }}
                      className="rounded p-1 text-text-muted hover:bg-danger-soft hover:text-danger"
                      aria-label={`移除 ${item.fileName}`}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>

                  <div
                    onClick={(e) => e.stopPropagation()}
                    className="mt-2 grid grid-cols-1 gap-2 pl-6 sm:grid-cols-12"
                  >
                    <div className="flex items-center gap-1.5 sm:col-span-7">
                      <span className="shrink-0 text-xs text-text-muted">所属作品名</span>
                      <input
                        type="text"
                        value={item.detectedNovelTitle}
                        onChange={(e) => updateItemNovelTitle(item.id, e.target.value)}
                        placeholder="填写所属作品名..."
                        className="h-7 min-w-0 flex-1 rounded-lg border border-border bg-surface px-2 text-xs text-text-primary outline-none focus:border-accent"
                      />
                    </div>
                    <div className="flex items-center gap-1.5 sm:col-span-5">
                      <span className="shrink-0 text-xs text-text-muted">角色</span>
                      <select
                        value={item.role}
                        onChange={(e) => updateItemRole(item.id, e.target.value as ImportFileRole)}
                        className="h-7 min-w-0 flex-1 rounded-lg border border-border bg-surface px-2 text-xs text-text-primary outline-none focus:border-accent"
                      >
                        {ROLE_OPTIONS.map((opt) => (
                          <option key={opt.id} value={opt.id}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  {item.error && (
                    <div className="mt-1.5 flex items-center gap-1 pl-6 text-xs text-danger">
                      <AlertCircle className="h-3.5 w-3.5" />
                      解析失败：{item.error}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border bg-surface-raised px-6 py-3.5">
          <div className="flex items-center gap-1.5 text-xs text-text-secondary">
            <Sparkles className="h-4 w-4 text-accent" />
            <span>
              {archiveMode
                ? '导入后自动归档并打开新对话继续创作'
                : '确认后将作为对话附件随消息发送'}
            </span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-xl border border-border px-4 py-2 text-xs font-medium text-text-secondary hover:bg-surface"
            >
              取消
            </button>
            <button
              type="button"
              data-testid="import-wizard-confirm-btn"
              disabled={busy || checkedItems.length === 0}
              onClick={() => void handleConfirmBatchSubmit()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-[#7855DA] to-[#684BD2] px-5 py-2 text-xs font-semibold text-white shadow-md transition hover:opacity-95 disabled:opacity-50"
            >
              {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              {busy
                ? '正在处理...'
                : archiveMode
                  ? '确认上传并进入新对话'
                  : '确认添加附件'}
            </button>
          </div>
        </div>
      </motion.div>
    </div>,
    document.body
  )
}
