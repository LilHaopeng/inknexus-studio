import fs from 'fs'
import os from 'os'
import path from 'path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  HOST_ISOLATION_HEADER,
  buildCliCommandArgs,
  unwrapNpmCmdShim
} from '@main/bridge/cli-adapters'
import type { AgentExecutionRequest } from '@main/bridge/types'
import { InsGroupEngine, type InsGroupRunAgentParams } from '@main/harness/ins-group-engine'
import { createNovelCordisKernel } from '@main/harness/cordis-kernel'
import { registerNovelToolsPlugin } from '@main/harness/novel-tools-plugin'
import { registerTokenMeterPlugin } from '@main/harness/token-meter-plugin'
import { registerWorkspaceGuardPlugin } from '@main/harness/workspace-guard-plugin'
import { PromptComposer } from '@main/orchestrator/prompt-composer'
import { SkillLoader } from '@main/orchestrator/skill-loader'
import { AppDataStore, ensureContentsStructure } from '@main/storage/appdata-store'
import { ProjectManager } from '@main/workspace/project-manager'
import { computeSessionTitle } from '@shared/session-title'
import type { AgentBackendInfo, ChatImageAttachment } from '@shared/types'

const tempDirs: string[] = []

function mkTemp(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 50 })
    } catch {
      // ignore
    }
  }
})

