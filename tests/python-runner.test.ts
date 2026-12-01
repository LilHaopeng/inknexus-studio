import fs from 'fs'
import os from 'os'
import path from 'path'
import { afterEach, describe, expect, it } from 'vitest'
import { SkillLoader } from '../src/main/orchestrator/skill-loader'
import { PythonRunner } from '../src/main/workspace/python-runner'

const tempDirs: string[] = []
afterEach(() => {
  for (const d of tempDirs.splice(0)) {
    fs.rmSync(d, { recursive: true, force: true })
  }
})

describe('PythonRunner integration with existing skills', () => {
  it('runs lint_prose.py on an isolated temporary chapter read-only', async () => {
    const sampleRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ink-lint-proj-'))
    tempDirs.push(sampleRoot)
    const proseDir = path.join(sampleRoot, '正文')
    fs.mkdirSync(proseDir, { recursive: true })
    const sampleChapter = path.join(proseDir, '第001章_初入雾港.md')
    fs.writeFileSync(
      sampleChapter,
      [
        '# 第一章 初入雾港',
        '',
        '海雾未散，码头的铁铃敲了三下。林砚收好铜牌，踩着湿滑的石阶走进旧货栈。',
        '柜台后的掌柜抬眼看了他一眼，把半盏冷茶推到桌角，开口问道：“带契约来了吗？”'
      ].join('\n'),
      'utf8'
    )

    const runner = new PythonRunner(new SkillLoader())
    const report = await runner.runLintForFile(sampleRoot, sampleChapter, 'long-novel')
    expect(report.scriptName).toBe('lint_prose.py')
    expect(['pass', 'warn', 'fail']).toContain(report.status)
    expect(report.rawOutput.length).toBeGreaterThan(0)
  })
})
