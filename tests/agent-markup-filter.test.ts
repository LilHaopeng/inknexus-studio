import { describe, expect, it } from 'vitest'
import {
  StreamingThinkingTagParser,
  extractThinkingTags,
  mergeHiddenAgentMetadata,
  parseAgentConfirmPlanBlock,
  splitHiddenAgentMetadata,
  stripAgentMarkupForDisplay,
  stripAgentMarkupPreservingMarkdown
} from '../src/shared/agent-markup-filter'

describe('Agent markup filtering and lossless preservation', () => {
  it('splits L0/L1/Status headers cleanly and restores them on merge', () => {
    const raw = [
      '<!-- inknexus:meta -->',
      'ID：CH-001',
      '状态：locked',
      'L1：第一章重点铺垫江南权谋',
      '',
      '# 第001章 初入雾港',
      '',
      '雨丝敲打着雾港老宅的青瓦。'
    ].join('\n')

    const { hiddenHeader, cleanBody } = splitHiddenAgentMetadata(raw)
    expect(hiddenHeader).toContain('ID：CH-001')
    expect(hiddenHeader).toContain('状态：locked')
    expect(hiddenHeader).toContain('L1：第一章重点铺垫江南权谋')
    expect(cleanBody).not.toContain('ID：CH-001')
    expect(cleanBody).toContain('雨丝敲打着雾港老宅的青瓦。')

    const editedClean = '# 第001章 初入雾港\n\n夜雨骤急，灯影摇曳。'
    const merged = mergeHiddenAgentMetadata(hiddenHeader, editedClean)
    expect(merged).toContain('ID：CH-001')
    expect(merged).toContain('夜雨骤急，灯影摇曳。')
  })

  it('strips raw markdown symbols, verdict JSON blocks, and L0/Status tags for reports', () => {
    const rawReport = [
      '### 审查意见',
      '- 状态：REVISE',
      '- L0：核心主线稳定',
      '> **人物声口**：主角语气需再冷静三分。[Status]',
      '```json',
      '{"verdict":"PASS","issues":[]}',
      '```',
      'CH-001 ARC-002 伏笔已于第三段回收。'
    ].join('\n')

    const display = stripAgentMarkupForDisplay(rawReport)
    expect(display).not.toContain('###')
    expect(display).not.toContain('**')
    expect(display).not.toContain('状态：REVISE')
    expect(display).not.toContain('L0：')
    expect(display).not.toContain('"verdict"')
    expect(display).not.toContain('[Status]')
    expect(display).not.toContain('CH-001')
    expect(display).toContain('人物声口：主角语气需再冷静三分。')
    expect(display).toContain('伏笔已于第三段回收。')
  })

  it('parses <inknexus_confirm_plan> directives and strips both full and partial tags from chat display', () => {
    const withTag = [
      '好的，我们就按刚才聊定的方向立项：',
      '<inknexus_confirm_plan>{"title":"《夜航钟表店》","mode":"short-webnovel","subTemplate":"short-flash","targetWordCount":18000,"wordCountToleranceMode":"pm-10","writingStyle":"cold-sketch","reviewMode":"single","summary":"钟表匠在午夜回溯旧表记忆的反杀短篇"}</inknexus_confirm_plan>'
    ].join('\n')

    const parsed = parseAgentConfirmPlanBlock(withTag)
    expect(parsed).toEqual({
      title: '夜航钟表店',
      mode: 'short-webnovel',
      subTemplate: 'short-flash',
      targetWordCount: 18000,
      wordCountToleranceMode: 'pm-10',
      writingStyle: 'cold-sketch',
      reviewMode: 'single',
      summary: '钟表匠在午夜回溯旧表记忆的反杀短篇'
    })

    const display = stripAgentMarkupForDisplay(withTag)
    expect(display).toContain('好的，我们就按刚才聊定的方向立项')
    expect(display).not.toContain('<inknexus_confirm_plan>')
    expect(display).not.toContain('夜航钟表店')

    const streamingPartial = '思考完毕，准备卡片中\n<inknexus_confirm_plan>{"title":"未闭合'
    const partialDisplay = stripAgentMarkupForDisplay(streamingPartial)
    expect(partialDisplay).toBe('思考完毕，准备卡片中')

    const streamingTagPrefix = '准备好了。\n<inknexus_confirm'
    expect(stripAgentMarkupForDisplay(streamingTagPrefix)).toBe('准备好了。')
  })

  it('stripAgentMarkupPreservingMarkdown strips control tags & metadata while preserving Markdown', () => {
    const raw = [
      '### 《雾港行》立项策划',
      '',
      '- 状态：REVISE',
      '- L0：主线锁定',
      '',
      '已为您拆解核心卖点，建议以 **潮汐秘契反转** 作为黄金开篇钩子：',
      '',
      '1. **首章立威**：码头商会对峙 [Status]',
      '2. **权限说明**：确认后自动建项',
      '',
      '> 金句：真相比诡异本身更冷。',
      '',
      '---',
      '',
      '<inknexus_confirm_plan>{"title":"雾港行"}</inknexus_confirm_plan>'
    ].join('\n')

    const preserved = stripAgentMarkupPreservingMarkdown(raw)
    expect(preserved).toContain('### 《雾港行》立项策划')
    expect(preserved).toContain('**潮汐秘契反转**')
    expect(preserved).toContain('1. **首章立威**：码头商会对峙')
    expect(preserved).toContain('> 金句：真相比诡异本身更冷。')
    expect(preserved).toContain('---')
    expect(preserved).not.toContain('状态：REVISE')
    expect(preserved).not.toContain('L0：')
    expect(preserved).not.toContain('[Status]')
    expect(preserved).not.toContain('<inknexus_confirm_plan>')
  })

  it('recovers malformed 4B-model confirm_plan tags (inline backticks, fenced blocks, unclosed XML, trailing commas) and strips them cleanly', () => {
    const backtickInline = [
      '正式启动立项搭建后，我会按确认方案推进：',
      '`inknexus_confirm_plan{"title":"情绪残片：霓虹修复师","mode":"drama-script","subTemplate":"drama-comic","targetWordCount":30000,"needsWorldArchitect":true,"needsOutlineArchitect":true,"stopAfterStage":"outline","reviewMode":"single","summary":"都市近未来AI漫剧"}`'
    ].join('\n\n')

    const parsedBacktick = parseAgentConfirmPlanBlock(backtickInline)
    expect(parsedBacktick).toMatchObject({
      title: '情绪残片：霓虹修复师',
      mode: 'drama-script',
      subTemplate: 'drama-comic',
      targetWordCount: 30000,
      needsWorldArchitect: true,
      needsOutlineArchitect: true,
      stopAfterStage: 'outline',
      reviewMode: 'single'
    })
    const cleanedBacktick = stripAgentMarkupPreservingMarkdown(backtickInline)
    expect(cleanedBacktick).toBe('正式启动立项搭建后，我会按确认方案推进：')

    const unclosedAndTrailingComma = [
      '方案已对齐。',
      '<inknexus_confirm_plan>{"title":"雾港奇案","mode":"short-webnovel","targetWordCount":15000,}'
    ].join('\n')
    expect(parseAgentConfirmPlanBlock(unclosedAndTrailingComma)).toMatchObject({
      title: '雾港奇案',
      mode: 'short-webnovel',
      targetWordCount: 15000
    })
    expect(stripAgentMarkupForDisplay(unclosedAndTrailingComma)).toBe('方案已对齐。')

    const fencedBlock = [
      '请核对立项卡：',
      '```inknexus_confirm_plan',
      '{"title":"星海拾荒者","mode":"long-novel","reviewMode":"advanced"}',
      '```'
    ].join('\n')
    expect(parseAgentConfirmPlanBlock(fencedBlock)).toMatchObject({
      title: '星海拾荒者',
      mode: 'long-novel',
      reviewMode: 'advanced'
    })
    expect(stripAgentMarkupPreservingMarkdown(fencedBlock)).toBe('请核对立项卡：')
  })

  it('strips leaked bare crew-action JSON emitted by small models without XML wrapper tags', () => {
    const leaked = [
      '已收到监察哨的故障通报，正在等待进一步处理。',
      '{"action":"replace_model","targetRole":"world-architect","reason":"触发 thinking-overflow 熔断，已切换模型继续"}',
      ''
    ].join('\n')

    expect(stripAgentMarkupPreservingMarkdown(leaked)).toBe(
      '已收到监察哨的故障通报，正在等待进一步处理。'
    )
    expect(stripAgentMarkupForDisplay(leaked)).toBe(
      '已收到监察哨的故障通报，正在等待进一步处理。'
    )
  })

  it('isolates <think>, <thinking>, and <thought> across chunk boundaries without breaking comparisons', () => {
    const parser = new StreamingThinkingTagParser()
    const chunks = [
      '<th',
      'ink>先拆解悬念切入点',
      '与人设反差</th',
      'ink>\n\n',
      '<THINKING>复核1.5万字反转节奏</thinking>',
      '\n\n',
      '正文开始：当 x <',
      ' 5 && y > 3 时，铃声响了。'
    ]
    let outText = ''
    let outThinking = ''
    for (const chunk of chunks) {
      for (const part of parser.push(chunk)) {
        if (part.kind === 'thinking') outThinking += part.delta
        else outText += part.delta
      }
    }
    for (const part of parser.flush()) {
      if (part.kind === 'thinking') outThinking += part.delta
      else outText += part.delta
    }

    expect(outThinking).toBe('先拆解悬念切入点与人设反差复核1.5万字反转节奏')
    expect(outText).toBe('正文开始：当 x < 5 && y > 3 时，铃声响了。')

    expect(extractThinkingTags('<thought>隐藏思考</thought>\n第一行\n<think>未闭合思考')).toEqual({
      thinking: '隐藏思考未闭合思考',
      text: '第一行\n'
    })
    expect(extractThinkingTags('<THINK>大写思考</THINK>\n\n最终回复')).toEqual({
      thinking: '大写思考',
      text: '最终回复'
    })
  })

  it('strips closed, unclosed, and partial <think> streaming prefixes in UI markup filters', () => {
    const raw = '<think>内部推理过程\n不应对外显示</think>\n\n先给你五个方向。'
    expect(stripAgentMarkupPreservingMarkdown(raw)).toBe('先给你五个方向。')
    expect(stripAgentMarkupForDisplay(raw)).toBe('先给你五个方向。')

    expect(stripAgentMarkupPreservingMarkdown('<thinking>仍在流式思考中')).toBe('')
    expect(stripAgentMarkupPreservingMarkdown('正文段落\n<th')).toBe('正文段落')
  })
})
