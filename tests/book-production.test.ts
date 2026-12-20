// Book-level integration tests use isolated workspaces and deterministic model responses.
// 所有项目、会话、版本记录和交付文件只写入新建的临时目录。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { AppDataStore, ensureContentsStructure } from '../src/main/storage/appdata-store'
import { ProjectManager } from '../src/main/workspace/project-manager'
import { createNovelCordisKernel } from '../src/main/harness/cordis-kernel'
import { registerWorkspaceGuardPlugin } from '../src/main/harness/workspace-guard-plugin'
import { registerTokenMeterPlugin } from '../src/main/harness/token-meter-plugin'
import { registerNovelToolsPlugin } from '../src/main/harness/novel-tools-plugin'
import { InsGroupEngine, type InsGroupRunAgentParams, type ConfirmPlanAndDispatchInput } from '../src/main/harness/ins-group-engine'
import JSZip from 'jszip'

const roots: string[] = []
const engines: InsGroupEngine[] = []
const first = '正文/第001章_序幕.md'
const second = '正文/第002章.md'
const third = '正文/第003章.md'
const read = (root: string, rel: string) => fs.readFileSync(path.join(root, rel), 'utf8')
const pass = JSON.stringify({verdict: 'PASS', summary: '通过', issues: []})
const reject = JSON.stringify({verdict: 'REVISE', summary: '主角死亡后无故重现', issues: ['S0 矛盾']})
const plan = '<inknexus_confirm_plan>{"title":"三更雨","mode":"long-novel","reviewMode":"single","summary":"核验合成样本","needsWorldArchitect":false,"needsOutlineArchitect":false}</inknexus_confirm_plan>'
const narrative = (mark: string) => '# ' + mark + '\n\n' + mark + '。雨沿着屋瓦落下来，窗外的钟响了一声。他从抽屉里取出一封泛了黄的信。'
type Overrides = NonNullable<ConfirmPlanAndDispatchInput['overrides']>
const batch: Overrides = { deliveryBatchMode: 'custom-chapters', deliveryChapterCount: 3, proseReviewTiming: 'per-chapter' }

function fixture(reply: (p: InsGroupRunAgentParams) => string | {fullText:string;finishReason?:string} | Promise<string> = () => pass) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'ink-audit-case-'))
  roots.push(temp)
  const ws = path.join(temp, 'Contents')
  ensureContentsStructure(ws)
  const store = new AppDataStore({ rootDir: path.join(temp, 'appdata') })
  store.saveConfig({ workspaceRoot: ws })
  const pm = new ProjectManager(store)
  const kernel = createNovelCordisKernel()
  const guard = registerWorkspaceGuardPlugin(kernel, () => ws)
  const tools = registerNovelToolsPlugin(kernel, { store, projectManager: pm, guard })
  const tokenMeter = registerTokenMeterPlugin(kernel)
  let initial = true
  const engine = new InsGroupEngine({
    store, projectManager: pm, guard, tools, tokenMeter, kernel,
    runAgent: async p => {
      if (p.member.role === 'coordinator' && initial) { initial = false; return plan }
      return reply(p)
    }
  })
  engines.push(engine)
  async function start(overrides: Overrides = {}) {
    const s = engine.createSession({ creationParams: { mode: 'long-novel', reviewMode: 'single', deliveryBatchMode: 'custom-chapters', deliveryChapterCount: 1 } })
    const turn = await engine.runCoordinatorTurn({sessionId:s.id, userMessage:'按方案开始创作'})
    const done = await engine.confirmPlanAndDispatch({
      sessionId: s.id, confirmCardId: turn.confirmCard!.id,
      overrides: {needsWorldArchitect:false, needsOutlineArchitect:false, reviewMode:'single', ...overrides}
    })
    expect(done.activeProjectRoot).toBeTruthy()
    return { done, root: done.activeProjectRoot!, id:s.id }
  }
  const create = (title: string) => pm.createNewProject({parentDir:ws,title,mode:'long-novel'}).summary
  return {engine, start, ws, store, pm, create, restart: (runAgent: (p:InsGroupRunAgentParams) => Promise<string>) => {
    engine.dispose()
    const instance = new InsGroupEngine({store, projectManager:pm, guard, tools, tokenMeter, kernel, runAgent})
    engines.push(instance)
    return instance
  }}
}

afterEach(() => {
  for (const engine of engines.splice(0)) engine.dispose()
  for (const root of roots.splice(0)) {
    if (path.dirname(root) !== path.resolve(os.tmpdir()) || !path.basename(root).startsWith('ink-audit-case-')) throw new Error('Unexpected test path')
    fs.rmSync(root, {recursive:true, force:true, maxRetries:5, retryDelay:100})
  }
})


