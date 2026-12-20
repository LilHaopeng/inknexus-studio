import fs from 'fs'
import os from 'os'
import path from 'path'
import mammoth from 'mammoth'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ReviewHistoryEntry } from '@shared/types'
import { parseReviewOutput } from '@main/swarm/swarm-coordinator'
import { ContextAssembler } from '@main/orchestrator/context-assembler'
import { PromptComposer } from '@main/orchestrator/prompt-composer'
import { SkillLoader } from '@main/orchestrator/skill-loader'
import { AppDataStore } from '@main/storage/appdata-store'
import { buildReviewBatches } from '@main/workspace/review-coverage'
import { exportProjectEnhanced, scanExportableAssets, selectDeliverableAssets, uniqueDeliveryFileName } from '@main/workspace/project-export'
import { PythonRunner } from '@main/workspace/python-runner'

const handlers = vi.hoisted(() => new Map<string, (ev: unknown, args: unknown) => Promise<ReviewHistoryEntry[]>>())
vi.mock('electron', () => ({
  app: {}, BrowserWindow: class {}, clipboard: {}, dialog: {}, shell: {}, safeStorage: {},
  ipcMain: { handle: (name: string, fn: (ev: unknown, args: unknown) => Promise<ReviewHistoryEntry[]>) => handlers.set(name, fn) }
}))

const roots: string[] = []
function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ink-review-integrity-'))
  roots.push(root)
  const book = path.join(root, 'book')
  const write = (rel: string, value: string) => {
    const abs = path.join(book, rel)
    fs.mkdirSync(path.dirname(abs), { recursive: true })
    fs.writeFileSync(abs, value, 'utf8')
  }
  const loader = new SkillLoader({ skillsDir: path.join(root, 'skills') })
  const store = new AppDataStore({ rootDir: path.join(root, 'data') })
  const runBook = async (answer: (prompt: string) => string, reviewMode = 'single') => {
    const { StudioRuntime } = await import('@main/ipc')
    const runtime = Object.assign(Object.create(StudioRuntime.prototype), {
      store, skillLoader: loader, contextAssembler: new ContextAssembler(), composer: new PromptComposer(loader),
      executeAgentTurn: async (p: { userPrompt: string }) => ({ fullText: answer(p.userPrompt), toolLogs: [] })
    })
    runtime.registerIpc()
    const [report] = await handlers.get('reviews:runFullBook')!(null, {
      projectRoot: book, mode: 'long-novel', title: '全书核验', reviewMode,
      selection: { backendId: 'api-test', model: 'mock', reasoning: 'off' }
    })
    return report
  }
  return { book, write, runBook, runner: new PythonRunner(loader) }
}

afterEach(() => {
  handlers.clear()
  for (const root of roots.splice(0)) {
    if (path.dirname(root) === path.resolve(os.tmpdir()) && path.basename(root).startsWith('ink-review-integrity-')) {
      fs.rmSync(root, { recursive: true, force: true })
    }
  }
})

describe('Explicit review verdicts', () => {
  it.each(['', '无法完成审核，请稍后重试', 'FAIL', '模型返回中断', 'PASS\n无法读取稿件',
    '{"verdict":"PASS"', '{"status":"REVISE","verdict":"PASS"}', '{"verdict":"PASS","issues":{}}',
    '{"verdict":"PASS","summary":"无法读取稿件"}', '{"verdict":["PASS"]}'
  ])('does not accept an unverified response %j', (text) => {
    expect(parseReviewOutput(text).verdict).toBe('UNKNOWN')
  })

  it('handles both JSON wrappers and nested objects including literal braces', () => {
    const raw = JSON.stringify({ verdict: 'REVISE', issues: [{ severity: 'S0', issue: '时间线中 } 不成立' }] })
    expect(parseReviewOutput(raw)).toEqual(parseReviewOutput('```json\n' + raw + '\n```'))
    expect(parseReviewOutput(raw).verdict).toBe('REVISE')
    expect(parseReviewOutput(raw.replace('REVISE', 'PASS')).verdict).toBe('REVISE')
    expect(parseReviewOutput('PASS\n全文逻辑通顺，无硬伤，不存在问题。').verdict).toBe('PASS')
    expect(parseReviewOutput('{"status":"PASS","issues":["[S2] 标点建议"]}').verdict).toBe('PASS')
    expect(parseReviewOutput('{"verdict":"PASS","summary":"无需返修"}').verdict).toBe('PASS')
  })
})

