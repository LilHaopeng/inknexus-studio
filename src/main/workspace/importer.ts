import fs from 'fs'
import path from 'path'
import crypto from 'crypto'
import { execFile } from 'child_process'
import zlib from 'zlib'
import JSZip from 'jszip'
import mammoth from 'mammoth'
import TurndownService from 'turndown'
import iconv from 'iconv-lite'
import type {
  AnnotationThread,
  BatchImportItem,
  CreationMode,
  ImportFileRole,
  ImportedFileItem,
  ProjectSummary,
  ZipImportPreview
} from '@shared/types'
import { AppDataStore, copyDirRecursiveSync } from '../storage/appdata-store'
import { buildPythonEnvWithDeps, findRealPythonAsync } from '../installer/windows-env-setup'
import { CATEGORY_FOLDER_MAP, ProjectManager } from './project-manager'

const turndown = new TurndownService({ headingStyle: 'atx', bulletListMarker: '-' })

const GENERIC_PARENT_FOLDERS = new Set([
  'desktop',
  'downloads',
  'documents',
  'tmp',
  'temp',
  'import',
  'imports',
  '桌面',
  '下载',
  '文档',
  '新建文件夹',
  '导入',
  '素材',
  '正文',
  '大纲',
  '设定',
  '世界观',
  '参考资料'
])

const BLOCKED_EXECUTABLE_EXTS = new Set(['.exe', '.bat', '.cmd', '.ps1', '.sh', '.msi', '.dll', '.com', '.vbs', '.scr'])

function decodePdfLiteralString(raw: string): string {
  return raw
    .replace(/\\n/g, '\n')
    .replace(/\\r/g, '\r')
    .replace(/\\t/g, '\t')
    .replace(/\\([()\\])/g, '$1')
    .replace(/\\([0-7]{1,3})/g, (_, oct) => String.fromCharCode(parseInt(oct, 8)))
}

function decodePdfHexString(hex: string): string {
  const clean = hex.replace(/\s+/g, '')
  if (!clean) return ''
  const padded = clean.length % 2 === 0 ? clean : `${clean}0`
  const bytes = Buffer.from(padded, 'hex')
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    let out = ''
    for (let i = 2; i + 1 < bytes.length; i += 2) {
      out += String.fromCharCode((bytes[i] << 8) | bytes[i + 1])
    }
    return out
  }
  return bytes.toString('utf8').replace(/\0/g, '')
}