it('persists a chapter-level checkpoint across a restart and resumes the second review, not the first writer', async () => {
  const {start, engine, store, restart} = fixture(p => {
    if (p.member.role === 'writer') return narrative('作者回合' + p.member.roundCount)
    if (p.member.roundCount === 1) engine.stopAllSessionWork(p.sessionId)
    return pass
  })
  const {done, root, id} = await start(batch)
  const before = read(root, first)
  expect(before).toContain('作者回合0')
  expect(done.productionRun?.units.map(u => u.status)).toEqual(['approved','written','pending'])
  // Simulate a process exit with only the last running checkpoint persisted.
  done.productionRun!.status = 'running'
  done.pausedWorkflow = undefined
  done.messages = done.messages.filter(m => !m.pausedWorkflowCard)
  store.saveAgentSession(done)
  const calls:string[] = []
  const next = restart(async p => {
    calls.push(p.member.role)
    return p.member.role === 'writer' ? narrative('第三章新内容') : pass
  })
  expect(next.getSession(id)?.pausedWorkflow?.status).toBe('paused')
  const result = await next.resumePausedWorkflow({sessionId:id, action:'resume'})
  expect(result.productionRun?.status).toBe('completed')
  expect(calls).toEqual(['reviewer1','writer','reviewer1'])
  expect(read(root, first)).toBe(before)
  expect(read(root, second)).toContain('作者回合1')
  expect(read(root, third)).toContain('第三章新内容')
  const file = result.messages.at(-1)?.docxDeliverable
  expect(file?.chapterCount).toBe(3)
  const xml = await (await JSZip.loadAsync(fs.readFileSync(file!.filePath))).file('word/document.xml')!.async('string')
  for (const mark of ['作者回合0', '作者回合1', '第三章新内容']) expect(xml).toContain(mark)
})

it('keeps hand edits and holds the generated candidate when the target changes during review', async () => {
  const {start,pm} = fixture(p => {
    if (p.member.role === 'writer') return narrative('生成结果')
    pm.writeFile(p.projectRoot!, first, '外部已改稿')
    return pass
  })
  const {done, root} = await start()
  expect(read(root, first)).toBe('外部已改稿')
  expect(done.productionRun).toMatchObject({status:'awaiting_user',hasCandidates:true})
  expect(done.messages.some(m => m.docxDeliverable)).toBe(false)
})

it('continues with chapters 4 to 6 and only delivers the new chapters', async () => {
  let n = 0
  const {engine,start} = fixture(p => {
    if (p.member.role === 'coordinator') return '<inknexus_dispatch>{"taskSummary":"继续写三章","deliveryBatchMode":"custom-chapters","deliveryChapterCount":3,"needsWriter":true,"needsReview":true}</inknexus_dispatch>'
    return p.member.role === 'writer' ? narrative('专属章号' + ++n) : pass
  })
  const {id,root} = await start(batch)
  const before = [first,second,third].map(f => read(root,f))
  const {session} = await engine.runCoordinatorTurn({sessionId:id,userMessage:'不要修改旧稿，继续写三章'})
  expect(session.productionRun?.units.map(u=>u.index)).toEqual([4,5,6])
  expect(session.productionRun?.status).toBe('completed')
  expect([first,second,third].map(f => read(root,f))).toEqual(before)
  const doc = session.messages.at(-1)?.docxDeliverable
  expect(doc?.chapterCount).toBe(3)
  const xml = await (await JSZip.loadAsync(fs.readFileSync(doc!.filePath))).file('word/document.xml')!.async('string')
  for (let i=1;i<=6;i++) expect(xml.includes('专属章号' + i)).toBe(i>=4)
})

it('never promotes a truncated response', async () => {
  const {start} = fixture(p => p.member.role === 'writer'
    ? {fullText:narrative('被截断的句子'),finishReason:'length'} : '任务中断')
  const {done, root} = await start()
  expect(done.productionRun?.status).toBe('failed')
  expect(read(root, first)).not.toContain('被截断')
  expect(done.messages.some(m => m.docxDeliverable)).toBe(false)
})

it('repeats both required reviews after a second reviewer requests changes', async () => {
  const calls:string[] = []
  let round=0
  const {start} = fixture(p => {
    calls.push(p.member.role)
    if (p.member.role === 'writer') return narrative('候选版' + ++round)
    if (p.member.role === 'reviewer2' && round===1) return reject
    expect(p.userPrompt).toContain('候选版' + round)
    return pass
  })
  const {root,done} = await start({reviewMode:'advanced'})
  expect(calls).toEqual(['writer','reviewer1','reviewer2','writer','reviewer1','reviewer2'])
  expect(read(root,first)).toContain('候选版2')
  expect(done.productionRun?.units[0].passedRounds).toEqual([1,2])
})

it('enforces net word limits on the entire book and accepts the exact lower bound', async () => {
  const {start} = fixture(() => '# 标题\n\n' + '云'.repeat(450))
  const options:Overrides = {targetWordCount:1000, chapterAllocationMode:'by-chapter-count',
    plannedChapterCount:2, reviewMode:'self', wordCountToleranceMode:'pm-10',deliveryBatchMode:'full-work'}
  const {done} = await start(options)
  expect(done.productionRun?.status).toBe('completed')
  expect(done.productionRun?.units.map(u=>u.wordCount)).toEqual([450,450])
  const under = fixture(() => '雨'.repeat(449))
  const {done:short} = await under.start(options)
  expect(short.productionRun?.status).toBe('awaiting_user')
  expect(short.messages.some(m=>!!m.docxDeliverable)).toBe(false)
})

