import fs from 'fs'
import os from 'os'
import path from 'path'
import crypto from 'crypto'
import { retainedJobs } from '../swarm/queue-history'
import { relocatedFile, remapProjectCards } from './project-move'
import type {
  AgentSessionRecord,
  AnnotationReply,
  AnnotationThread,
  AppConfig,
  AppDataStorageReport,
  ChatImageAttachment,
  ChatMessage,
  ImageMediaType,
  ProjectStorageBreakdown,
  ProjectSummary,
  RadarTrendAnalysis,
  ReasoningLevel,
  ReviewHistoryEntry,
  SnapshotRecord,
  StorageScope,
  SwarmJob,
  WebSearchProviderId,
  WebSearchSettingsSummary
} from '@shared/types'

export interface SecretVault {
  encrypt(plain: string): string
  decrypt(cipher: string): string
}

export const fallbackSecretVault: SecretVault = {
  encrypt: (plain: string) => Buffer.from(plain, 'utf8').toString('base64'),
  decrypt: (cipher: string) => Buffer.from(cipher, 'base64').toString('utf8')
}

export function resolveDefaultWorkspaceRoot(): string {
  const exeBase = path.basename(process.execPath || '').toLowerCase()
  const isPackagedExe =
    Boolean(process.execPath) &&
    exeBase !== 'electron.exe' &&
    exeBase !== 'node.exe' &&
    !exeBase.startsWith('node') &&
    !(process as unknown as { defaultApp?: boolean }).defaultApp
  if (isPackagedExe) {
    return path.join(path.dirname(process.execPath), 'Contents')
  }
  const devWorkspace = process.env.INKNEXUS_DEV_WORKSPACE?.trim()
  if (devWorkspace && fs.existsSync(devWorkspace)) {
    return devWorkspace
  }
  return path.join(os.homedir(), 'Documents', 'InkNexus', 'Contents')
}

/**
 * Ensures the workspace root and its 4 standard category subdirectories exist
 * without crashing on permission-restricted folders.
 */
export function ensureContentsStructureSafe(rootDir: string): { ok: boolean; error?: string } {
  const clean = (rootDir || '').trim()
  if (!clean) {
    return { ok: false, error: '工作目录路径不能为空' }
  }
  try {
    fs.mkdirSync(clean, { recursive: true })
    for (const sub of ['长文小说', '短篇网文', 'AI剧本', '未分类']) {
      fs.mkdirSync(path.join(clean, sub), { recursive: true })
    }
    return { ok: true }
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code
    const raw = err instanceof Error ? err.message : String(err)
    const msg =
      code === 'EACCES' || code === 'EPERM' || code === 'EROFS'
        ? `无写入权限，无法创建工作目录（${clean}）：${raw}`
        : `无法初始化工作目录（${clean}）：${raw}`
    return { ok: false, error: msg }
  }
}

export function ensureContentsStructure(rootDir: string): void {
  ensureContentsStructureSafe(rootDir)
}

export const DEFAULT_CONFIG: AppConfig = {
  theme: 'aurora-light',
  editorReadTheme: 'default',
  effectsMode: 'full',
  workspaceRoot: resolveDefaultWorkspaceRoot(),
  permissionMode: 'diff-review',
  defaultAgentId: '',
  defaultModel: '',
  defaultReasoning: 'high',
  defaultReviewMode: 'single',
  defaultWorldOutlineReviewPolicy: 'follow',
  defaultProseReviewTiming: 'after-complete',
  maxSwarmConcurrency: 3,
  fontFamily: 'serif',
  fontSize: 18,
  lineHeight: 1.9,
  firstLineIndent: true,
  wordGoalPerChapter: 3000,
  maxSnapshotsPerFile: 40,
  closeBehavior: 'ask',
  autoUpdate: false,
  uiScale: 'comfortable',
  cliContextWindows: {},
  onboardingCompleted: false,
  webSearchEnabled: false,
  webSearchProvider: 'auto',
  busySendMode: 'queue'
}

export function hashProjectId(projectRoot: string): string {
  const normalized = path.resolve(projectRoot).toLowerCase()
  return crypto.createHash('sha256').update(normalized).digest('hex').slice(0, 16)
}

function safeReadJson<T>(filePath: string, fallback: T): T {
  try {
    if (!fs.existsSync(filePath)) return fallback
    const raw = fs.readFileSync(filePath, 'utf8')
    return JSON.parse(raw) as T
  } catch {
    return fallback
  }
}

