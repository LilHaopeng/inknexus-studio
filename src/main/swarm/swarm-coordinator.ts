import crypto from 'crypto'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { stripAgentMarkupPreservingMarkdown } from '../../shared/agent-markup-filter'
import { countSubstantiveBodyChars } from '../workspace/project-export'
import { getBookScheduler, normalizeConcurrency } from './book-scheduler'
import { isFinished, retainedJobs } from './queue-history'
import type {
  AgentSelection,
  LintReport,
  ReviewHistoryEntry,
  SwarmJob,
  SwarmJobConfig,
  SwarmStage
} from '@shared/types'
import { PromptComposer } from '../orchestrator/prompt-composer'
import { ContextAssembler } from '../orchestrator/context-assembler'
import { AppDataStore } from '../storage/appdata-store'

export interface ReviewVerdictParsed {
  verdict: 'PASS' | 'REVISE' | 'UNKNOWN'
  summary: string
  issues: string[]
}

function formatStructuredReviewIssue(item: unknown): string {
  if (typeof item === 'string') return item.trim()
  if (!item || typeof item !== 'object') return String(item ?? '').trim()
  const obj = item as Record<string, unknown>
  const sev = typeof obj.severity === 'string' ? obj.severity.trim() : ''
  const dim = typeof obj.dimension === 'string' || typeof obj.dimension === 'number' ? `维度${obj.dimension}` : ''
  const file = typeof obj.file === 'string' ? obj.file.trim() : ''
  const loc = typeof obj.location === 'string' ? obj.location.trim() : ''
  const quote = typeof obj.quote === 'string' ? obj.quote.trim() : ''
  const issue =
    typeof obj.issue === 'string'
      ? obj.issue.trim()
      : typeof obj.message === 'string'
        ? obj.message.trim()
        : ''
  const fix =
    typeof obj.fix_instruction === 'string'
      ? obj.fix_instruction.trim()
      : typeof obj.suggestion === 'string'
        ? obj.suggestion.trim()
        : ''

  const tagParts = [sev, dim, [file, loc].filter(Boolean).join(' ')].filter(Boolean)
  const prefix = tagParts.length > 0 ? `[${tagParts.join(' · ')}] ` : ''
  const core = [
    issue || JSON.stringify(obj),
    quote ? `原文：「${quote.slice(0, 60)}」` : '',
    fix ? `修改建议：${fix}` : ''
  ]
    .filter(Boolean)
    .join('；')
  return `${prefix}${core}`.trim()
}