it('deduplicates concurrent confirmation and keeps one book per card', async () => {
  const {engine} = fixture(() => narrative('唯一稿'))
  const s=engine.createSession()
  const turn=await engine.runCoordinatorTurn({sessionId:s.id,userMessage:'新建作品'})
  const input={sessionId:s.id,confirmCardId:turn.confirmCard!.id,
    overrides:{reviewMode:'self' as const,deliveryBatchMode:'custom-chapters' as const,deliveryChapterCount:1}}
  const submit=()=>engine.confirmPlanAndDispatch(input)
  const [a,b] = await Promise.all([submit(),submit()])
  expect(a.productionRun?.status).toBe('completed')
  expect(a.productionRun?.id).toBe(b.productionRun?.id)
  expect((await submit()).messages.filter(m=>!!m.docxDeliverable)).toHaveLength(1)
})

it('requires a bound and authorized destination for multi-book requests', () => {
  const {engine,create}=fixture()
  const [a,b,c]=['甲','乙','丙'].map(create)
  const session=engine.createSession({initialProjectRoots:[a.rootPath,b.rootPath]})
  expect(session.activeProjectRoot).toBeUndefined()
  expect(()=>engine.selectProject(session.id,c.rootPath)).toThrow()
  expect(engine.selectProject(session.id,b.rootPath).activeProjectRoot).toBe(b.rootPath)
})

it('stops on a final review rejection and preserves the book including plan and tracking files in review-only mode', async () => {
  let reviewed=0
  const {start,engine}=fixture(p=>{
    if (p.member.role==='coordinator') return '<inknexus_dispatch>{"taskSummary":"只审第一章","needsWriter":true,"needsReview":true}</inknexus_dispatch>'
    if (p.member.role==='writer') return narrative('正式文本')
    return ++reviewed===1?pass:reject
  })
  const {root,id}=await start()
  const snapshot=()=>fs.readdirSync(root,{recursive:true,withFileTypes:true}).filter(e=>e.isFile()).map(e=>{
    const f=path.join(e.parentPath,e.name)
    return [f,fs.readFileSync(f).toString('base64')]
  })
  const before=snapshot()
  const {session}=await engine.runCoordinatorTurn({sessionId:id,userMessage:'只审第一章，不得改稿。'})
  expect(session.productionRun?.status).toBe('awaiting_user')
  expect(reviewed).toBe(2)
  expect(snapshot()).toEqual(before)
})

it('pauses at the saved batch call limit and resumes review without generating the chapter again', async () => {
  const calls: string[] = []
  const {start,engine,store} = fixture(p => {
    calls.push(p.member.role)
    return p.member.role === 'writer' ? narrative('上限测试') : pass
  })
  store.saveConfig({productionCallLimit:1})
  const {id,done} = await start()
  expect(done.productionRun?.status).toBe('paused')
  expect(done.productionRun?.usage?.calls).toBe(1)
  expect(calls).toEqual(['writer'])
  store.saveConfig({productionCallLimit:3})
  const next = await engine.resumePausedWorkflow({sessionId:id,action:'resume'})
  expect(next.productionRun?.status).toBe('completed')
  expect(next.productionRun?.usage?.calls).toBe(2)
  expect(calls).toHaveLength(2)
  expect(calls[1]).not.toBe('writer')
})

it('keeps two three-chapter deliveries separate across a restart with identical chapter filenames', async () => {
  const {engine,start,store,restart} = fixture(p => {
    if (p.member.role === 'coordinator') return plan.replace('三更雨', '四更雪')
    const a = p.projectRoot!.includes('三更雨')
    if (p.member.role === 'writer') return narrative((a ? '甲书' : '乙书') + p.member.roundCount)
    if (a && p.member.roundCount === 1) engine.stopAllSessionWork(p.sessionId)
    return pass
  })
  store.saveConfig({maxSwarmConcurrency:2})
  const [a,b] = await Promise.all([start(batch),start(batch)])
  expect(a.done.productionRun?.status).toBe('paused')
  expect(b.done.productionRun?.status).toBe('completed')
  const originals = [read(a.root,first),read(b.root,first)]
  const next = restart(async p => p.member.role === 'writer' ? narrative('甲书2') : pass)
  const done = await next.resumePausedWorkflow({sessionId:a.id,action:'resume'})
  expect(done.productionRun?.status).toBe('completed')
  expect([read(a.root,first),read(b.root,first)]).toEqual(originals)
  for (const [result,root,own,other] of [[done,a.root,'甲书','乙书'],[b.done,b.root,'乙书','甲书']] as const) {
    const doc = result.messages.at(-1)?.docxDeliverable
    expect(doc?.chapterCount).toBe(3)
    const xml = await (await JSZip.loadAsync(fs.readFileSync(doc!.filePath))).file('word/document.xml')!.async('string')
    expect(xml).not.toContain(other)
    for (const [i,rel] of [first,second,third].entries()) {
      expect(xml).toContain(own+i)
      expect(read(root,rel)).toContain(own+i)
      expect(read(root,rel)).not.toContain(other)
    }
  }
})