function atomicWriteJson(filePath: string, data: unknown, compact = false): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  const tmp = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 6)}.tmp`
  fs.writeFileSync(tmp, compact ? JSON.stringify(data) : JSON.stringify(data, null, 2), 'utf8')
  fs.renameSync(tmp, filePath)
}

function dirSizeBytes(dirPath: string): number {
  if (!fs.existsSync(dirPath)) return 0
  let total = 0
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const full = path.join(dirPath, entry.name)
    if (entry.isDirectory()) {
      total += dirSizeBytes(full)
    } else if (entry.isFile()) {
      total += fs.statSync(full).size
    }
  }
  return total
}

function fileSizeBytes(filePath: string): number {
  try {
    return fs.existsSync(filePath) ? fs.statSync(filePath).size : 0
  } catch {
    return 0
  }
}

export function copyDirRecursiveSync(src: string, dest: string): void {
  fs.mkdirSync(dest, { recursive: true })
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const srcPath = path.join(src, entry.name)
    const destPath = path.join(dest, entry.name)
    if (entry.isDirectory()) {
      copyDirRecursiveSync(srcPath, destPath)
    } else if (entry.isFile()) {
      fs.copyFileSync(srcPath, destPath)
    }
  }
}

export class AppDataStore {
  public readonly rootDir: string
  private readonly vault: SecretVault
  private configCache: { mtimeMs: number; size: number; value: AppConfig } | null = null
  private projectsIndexCache: { mtimeMs: number; size: number; value: ProjectSummary[] } | null = null
  private ensuredDefaultRoots = new Set<string>()

  constructor(options?: { rootDir?: string; vault?: SecretVault }) {
    this.rootDir = options?.rootDir ?? path.join(process.env.APPDATA || process.cwd(), 'InkNexusStudio')
    this.vault = options?.vault ?? fallbackSecretVault
    fs.mkdirSync(this.rootDir, { recursive: true })
  }

  private get configPath(): string {
    return path.join(this.rootDir, 'config.json')
  }

  private get secretsPath(): string {
    return path.join(this.rootDir, 'secrets.vault')
  }

  private get projectsIndexPath(): string {
    return path.join(this.rootDir, 'projects-index.json')
  }

  private get swarmHistoryPath(): string {
    return path.join(this.rootDir, 'swarm', 'queue-history.json')
  }

  private projectDir(projectRoot: string): string {
    return path.join(this.rootDir, 'projects', hashProjectId(projectRoot))
  }

  private projectDirById(projectId: string): string {
    if (!/^[a-f0-9]{16}$/.test(projectId)) {
      throw new Error(`Invalid projectId: ${projectId}`)
    }
    return path.join(this.rootDir, 'projects', projectId)
  }

  getConfig(): AppConfig {
    try {
      if (this.configCache && fs.existsSync(this.configPath)) {
        const st = fs.statSync(this.configPath)
        if (st.mtimeMs === this.configCache.mtimeMs && st.size === this.configCache.size) {
          return { ...this.configCache.value }
        }
      }
    } catch {
      // Fall through to full read
    }
    const saved = safeReadJson<Partial<AppConfig>>(this.configPath, {})
    const merged = { ...DEFAULT_CONFIG, ...saved }
    const fallbackRoot = resolveDefaultWorkspaceRoot()
    if (!merged.workspaceRoot) {
      merged.workspaceRoot = fallbackRoot
      atomicWriteJson(this.configPath, merged)
    }
    const normalizedRoot = path.resolve(merged.workspaceRoot).toLowerCase()
    if (
      normalizedRoot === path.resolve(fallbackRoot).toLowerCase() &&
      !this.ensuredDefaultRoots.has(normalizedRoot)
    ) {
      ensureContentsStructure(merged.workspaceRoot)
      this.ensuredDefaultRoots.add(normalizedRoot)
    }
    try {
      if (fs.existsSync(this.configPath)) {
        const st = fs.statSync(this.configPath)
        this.configCache = { mtimeMs: st.mtimeMs, size: st.size, value: { ...merged } }
      }
    } catch {
      this.configCache = null
    }
    return merged
  }

  saveConfig(partial: Partial<AppConfig>): AppConfig {
    const prev = this.getConfig()
    const trimmedWs = typeof partial.workspaceRoot === 'string' ? partial.workspaceRoot.trim() : undefined
    const next: AppConfig = {
      ...prev,
      ...partial,
      ...(trimmedWs !== undefined ? { workspaceRoot: trimmedWs || prev.workspaceRoot } : {})
    }
    atomicWriteJson(this.configPath, next)
    try {
      const st = fs.statSync(this.configPath)
      this.configCache = { mtimeMs: st.mtimeMs, size: st.size, value: { ...next } }
    } catch {
      this.configCache = null
    }
    if (trimmedWs && next.workspaceRoot) {
      const dirRes = ensureContentsStructureSafe(next.workspaceRoot)
      if (!dirRes.ok) {
        console.warn('[AppDataStore]', dirRes.error)
      }
    }
    return next
  }

  // --- Encrypted Secrets Vault ---
  getApiSecrets(): Record<
    string,
    {
      apiKey: string
      endpointId?: string
      baseUrl?: string
      models?: string[]
      supportedReasoning?: ReasoningLevel[]
      contextWindowTokens?: number
      enabled?: boolean
    }
  > {
    const raw = safeReadJson<
      Record<
        string,
        {
          encryptedKey?: string
          endpointId?: string
          baseUrl?: string
          models?: string[]
          supportedReasoning?: ReasoningLevel[]
          contextWindowTokens?: number
          enabled?: boolean
        }
      >
    >(this.secretsPath, {})
    const out: Record<
      string,
      {
        apiKey: string
        endpointId?: string
        baseUrl?: string
        models?: string[]
        supportedReasoning?: ReasoningLevel[]
        contextWindowTokens?: number
        enabled?: boolean
      }
    > = {}
    for (const [id, entry] of Object.entries(raw)) {
      if (id.startsWith('__websearch_')) continue
      let apiKey = ''
      if (entry.encryptedKey) {
        try {
          apiKey = this.vault.decrypt(entry.encryptedKey)
        } catch {
          apiKey = ''
        }
      }
      out[id] = {
        apiKey,
        endpointId: entry.endpointId,
        baseUrl: entry.baseUrl,
        models: entry.models,
        supportedReasoning: Array.isArray(entry.supportedReasoning) && entry.supportedReasoning.length > 0
          ? entry.supportedReasoning
          : undefined,
        contextWindowTokens:
          typeof entry.contextWindowTokens === 'number' &&
          Number.isFinite(entry.contextWindowTokens) &&
          entry.contextWindowTokens > 0
            ? Math.round(entry.contextWindowTokens)
            : undefined,
        enabled: entry.enabled
      }
    }
    return out
  }

  saveApiSecret(
    presetId: string,
    payload: {
      apiKey?: string
      endpointId?: string
      baseUrl?: string
      models?: string[]
      supportedReasoning?: ReasoningLevel[] | null
      contextWindowTokens?: number | null
      enabled?: boolean
    }
  ): void {
    const raw = safeReadJson<
      Record<
        string,
        {
          encryptedKey?: string
          endpointId?: string
          baseUrl?: string
          models?: string[]
          supportedReasoning?: ReasoningLevel[]
          contextWindowTokens?: number
          enabled?: boolean
        }
      >
    >(this.secretsPath, {})
    const prev = raw[presetId] ?? {}
    const nextEntry = {
      ...prev,
      ...(payload.apiKey !== undefined
        ? { encryptedKey: payload.apiKey ? this.vault.encrypt(payload.apiKey) : '' }
        : {}),
      ...(payload.endpointId !== undefined ? { endpointId: payload.endpointId } : {}),
      ...(payload.baseUrl !== undefined ? { baseUrl: payload.baseUrl } : {}),
      ...(payload.models !== undefined ? { models: payload.models } : {}),
      ...(payload.enabled !== undefined ? { enabled: payload.enabled } : {})
    }
    if (payload.supportedReasoning !== undefined) {
      if (Array.isArray(payload.supportedReasoning) && payload.supportedReasoning.length > 0) {
        nextEntry.supportedReasoning = payload.supportedReasoning
      } else {
        delete nextEntry.supportedReasoning
      }
    }
    if (payload.contextWindowTokens !== undefined) {
      if (
        typeof payload.contextWindowTokens === 'number' &&
        Number.isFinite(payload.contextWindowTokens) &&
        payload.contextWindowTokens > 0
      ) {
        nextEntry.contextWindowTokens = Math.round(payload.contextWindowTokens)
      } else {
        delete nextEntry.contextWindowTokens
      }
    }
    raw[presetId] = nextEntry
    atomicWriteJson(this.secretsPath, raw)
  }

  // --- Encrypted Web Search Engine Keys ---
  getWebSearchKeys(): { tavily?: string; serper?: string; bocha?: string } {
    const raw = safeReadJson<Record<string, { encryptedKey?: string }>>(this.secretsPath, {})
    const decryptSlot = (slot: string): string | undefined => {
      const enc = raw[slot]?.encryptedKey
      if (!enc) return undefined
      try {
        const plain = this.vault.decrypt(enc).trim()
        return plain || undefined
      } catch {
        return undefined
      }
    }
    return {
      tavily: decryptSlot('__websearch_tavily__'),
      serper: decryptSlot('__websearch_serper__'),
      bocha: decryptSlot('__websearch_bocha__')
    }
  }

  getWebSearchSummary(): WebSearchSettingsSummary {
    const cfg = this.getConfig()
    const keys = this.getWebSearchKeys()
    return {
      provider: cfg.webSearchProvider ?? 'auto',
      hasTavilyKey: Boolean(keys.tavily),
      hasSerperKey: Boolean(keys.serper),
      hasBochaKey: Boolean(keys.bocha)
    }
  }

  saveWebSearchSettings(patch: {
    provider?: WebSearchProviderId
    tavilyKey?: string
    serperKey?: string
    bochaKey?: string
  }): WebSearchSettingsSummary {
    if (patch.provider) {
      this.saveConfig({ webSearchProvider: patch.provider })
    }
    const raw = safeReadJson<Record<string, { encryptedKey?: string }>>(this.secretsPath, {})
    let changed = false
    const applyKey = (slot: string, value?: string) => {
      if (value === undefined) return
      const trimmed = value.trim()
      if (!trimmed) {
        delete raw[slot]
      } else {
        raw[slot] = { encryptedKey: this.vault.encrypt(trimmed) }
      }
      changed = true
    }
    applyKey('__websearch_tavily__', patch.tavilyKey)
    applyKey('__websearch_serper__', patch.serperKey)
    applyKey('__websearch_bocha__', patch.bochaKey)
    if (changed) {
      atomicWriteJson(this.secretsPath, raw)
    }
    return this.getWebSearchSummary()
  }

  // --- Project Index ---
  listIndexedProjects(): ProjectSummary[] {
    try {
      if (this.projectsIndexCache && fs.existsSync(this.projectsIndexPath)) {
        const st = fs.statSync(this.projectsIndexPath)
        if (st.mtimeMs === this.projectsIndexCache.mtimeMs && st.size === this.projectsIndexCache.size) {
          return this.projectsIndexCache.value.map((p) => ({ ...p }))
        }
      }
    } catch {
      // Fall through to disk read
    }
    const list = safeReadJson<ProjectSummary[]>(this.projectsIndexPath, [])
    try {
      if (fs.existsSync(this.projectsIndexPath)) {
        const st = fs.statSync(this.projectsIndexPath)
        this.projectsIndexCache = {
          mtimeMs: st.mtimeMs,
          size: st.size,
          value: list.map((p) => ({ ...p }))
        }
      } else {
        this.projectsIndexCache = null
      }
    } catch {
      this.projectsIndexCache = null
    }
    return list
  }

  private writeIndexedProjects(list: ProjectSummary[]): void {
    atomicWriteJson(this.projectsIndexPath, list)
    try {
      const st = fs.statSync(this.projectsIndexPath)
      this.projectsIndexCache = {
        mtimeMs: st.mtimeMs,
        size: st.size,
        value: list.map((p) => ({ ...p }))
      }
    } catch {
      this.projectsIndexCache = null
    }
  }

  upsertIndexedProject(summary: ProjectSummary): void {
    this.upsertIndexedProjects([summary])
  }

  upsertIndexedProjects(summaries: ProjectSummary[]): void {
    if (summaries.length === 0) return
    const list = this.listIndexedProjects()
    let changed = false
    for (const summary of summaries) {
      const targetRoot = path.resolve(summary.rootPath).toLowerCase()
      const idx = list.findIndex(
        (p) => p.id === summary.id || path.resolve(p.rootPath).toLowerCase() === targetRoot
      )
      if (idx >= 0) {
        const merged = { ...list[idx], ...summary }
        if (JSON.stringify(list[idx]) !== JSON.stringify(merged)) {
          list[idx] = merged
          changed = true
        }
      } else {
        list.unshift(summary)
        changed = true
      }
    }
    if (changed) {
      this.writeIndexedProjects(list)
    }
  }

  removeIndexedProject(projectId: string): void {
    const list = this.listIndexedProjects().filter((p) => p.id !== projectId)
    this.writeIndexedProjects(list)
  }

  hasProjectData(projectRoot: string): boolean {
    return fs.existsSync(this.projectDir(projectRoot))
  }

  migrateProjectDir(oldRoot: string, newRoot: string): void {
    const oldId = hashProjectId(oldRoot)
    const newId = hashProjectId(newRoot)
    if (oldId === newId) return
    const oldDir = this.projectDirById(oldId)
    const newDir = this.projectDirById(newId)
    if (fs.existsSync(newDir)) throw new Error('目标已有作品记录，请重新选择分类。')
    if (fs.existsSync(oldDir)) {
      fs.mkdirSync(path.dirname(newDir), { recursive: true })
      copyDirRecursiveSync(oldDir, newDir)
      // Old releases used absolute paths. Rebind them before dropping the old metadata.
      const snapshots = this.listSnapshots(newRoot).map((snap) => ({
        ...snap, filePath: relocatedFile(oldRoot, newRoot, snap.filePath)
      }))
      if (snapshots.length) atomicWriteJson(this.snapshotsMetaPath(newRoot), snapshots)
      const annotations = this.listAnnotations(oldRoot)
      if (annotations.length) atomicWriteJson(this.annotationsPath(newRoot), annotations)
      const history = this.getChatMessages(oldRoot)
      if (remapProjectCards(history, oldRoot, newRoot)) this.saveChatMessages(newRoot, history)
    }
    const next = this.listIndexedProjects().map((p) =>
      p.id === oldId ? { ...p, id: newId, rootPath: path.resolve(newRoot) } : p
    )
    this.writeIndexedProjects(next)
    if (fs.existsSync(oldDir)) {
      try { fs.rmSync(oldDir, { recursive: true, force: true }) }
      catch (err) { console.warn('旧项目元数据暂时保留', err) }
    }
  }

  // --- Annotations ---
  private annotationsPath(projectRoot: string): string {
    return path.join(this.projectDir(projectRoot), 'annotations.json')
  }

  private annotationPath(projectRoot: string, value: string): string {
    const rel = path.relative(projectRoot, path.resolve(projectRoot, value)).replace(/\\/g, '/')
    return rel.startsWith('../') || path.isAbsolute(rel) ? value : rel
  }

  listAnnotations(projectRoot: string, filePath?: string): AnnotationThread[] {
    const all = safeReadJson<AnnotationThread[]>(this.annotationsPath(projectRoot), [])
      .map((a) => ({ ...a, filePath: this.annotationPath(projectRoot, a.filePath) }))
    if (!filePath) return all
    const target = this.annotationPath(projectRoot, filePath).toLowerCase()
    return all.filter((a) => a.filePath.toLowerCase() === target)
  }

  upsertAnnotation(projectRoot: string, thread: AnnotationThread): AnnotationThread[] {
    const all = this.listAnnotations(projectRoot)
    const normalized = { ...thread, filePath: this.annotationPath(projectRoot, thread.filePath) }
    const idx = all.findIndex((a) => a.id === thread.id)
    if (idx >= 0) all[idx] = normalized
    else all.push(normalized)
    atomicWriteJson(this.annotationsPath(projectRoot), all)
    return all
  }

  addAnnotationReply(projectRoot: string, annotationId: string, reply: AnnotationReply): AnnotationThread[] {
    const all = this.listAnnotations(projectRoot)
    const target = all.find((a) => a.id === annotationId)
    if (target) {
      target.replies.push(reply)
      atomicWriteJson(this.annotationsPath(projectRoot), all)
    }
    return all
  }

  resolveAnnotation(projectRoot: string, annotationId: string, resolved: boolean): AnnotationThread[] {
    const all = this.listAnnotations(projectRoot)
    const target = all.find((a) => a.id === annotationId)
    if (target) {
      target.resolved = resolved
      atomicWriteJson(this.annotationsPath(projectRoot), all)
    }
    return all
  }

  deleteAnnotation(projectRoot: string, annotationId: string): AnnotationThread[] {
    const next = this.listAnnotations(projectRoot).filter((a) => a.id !== annotationId)
    atomicWriteJson(this.annotationsPath(projectRoot), next)
    return next
  }

  // --- Snapshots ---
  private snapshotsMetaPath(projectRoot: string): string {
    return path.join(this.projectDir(projectRoot), 'snapshots', 'index.json')
  }

  private snapshotsBlobDir(projectRoot: string): string {
    return path.join(this.projectDir(projectRoot), 'snapshots', 'blobs')
  }

  createSnapshot(
    projectRoot: string,
    filePath: string,
    content: string,
    source: SnapshotRecord['source'],
    summary: string
  ): SnapshotRecord {
    const id = `snap_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`
    const blobDir = this.snapshotsBlobDir(projectRoot)
    fs.mkdirSync(blobDir, { recursive: true })
    const blobPath = path.join(blobDir, `${id}.txt`)
    fs.writeFileSync(blobPath, content, 'utf8')
    const rec: SnapshotRecord = {
      id,
      filePath: path.resolve(filePath),
      source,
      summary,
      createdAt: Date.now(),
      sizeBytes: Buffer.byteLength(content, 'utf8')
    }
    const index = this.snapshotsMetaPath(projectRoot)
    const list: SnapshotRecord[] = fs.existsSync(index) ? JSON.parse(fs.readFileSync(index, 'utf8')) : []
    list.unshift(rec)

    const maxPerFile = this.getConfig().maxSnapshotsPerFile || 40
    const targetNorm = rec.filePath.toLowerCase()
    let sameFileCount = 0
    const kept: SnapshotRecord[] = []
    const obsolete: string[] = []
    for (const item of list) {
      if (item.filePath.toLowerCase() === targetNorm) {
        sameFileCount++
        if (sameFileCount > maxPerFile) {
          const oldBlob = path.join(blobDir, `${item.id}.txt`)
          obsolete.push(oldBlob)
          continue
        }
      }
      kept.push(item)
    }

    atomicWriteJson(index, kept)
    for (const oldBlob of obsolete) {
      try { fs.rmSync(oldBlob, { force: true }) } catch { /* Keep orphaned backups if still open. */ }
    }
    return rec
  }

  listSnapshots(projectRoot: string, filePath?: string): SnapshotRecord[] {
    const list = safeReadJson<SnapshotRecord[]>(this.snapshotsMetaPath(projectRoot), [])
    if (!filePath) return list
    const norm = path.resolve(projectRoot, filePath).toLowerCase()
    return list.filter((s) => s.filePath.toLowerCase() === norm)
  }

  getSnapshotContent(projectRoot: string, snapshotId: string): string | null {
    if (!/^snap_[\w-]+$/.test(snapshotId)) return null
    const blobPath = path.join(this.snapshotsBlobDir(projectRoot), `${snapshotId}.txt`)
    if (!fs.existsSync(blobPath)) return null
    return fs.readFileSync(blobPath, 'utf8')
  }

  // --- Canon Locks ---
  private canonLocksPath(projectRoot: string): string {
    return path.join(this.projectDir(projectRoot), 'canon-locks.json')
  }

  listCanonLocks(projectRoot: string): string[] {
    return safeReadJson<string[]>(this.canonLocksPath(projectRoot), [])
  }

  setCanonLock(projectRoot: string, relPath: string, locked: boolean): string[] {
    const set = new Set(this.listCanonLocks(projectRoot))
    if (locked) set.add(relPath)
    else set.delete(relPath)
    const next = Array.from(set)
    atomicWriteJson(this.canonLocksPath(projectRoot), next)
    return next
  }

  // --- Chat Sessions ---
  private chatPath(projectRoot: string): string {
    return path.join(this.projectDir(projectRoot), 'chat-sessions.json')
  }

  getChatMessages(projectRoot: string): ChatMessage[] {
    return safeReadJson<ChatMessage[]>(this.chatPath(projectRoot), [])
  }

  saveChatMessages(projectRoot: string, messages: ChatMessage[]): void {
    atomicWriteJson(this.chatPath(projectRoot), messages.slice(-200))
  }

  // --- Review Reports ---
  private reviewsPath(projectRoot: string): string {
    return path.join(this.projectDir(projectRoot), 'reviews.json')
  }

  listReviewHistory(projectRoot: string): ReviewHistoryEntry[] {
    const raw = safeReadJson<ReviewHistoryEntry[]>(this.reviewsPath(projectRoot), [])
    return raw
      .filter((r) => r && typeof r.createdAt === 'number' && typeof r.summary === 'string')
      .sort((a, b) => b.createdAt - a.createdAt)
  }

  appendReviewRecord(projectRoot: string, record: ReviewHistoryEntry | unknown): ReviewHistoryEntry[] {
    const list = safeReadJson<unknown[]>(this.reviewsPath(projectRoot), [])
    list.unshift(record)
    atomicWriteJson(this.reviewsPath(projectRoot), list.slice(0, 100))
    return this.listReviewHistory(projectRoot)
  }

  // --- Skill Update SHAs & Radar Trend History ---
  private skillMetaPath(): string {
    return path.join(this.rootDir, 'skill-meta.json')
  }

  getSkillMeta(): Record<string, { sha?: string; version?: string; checkedAt?: number }> {
    return safeReadJson<Record<string, { sha?: string; version?: string; checkedAt?: number }>>(this.skillMetaPath(), {})
  }

  saveSkillMeta(skillId: string, patch: { sha?: string; version?: string; checkedAt?: number }): void {
    const all = this.getSkillMeta()
    all[skillId] = { ...(all[skillId] ?? {}), ...patch }
    atomicWriteJson(this.skillMetaPath(), all)
  }

  private radarTrendsPath(): string {
    return path.join(this.rootDir, 'radar-trends.json')
  }

  listRadarTrends(): RadarTrendAnalysis[] {
    return safeReadJson<RadarTrendAnalysis[]>(this.radarTrendsPath(), []).sort((a, b) => b.createdAt - a.createdAt)
  }

  saveRadarTrend(item: RadarTrendAnalysis): RadarTrendAnalysis[] {
    const next = [item, ...this.listRadarTrends()].slice(0, 40)
    atomicWriteJson(this.radarTrendsPath(), next)
    return next
  }

  // --- Swarm History ---
  getSwarmJobs(): SwarmJob[] {
    const filename = this.swarmHistoryPath
    if (!fs.existsSync(filename)) return []
    const saved = safeReadJson<SwarmJob[] | null>(filename, null)
    if (Array.isArray(saved) && saved.every((job) => job && job.id && job.config && Array.isArray(job.logs))) {
      return saved
    }
    // Do not silently overwrite an unreadable queue on the next enqueue.
    fs.copyFileSync(filename, `${filename}.${Date.now()}.unreadable`, fs.constants.COPYFILE_EXCL)
    console.warn('[Swarm] 队列记录无法读取，原始记录已另存', filename)
    return []
  }

  saveSwarmJobs(jobs: SwarmJob[]): void {
    atomicWriteJson(this.swarmHistoryPath, retainedJobs(jobs))
  }

  clearSwarmHistory(): void {
    this.saveSwarmJobs(retainedJobs(this.getSwarmJobs(), 0))
  }

  // --- Agent Sessions (<appData>/agent-sessions/*.json) ---
  private get agentSessionsDir(): string {
    return path.join(this.rootDir, 'agent-sessions')
  }

  private agentSessionPath(sessionId: string): string {
    const safeId = sessionId.trim().replace(/[^a-zA-Z0-9_-]/g, '_')
    if (!safeId) {
      throw new Error(`Invalid agent session id: ${sessionId}`)
    }
    return path.join(this.agentSessionsDir, `${safeId}.json`)
  }

  listAgentSessions(): AgentSessionRecord[] {
    if (!fs.existsSync(this.agentSessionsDir)) return []
    const out: AgentSessionRecord[] = []
    for (const entry of fs.readdirSync(this.agentSessionsDir, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith('.json')) continue
      const parsed = safeReadJson<AgentSessionRecord | null>(
        path.join(this.agentSessionsDir, entry.name),
        null
      )
      if (parsed && typeof parsed.id === 'string' && parsed.id.length > 0) {
        out.push(parsed)
      }
    }
    return out.sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
  }

  getAgentSession(id: string): AgentSessionRecord | null {
    const filePath = this.agentSessionPath(id)
    if (!fs.existsSync(filePath)) return null
    return safeReadJson<AgentSessionRecord | null>(filePath, null)
  }

  saveAgentSession(session: AgentSessionRecord): AgentSessionRecord {
    const next: AgentSessionRecord = {
      ...session,
      updatedAt: session.updatedAt || Date.now()
    }
    atomicWriteJson(this.agentSessionPath(next.id), next, true)
    return next
  }

  deleteAgentSession(id: string): void {
    const filePath = this.agentSessionPath(id)
    if (fs.existsSync(filePath)) {
      fs.rmSync(filePath, { force: true })
    }
  }

  /**
   * Returns a dedicated empty sandbox directory under appData (`<rootDir>/empty-sandbox`)
   * used as CLI `cwd` during pure brainstorming turns when no project is bound yet,
   * preventing coding CLIs from scanning source code or unrelated folders.
   */
  ensureEmptySandboxDir(): string {
    const dir = path.join(this.rootDir, 'empty-sandbox')
    fs.mkdirSync(dir, { recursive: true })
    return dir
  }

  // --- Durable Chat Image Attachments (<appData>/attachments/*) ---
  get attachmentsDir(): string {
    return path.join(this.rootDir, 'attachments')
  }

  saveImageAttachment(input: {
    dataBase64?: string
    sourcePath?: string
    name?: string
    mediaType?: ImageMediaType
    width?: number
    height?: number
  }): ChatImageAttachment {
    const MAX_BYTES = 12 * 1024 * 1024
    const extToMime: Record<string, ImageMediaType> = {
      '.png': 'image/png',
      '.jpg': 'image/jpeg',
      '.jpeg': 'image/jpeg',
      '.webp': 'image/webp',
      '.gif': 'image/gif'
    }
    const mimeToExt: Record<ImageMediaType, string> = {
      'image/png': '.png',
      'image/jpeg': '.jpg',
      'image/webp': '.webp',
      'image/gif': '.gif'
    }

    let rawBuf: Buffer
    let displayName = path.basename((input.name || input.sourcePath || 'image.png').trim()) || 'image.png'
    let mediaType: ImageMediaType | undefined = input.mediaType

    if (input.sourcePath) {
      if (!fs.existsSync(input.sourcePath)) {
        throw new Error(`图片文件不存在：${input.sourcePath}`)
      }
      rawBuf = fs.readFileSync(input.sourcePath)
      const ext = path.extname(input.sourcePath).toLowerCase()
      if (!mediaType) {
        mediaType = extToMime[ext]
      }
    } else if (input.dataBase64) {
      const dataUrlMatch = input.dataBase64.match(/^data:(image\/[a-zA-Z0-9+.-]+);base64,(.+)$/)
      const rawB64 = dataUrlMatch ? dataUrlMatch[2] : input.dataBase64
      if (!mediaType && dataUrlMatch?.[1]) {
        const candidate = dataUrlMatch[1].toLowerCase()
        if (candidate === 'image/png' || candidate === 'image/jpeg' || candidate === 'image/webp' || candidate === 'image/gif') {
          mediaType = candidate
        } else if (candidate === 'image/jpg') {
          mediaType = 'image/jpeg'
        }
      }
      rawBuf = Buffer.from(rawB64, 'base64')
    } else {
      throw new Error('缺少图片数据或本地路径')
    }

    if (!mediaType) {
      const ext = path.extname(displayName).toLowerCase()
      mediaType = extToMime[ext]
    }
    if (!mediaType || !(mediaType in mimeToExt)) {
      throw new Error('仅支持 PNG、JPEG、WEBP、GIF 格式的图片素材')
    }
    if (rawBuf.length === 0) {
      throw new Error('图片内容为空')
    }
    if (rawBuf.length > MAX_BYTES) {
      throw new Error('单张图片不能超过 12 MB')
    }

    const id = `img_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`
    const ext = mimeToExt[mediaType]
    if (!path.extname(displayName)) {
      displayName = `${displayName}${ext}`
    }

    fs.mkdirSync(this.attachmentsDir, { recursive: true })
    const destPath = path.join(this.attachmentsDir, `${id}${ext}`)
    fs.writeFileSync(destPath, rawBuf)

    let width = input.width
    let height = input.height
    let previewDataUrl: string | undefined

    try {
      if (process.versions.electron) {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const { nativeImage } = require('electron') as typeof import('electron')
        const img = nativeImage?.createFromBuffer?.(rawBuf)
        if (img && !img.isEmpty()) {
          const size = img.getSize()
          width = width ?? size.width
          height = height ?? size.height
          const resized =
            size.width > 360 || size.height > 360
              ? img.resize(size.width >= size.height ? { width: 360 } : { height: 360 })
              : img
          previewDataUrl =
            mediaType === 'image/png' || mediaType === 'image/webp' || mediaType === 'image/gif'
              ? resized.toDataURL()
              : `data:image/jpeg;base64,${resized.toJPEG(82).toString('base64')}`
        }
      }
    } catch {
      // Fall back below outside Electron runtime
    }

    if (!previewDataUrl && rawBuf.length <= 320 * 1024) {
      previewDataUrl = `data:${mediaType};base64,${rawBuf.toString('base64')}`
    }

    return {
      id,
      name: displayName,
      mediaType,
      bytes: rawBuf.length,
      width,
      height,
      localPath: destPath,
      ...(previewDataUrl ? { previewDataUrl } : {})
    }
  }

  readImageAttachmentDataUrl(localPath: string): string | null {
    if (!localPath) return null
    const resolved = path.resolve(localPath)
    const rootResolved = path.resolve(this.attachmentsDir)
    if (!resolved.toLowerCase().startsWith(rootResolved.toLowerCase() + path.sep)) {
      return null
    }
    if (!fs.existsSync(resolved)) return null
    const ext = path.extname(resolved).toLowerCase()
    const mime =
      ext === '.png'
        ? 'image/png'
        : ext === '.webp'
          ? 'image/webp'
          : ext === '.gif'
            ? 'image/gif'
            : 'image/jpeg'
    const buf = fs.readFileSync(resolved)
    return `data:${mime};base64,${buf.toString('base64')}`
  }

  // --- AppData Storage Report & Selective Deletion ---
  getStorageReport(): AppDataStorageReport {
    const projectsDir = path.join(this.rootDir, 'projects')
    const indexed = this.listIndexedProjects()
    const indexById = new Map(indexed.map((p) => [p.id, p]))
    const breakdown: ProjectStorageBreakdown[] = []

    if (fs.existsSync(projectsDir)) {
      for (const entry of fs.readdirSync(projectsDir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue
        const pId = entry.name
        const pPath = path.join(projectsDir, pId)
        const meta = indexById.get(pId)
        const annotationsBytes = fileSizeBytes(path.join(pPath, 'annotations.json'))
        const snapshotsBytes = dirSizeBytes(path.join(pPath, 'snapshots'))
        const chatBytes = fileSizeBytes(path.join(pPath, 'chat-sessions.json'))
        const reviewsBytes = fileSizeBytes(path.join(pPath, 'reviews.json'))
        const annotations = safeReadJson<AnnotationThread[]>(path.join(pPath, 'annotations.json'), [])
        const snapshots = safeReadJson<SnapshotRecord[]>(path.join(pPath, 'snapshots', 'index.json'), [])
        const totalBytes = annotationsBytes + snapshotsBytes + chatBytes + reviewsBytes
        breakdown.push({
          projectId: pId,
          title: meta?.title ?? `作品缓存 (${pId.slice(0, 6)})`,
          rootPath: meta?.rootPath ?? '',
          annotationsBytes,
          snapshotsBytes,
          chatBytes,
          reviewsBytes,
          totalBytes,
          snapshotCount: snapshots.length,
          annotationCount: annotations.length
        })
      }
    }

    const swarmBytes = dirSizeBytes(path.join(this.rootDir, 'swarm'))
    const tempUpdateBytes = dirSizeBytes(path.join(os.tmpdir(), 'InkNexusStudio-Updates'))
    const tempAppBytes = dirSizeBytes(path.join(this.rootDir, 'temp-cache'))
    const tempCacheBytes = tempUpdateBytes + tempAppBytes
    const totalBytes = dirSizeBytes(this.rootDir)
    return {
      rootDir: this.rootDir,
      totalBytes,
      tempCacheBytes,
      swarmBytes,
      projects: breakdown.sort((a, b) => b.totalBytes - a.totalBytes)
    }
  }

  clearTempCachesOnly(): void {
    const tmpUpdater = path.join(os.tmpdir(), 'InkNexusStudio-Updates')
    if (fs.existsSync(tmpUpdater)) fs.rmSync(tmpUpdater, { recursive: true, force: true })

    const tempAppDir = path.join(this.rootDir, 'temp-cache')
    if (fs.existsSync(tempAppDir)) fs.rmSync(tempAppDir, { recursive: true, force: true })
  }

  deleteProjectData(projectId: string, scopes: StorageScope[]): void {
    const pDir = this.projectDirById(projectId)
    if (!fs.existsSync(pDir)) return
    if (scopes.includes('all')) {
      fs.rmSync(pDir, { recursive: true, force: true })
      this.removeIndexedProject(projectId)
      return
    }
    if (scopes.includes('snapshots')) {
      fs.rmSync(path.join(pDir, 'snapshots'), { recursive: true, force: true })
    }
  }
}