describe('Review coverage on disk versions', () => {
  it('retains complete character ranges even for oversized chapters', () => {
    const text = '甲💬前文\n下一段\n' + '雨落地'.repeat(36) + 'END'
    const ranges = buildReviewBatches([{ relPath: '正文/第1章.md', text }], 6).flatMap((b) => b.ranges)
    expect(ranges.map((r) => text.slice(r.start, r.end)).join('')).toBe(text)
    expect(ranges.every((r) => r.end > r.start && r.end - r.start <= 6)).toBe(true)
  })

  it('feeds over thirty chapters including nested volumes to both reviewers', async () => {
    const { write, runBook } = fixture()
    for (let i = 1; i <= 32; i++) {
      write('正文/' + (i === 32 ? '第二卷/' : '') + '第' + i + '章.md', 'START_' + i + '章' + '雨'.repeat(1300) + 'END_' + i + '章')
    }
    write('参考资料/第33章.md', '不得进入审查目标')
    const parts: string[] = []
    const report = await runBook((prompt) => { parts.push(prompt); return 'PASS' }, 'advanced')
    expect(report.verdict).toBe('PASS')
    expect(report.coverage?.files).toHaveLength(32)
    expect(report.coverage?.ranges).toHaveLength(64)
    expect(parts.join('').match(/START_\d+章/g)).toHaveLength(64)
    expect(parts.join('').match(/END_\d+章/g)).toHaveLength(64)
    expect(parts.join('')).not.toContain('不得进入审查目标')
  })

  it('never passes a partial review or a stale source version', async () => {
    const { write, runBook } = fixture()
    write('正文/第1章.md', '原始正文')
    write('正文/第2章.md', '# 章节占位')
    const report = await runBook(() => { write('正文/第1章.md', '作者改稿'); return 'PASS' })
    expect(report.verdict).toBe('UNKNOWN')
    expect(report.coverage?.incomplete.sort()).toEqual(['正文/第1章.md', '正文/第2章.md'])
    write('正文/第2章.md', '正文二')
    const refused = await runBook(() => '无法读取本地文件。')
    expect(refused.verdict).toBe('UNKNOWN')
    expect(refused.coverage?.ranges.every((r) => !r.verified)).toBe(true)
  })
})

