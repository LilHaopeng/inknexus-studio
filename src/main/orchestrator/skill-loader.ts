import fs from 'fs'
import path from 'path'
import JSZip from 'jszip'
import type { BuiltinSkillId, CreationMode, SkillId, SubTemplateId } from '@shared/types'

export interface SkillDefinition {
  id: SkillId
  dir: string
  skillMdPath: string
  version: string
  name?: string
  description?: string
  skillSummary: string
  scripts: Record<string, string>
  references: Record<string, string>
}

export type SkillSourceType = 'builtin' | 'local-import' | 'github' | 'custom'

export interface SkillRegistryMeta {
  id: SkillId
  name: string
  description: string
  version: string
  summary: string
  scripts: string[]
  enabled: boolean
  isBuiltin: boolean
  source: SkillSourceType
  localPath?: string
  repoOwner?: string
  repoName?: string
  repoUrl?: string
}

interface StoredSkillEntry {
  id: string
  name?: string
  description?: string
  enabled?: boolean
  source?: SkillSourceType
  repoOwner?: string
  repoName?: string
  repoUrl?: string
  localPath?: string
  updatedAt?: number
}

interface SkillLibraryFile {
  entries: Record<string, StoredSkillEntry>
}

export const BUILTIN_SKILL_IDS: BuiltinSkillId[] = [
  'story-world-architect',
  'story-outline-architect',
  'story-prose-writer',
  'webnovel-short-studio',
  'webnovel-long-studio',
  'ai-drama-script-studio'
]

export const ALL_SKILLS: SkillId[] = BUILTIN_SKILL_IDS

const BUILTIN_DISPLAY_NAMES: Record<BuiltinSkillId, string> = {
  'story-world-architect': '小说世界观架构师',
  'story-outline-architect': '小说大纲架构师',
  'story-prose-writer': '小说正文写作',
  'webnovel-short-studio': '短篇网文与微短剧创作室',
  'webnovel-long-studio': '商业连载长篇网文创作室',
  'ai-drama-script-studio': 'AI 短剧与漫剧编剧工作室'
}

const BUILTIN_SET = new Set<string>(BUILTIN_SKILL_IDS)

export function parseSkillVersion(rawMd: string): string {
  const m = rawMd.match(/^\s*version\s*:\s*["']?([^"'\r\n]+)["']?/m)
  return m ? m[1].trim() : '1.0.0'
}

export function compareSkillSemver(a: string, b: string): number {
  const pa = a
    .replace(/^v/i, '')
    .split('.')
    .map((n) => parseInt(n, 10) || 0)
  const pb = b
    .replace(/^v/i, '')
    .split('.')
    .map((n) => parseInt(n, 10) || 0)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const va = pa[i] ?? 0
    const vb = pb[i] ?? 0
    if (va !== vb) return va - vb
  }
  return 0
}

