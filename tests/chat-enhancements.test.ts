import fs from 'fs'
import os from 'os'
import path from 'path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  buildCliCommandArgs,
  extractEventPayloadFromJson
} from '@main/bridge/cli-adapters'
import type { AgentExecutionRequest } from '@main/bridge/types'
import { InsGroupEngine, type InsGroupRunAgentParams } from '@main/harness/ins-group-engine'
import { createNovelCordisKernel } from '@main/harness/cordis-kernel'
import { registerNovelToolsPlugin } from '@main/harness/novel-tools-plugin'
import { registerTokenMeterPlugin } from '@main/harness/token-meter-plugin'
import { registerWorkspaceGuardPlugin } from '@main/harness/workspace-guard-plugin'
import { AppDataStore, ensureContentsStructure } from '@main/storage/appdata-store'
import { ProjectManager } from '@main/workspace/project-manager'
import type { AgentBackendInfo, ChatImageAttachment } from '@shared/types'

const tempDirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function createEngineFixture(
  runAgent: (params: InsGroupRunAgentParams) => Promise<string>
) {
  const base = makeTempDir('inknexus-chat-enh-')
  const appDataDir = path.join(base, 'appdata')
  const workspaceRoot = path.join(base, 'Contents')
  ensureContentsStructure(workspaceRoot)

  const store = new AppDataStore({ rootDir: appDataDir })
  store.saveConfig({ workspaceRoot })
  const projectManager = new ProjectManager(store)
  const kernel = createNovelCordisKernel()
  const guard = registerWorkspaceGuardPlugin(kernel, () => store.getConfig().workspaceRoot)
  const tools = registerNovelToolsPlugin(kernel, { store, projectManager, guard })
  const tokenMeter = registerTokenMeterPlugin(kernel)

  const engine = new InsGroupEngine({
    store,
    projectManager,
    guard,
    tools,
    tokenMeter,
    kernel,
    runAgent
  })

  return { base, workspaceRoot, store, kernel, engine }
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

// Minimal 1x1 transparent PNG bytes
const TINY_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='

describe('Chat Enhancements, Empty-Reply Fixes & Image Attachments', () => {
  it('omits --mode plan and conflicting --effort on suffixed AGY models, passes --disable-slash-commands, and forwards images', () => {
    const agyBackend: AgentBackendInfo = {
      id: 'agy-cli',
      kind: 'acp',
      name: 'AGY',
      description: '',
      status: 'available',
      executablePath: 'C:\\Tools\\agy.exe',
      models: ['gemini-4-hydrogen-high', 'gemini-4-hydrogen-xhigh', 'custom-no-suffix'],
      supportedReasoning: ['low', 'medium', 'high', 'max'],
      supportsStreamingThinking: true
    }

    const fakeImg: ChatImageAttachment = {
      id: 'img_1',
      name: 'scene.png',
      mediaType: 'image/png',
      bytes: 68,
      width: 640,
      height: 360,
      localPath: 'C:\\Temp\\scene.png'
    }

    const baseReq: AgentExecutionRequest = {
      requestId: 'req_agy_1',
      selection: { backendId: 'agy-cli', model: 'gemini-4-hydrogen-high', reasoning: 'max' },
      systemPrompt: 'Sys',
      userPrompt: 'Hello',
      imageAttachments: [fakeImg],
      projectRoot: 'C:\\Temp',
      permissionMode: 'diff-review',
      onEvent: () => {}
    }

    const suffixed = buildCliCommandArgs({
      backend: agyBackend,
      req: baseReq,
      combinedPrompt: '测试提示',
      mappedNativeReasoning: 'xhigh'
    })
    expect(suffixed.effectiveModel).toBe('gemini-4-hydrogen-xhigh')
    expect(suffixed.args).toContain('--disable-slash-commands')
    expect(suffixed.args).not.toContain('plan')
    expect(suffixed.args).not.toContain('--effort')
    expect(suffixed.args.some((a) => a.includes('C:\\Temp\\scene.png'))).toBe(true)

    const unsuffixed = buildCliCommandArgs({
      backend: agyBackend,
      req: {
        ...baseReq,
        selection: { backendId: 'agy-cli', model: 'custom-no-suffix', reasoning: 'max' },
        permissionMode: 'auto-write'
      },
      combinedPrompt: '测试提示',
      mappedNativeReasoning: 'xhigh'
    })
    expect(unsuffixed.args).toContain('--effort')
    expect(unsuffixed.args).toContain('xhigh')
    expect(unsuffixed.args).toContain('--mode')
    expect(unsuffixed.args).toContain('accept-edits')

    const codexBackend: AgentBackendInfo = {
      id: 'codex-cli',
      kind: 'cli',
      name: 'Codex CLI',
      description: '',
      status: 'available',
      executablePath: 'C:\\Tools\\codex.cmd',
      models: ['gpt-5-codex'],
      supportedReasoning: ['low', 'medium', 'high', 'max'],
      supportsStreamingThinking: true
    }
    const codexBuilt = buildCliCommandArgs({
      backend: codexBackend,
      req: {
        ...baseReq,
        selection: { backendId: 'codex-cli', model: 'gpt-5-codex', reasoning: 'high' }
      },
      combinedPrompt: 'Look at this image',
      mappedNativeReasoning: 'high'
    })
    expect(codexBuilt.args).toContain('-i')
    expect(codexBuilt.args).toContain('C:\\Temp\\scene.png')
  })

  it('extracts AGY step_type="tool" and non-SUCCESS result errors cleanly', () => {
    const toolEv = extractEventPayloadFromJson({
      event: 'step_update',
      step_update: {
        conversation_id: 'conv_xyz',
        step_type: 'tool',
        tool_name: 'view_file',
        tool_info: { parameters: { Path: 'C:\\demo.md' } }
      }
    })
    expect(toolEv.toolName).toBe('view_file')
    expect(toolEv.toolArgs).toBe('C:\\demo.md')

    const failedResult = extractEventPayloadFromJson({
      event: 'result',
      result: {
        conversation_id: 'conv_xyz',
        status: 'ERROR',
        response: ''
      }
    })
    expect(failedResult.error).toContain('ERROR')
  })

  it('persists image attachments durably under attachments/ and enforces path safety & MIME rules', () => {
    const dir = makeTempDir('inknexus-att-')
    const store = new AppDataStore({ rootDir: dir })

    const saved = store.saveImageAttachment({
      dataBase64: `data:image/png;base64,${TINY_PNG_BASE64}`,
      name: 'cover-sketch',
      width: 1,
      height: 1
    })
    expect(saved.mediaType).toBe('image/png')
    expect(saved.name).toBe('cover-sketch.png')
    expect(fs.existsSync(saved.localPath)).toBe(true)
    expect(saved.previewDataUrl).toContain('data:image/png;base64,')

    const full = store.readImageAttachmentDataUrl(saved.localPath)
    expect(full).toBe(`data:image/png;base64,${TINY_PNG_BASE64}`)

    // Reject path outside attachments/
    expect(store.readImageAttachmentDataUrl(path.join(dir, 'config.json'))).toBeNull()

    // Reject unsupported format
    expect(() =>
      store.saveImageAttachment({
        dataBase64: 'YWJj',
        mediaType: 'application/pdf' as never,
        name: 'bad.pdf'
      })
    ).toThrow()
  })

  it('guards against empty coordinator replies, preserves user message, and supports image + quote + edit + regenerate + fork', async () => {
    let replyMode: 'empty' | 'normal' = 'empty'
    let callCounter = 0
    const seenPrompts: Array<{ userPrompt: string; images?: ChatImageAttachment[] }> = []

    const { store, engine, kernel } = createEngineFixture(async ({ userPrompt, imageAttachments }) => {
      callCounter += 1
      seenPrompts.push({ userPrompt, images: imageAttachments })
      if (replyMode === 'empty') {
        return '   '
      }
      return `这是第 ${callCounter} 次生成的回复：已收到「${userPrompt.slice(-18)}」`
    })

    const img = store.saveImageAttachment({
      dataBase64: `data:image/png;base64,${TINY_PNG_BASE64}`,
      name: 'ref.png',
      width: 1,
      height: 1
    })

    const session = engine.createSession({ creationParams: { mode: 'short-webnovel' } })

    // 1. Empty reply MUST throw and MUST NOT persist an empty assistant bubble, while keeping user message intact
    await expect(
      engine.runCoordinatorTurn({
        sessionId: session.id,
        userMessage: '帮我分析这个脑洞',
        imageAttachments: [img]
      })
    ).rejects.toThrow(/未返回有效正文回复/)

    const afterFail = engine.getSession(session.id)!
    expect(afterFail.messages).toHaveLength(1)
    expect(afterFail.messages[0].role).toBe('user')
    expect(afterFail.messages[0].imageAttachments).toHaveLength(1)

    // 2. Regenerate directly from the trailing unanswered user message works & forwards images
    replyMode = 'normal'
    const regen1 = await engine.regenerateTurn({
      sessionId: session.id,
      messageId: afterFail.messages[0].id
    })
    expect(regen1.session.messages).toHaveLength(2)
    expect(regen1.assistantMessage.content).toContain('第 2 次生成的回复')
    expect(seenPrompts[1].images).toHaveLength(1)

    // 3. Turn 2 with a Quote reference persists msg.quote & injects quote into prompt
    const turn2 = await engine.runCoordinatorTurn({
      sessionId: session.id,
      userMessage: '按这个方向展开第一幕',
      quote: {
        messageId: regen1.assistantMessage.id,
        role: 'assistant',
        excerpt: '第 2 次生成的回复'
      }
    })
    expect(turn2.session.messages).toHaveLength(4)
    expect(turn2.session.messages[2].quote?.excerpt).toBe('第 2 次生成的回复')
    expect(seenPrompts[2].userPrompt).toContain('【引用总管之前回复】')

    // 4. Edit first user message -> replaces & truncates turns after it cleanly
    const firstUserId = turn2.session.messages[0].id
    const edited = await engine.editMessageAndResend({
      sessionId: session.id,
      messageId: firstUserId,
      newContent: '改写为冷硬悬疑风格'
    })
    expect(edited.session.messages).toHaveLength(2)
    expect(edited.session.messages[0].content).toBe('改写为冷硬悬疑风格')
    expect(edited.session.messages[0].editedAt).toBeTypeOf('number')
    expect(edited.assistantMessage.content).toContain('第 4 次生成的回复')

    // 5. Fork from a specific message creates a separate branched session truncated inclusively
    await engine.runCoordinatorTurn({
      sessionId: session.id,
      userMessage: '继续写第二幕'
    })
    const forked = engine.forkSessionFromMessage(session.id, edited.assistantMessage.id)
    expect(forked.id).not.toBe(session.id)
    expect(forked.title).toContain('(2)')
    expect(forked.messages).toHaveLength(2)
    expect(engine.getSession(session.id)!.messages).toHaveLength(4)

    await kernel.dispose()
  })
})
