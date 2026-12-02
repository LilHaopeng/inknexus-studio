import fs from 'fs'
import os from 'os'
import path from 'path'
import JSZip from 'jszip'
import { afterEach, describe, expect, it } from 'vitest'
import { AppDataStore } from '../src/main/storage/appdata-store'
import { ProjectManager } from '../src/main/workspace/project-manager'
import { ImporterService, guessFileRole } from '../src/main/workspace/importer'

const tempDirs: string[] = []
afterEach(() => {
  for (const d of tempDirs.splice(0)) {
    fs.rmSync(d, { recursive: true, force: true })
  }
})

async function buildSampleDocx(targetPath: string, paragraphs: string[]): Promise<void> {
  const zip = new JSZip()
  zip.file(
    '[Content_Types].xml',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
      '</Types>'
  )
  zip.file(
    '_rels/.rels',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
      '</Relationships>'
  )
  const bodyXml = paragraphs
    .map((p) => `<w:p><w:r><w:t>${p.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</w:t></w:r></w:p>`)
    .join('')
  zip.file(
    'word/document.xml',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
      bodyXml +
      '</w:body></w:document>'
  )
  fs.writeFileSync(targetPath, await zip.generateAsync({ type: 'nodebuffer' }))
}

describe('ImporterService & ProjectManager', () => {
  it('guesses file roles accurately from filename and content', () => {
    expect(guessFileRole('《雾港行》故事大纲.docx', '')).toBe('outline')
    expect(guessFileRole('世界观设定集.md', '')).toBe('world')
    expect(guessFileRole('第一章_正文.txt', '')).toBe('prose')
    expect(guessFileRole('人物小传.md', '')).toBe('character')
  })

  it('imports synthetic .docx outline cleanly without modifying original file', async () => {
    const appData = fs.mkdtempSync(path.join(os.tmpdir(), 'ink-app-'))
    const workRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ink-work-'))
    const srcDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ink-docx-src-'))
    tempDirs.push(appData, workRoot, srcDir)

    const sampleDocx = path.join(srcDir, '《雾港行》故事大纲.docx')
    await buildSampleDocx(sampleDocx, [
      '第一卷 雾港潮汐：主角在封港前夜发现货栈账册中的失踪船员名单。',
      '主线冲突围绕港口商会与旧钟表匠行会之间的暗账契约展开，三方势力在十日之内交锋。',
      '第一幕起势卡点设置于码头仓库夜审，第二幕转折揭示海图背面隐藏的潮汐周期密码，全卷节奏紧凑环环相扣。'
    ])

    const store = new AppDataStore({ rootDir: appData })
    const pm = new ProjectManager(store)
    const importer = new ImporterService(pm)

    const items = await importer.parsePaths([sampleDocx])
    expect(items).toHaveLength(1)
    expect(items[0].error).toBeUndefined()
    expect(items[0].role).toBe('outline')
    expect(items[0].charCount).toBeGreaterThan(80)

    const mat = importer.materializeIntoProject({
      parentDir: workRoot,
      title: '示例导入测试',
      mode: 'long-novel',
      files: items
    })
    expect(mat.writtenPaths.some((p) => p.startsWith('大纲/'))).toBe(true)
  })

  it('extracts text from .pdf files and classifies projects safely', async () => {
    const appData = fs.mkdtempSync(path.join(os.tmpdir(), 'ink-app-pdf-'))
    const workRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ink-ws-pdf-'))
    tempDirs.push(appData, workRoot)
    fs.mkdirSync(path.join(workRoot, '未分类'), { recursive: true })
    fs.mkdirSync(path.join(workRoot, '长文小说'), { recursive: true })

    const pdfPath = path.join(workRoot, '大纲参考.pdf')
    const streamContent = 'BT\n/F1 12 Tf\n72 720 Td\n(Story DNA: PDF Test World Rule) Tj\nET\n'
    const pdfObjects = [
      '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
      '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
      '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R >>\nendobj\n',
      `4 0 obj\n<< /Length ${Buffer.byteLength(streamContent, 'latin1')} >>\nstream\n${streamContent}endstream\nendobj\n`
    ]
    let pdfBody = '%PDF-1.4\n'
    const offsets = [0]
    for (const obj of pdfObjects) {
      offsets.push(Buffer.byteLength(pdfBody, 'latin1'))
      pdfBody += obj
    }
    const xrefStart = Buffer.byteLength(pdfBody, 'latin1')
    pdfBody += `xref\n0 ${offsets.length}\n0000000000 65535 f \n`
    for (let i = 1; i < offsets.length; i++) {
      pdfBody += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`
    }
    pdfBody += `trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`
    fs.writeFileSync(pdfPath, pdfBody, 'latin1')

    const store = new AppDataStore({ rootDir: appData })
    const pm = new ProjectManager(store)
    const importer = new ImporterService(pm)
    const parsed = await importer.parsePaths([pdfPath])
    expect(parsed).toHaveLength(1)
    expect(parsed[0].ext).toBe('.pdf')
    expect(parsed[0].markdownContent).toContain('PDF Test World Rule')

    const created = pm.createNewProject({ parentDir: path.join(workRoot, '未分类'), title: '待分类书', mode: 'long-novel' })
    expect(created.summary.category).toBe('unclassified')
    const moved = pm.classifyAndMoveProject(workRoot, created.summary.rootPath, 'long-novel')
    expect(moved.category).toBe('long-novel')
    expect(moved.rootPath).toContain('长文小说')
  })

  it('parses multiple ZIP archives + loose files and archives them cleanly into Contents/未分类', async () => {
    const appData = fs.mkdtempSync(path.join(os.tmpdir(), 'ink-app-arch-'))
    const workRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ink-ws-arch-'))
    const srcDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ink-src-arch-'))
    tempDirs.push(appData, workRoot, srcDir)
    fs.mkdirSync(path.join(workRoot, '未分类'), { recursive: true })

    const zip1 = new JSZip()
    zip1.file('《江雪录》/正文/第001章_初雪.md', '# 第一章 初雪\n雪落无声。')
    const zipPath1 = path.join(srcDir, '江雪录.zip')
    fs.writeFileSync(zipPath1, await zip1.generateAsync({ type: 'nodebuffer' }))

    const loosePath = path.join(srcDir, '《沧溟记》故事大纲.md')
    fs.writeFileSync(loosePath, '# 故事大纲\n少年踏海寻仙。', 'utf8')

    const store = new AppDataStore({ rootDir: appData })
    const pm = new ProjectManager(store)
    const importer = new ImporterService(pm, store)

    const items = await importer.parseBatchImportFiles([zipPath1, loosePath])
    expect(items).toHaveLength(2)
    expect(items.find((i) => i.ext === '.zip')?.isZipArchive).toBe(true)
    expect(items.find((i) => i.ext === '.md')?.detectedNovelTitle).toContain('沧溟记')

    const archived = await importer.archiveBatchToUnclassified({ items, workspaceRoot: workRoot, store })
    expect(archived.archivedProjects).toHaveLength(2)
    expect(archived.archivedProjects.every((p) => p.category === 'unclassified')).toBe(true)
    expect(fs.existsSync(path.join(workRoot, '未分类', '江雪录', '正文', '第001章_初雪.md'))).toBe(true)
    expect(fs.existsSync(path.join(workRoot, '未分类', '沧溟记', '大纲'))).toBe(true)
  })
})
