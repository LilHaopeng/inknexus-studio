import fs from 'fs'
import os from 'os'
import path from 'path'
import JSZip from 'jszip'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AppDataStore } from '../src/main/storage/appdata-store'
import { ProjectManager } from '../src/main/workspace/project-manager'
import { ImporterService } from '../src/main/workspace/importer'
import { PromptComposer } from '../src/main/orchestrator/prompt-composer'
import { BUILTIN_SKILL_IDS, SkillLoader } from '../src/main/orchestrator/skill-loader'
import { SKILL_GITHUB_REGISTRY, SkillUpdaterService } from '../src/main/updater/skill-updater'
import {
  exportProjectEnhanced,
  inspectProjectExportAvailability,
  selectDeliverableAssets
} from '../src/main/workspace/project-export'
import { PythonRunner } from '../src/main/workspace/python-runner'

const tempDirs: string[] = []
afterEach(() => {
  vi.restoreAllMocks()
  for (const d of tempDirs.splice(0)) {
    fs.rmSync(d, { recursive: true, force: true })
  }
})

function mkTemp(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

describe('6 Built-in Skills & Open Skill Library', () => {
  it('loads all 6 built-in creative skills without webnovel-market-radar and binds GitHub registry', () => {
    expect(BUILTIN_SKILL_IDS).toHaveLength(6)
    expect(BUILTIN_SKILL_IDS).toContain('webnovel-long-studio')
    expect(BUILTIN_SKILL_IDS).not.toContain('webnovel-market-radar')
    expect(SKILL_GITHUB_REGISTRY).toHaveLength(6)
    expect(SKILL_GITHUB_REGISTRY.some((s) => s.id === 'webnovel-long-studio')).toBe(true)
    expect(SKILL_GITHUB_REGISTRY.some((s) => s.id === 'webnovel-market-radar')).toBe(false)

    const appSkills = mkTemp('ink-skills-app-')
    const userSkills = mkTemp('ink-skills-user-')
    const bundledSkills = path.resolve(process.cwd(), 'resources', 'skills')
    const loader = new SkillLoader({
      appDataSkillsDir: appSkills,
      userSkillsDir: userSkills,
      bundledSkillsDir: bundledSkills
    })

    const longWebnovel = loader.loadSkill('webnovel-long-studio')
    expect(longWebnovel).not.toBeNull()
    expect(longWebnovel?.scripts['init_long_project.py']).toBeTruthy()
    expect(longWebnovel?.scripts['lint_long_webnovel.py']).toBeTruthy()

    // Verify complete isolation: userSkills dir content must NEVER pollute InkNexus skill registry
    fs.mkdirSync(path.join(userSkills, 'external-polluted-skill'), { recursive: true })
    fs.writeFileSync(
      path.join(userSkills, 'external-polluted-skill', 'SKILL.md'),
      '---\nname: external-polluted-skill\ndescription: Should not appear\n---\n',
      'utf8'
    )
    const metaIds = loader.listRegistryMeta().map((m) => m.id)
    expect(metaIds).toHaveLength(6)
    expect(metaIds).not.toContain('external-polluted-skill')
  })

  it('supports custom skill create/toggle/delete, local .zip import, and safe custom checkUpdate', async () => {
    const appDataRoot = mkTemp('ink-appdata-')
    const appSkills = path.join(appDataRoot, 'skills')
    const userSkills = mkTemp('ink-user-skills-')
    const bundledSkills = path.resolve(process.cwd(), 'resources', 'skills')

    const store = new AppDataStore({ rootDir: appDataRoot })
    const loader = new SkillLoader({
      appDataSkillsDir: appSkills,
      userSkillsDir: userSkills,
      bundledSkillsDir: bundledSkills
    })
    const updater = new SkillUpdaterService(loader, store)

    const created = loader.createCustomSkill({
      id: 'wuxia-style-guide',
      name: '武侠古风声口指南',
      description: '强化江湖切口与兵器招式节奏',
      content: '# 武侠古风声口\n\n禁用现代网络用语，招式描写强调空间与重心转换。'
    })
    expect(created.id).toBe('wuxia-style-guide')
    expect(created.source).toBe('custom')
    expect(created.enabled).toBe(true)
    expect(loader.listAllSkills().some((s) => s.id === 'wuxia-style-guide')).toBe(true)

    // Custom skill update check should cleanly return without throwing
    const customCheck = await updater.checkSkillUpdate('wuxia-style-guide')
    expect(customCheck.hasUpdate).toBe(false)

    // Toggle disabled removes from active listAllSkills & PromptComposer systemPrompt
    loader.toggleSkillEnabled('wuxia-style-guide', false)
    expect(loader.listAllSkills().some((s) => s.id === 'wuxia-style-guide')).toBe(false)

    loader.toggleSkillEnabled('webnovel-long-studio', false)
    const composer = new PromptComposer(loader)
    const disabledPrompt = composer.composeFromScratch({
      mode: 'long-novel',
      subTemplate: 'long-webnovel',
      title: '测试禁用',
      targetWordCount: 300000
    })
    expect(disabledPrompt.attachedSkillIds).not.toContain('webnovel-long-studio')
    expect(disabledPrompt.systemPrompt).not.toContain('=== 挂载技能规范：webnovel-long-studio ===')

    loader.toggleSkillEnabled('webnovel-long-studio', true)
    const enabledPrompt = composer.composeFromScratch({
      mode: 'long-novel',
      subTemplate: 'long-webnovel',
      title: '天命商途',
      targetWordCount: 500000,
      reviewMode: 'advanced'
    })
    expect(enabledPrompt.attachedSkillIds).toContain('webnovel-long-studio')
    expect(enabledPrompt.userDraftPrompt).toContain('先给出完整创作企划、节奏构思与建库方案，等我确认后，再创建作品工程并调度作者与审查团队执行')

    // Local .zip import
    const zip = new JSZip()
    zip.file(
      'cyber-noir-skill/SKILL.md',
      '---\nname: cyber-noir-skill\ndescription: 赛博冷硬侦探文风\nmetadata:\n  version: "1.2.0"\n---\n\n# 赛博冷硬规范\n多用雨夜霓虹与短句。'
    )
    zip.file('cyber-noir-skill/scripts/check_noir.py', 'print("ok")\n')
    const zipPath = path.join(mkTemp('ink-skill-zip-'), 'cyber-noir.zip')
    fs.writeFileSync(zipPath, await zip.generateAsync({ type: 'nodebuffer' }))

    const imported = await loader.importLocalSkill(zipPath)
    expect(imported.id).toBe('cyber-noir-skill')
    expect(imported.version).toBe('1.2.0')
    expect(imported.source).toBe('local-import')
    expect(imported.scripts).toContain('check_noir.py')

    // Cannot delete built-in skills
    expect(() => loader.deleteCustomSkill('webnovel-long-studio')).toThrow()

    // Can delete custom skills
    loader.deleteCustomSkill('wuxia-style-guide')
    expect(loader.loadSkill('wuxia-style-guide')).toBeNull()
  })
})

describe('Enhanced Project Export & Zip Roundtrip Import', () => {
  it('detects empty scopes cleanly and roundtrips project-zip with annotations', async () => {
    const appData1 = mkTemp('ink-exp-app1-')
    const ws1 = mkTemp('ink-exp-ws1-')
    const projRoot = path.join(ws1, '长文小说', '墨海余生')
    fs.mkdirSync(path.join(projRoot, '正文'), { recursive: true })
    fs.writeFileSync(path.join(projRoot, '正文', '第001章_初入江湖.md'), '# 第一章 初入江湖\n\n夜雨落瓦，青石湿滑。', 'utf8')

    const avail = inspectProjectExportAvailability(projRoot)
    expect(avail).toEqual({
      hasWorld: false,
      hasOutline: false,
      hasProse: true,
      worldCount: 0,
      outlineCount: 0,
      proseCount: 1
    })

    const store1 = new AppDataStore({ rootDir: appData1 })
    await expect(
      exportProjectEnhanced({ projectRoot: projRoot, title: '墨海余生', scope: 'world', format: 'txt', store: store1 })
    ).rejects.toThrow(/暂无对应数据/)

    const txtRes = await exportProjectEnhanced({
      projectRoot: projRoot,
      title: '墨海余生',
      scope: 'full',
      format: 'txt',
      store: store1
    })
    expect(txtRes.ok).toBe(true)
    expect(txtRes.outputPath && fs.existsSync(txtRes.outputPath)).toBe(true)
    expect(fs.readFileSync(txtRes.outputPath!, 'utf8')).toContain('夜雨落瓦')

    const docxRes = await exportProjectEnhanced({
      projectRoot: projRoot,
      title: '墨海余生',
      scope: 'full',
      format: 'docx',
      store: store1
    })
    expect(docxRes.ok).toBe(true)
    expect(docxRes.outputPath && fs.existsSync(docxRes.outputPath)).toBe(true)

    // Add annotations and canon locks, then export project-zip
    store1.upsertAnnotation(projRoot, {
      id: 'ann_1',
      filePath: path.join(projRoot, '正文', '第001章_初入江湖.md'),
      quote: '夜雨落瓦',
      from: 0,
      to: 4,
      category: 'style',
      author: '作者',
      body: '加一句风声',
      replies: [],
      resolved: false,
      createdAt: Date.now()
    })
    store1.setCanonLock(projRoot, '正文/第001章_初入江湖.md', true)

    const zipRes = await exportProjectEnhanced({
      projectRoot: projRoot,
      title: '墨海余生',
      scope: 'project-zip',
      format: 'zip',
      store: store1
    })
    expect(zipRes.ok).toBe(true)
    expect(zipRes.outputPath).toBeTruthy()

    const appData2 = mkTemp('ink-exp-app2-')
    const ws2 = mkTemp('ink-exp-ws2-')
    const store2 = new AppDataStore({ rootDir: appData2 })
    const pm2 = new ProjectManager(store2)
    const importer = new ImporterService(pm2, store2)

    const preview = await importer.previewProjectZip(zipRes.outputPath!)
    expect(preview.suggestedTitle).toBe('墨海余生')
    expect(preview.proseFiles).toContain('正文/第001章_初入江湖.md')
    expect(preview.hasAnnotations).toBe(true)

    const imported = await importer.importProjectZip({
      zipPath: zipRes.outputPath!,
      workspaceRoot: ws2,
      title: '墨海余生迁移版',
      backupOriginal: true
    })
    expect(imported.summary.title).toBe('墨海余生迁移版')
    expect(imported.backupDir && fs.existsSync(imported.backupDir)).toBe(true)
    expect(store2.listAnnotations(imported.summary.rootPath)).toHaveLength(1)
    expect(store2.listCanonLocks(imported.summary.rootPath)).toContain('正文/第001章_初入江湖.md')
    const customExportDir = mkTemp('ink-custom-export-')
    const customTxtRes = await exportProjectEnhanced({
      projectRoot: projRoot,
      title: '墨海余生',
      scope: 'full',
      format: 'txt',
      outputDir: customExportDir,
      store: store1
    })
    expect(customTxtRes.ok).toBe(true)
    expect(customTxtRes.outputDir).toBe(path.resolve(customExportDir))
    expect(customTxtRes.outputPath && fs.existsSync(customTxtRes.outputPath)).toBe(true)
  })
})

describe('Multi-novel Batch Import & Prompt Composition', () => {
  it('parses loose files across multiple novels and composes grouped coordinator prompt', async () => {
    const appData = mkTemp('ink-batch-app-')
    const dropDir = mkTemp('ink-batch-files-')
    const fileA = path.join(dropDir, '《沧澜剑尊》_世界观设定.md')
    const fileB = path.join(dropDir, '《沧澜剑尊》_第001章正文.txt')
    const fileC = path.join(dropDir, '《星海迷航》_故事大纲.md')

    fs.writeFileSync(fileA, '# 世界观\n灵气分为九品。', 'utf8')
    fs.writeFileSync(fileB, '第一章 少年提剑下山。', 'utf8')
    fs.writeFileSync(fileC, '# Story DNA\n星际开拓悬疑。', 'utf8')

    const store = new AppDataStore({ rootDir: appData })
    const importer = new ImporterService(new ProjectManager(store))
    const items = await importer.parseBatchImportFiles([fileA, fileB, fileC])

    expect(items).toHaveLength(3)
    expect(items.every((i) => i.selected)).toBe(true)
    expect(items[0].detectedNovelTitle).toBe('沧澜剑尊')
    expect(items[0].role).toBe('world')
    expect(items[1].detectedNovelTitle).toBe('沧澜剑尊')
    expect(items[1].role).toBe('prose')
    expect(items[2].detectedNovelTitle).toBe('星海迷航')
    expect(items[2].role).toBe('outline')

    const loader = new SkillLoader({
      appDataSkillsDir: path.join(appData, 'skills'),
      userSkillsDir: mkTemp('ink-batch-user-skills-'),
      bundledSkillsDir: path.resolve(process.cwd(), 'resources', 'skills')
    })
    const composer = new PromptComposer(loader)
    const composed = composer.composeFromBatchImport({
      items,
      userNotes: '请分别建立两个作品库'
    })

    expect(composed.userDraftPrompt).toContain('《沧澜剑尊》')
    expect(composed.userDraftPrompt).toContain('《星海迷航》')
    expect(composed.userDraftPrompt).toContain('请分别建立两个作品库')
    expect(composed.summaryLabel).toContain('2 部作品')
  })

  it('skips empty prose/DNA template stubs and builds a substantive mixed deliverable docx from world + outline outputs', async () => {
    const ws = mkTemp('ink-deliv-ws-')
    const projRoot = path.join(ws, '长文小说', '沿河钓帝传')
    fs.mkdirSync(path.join(projRoot, '正文'), { recursive: true })
    fs.mkdirSync(path.join(projRoot, '大纲'), { recursive: true })
    fs.mkdirSync(path.join(projRoot, '设定', '世界观'), { recursive: true })
    fs.mkdirSync(path.join(projRoot, '规划'), { recursive: true })

    // Empty initialization stubs that previously hijacked deliverable export
    fs.writeFileSync(path.join(projRoot, '正文', '第001章_序幕.md'), '# 第001章 序幕\n', 'utf8')
    fs.writeFileSync(
      path.join(projRoot, '大纲', '00_故事DNA.md'),
      '# 《沿河钓帝传》Story DNA\n\n- **创作初衷**：[待填写]\n- **核心期待场面**：[待填写]\n',
      'utf8'
    )

    // Real member outputs + mirrored planning summaries
    const worldBody = '# 核心规则\n水汽即灵气，沿河宗禁止违规打窝。'
    const outlineBody = '# 故事架构\n第1章：何渊骑小牛进沿河宗，巧遇执律双尊迈特李。'
    fs.writeFileSync(path.join(projRoot, '设定', '世界观', '00_核心规则.md'), worldBody, 'utf8')
    fs.writeFileSync(path.join(projRoot, '规划', 'worldplan.md'), worldBody, 'utf8')
    fs.writeFileSync(path.join(projRoot, '大纲', '01_故事架构.md'), outlineBody, 'utf8')
    fs.writeFileSync(path.join(projRoot, '规划', 'outlineplan.md'), outlineBody, 'utf8')
    fs.writeFileSync(path.join(projRoot, '规划', 'plan.md'), '# 企划书\n前5章先写台钓。', 'utf8')

    const selected = selectDeliverableAssets(projRoot, [
      '规划/plan.md',
      '设定/世界观/00_核心规则.md',
      '规划/worldplan.md',
      '大纲/01_故事架构.md',
      '规划/outlineplan.md'
    ])

    expect(selected.category).toBe('mixed')
    expect(selected.files.map((f) => f.relPath)).toEqual([
      '设定/世界观/00_核心规则.md',
      '大纲/01_故事架构.md'
    ])
    expect(selected.files[0].wordCount).toBeGreaterThan(10)
    expect(selected.files[1].wordCount).toBeGreaterThan(15)

    const runner = new PythonRunner(
      new SkillLoader({
        appDataSkillsDir: mkTemp('ink-deliv-app-skills-'),
        userSkillsDir: mkTemp('ink-deliv-user-skills-'),
        bundledSkillsDir: path.resolve(process.cwd(), 'resources', 'skills')
      })
    )
    const exp = await runner.exportSelectedAssets({
      projectRoot: projRoot,
      title: '沿河钓帝传',
      category: selected.category,
      relPaths: selected.files.map((f) => f.relPath),
      mergeMode: 'merged',
      preferredFileName: '《沿河钓帝传》_交付.docx'
    })
    expect(exp.ok).toBe(true)
    expect(exp.outputFiles).toHaveLength(1)
    const docxPath = exp.outputFiles[0]
    expect(path.basename(docxPath)).toBe('《沿河钓帝传》_交付.docx')

    const zip = await JSZip.loadAsync(fs.readFileSync(docxPath))
    const xml = await zip.file('word/document.xml')!.async('string')
    expect(xml).toContain('水汽即灵气，沿河宗禁止违规打窝。')
    expect(xml).toContain('何渊骑小牛进沿河宗，巧遇执律双尊迈特李。')
    expect(xml).not.toContain('第001章 序幕')
  })
})
