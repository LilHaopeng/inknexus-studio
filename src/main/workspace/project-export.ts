import fs from 'fs'
import { randomUUID } from 'crypto'
import os from 'os'
import path from 'path'
import JSZip from 'jszip'
import type { ExportFormat, ExportScope, ProjectExportAvailability } from '@shared/types'
import { stripAgentMarkupForDisplay, stripAgentMarkupPreservingMarkdown } from '../../shared/agent-markup-filter'
import { SkillLoader } from '../orchestrator/skill-loader'
import { AppDataStore } from '../storage/appdata-store'
import { PythonRunner } from './python-runner'

export interface ExportableAssetFile {
  relPath: string
  absPath: string
  heading: string
  category: 'world' | 'outline' | 'prose' | 'other'
}

export interface SelectedDeliverableAssets {
  category: 'prose' | 'outline' | 'world' | 'mixed'
  files: Array<ExportableAssetFile & { wordCount: number }>
}

const IGNORED_EXPORT_DIRS = new Set(['.git', 'node_modules', '交付', '版本', '.backups', '.raw-backup'])
const naturalOrder = new Intl.Collator('zh-CN', { numeric: true })
const multipliers: Record<string, number> = { 十: 10, 百: 100, 千: 1000 }

/** Decode the numeric part of 第十二卷, 第〇三章 and 001. */
export function parseStoryOrdinal(raw: string): number {
  if (!raw) return NaN
  if (/^\d+$/.test(raw)) return Number(raw)
  let total = 0
  let group = 0
  let digit = 0
  for (const c of raw.replace(/两/g, '二').replace(/〇/g, '零')) {
    const value = '零一二三四五六七八九'.indexOf(c)
    if (value >= 0) digit = digit * 10 + value
    else if (c === '万') {
      total += (group + digit || 1) * 10000
      group = digit = 0
    } else if (multipliers[c]) {
      group += (digit || 1) * multipliers[c]
      digit = 0
    } else return NaN
  }
  return total + group + digit
}

function sortName(name: string): string {
  return name.replace(/^(第|卷|分卷)([零〇一二三四五六七八九十百千万两]+)/, (_, prefix: string, n: string) =>
    prefix + parseStoryOrdinal(n))
}

