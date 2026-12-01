import React, { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useShallow } from 'zustand/react/shallow'
import { Panel, PanelGroup, PanelResizeHandle } from 'react-resizable-panels'
import { useContainerWidth } from '../hooks/useContainerWidth'
import {
  AlertCircle,
  AlertTriangle,
  ArrowLeft,
  BookCheck,
  BookOpen,
  CheckCircle2,
  Download,
  History,
  Lock,
  MessageSquare,
  MessageSquarePlus,
  Play,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Trash2,
  Wand2,
  Workflow
} from 'lucide-react'
import { toast } from 'sonner'
import type {
  AnnotationCategory,
  AnnotationThread,
  DiffProposal,
  ImportedFileItem,
  ReviewHistoryEntry,
  ReviewMode
} from '@shared/types'
import { stripAgentMarkupForDisplay } from '@shared/agent-markup-filter'
import { isProjectBeingEditedByAgent } from '@shared/workspace-activity'
import { useStudioStore } from '../store/useStudioStore'
import { OfficeEditor } from '../components/editor/OfficeEditor'
import { VersionDrawer } from '../components/editor/VersionDrawer'
import { ExportModal } from '../components/editor/ExportModal'
import { AuditionModal } from '../components/editor/AuditionModal'
import { StoryBoardModal } from '../components/editor/StoryBoardModal'
import { AssetCategoryPanel, type AssetCategoryKey } from '../components/workbench/AssetCategoryPanel'
import { AssetCompleteModal } from '../components/workbench/AssetCompleteModal'
import { CreateChaptersModal } from '../components/ui/CreateChaptersModal'
import { FullBookReviewModal } from '../components/ui/FullBookReviewModal'

interface WorkbenchProps {
  versionDrawerOpen: boolean
  setVersionDrawerOpen: (v: boolean) => void
  exportModalOpen: boolean
  setExportModalOpen: (v: boolean) => void
}

const CATEGORY_LABELS: Record<AnnotationCategory, string> = {
  style: '文风润色',
  logic: '逻辑冲突',
  plot: '剧情修改',
  memo: '灵感备忘'
}

