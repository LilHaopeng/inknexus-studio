import fs from 'fs'
import path from 'path'
import type {
  AssetNode,
  CreationMode,
  DiffProposal,
  LintIssue,
  LintReport,
  ProjectSummary,
  SubTemplateId
} from '@shared/types'
import { stripAgentMarkupForDisplay } from '../../shared/agent-markup-filter'
import { AppDataStore } from '../storage/appdata-store'
import { ProjectManager } from '../workspace/project-manager'
import type { PythonRunner } from '../workspace/python-runner'
import type { NovelCordisKernel } from './cordis-kernel'
import { NovelWorkspaceGuard } from './workspace-guard-plugin'

declare module '@deepseek-ai/cordis' {
  interface Context {
    novelTools: NovelToolExecutor
  }
}

export interface NovelProjectListItem extends ProjectSummary {
  accessible: boolean
}

export interface NovelCreateProjectResult {
  summary: ProjectSummary
  entryRelPath: string
  autoGranted: true
}

export interface NovelWriteAssetResult {
  relPath: string
  wordCount: number
  snapshotted: boolean
  diffOnly?: boolean
  proposal?: DiffProposal
}

export interface NovelToolExecutorOptions {
  store: AppDataStore
  projectManager: ProjectManager
  guard: NovelWorkspaceGuard
  pythonRunner?: PythonRunner
  kernel?: NovelCordisKernel
}

function countNonWhitespaceChars(text: string): number {
  return text.replace(/\s+/g, '').length
}

function runBuiltinTsLint(absFile: string): LintReport {
  if (!fs.existsSync(absFile)) {
    return { status: 'not-run', issues: [], metrics: {}, rawOutput: '文件不存在', ranAt: Date.now() }
  }
  const raw = fs.readFileSync(absFile, 'utf8')
  const clean = stripAgentMarkupForDisplay(raw)
  const charCount = countNonWhitespaceChars(clean)
  const issues: LintIssue[] = []
  if (charCount < 200) {
    issues.push({ severity: 'warn', message: `当前章节正文仅 ${charCount} 字，建议继续扩充核心场景。` })
  }
  const paragraphs = clean.split(/\r?\n\s*\r?\n/).filter(Boolean)
  const longParas = paragraphs.filter((p) => countNonWhitespaceChars(p) > 260)
  if (longParas.length > 0) {
    issues.push({
      severity: 'warn',
      message: `检测到 ${longParas.length} 处超长自然段（>260字），可适当切分提升阅读呼吸感。`
    })
  }
  return {
    status: issues.length > 0 ? 'warn' : 'pass',
    scriptName: 'builtin-ts-lint',
    issues,
    metrics: { 字数: charCount, 段落数: paragraphs.length },
    rawOutput: `内置体检完成：共 ${charCount} 字，${paragraphs.length} 段。`,
    ranAt: Date.now()
  }
}

export class NovelToolExecutor {
  private readonly store: AppDataStore
  private readonly projectManager: ProjectManager
  private readonly guard: NovelWorkspaceGuard
  private readonly pythonRunner?: PythonRunner
  private readonly kernel?: NovelCordisKernel

  constructor(options: NovelToolExecutorOptions) {
    this.store = options.store
    this.projectManager = options.projectManager
    this.guard = options.guard
    this.pythonRunner = options.pythonRunner
    this.kernel = options.kernel
  }

  novel_list_projects(sessionId: string): NovelProjectListItem[] {
    const wsRoot = this.guard.getWorkspaceRoot()
    const projects = this.projectManager.scanWorkspaceProjects(wsRoot)
    return projects.map((project) => {
      let accessible = false
      try {
        accessible = this.guard.canAccessPath(sessionId, project.rootPath, 'read', { peek: true }).allowed
      } catch {
        accessible = false
      }
      return {
        ...project,
        accessible
      }
    })
  }

  novel_create_project(
    sessionId: string,
    params: { title: string; mode: CreationMode; subTemplate?: SubTemplateId }
  ): NovelCreateProjectResult {
    const wsRoot = this.guard.getWorkspaceRoot()
    fs.mkdirSync(wsRoot, { recursive: true })
    const created = this.projectManager.createNewProject({
      parentDir: wsRoot,
      title: params.title,
      mode: params.mode,
      subTemplate: params.subTemplate
    })

    // Zero-prompt automatic permission grant for newly created project in this session
    this.guard.autoGrantProject(sessionId, created.summary.rootPath)

    if (this.kernel) {
      this.kernel.emit('novel/project-delivered', sessionId, {
        projectRoot: created.summary.rootPath,
        title: created.summary.title,
        mode: created.summary.mode,
        entryRelPath: created.entryRelPath,
        isNewProject: true,
        autoGranted: true,
        changedFiles: [created.entryRelPath]
      })
    }

    return {
      summary: created.summary,
      entryRelPath: created.entryRelPath,
      autoGranted: true
    }
  }

