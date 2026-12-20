import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AppDataStore } from '../src/main/storage/appdata-store'
import { SkillLoader } from '../src/main/orchestrator/skill-loader'
import { ContextAssembler } from '../src/main/orchestrator/context-assembler'
import { PromptComposer } from '../src/main/orchestrator/prompt-composer'
import { PythonRunner } from '../src/main/workspace/python-runner'
import { getBookScheduler } from '../src/main/swarm/book-scheduler'
import { SwarmCoordinator, type SwarmExecutionHooks } from '../src/main/swarm/swarm-coordinator'
import { autoPlanNotice, listPendingPlans } from '../src/shared/batch-plans'
import type { AgentSessionRecord, LintReport, SwarmJobConfig } from '../src/shared/types'

const sandboxes: string[] = []
const validLint = (): LintReport => ({ status: 'pass', issues: [], metrics: {}, ranAt: Date.now(), rawOutput: '' })
const tick = () => new Promise<void>((resolve) => setImmediate(resolve))

function gate() {
  let resume!: () => void
  const wait = new Promise<void>((resolve) => { resume = resolve })
  return { wait, resume }
}

function fixture() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'inknexus-test-queue-'))
  sandboxes.push(base)
  const ws = path.join(base, 'workspace')
  fs.mkdirSync(ws)
  const store = new AppDataStore({ rootDir: path.join(base, 'data') })
  fs.writeFileSync(path.join(store.rootDir, 'config.json'), JSON.stringify({ workspaceRoot: ws, maxSwarmConcurrency: 1 }))
  const skills = new SkillLoader({ skillsDir: path.join(base, 'test-skills') })
  const projectRoot = path.join(ws, '测试作品')
  fs.mkdirSync(projectRoot)
  const config: SwarmJobConfig = {
    title: '测试作品', mode: 'long-novel', targetRelPath: '正文/第003章.md', projectRoot,
    writer: { model: 'mock', backendId: 'mock', reasoning: 'off' }, prompt: '续写', reviewMode: 'self'
  }
  const queue = (overrides: Partial<SwarmExecutionHooks> = {}) =>
    new SwarmCoordinator(store, new PromptComposer(skills), new ContextAssembler(), {
      runAgent: async () => '海浪拍打着灯塔。',
      runLint: async () => validLint(),
      readOriginalFile: () => null,
      onUpdate: () => {}, ...overrides
    })
  return { queue, config, store, skills, projectRoot, scheduler: getBookScheduler(store) }
}

afterEach(() => {
  for (const root of sandboxes.splice(0)) {
    if (path.dirname(root) !== path.resolve(os.tmpdir()) || !path.basename(root).startsWith('inknexus-test-queue-')) {
      throw new Error('Unexpected queue sandbox path')
    }
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 4 })
  }
})