function extractPdfTextPureJs(filePath: string): string {
  const buf = fs.readFileSync(filePath)
  const rawLatin = buf.toString('latin1')
  const texts: string[] = []

  const extractStringOps = (chunk: string) => {
    const ops = chunk.match(/\((?:\\.|[^()\\])*\)\s*(?:Tj|'|")|<[0-9A-Fa-f\s]+>\s*Tj|\[(?:[^\[\]]*)\]\s*TJ/g)
    if (!ops) return
    for (const op of ops) {
      if (op.endsWith('TJ')) {
        const parts: string[] = []
        const tokenRe = /\(((?:\\.|[^()\\])*)\)|<([0-9A-Fa-f\s]+)>/g
        let tm: RegExpExecArray | null
        while ((tm = tokenRe.exec(op)) !== null) {
          if (tm[1] !== undefined) parts.push(decodePdfLiteralString(tm[1]))
          else if (tm[2] !== undefined) parts.push(decodePdfHexString(tm[2]))
        }
        const line = parts.join('')
        if (line.trim()) texts.push(line.trim())
        continue
      }
      const litMatch = op.match(/^\(((?:\\.|[^()\\])*)\)/)
      if (litMatch?.[1] !== undefined) {
        const line = decodePdfLiteralString(litMatch[1])
        if (line.trim()) texts.push(line.trim())
        continue
      }
      const hexMatch = op.match(/^<([0-9A-Fa-f\s]+)>/)
      if (hexMatch?.[1] !== undefined) {
        const line = decodePdfHexString(hexMatch[1])
        if (line.trim()) texts.push(line.trim())
      }
    }
  }

  extractStringOps(rawLatin)
  const streamRegex = /stream\r?\n([\s\S]*?)\r?\nendstream/g
  let m: RegExpExecArray | null
  while ((m = streamRegex.exec(rawLatin)) !== null) {
    try {
      const rawStream = Buffer.from(m[1], 'latin1')
      const inflated = zlib.inflateSync(rawStream).toString('latin1')
      extractStringOps(inflated)
    } catch {
      // ignore non-deflate or image streams
    }
  }

  return texts.join('\n').trim()
}

export async function extractPdfText(filePath: string): Promise<string> {
  const pyScript = `
import sys
p = sys.argv[1]
text_parts = []
try:
    import fitz
    with fitz.open(p) as doc:
        for page in doc:
            t = page.get_text("text") or ""
            if t.strip():
                text_parts.append(t.strip())
except Exception:
    try:
        from pypdf import PdfReader
        reader = PdfReader(p)
        for page in reader.pages:
            t = page.extract_text() or ""
            if t.strip():
                text_parts.append(t.strip())
    except Exception as e:
        sys.stderr.write(f"PDF 解析失败: {e}")
        sys.exit(2)
sys.stdout.write("\\n\\n".join(text_parts))
`.trim()

  const runPy = (cmd: string, prefixArgs: string[]) =>
    new Promise<string>((resolve, reject) => {
      execFile(
        cmd,
        [...prefixArgs, '-c', pyScript, filePath],
        {
          timeout: 25000,
          windowsHide: true,
          maxBuffer: 16 * 1024 * 1024,
          env: buildPythonEnvWithDeps(process.env)
        },
        (err, stdout, stderr) => {
          if (err) {
            reject(new Error(stderr?.trim() || err.message || 'PDF 解析失败'))
            return
          }
          resolve((stdout || '').trim())
        }
      )
    })

  const realPy = await findRealPythonAsync()
  if (realPy) {
    try {
      return await runPy(realPy.cmd, realPy.prefixArgs)
    } catch (err) {
      const fallback = extractPdfTextPureJs(filePath)
      if (fallback.trim()) return fallback
      throw err
    }
  }

  const fallback = extractPdfTextPureJs(filePath)
  if (fallback.trim()) return fallback
  throw new Error('未检测到可用 Python PDF 解析依赖（fitz/pypdf），且内置纯 JS 引擎未在 PDF 中检测到文本流')
}

export function guessFileRole(fileName: string, previewText: string): ImportFileRole {
  const name = fileName.toLowerCase()
  const sample = previewText.slice(0, 1000)

  if (/选题简报|扫榜报告/.test(name)) return 'radar-brief'
  if (/世界观|设定|规则|正典/.test(name)) return 'world'
  if (/人物|角色|小传/.test(name)) return 'character'
  if (/声口|文风/.test(name)) return 'style-sample'
  if (/大纲|细纲|节拍|卡点|dna|总案/.test(name)) return 'outline'
  if (/全文|第\s*\d+\s*[章节集]|正文|草稿/.test(name)) return 'prose'

  if (/Story DNA|分章细纲|剧情段|故事弧|节拍表/.test(sample)) return 'outline'
  if (/RULE-|世界规则|设定集/.test(sample)) return 'world'
  if (/CHAR-|角色卡|人物小传/.test(sample)) return 'character'
  if (/第[一二三四五六七八九十百千0-9]+[章节回]/.test(sample)) return 'prose'

  return 'custom'
}

export function detectNovelTitle(filePath: string, previewText: string): string {
  const fileName = path.basename(filePath, path.extname(filePath))

  const fileBracket = fileName.match(/《([^》]{1,40})》/)
  if (fileBracket?.[1]?.trim()) {
    return fileBracket[1].trim()
  }

  const parentDir = path.basename(path.dirname(filePath))
  const parentBracket = parentDir.match(/《([^》]{1,40})》/)
  if (parentBracket?.[1]?.trim()) {
    return parentBracket[1].trim()
  }

  if (parentDir && !GENERIC_PARENT_FOLDERS.has(parentDir.toLowerCase()) && !/^[a-z]:$/i.test(parentDir)) {
    const grandParent = path.basename(path.dirname(path.dirname(filePath)))
    if (['正文', '大纲', '设定', '参考资料', '世界观'].includes(parentDir) && grandParent && !GENERIC_PARENT_FOLDERS.has(grandParent.toLowerCase())) {
      return grandParent.replace(/^《|》$/g, '').trim()
    }
    if (!/^ink[-_]/i.test(parentDir)) {
      return parentDir.replace(/^《|》$/g, '').trim()
    }
  }

  const textBracket = previewText.slice(0, 500).match(/《([^》]{1,40})》/)
  if (textBracket?.[1]?.trim()) {
    return textBracket[1].trim()
  }

  const cleanedStem = fileName
    .replace(/^(?:第\s*\d+\s*[章节集回][_-]?)/, '')
    .replace(/[_-]?(?:故事大纲|大纲|细纲|世界观设定|世界观|设定集|设定|人物小传|人物卡|人物|正文|草稿|全文|第\s*\d+\s*[章节集回])$/i, '')
    .trim()

  return cleanedStem || '未分类作品'
}

function decodeTextBuffer(buf: Buffer): string {
  const utf8 = buf.toString('utf8')
  const replacementCount = (utf8.match(/\uFFFD/g) || []).length
  if (replacementCount === 0) return utf8.replace(/^\uFEFF/, '')
  return iconv.decode(buf, 'gb18030')
}

function stripCommonZipRoot(relPaths: string[]): { commonRoot: string | null; stripPrefix: string } {
  const topSegments = new Set<string>()
  let allInsideFolder = true
  for (const p of relPaths) {
    const norm = p.replace(/\\/g, '/')
    if (!norm.includes('/')) {
      allInsideFolder = false
      break
    }
    topSegments.add(norm.split('/')[0])
  }
  if (allInsideFolder && topSegments.size === 1) {
    const only = Array.from(topSegments)[0]
    return { commonRoot: only, stripPrefix: `${only}/` }
  }
  return { commonRoot: null, stripPrefix: '' }
}

function classifyZipEntry(relPath: string): 'world' | 'outline' | 'prose' | 'other' {
  const norm = relPath.replace(/\\/g, '/').toLowerCase()
  const base = path.basename(norm)
  if (base.includes('声口卡') || base.includes('写作状态')) return 'other'
  if (norm.startsWith('设定/') || /世界观|设定|规则/.test(base)) return 'world'
  if (
    norm.startsWith('大纲/') ||
    norm.startsWith('阶段细纲/') ||
    /大纲|细纲|故事dna|故事架构|脑洞与节拍|季播总案|卡点/.test(base)
  ) {
    return 'outline'
  }
  if (norm.startsWith('正文/') || norm.startsWith('剧本/') || /第\d+[章节集回]/.test(base)) {
    return 'prose'
  }
  return 'other'
}

export class ImporterService {
  constructor(
    private readonly projectManager: ProjectManager,
    private readonly store?: AppDataStore
  ) {}

  async parsePaths(inputPaths: string[]): Promise<ImportedFileItem[]> {
    const collectedFiles: string[] = []

    const collect = (p: string, depth: number) => {
      if (!fs.existsSync(p) || depth > 4) return
      const stat = fs.statSync(p)
      if (stat.isFile()) {
        if (/\.(pdf|docx|txt|md)$/i.test(p)) collectedFiles.push(p)
      } else if (stat.isDirectory()) {
        for (const entry of fs.readdirSync(p, { withFileTypes: true })) {
          if (entry.name.startsWith('.') || entry.name === 'node_modules') continue
          collect(path.join(p, entry.name), depth + 1)
        }
      }
    }

    for (const p of inputPaths) {
      collect(p, 0)
    }

    const results: ImportedFileItem[] = []
    for (const filePath of collectedFiles) {
      results.push(await this.parseSingleFile(filePath))
    }
    return results
  }

  async parseSingleFile(filePath: string): Promise<ImportedFileItem> {
    const fileName = path.basename(filePath)
    const ext = path.extname(filePath).toLowerCase()
    const id = `imp_${crypto.createHash('md5').update(filePath).digest('hex').slice(0, 10)}`

    try {
      let markdownContent = ''
      if (ext === '.pdf') {
        markdownContent = (await extractPdfText(filePath)).trim()
      } else if (ext === '.docx') {
        const res = await mammoth.convertToHtml({ path: filePath })
        markdownContent = turndown.turndown(res.value || '').trim()
      } else {
        const buf = fs.readFileSync(filePath)
        markdownContent = decodeTextBuffer(buf).trim()
      }

      const previewText = markdownContent.slice(0, 800)
      const role = guessFileRole(fileName, previewText)
      return {
        id,
        sourcePath: filePath,
        fileName,
        ext,
        role,
        previewText,
        markdownContent,
        charCount: markdownContent.replace(/\s+/g, '').length
      }
    } catch (err) {
      return {
        id,
        sourcePath: filePath,
        fileName,
        ext,
        role: 'custom',
        previewText: '',
        markdownContent: '',
        charCount: 0,
        error: err instanceof Error ? err.message : String(err)
      }
    }
  }

  async parseBatchImportFiles(paths: string[]): Promise<BatchImportItem[]> {
    const out: BatchImportItem[] = []
    const docPaths: string[] = []
    const zipPaths: string[] = []

    const walkZipOrDoc = (p: string, depth: number) => {
      if (!fs.existsSync(p) || depth > 4) return
      const stat = fs.statSync(p)
      if (stat.isFile()) {
        if (/\.zip$/i.test(p)) zipPaths.push(p)
        else if (/\.(pdf|docx|txt|md)$/i.test(p)) docPaths.push(p)
      } else if (stat.isDirectory()) {
        for (const entry of fs.readdirSync(p, { withFileTypes: true })) {
          if (entry.name.startsWith('.') || entry.name === 'node_modules') continue
          walkZipOrDoc(path.join(p, entry.name), depth + 1)
        }
      }
    }

    for (const p of paths) {
      walkZipOrDoc(p, 0)
    }

    for (const zp of zipPaths) {
      const fileName = path.basename(zp)
      const id = `imp_${crypto.createHash('md5').update(zp).digest('hex').slice(0, 10)}`
      try {
        const preview = await this.previewProjectZip(zp)
        const summaryLines = [
          `【ZIP 完整作品包】《${preview.suggestedTitle}》`,
          `- 共包含 ${preview.totalFiles} 份文件（世界观/设定 ${preview.worldFiles.length}，大纲/节拍 ${preview.outlineFiles.length}，正文/剧本 ${preview.proseFiles.length}）`,
          `- 识别模板：${preview.suggestedMode}`,
          preview.proseFiles.length > 0 ? `- 正文样例：${preview.proseFiles.slice(0, 5).join('、')}` : ''
        ]
          .filter(Boolean)
          .join('\n')
        out.push({
          id,
          filePath: path.resolve(zp),
          fileName,
          ext: '.zip',
          selected: true,
          detectedNovelTitle: preview.suggestedTitle,
          role: 'full-project',
          charCount: preview.totalFiles,
          previewText: summaryLines,
          markdownContent: summaryLines,
          isZipArchive: true,
          zipFileCount: preview.totalFiles
        })
      } catch (err) {
        out.push({
          id,
          filePath: path.resolve(zp),
          fileName,
          ext: '.zip',
          selected: false,
          detectedNovelTitle: path.basename(zp, '.zip'),
          role: 'full-project',
          charCount: 0,
          previewText: '',
          markdownContent: '',
          isZipArchive: true,
          error: err instanceof Error ? err.message : String(err)
        })
      }
    }

    const parsedDocs = await this.parsePaths(docPaths)
    for (const item of parsedDocs) {
      out.push({
        id: item.id,
        filePath: item.sourcePath,
        fileName: item.fileName,
        ext: item.ext,
        selected: !item.error && item.charCount > 0,
        detectedNovelTitle: detectNovelTitle(item.sourcePath, item.previewText),
        role: item.role,
        charCount: item.charCount,
        previewText: item.previewText,
        markdownContent: item.markdownContent,
        error: item.error
      })
    }

    return out
  }

  async archiveBatchToUnclassified(params: {
    items: BatchImportItem[]
    workspaceRoot: string
    store?: AppDataStore
  }): Promise<{ archivedProjects: ProjectSummary[]; unclassifiedRoot: string }> {
    const resolvedWs = path.resolve(params.workspaceRoot)
    const unclassifiedRoot = path.join(resolvedWs, '未分类')
    fs.mkdirSync(unclassifiedRoot, { recursive: true })

    const activeItems = params.items.filter((i) => i.selected && !i.error)
    const archivedProjects: ProjectSummary[] = []
    const byRoot = new Map<string, ProjectSummary>()

    // 1. Archive .zip packages directly into Contents/未分类/<title>/
    for (const item of activeItems.filter((x) => x.isZipArchive || x.ext.toLowerCase() === '.zip')) {
      const preview = await this.previewProjectZip(item.filePath)
      const rawTitle = (item.detectedNovelTitle || preview.suggestedTitle || '导入作品').trim()
      const safeTitle = rawTitle.replace(/[\\/:*?"<>|]/g, '_') || '导入作品'
      let targetRoot = path.resolve(unclassifiedRoot, safeTitle)
      if (!targetRoot.startsWith(resolvedWs + path.sep)) {
        throw new Error('安全拦截：归档目标路径越出工作区')
      }
      if (fs.existsSync(targetRoot)) {
        let idx = 2
        while (fs.existsSync(path.resolve(unclassifiedRoot, `${safeTitle}_${idx}`))) idx++
        targetRoot = path.resolve(unclassifiedRoot, `${safeTitle}_${idx}`)
      }
      fs.mkdirSync(targetRoot, { recursive: true })

      const zip = await JSZip.loadAsync(fs.readFileSync(item.filePath))
      const rawEntries = Object.keys(zip.files).filter(
        (k) => !zip.files[k].dir && !k.startsWith('__MACOSX/') && !k.includes('..') && !path.isAbsolute(k)
      )
      const { stripPrefix } = stripCommonZipRoot(rawEntries)
      let restoredMeta: { annotations?: AnnotationThread[]; canonLocks?: string[] } | null = null

      for (const rawKey of rawEntries) {
        const rel = (stripPrefix ? rawKey.slice(stripPrefix.length) : rawKey).replace(/\\/g, '/')
        if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) continue
        const ext = path.extname(rel).toLowerCase()
        if (BLOCKED_EXECUTABLE_EXTS.has(ext)) continue
        if (path.basename(rel) === '.inknexus-meta.json') {
          try {
            restoredMeta = JSON.parse(await zip.files[rawKey].async('string')) as {
              annotations?: AnnotationThread[]
              canonLocks?: string[]
            }
          } catch {
            // ignore
          }
          continue
        }
        const destAbs = path.resolve(targetRoot, rel)
        if (!destAbs.startsWith(targetRoot + path.sep)) continue
        fs.mkdirSync(path.dirname(destAbs), { recursive: true })
        fs.writeFileSync(destAbs, await zip.files[rawKey].async('nodebuffer'))
      }

      fs.mkdirSync(path.join(targetRoot, preview.suggestedMode === 'drama-script' ? '剧本' : '正文'), {
        recursive: true
      })

      const activeStore = params.store ?? this.store
      if (activeStore && restoredMeta) {
        for (const lockRel of restoredMeta.canonLocks ?? []) {
          if (typeof lockRel === 'string' && lockRel.trim()) activeStore.setCanonLock(targetRoot, lockRel, true)
        }
        for (const ann of restoredMeta.annotations ?? []) {
          if (ann && typeof ann.id === 'string' && typeof ann.filePath === 'string') {
            const relPart = path.isAbsolute(ann.filePath) ? path.basename(ann.filePath) : ann.filePath
            activeStore.upsertAnnotation(targetRoot, { ...ann, filePath: path.resolve(targetRoot, relPart) })
          }
        }
      }

      const summary = this.projectManager.buildSummary(
        targetRoot,
        {
          id: '',
          title: path.basename(targetRoot),
          rootPath: targetRoot,
          mode: preview.suggestedMode,
          category: 'unclassified',
          tags: ['待分类'],
          chapterCount: 0,
          wordCount: 0,
          lastModified: Date.now()
        },
        resolvedWs
      )
      byRoot.set(targetRoot.toLowerCase(), summary)
    }

    // 2. Archive loose files grouped by detectedNovelTitle into Contents/未分类/<title>/
    const looseGroups = new Map<string, BatchImportItem[]>()
    for (const item of activeItems.filter((x) => !x.isZipArchive && x.ext.toLowerCase() !== '.zip')) {
      const key = (item.detectedNovelTitle || '').trim() || '未命名导入作品'
      const arr = looseGroups.get(key) ?? []
      arr.push(item)
      looseGroups.set(key, arr)
    }

    for (const [title, group] of looseGroups.entries()) {
      const safeTitle = title.replace(/[\\/:*?"<>|]/g, '_') || '未命名导入作品'
      let targetRoot = path.resolve(unclassifiedRoot, safeTitle)
      if (!targetRoot.startsWith(resolvedWs + path.sep)) {
        throw new Error('安全拦截：归档目标路径越出工作区')
      }
      if (!fs.existsSync(targetRoot)) {
        fs.mkdirSync(targetRoot, { recursive: true })
        fs.mkdirSync(path.join(targetRoot, '正文'), { recursive: true })
      }
      for (const f of group) {
        const stem = path.basename(f.fileName, path.extname(f.fileName)).replace(/[\\/:*?"<>|]/g, '_') || '素材'
        const subFolder =
          f.role === 'world' || f.role === 'character'
            ? '设定'
            : f.role === 'outline'
              ? '大纲'
              : f.role === 'prose'
                ? '正文'
                : '参考资料'
        const destDir = path.join(targetRoot, subFolder)
        fs.mkdirSync(destDir, { recursive: true })
        let destFile = path.join(destDir, `${stem}.md`)
        let idx = 2
        while (fs.existsSync(destFile)) {
          destFile = path.join(destDir, `${stem}_${idx++}.md`)
        }
        fs.writeFileSync(destFile, f.markdownContent || '', 'utf8')
      }
      const summary = this.projectManager.buildSummary(
        targetRoot,
        {
          id: '',
          title: path.basename(targetRoot),
          rootPath: targetRoot,
          mode: 'long-novel',
          category: 'unclassified',
          tags: ['待分类'],
          chapterCount: 0,
          wordCount: 0,
          lastModified: Date.now()
        },
        resolvedWs
      )
      byRoot.set(targetRoot.toLowerCase(), summary)
    }

    for (const s of byRoot.values()) {
      archivedProjects.push(s)
    }
    return { archivedProjects, unclassifiedRoot }
  }

  async previewProjectZip(zipPath: string): Promise<ZipImportPreview> {
    if (!fs.existsSync(zipPath)) {
      throw new Error(`找不到压缩包：${zipPath}`)
    }
    const zip = await JSZip.loadAsync(fs.readFileSync(zipPath))
    const rawEntries = Object.keys(zip.files).filter(
      (k) =>
        !zip.files[k].dir &&
        !k.startsWith('__MACOSX/') &&
        !k.includes('..') &&
        !path.isAbsolute(k)
    )

    const { commonRoot, stripPrefix } = stripCommonZipRoot(rawEntries)
    const relPaths = rawEntries.map((e) => (stripPrefix ? e.slice(stripPrefix.length) : e)).filter(Boolean)

    const worldFiles: string[] = []
    const outlineFiles: string[] = []
    const proseFiles: string[] = []
    const otherFiles: string[] = []
    let hasAnnotations = false
    let metaTitle: string | undefined

    for (let i = 0; i < relPaths.length; i++) {
      const rel = relPaths[i]
      const rawKey = rawEntries[i]
      if (path.basename(rel) === '.inknexus-meta.json') {
        try {
          const metaRaw = await zip.files[rawKey].async('string')
          const parsed = JSON.parse(metaRaw) as {
            title?: string
            annotations?: unknown[]
            canonLocks?: unknown[]
          }
          if (parsed.title) metaTitle = String(parsed.title)
          if (Array.isArray(parsed.annotations) && parsed.annotations.length > 0) {
            hasAnnotations = true
          }
        } catch {
          // ignore invalid meta json
        }
        continue
      }

      const bucket = classifyZipEntry(rel)
      if (bucket === 'world') worldFiles.push(rel)
      else if (bucket === 'outline') outlineFiles.push(rel)
      else if (bucket === 'prose') proseFiles.push(rel)
      else otherFiles.push(rel)
    }

    const allLower = relPaths.map((p) => p.toLowerCase())
    let suggestedMode: CreationMode = 'long-novel'
    if (allLower.some((p) => p.includes('00_季播总案与资产表.md') || p.startsWith('剧本/'))) {
      suggestedMode = 'drama-script'
    } else if (allLower.some((p) => p.includes('00_脑洞与节拍.md') || p.includes('01_轻量状态.md'))) {
      suggestedMode = 'short-webnovel'
    }

    const zipStem = path
      .basename(zipPath, path.extname(zipPath))
      .replace(/[_-]?完整工程包$/i, '')
      .replace(/^《|》$/g, '')
      .trim()

    const suggestedTitle =
      (metaTitle || (commonRoot ? commonRoot.replace(/^《|》$/g, '').trim() : '') || zipStem || '导入作品')

    return {
      zipPath: path.resolve(zipPath),
      suggestedTitle,
      suggestedMode,
      totalFiles: worldFiles.length + outlineFiles.length + proseFiles.length + otherFiles.length,
      worldFiles,
      outlineFiles,
      proseFiles,
      otherFiles,
      hasAnnotations
    }
  }

  async importProjectZip(params: {
    zipPath: string
    workspaceRoot: string
    title?: string
    mode?: CreationMode
    backupOriginal?: boolean
    store?: AppDataStore
  }): Promise<{ summary: ProjectSummary; backupDir?: string }> {
    const preview = await this.previewProjectZip(params.zipPath)
    const rawTitle = (params.title || preview.suggestedTitle || '导入作品').trim()
    const safeTitle = rawTitle.replace(/[\\/:*?"<>|]/g, '_') || '导入作品'
    const mode = params.mode || preview.suggestedMode
    const catFolder = CATEGORY_FOLDER_MAP[mode]

    const resolvedWs = path.resolve(params.workspaceRoot)
    const categoryDir = path.join(resolvedWs, catFolder)
    fs.mkdirSync(categoryDir, { recursive: true })

    let targetRoot = path.resolve(categoryDir, safeTitle)
    if (!targetRoot.startsWith(resolvedWs + path.sep)) {
      throw new Error('安全拦截：目标工程路径越出工作区')
    }

    let backupDir: string | undefined
    if (params.backupOriginal) {
      const backupsBase = path.join(resolvedWs, '.backups')
      backupDir = path.join(backupsBase, `${safeTitle}_${Date.now()}`)
      fs.mkdirSync(backupDir, { recursive: true })
      fs.copyFileSync(params.zipPath, path.join(backupDir, path.basename(params.zipPath)))
      if (fs.existsSync(targetRoot)) {
        copyDirRecursiveSync(targetRoot, path.join(backupDir, 'previous-project'))
      }
    }

    if (fs.existsSync(targetRoot) && !params.backupOriginal) {
      let idx = 2
      while (fs.existsSync(path.resolve(categoryDir, `${safeTitle}_${idx}`))) {
        idx++
      }
      targetRoot = path.resolve(categoryDir, `${safeTitle}_${idx}`)
    }

    fs.mkdirSync(targetRoot, { recursive: true })

    const zip = await JSZip.loadAsync(fs.readFileSync(params.zipPath))
    const rawEntries = Object.keys(zip.files).filter(
      (k) =>
        !zip.files[k].dir &&
        !k.startsWith('__MACOSX/') &&
        !k.includes('..') &&
        !path.isAbsolute(k)
    )
    const { stripPrefix } = stripCommonZipRoot(rawEntries)

    let restoredMeta: { annotations?: AnnotationThread[]; canonLocks?: string[] } | null = null

    for (const rawKey of rawEntries) {
      const rel = (stripPrefix ? rawKey.slice(stripPrefix.length) : rawKey).replace(/\\/g, '/')
      if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) continue
      const ext = path.extname(rel).toLowerCase()
      if (BLOCKED_EXECUTABLE_EXTS.has(ext)) continue

      if (path.basename(rel) === '.inknexus-meta.json') {
        try {
          restoredMeta = JSON.parse(await zip.files[rawKey].async('string')) as {
            annotations?: AnnotationThread[]
            canonLocks?: string[]
          }
        } catch {
          // ignore malformed meta
        }
        continue
      }

      const destAbs = path.resolve(targetRoot, rel)
      if (!destAbs.startsWith(targetRoot + path.sep)) continue
      fs.mkdirSync(path.dirname(destAbs), { recursive: true })
      fs.writeFileSync(destAbs, await zip.files[rawKey].async('nodebuffer'))
    }

    // Ensure project markers exist so ProjectManager recognizes the folder reliably
    fs.mkdirSync(path.join(targetRoot, mode === 'drama-script' ? '剧本' : '正文'), { recursive: true })
    fs.mkdirSync(path.join(targetRoot, '交付'), { recursive: true })

    const activeStore = params.store ?? this.store
    if (activeStore && restoredMeta) {
      if (Array.isArray(restoredMeta.canonLocks)) {
        for (const lockRel of restoredMeta.canonLocks) {
          if (typeof lockRel === 'string' && lockRel.trim()) {
            activeStore.setCanonLock(targetRoot, lockRel, true)
          }
        }
      }
      if (Array.isArray(restoredMeta.annotations)) {
        for (const ann of restoredMeta.annotations) {
          if (ann && typeof ann.id === 'string' && typeof ann.filePath === 'string') {
            const relPart = path.isAbsolute(ann.filePath) ? path.basename(ann.filePath) : ann.filePath
            activeStore.upsertAnnotation(targetRoot, {
              ...ann,
              filePath: path.resolve(targetRoot, relPart)
            })
          }
        }
      }
    }

    const summary = this.projectManager.buildSummary(targetRoot, {
      id: '',
      title: safeTitle,
      rootPath: targetRoot,
      mode,
      category: mode,
      tags: [mode === 'short-webnovel' ? '短篇网文' : mode === 'drama-script' ? 'AI 剧本' : '长文小说'],
      chapterCount: 0,
      wordCount: 0,
      lastModified: Date.now()
    }, resolvedWs)

    return { summary, backupDir }
  }

  materializeIntoProject(params: {
    parentDir: string
    title: string
    mode: CreationMode
    files: ImportedFileItem[]
  }): { summary: ProjectSummary; writtenPaths: string[]; primaryRelPath: string } {
    const { summary } = this.projectManager.createNewProject({
      parentDir: params.parentDir,
      title: params.title,
      mode: params.mode
    })

    const writtenPaths: string[] = []
    let primaryRelPath = ''

    const usedNames = new Set<string>()
    const uniqueBase = (name: string) => {
      const stem = path.basename(name, path.extname(name))
      let candidate = `${stem}.md`
      let i = 2
      while (usedNames.has(candidate.toLowerCase())) {
        candidate = `${stem}_${i++}.md`
      }
      usedNames.add(candidate.toLowerCase())
      return candidate
    }

    for (const file of params.files) {
      if (file.error || !file.markdownContent) continue
      const safeName = uniqueBase(file.fileName)
      let relTarget = path.join('参考资料', safeName).replace(/\\/g, '/')

      if (file.role === 'world') {
        relTarget = params.mode === 'long-novel' ? `设定/世界观/${safeName}` : `参考资料/世界观_${safeName}`
      } else if (file.role === 'outline') {
        relTarget =
          params.mode === 'long-novel'
            ? `大纲/${safeName}`
            : params.mode === 'short-webnovel'
              ? `参考资料/大纲_${safeName}`
              : `参考资料/分集参考_${safeName}`
      } else if (file.role === 'prose') {
        relTarget = params.mode === 'drama-script' ? `参考资料/小说原稿_${safeName}` : `正文/导入_${safeName}`
      } else if (file.role === 'character') {
        relTarget = params.mode === 'long-novel' ? `设定/${safeName}` : `参考资料/人物_${safeName}`
      } else if (file.role === 'style-sample') {
        relTarget = params.mode === 'long-novel' ? `正文/导入声口_${safeName}` : `参考资料/声口_${safeName}`
      }

      const absTarget = this.projectManager.assertInsideProject(summary.rootPath, relTarget)
      fs.mkdirSync(path.dirname(absTarget), { recursive: true })
      fs.writeFileSync(absTarget, file.markdownContent, 'utf8')
      writtenPaths.push(relTarget)
      if (!primaryRelPath) primaryRelPath = relTarget
    }

    const updated = this.projectManager.buildSummary(summary.rootPath, summary)
    return {
      summary: updated,
      writtenPaths,
      primaryRelPath: primaryRelPath || '大纲/00_故事DNA.md'
    }
  }
}