export function parseSkillFrontmatter(rawMd: string): { name?: string; description?: string; version: string } {
  const version = parseSkillVersion(rawMd)
  const fm = rawMd.match(/^---\r?\n([\s\S]*?)\r?\n---/)
  if (!fm) return { version }

  const block = fm[1]
  const nameMatch = block.match(/^\s*name\s*:\s*["']?([^"'\r\n]+)["']?/m)
  const descMatch = block.match(/^\s*description\s*:\s*["']?([^\r\n]+?)["']?\s*$/m)
  return {
    name: nameMatch ? nameMatch[1].trim() : undefined,
    description: descMatch ? descMatch[1].trim() : undefined,
    version
  }
}

export const FALLBACK_REVIEW_STANDARDS_MD = [
  '# 墨枢统一作品审查规范（Review Standards）',
  '',
  '所有审校角色在给出结论前，必须优先读取项目磁盘上实际保存的 `.md` 文件（世界观设定、人物卡、大纲、正文或剧本），不得仅凭对话摘要臆断。',
  '',
  '## 七大必查维度',
  '1. **逻辑性**：因果链闭环、时间线前后一致、信息差与角色视角边界严谨，严禁人物未卜先知或设定吃书。',
  '2. **病句检查**：排查主语缺失/残缺、动宾搭配不当、生硬翻译腔、空泛说明文（如反复出现“一种…的感觉”）。',
  '3. **错字与标点**：检查错别字、同音替代错误、繁简混用及引号体系一致（简体默认 `“”` 嵌套 `‘’`，盐言等指定 `「」` 时通篇统一）。',
  '4. **篇幅控制**：核对总字数目标、章节数/单章字数分配落点，检查是否存在为凑字数而写的无效注水或压缩过度导致场景干瘪。',
  '5. **剧情推进节奏**：每章/每节须有实质剧情增量、冲突升级、悬念钩子或情绪反转；短篇与短剧须确保开篇迅速切入主冲突。',
  '6. **文风与文字流畅性**：核对是否贴合本篇声口定调，长短句呼吸自然，动作描写具体，人物对白有区分度、去 AI 工业套话。',
  '7. **大纲与世界观遵循度**：严格对照已锁定设定集与分章细纲，未偏离核心规则、主线冲突与伏笔回收计划。',
  '',
  '## 严重度定级与裁决门槛',
  '- **S0 阻断 / S1 严重**：存在任一项必须判 `REVISE`；仅含少量 S2/S3 润色建议且核心维度扎实方可判 `PASS`。'
].join('\n')

export const FALLBACK_WORLD_AUDIT_STANDARDS_MD = [
  '# 墨枢世界观阶段统一审计标准（World Audit Rubric）',
  '',
  '## 严重度定级与裁决门槛',
  '- **S0 阻断**：正典冲突、硬规则不可共存、时间/资源逻辑不可能；存在任一项必须判 `REVISE`。',
  '- **S1 严重**：万能无代价能力、制度无执行者、风险流断裂、核心冲突可轻易消失、或**越界代写分章大纲/完整正文**；存在任一项必须判 `REVISE`。',
  '- **S2/S3**：局部细节可增强但不阻塞下游进入大纲，可判 `PASS` 并附带优化建议。',
  '',
  '## 核心审查维度',
  '1. **规则一致性**：`hard / soft / open` 边界清晰，规则条件、代价、例外与反制稳定，无前后矛盾。',
  '2. **因果与资源流**：稀缺资源、力量/技术代价、制度执行与社会日常后果闭环，无“无承担者的收益”。',
  '3. **势力与冲突生产率**：核心势力有独立目标、资源与约束，能持续产出多条有代价的剧情冲突。',
  '4. **职责边界与下游可用性**：条款清晰易查、匹配全书体量，且严格不含分章大纲或正文/对白切片。'
].join('\n')

export const FALLBACK_OUTLINE_AUDIT_STANDARDS_MD = [
  '# 墨枢大纲阶段统一审计标准（Outline Audit Rubric）',
  '',
  '## 严重度定级与裁决门槛',
  '- **S0 阻断**：违背已落盘世界观硬规则、终局无因果支撑、主目标缺失或关键事实无法共存；存在任一项必须判 `REVISE`。',
  '- **S1 严重**：主线漂移、主角长期被动、因果断裂、角色信息越权、开篇窗口乏力、篇幅/章节分配缺失、或**越界代写大段完整正文/对白稿**；存在任一项必须判 `REVISE`。',
  '- **S2/S3**：局部节奏微调或可选伏笔增强，不阻塞作者落笔时可判 `PASS`。',
  '',
  '## 核心审查维度',
  '1. **世界观与正典遵循度**：100% 遵循已落盘 `规划/worldplan.md` 与 `设定/` 硬规则，无吃书或未登记豁免。',
  '2. **因果链与推进力**：每章/每集通过删除测试（删后因果或关系真实断裂），冲突有升级台阶与合理代价。',
  '3. **人物动机与反派立体度**：行动源自角色经历、底线与已知信息，反派有独立立场而非降智工具人。',
  '4. **篇幅分配与钩子卡点**：总章节/单章体量分配与黄金开篇、章末卡点清晰可执行，严格不含完整正文代写。'
].join('\n')

function sanitizeSkillId(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '-')
    .replace(/[^a-z0-9-_]/g, '')
    .replace(/^[-_]+|[-_]+$/g, '')
  return cleaned
}

function copyDirRecursiveFiltered(src: string, dest: string): void {
  fs.mkdirSync(dest, { recursive: true })
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    if (entry.name === '.git' || entry.name === 'node_modules' || entry.name === '__MACOSX') continue
    const srcPath = path.join(src, entry.name)
    const destPath = path.join(dest, entry.name)
    if (entry.isDirectory()) {
      copyDirRecursiveFiltered(srcPath, destPath)
    } else if (entry.isFile()) {
      fs.copyFileSync(srcPath, destPath)
    }
  }
}