describe('shared book scheduler', () => {
  it('honors the same limit for books and file jobs, skips occupied roots and cancels waiters', async () => {
    const { scheduler, projectRoot, queue, config } = fixture()
    const hold = gate()
    const executing = scheduler.run({ sessionId: 'a', projectRoot }, () => hold.wait)
    const q = queue()
    const [same, other] = q.enqueueBatch([config, { ...config, projectRoot: path.join(projectRoot, '第二本') }])
    expect([same.stage, other.stage]).toEqual(['queued', 'queued'])
    const cancelled = scheduler.run({ sessionId: 'cancel', projectRoot }, async () => { throw new Error('unexpected execution') })
    scheduler.cancelWaiting('cancel')
    await expect(cancelled).rejects.toMatchObject({ name: 'AbortError' })
    q.setMaxConcurrency(2)
    await tick()
    expect([same.stage, other.stage]).toEqual(['queued', 'awaiting_user'])
    hold.resume()
    await executing
    await tick()
    expect(same.stage).toBe('awaiting_user')
  })

  it('holds the original slot on a rapid pause/resume, ignores a late reply, then resumes the saved lint step', async () => {
    const { config, queue } = fixture()
    const hold = gate()
    const lint = vi.fn(async () => { await hold.wait; return validLint() })
    const agent = vi.fn(async () => '候选稿')
    const q = queue({ runLint: lint, runAgent: agent })
    const job = q.enqueueJob(config)
    await tick()
    expect(job.stage).toBe('linting')
    q.pauseJob(job.id)
    q.resumeJob(job.id)
    await tick()
    expect(job.stage).toBe('queued')
    expect(lint).toHaveBeenCalledTimes(1)
    hold.resume()
    await tick()
    expect(job.stage).toBe('awaiting_user')
    expect(agent).toHaveBeenCalledTimes(2)
    expect(job.reviewReports).toHaveLength(1)
  })

  it('never dispatches a reviewer after cancelling during lint', async () => {
    const { config, queue, store } = fixture()
    const hold = gate()
    const agent = vi.fn(async () => '有效稿件')
    const q = queue({ runLint: async () => { await hold.wait; return validLint() }, runAgent: agent })
    const job = q.enqueueJob(config)
    await tick()
    q.cancelJob(job.id)
    hold.resume()
    await tick()
    expect(job.stage).toBe('cancelled')
    expect(agent).toHaveBeenCalledTimes(1)
    expect(store.listReviewHistory(config.projectRoot)).toHaveLength(0)
  })

  it('retains all pending entries even with 201 jobs or after clearing history', async () => {
    const { config, queue, store } = fixture()
    const q = queue()
    const jobs = q.enqueueBatch(Array.from({ length: 201 }, () => config))
    expect(store.getSwarmJobs()).toHaveLength(201)
    q.cancelJob(jobs[0].id)
    q.clearHistory()
    expect(store.getSwarmJobs()).toHaveLength(200)
    expect(store.getSwarmJobs().some((item) => item.id === jobs[200].id)).toBe(true)
    // Avoid running a long backlog after this test.
    for (const job of jobs.slice(1)) q.cancelJob(job.id)
    await tick()
    expect(store.getSwarmJobs()).toHaveLength(200)
  })

  it('recovers queued jobs once, even if a reset job still has a stale last step', async () => {
    const { queue, config, store } = fixture()
    const job = queue().enqueueJob(config)
    await tick()
    expect(job.nextStep).toBe('propose')
    store.saveSwarmJobs([{ ...job, stage: 'queued', draftOutput: undefined, proposal: undefined, reviewReports: [] }])
    const runAgent = vi.fn(async () => '正文')
    const restarted = queue({ runAgent })
    restarted.resumeJob(job.id)
    await tick()
    expect(restarted.listJobs()[0].stage).toBe('awaiting_user')
    expect(runAgent).toHaveBeenCalledTimes(2)
  })

  it('restores unstarted waiting work without needing another enqueue', async () => {
    const { queue, config, store } = fixture()
    const old = queue().enqueueJob(config)
    await tick()
    store.saveSwarmJobs([{ ...old, stage: 'queued', nextStep: undefined, draftOutput: undefined, proposal: undefined, reviewReports: [] }])
    const restarted = queue()
    await tick()
    expect(restarted.listJobs()[0].stage).toBe('awaiting_user')
  })
})

