import { useEffect, useRef } from 'react'
import { toast } from 'sonner'
import type { ProjectSummary } from '@shared/types'
import { useStudioStore, type OpenDocTab } from './useStudioStore'

const state = useStudioStore.getState
const pending = new Map<string, Promise<void>>()
const snapshots = new Map<string, number>()
const key = (project: ProjectSummary, relPath: string) => project.id + '/' + relPath

function currentTab(project: ProjectSummary, relPath: string) {
  const s = state()
  return s.activeProject?.id === project.id
    ? s.openTabs.find((t) => t.projectId === project.id && t.relPath === relPath)
    : undefined
}

async function serialized(project: ProjectSummary, relPath: string, run: () => Promise<void>) {
  const id = key(project, relPath)
  const previous = pending.get(id)
  const task = (previous ?? Promise.resolve()).then(run)
  pending.set(id, task)
  try {
    await task
  } finally {
    if (pending.get(id) === task) pending.delete(id)
  }
}

export function saveEditorFile(project: ProjectSummary, relPath: string, manual = false) {
  return serialized(project, relPath, async () => {
    const tab = currentTab(project, relPath)
    if (!tab?.dirty) return
    if (tab.locked) throw new Error('该文件已锁定，未保存的编辑仍在标签中。')
    const empty = !tab.content.trim() && Boolean(tab.savedContent.trim())
    if (empty && (!manual || !window.confirm('确认清空此文件的内容？清空前将保存原稿快照。'))) {
      throw new Error('空稿未写入，请手动保存以确认清空，或恢复原文。')
    }
    const id = key(project, relPath)
    const backup = manual || (snapshots.get(id) ?? 0) + 180_000 < Date.now()
    await window.inknexus.projects.writeFile(project.rootPath, relPath, tab.content, backup, tab.savedContent)
    if (backup) snapshots.set(id, Date.now())
    state().updateTabContent(relPath, tab.content, true, project.id, tab.revision ?? 0)
  })
}

export function reportSaveError(err: unknown) {
  toast.error(err instanceof Error ? err.message : String(err))
}

export async function flushEditor(): Promise<boolean> {
  const { activeProject, openTabs } = state()
  if (!activeProject) return true
  try {
    await Promise.all(openTabs.map((t) => saveEditorFile(activeProject, t.relPath)))
    if (state().activeProject?.id !== activeProject.id) return false
    if (state().openTabs.some((t) => t.dirty)) throw new Error('仍有新修改，保存完成后请重试。')
    return true
  } catch (err) {
    reportSaveError(err)
    return false
  }
}

export function useEditorAutosave(project: ProjectSummary | null, tabs: OpenDocTab[]) {
  const timers = useRef(new Map<string, { revision: number; timer: ReturnType<typeof setTimeout> }>())
  useEffect(() => {
    const active = new Set<string>()
    for (const tab of tabs) {
      if (!project || !tab.dirty || tab.locked || !tab.content.trim()) continue
      const id = key(project, tab.relPath)
      const revision = tab.revision ?? 0
      active.add(id)
      const existing = timers.current.get(id)
      if (existing?.revision === revision) continue
      if (existing) clearTimeout(existing.timer)
      const timer = setTimeout(() => {
        void saveEditorFile(project, tab.relPath).catch(reportSaveError)
      }, 1000)
      timers.current.set(id, { revision, timer })
    }
    for (const [id, item] of timers.current) {
      if (active.has(id)) continue
      clearTimeout(item.timer)
      timers.current.delete(id)
    }
  }, [project, tabs])
  useEffect(() => () => {
    timers.current.forEach(({ timer }) => clearTimeout(timer))
    timers.current.clear()
    void flushEditor()
  }, [])
}

export function guardWindowExit(event: BeforeUnloadEvent) {
  if (!pending.size && !state().openTabs.some((tab) => tab.dirty)) return
  event.preventDefault()
  event.returnValue = false
  void flushEditor().then((ok) => {
    if (ok && !pending.size) void window.inknexus.window.confirmClose('exit', false)
  })
}

export async function reloadEditorFile(project: ProjectSummary, relPath: string, explicit = false) {
  return serialized(project, relPath, async () => {
    const tab = currentTab(project, relPath)
    if (!tab) return
    const { content } = await window.inknexus.projects.readFile(project.rootPath, relPath)
    if (content === tab.savedContent || currentTab(project, relPath) !== tab) return
    if (tab.dirty) {
      if (!explicit || !window.confirm('文件已有外部修改。是否把本地编辑存为快照，改为显示磁盘新版？')) return
      await window.inknexus.snapshots.create(project.rootPath, relPath, tab.content, 'manual', '重新加载前的未保存草稿')
    }
    state().updateTabContent(relPath, content, true, project.id, tab.revision ?? 0)
  })
}

export async function applyEditorRevision(project: ProjectSummary, relPath: string, text: string) {
  const proposal = state().pendingProposal
  if (!proposal || proposal.filePath !== relPath || !text.trim()) throw new Error('请确认当前修订内容有效。')
  await saveEditorFile(project, relPath)
  await serialized(project, relPath, async () => {
    const tab = currentTab(project, relPath)
    if (!tab || tab.dirty || state().pendingProposal?.id !== proposal.id || tab.content !== proposal.originalText) {
      throw new Error('原稿已变化，请重新核对修订建议。')
    }
    await window.inknexus.projects.writeFile(project.rootPath, relPath, text, true, tab.savedContent)
    state().updateTabContent(relPath, text, true, project.id, tab.revision ?? 0)
    if (state().pendingProposal?.id === proposal.id) state().setPendingProposal(null)
  })
}

export async function restoreEditorSnapshot(project: ProjectSummary, relPath: string, snapshotId: string) {
  await saveEditorFile(project, relPath)
  await serialized(project, relPath, async () => {
    const tab = currentTab(project, relPath)
    if (!tab || tab.dirty) throw new Error('当前文件已变化，请重新确认。')
    const text = await window.inknexus.snapshots.restore(project.rootPath, relPath, snapshotId, tab.savedContent)
    state().updateTabContent(relPath, text, true, project.id, tab.revision ?? 0)
  })
}