function scanSkillFolders(baseDir: string): string[] {
  if (!baseDir || !fs.existsSync(baseDir)) return []
  const ids: string[] = []
  try {
    for (const entry of fs.readdirSync(baseDir, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue
      const skillMd = path.join(baseDir, entry.name, 'SKILL.md')
      if (fs.existsSync(skillMd)) {
        ids.push(entry.name)
      }
    }
  } catch {
    return []
  }
  return ids
}

export function resolveStandaloneSkillsDir(fallbackAppDataDir?: string): string {
  const exeBase = path.basename(process.execPath || '').toLowerCase()
  const isPackagedExe =
    Boolean(process.execPath) &&
    exeBase !== 'electron.exe' &&
    exeBase !== 'node.exe' &&
    !exeBase.startsWith('node') &&
    !(process as unknown as { defaultApp?: boolean }).defaultApp

  const candidates = isPackagedExe
    ? [
        path.join(path.dirname(process.execPath), 'skills'),
        fallbackAppDataDir ?? path.join(process.env.APPDATA || process.cwd(), 'InkNexusStudio', 'skills')
      ]
    : [
        path.resolve(process.cwd(), 'skills'),
        fallbackAppDataDir ?? path.join(process.env.APPDATA || process.cwd(), 'InkNexusStudio', 'skills')
      ]

  for (const dir of candidates) {
    try {
      fs.mkdirSync(dir, { recursive: true })
      const probe = path.join(dir, `.write-test-${process.pid}`)
      fs.writeFileSync(probe, 'ok', 'utf8')
      fs.unlinkSync(probe)
      return dir
    } catch {
      // Fall back to AppData if installation folder (e.g., C:\Program Files) is read-only
    }
  }
  return candidates[candidates.length - 1]
}

export class SkillLoader {
  private readonly appDataSkillsDir: string
  private readonly bundledSkillsDir: string
  private readonly pinnedPreUpdateSnapshots = new Map<SkillId, SkillDefinition>()
  private readonly updatedDuringRun = new Set<SkillId>()

  constructor(options?: {
    skillsDir?: string
    appDataSkillsDir?: string
    /** Deprecated: no longer scans shared harness dirs; kept only for signature compatibility */
    userSkillsDir?: string
    bundledSkillsDir?: string
  }) {
    const resourcesRoot = (process as unknown as { resourcesPath?: string }).resourcesPath
    this.bundledSkillsDir =
      options?.bundledSkillsDir ??
      (resourcesRoot && fs.existsSync(path.join(resourcesRoot, 'skills'))
        ? path.join(resourcesRoot, 'skills')
        : path.resolve(process.cwd(), 'resources', 'skills'))

    this.appDataSkillsDir =
      options?.skillsDir ?? options?.appDataSkillsDir ?? resolveStandaloneSkillsDir()

    this.seedBuiltinSkills()
  }

  private seedBuiltinSkills(): void {
    try {
      fs.mkdirSync(this.appDataSkillsDir, { recursive: true })
      const legacyRadarDir = path.join(this.appDataSkillsDir, 'webnovel-market-radar')
      if (fs.existsSync(legacyRadarDir)) {
        fs.rmSync(legacyRadarDir, { recursive: true, force: true })
      }
      for (const id of BUILTIN_SKILL_IDS) {
        const destDir = path.join(this.appDataSkillsDir, id)
        const srcDir = path.join(this.bundledSkillsDir, id)
        const srcSkillMd = path.join(srcDir, 'SKILL.md')
        const destSkillMd = path.join(destDir, 'SKILL.md')
        if (!fs.existsSync(srcSkillMd)) continue
        if (!fs.existsSync(destSkillMd)) {
          copyDirRecursiveFiltered(srcDir, destDir)
          continue
        }

        // Auto-upgrade local builtin copy when bundled version is strictly newer
        try {
          const bundledVer = parseSkillVersion(fs.readFileSync(srcSkillMd, 'utf8'))
          const destVer = parseSkillVersion(fs.readFileSync(destSkillMd, 'utf8'))
          if (compareSkillSemver(bundledVer, destVer) > 0) {
            copyDirRecursiveFiltered(srcDir, destDir)
            continue
          }
        } catch {
          // Ignore version parse failures and fall back to reference sync
        }

        // Sync optional review-standards reference when bundled files are added or updated
        for (const refFile of ['review-standards.md']) {
          const bundledRef = path.join(srcDir, 'references', refFile)
          if (!fs.existsSync(bundledRef)) continue
          const destRef = path.join(destDir, 'references', refFile)
          if (!fs.existsSync(destRef)) {
            fs.mkdirSync(path.dirname(destRef), { recursive: true })
            fs.copyFileSync(bundledRef, destRef)
          }
        }
        // Remove legacy collab-workflow.md if still present in AppData copy
        const staleCollab = path.join(destDir, 'references', 'collab-workflow.md')
        if (fs.existsSync(staleCollab)) {
          fs.rmSync(staleCollab, { force: true })
        }
      }
    } catch {
      // Non-fatal if standalone directory cannot be written
    }
  }

  /** Force-synchronizes all bundled builtin skills into the writable AppData skills directory. */
  syncBuiltinSkills(): { updated: string[]; unchanged: string[]; skills: SkillRegistryMeta[] } {
    const updated: string[] = []
    const unchanged: string[] = []
    fs.mkdirSync(this.appDataSkillsDir, { recursive: true })
    for (const id of BUILTIN_SKILL_IDS) {
      const srcDir = path.join(this.bundledSkillsDir, id)
      const destDir = path.join(this.appDataSkillsDir, id)
      const srcSkillMd = path.join(srcDir, 'SKILL.md')
      if (!fs.existsSync(srcSkillMd)) continue
      const destSkillMd = path.join(destDir, 'SKILL.md')
      let changed = !fs.existsSync(destSkillMd)
      if (!changed) {
        try {
          const srcRaw = fs.readFileSync(srcSkillMd, 'utf8')
          const destRaw = fs.readFileSync(destSkillMd, 'utf8')
          changed = srcRaw !== destRaw
        } catch {
          changed = true
        }
      }
      copyDirRecursiveFiltered(srcDir, destDir)
      if (changed) updated.push(id)
      else unchanged.push(id)
    }
    return {
      updated,
      unchanged,
      skills: this.listRegistryMeta()
    }
  }

  private get libraryFilePath(): string {
    return path.join(this.appDataSkillsDir, 'skills-library.json')
  }

  private readLibrary(): SkillLibraryFile {
    try {
      if (!fs.existsSync(this.libraryFilePath)) return { entries: {} }
      const raw = JSON.parse(fs.readFileSync(this.libraryFilePath, 'utf8')) as Partial<SkillLibraryFile>
      return { entries: raw.entries && typeof raw.entries === 'object' ? raw.entries : {} }
    } catch {
      return { entries: {} }
    }
  }

  private writeLibrary(state: SkillLibraryFile): void {
    fs.mkdirSync(this.appDataSkillsDir, { recursive: true })
    const tmp = `${this.libraryFilePath}.${process.pid}.${Date.now()}.tmp`
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8')
    fs.renameSync(tmp, this.libraryFilePath)
  }

  getAppDataSkillsDir(): string {
    fs.mkdirSync(this.appDataSkillsDir, { recursive: true })
    return this.appDataSkillsDir
  }

  getWritableInstallRoot(): string {
    fs.mkdirSync(this.appDataSkillsDir, { recursive: true })
    return this.appDataSkillsDir
  }

  isBuiltinSkill(id: SkillId): boolean {
    return BUILTIN_SET.has(id)
  }

  isSkillEnabled(id: SkillId): boolean {
    const lib = this.readLibrary()
    return lib.entries[id]?.enabled !== false
  }

  registerLibrarySkill(entry: StoredSkillEntry): void {
    const lib = this.readLibrary()
    const prev = lib.entries[entry.id] ?? { id: entry.id }
    lib.entries[entry.id] = {
      ...prev,
      ...entry,
      updatedAt: Date.now()
    }
    this.writeLibrary(lib)
  }

  resolveSkillDir(id: SkillId): string | null {
    for (const base of [this.appDataSkillsDir, this.bundledSkillsDir]) {
      const candidate = path.join(base, id)
      if (fs.existsSync(path.join(candidate, 'SKILL.md'))) return candidate
    }
    const entry = this.readLibrary().entries[id]
    if (entry?.localPath && fs.existsSync(path.join(entry.localPath, 'SKILL.md'))) {
      return entry.localPath
    }
    return null
  }

  snapshotBeforeUpdate(id: SkillId): void {
    if (!this.pinnedPreUpdateSnapshots.has(id)) {
      const current = this.loadSkill(id)
      if (current) {
        this.pinnedPreUpdateSnapshots.set(id, current)
      }
    }
    this.updatedDuringRun.add(id)
  }

  hasUpdatedSkillsPendingRestart(): boolean {
    return this.updatedDuringRun.size > 0
  }

  loadSkill(id: SkillId, options?: { usePinnedSnapshot?: boolean }): SkillDefinition | null {
    if (options?.usePinnedSnapshot) {
      const pinned = this.pinnedPreUpdateSnapshots.get(id)
      if (pinned) return pinned
    }
    const dir = this.resolveSkillDir(id)
    if (!dir) return null
    const skillMdPath = path.join(dir, 'SKILL.md')
    const raw = fs.readFileSync(skillMdPath, 'utf8')
    const fm = parseSkillFrontmatter(raw)
    const summary = raw.replace(/^---[\s\S]*?---\s*/, '').trim()

    const scripts: Record<string, string> = {}
    const scriptsDir = path.join(dir, 'scripts')
    if (fs.existsSync(scriptsDir)) {
      for (const f of fs.readdirSync(scriptsDir)) {
        if (f.endsWith('.py')) scripts[f] = path.join(scriptsDir, f)
      }
    }

    const references: Record<string, string> = {}
    const refsDir = path.join(dir, 'references')
    if (fs.existsSync(refsDir)) {
      for (const f of fs.readdirSync(refsDir)) {
        if (f.endsWith('.md')) references[f] = path.join(refsDir, f)
      }
    }

    return {
      id,
      dir,
      skillMdPath,
      version: fm.version,
      name: fm.name,
      description: fm.description,
      skillSummary: summary,
      scripts,
      references
    }
  }

  loadReviewStandardsMarkdown(
    mode: CreationMode,
    subTemplate?: SubTemplateId
  ): { filePath?: string; content: string } {
    const candidateIds: SkillId[] =
      mode === 'short-webnovel'
        ? ['webnovel-short-studio', 'story-prose-writer']
        : mode === 'drama-script'
          ? ['ai-drama-script-studio', 'story-prose-writer']
          : subTemplate === 'long-webnovel'
            ? ['webnovel-long-studio', 'story-prose-writer']
            : ['story-prose-writer', 'webnovel-long-studio']

    for (const id of candidateIds) {
      const def = this.loadSkill(id)
      const refPath = def?.references['review-standards.md']
      if (refPath && fs.existsSync(refPath)) {
        try {
          const content = fs.readFileSync(refPath, 'utf8').trim()
          if (content) return { filePath: refPath, content }
        } catch {
          // Try next candidate
        }
      }
      const bundledCandidate = path.join(this.bundledSkillsDir, id, 'references', 'review-standards.md')
      if (fs.existsSync(bundledCandidate)) {
        try {
          const content = fs.readFileSync(bundledCandidate, 'utf8').trim()
          if (content) return { filePath: bundledCandidate, content }
        } catch {
          // Try next candidate
        }
      }
    }

    return { content: FALLBACK_REVIEW_STANDARDS_MD }
  }

  loadStageReviewStandardsMarkdown(
    stage: 'world' | 'outline' | 'draft',
    mode: CreationMode,
    subTemplate?: SubTemplateId
  ): { filePath?: string; content: string } {
    if (stage === 'draft') {
      return this.loadReviewStandardsMarkdown(mode, subTemplate)
    }

    const skillId: SkillId = stage === 'world' ? 'story-world-architect' : 'story-outline-architect'
    const fallback =
      stage === 'world' ? FALLBACK_WORLD_AUDIT_STANDARDS_MD : FALLBACK_OUTLINE_AUDIT_STANDARDS_MD

    const def = this.loadSkill(skillId)
    const refCandidates = [
      def?.references['audit-rubric.md'],
      path.join(this.bundledSkillsDir, skillId, 'references', 'audit-rubric.md')
    ].filter((p): p is string => Boolean(p))

    for (const candidate of refCandidates) {
      if (!fs.existsSync(candidate)) continue
      try {
        const raw = fs.readFileSync(candidate, 'utf8').trim()
        if (raw) {
          // Keep core S0-S3 grading and audit perspectives concise for system prompt caching
          const trimmed = raw.length > 3200 ? `${raw.slice(0, 3200).trim()}\n…（其余量化量表按需参考）` : raw
          return { filePath: candidate, content: trimmed }
        }
      } catch {
        // try next candidate
      }
    }

    return { content: fallback }
  }

  private collectAllSkillIds(): SkillId[] {
    const ordered: SkillId[] = [...BUILTIN_SKILL_IDS]
    const seen = new Set<string>(ordered)
    const extra: string[] = []

    for (const id of scanSkillFolders(this.appDataSkillsDir)) {
      if (!seen.has(id)) {
        seen.add(id)
        extra.push(id)
      }
    }

    const lib = this.readLibrary()
    for (const id of Object.keys(lib.entries)) {
      if (!seen.has(id) && this.resolveSkillDir(id)) {
        seen.add(id)
        extra.push(id)
      }
    }

    extra.sort((a, b) => a.localeCompare(b))
    return [...ordered, ...extra]
  }

  listAllSkills(options?: { includeDisabled?: boolean }): SkillDefinition[] {
    const includeDisabled = options?.includeDisabled ?? false
    const lib = this.readLibrary()
    return this.collectAllSkillIds()
      .filter((id) => includeDisabled || lib.entries[id]?.enabled !== false)
      .map((id) => this.loadSkill(id))
      .filter((s): s is SkillDefinition => s !== null)
  }

  listRegistryMeta(): SkillRegistryMeta[] {
    const lib = this.readLibrary()
    return this.collectAllSkillIds().map((id) => {
      const def = this.loadSkill(id)
      const entry = lib.entries[id]
      const isBuiltin = this.isBuiltinSkill(id)
      const source: SkillSourceType = isBuiltin ? 'builtin' : entry?.source ?? 'local-import'
      const name =
        entry?.name ||
        (isBuiltin ? BUILTIN_DISPLAY_NAMES[id as BuiltinSkillId] : undefined) ||
        def?.name ||
        id
      const description = entry?.description || def?.description || def?.skillSummary.slice(0, 200) || ''
      return {
        id,
        name,
        description,
        version: def?.version ?? '1.0.0',
        summary: def?.skillSummary.slice(0, 320) ?? description,
        scripts: def ? Object.keys(def.scripts) : [],
        enabled: entry?.enabled !== false,
        isBuiltin,
        source,
        localPath: def?.dir ?? entry?.localPath,
        repoOwner: entry?.repoOwner,
        repoName: entry?.repoName,
        repoUrl: entry?.repoUrl
      }
    })
  }

  async importLocalSkill(sourcePath: string): Promise<SkillRegistryMeta> {
    const resolved = path.resolve(sourcePath)
    if (!fs.existsSync(resolved)) {
      throw new Error(`路径不存在：${sourcePath}`)
    }

    const stat = fs.statSync(resolved)
    const appSkillsRoot = this.getAppDataSkillsDir()

    if (stat.isFile() && resolved.toLowerCase().endsWith('.zip')) {
      const zip = await JSZip.loadAsync(fs.readFileSync(resolved))
      const skillMdEntries = Object.keys(zip.files)
        .filter((k) => !zip.files[k].dir && !k.startsWith('__MACOSX/') && (k === 'SKILL.md' || k.endsWith('/SKILL.md')))
        .sort((a, b) => a.split('/').length - b.split('/').length)

      if (skillMdEntries.length === 0) {
        throw new Error('压缩包内未找到 SKILL.md 文件')
      }

      const mainEntryPath = skillMdEntries[0]
      const prefix = mainEntryPath.includes('/') ? mainEntryPath.slice(0, mainEntryPath.lastIndexOf('/') + 1) : ''
      const rawSkillMd = await zip.files[mainEntryPath].async('string')
      const fm = parseSkillFrontmatter(rawSkillMd)

      const folderHint = prefix ? prefix.replace(/\/$/, '').split('/').pop() || '' : path.basename(resolved, '.zip')
      let skillId = sanitizeSkillId(fm.name || folderHint) || sanitizeSkillId(folderHint) || `local-skill-${Date.now()}`
      if (this.isBuiltinSkill(skillId)) {
        skillId = `${skillId}-local`
      }

      const targetDir = path.resolve(appSkillsRoot, skillId)
      if (!targetDir.startsWith(path.resolve(appSkillsRoot) + path.sep)) {
        throw new Error('非法 Skill 目标路径')
      }
      if (fs.existsSync(targetDir)) fs.rmSync(targetDir, { recursive: true, force: true })
      fs.mkdirSync(targetDir, { recursive: true })

      for (const [entryKey, zipObj] of Object.entries(zip.files)) {
        if (zipObj.dir || entryKey.startsWith('__MACOSX/')) continue
        if (prefix && !entryKey.startsWith(prefix)) continue
        const rel = (prefix ? entryKey.slice(prefix.length) : entryKey).replace(/\\/g, '/')
        if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) continue
        const outPath = path.resolve(targetDir, rel)
        if (!outPath.startsWith(targetDir + path.sep)) continue
        fs.mkdirSync(path.dirname(outPath), { recursive: true })
        const data = await zipObj.async('nodebuffer')
        fs.writeFileSync(outPath, data)
      }

      this.registerLibrarySkill({
        id: skillId,
        name: fm.name || folderHint || skillId,
        description: fm.description || '',
        enabled: true,
        source: 'local-import',
        localPath: targetDir
      })

      return this.listRegistryMeta().find((m) => m.id === skillId)!
    }

    if (!stat.isDirectory()) {
      throw new Error('仅支持导入包含 SKILL.md 的文件夹或 .zip 压缩包')
    }

    let sourceRoot = resolved
    if (!fs.existsSync(path.join(sourceRoot, 'SKILL.md'))) {
      const subMatches = fs
        .readdirSync(sourceRoot, { withFileTypes: true })
        .filter((e) => e.isDirectory() && fs.existsSync(path.join(sourceRoot, e.name, 'SKILL.md')))
      if (subMatches.length === 1) {
        sourceRoot = path.join(sourceRoot, subMatches[0].name)
      } else {
        throw new Error('未在所选目录中找到 SKILL.md 文件')
      }
    }

    const rawMd = fs.readFileSync(path.join(sourceRoot, 'SKILL.md'), 'utf8')
    const fm = parseSkillFrontmatter(rawMd)
    const dirName = path.basename(sourceRoot)
    let skillId = sanitizeSkillId(dirName) || sanitizeSkillId(fm.name || '') || `local-skill-${Date.now()}`
    if (this.isBuiltinSkill(skillId)) {
      skillId = `${skillId}-local`
    }

    const targetDir = path.resolve(appSkillsRoot, skillId)
    if (fs.existsSync(targetDir)) fs.rmSync(targetDir, { recursive: true, force: true })
    copyDirRecursiveFiltered(sourceRoot, targetDir)

    this.registerLibrarySkill({
      id: skillId,
      name: fm.name || dirName || skillId,
      description: fm.description || '',
      enabled: true,
      source: 'local-import',
      localPath: targetDir
    })

    return this.listRegistryMeta().find((m) => m.id === skillId)!
  }

  createCustomSkill(params: { id: string; name: string; description: string; content: string }): SkillRegistryMeta {
    const cleanId = sanitizeSkillId(params.id)
    if (!cleanId || !/^[a-z0-9][a-z0-9-_]{1,63}$/.test(cleanId)) {
      throw new Error('Skill ID 仅支持 2-64 位小写字母、数字、连字符或下划线，且需以字母或数字开头')
    }
    if (this.isBuiltinSkill(cleanId)) {
      throw new Error(`内置 Skill ID "${cleanId}" 不可覆盖，请换一个自定义 ID`)
    }

    const displayName = params.name.trim() || cleanId
    const desc = params.description.trim() || displayName
    const body = params.content.trim()
    if (!body) {
      throw new Error('Skill 规则正文不能为空')
    }

    const skillMdContent = body.startsWith('---')
      ? body
      : [
          '---',
          `name: ${displayName}`,
          `description: ${desc}`,
          'metadata:',
          '  version: "1.0.0"',
          '---',
          '',
          body
        ].join('\n')

    const targetDir = path.join(this.getAppDataSkillsDir(), cleanId)
    fs.mkdirSync(targetDir, { recursive: true })
    fs.writeFileSync(path.join(targetDir, 'SKILL.md'), skillMdContent, 'utf8')

    this.registerLibrarySkill({
      id: cleanId,
      name: displayName,
      description: desc,
      enabled: true,
      source: 'custom',
      localPath: targetDir
    })

    return this.listRegistryMeta().find((m) => m.id === cleanId)!
  }

  toggleSkillEnabled(id: SkillId, enabled: boolean): SkillRegistryMeta[] {
    if (!this.isBuiltinSkill(id) && !this.resolveSkillDir(id)) {
      throw new Error(`未找到 Skill：${id}`)
    }
    const lib = this.readLibrary()
    lib.entries[id] = {
      ...(lib.entries[id] ?? { id }),
      enabled,
      updatedAt: Date.now()
    }
    this.writeLibrary(lib)
    return this.listRegistryMeta()
  }

  deleteCustomSkill(id: SkillId): SkillRegistryMeta[] {
    if (this.isBuiltinSkill(id)) {
      throw new Error('内置默认 Skill 不允许删除，可改为关闭启用状态')
    }

    const lib = this.readLibrary()
    const entry = lib.entries[id]
    const appDir = path.resolve(this.appDataSkillsDir, id)
    if (fs.existsSync(appDir)) {
      fs.rmSync(appDir, { recursive: true, force: true })
    }

    if (entry?.localPath) {
      const resolvedLocal = path.resolve(entry.localPath)
      const writableRoot = path.resolve(this.getWritableInstallRoot())
      const appRoot = path.resolve(this.appDataSkillsDir)
      if (
        (resolvedLocal.startsWith(appRoot + path.sep) ||
          (entry.source === 'github' && resolvedLocal.startsWith(writableRoot + path.sep))) &&
        fs.existsSync(resolvedLocal)
      ) {
        fs.rmSync(resolvedLocal, { recursive: true, force: true })
      }
    }

    delete lib.entries[id]
    this.writeLibrary(lib)
    return this.listRegistryMeta()
  }

  getScriptPath(skillId: SkillId, scriptName: string): string | null {
    const skill = this.loadSkill(skillId)
    return skill?.scripts[scriptName] ?? null
  }
}