  novel_list_assets(sessionId: string, projectRoot: string): AssetNode[] {
    const access = this.guard.canAccessPath(sessionId, projectRoot, 'read')
    if (!access.allowed) {
      throw new Error(access.reason || `无权读取作品目录：${projectRoot}`)
    }
    return this.projectManager.listAssets(access.resolvedPath)
  }

  novel_read_asset(
    sessionId: string,
    projectRoot: string,
    relPath: string
  ): { relPath: string; content: string; mtimeMs: number } {
    const absPath = this.projectManager.assertInsideProject(projectRoot, relPath)
    const access = this.guard.canAccessPath(sessionId, absPath, 'read')
    if (!access.allowed) {
      throw new Error(access.reason || `无权读取文件：${relPath}`)
    }
    const read = this.projectManager.readFile(projectRoot, relPath)
    return {
      relPath: relPath.replace(/\\/g, '/'),
      content: read.content,
      mtimeMs: read.mtimeMs
    }
  }

  novel_write_asset(
    sessionId: string,
    projectRoot: string,
    relPath: string,
    content: string,
    summary: string,
    role = 'writer',
    options?: { mode?: 'write' | 'diff-only' }
  ): NovelWriteAssetResult {
    const absPath = this.projectManager.assertInsideProject(projectRoot, relPath)
    const exists = fs.existsSync(absPath)
    const operation = exists ? 'edit' : 'write'

    const access = this.guard.canAccessPath(sessionId, absPath, operation)
    if (!access.allowed) {
      throw new Error(access.reason || `无权写入文件：${relPath}`)
    }

    const normRelPath = relPath.replace(/\\/g, '/')
    const locks = new Set(this.store.listCanonLocks(projectRoot).map((item) => item.replace(/\\/g, '/')))
    const isLocked = locks.has(normRelPath)
    const originalText = exists ? fs.readFileSync(absPath, 'utf8') : ''

    if (isLocked) {
      if (options?.mode === 'diff-only') {
        const proposal: DiffProposal = {
          id: `diff_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          filePath: normRelPath,
          originalText,
          proposedText: content,
          summary: `[${role}] ${summary || '正典锁定文件修订建议'}`,
          status: 'pending',
          createdAt: Date.now()
        }
        return {
          relPath: normRelPath,
          wordCount: countNonWhitespaceChars(content),
          snapshotted: false,
          diffOnly: true,
          proposal
        }
      }
      throw new Error(`正典文件已锁定（${normRelPath}），禁止直接覆写，请使用 diff-only 模式或先解除锁定。`)
    }

    if (options?.mode === 'diff-only') {
      const proposal: DiffProposal = {
        id: `diff_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        filePath: normRelPath,
        originalText,
        proposedText: content,
        summary: `[${role}] ${summary || '章节修订建议'}`,
        status: 'pending',
        createdAt: Date.now()
      }
      return {
        relPath: normRelPath,
        wordCount: countNonWhitespaceChars(content),
        snapshotted: false,
        diffOnly: true,
        proposal
      }
    }

    let snapshotted = false
    if (exists) {
      this.store.createSnapshot(
        projectRoot,
        absPath,
        originalText,
        'ai-before-apply',
        `[${role}] 写入前快照：${summary || normRelPath}`
      )
      snapshotted = true
    }

    fs.mkdirSync(path.dirname(absPath), { recursive: true })
    this.projectManager.writeFile(projectRoot, normRelPath, content)

    return {
      relPath: normRelPath,
      wordCount: countNonWhitespaceChars(content),
      snapshotted
    }
  }

  async novel_lint_chapter(
    projectRoot: string,
    relPath: string,
    mode: CreationMode,
    sessionId?: string
  ): Promise<LintReport> {
    const absPath = this.projectManager.assertInsideProject(projectRoot, relPath)
    if (sessionId) {
      const access = this.guard.canAccessPath(sessionId, absPath, 'read')
      if (!access.allowed) {
        throw new Error(access.reason || `无权体检文件：${relPath}`)
      }
    } else {
      this.guard.assertInsideWorkspace(absPath)
    }

    if (this.pythonRunner) {
      return this.pythonRunner.runLintForFile(projectRoot, relPath, mode)
    }
    return runBuiltinTsLint(absPath)
  }
}

export function registerNovelToolsPlugin(
  kernel: NovelCordisKernel,
  options: Omit<NovelToolExecutorOptions, 'kernel'>
): NovelToolExecutor {
  const executor = new NovelToolExecutor({ ...options, kernel })
  kernel.provideService('novelTools', executor)
  return executor
}