export function parseReviewOutput(raw: string): ReviewVerdictParsed {
  const text = raw.trim()
  const unknown = (reason: string): ReviewVerdictParsed => ({
    verdict: 'UNKNOWN',
    summary: reason,
    issues: text ? [text.slice(0, 400)] : []
  })
  if (!text) return unknown('审查结果为空，待重新核验。')

  // Parse the entire JSON document, including nested objects and quoted braces.
  // A malformed structured response must never fall back to a permissive text rule.
  const fenced = text.match(/^```(?:json)?\s*([\s\S]*?)```\s*$/i)
  if (fenced || text.startsWith('{') || text.startsWith('[') || text.startsWith('```')) {
    try {
      const parsed = JSON.parse(fenced?.[1] ?? text) as Record<string, unknown>
      const field = parsed.verdict ?? parsed.status
      if (typeof field !== 'string') return unknown('审查结论缺失或格式不正确。')
      const verdict = field.trim().toUpperCase()
      if (verdict !== 'PASS' && verdict !== 'REVISE') return unknown('审查结论缺失或格式不正确。')
      if (parsed.status != null && String(parsed.status).trim().toUpperCase() !== verdict) {
        return unknown('审查结论相互矛盾，待重新核验。')
      }
      if (
        (parsed.issues != null && !Array.isArray(parsed.issues)) ||
        (parsed.blocking_issues != null && !Array.isArray(parsed.blocking_issues))
      ) return unknown('审查问题列表格式不正确。')
      const blockers = Array.isArray(parsed.blocking_issues) ? parsed.blocking_issues : []
      const items = [...(Array.isArray(parsed.issues) ? parsed.issues : []), ...blockers]
      const issues = [...new Set(items.map(formatStructuredReviewIssue).filter(Boolean))]
      // S0/S1 are blocking under the project's review standards.
      if (verdict === 'PASS' && (blockers.length || issues.some((s) => /^\[?\s*S[01](?!\d)/i.test(s)))) {
        return { verdict: 'REVISE', summary: '报告含阻断问题，需修订后重新审核。', issues }
      }
      const summary = typeof parsed.summary === 'string' ? parsed.summary.trim() : ''
      if (verdict === 'PASS' && /无法(?:完成|读取|审核|审查)|未能(?:读取|审核|审查)|未收到(?:正文|稿件)|审查未完成|不通过|(?<![无不])需(?:返修|要修订)|无法访问|cannot (?:read|access)/i.test(summary)) {
        return unknown('审查结论与摘要不一致，待重新核验。')
      }
      return { verdict, summary: summary || (verdict === 'PASS' ? '审查通过' : '需要修订'), issues }
    } catch {
      return unknown('审查 JSON 不完整或无法解析。')
    }
  }

  // Older local reviewers put a plain verdict on the first line.
  const reject = /^(?:REVISE\b|不通过|打回|需返修|需要修订)/i.test(text)
  const pass = /^(?:PASS|通过)(?=$|[\s。！.：:，,])/i.test(text)
  if (!reject && !pass) return unknown('未获得明确的审查结论。')
  if (pass && /(?:\bREVISE\b|\bFAIL\b|不通过|无法(?:审查|审核|完成|读取)|^\s*\[?S[01](?!\d))/im.test(text)) {
    return unknown('审查结果相互矛盾，待重新核验。')
  }
  return { verdict: reject ? 'REVISE' : 'PASS', summary: text.slice(0, 140), issues: reject ? [text.slice(0, 400)] : [] }
}

export interface SwarmExecutionHooks {
  runAgent: (params: {
    jobId: string
    selection: AgentSelection
    systemPrompt: string
    userPrompt: string
    projectRoot: string
    signal: AbortSignal
  }) => Promise<string>
  runLint: (projectRoot: string, targetRelPath: string, mode: SwarmJobConfig['mode']) => Promise<LintReport>
  readOriginalFile: (projectRoot: string, targetRelPath: string) => string | null
  applyProposal?: (projectRoot: string, relPath: string, text: string, expected: string | null) => void
  onUpdate: (jobs: SwarmJob[]) => void
}

export class SwarmCoordinator {
  private jobs: SwarmJob[]
  private readonly controllers = new Map<string, AbortController>()

  constructor(
    private readonly store: AppDataStore,
    private readonly composer: PromptComposer,
    private readonly contextAssembler: ContextAssembler,
    private readonly hooks: SwarmExecutionHooks
  ) {
    this.jobs = this.store.getSwarmJobs()
    let changed = false
    for (const job of this.jobs) {
      if (['writing', 'linting', 'self_review', 'review_round_1', 'review_round_2', 'revising_1', 'revising_2'].includes(job.stage)) {
        job.stage = 'paused'
        job.progressLabel = '上次退出时中断，可从已保存的步骤继续'
        changed = true
      }
    }
    if (changed) this.store.saveSwarmJobs(this.jobs)
    // Newest first for display, oldest first for execution. Wait for IPC setup.
    queueMicrotask(() => {
      for (const job of [...this.jobs].reverse()) {
        if (job.stage === 'queued') this.schedule(job)
      }
    })
  }

  listJobs(): SwarmJob[] {
    return this.jobs
  }

  setMaxConcurrency(n: number): void {
    this.store.saveConfig({ maxSwarmConcurrency: normalizeConcurrency(n) })
    getBookScheduler(this.store).pump()
  }

  enqueueJob(config: SwarmJobConfig): SwarmJob {
    return this.enqueueBatch([config])[0]
  }

  enqueueBatch(configs: SwarmJobConfig[]): SwarmJob[] {
    const created = configs.map((config): SwarmJob => ({
      id: `swarm_${crypto.randomUUID()}`,
      config: { ...config, maxRevisions: Math.max(0, Math.trunc(config.maxRevisions ?? 2)) },
      stage: 'queued',
      nextStep: 'writing',
      revisionRound: 0,
      progressLabel: '排队等待创作',
      reviewReports: [],
      logs: [{ timestamp: Date.now(), stage: 'queued', message: '任务已入队' }],
      createdAt: Date.now(),
      updatedAt: Date.now()
    }))
    this.jobs = [...created].reverse().concat(this.jobs)
    this.persistAndEmit()
    for (const job of created) this.schedule(job)
    return created
  }

  pauseJob(jobId: string): void {
    const job = this.jobs.find((j) => j.id === jobId)
    if (!job || isFinished(job) || ['awaiting_user', 'failed', 'paused'].includes(job.stage)) return
    this.stop(job)
    this.transition(job, 'paused', '已暂停任务')
  }

  resumeJob(jobId: string): void {
    const job = this.jobs.find((j) => j.id === jobId)
    if (!job || !['paused', 'failed', 'queued'].includes(job.stage)) return
    if (job.stage !== 'queued') {
      delete job.error
      this.transition(job, 'queued', '重新入队等待执行')
    }
    this.schedule(job)
  }

  cancelJob(jobId: string): void {
    const job = this.jobs.find((j) => j.id === jobId)
    if (!job || isFinished(job)) return
    this.stop(job)
    this.transition(job, 'cancelled', '已取消')
  }

  deleteJob(jobId: string): void {
    const job = this.jobs.find((j) => j.id === jobId)
    if (!job) return
    this.stop(job)
    this.jobs = this.jobs.filter((j) => j.id !== jobId)
    this.persistAndEmit()
  }

  clearHistory(): void {
    this.jobs = retainedJobs(this.jobs, 0)
    this.persistAndEmit()
  }

  resolveProposal(jobId: string, proposalId: string, decision: 'applied' | 'rejected', text?: string): void {
    const job = this.jobs.find((item) => item.id === jobId)
    const proposal = job?.proposal
    if (!job || job.stage !== 'awaiting_user' || !proposal || proposal.id !== proposalId || proposal.status !== 'pending') {
      throw new Error('该版本已处理或过期，请刷新任务列表。')
    }
    if (decision === 'applied') {
      if (!this.hooks.applyProposal) throw new Error('当前环境无法应用修订。')
      const { projectRoot, targetRelPath } = job.config
      if (getBookScheduler(this.store).isBusy(projectRoot)) throw new Error('作品有任务正在执行，完成后再应用。')
      const content = text ?? proposal.proposedText
      if (countSubstantiveBodyChars(content) <= 0) throw new Error('不能写入空白候选稿。')
      const expected = job.originalText === undefined ? proposal.originalText : job.originalText
      if (this.hooks.readOriginalFile(projectRoot, targetRelPath) !== expected) {
        throw new Error('原稿已在其他地方更新，请保留候选稿并核对差异。')
      }
      this.hooks.applyProposal(projectRoot, targetRelPath, content, expected)
    } else if (decision !== 'rejected') {
      throw new Error('无效的验收操作')
    }
    proposal.status = decision
    this.transition(job, decision, decision === 'applied' ? '已采纳修订' : '已拒绝修订，原稿保留')
  }

  private stop(job: SwarmJob): void {
    const controller = this.controllers.get(job.id)
    this.controllers.delete(job.id)
    controller?.abort()
  }

  private transition(job: SwarmJob, stage: SwarmStage, message: string): void {
    job.stage = stage
    job.progressLabel = message
    job.updatedAt = Date.now()
    job.logs.push({ timestamp: job.updatedAt, stage, message })
    this.persistAndEmit()
  }

  private persistAndEmit(): void {
    this.jobs = retainedJobs(this.jobs)
    this.store.saveSwarmJobs(this.jobs)
    this.hooks.onUpdate([...this.jobs])
  }

  private schedule(job: SwarmJob): void {
    if (this.controllers.has(job.id)) return
    const controller = new AbortController()
    this.controllers.set(job.id, controller)
    void getBookScheduler(this.store).run(
      { projectRoot: job.config.projectRoot, sessionId: job.id, signal: controller.signal },
      () => this.executeJob(job, controller.signal)
    ).catch((error) => {
      if (controller.signal.aborted) return
      job.error = error instanceof Error ? error.message : String(error)
      this.transition(job, 'failed', `待处理 · ${job.error}`)
    }).finally(() => {
      if (this.controllers.get(job.id) === controller) this.controllers.delete(job.id)
    })
  }

  private async lintCandidate(job: SwarmJob): Promise<LintReport> {
    // Some validators read all files in the containing directory. Isolate the
    // candidate completely, including from chapter indexers and file watchers.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inknexus-candidate-'))
    const filename = job.config.mode === 'drama-script' ? '第001集.md' : '第001章.md'
    const candidate = path.join(dir, filename)
    try {
      fs.writeFileSync(candidate, job.draftOutput!, { encoding: 'utf8', flag: 'wx' })
      return await this.hooks.runLint(dir, filename, job.config.mode)
    } finally {
      if (fs.existsSync(candidate)) fs.unlinkSync(candidate)
      fs.rmdirSync(dir)
    }
  }

  private recordReview(job: SwarmJob, report: SwarmJob['reviewReports'][number]): void {
    const { config } = job
    this.store.appendReviewRecord(config.projectRoot, {
      id: `${job.id}_${job.reviewReports.length + 1}`,
      createdAt: report.timestamp,
      scope: 'chapter',
      targetLabel: config.targetRelPath,
      filePath: config.targetRelPath,
      reviewMode: config.reviewMode,
      verdict: report.verdict,
      summary: report.summary,
      issues: report.issues.map((message) => ({ severity: report.verdict === 'PASS' ? 'info' : 'warn', message })),
      reviewerNames: [report.reviewer]
    } satisfies ReviewHistoryEntry)
    job.reviewReports.push(report)
  }

  private async executeJob(job: SwarmJob, signal: AbortSignal): Promise<void> {
    const { config } = job
    const { projectRoot, targetRelPath, mode, title, writer } = config
    const original = this.hooks.readOriginalFile(projectRoot, targetRelPath)
    if (job.originalText === undefined) job.originalText = original
    if (job.originalText !== original) throw new Error('原稿已改变，请核对保存的候选稿后重新派工。')
    const slices = this.contextAssembler.assemble(projectRoot, targetRelPath, mode)
    const refContext = this.contextAssembler.readEnabledSlices(slices)
    const base = this.composer.composeFromScratch({ mode, title, userIdea: config.prompt })
    const writerSystem = `${base.systemPrompt}\n\n【当前作品上下文切片】\n${refContext}`
    const ask = async (selection: AgentSelection, systemPrompt: string, userPrompt: string) => {
      signal.throwIfAborted()
      const text = await this.hooks.runAgent({ jobId: job.id, selection, systemPrompt, userPrompt, projectRoot, signal })
      signal.throwIfAborted()
      return text
    }
    const write = async (prompt: string) => {
      const response = await ask(writer, writerSystem, prompt)
      signal.throwIfAborted()
      const clean = stripAgentMarkupPreservingMarkdown(response).trim()
      if (countSubstantiveBodyChars(clean) <= 0) throw new Error('作者未返回有效正文，保留原稿。')
      job.draftOutput = clean
    }

    // Older queued records and reset jobs may still carry the previous
    // attempt's step marker. There is nothing to review without a draft.
    if (!job.draftOutput) job.nextStep = 'writing'
    else if (!job.nextStep) job.nextStep = 'linting'
    // Persist the saved candidate and the exact next operation before each
    // external call. A retry never rewrites already completed steps.
    while (job.nextStep !== 'propose') {
      signal.throwIfAborted()
      const step: SwarmJob['nextStep'] = job.nextStep
      if (step === 'writing') {
        this.transition(job, step, '正在生成候选稿')
        await write(`${config.prompt}\n\n请直接输出完整正文内容。`)
        signal.throwIfAborted()
        job.nextStep = 'linting'
      } else if (step === 'linting' || step === 'final_lint') {
        this.transition(job, 'linting', '正在体检本次候选稿')
        const lint = await this.lintCandidate(job)
        signal.throwIfAborted()
        const { status, scriptName, issues, ranAt } = lint
        job.lint = { status, scriptName, issues, ranAt }
        job.logs.push({ timestamp: Date.now(), stage: 'linting', message: `体检结果：${status}（问题 ${issues.length} 项）` })
        if (status === 'not-run') throw new Error('候选稿体检未执行，请重试或检查体检工具。')
        if (status === 'fail' && (step === 'final_lint' || config.reviewMode !== 'self')) {
          throw new Error(`候选稿体检失败：${issues.map((i) => i.message).join('、') || '请检查体检结果'}`)
        }
        if (step === 'final_lint') {
          this.recordReview(job, {
            round: 1, reviewer: `${writer.backendId}（自审）`, verdict: 'PASS',
            summary: issues.length ? `作者自审完成，体检有 ${issues.length} 项提醒` : '作者自审完成，候选稿体检通过',
            issues: issues.map((i) => i.message), timestamp: Date.now()
          })
          job.nextStep = 'propose'
        } else {
          job.nextStep = config.reviewMode === 'self' ? 'self_review' : 'review_round_1'
        }
      } else if (step === 'self_review') {
        this.transition(job, step, '作者正在自审自修')
        const issues = job.lint?.issues.map((i) => i.message).join('、') || '无'
        await write(`请严格自审《${title}》稿件，体检反馈为：${issues}。请输出修正后的完整终稿，如无需修订则原样输出。\n\n【初稿】\n${job.draftOutput}`)
        signal.throwIfAborted()
        job.nextStep = 'final_lint'
      } else if (step === 'revising_1' || step === 'revising_2') {
        const last = job.reviewReports[job.reviewReports.length - 1]
        this.transition(job, step, `作者正在进行第 ${job.revisionRound + 1} 次返修`)
        await write(`请根据以下审稿意见修正并输出完整正文。\n${last.summary}\n${last.issues.join('\n')}\n\n【候选稿】\n${job.draftOutput}`)
        signal.throwIfAborted()
        job.revisionRound++
        // Even a revision requested in second review invalidates the first verdict.
        job.nextStep = 'linting'
      } else if (step === 'review_round_1' || step === 'review_round_2') {
        const round: 1 | 2 = step === 'review_round_1' ? 1 : 2
        const reviewer = (round === 2 ? config.reviewer2 : undefined) ?? config.reviewer1 ?? writer
        this.transition(job, step, round === 1 ? '一审正在核对逻辑与设定' : '二审正在核对声口与节奏')
        const raw = await ask(reviewer,
          round === 1 ? '你是严谨的文学与短剧一审编辑，只依据设定与稿件事实客观判定。' : '你是二审主编，专注于声口自然度、对白张力与阅读呼吸感。',
          this.composer.composeReviewPrompt({ round, mode, title, draftText: job.draftOutput, referenceContext: refContext })
        )
        signal.throwIfAborted()
        const parsed = parseReviewOutput(raw)
        this.recordReview(job, { ...parsed, round, reviewer: `${reviewer.backendId}/${reviewer.model}`, timestamp: Date.now() })
        if (parsed.verdict === 'UNKNOWN') throw new Error(`审稿结果无法核验，${parsed.summary}`)
        if (parsed.verdict === 'REVISE') {
          if (job.revisionRound >= (config.maxRevisions ?? 2)) throw new Error(`已达返修上限，等待人工处理。\n${parsed.summary}`)
          job.nextStep = round === 1 ? 'revising_1' : 'revising_2'
        } else {
          job.nextStep = round === 1 && config.reviewMode === 'advanced' ? 'review_round_2' : 'propose'
        }
      } else {
        throw new Error('无法识别保存的操作，请核对候选稿。')
      }
    }

    signal.throwIfAborted()
    if (!job.draftOutput || countSubstantiveBodyChars(job.draftOutput) <= 0) throw new Error('缺少有效候选稿。')
    job.proposal = {
      id: `swarm_diff_${crypto.randomUUID()}`,
      filePath: targetRelPath,
      originalText: job.originalText ?? '',
      proposedText: job.draftOutput,
      summary: `《${title}》 · ${targetRelPath} · 共 ${job.reviewReports.length} 份审查记录`,
      status: 'pending',
      createdAt: Date.now()
    }
    this.transition(job, 'awaiting_user', config.reviewMode === 'self' ? '作者自审完成，待验收' : '审稿通过，待验收')
  }
}
