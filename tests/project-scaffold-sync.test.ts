import fs from 'fs'
import os from 'os'
import path from 'path'
import JSZip from 'jszip'
import { AppDataStore } from '../src/main/storage/appdata-store'
import { ProjectManager } from '../src/main/workspace/project-manager'
import { afterEach, describe, expect, it } from 'vitest'
import { countSubstantiveBodyChars, selectDeliverableAssets } from '../src/main/workspace/project-export'
import {
  isAutoSyncedUnmodified,
  isScaffoldPlaceholderContent,
  stripAutoSyncMarker,
  syncProjectScaffoldFiles,
  wrapWithAutoSyncMarker
} from '../src/main/workspace/project-scaffold-sync'
import { buildSimpleDocxBuffer } from '../src/main/workspace/python-runner'

const tempDirs: string[] = []

function makeTempProjectDir(prefix = 'inknexus-scaffold-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('project scaffold sync & placeholder filtering', () => {
  it('progressively populates long-novel Story DNA, style card, character ledger, foreshadowing, and handoff without leaving stubs', () => {
    const root = makeTempProjectDir()
    fs.mkdirSync(path.join(root, '规划'), { recursive: true })
    fs.mkdirSync(path.join(root, '设定', '世界观'), { recursive: true })
    fs.mkdirSync(path.join(root, '大纲'), { recursive: true })
    fs.mkdirSync(path.join(root, '正文'), { recursive: true })
    fs.mkdirSync(path.join(root, '追踪'), { recursive: true })

    fs.writeFileSync(
      path.join(root, '大纲', '00_故事DNA.md'),
      '# 《测试钓王》Story DNA\n\n- **创作初衷**：[待填写]\n- **核心期待场面**：[待填写]\n- **百字核心故事**：[待填写]\n- **核心追读问题**：[待填写]\n',
      'utf8'
    )
    fs.writeFileSync(
      path.join(root, '正文', '00_文风与声口卡.md'),
      '# 《测试钓王》文风与声口卡\n\n- **叙事声口**：[待定调]\n- **定调原文切片（150-250字）**：[试写确认后填入]\n',
      'utf8'
    )
    fs.writeFileSync(path.join(root, '追踪', '角色状态.md'), '# 角色状态台账\n\n', 'utf8')
    fs.writeFileSync(path.join(root, '追踪', '伏笔.md'), '# 伏笔台账\n\n', 'utf8')
    fs.writeFileSync(path.join(root, '追踪', '章节交接.md'), '# 章节交接卡\n\n', 'utf8')
    fs.writeFileSync(path.join(root, '正文', '第001章_序幕.md'), '# 第001章 序幕\n\n', 'utf8')

    expect(isScaffoldPlaceholderContent(fs.readFileSync(path.join(root, '大纲', '00_故事DNA.md'), 'utf8'))).toBe(true)
    expect(countSubstantiveBodyChars(fs.readFileSync(path.join(root, '正文', '00_文风与声口卡.md'), 'utf8'))).toBe(0)

    const planText = [
      '# 《测试钓王》协同企划书 (plan.md)',
      '- **体裁模式**：long-novel / long-webnovel',
      '- **篇幅与章节规划**：约 40 章 · 每章约 2,500 字',
      '- **文风基调**：修仙史诗腔与硬核钓鱼黑话反差爆笑。',
      '',
      '## 核心创作要求',
      '主角重生回炼气起步阶段，骑小牛电动车称霸沿河宗，搭档粗线暴力流胖师傅打破装备鄙视链。'
    ].join('\n')
    fs.writeFileSync(path.join(root, '规划', 'plan.md'), planText, 'utf8')

    const planSynced = syncProjectScaffoldFiles({
      projectManager: new ProjectManager(new AppDataStore({ rootDir: makeTempProjectDir('inknexus-sync-store-') })),
      projectRoot: root,
      title: '测试钓王',
      mode: 'long-novel',
      stage: 'plan',
      briefText: '主角骑小牛称霸沿河宗',
      styleDirective: '- 修仙庄严词典融合当代钓鱼佬黑话'
    })
    expect(planSynced).toContain('大纲/00_故事DNA.md')
    expect(planSynced).toContain('正文/00_文风与声口卡.md')

    const dnaAfterPlan = fs.readFileSync(path.join(root, '大纲', '00_故事DNA.md'), 'utf8')
    expect(dnaAfterPlan).not.toContain('[待填写]')
    expect(isAutoSyncedUnmodified(dnaAfterPlan)).toBe(true)

    const worldText = [
      '# 《测试钓王》世界观',
      '## 一、世界观总纲',
      '水汽即灵气，鱼获即功德，空军即心魔。',
      '### 1.2 双轨反差法则',
      '- 硬核钓鱼物理为内核，宗门修仙为外壳。',
      '### 1.3 修仙术语对照词典',
      '| 现实概念 | 修仙法号 | 含义 |',
      '| --- | --- | --- |',
      '| 空军 | 龟气入体 | 一条未中 |'
    ].join('\n')
    fs.writeFileSync(path.join(root, '设定', '世界观', '00_核心规则.md'), worldText, 'utf8')

    const outlineText = [
      '# 《测试钓王》故事架构与分章大纲',
      '## 一、全书核心架构与篇幅总控',
      '### 1.1 商业定位与核心卖点',
      '- 修仙史诗外壳与硬核钓鱼物理双轨反差，主角细线微操对抗胖师傅粗线暴力美学。',
      '### 1.2 三卷域宏观结构',
      '| 卷次 | 卷名 | 章节 | 字数 |',
      '| --- | --- | --- | --- |',
      '| 第一卷 | 沿河宗篇 | 1-14章 | 35,000字 |',
      '### 1.3 核心人物出场与成长弧光',
      '- **何渊**：主角，细线微操流，骑小牛电动车起步。',
      '- **胖师傅**：散修活宝，5.0超粗线双手暴力起竿，口头禅“搞一根”。',
      '### 第 1 章：骑小牛赴沿河宗',
      '- **主线**：停泊坪交锋并结缘胖师傅。',
      '- **章末钩子**：何渊0.4极细子线中大青鱼。',
      '## 四、关键伏笔回收矩阵',
      '| 伏笔 | 首次埋设 | 最终回收 |',
      '| --- | --- | --- |',
      '| 小牛电动车初心 | 第1章 | 第40章 |'
    ].join('\n')
    fs.writeFileSync(path.join(root, '大纲', '01_故事架构.md'), outlineText, 'utf8')

    const outlineSynced = syncProjectScaffoldFiles({
      projectManager: new ProjectManager(new AppDataStore({ rootDir: makeTempProjectDir('inknexus-sync-store-') })),
      projectRoot: root,
      title: '测试钓王',
      mode: 'long-novel',
      stage: 'outline',
      worldText,
      outlineText
    })
    expect(outlineSynced).toEqual(
      expect.arrayContaining(['大纲/00_故事DNA.md', '正文/00_文风与声口卡.md', '追踪/角色状态.md', '追踪/伏笔.md', '追踪/章节交接.md'])
    )

    const dnaContent = fs.readFileSync(path.join(root, '大纲', '00_故事DNA.md'), 'utf8')
    expect(dnaContent).toContain('细线微操对抗胖师傅粗线暴力美学')
    expect(dnaContent).toContain('| 第一卷 | 沿河宗篇 | 1-14章 | 35,000字 |')
    expect(dnaContent).toContain('- **核心悬念与伏笔回收**：小牛电动车初心')
    const premiseMatch = dnaContent.match(/## 创作初衷与商业定位\n([\s\S]*?)\n\n## 核心期待场面与爽点引擎\n([\s\S]*?)\n\n## 百字核心故事/)
    expect(premiseMatch).not.toBeNull()
    expect(premiseMatch![1].trim()).not.toBe(premiseMatch![2].trim())
    expect(dnaContent).not.toContain('[待填写]')

    const charContent = fs.readFileSync(path.join(root, '追踪', '角色状态.md'), 'utf8')
    expect(charContent).toContain('胖师傅')

    const foreshadowContent = fs.readFileSync(path.join(root, '追踪', '伏笔.md'), 'utf8')
    expect(foreshadowContent).toContain('小牛电动车初心')
    expect(foreshadowContent).toContain('何渊0.4极细子线中大青鱼')

    const chapterOne =
      '# 第 1 章：骑小牛赴沿河宗\n\n清晨水雾未散，何渊跨上小牛电动车驶入沿河宗停泊坪，身旁胖师傅早已架起五米四超硬巨物竿，笑呵呵递来一根烟：“老弟，开钓前先搞一根？”话音刚落，河心鱼星炸裂，十斤大青鱼悍然咬钩。'
    fs.writeFileSync(path.join(root, '正文', '第001章_序幕.md'), chapterOne, 'utf8')
    syncProjectScaffoldFiles({
      projectManager: new ProjectManager(new AppDataStore({ rootDir: makeTempProjectDir('inknexus-sync-store-') })),
      projectRoot: root,
      title: '测试钓王',
      mode: 'long-novel',
      stage: 'draft',
      draftText: chapterOne,
      draftRelPath: '正文/第001章_序幕.md'
    })
    const styleCardAfterDraft = fs.readFileSync(path.join(root, '正文', '00_文风与声口卡.md'), 'utf8')
    expect(styleCardAfterDraft).toContain('跨上小牛电动车驶入沿河宗停泊坪')
    const handoffAfterDraft = fs.readFileSync(path.join(root, '追踪', '章节交接.md'), 'utf8')
    expect(handoffAfterDraft).toContain('正文/第001章_序幕.md')
    expect(handoffAfterDraft).toContain('十斤大青鱼悍然咬钩')
  })

  it('never overwrites scaffold files once manually edited by the user', () => {
    const root = makeTempProjectDir('inknexus-manual-')
    fs.mkdirSync(path.join(root, '大纲'), { recursive: true })
    const customUserDna = '# 《手写设定》Story DNA\n\n这是用户自己写的绝密核心剧情与人物设定。'
    fs.writeFileSync(path.join(root, '大纲', '00_故事DNA.md'), customUserDna, 'utf8')

    fs.mkdirSync(path.join(root, '追踪'), { recursive: true })
    const autoSeed = wrapWithAutoSyncMarker('# 台账\n\n- 主角初始境界：炼气一层')
    fs.writeFileSync(
      path.join(root, '追踪', '角色状态.md'),
      autoSeed.replace('炼气一层', '炼气二层（手改）'),
      'utf8'
    )

    const updated = syncProjectScaffoldFiles({
      projectManager: new ProjectManager(new AppDataStore({ rootDir: makeTempProjectDir('inknexus-sync-store-') })),
      projectRoot: root,
      title: '手写设定',
      mode: 'long-novel',
      stage: 'outline',
      briefText: '自动生成摘要',
      outlineText: '## 商业定位\n- 新大纲\n## 核心人物\n- 新角色'
    })

    expect(updated).not.toContain('大纲/00_故事DNA.md')
    expect(updated).not.toContain('追踪/角色状态.md')
    expect(fs.readFileSync(path.join(root, '大纲', '00_故事DNA.md'), 'utf8')).toBe(customUserDna)
    expect(fs.readFileSync(path.join(root, '追踪', '角色状态.md'), 'utf8')).toContain('炼气二层（手改）')
  })

  it('syncs short-webnovel and drama-script companion cards cleanly', () => {
    const shortRoot = makeTempProjectDir('inknexus-short-')
    fs.writeFileSync(
      path.join(shortRoot, '00_脑洞与节拍.md'),
      '# 《短篇测试》脑洞与节拍卡\n\n- **核心脑洞规则**：[待填写]\n\n| 节次 | 核心冲突 | 爽点维度 | 钩子 |\n|---|---|---|---|\n| 第1节 | 开篇入局 | | |\n',
      'utf8'
    )
    fs.writeFileSync(
      path.join(shortRoot, '01_轻量状态.md'),
      '# 《短篇测试》轻量状态卡\n\n- 当前进度：立项待试写\n- 已明牌线索：\n- 人物当前状态：\n',
      'utf8'
    )
    expect(isScaffoldPlaceholderContent(fs.readFileSync(path.join(shortRoot, '00_脑洞与节拍.md'), 'utf8'))).toBe(true)
    expect(isScaffoldPlaceholderContent(fs.readFileSync(path.join(shortRoot, '01_轻量状态.md'), 'utf8'))).toBe(true)

    const shortUpdated = syncProjectScaffoldFiles({
      projectManager: new ProjectManager(new AppDataStore({ rootDir: makeTempProjectDir('inknexus-sync-store-') })),
      projectRoot: shortRoot,
      title: '短篇测试',
      mode: 'short-webnovel',
      subTemplate: 'short-flash',
      stage: 'outline',
      briefText: '全村只有我能听见鱼群内心戏',
      outlineText: '## 节拍总表\n| 节次 | 冲突 |\n| --- | --- |\n| 第1节 | 当众打脸 |\n- **核心钩子**：鱼王突然开口喊救命'
    })
    expect(shortUpdated).toEqual(['00_脑洞与节拍.md', '01_轻量状态.md'])
    expect(fs.readFileSync(path.join(shortRoot, '00_脑洞与节拍.md'), 'utf8')).not.toContain('[待填写]')

    const dramaRoot = makeTempProjectDir('inknexus-drama-')
    fs.writeFileSync(
      path.join(dramaRoot, '00_季播总案与资产表.md'),
      '# 《短剧测试》季播总案与控算力资产表\n\n- **剧种模板**：ai-drama\n- **红果 40× 合规红线**：单集旁白/OS 占比 ≤ 20%，以角色口型对白推进\n\n## 固定资产槽位\n- `@CHAR-01` 主角：[外貌锚点]\n\n## 单剧声口切片\n[待定调]\n',
      'utf8'
    )
    const dramaUpdated = syncProjectScaffoldFiles({
      projectManager: new ProjectManager(new AppDataStore({ rootDir: makeTempProjectDir('inknexus-sync-store-') })),
      projectRoot: dramaRoot,
      title: '短剧测试',
      mode: 'drama-script',
      subTemplate: 'drama-comic',
      stage: 'outline',
      briefText: '重生千金用弹幕系统反杀渣男',
      outlineText: '## 第 1 集：婚礼现场翻车\n- 前 3 秒开屏钩子：新郎当众撕婚书，头上飘起红色剧透弹幕。'
    })
    expect(dramaUpdated).toEqual(expect.arrayContaining(['00_季播总案与资产表.md', '01_分集卡点纲.md']))
  })

  it('strips auto-sync HTML comments from docx XML and excludes tracking duplicates in deliverable selection', async () => {
    const root = makeTempProjectDir('inknexus-export-')
    fs.mkdirSync(path.join(root, '设定', '世界观'), { recursive: true })
    fs.mkdirSync(path.join(root, '大纲'), { recursive: true })
    fs.mkdirSync(path.join(root, '追踪'), { recursive: true })

    fs.writeFileSync(path.join(root, '设定', '世界观', '00_核心规则.md'), '# 世界观\n\n这是一份完整的世界观核心规则说明文档。', 'utf8')
    fs.writeFileSync(
      path.join(root, '大纲', '00_故事DNA.md'),
      wrapWithAutoSyncMarker('# Story DNA\n\n主角从炼气起步一步步成为三道钓帝。'),
      'utf8'
    )
    fs.writeFileSync(path.join(root, '大纲', '01_故事架构.md'), '# 故事架构\n\n第一卷包河沿河宗，第二卷巢湖路亚。', 'utf8')
    fs.writeFileSync(
      path.join(root, '追踪', '角色状态.md'),
      wrapWithAutoSyncMarker('# 角色状态台账\n\n- 何渊：炼气一层'),
      'utf8'
    )

    const selected = selectDeliverableAssets(root, [
      '大纲/00_故事DNA.md',
      '设定/世界观/00_核心规则.md',
      '大纲/01_故事架构.md',
      '追踪/角色状态.md'
    ])
    const rels = selected.files.map((f) => f.relPath)
    expect(rels).toContain('大纲/00_故事DNA.md')
    expect(rels).toContain('设定/世界观/00_核心规则.md')
    expect(rels).toContain('大纲/01_故事架构.md')
    expect(rels).not.toContain('追踪/角色状态.md')

    const docxBuf = buildSimpleDocxBuffer('测试交付', [
      {
        heading: '00_故事DNA',
        body: fs.readFileSync(path.join(root, '大纲', '00_故事DNA.md'), 'utf8')
      }
    ])
    const zip = await JSZip.loadAsync(docxBuf)
    const xml = await zip.file('word/document.xml')!.async('string')
    expect(xml).toContain('主角从炼气起步')
    expect(xml).not.toContain('inknexus:auto-synced')
    expect(stripAutoSyncMarker(wrapWithAutoSyncMarker('正文内容'))).toBe('正文内容')
  })
})