/** Each completion card owns a separate immutable output, even within one second. */
export function uniqueDeliveryFileName(title: string): string {
  const safeTitle = title.trim().replace(/[\\/:*?"<>|]/g, '_') || '未命名作品'
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..+/, '').replace('T', '-')
  return `《${safeTitle}》_交付_${stamp}_${randomUUID().slice(0, 8)}.docx`
}

function writeFreshExport(outputDir: string, name: string, data: string | Buffer): string {
  const extension = path.extname(name)
  let output = path.join(outputDir, name)
  if (fs.existsSync(output)) {
    output = path.join(outputDir, `${path.basename(name, extension)}_${randomUUID().slice(0, 8)}${extension}`)
  }
  fs.writeFileSync(output, data, { flag: 'wx' })
  return output
}

function classifyExportFile(relPath: string): 'world' | 'outline' | 'prose' | 'other' {
  const norm = relPath.replace(/\\/g, '/').toLowerCase()
  const base = path.basename(norm)

  // A chapter title is free text. Directory membership takes priority over title keywords.
  if (/(?:^|\/)(?:参考资料|资料|参考|素材|追踪|参考文献|参考作品)\//.test(norm)) return 'other'
  if (/^(?:readme|license)\.(?:txt|md)$/.test(base)) return 'other'
  if (/^导入声口_/.test(base)) return 'other'
  if (/^(?:\d+[_-])?(?:文风与声口卡|声口卡|写作状态)(?:[_.-]|$)/.test(base)) return 'other'
  if (/^(?:正文|剧本)\//.test(norm)) return 'prose'
  if (/^(?:大纲|阶段细纲)\//.test(norm)) return 'outline'
  if (!norm.includes('/') && /^第[\d零〇一二三四五六七八九十百千万两]+[章节集回]/.test(base)) return 'prose'

  if (
    norm.startsWith('设定/') ||
    norm === '规划/worldplan.md' ||
    /世界观|设定|规则|人物卡|角色状态/.test(base)
  ) {
    return 'world'
  }

  if (
    norm === '规划/outlineplan.md' ||
    /大纲|细纲|故事dna|故事架构|脑洞与节拍|季播总案|卡点|伏笔/.test(base)
  ) {
    return 'outline'
  }

  return 'other'
}

export function countSubstantiveBodyChars(markdown: string): number {
  const withoutComments = markdown.replace(/<!--[\s\S]*?-->/g, '')
  const clean = stripAgentMarkupPreservingMarkdown(withoutComments)
  const placeholderTokenRe =
    /\[(?:待填写|待补充|待写作|待定调|试写确认后填入|试写定调后固化|外貌锚点|空间锚点|音色\/语速|TODO|TBD)\]/i
  let count = 0
  for (const rawLine of clean.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line) continue
    if (/^#{1,6}\s+/.test(line)) continue
    if (/^[-*_]{3,}\s*$/.test(line)) continue
    if (
      line === '- 当前进度：立项待试写' ||
      line === '- 红果 40× 合规红线：单集旁白/OS 占比 ≤ 20%，以角色口型对白推进' ||
      line === '- **红果 40× 合规红线**：单集旁白/OS 占比 ≤ 20%，以角色口型对白推进' ||
      /^[-*]\s*\*\*(?:体量模板|剧种模板)\*\*\s*[:：]\s*(?:flash\s*\(1-3万字\)|microdrama\s*\(2-5万字\)|ai-drama|comic-drama|shadiao)\s*$/i.test(
        line
      )
    ) {
      continue
    }
    if (/^[-*]\s*(?:\*\*[^*]+\*\*|[^:：]+)\s*[:：]\s*$/.test(line)) continue
    if (
      /^[-*]\s*(?:\*\*[^*]+\*\*|[^:：]+)\s*[:：]\s*\[?(?:待填写|待补充|待写作|待定调|试写确认后填入|试写定调后固化|外貌锚点|空间锚点|音色\/语速|TODO|TBD)\]?\s*$/i.test(
        line
      )
    ) {
      continue
    }
    if (
      placeholderTokenRe.test(line) &&
      line.replace(placeholderTokenRe, '').replace(/[-*:\s`"'()（）]/g, '').length < 6
    ) {
      continue
    }
    if (line.startsWith('|') && line.endsWith('|')) {
      const cells = line
        .slice(1, -1)
        .split('|')
        .map((c) => c.trim())
      const joined = cells.join('|')
      if (
        cells.every((c) => !c || /^:?-{2,}:?$/.test(c) || placeholderTokenRe.test(c)) ||
        joined === '节次|核心冲突|爽点维度|钩子' ||
        joined === '第1节|开篇入局||'
      ) {
        continue
      }
    }
    count += line.replace(/\s+/g, '').length
  }
  return count
}

export function isSubstantiveExportFile(absPath: string): boolean {
  try {
    if (!fs.existsSync(absPath) || !fs.statSync(absPath).isFile()) return false
    const raw = fs.readFileSync(absPath, 'utf8')
    return countSubstantiveBodyChars(raw) > 0
  } catch {
    return false
  }
}

export function selectDeliverableAssets(
  projectRoot: string,
  deliveredFiles: string[] = [],
  options: { strict?: boolean } = {}
): SelectedDeliverableAssets {
  const resolvedRoot = path.resolve(projectRoot)
  const buildEntry = (relRaw: string, absPath: string): (ExportableAssetFile & { wordCount: number }) | null => {
    try {
      if (!fs.existsSync(absPath) || !fs.statSync(absPath).isFile()) return null
      const raw = fs.readFileSync(absPath, 'utf8')
      const wordCount = countSubstantiveBodyChars(raw)
      if (wordCount <= 0) return null
      const relPath = relRaw.replace(/\\/g, '/')
      const heading = path.basename(absPath).replace(/\.(md|txt)$/i, '')
      return {
        relPath,
        absPath,
        heading,
        category: classifyExportFile(relPath),
        wordCount
      }
    } catch {
      return null
    }
  }

  const dedupeMirrors = (
    items: Array<ExportableAssetFile & { wordCount: number }>
  ): Array<ExportableAssetFile & { wordCount: number }> => {
    const hasSettingWorld = items.some((i) => i.relPath.toLowerCase().startsWith('设定/'))
    const hasOutlineAsset = items.some(
      (i) => i.relPath.toLowerCase().startsWith('大纲/') || i.relPath.toLowerCase().startsWith('阶段细纲/')
    )
    const filtered = items.filter((i) => {
      const lower = i.relPath.toLowerCase()
      if (lower === '规划/worldplan.md' && hasSettingWorld) return false
      if (lower === '规划/outlineplan.md' && hasOutlineAsset) return false
      if ((hasSettingWorld || hasOutlineAsset) && lower.startsWith('追踪/')) return false
      return true
    })
    const nonPlan = filtered.filter((i) => i.relPath.toLowerCase() !== '规划/plan.md')
    return nonPlan.length > 0 ? nonPlan : filtered
  }

  const pickByPriority = (
    candidates: Array<ExportableAssetFile & { wordCount: number }>
  ): SelectedDeliverableAssets | null => {
    const cleaned = dedupeMirrors(candidates)
    if (cleaned.length === 0) return null

    const prose = cleaned.filter((f) => f.category === 'prose')
    if (prose.length > 0) {
      return { category: 'prose', files: prose }
    }

    const world = cleaned.filter((f) => f.category === 'world')
    const outline = cleaned.filter((f) => f.category === 'outline')
    if (world.length > 0 || outline.length > 0) {
      const ordered = [...world, ...outline]
      const category: SelectedDeliverableAssets['category'] =
        world.length > 0 && outline.length > 0 ? 'mixed' : outline.length > 0 ? 'outline' : 'world'
      return { category, files: ordered }
    }

    return { category: 'mixed', files: cleaned }
  }

  // 1. Inspect files actually delivered in this run
  const deliveredEntries: Array<ExportableAssetFile & { wordCount: number }> = []
  const seenRel = new Set<string>()
  for (const rel of deliveredFiles) {
    const abs = path.resolve(resolvedRoot, rel.replace(/\\/g, '/'))
    const normRel = path.relative(resolvedRoot, abs).replace(/\\/g, '/')
    if (!normRel || path.isAbsolute(normRel) || normRel.startsWith('../') || normRel === '..' ||
        seenRel.has(normRel.toLowerCase())) {
      if (options.strict) throw new Error(`交付路径重复或无效：${rel}`)
      continue
    }
    seenRel.add(normRel.toLowerCase())
    const entry = buildEntry(normRel, abs)
    if (entry) deliveredEntries.push(entry)
    else if (options.strict) throw new Error(`待交付文件缺失、不可读或为空：${normRel}`)
  }

  // A confirmed batch may be only one chapter of a much larger book. Never substitute
  // another chapter, mirrored plan or project asset for a missing entry.
  if (options.strict) {
    if (!deliveredEntries.length) throw new Error('没有待交付的文件。')
    const categories = new Set(deliveredEntries.map((item) => item.category))
    if (categories.has('prose') && categories.size > 1) throw new Error('正文交付清单中混有非正文资料。')
    const first = deliveredEntries[0].category
    return { category: categories.size === 1 && first !== 'other' ? first : 'mixed', files: deliveredEntries }
  }

  const fromDelivered = pickByPriority(deliveredEntries)
  if (fromDelivered) return fromDelivered

  // 2. Fallback: scan substantive files across the project workspace
  const scannedEntries: Array<ExportableAssetFile & { wordCount: number }> = []
  for (const item of scanExportableAssets(resolvedRoot)) {
    const entry = buildEntry(item.relPath, item.absPath)
    if (entry) scannedEntries.push(entry)
  }
  const fromScan = pickByPriority(scannedEntries)
  if (fromScan) return fromScan

  return { category: 'world', files: [] }
}

export function scanExportableAssets(projectRoot: string, options: { strict?: boolean } = {}): ExportableAssetFile[] {
  if (!projectRoot || !fs.existsSync(projectRoot)) return []
  const files: ExportableAssetFile[] = []

  const walk = (dir: string) => {
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch (err) {
      if (options.strict) throw err
      return
    }
    entries.sort((a, b) => naturalOrder.compare(sortName(a.name), sortName(b.name)))
    for (const entry of entries) {
      if (entry.name.startsWith('.') || IGNORED_EXPORT_DIRS.has(entry.name)) continue
      const absPath = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        walk(absPath)
      } else if (entry.isFile() && /\.(md|txt)$/i.test(entry.name)) {
        const relPath = path.relative(projectRoot, absPath).replace(/\\/g, '/')
        const heading = entry.name.replace(/\.(md|txt)$/i, '')
        files.push({
          relPath,
          absPath,
          heading,
          category: classifyExportFile(relPath)
        })
      }
    }
  }

  walk(projectRoot)
  return files
}

export function inspectProjectExportAvailability(projectRoot: string): ProjectExportAvailability {
  try {
    const assets = scanExportableAssets(projectRoot)
    const worldCount = assets.filter((f) => f.category === 'world').length
    const outlineCount = assets.filter((f) => f.category === 'outline').length
    const proseCount = assets.filter((f) => f.category === 'prose').length
    return {
      hasWorld: worldCount > 0,
      hasOutline: outlineCount > 0,
      hasProse: proseCount > 0,
      worldCount,
      outlineCount,
      proseCount
    }
  } catch {
    return {
      hasWorld: false,
      hasOutline: false,
      hasProse: false,
      worldCount: 0,
      outlineCount: 0,
      proseCount: 0
    }
  }
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function renderBookHtml(title: string, scopeLabel: string, sections: Array<{ heading: string; body: string }>): string {
  const sectionHtml = sections
    .map((sec, idx) => {
      const paras = sec.body
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line) => `<p>${escapeHtml(line)}</p>`)
        .join('\n')
      return `
        <section class="chapter ${idx > 0 ? 'page-break' : ''}">
          <h2>${escapeHtml(sec.heading)}</h2>
          ${paras || '<p class="empty">（本章暂无内容）</p>'}
        </section>
      `
    })
    .join('\n')

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <title>${escapeHtml(title)} - ${escapeHtml(scopeLabel)}</title>
  <style>
    @page { size: A4; margin: 16mm 15mm; }
    * { box-sizing: border-box; }
    body {
      font-family: "Noto Serif SC", "Source Han Serif SC", "Songti SC", "SimSun", serif;
      color: #1e293b;
      line-height: 1.85;
      font-size: 11.5pt;
      margin: 0;
      padding: 0;
    }
    .cover {
      text-align: center;
      padding: 48px 16px 32px;
      border-bottom: 1px solid #cbd5e1;
      margin-bottom: 28px;
    }
    .cover h1 {
      font-size: 22pt;
      margin: 0 0 10px;
      letter-spacing: 0.04em;
      color: #0f172a;
    }
    .cover .subtitle {
      font-size: 10.5pt;
      color: #64748b;
    }
    .chapter.page-break {
      break-before: page;
      page-break-before: always;
    }
    .chapter h2 {
      font-size: 15pt;
      margin: 0 0 18px;
      padding-bottom: 8px;
      border-bottom: 1px solid #e2e8f0;
      color: #0f172a;
    }
    .chapter p {
      margin: 0 0 10px;
      text-indent: 2em;
      text-align: justify;
      word-break: break-word;
    }
    .chapter p.empty {
      color: #94a3b8;
      text-indent: 0;
    }
  </style>
</head>
<body>
  <header class="cover">
    <h1>《${escapeHtml(title)}》</h1>
    <div class="subtitle">${escapeHtml(scopeLabel)} · 墨枢 InkNexus Studio 排版导出</div>
  </header>
  ${sectionHtml}
</body>
</html>`
}

async function renderHtmlToPdf(html: string): Promise<Buffer> {
  const electronMod = await import('electron').catch(() => null)
  const BrowserWindowCtor = electronMod?.BrowserWindow
  if (!BrowserWindowCtor) {
    throw new Error('当前非桌面应用运行环境，无法调用 Electron PDF 排版引擎')
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ink-pdf-'))
  const tmpHtml = path.join(tmpDir, 'export.html')
  fs.writeFileSync(tmpHtml, html, 'utf8')

  const win = new BrowserWindowCtor({
    width: 900,
    height: 1200,
    show: false,
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false
    }
  })

  try {
    await win.loadFile(tmpHtml)
    const pdfData = await win.webContents.printToPDF({
      printBackground: true,
      pageSize: 'A4',
      margins: { top: 0.6, bottom: 0.6, left: 0.6, right: 0.6 }
    })
    return Buffer.from(pdfData)
  } finally {
    if (!win.isDestroyed()) {
      win.destroy()
    }
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
}

export async function exportProjectEnhanced(params: {
  projectRoot: string
  title: string
  scope: ExportScope
  format: ExportFormat
  outputDir?: string
  store?: AppDataStore
}): Promise<{ ok: boolean; outputPath?: string; outputDir: string; message: string }> {
  const resolvedRoot = path.resolve(params.projectRoot)
  if (!fs.existsSync(resolvedRoot)) {
    throw new Error(`作品目录不存在：${params.projectRoot}`)
  }

  const deliveryDir = params.outputDir?.trim()
    ? path.resolve(params.outputDir.trim())
    : path.join(resolvedRoot, '交付')
  fs.mkdirSync(deliveryDir, { recursive: true })
  const safeTitle = params.title.trim().replace(/[\\/:*?"<>|]/g, '_') || path.basename(resolvedRoot)

  if (params.scope === 'project-zip' || params.format === 'zip') {
    const zip = new JSZip()
    const walkZip = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.name.startsWith('.') || IGNORED_EXPORT_DIRS.has(entry.name)) continue
        const abs = path.join(dir, entry.name)
        const rel = path.relative(resolvedRoot, abs).replace(/\\/g, '/')
        if (entry.isDirectory()) {
          walkZip(abs)
        } else if (entry.isFile()) {
          zip.file(rel, fs.readFileSync(abs))
        }
      }
    }

    walkZip(resolvedRoot)

    if (params.store) {
      const annotations = params.store.listAnnotations(resolvedRoot).map((ann) => ({
        ...ann,
        filePath: path.isAbsolute(ann.filePath)
          ? path.relative(resolvedRoot, ann.filePath).replace(/\\/g, '/')
          : ann.filePath
      }))
      const canonLocks = params.store.listCanonLocks(resolvedRoot)
      zip.file(
        '.inknexus-meta.json',
        JSON.stringify(
          {
            version: 1,
            title: params.title,
            exportedAt: Date.now(),
            annotations,
            canonLocks
          },
          null,
          2
        )
      )
    }

    const zipBuffer = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })
    const outZipPath = writeFreshExport(deliveryDir, `《${safeTitle}》_完整工程包.zip`, zipBuffer)

    return {
      ok: true,
      outputPath: outZipPath,
      outputDir: deliveryDir,
      message: `已导出完整作品工程包：${path.basename(outZipPath)}`
    }
  }

  const targetCategory: 'world' | 'outline' | 'prose' =
    params.scope === 'world' ? 'world' : params.scope === 'outline' ? 'outline' : 'prose'
  const scopeLabel =
    targetCategory === 'world' ? '世界观设定集' : targetCategory === 'outline' ? '故事大纲' : '全部正文'

  const matchedFiles = scanExportableAssets(resolvedRoot, { strict: true }).filter((f) => f.category === targetCategory)
  if (matchedFiles.length === 0) {
    throw new Error(`暂无对应数据：当前作品下没有可导出的${scopeLabel}文件`)
  }

  const sections = matchedFiles.map((f) => {
    const raw = fs.readFileSync(f.absPath, 'utf8')
    if (targetCategory === 'prose' && countSubstantiveBodyChars(raw) === 0) {
      throw new Error(`章节为空或尚未写作：${f.relPath}`)
    }
    return { heading: f.heading, body: stripAgentMarkupForDisplay(raw.replace(/<!--[\s\S]*?-->/g, '')) }
  })

  if (params.format === 'docx') {
    const runner = new PythonRunner(new SkillLoader())
    const res = await runner.exportSelectedAssets({
      projectRoot: resolvedRoot,
      title: params.title,
      category: targetCategory,
      relPaths: matchedFiles.map((f) => f.relPath),
      mergeMode: 'merged',
      outputDir: deliveryDir
    })
    return {
      ok: res.ok,
      outputPath: res.outputFiles[0],
      outputDir: res.outputDir,
      message: res.message
    }
  }

  if (params.format === 'txt') {
    const content = sections
      .map((s) => `${s.heading}\n\n${s.body}`)
      .join('\n\n====================\n\n')
    const outTxtPath = writeFreshExport(deliveryDir, `《${safeTitle}》_${scopeLabel}.txt`, content)
    return {
      ok: true,
      outputPath: outTxtPath,
      outputDir: deliveryDir,
      message: `已生成纯净 TXT：${path.basename(outTxtPath)}`
    }
  }

  // PDF export
  const html = renderBookHtml(params.title, scopeLabel, sections)
  const pdfBuffer = await renderHtmlToPdf(html)
  const outPdfPath = writeFreshExport(deliveryDir, `《${safeTitle}》_${scopeLabel}.pdf`, pdfBuffer)

  return {
    ok: true,
    outputPath: outPdfPath,
    outputDir: deliveryDir,
    message: `已生成排版 PDF：${path.basename(outPdfPath)}`
  }
}
