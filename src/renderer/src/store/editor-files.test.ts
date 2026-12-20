import { afterEach, expect, it, vi } from 'vitest'
import type { ProjectSummary } from '@shared/types'
import { flushEditor, reloadEditorFile, saveEditorFile } from './editor-files'
import { useStudioStore } from './useStudioStore'

const get = useStudioStore.getState
const first = '正文/第001章.md'
function open(name: string): ProjectSummary {
  const project: ProjectSummary = {
    id: name, rootPath: name, title: name, tags: [], mode: 'long-novel', category: 'long-novel',
    chapterCount: 1, wordCount: 1000, lastModified: 0
  }
  get().setActiveProject(project)
  const content = name + '原文'
  get().openOrFocusTab({ relPath: first, name: '第一章', content, savedContent: content, dirty: false, locked: false })
  return project
}

afterEach(() => {
  vi.unstubAllGlobals()
  useStudioStore.setState(useStudioStore.getInitialState(), true)
})

it('isolates same-name chapters and stale callbacks across books', async () => {
  let finish!: () => void
  const writeFile = vi.fn(() => new Promise<void>((resolve) => { finish = resolve }))
  vi.stubGlobal('window', { inknexus: { projects: { writeFile } } })
  const a = open('甲')
  get().updateTabContent(first, '甲第一版')
  const saving = saveEditorFile(a, first)
  await Promise.resolve()
  get().updateTabContent(first, '甲第二版')
  open('乙')
  finish()
  await saving
  expect(get().openTabs[0]).toMatchObject({ projectId: '乙', content: '乙原文', dirty: false })
  expect(writeFile).toHaveBeenCalledWith('甲', first, '甲第一版', true, '甲原文')
  open('甲')
  expect(get().openTabs[0]).toMatchObject({ content: '甲第二版', savedContent: '甲第一版', dirty: true })
})

it('serializes a slow save, subsequent typing and a close request', async () => {
  let finish!: () => void
  const writeFile = vi.fn().mockImplementationOnce(() => new Promise<void>((resolve) => { finish = resolve }))
    .mockResolvedValueOnce({})
  vi.stubGlobal('window', { inknexus: { projects: { writeFile } } })
  const book = open('慢保存')
  get().updateTabContent(first, '第一次')
  const saving = saveEditorFile(book, first)
  await Promise.resolve()
  get().updateTabContent(first, '第二次')
  const flushing = flushEditor()
  get().closeTab(first)
  expect(get().openTabs[0].content).toBe('第二次')
  expect(writeFile).toHaveBeenCalledTimes(1)
  finish()
  await saving
  expect(await flushing).toBe(true)
  expect(writeFile).toHaveBeenLastCalledWith(book.rootPath, first, '第二次', false, '第一次')
  expect(get().openTabs[0]).toMatchObject({ content: '第二次', dirty: false })
  get().closeTab(first)
  expect(get().openTabs).toHaveLength(0)
})

it('reloads clean files and retains local changes after a write failure', async () => {
  const book = open('重载')
  const readFile = vi.fn().mockResolvedValue({ content: '版本二' })
  const writeFile = vi.fn().mockRejectedValue(new Error('写入失败'))
  vi.stubGlobal('window', { inknexus: { projects: { readFile, writeFile } } })
  await reloadEditorFile(book, first, true)
  expect(get().openTabs[0]).toMatchObject({ content: '版本二', dirty: false })
  get().updateTabContent(first, '手改')
  await expect(saveEditorFile(book, first)).rejects.toThrow('写入失败')
  get().closeTab(first)
  expect(get().openTabs[0]).toMatchObject({ content: '手改', dirty: true })
})