describe('candidate validation and human approval', () => {
  it('lints the actual new chapter text outside the library, removes temp files and records the result', async () => {
    const { queue, skills, config, store, projectRoot } = fixture()
    const runner = new PythonRunner(skills)
    vi.spyOn(skills, 'getScriptPath').mockReturnValue(null)
    const paths: string[] = []
    const seen: string[] = []
    const q = queue({
      runAgent: async ({ userPrompt }) => userPrompt.includes('自审') ? '第二版正文' : '第一版正文',
      runLint: async (root, file, mode) => {
        const abs = path.join(root, file)
        paths.push(abs)
        seen.push(fs.readFileSync(abs, 'utf8'))
        return await runner.runLintForFile(root, file, mode)
      }
    })
    const job = q.enqueueJob(config)
    await tick()
    expect(job.stage).toBe('awaiting_user')
    expect(seen).toEqual(['第一版正文', '第二版正文'])
    expect(paths.every((file) => !fs.existsSync(file))).toBe(true)
    expect(fs.existsSync(path.join(projectRoot, config.targetRelPath))).toBe(false)
    expect(store.listReviewHistory(projectRoot)).toMatchObject([{ scope: 'chapter', targetLabel: config.targetRelPath }])
  })

  it('does not claim a missing lint result passed', async () => {
    const { queue, config } = fixture()
    const job = queue({ runLint: async () => ({ ...validLint(), status: 'not-run' }) }).enqueueJob(config)
    await tick()
    expect(job.stage).toBe('failed')
    expect(job.proposal).toBeUndefined()
    expect(job.reviewReports).toHaveLength(0)
  })

  it.each(['REVISE', '无法审核'])('halts on unresolved verdict %s and keeps the draft', async (verdict) => {
    const { queue, config } = fixture()
    const q = queue({ runAgent: async ({ userPrompt }) => userPrompt.includes('一审') ? verdict : '第一版' })
    const job = q.enqueueJob({ ...config, maxRevisions: 0, reviewMode: 'advanced' })
    await tick()
    expect(job.stage).toBe('failed')
    expect(job.draftOutput).toBe('第一版')
    expect(job.proposal).toBeUndefined()
    expect(job.reviewReports).toHaveLength(1)
  })

  it('requires both reviewers on the last revision, protects external edits and persists the author decision', async () => {
    const { queue, config, store } = fixture()
    let original = '作者初稿'
    let count = 0
    const apply = vi.fn()
    const q = queue({ readOriginalFile: () => original, applyProposal: apply, runAgent: async () =>
      ['初稿', 'PASS', 'REVISE', '修订版', 'PASS', 'PASS'][count++] })
    const job = q.enqueueJob({ ...config, maxRevisions: 1, reviewMode: 'advanced' })
    await tick()
    expect(job.reviewReports.map((r) => r.round)).toEqual([1, 2, 1, 2])
    const id = job.proposal!.id
    original = '外部修改'
    expect(() => q.resolveProposal(job.id, id, 'applied')).toThrow('原稿')
    expect(apply).not.toHaveBeenCalled()
    original = '作者初稿'
    q.resolveProposal(job.id, id, 'applied')
    expect(apply).toHaveBeenCalledWith(config.projectRoot, config.targetRelPath, '修订版', original)
    expect(store.getSwarmJobs()[0].stage).toBe('applied')
    expect(() => q.resolveProposal(job.id, id, 'applied')).toThrow('过期')
  })
})

it('offers only the latest plan, flags normalized title collisions, and disables unresolved books', () => {
  const make = (id: string, title: string, roots: string[] = []) => ({
    id, messages: [
      { confirmCard: { id: 'old', status: 'pending', title: '已过时' } },
      { confirmCard: { id: 'new', status: 'pending', title } }
    ],
    projectRoots: roots, members: []
  } as unknown as AgentSessionRecord)
  const a = make('one', '江:岸')
  const b = make('two', '江_岸')
  const c = make('three', '待选作品', ['A', 'B'])
  const plans = listPendingPlans([a, b, c], [])
  expect(plans.map((p) => p.card.id)).toEqual(['new', 'new', 'new'])
  expect(plans.filter((p) => p.duplicate)).toHaveLength(2)
  expect(plans[2].blocked).toContain('选择目标')
  c.activeProjectRoot = 'A'
  const [selected] = listPendingPlans([c], [])
  expect(selected.blocked).toBeUndefined()
  expect(selected.projectRoot).toBe('A')
  expect(selected.key).not.toBe(plans[2].key)
})

it('previews the same multi-request scale as the automatic full-book plan', () => {
  const base = { mode: 'long-novel' as const, targetWordCount: 100000 }
  expect(autoPlanNotice(base)).toContain('34 章')
  expect(autoPlanNotice(base)).toContain('费用')
  expect(autoPlanNotice({ ...base, wordCountToleranceMode: 'unlimited' })).toContain('默认 1 章')
  expect(autoPlanNotice({ ...base, chapterAllocationMode: 'by-chapter-count' })).toBe('')
  expect(autoPlanNotice({ ...base, deliveryBatchMode: 'custom-chapters' })).toBe('')
})
