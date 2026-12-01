import fs from 'fs'
import os from 'os'
import path from 'path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { StreamDeltaCoalescer } from '../src/shared/stream-coalescer'
import type { StreamChunkEvent } from '../src/shared/types'
import { TokenMeterService, estimateCjkTokens } from '../src/main/harness/token-meter-plugin'
import { AppDataStore } from '../src/main/storage/appdata-store'
import { ProjectManager } from '../src/main/workspace/project-manager'

const tempDirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  vi.useRealTimers()
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }
})

describe('StreamDeltaCoalescer', () => {
  it('merges consecutive same-key text deltas within interval without dropping characters', () => {
    vi.useFakeTimers()
    const emitted: StreamChunkEvent[] = []
    const coalescer = new StreamDeltaCoalescer((ev) => emitted.push(ev), 32)

    coalescer.push({ requestId: 'r1', type: 'text_delta', delta: '风起' })
    coalescer.push({ requestId: 'r1', type: 'text_delta', delta: '云涌' })
    coalescer.push({ requestId: 'r1', type: 'text_delta', delta: '。' })

    expect(emitted).toHaveLength(0)
    vi.advanceTimersByTime(32)
    expect(emitted).toHaveLength(1)
    expect(emitted[0]).toEqual({ requestId: 'r1', type: 'text_delta', delta: '风起云涌。' })
    coalescer.dispose()
  })

  it('flushes buffered deltas strictly before non-delta events and across type/member switches', () => {
    vi.useFakeTimers()
    const emitted: StreamChunkEvent[] = []
    const coalescer = new StreamDeltaCoalescer((ev) => emitted.push(ev), 40)

    coalescer.push({ requestId: 'r2', type: 'thinking_delta', delta: '思考A', memberId: 'm1' })
    coalescer.push({ requestId: 'r2', type: 'thinking_delta', delta: '思考B', memberId: 'm1' })
    coalescer.push({ requestId: 'r2', type: 'text_delta', delta: '正文1', memberId: 'm1' })
    coalescer.push({ requestId: 'r2', type: 'text_delta', delta: '正文2', memberId: 'm1' })
    coalescer.push({ requestId: 'r2', type: 'done', fullText: '正文1正文2', thinkingText: '思考A思考B' })

    expect(emitted).toEqual([
      { requestId: 'r2', type: 'thinking_delta', delta: '思考A思考B', memberId: 'm1' },
      { requestId: 'r2', type: 'text_delta', delta: '正文1正文2', memberId: 'm1' },
      { requestId: 'r2', type: 'done', fullText: '正文1正文2', thinkingText: '思考A思考B' }
    ])
    coalescer.dispose()
  })
})

describe('TokenMeterService incremental stream tracker', () => {
  it('matches estimateCjkTokens exactly and stays O(N) over long streaming turns', () => {
    const meter = new TokenMeterService()
    const tracker = meter.createStreamTracker({
      backendId: 'api-deepseek',
      model: 'deepseek-reasoner',
      promptText: '系统提示词与大纲参考',
      now: () => 10_000
    })

    const chunks: string[] = []
    const t0 = Date.now()
    for (let i = 0; i < 6000; i++) {
      const piece = i % 2 === 0 ? '山雨欲来风满楼，' : 'scene-beat '
      chunks.push(piece)
      tracker.onDelta(piece, i < 3000 ? 'thinking' : 'text')
    }
    const elapsedMs = Date.now() - t0

    const snap = tracker.getSnapshot()
    const expectedOutputTokens = estimateCjkTokens(chunks.join(''))
    expect(snap.outputTokens).toBe(expectedOutputTokens)
    // Previously O(N^2) took several seconds for 6k chunks; incremental counting finishes in milliseconds
    expect(elapsedMs).toBeLessThan(400)
  })
})

describe('ProjectManager batched index persistence & cached scanning', () => {
  it('avoids rewriting projects-index.json when workspace files have not changed', () => {
    const appDataDir = makeTempDir('inknexus-appdata-')
    const workspaceDir = makeTempDir('inknexus-ws-')
    const store = new AppDataStore({ rootDir: appDataDir })
    store.saveConfig({ workspaceRoot: workspaceDir })
    const pm = new ProjectManager(store)

    const projDir = path.join(workspaceDir, '长文小说', '墨海测试')
    fs.mkdirSync(path.join(projDir, '正文'), { recursive: true })
    const chapterPath = path.join(projDir, '正文', '第001章_起风.md')
    fs.writeFileSync(chapterPath, '寒风掠过长街，灯火摇曳。', 'utf8')

    const first = pm.scanWorkspaceProjects(workspaceDir)
    expect(first).toHaveLength(1)
    expect(first[0].chapterCount).toBe(1)
    expect(first[0].wordCount).toBeGreaterThan(0)

    const indexPath = path.join(appDataDir, 'projects-index.json')
    const mtimeAfterFirst = fs.statSync(indexPath).mtimeMs

    // Second scan without disk changes should hit cache and skip redundant index rewrite
    const second = pm.scanWorkspaceProjects(workspaceDir)
    expect(second).toHaveLength(1)
    expect(second[0].wordCount).toBe(first[0].wordCount)
    expect(fs.statSync(indexPath).mtimeMs).toBe(mtimeAfterFirst)

    // Updating the chapter invalidates cached word count and updates index
    fs.writeFileSync(chapterPath, '寒风掠过长街，灯火摇曳。少年推门而出，踏入雪夜。', 'utf8')
    const third = pm.scanWorkspaceProjects(workspaceDir)
    expect(third[0].wordCount).toBeGreaterThan(first[0].wordCount)
  })
})