export const Workbench: React.FC<WorkbenchProps> = ({
  versionDrawerOpen,
  setVersionDrawerOpen,
  exportModalOpen,
  setExportModalOpen
}) => {
  const {
    activeProject,
    assets,
    setAssets,
    canonLocks,
    setCanonLocks,
    openTabs,
    activeTabRelPath,
    openOrFocusTab,
    updateTabContent,
    setAnnotations,
    annotations,
    setPendingProposal,
    setContextSlices,
    ensureRoleAgentSnapshot,
    setActiveWork,
    activeWorks,
    agentSessions,
    swarmJobs,
    reviewMode,
    setReviewMode,
    lintReport,
    setLintReport,
    reviewHistory,
    setReviewHistory,
    externalChangedRelPath,
    setExternalChangedRelPath,
    setPendingAnnotationHandoff,
    setPage
  } = useStudioStore(
    useShallow((s) => ({
      activeProject: s.activeProject,
      assets: s.assets,
      setAssets: s.setAssets,
      canonLocks: s.canonLocks,
      setCanonLocks: s.setCanonLocks,
      openTabs: s.openTabs,
      activeTabRelPath: s.activeTabRelPath,
      openOrFocusTab: s.openOrFocusTab,
      updateTabContent: s.updateTabContent,
      setAnnotations: s.setAnnotations,
      annotations: s.annotations,
      setPendingProposal: s.setPendingProposal,
      setContextSlices: s.setContextSlices,
      ensureRoleAgentSnapshot: s.ensureRoleAgentSnapshot,
      setActiveWork: s.setActiveWork,
      activeWorks: s.activeWorks,
      agentSessions: s.agentSessions,
      swarmJobs: s.swarmJobs,
      reviewMode: s.reviewMode,
      setReviewMode: s.setReviewMode,
      lintReport: s.lintReport,
      setLintReport: s.setLintReport,
      reviewHistory: s.reviewHistory,
      setReviewHistory: s.setReviewHistory,
      externalChangedRelPath: s.externalChangedRelPath,
      setExternalChangedRelPath: s.setExternalChangedRelPath,
      setPendingAnnotationHandoff: s.setPendingAnnotationHandoff,
      setPage: s.setPage
    }))
  )

  const wbRightRef = useRef<HTMLElement>(null)
  const wbRightWidth = useContainerWidth(wbRightRef)
  const isWbRightNarrow = wbRightWidth > 0 && wbRightWidth < 310

  const [focusMode, setFocusMode] = useState(false)
  const [rightTab, setRightTab] = useState<'annotations' | 'review'>('annotations')
  const [annFilter, setAnnFilter] = useState<'all' | 'open'>('all')
  const [quickAnnCategory, setQuickAnnCategory] = useState<AnnotationCategory>('style')
  const [quickAnnQuote, setQuickAnnQuote] = useState('')
  const [quickAnnBody, setQuickAnnBody] = useState('')
  const [replyTargetId, setReplyTargetId] = useState<string | null>(null)
  const [replyText, setReplyText] = useState('')
  const [reviewBusy, setReviewBusy] = useState(false)
  const [fullBookModalOpen, setFullBookModalOpen] = useState(false)

  const [newFileModal, setNewFileModal] = useState(false)
  const [newFileRelPath, setNewFileRelPath] = useState('正文/第002章_新章.md')
  const [auditionOpen, setAuditionOpen] = useState(false)
  const [storyBoardOpen, setStoryBoardOpen] = useState(false)
  const [completeModalCat, setCompleteModalCat] = useState<AssetCategoryKey | null>(null)
  const [outlineToProseRelPath, setOutlineToProseRelPath] = useState<string | null>(null)

  const lastAutoSnapshotAt = useRef<Record<string, number>>({})
  const activeTab = openTabs.find((t) => t.relPath === activeTabRelPath)

  const fileAnnotations = useMemo(
    () => annotations.filter((a) => !activeTabRelPath || a.filePath === activeTabRelPath),
    [annotations, activeTabRelPath]
  )
  const unresolvedAnns = useMemo(
    () => fileAnnotations.filter((a) => !a.resolved),
    [fileAnnotations]
  )
  const visibleAnnotations = useMemo(
    () => (annFilter === 'open' ? unresolvedAnns : fileAnnotations),
    [annFilter, unresolvedAnns, fileAnnotations]
  )

  const liveWork = activeProject ? activeWorks[activeProject.rootPath.toLowerCase()] : undefined
  const isLiveRunning = Boolean(liveWork && liveWork.stage !== 'idle')
  const agentEditingLock = useMemo(
    () =>
      isProjectBeingEditedByAgent(
        activeProject?.rootPath,
        agentSessions,
        activeWorks,
        swarmJobs
      ),
    [activeProject?.rootPath, agentSessions, activeWorks, swarmJobs]
  )

  const wasAgentLockedRef = useRef(false)
  useEffect(() => {
    if (agentEditingLock.locked) {
      wasAgentLockedRef.current = true
      return
    }
    if (wasAgentLockedRef.current && activeProject && activeTabRelPath) {
      wasAgentLockedRef.current = false
      void window.inknexus.projects
        .readFile(activeProject.rootPath, activeTabRelPath)
        .then(({ content }) => {
          updateTabContent(activeTabRelPath, content, true)
        })
        .catch(() => {})
    }
  }, [agentEditingLock.locked, activeProject, activeTabRelPath, updateTabContent])

  // Workspace auto-save: persist edits after 1s debounce (with periodic snapshots)
  useEffect(() => {
    if (!activeProject || !activeTab || !activeTab.dirty || activeTab.locked) return
    const timer = setTimeout(() => {
      const state = useStudioStore.getState()
      const current = state.openTabs.find((t) => t.relPath === activeTab.relPath)
      if (!current || !current.dirty || current.locked || !state.activeProject) return
      const now = Date.now()
      const lastSnap = lastAutoSnapshotAt.current[current.relPath] ?? 0
      const shouldSnap = now - lastSnap > 180_000
      if (shouldSnap) lastAutoSnapshotAt.current[current.relPath] = now
      void window.inknexus.projects
        .writeFile(state.activeProject.rootPath, current.relPath, current.content, shouldSnap)
        .then(() => {
          updateTabContent(current.relPath, current.content, true)
        })
        .catch(() => {})
    }, 1000)
    return () => clearTimeout(timer)
  }, [activeProject, activeTab?.relPath, activeTab?.content, activeTab?.dirty, activeTab?.locked, updateTabContent])

  const openFile = async (relPath: string, name?: string) => {
    if (!activeProject) return
    const currentTab = openTabs.find((t) => t.relPath === activeTabRelPath)
    if (currentTab && currentTab.dirty && !currentTab.locked) {
      try {
        await window.inknexus.projects.writeFile(
          activeProject.rootPath,
          currentTab.relPath,
          currentTab.content,
          false
        )
        updateTabContent(currentTab.relPath, currentTab.content, true)
      } catch {
        // ignore flush error on tab switch
      }
    }
    try {
      const { content } = await window.inknexus.projects.readFile(activeProject.rootPath, relPath)
      const locked = canonLocks.includes(relPath)
      openOrFocusTab({
        relPath,
        name: name || relPath.split('/').pop()?.replace(/\.(md|txt)$/i, '') || relPath,
        content,
        savedContent: content,
        dirty: false,
        locked
      })
      const slices = await window.inknexus.prompt.assembleContext(
        activeProject.rootPath,
        relPath,
        activeProject.mode
      )
      setContextSlices(slices)
    } catch (err) {
      toast.error(`打开文件失败：${err instanceof Error ? err.message : String(err)}`)
    }
  }

  const handleSaveCurrent = async () => {
    if (!activeProject || !activeTabRelPath) return
    const tab = openTabs.find((t) => t.relPath === activeTabRelPath)
    if (!tab) return
    try {
      await window.inknexus.projects.writeFile(activeProject.rootPath, tab.relPath, tab.content, true)
      updateTabContent(tab.relPath, tab.content, true)
      toast.success(`已保存 ${tab.name}`)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err))
    }
  }

  const handleToggleLock = async () => {
    if (!activeProject || !activeTabRelPath) return
    const currentlyLocked = canonLocks.includes(activeTabRelPath)
    const nextLocks = await window.inknexus.canon.set(
      activeProject.rootPath,
      activeTabRelPath,
      !currentlyLocked
    )
    setCanonLocks(nextLocks)
    const tab = openTabs.find((t) => t.relPath === activeTabRelPath)
    if (tab) {
      openOrFocusTab({ ...tab, locked: !currentlyLocked })
    }
    toast.success(!currentlyLocked ? '已锁定为正典只读' : '已解除正典锁定')
  }

  const handoffAnnotationsToMainChat = (targetAnns: AnnotationThread[]) => {
    if (!activeProject || !activeTabRelPath) {
      toast.info('请先打开需要修改的文档')
      return
    }
    if (targetAnns.length === 0) {
      toast.info('当前没有未解决的批注可调度')
      return
    }
    setPendingAnnotationHandoff({
      projectRoot: activeProject.rootPath,
      relPath: activeTabRelPath,
      annotations: targetAnns
    })
    setPage('home')
  }

  const handleCreateAnnotation = async (
    ann: Omit<AnnotationThread, 'id' | 'replies' | 'resolved' | 'createdAt'>
  ) => {
    if (!activeProject) return
    const thread: AnnotationThread = {
      ...ann,
      id: `ann_${Date.now()}`,
      replies: [],
      resolved: false,
      createdAt: Date.now()
    }
    const next = await window.inknexus.annotations.upsert(activeProject.rootPath, thread)
    setAnnotations(next)
    setRightTab('annotations')
    toast.success('批注已保存至右侧批注栏')
  }

  const handleQuickComposerSubmit = async () => {
    if (!activeProject || !activeTabRelPath || !quickAnnBody.trim()) return
    await handleCreateAnnotation({
      filePath: activeTabRelPath,
      quote: quickAnnQuote.trim() || `整篇 / ${activeTab?.name || activeTabRelPath}`,
      from: 0,
      to: 0,
      category: quickAnnCategory,
      author: '作者',
      body: quickAnnBody.trim()
    })
    setQuickAnnQuote('')
    setQuickAnnBody('')
  }

  const handleResolveAnn = async (annId: string, resolved: boolean) => {
    if (!activeProject) return
    const next = await window.inknexus.annotations.resolve(activeProject.rootPath, annId, resolved)
    setAnnotations(next)
  }

  const handleDeleteAnn = async (annId: string) => {
    if (!activeProject) return
    const next = await window.inknexus.annotations.delete(activeProject.rootPath, annId)
    setAnnotations(next)
  }

  const handleReplySubmit = async (annId: string) => {
    if (!activeProject || !replyText.trim()) return
    const next = await window.inknexus.annotations.reply(activeProject.rootPath, annId, {
      id: `rep_${Date.now()}`,
      author: '作者',
      body: replyText.trim(),
      createdAt: Date.now()
    })
    setAnnotations(next)
    setReplyText('')
    setReplyTargetId(null)
  }

  const handleQuickAIAction = async (actionLabel: string, selectedText: string) => {
    if (!activeProject || !activeTabRelPath) return
    const tempAnn: AnnotationThread = {
      id: `ann_${Date.now()}`,
      filePath: activeTabRelPath,
      quote: selectedText.slice(0, 260),
      from: 0,
      to: 0,
      category: actionLabel.includes('冲突') ? 'logic' : 'style',
      author: '作者',
      body: actionLabel,
      replies: [],
      resolved: false,
      createdAt: Date.now()
    }
    const next = await window.inknexus.annotations.upsert(activeProject.rootPath, tempAnn)
    setAnnotations(next)
    handoffAnnotationsToMainChat([tempAnn])
  }

  const handleApplyTextAsDiff = (proposedText: string, summary: string) => {
    const tab = openTabs.find((t) => t.relPath === activeTabRelPath)
    if (!tab) return
    const proposal: DiffProposal = {
      id: `diff_${Date.now()}`,
      filePath: tab.relPath,
      originalText: tab.content,
      proposedText,
      summary,
      status: 'pending',
      createdAt: Date.now()
    }
    setPendingProposal(proposal)
  }

  const handleAcceptProposal = async (finalText: string) => {
    if (!activeProject || !activeTabRelPath) return
    const tab = openTabs.find((t) => t.relPath === activeTabRelPath)
    if (!tab) return
    await window.inknexus.snapshots.create(
      activeProject.rootPath,
      tab.relPath,
      tab.content,
      'ai-before-apply',
      '采纳 AI 修订对比前自动快照'
    )
    await window.inknexus.projects.writeFile(activeProject.rootPath, tab.relPath, finalText, false)
    updateTabContent(tab.relPath, finalText, true)
    setPendingProposal(null)
    toast.success('已应用修订并自动存档前版快照')
  }

  const handleRunLint = async () => {
    if (!activeProject || !activeTabRelPath) {
      toast.info('请先在左侧选择要体检的文档')
      return
    }
    setReviewBusy(true)
    try {
      const report = await window.inknexus.python.lint(
        activeProject.rootPath,
        activeTabRelPath,
        activeProject.mode
      )
      setLintReport(report)
      const history = await window.inknexus.reviews.list(activeProject.rootPath)
      setReviewHistory(history)
      setRightTab('review')
      toast.info(`体检完成：${report.status}`)
    } catch (err) {
      toast.error(`快速体检失败：${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setReviewBusy(false)
    }
  }

  const handleRunChapterReview = async () => {
    if (!activeProject || !activeTabRelPath) {
      toast.info('请先在左侧选择要审查的章节文件')
      return
    }
    const mode = useStudioStore.getState().reviewMode
    const revSel = ensureRoleAgentSnapshot(activeProject.rootPath, 'reviewer1')
    setReviewBusy(true)
    setActiveWork({
      projectId: activeProject.id,
      projectRoot: activeProject.rootPath,
      title: activeProject.title,
      stage: 'reviewing',
      statusLabel: '审查本章中',
      activeRole: 'reviewer1',
      updatedAt: Date.now()
    })
    try {
      const history = await window.inknexus.reviews.runChapter({
        projectRoot: activeProject.rootPath,
        relPath: activeTabRelPath,
        mode: activeProject.mode,
        title: activeProject.title,
        reviewMode: mode,
        selection: revSel
      })
      setReviewHistory(history)
      setRightTab('review')
      toast.success('本章审查完成，报告已归档至右侧面板')
    } catch (err) {
      toast.error(`审查本章失败：${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setReviewBusy(false)
      setActiveWork({
        projectId: activeProject.id,
        projectRoot: activeProject.rootPath,
        title: activeProject.title,
        stage: 'idle',
        statusLabel: '待命中',
        activeRole: 'coordinator',
        updatedAt: Date.now()
      })
    }
  }

  const handleRunFullBookReview = async (chosenMode: ReviewMode) => {
    if (!activeProject) return
    setFullBookModalOpen(false)
    setReviewMode(chosenMode, true)
    const revSel = ensureRoleAgentSnapshot(activeProject.rootPath, 'reviewer1')
    setReviewBusy(true)
    setActiveWork({
      projectId: activeProject.id,
      projectRoot: activeProject.rootPath,
      title: activeProject.title,
      stage: 'reviewing',
      statusLabel: '全文审查中',
      activeRole: 'reviewer1',
      updatedAt: Date.now()
    })
    try {
      const history = await window.inknexus.reviews.runFullBook({
        projectRoot: activeProject.rootPath,
        mode: activeProject.mode,
        title: activeProject.title,
        reviewMode: chosenMode,
        selection: revSel
      })
      setReviewHistory(history)
      setRightTab('review')
      toast.success('全文审查完成，最新报告已置顶显示')
    } catch (err) {
      toast.error(`全文审查失败：${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setReviewBusy(false)
      setActiveWork({
        projectId: activeProject.id,
        projectRoot: activeProject.rootPath,
        title: activeProject.title,
        stage: 'idle',
        statusLabel: '待命中',
        activeRole: 'coordinator',
        updatedAt: Date.now()
      })
    }
  }

  const handleHandoffReviewReport = (entry: ReviewHistoryEntry) => {
    if (!activeProject) return
    const targetPath = entry.filePath || activeTabRelPath || '正文'
    const issueLines = entry.issues.map((i, idx) => `${idx + 1}. ${i.message}`).join('\n')
    const synthAnn: AnnotationThread = {
      id: `rev_ann_${Date.now()}`,
      filePath: targetPath,
      quote: `审查报告：${entry.targetLabel}`,
      from: 0,
      to: 0,
      category: 'logic',
      author: entry.reviewerNames.join(' / ') || '审查',
      body: `${stripAgentMarkupForDisplay(entry.summary)}${issueLines ? `\n${issueLines}` : ''}`,
      replies: [],
      resolved: false,
      createdAt: Date.now()
    }
    setPendingAnnotationHandoff({
      projectRoot: activeProject.rootPath,
      relPath: targetPath,
      annotations: [synthAnn]
    })
    setPage('home')
  }

  const handleExportAssets = async (params: {
    category: AssetCategoryKey
    relPaths: string[]
    mergeMode: 'merged' | 'separate'
  }) => {
    if (!activeProject) return
    try {
      const pickedDir = await window.inknexus.projects.pickExportDir(activeProject.rootPath)
      if (!pickedDir) return
      const res = await window.inknexus.projects.exportAssets({
        projectRoot: activeProject.rootPath,
        title: activeProject.title,
        category: params.category,
        relPaths: params.relPaths,
        mergeMode: params.mergeMode,
        outputDir: pickedDir
      })
      if (res.ok) {
        toast.success(`${res.message}（已保存至 ${res.outputDir}）`, {
          action: {
            label: '打开所在目录',
            onClick: () => void window.inknexus.projects.openFolder(res.outputDir)
          }
        })
      } else {
        toast.error(res.message)
      }
    } catch (err) {
      toast.error(`导出失败：${err instanceof Error ? err.message : String(err)}`)
    }
  }

  const handleRouteGenerationToMainChat = (relPath: string, title: string, body: string) => {
    if (!activeProject) return
    setPendingAnnotationHandoff({
      projectRoot: activeProject.rootPath,
      relPath,
      annotations: [
        {
          id: `gen_${Date.now()}`,
          filePath: relPath,
          quote: title,
          from: 0,
          to: 0,
          category: 'plot',
          author: '作者',
          body,
          replies: [],
          resolved: false,
          createdAt: Date.now()
        }
      ]
    })
    setPage('home')
  }

  const handleCompleteAsset = async (params: {
    category: AssetCategoryKey
    userIdeas: string
    files: ImportedFileItem[]
  }) => {
    if (!activeProject) return
    const catLabel =
      params.category === 'world' ? '世界观' : params.category === 'outline' ? '大纲' : '正文'
    const refSnippet = params.files
      .map((f) => `【参考资料：${f.fileName}】\n${f.markdownContent.slice(0, 1200)}`)
      .join('\n\n')
    handleRouteGenerationToMainChat(
      activeTabRelPath || `${catLabel}`,
      `补全${catLabel}`,
      `请补全作品《${activeProject.title}》的「${catLabel}」部分。\n${params.userIdeas.trim()}${refSnippet ? `\n\n${refSnippet}` : ''}`
    )
  }

  const handleCreateNewFile = async () => {
    if (!activeProject || !newFileRelPath.trim()) return
    try {
      await window.inknexus.projects.createFile(
        activeProject.rootPath,
        newFileRelPath.trim(),
        `# ${newFileRelPath.trim()}\n\n`
      )
      const refreshed = await window.inknexus.projects.assets(activeProject.rootPath)
      setAssets(refreshed)
      setNewFileModal(false)
      await openFile(newFileRelPath.trim())
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err))
    }
  }

  if (!activeProject) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 text-sm text-text-muted">
        <BookOpen className="h-10 w-10 text-accent/55" />
        <span>请先从「项目」或「我的作品」打开一部作品。</span>
        <button
          type="button"
          onClick={() => setPage('home')}
          className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-[#7855DA] to-[#684BD2] px-4 py-2 text-xs font-semibold text-white shadow-sm"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          返回主对话台
        </button>
      </div>
    )
  }

  const latestReview = reviewHistory[0]

  return (
    <div className="relative z-10 flex h-full flex-col overflow-hidden">
      {/* Focused Workbench Header */}
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border/75 bg-surface/90 px-4 py-2 backdrop-blur-md">
        <div className="flex min-w-0 items-center gap-2.5">
          <button
            type="button"
            onClick={() => setPage('home')}
            className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-xl bg-gradient-to-r from-[#7855DA] to-[#684BD2] px-3 text-xs font-semibold text-white shadow-sm transition hover:opacity-95"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>返回主对话台</span>
          </button>

          <div className="flex min-w-0 items-center gap-2">
            <h1 className="truncate text-sm font-bold text-text-primary">{activeProject.title}</h1>
            <span
              className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2.5 py-0.5 text-[0.75rem] font-semibold ${
                isLiveRunning
                  ? 'active-work-card text-accent'
                  : 'border border-accent/35 bg-accent-soft/75 text-accent'
              }`}
            >
              <Sparkles className={`h-3 w-3 ${isLiveRunning ? 'animate-pulse' : ''}`} />
              <span>{isLiveRunning ? liveWork?.statusLabel || '协作中' : '专注批注精修'}</span>
            </span>
            {activeTabRelPath && (
              <span className="hidden truncate text-xs text-text-muted lg:inline">
                / {activeTabRelPath}
              </span>
            )}
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            onClick={() => setExportModalOpen(true)}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border bg-surface-raised px-2.5 text-xs font-medium text-text-primary transition hover:border-accent/50 hover:text-accent"
          >
            <Download className="h-3.5 w-3.5" />
            <span>导出</span>
          </button>
          <button
            type="button"
            onClick={() => setVersionDrawerOpen(true)}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border bg-surface-raised px-2.5 text-xs font-medium text-text-primary transition hover:border-accent/50 hover:text-accent"
          >
            <History className="h-3.5 w-3.5" />
            <span>版本</span>
          </button>
          <button
            type="button"
            onClick={() => setPage('swarm')}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border bg-surface-raised px-2.5 text-xs font-medium text-text-secondary transition hover:border-accent/50 hover:text-accent"
          >
            <Workflow className="h-3.5 w-3.5" />
            <span>工作区</span>
          </button>
        </div>
      </header>

      {externalChangedRelPath && (
        <div className="flex shrink-0 items-center justify-between border-b border-accent/30 bg-accent-soft px-4 py-1.5 text-xs text-accent">
          <span>检测到创作组或外部工具修改了文件：{externalChangedRelPath}</span>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => {
                void openFile(externalChangedRelPath)
                setExternalChangedRelPath(null)
              }}
              className="inline-flex items-center gap-1 font-semibold underline"
            >
              <RefreshCw className="h-3 w-3" /> 重新加载
            </button>
            <button type="button" onClick={() => setExternalChangedRelPath(null)}>
              忽略
            </button>
          </div>
        </div>
      )}

      {/* Focused 3-Pane Layout (Chatless!) */}
      <div className="min-h-0 flex-1 overflow-hidden">
        <PanelGroup id="workbench-outer-panels" direction="horizontal" className="h-full">
          {!focusMode && (
            <>
              <Panel id="wb-left" order={1} defaultSize={20} minSize={15} maxSize={30}>
                <aside className="flex h-full flex-col border-r border-border bg-surface/80 backdrop-blur-md">
                  <div className="min-h-0 flex-1 overflow-hidden">
                    <AssetCategoryPanel
                      assets={assets}
                      activeTabRelPath={activeTabRelPath}
                      onOpenFile={openFile}
                      onOpenCompleteModal={(cat) => setCompleteModalCat(cat)}
                      onCreateOutlineFromWorld={(worldRelPath) =>
                        handleRouteGenerationToMainChat(
                          worldRelPath || '设定',
                          '基于世界观创建大纲',
                          `请基于作品《${activeProject.title}》的世界观文件 \`${worldRelPath || '设定'}\` 创建核心故事大纲与分卷架构方案。`
                        )
                      }
                      onCreateProseFromOutline={(outlineRelPath) =>
                        setOutlineToProseRelPath(outlineRelPath || '大纲/01_故事架构.md')
                      }
                      onExportAssets={handleExportAssets}
                      onOpenNewFileModal={() => setNewFileModal(true)}
                      onOpenStoryBoard={() => setStoryBoardOpen(true)}
                    />
                  </div>

                  {/* Concise Work Status Summary Card */}
                  <div className="shrink-0 border-t border-border/75 bg-surface-raised/80 p-3 text-xs">
                    <div className="mb-2 flex items-center justify-between">
                      <span className="font-semibold text-text-primary">作品状态概览</span>
                      <span className="rounded-md bg-accent-soft px-1.5 py-0.5 text-[0.75rem] font-medium text-accent">
                        {activeProject.mode === 'short-webnovel'
                          ? '短篇网文'
                          : activeProject.mode === 'drama-script'
                            ? 'AI 剧本'
                            : '长文小说'}
                      </span>
                    </div>
                    <div className="grid grid-cols-2 gap-1.5 text-[0.75rem]">
                      <div className="rounded-lg border border-border/70 bg-surface px-2 py-1.5">
                        <div className="text-text-muted">全书体量</div>
                        <div className="mt-0.5 font-semibold text-text-primary">
                          {activeProject.wordCount.toLocaleString()} 字
                        </div>
                      </div>
                      <div className="rounded-lg border border-border/70 bg-surface px-2 py-1.5">
                        <div className="text-text-muted">正文章节</div>
                        <div className="mt-0.5 font-semibold text-text-primary">
                          {activeProject.chapterCount} 篇
                        </div>
                      </div>
                      <div className="rounded-lg border border-border/70 bg-surface px-2 py-1.5">
                        <div className="flex items-center gap-1 text-text-muted">
                          <Lock className="h-2.5 w-2.5 text-warning" />
                          正典锁版
                        </div>
                        <div className="mt-0.5 font-semibold text-text-primary">
                          {canonLocks.length} 份
                        </div>
                      </div>
                      <div className="rounded-lg border border-border/70 bg-surface px-2 py-1.5">
                        <div className="text-text-muted">待处理批注</div>
                        <div className="mt-0.5 font-semibold text-accent">
                          {annotations.filter((a) => !a.resolved).length} 条
                        </div>
                      </div>
                    </div>
                    {latestReview && (
                      <div className="mt-2 flex items-center justify-between rounded-lg border border-border/60 bg-surface px-2 py-1 text-[0.75rem]">
                        <span className="truncate text-text-muted">最近审查</span>
                        <span
                          className={`font-semibold ${
                            latestReview.verdict === 'PASS'
                              ? 'text-success'
                              : latestReview.verdict === 'WARN'
                                ? 'text-warning'
                                : 'text-danger'
                          }`}
                        >
                          {latestReview.verdict === 'PASS'
                            ? '通过'
                            : latestReview.verdict === 'WARN'
                              ? '提醒'
                              : '建议修订'}
                        </span>
                      </div>
                    )}
                  </div>
                </aside>
              </Panel>
              <PanelResizeHandle
                data-testid="wb-left-resize-handle"
                className="w-1.5 cursor-col-resize bg-transparent transition hover:bg-accent/35"
              />
            </>
          )}

          {/* Center Panel: OfficeEditor + DiffReviewOverlay */}
          <Panel id="wb-center" order={2} defaultSize={focusMode ? 100 : 52} minSize={35}>
            <OfficeEditor
              onSaveFile={handleSaveCurrent}
              onToggleLock={handleToggleLock}
              agentEditingLock={agentEditingLock}
              onQuickAIAction={(label, text) => void handleQuickAIAction(label, text)}
              onCreateAnnotation={handleCreateAnnotation}
              onAcceptProposal={handleAcceptProposal}
              onRejectProposal={() => setPendingProposal(null)}
              onOpenAudition={() => setAuditionOpen(true)}
              onCreateOutlineFromWorld={(rel) =>
                handleRouteGenerationToMainChat(
                  rel,
                  '基于世界观创建大纲',
                  `请基于《${activeProject.title}》的世界观文件 \`${rel}\` 拟定核心故事大纲方案。`
                )
              }
              onCreateProseFromOutline={(rel) => setOutlineToProseRelPath(rel)}
              focusMode={focusMode}
              onToggleFocusMode={() => setFocusMode((f) => !f)}
            />
          </Panel>

          {/* Right Panel: Dedicated 正文标记 · 划词批注 · 体检修订 */}
          {!focusMode && (
            <>
              <PanelResizeHandle className="w-1.5 cursor-col-resize bg-transparent transition hover:bg-accent/35" />
              <Panel id="wb-right" order={3} defaultSize={28} minSize={22} maxSize={40}>
                <aside
                  ref={wbRightRef}
                  className="flex h-full min-w-0 flex-col overflow-hidden border-l border-border bg-surface/90"
                >
                  <div className="shrink-0 border-b border-border px-3 pt-2.5 pb-2">
                    <div className="mb-2 flex min-w-0 items-center justify-between gap-1.5">
                      <div className="flex min-w-0 items-center gap-2">
                        <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-accent-soft text-accent">
                          <ShieldCheck className="h-3.5 w-3.5" />
                        </span>
                        <span className="min-w-0 truncate text-xs font-semibold text-text-primary">
                          正文标记 · 批注 · 体检修订
                        </span>
                      </div>
                    </div>

                    <div className="grid min-w-0 grid-cols-2 gap-1 rounded-xl border border-border bg-surface-raised p-1 text-xs">
                      <button
                        type="button"
                        onClick={() => setRightTab('annotations')}
                        className={`inline-flex min-w-0 items-center justify-center gap-1 whitespace-nowrap rounded-lg px-1.5 py-1 font-medium transition ${
                          rightTab === 'annotations'
                            ? 'bg-accent-soft text-accent'
                            : 'text-text-secondary hover:text-text-primary'
                        }`}
                      >
                        <span className="truncate">划词批注</span>
                        {unresolvedAnns.length > 0 && (
                          <span className="shrink-0 rounded-full bg-accent px-1.5 text-[0.7rem] text-on-accent">
                            {unresolvedAnns.length}
                          </span>
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() => setRightTab('review')}
                        className={`inline-flex min-w-0 items-center justify-center gap-1 whitespace-nowrap rounded-lg px-1.5 py-1 font-medium transition ${
                          rightTab === 'review'
                            ? 'bg-accent-soft text-accent'
                            : 'text-text-secondary hover:text-text-primary'
                        }`}
                      >
                        <span className="truncate">体检与审查</span>
                        {reviewHistory.length > 0 && (
                          <span className="shrink-0 text-[0.7rem] opacity-75">
                            ({reviewHistory.length})
                          </span>
                        )}
                      </button>
                    </div>
                  </div>

                  {/* Right Tab 1: Annotations & Quick Composer + Handoff to Main Chat */}
                  {rightTab === 'annotations' && (
                    <div className="flex min-h-0 flex-1 flex-col overflow-hidden p-3">
                      {/* Quick Annotation Composer */}
                      <div className="mb-3 shrink-0 space-y-1.5 rounded-xl border border-border bg-surface-raised p-2.5 text-xs">
                        <div className="flex items-center justify-between">
                          <span className="inline-flex items-center gap-1 text-xs font-semibold text-text-primary">
                            <MessageSquarePlus className="h-3.5 w-3.5 text-accent" />
                            快速添加批注
                          </span>
                          <select
                            aria-label="批注类型"
                            value={quickAnnCategory}
                            onChange={(e) =>
                              setQuickAnnCategory(e.target.value as AnnotationCategory)
                            }
                            className="rounded-md border border-border bg-surface px-1.5 py-0.5 text-[0.75rem] text-text-primary outline-none"
                          >
                            <option value="style">文风润色</option>
                            <option value="logic">逻辑冲突</option>
                            <option value="plot">剧情修改</option>
                            <option value="memo">灵感备忘</option>
                          </select>
                        </div>
                        <input
                          type="text"
                          value={quickAnnQuote}
                          onChange={(e) => setQuickAnnQuote(e.target.value)}
                          placeholder="定位句段（可选，或在正文划词点「批注」）"
                          className="w-full rounded-lg border border-border bg-surface px-2.5 py-1 text-xs text-text-primary outline-none focus:border-accent"
                        />
                        <textarea
                          rows={2}
                          value={quickAnnBody}
                          onChange={(e) => setQuickAnnBody(e.target.value)}
                          placeholder="写下你的修改意见，攒齐后一键调度主控修改..."
                          className="w-full resize-none rounded-lg border border-border bg-surface p-2 text-xs text-text-primary outline-none focus:border-accent"
                        />
                        <div className="flex justify-end">
                          <button
                            type="button"
                            disabled={!activeTabRelPath || !quickAnnBody.trim()}
                            onClick={() => void handleQuickComposerSubmit()}
                            className="rounded-lg bg-accent-soft px-3 py-1 text-xs font-semibold text-accent hover:bg-accent hover:text-on-accent disabled:opacity-45"
                          >
                            添加至批注清单
                          </button>
                        </div>
                      </div>

                      {/* Filter Header */}
                      <div className="mb-2 flex shrink-0 flex-wrap items-center justify-between gap-1 text-xs">
                        <span className="whitespace-nowrap font-semibold text-text-secondary">
                          本章批注（{fileAnnotations.length}）
                        </span>
                        <div className="inline-flex shrink-0 rounded-lg border border-border bg-surface-raised p-0.5 text-[0.72rem]">
                          <button
                            type="button"
                            onClick={() => setAnnFilter('all')}
                            className={`whitespace-nowrap rounded px-2 py-0.5 ${
                              annFilter === 'all'
                                ? 'bg-accent text-on-accent'
                                : 'text-text-secondary'
                            }`}
                          >
                            全部
                          </button>
                          <button
                            type="button"
                            onClick={() => setAnnFilter('open')}
                            className={`whitespace-nowrap rounded px-2 py-0.5 ${
                              annFilter === 'open'
                                ? 'bg-accent text-on-accent'
                                : 'text-text-secondary'
                            }`}
                          >
                            未解决 ({unresolvedAnns.length})
                          </button>
                        </div>
                      </div>

                      {/* Annotation List */}
                      <div className="flex-1 space-y-2.5 overflow-y-auto pr-0.5">
                        {visibleAnnotations.length === 0 ? (
                          <div className="rounded-xl border border-dashed border-border p-6 text-center text-xs text-text-muted">
                            在中间编辑器划词点击「批注」，或使用上方快捷栏记录修改意见。
                          </div>
                        ) : (
                          visibleAnnotations.map((ann) => (
                            <div
                              key={ann.id}
                              className={`rounded-xl border p-3 text-xs transition ${
                                ann.resolved
                                  ? 'border-border/60 bg-surface/50 opacity-65'
                                  : 'border-border bg-surface-raised shadow-xs'
                              }`}
                            >
                              <div className="mb-1.5 flex items-center justify-between">
                                <span className="rounded bg-accent-soft px-1.5 py-0.5 text-[0.75rem] font-semibold text-accent">
                                  {CATEGORY_LABELS[ann.category]}
                                </span>
                                <div className="flex items-center gap-1">
                                  <button
                                    type="button"
                                    onClick={() => void handleResolveAnn(ann.id, !ann.resolved)}
                                    className="rounded px-1.5 py-0.5 text-[0.75rem] text-text-secondary hover:bg-surface"
                                  >
                                    {ann.resolved ? '重开' : '已解决'}
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => void handleDeleteAnn(ann.id)}
                                    className="rounded p-0.5 text-text-muted hover:text-danger"
                                  >
                                    <Trash2 className="h-3 w-3" />
                                  </button>
                                </div>
                              </div>

                              <div className="mb-1.5 truncate rounded bg-surface px-2 py-1 text-xs text-text-muted">
                                “{ann.quote}”
                              </div>
                              <p className="leading-relaxed text-text-primary">{ann.body}</p>

                              {ann.replies.map((rep) => (
                                <div
                                  key={rep.id}
                                  className="mt-1.5 rounded-lg bg-surface px-2 py-1 text-xs text-text-secondary"
                                >
                                  <span className="font-medium">{rep.author}：</span>
                                  {rep.body}
                                </div>
                              ))}

                              {replyTargetId === ann.id ? (
                                <div className="mt-2 flex gap-1">
                                  <input
                                    type="text"
                                    value={replyText}
                                    onChange={(e) => setReplyText(e.target.value)}
                                    onKeyDown={(e) => {
                                      if (e.nativeEvent.isComposing || e.keyCode === 229) return
                                      if (e.key === 'Enter') {
                                        e.preventDefault()
                                        void handleReplySubmit(ann.id)
                                      }
                                    }}
                                    placeholder="补充备注..."
                                    className="flex-1 rounded border border-border bg-surface px-2 py-1 text-xs outline-none"
                                  />
                                  <button
                                    type="button"
                                    onClick={() => void handleReplySubmit(ann.id)}
                                    className="rounded bg-accent px-2 py-1 text-xs text-on-accent"
                                  >
                                    保存
                                  </button>
                                </div>
                              ) : (
                                <div className="mt-2.5 flex items-center justify-between border-t border-border/60 pt-2">
                                  <button
                                    type="button"
                                    onClick={() => setReplyTargetId(ann.id)}
                                    className="inline-flex items-center gap-1 text-xs text-text-muted hover:text-text-primary"
                                  >
                                    <MessageSquare className="h-3 w-3" />
                                    备注
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => handoffAnnotationsToMainChat([ann])}
                                    className="inline-flex items-center gap-1 rounded-lg bg-accent-soft px-2.5 py-1 text-xs font-medium text-accent hover:bg-accent hover:text-on-accent"
                                  >
                                    <Sparkles className="h-3 w-3" />
                                    交主控修改
                                  </button>
                                </div>
                              )}
                            </div>
                          ))
                        )}
                      </div>

                      {/* Sticky Bottom Handoff CTA */}
                      <div className="mt-3 shrink-0 border-t border-border pt-3">
                        <button
                          type="button"
                          disabled={unresolvedAnns.length === 0}
                          onClick={() => handoffAnnotationsToMainChat(unresolvedAnns)}
                          className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl bg-gradient-to-r from-[#7855DA] to-[#684BD2] px-3.5 py-2.5 text-xs font-semibold text-white shadow-md transition hover:opacity-95 disabled:opacity-45"
                        >
                          <Wand2 className="h-3.5 w-3.5" />
                          <span>
                            一键按批注调度主控修改
                            {unresolvedAnns.length > 0 ? ` (${unresolvedAnns.length})` : ''}
                          </span>
                        </button>
                        <p className="mt-1.5 text-center text-[0.75rem] text-text-muted">
                          将自动打包本章未解决批注并切换回主对话台调度修改
                        </p>
                      </div>
                    </div>
                  )}

                  {/* Right Tab 2: LintReport Diagnostic Summary + Review Mechanism & History */}
                  {rightTab === 'review' && (
                    <div className="flex min-h-0 flex-1 flex-col overflow-hidden p-3.5 text-xs">
                      <div className="mb-3 shrink-0 space-y-2.5">
                        {/* Review Mode Selector */}
                        <div className="space-y-1.5 rounded-xl border border-border bg-surface-raised p-2.5">
                          <div className="flex items-center justify-between">
                            <span className="text-xs font-semibold text-text-secondary">
                              审查机制
                            </span>
                            <span className="text-xs font-semibold text-accent">
                              {reviewMode === 'self'
                                ? '自审'
                                : reviewMode === 'single'
                                  ? '单独审查'
                                  : '高级审查'}
                            </span>
                          </div>
                          <div className="grid grid-cols-3 gap-1">
                            {(['self', 'single', 'advanced'] as ReviewMode[]).map((m) => (
                              <button
                                key={m}
                                type="button"
                                title={
                                  m === 'self'
                                    ? '自审'
                                    : m === 'single'
                                      ? '单独审查'
                                      : '高级审查'
                                }
                                onClick={() => setReviewMode(m, true)}
                                className={`min-w-0 truncate whitespace-nowrap rounded-lg border px-1.5 py-1 text-[0.72rem] font-medium transition ${
                                  reviewMode === m
                                    ? 'border-accent bg-accent text-on-accent'
                                    : 'border-border bg-surface text-text-primary hover:border-accent/40'
                                }`}
                              >
                                {m === 'self'
                                  ? '自审'
                                  : m === 'single'
                                    ? isWbRightNarrow ? '单审' : '单独审查'
                                    : isWbRightNarrow ? '高审' : '高级审查'}
                              </button>
                            ))}
                          </div>
                          {reviewMode === 'advanced' && (
                            <div className="flex items-center gap-1.5 rounded-lg border border-amber-400/50 bg-amber-500/12 px-2 py-1 text-[0.72rem] text-amber-700 dark:text-amber-300">
                              <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-500" />
                              <span>高级审查会消耗较多 Token 额度</span>
                            </div>
                          )}
                        </div>

                        {/* Lint & Review Action Buttons */}
                        <div className="flex flex-wrap gap-1.5">
                          <button
                            type="button"
                            disabled={reviewBusy || !activeTabRelPath}
                            onClick={() => void handleRunLint()}
                            className="inline-flex min-w-[78px] flex-1 items-center justify-center gap-1 whitespace-nowrap rounded-xl border border-border bg-surface-raised px-2 py-1.5 text-xs font-medium text-text-primary hover:border-accent hover:text-accent disabled:opacity-45"
                          >
                            <Play className="h-3 w-3 shrink-0" />
                            <span>快速体检</span>
                          </button>
                          <button
                            type="button"
                            disabled={reviewBusy || !activeTabRelPath}
                            onClick={() => void handleRunChapterReview()}
                            className="inline-flex min-w-[78px] flex-1 items-center justify-center gap-1 whitespace-nowrap rounded-xl bg-accent-soft px-2 py-1.5 text-xs font-semibold text-accent hover:bg-accent hover:text-on-accent disabled:opacity-45"
                          >
                            <BookCheck className="h-3.5 w-3.5 shrink-0" />
                            <span>审查本章</span>
                          </button>
                          <button
                            type="button"
                            disabled={reviewBusy}
                            onClick={() => setFullBookModalOpen(true)}
                            className="inline-flex min-w-[78px] flex-1 items-center justify-center gap-1 whitespace-nowrap rounded-xl bg-gradient-to-r from-[#7855DA] to-[#684BD2] px-2 py-1.5 text-xs font-semibold text-white shadow-xs disabled:opacity-45"
                          >
                            <RefreshCw className={`h-3 w-3 shrink-0 ${reviewBusy ? 'animate-spin' : ''}`} />
                            <span>全文审查</span>
                          </button>
                        </div>
                      </div>

                      {/* Scrollable LintReport + Review History */}
                      <div className="flex-1 space-y-3 overflow-y-auto pr-0.5">
                        {/* LintReport Diagnostic Summary */}
                        {lintReport && lintReport.status !== 'not-run' && (
                          <div className="space-y-2 rounded-xl border border-accent/35 bg-surface-raised p-3">
                            <div className="flex items-center justify-between">
                              <span className="font-semibold text-text-primary">
                                最新体检诊断摘要
                              </span>
                              <span
                                className={`rounded-full px-2 py-0.5 text-[0.75rem] font-semibold ${
                                  lintReport.status === 'pass'
                                    ? 'bg-success-soft text-success'
                                    : lintReport.status === 'warn'
                                      ? 'bg-warning-soft text-warning'
                                      : 'bg-danger-soft text-danger'
                                }`}
                              >
                                {lintReport.status === 'pass'
                                  ? '通过'
                                  : lintReport.status === 'warn'
                                    ? '提醒'
                                    : '需修复'}
                              </span>
                            </div>

                            {Object.keys(lintReport.metrics || {}).length > 0 && (
                              <div className="flex flex-wrap gap-1.5">
                                {Object.entries(lintReport.metrics).map(([k, v]) => (
                                  <span
                                    key={k}
                                    className="rounded-lg border border-border bg-surface px-2 py-0.5 text-[0.75rem] text-text-secondary"
                                  >
                                    {k}: <strong className="text-text-primary">{String(v)}</strong>
                                  </span>
                                ))}
                              </div>
                            )}

                            {lintReport.issues.length > 0 ? (
                              <ul className="space-y-1 rounded-lg bg-surface p-2">
                                {lintReport.issues.slice(0, 8).map((iss, idx) => (
                                  <li
                                    key={idx}
                                    className="flex items-start gap-1.5 text-xs text-text-secondary"
                                  >
                                    <span
                                      className={`mt-0.5 shrink-0 rounded px-1 text-[0.72rem] font-semibold ${
                                        iss.severity === 'error'
                                          ? 'bg-danger-soft text-danger'
                                          : iss.severity === 'warn'
                                            ? 'bg-warning-soft text-warning'
                                            : 'bg-accent-soft text-accent'
                                      }`}
                                    >
                                      {iss.severity === 'error'
                                        ? '问题'
                                        : iss.severity === 'warn'
                                          ? '提醒'
                                          : '建议'}
                                    </span>
                                    <span>
                                      {iss.line ? `L${iss.line} ` : ''}
                                      {stripAgentMarkupForDisplay(iss.message)}
                                    </span>
                                  </li>
                                ))}
                              </ul>
                            ) : (
                              <div className="text-xs text-success">
                                未发现排版、AI 味或规则违规问题。
                              </div>
                            )}
                          </div>
                        )}

                        {/* Review History List */}
                        {reviewHistory.length === 0 ? (
                          <div className="rounded-xl border border-dashed border-border p-6 text-center text-text-muted">
                            暂无审查记录，可点击上方「快速体检」或「审查本章」。
                          </div>
                        ) : (
                          reviewHistory.map((entry) => (
                            <div
                              key={entry.id}
                              className="space-y-2 rounded-xl border border-border bg-surface-raised p-3"
                            >
                              <div className="flex items-center justify-between gap-2">
                                <div className="flex min-w-0 items-center gap-1.5">
                                  {entry.verdict === 'PASS' ? (
                                    <CheckCircle2 className="h-4 w-4 shrink-0 text-success" />
                                  ) : (
                                    <AlertCircle className="h-4 w-4 shrink-0 text-warning" />
                                  )}
                                  <span className="truncate font-semibold text-text-primary">
                                    {entry.targetLabel}
                                  </span>
                                </div>
                                <span
                                  className={`shrink-0 rounded-full px-2 py-0.5 text-[0.75rem] font-semibold ${
                                    entry.verdict === 'PASS'
                                      ? 'bg-success-soft text-success'
                                      : entry.verdict === 'WARN'
                                        ? 'bg-warning-soft text-warning'
                                        : 'bg-danger-soft text-danger'
                                  }`}
                                >
                                  {entry.verdict === 'PASS'
                                    ? '通过'
                                    : entry.verdict === 'WARN'
                                      ? '提醒'
                                      : '建议修订'}
                                </span>
                              </div>

                              <div className="flex flex-wrap items-center gap-1.5 text-[0.75rem] text-text-muted">
                                <span>{new Date(entry.createdAt).toLocaleString()}</span>
                                <span>·</span>
                                <span>
                                  {entry.scope === 'full-book'
                                    ? '全文审查'
                                    : entry.scope === 'chapter'
                                      ? '本章审查'
                                      : '快速体检'}
                                </span>
                                {entry.reviewerNames.length > 0 && (
                                  <>
                                    <span>·</span>
                                    <span>{entry.reviewerNames.join(' / ')}</span>
                                  </>
                                )}
                              </div>

                              <p className="text-xs leading-relaxed text-text-primary">
                                {stripAgentMarkupForDisplay(entry.summary)}
                              </p>

                              {entry.issues.length > 0 && (
                                <ul className="space-y-1 rounded-lg bg-surface p-2">
                                  {entry.issues.map((iss, idx) => (
                                    <li
                                      key={idx}
                                      className="flex items-start gap-1.5 text-xs text-text-secondary"
                                    >
                                      <span
                                        className={`mt-0.5 shrink-0 rounded px-1 text-[0.72rem] font-semibold ${
                                          iss.severity === 'error'
                                            ? 'bg-danger-soft text-danger'
                                            : iss.severity === 'warn'
                                              ? 'bg-warning-soft text-warning'
                                              : 'bg-accent-soft text-accent'
                                        }`}
                                      >
                                        {iss.severity === 'error'
                                          ? '问题'
                                          : iss.severity === 'warn'
                                            ? '提醒'
                                            : '建议'}
                                      </span>
                                      <span>{stripAgentMarkupForDisplay(iss.message)}</span>
                                    </li>
                                  ))}
                                </ul>
                              )}

                              {entry.issues.length > 0 && (
                                <div className="flex justify-end pt-0.5">
                                  <button
                                    type="button"
                                    onClick={() => handleHandoffReviewReport(entry)}
                                    className="inline-flex items-center gap-1 rounded-lg bg-accent-soft px-2.5 py-1 text-xs font-medium text-accent hover:bg-accent hover:text-on-accent"
                                  >
                                    <Wand2 className="h-3 w-3" />
                                    按此报告交主控修订
                                  </button>
                                </div>
                              )}
                            </div>
                          ))
                        )}
                      </div>
                    </div>
                  )}
                </aside>
              </Panel>
            </>
          )}
        </PanelGroup>
      </div>

      {/* New File Modal */}
      {newFileModal &&
        createPortal(
          <div
            onClick={() => setNewFileModal(false)}
            className="no-drag fixed inset-0 z-[80] flex items-center justify-center bg-black/40 p-4 backdrop-blur-xs"
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-sm rounded-2xl border border-border bg-surface p-4 shadow-xl"
            >
              <h3 className="text-sm font-semibold text-text-primary">新建文件</h3>
              <input
                type="text"
                value={newFileRelPath}
                onChange={(e) => setNewFileRelPath(e.target.value)}
                className="mt-3 w-full rounded-xl border border-border bg-surface-raised px-3 py-2 text-xs text-text-primary outline-none focus:border-accent"
              />
              <div className="mt-3 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setNewFileModal(false)}
                  className="rounded-lg border border-border px-3 py-1.5 text-xs text-text-secondary"
                >
                  取消
                </button>
                <button
                  type="button"
                  onClick={() => void handleCreateNewFile()}
                  className="rounded-lg bg-accent px-3 py-1.5 text-xs font-medium text-on-accent"
                >
                  创建
                </button>
              </div>
            </div>
          </div>,
          document.body
        )}

      <CreateChaptersModal
        open={outlineToProseRelPath !== null}
        outlineRelPath={outlineToProseRelPath || '大纲/01_故事架构.md'}
        onClose={() => setOutlineToProseRelPath(null)}
        onConfirm={async (opts) => {
          const targetRel = outlineToProseRelPath || '大纲/01_故事架构.md'
          setOutlineToProseRelPath(null)
          const goalDesc =
            opts.scope === 'full'
              ? `严格依据大纲 \`${targetRel}\` 撰写全本连续正文章节（使用单一作者保持文风统一）`
              : `严格依据大纲 \`${targetRel}\` 撰写本章正文（计划 ${opts.chapterCount} 章）`
          handleRouteGenerationToMainChat(
            targetRel,
            '基于大纲创建正文',
            `${goalDesc}${opts.extraNote ? `\n补充要求：${opts.extraNote}` : ''}`
          )
        }}
      />

      <AssetCompleteModal
        open={completeModalCat !== null}
        category={completeModalCat ?? 'world'}
        onClose={() => setCompleteModalCat(null)}
        onSubmit={handleCompleteAsset}
      />

      <VersionDrawer
        open={versionDrawerOpen}
        onClose={() => setVersionDrawerOpen(false)}
        onRestored={(restored) => {
          if (activeTabRelPath) {
            updateTabContent(activeTabRelPath, restored, true)
            toast.success('已从快照恢复（恢复前已自动备份当前版本）')
          }
        }}
      />

      <ExportModal
        open={exportModalOpen}
        isOpen={exportModalOpen}
        project={activeProject}
        projectRoot={activeProject.rootPath}
        projectTitle={activeProject.title}
        mode={activeProject.mode}
        onClose={() => setExportModalOpen(false)}
      />

      <AuditionModal
        open={auditionOpen}
        onClose={() => setAuditionOpen(false)}
        onAdoptText={(text, label) => {
          handleApplyTextAsDiff(text, `采纳双模试写对比方案：${label}`)
          setAuditionOpen(false)
        }}
      />

      <StoryBoardModal open={storyBoardOpen} onClose={() => setStoryBoardOpen(false)} />

      <FullBookReviewModal
        open={fullBookModalOpen}
        initialMode={reviewMode}
        busy={reviewBusy}
        onCancel={() => setFullBookModalOpen(false)}
        onConfirm={handleRunFullBookReview}
      />
    </div>
  )
}