describe('Deliverable integrity', () => {
  it('picks chapter files by directory and numeric order, not keywords', async () => {
    const { book, write } = fixture()
    write('正文/第10章_大纲.md', '正文十')
    write('正文/第2章_游戏规则.md', '正文二')
    write('正文/00_文风与声口卡.md', '声口示例')
    write('正文/导入声口_范例.md', '导入示例')
    write('参考资料/第003章_他书节选.md', '其他作品')
    write('正文/卷一/分部/下册/其一/第11章.md', '深层正文')
    const files = scanExportableAssets(book).filter((f) => f.category === 'prose')
    expect(files.map((f) => f.heading)).toEqual(['第2章_游戏规则', '第10章_大纲', '第11章'])
    const text = await exportProjectEnhanced({ projectRoot: book, title: '全书', scope: 'full', format: 'txt' })
    const value = fs.readFileSync(text.outputPath!, 'utf8')
    expect(value).toContain('正文二')
    expect(value).toContain('深层正文')
    expect(value).not.toContain('声口示例')
    expect(value).not.toContain('其他作品')
  })

  it('sorts Chinese volume and chapter numerals by ordinal instead of pronunciation', () => {
    const { write, book } = fixture()
    for (const name of ['第二卷/第一章', '第一卷/第十章', '第一卷/第三章', '第十二卷/第十二章']) {
      write('正文/' + name + '.md', name + '正文')
    }
    expect(scanExportableAssets(book).map((f) => f.relPath)).toEqual([
      '正文/第一卷/第三章.md', '正文/第一卷/第十章.md', '正文/第二卷/第一章.md', '正文/第十二卷/第十二章.md'
    ])
  })

  it('rejects an incomplete manifest, keeps output order and old Word versions', async () => {
    const { book, write, runner } = fixture()
    write('正文/第1章.md', '本批不要')
    write('正文/第2章.md', '第二章正文')
    write('正文/第3章.md', '初版正文')
    const paths = ['正文/第3章.md', '正文/第2章.md']
    const strict = (rels: string[]) => selectDeliverableAssets(book, rels, { strict: true })
    expect(() => strict([])).toThrow()
    expect(() => strict([...paths, '正文/第4章.md'])).toThrow()
    write('正文/第4章.md', '# 占位')
    expect(() => strict([...paths, '正文/第4章.md'])).toThrow()
    expect(() => strict([...paths, paths[0]])).toThrow()
    const exportWord = async () => (await runner.exportSelectedAssets({
      projectRoot: book, title: '交付', relPaths: strict(paths).files.map((f) => f.relPath), category: 'prose',
      mergeMode: 'merged', preferredFileName: uniqueDeliveryFileName('交付')
    })).outputFiles[0]
    const original = await exportWord()
    write('正文/第3章.md', '修订正文')
    const next = await exportWord()
    expect(original).not.toBe(next)
    const text = (await mammoth.extractRawText({ path: original })).value
    expect(text).not.toContain('本批不要')
    expect(text).toContain('初版正文')
    expect(text.indexOf('初版正文')).toBeLessThan(text.indexOf('第二章正文'))
    expect((await mammoth.extractRawText({ path: next })).value).toContain('修订正文')
  })

  it('falls back from invalid Python output to exactly the same manifest', async () => {
    const { book, write, runner } = fixture()
    write('正文/第一卷/第1章.md', '第一章结尾')
    write('正文/第二卷/第2章.md', '另一卷结尾')
    write('参考资料/第3章.md', '他书摘录')
    Object.assign(runner, {
      pythonExe: { cmd: 'mock', prefixArgs: [] },
      skillLoader: { getScriptPath: () => 'mock.py' }
    })
    const captured: string[] = []
    vi.spyOn(runner, 'runScript').mockImplementation(async (_, args) => {
      const dir = args[args.indexOf('--chapters-dir') + 1]
      for (const name of fs.readdirSync(dir)) captured.push(fs.readFileSync(path.join(dir, name), 'utf8'))
      fs.writeFileSync(args[args.indexOf('--out') + 1], '损坏')
      fs.writeFileSync(args[args.indexOf('--out-txt') + 1], '漏章')
      return { code: 0, stdout: '', stderr: '' }
    })
    const result = await runner.exportProject({ projectRoot: book, title: '多卷作品', format: 'both', mode: 'long-novel' })
    expect(captured).toHaveLength(2)
    expect(captured.join('')).not.toContain('他书摘录')
    expect(result.ok).toBe(true)
    expect(result.outputFiles).toHaveLength(2)
    const value = (await mammoth.extractRawText({ path: result.outputFiles[0] })).value
    expect(value).toContain('另一卷结尾')
    expect(value).not.toContain('他书摘录')
    expect(fs.readFileSync(result.outputFiles[1], 'utf8')).toContain('第一章结尾')
  })

  it.each([
    ['long-novel', '正文', 'story-prose-writer/scripts/build_prose_docx.py'],
    ['short-webnovel', '正文', 'webnovel-short-studio/scripts/export_short.py'],
    ['drama-script', '剧本', 'ai-drama-script-studio/scripts/export_drama.py']
  ] as const)('keeps nested chapters in the bundled %s renderer and its zero-Python fallback', async (mode, dir, script) => {
    const { book, write, runner } = fixture()
    write(dir + '/卷1/第1章.md', '# 重逢\n\n桥头的影子忽然消失。')
    write(dir + '/卷2/第2章_游戏规则.txt', '雨水落进信封里。')
    write('参考资料/第9章.md', '在此排除的他书片段')
    const python = process.env.INKNEXUS_TEST_PYTHON
    Object.assign(runner, {
      pythonExe: python ? { cmd: python, prefixArgs: [] } : null,
      skillLoader: { getScriptPath: () => path.resolve('resources/skills', script) }
    })
    const result = await runner.exportProject({ projectRoot: book, title: '书信', mode, format: 'both' })
    if (python) expect(result.log).not.toContain('内置排版')
    const docx = (await mammoth.extractRawText({ path: result.outputFiles[0] })).value
    for (const output of [docx, fs.readFileSync(result.outputFiles[1], 'utf8')]) {
      expect(output).toContain('桥头的影子忽然消失。')
      expect(output).toContain('雨水落进信封里。')
      expect(output).not.toContain('在此排除的他书片段')
    }
  }, 20000)
})