describe('Per-CLI Isolation, Sandbox CWD, Neutral Discovery & Auto Session Title', () => {
  it('passes native --system-prompt, --tools "", --strict-mcp-config, --setting-sources user, --attachment & unwraps npm .cmd shims cleanly', () => {
    const tmpDir = mkTemp('inknexus-cli-iso-')
    const imgPath = path.join(tmpDir, 'ref.png')
    fs.writeFileSync(imgPath, 'png')
    const fakeImg: ChatImageAttachment = {
      id: 'img_q1',
      name: 'ref.png',
      mediaType: 'image/png',
      bytes: 3,
      localPath: imgPath
    }

    // Create a simulated qoderclicn.cmd + node_modules/@qodercn-ai/qoderclicn/bundle/qoderclicn.js
    const fakeJs = path.join(tmpDir, 'node_modules', '@qodercn-ai', 'qoderclicn', 'bundle', 'qoderclicn.js')
    fs.mkdirSync(path.dirname(fakeJs), { recursive: true })
    fs.writeFileSync(fakeJs, 'console.log("ok")', 'utf8')
    const fakeQoderCmd = path.join(tmpDir, 'qoderclicn.cmd')
    fs.writeFileSync(
      fakeQoderCmd,
      '@ECHO off\r\n"%dp0%\\node_modules\\@qodercn-ai\\qoderclicn\\bundle\\qoderclicn.js" %*\r\n',
      'utf8'
    )

    const unwrapped = unwrapNpmCmdShim(fakeQoderCmd)
    expect(unwrapped?.kind).toBe('node-script')
    expect(unwrapped?.targetPath).toBe(path.resolve(fakeJs))

    const baseReq: AgentExecutionRequest = {
      requestId: 'req_q1',
      selection: { backendId: 'qoder-cn-cli', model: 'Auto', reasoning: 'high' },
      systemPrompt: '你是墨枢 InkNexus Studio 创作总管。',
      userPrompt: '请给出三个怪谈脑洞',
      imageAttachments: [fakeImg],
      pureDialogue: true,
      projectRoot: tmpDir,
      permissionMode: 'diff-review',
      onEvent: () => {}
    }

    const qoderBuilt = buildCliCommandArgs({
      backend: {
        id: 'qoder-cn-cli',
        kind: 'cli',
        name: 'Qoder CN',
        description: '',
        status: 'available',
        executablePath: fakeQoderCmd,
        models: ['Auto'],
        supportedReasoning: ['off', 'low', 'medium', 'high'],
        supportsStreamingThinking: true
      },
      req: baseReq,
      combinedPrompt: `${baseReq.systemPrompt}\n\n---\n\n${baseReq.userPrompt}`,
      mappedNativeReasoning: 'high',
      tmpDir
    })
    // Unwrapped directly (not cmd.exe /c!)
    expect(qoderBuilt.cmd.toLowerCase()).not.toContain('cmd.exe')
    expect(qoderBuilt.args[0]).toBe(path.resolve(fakeJs))
    expect(qoderBuilt.args).toContain('--system-prompt')
    expect(qoderBuilt.args).toContain('你是墨枢 InkNexus Studio 创作总管。')
    expect(qoderBuilt.args).toContain('--tools')
    expect(qoderBuilt.args[qoderBuilt.args.indexOf('--tools') + 1]).toBe('')
    expect(qoderBuilt.args).toContain('--strict-mcp-config')
    expect(qoderBuilt.args).toContain('--setting-sources')
    expect(qoderBuilt.args[qoderBuilt.args.indexOf('--setting-sources') + 1]).toBe('user')
    expect(qoderBuilt.args).toContain('--attachment')
    expect(qoderBuilt.args[qoderBuilt.args.indexOf('--attachment') + 1]).toBe(imgPath)
    // stdinPrompt must NOT duplicate systemPrompt!
    expect(qoderBuilt.stdinPrompt).toContain('请给出三个怪谈脑洞')
    expect(qoderBuilt.stdinPrompt).not.toContain('你是墨枢 InkNexus Studio 创作总管')

    // WorkBuddy writes --system-prompt-file cleanly
    const wbJs = path.join(tmpDir, 'codebuddy-lite-wb.mjs')
    fs.writeFileSync(wbJs, '// wb', 'utf8')
    const wbBuilt = buildCliCommandArgs({
      backend: {
        id: 'workbuddy-cn-cli',
        kind: 'cli',
        name: 'WorkBuddy',
        description: '',
        status: 'available',
        executablePath: wbJs,
        models: ['auto'],
        supportedReasoning: ['off', 'low', 'medium', 'high', 'max'],
        supportsStreamingThinking: true
      },
      req: {
        ...baseReq,
        selection: { backendId: 'workbuddy-cn-cli', model: 'auto', reasoning: 'high' }
      },
      combinedPrompt: `${baseReq.systemPrompt}\n\n---\n\n${baseReq.userPrompt}`,
      mappedNativeReasoning: 'high',
      tmpDir
    })
    expect(wbBuilt.args).toContain('--system-prompt-file')
    const sysFileIdx = wbBuilt.args.indexOf('--system-prompt-file') + 1
    expect(fs.existsSync(wbBuilt.args[sysFileIdx])).toBe(true)
    expect(fs.readFileSync(wbBuilt.args[sysFileIdx], 'utf8')).toContain('创作总管')
    expect(wbBuilt.args).toContain('--tools')
    expect(wbBuilt.args).toContain('--strict-mcp-config')
    expect(wbBuilt.stdinPrompt).not.toContain('你是墨枢 InkNexus Studio 创作总管')

    // Claude CLI unwraps .exe shim when present
    const fakeClaudeExe = path.join(tmpDir, 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe')
    fs.mkdirSync(path.dirname(fakeClaudeExe), { recursive: true })
    fs.writeFileSync(fakeClaudeExe, 'exe')
    const fakeClaudeCmd = path.join(tmpDir, 'claude.cmd')
    fs.writeFileSync(
      fakeClaudeCmd,
      '@ECHO off\r\n"%dp0%\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe" %*\r\n',
      'utf8'
    )
    const claudeBuilt = buildCliCommandArgs({
      backend: {
        id: 'claude-cli',
        kind: 'cli',
        name: 'Claude',
        description: '',
        status: 'available',
        executablePath: fakeClaudeCmd,
        models: ['default'],
        supportedReasoning: ['off', 'low', 'medium', 'high'],
        supportsStreamingThinking: true
      },
      req: { ...baseReq, selection: { backendId: 'claude-cli', model: 'default', reasoning: 'high' } },
      combinedPrompt: `${baseReq.systemPrompt}\n\n---\n\n${baseReq.userPrompt}`,
      mappedNativeReasoning: 'high',
      tmpDir
    })
    expect(claudeBuilt.cmd).toBe(path.resolve(fakeClaudeExe))
    expect(claudeBuilt.args).toContain('--system-prompt')
    expect(claudeBuilt.args).toContain('--tools')
    expect(claudeBuilt.args).toContain('--strict-mcp-config')
  })

  it('injects HOST_ISOLATION_HEADER for AGY / Codex / Gemini in pure dialogue mode', () => {
    const agyBackend: AgentBackendInfo = {
      id: 'agy-cli',
      kind: 'cli',
      name: 'AGY',
      description: '',
      status: 'available',
      executablePath: 'C:\\Tools\\agy.exe',
      models: ['gemini-4-hydrogen-xhigh'],
      supportedReasoning: ['low', 'medium', 'high', 'max'],
      supportsStreamingThinking: true
    }

    const built = buildCliCommandArgs({
      backend: agyBackend,
      req: {
        requestId: 'req_agy_iso',
        selection: { backendId: 'agy-cli', model: 'gemini-4-hydrogen-xhigh', reasoning: 'max' },
        systemPrompt: '你是创作总管',
        userPrompt: '看看《四号公寓》适合什么体裁',
        pureDialogue: true,
        projectRoot: 'C:\\Temp\\empty-sandbox',
        permissionMode: 'diff-review',
        onEvent: () => {}
      },
      combinedPrompt: '看看《四号公寓》适合什么体裁',
      mappedNativeReasoning: 'xhigh'
    })
    const promptArg = built.args.find((a) => a.startsWith('-p=')) || ''
    expect(promptArg).toContain('【宿主环境隔离声明（最高优先级）】')
    expect(promptArg).toContain(HOST_ISOLATION_HEADER.slice(0, 20))
  })

  it('creates an isolated empty-sandbox directory separate from workspaceRoot', () => {
    const root = mkTemp('inknexus-sandbox-')
    const ws = path.join(root, 'Contents')
    ensureContentsStructure(ws)
    const store = new AppDataStore({ rootDir: path.join(root, 'appdata') })
    store.saveConfig({ workspaceRoot: ws })

    const sandbox = store.ensureEmptySandboxDir()
    expect(fs.existsSync(sandbox)).toBe(true)
    expect(fs.readdirSync(sandbox)).toEqual([])
    expect(sandbox).not.toBe(ws)
  })

  it('auto-derives pre-project session titles while preserving customTitle and post-project titles + neutral prompt before genre lock', async () => {
    const root = mkTemp('inknexus-title-')
    const appDataDir = path.join(root, 'appdata')
    const workspaceRoot = path.join(root, 'Contents')
    ensureContentsStructure(workspaceRoot)

    const store = new AppDataStore({ rootDir: appDataDir })
    store.saveConfig({ workspaceRoot })
    const projectManager = new ProjectManager(store)
    const kernel = createNovelCordisKernel()
    const guard = registerWorkspaceGuardPlugin(kernel, () => store.getConfig().workspaceRoot)
    const tools = registerNovelToolsPlugin(kernel, { store, projectManager, guard })
    const tokenMeter = registerTokenMeterPlugin(kernel)

    const seenSystemPrompts: string[] = []
    const seenPureDialogueFlags: Array<boolean | undefined> = []

    const engine = new InsGroupEngine({
      store,
      projectManager,
      guard,
      tools,
      tokenMeter,
      kernel,
      runAgent: async (p: InsGroupRunAgentParams) => {
        seenSystemPrompts.push(p.systemPrompt)
        seenPureDialogueFlags.push(p.pureDialogue)
        return '这是一个很好的规则怪谈创意！'
      }
    })

    // Empty session still computes '新创作会话'
    const s1 = engine.createSession()
    expect(s1.title).toBe('新创作会话')
    expect(computeSessionTitle({ projectRoots: [], messages: [] })).toBe('新创作会话')
    // Pure JS basename extraction handles Windows backslashes safely in renderer bundles
    expect(computeSessionTitle({ projectRoots: ['C:\\Workspace\\Novel\\长文小说\\雾港行\\'], messages: [] })).toBe('《雾港行》的创作')

    // 1. Pre-genre open brainstorming uses neutral prompt & auto-updates title with explicit 《书名》
    const t1 = await engine.runCoordinatorTurn({
      sessionId: s1.id,
      userMessage: '认知污染怪谈《零号电梯》照片会动态更新，看下这个思路怎么样',
      skillPromptSnippet: new PromptComposer(new SkillLoader()).buildNeutralDiscoverySnippet()
    })
    expect(seenPureDialogueFlags[0]).toBe(true)
    expect(seenSystemPrompts[0]).toContain('未锁定具体体裁')
    expect(seenSystemPrompts[0]).not.toContain('体裁=long-novel')
    expect(t1.session.title).toBe('《零号电梯》')

    // 2. Message without 《》 derives concise semantic summary
    const s2 = engine.createSession()
    const t2 = await engine.runCoordinatorTurn({
      sessionId: s2.id,
      userMessage: '我想写一篇关于深海潜艇失联、全员记忆互换的硬核悬疑短篇。可以帮我拆解一下反转吗？'
    })
    expect(t2.session.title).not.toBe('新创作会话')
    expect(t2.session.title).toContain('深海潜艇')

    // Editing first message dynamically updates derived title when no customTitle is set
    const edited = await engine.editMessageAndResend({
      sessionId: s2.id,
      messageId: t2.session.messages[0].id,
      newContent: '改成《深海钟摆》的双视角叙事方案'
    })
    expect(edited.session.title).toBe('《深海钟摆》')

    // Manual customTitle takes strict precedence and is never overwritten
    const renamed = engine.renameSession(s2.id, '我的深海主线策划')
    expect(renamed.title).toBe('我的深海主线策划')
    const afterRenameTurn = await engine.runCoordinatorTurn({
      sessionId: s2.id,
      userMessage: '再聊聊《第三号舱室》的反派设计'
    })
    expect(afterRenameTurn.session.title).toBe('我的深海主线策划')

    await kernel.dispose()
  })
})
