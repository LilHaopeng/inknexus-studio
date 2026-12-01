import { stripAgentMarkupForDisplay } from '@shared/agent-markup-filter'
import type { ReasoningLevel, SwarmMemberRole } from '@shared/types'

export const DEFAULT_AUTO_COMPACT_THRESHOLD = 0.8
export const DEFAULT_KEEP_RECENT_COORDINATOR_MESSAGES = 4
export const DEFAULT_KEEP_RECENT_MEMBER_ENTRIES = 4

export interface ParsedCompactCommand {
  targetRole?: SwarmMemberRole | 'all'
  focusInstructions?: string
}

const ROLE_MENTION_ALIASES: Array<{ re: RegExp; role: SwarmMemberRole | 'all' }> = [
  { re: /^@(?:all|全体|全部|全员)(?:\s+([\s\S]*))?$/i, role: 'all' },
  { re: /^@(?:coordinator|总管)(?:\s+([\s\S]*))?$/i, role: 'coordinator' },
  { re: /^@(?:world-architect|世界观工程师|世界观)(?:\s+([\s\S]*))?$/i, role: 'world-architect' },
  { re: /^@(?:outline-architect|大纲工程师|大纲)(?:\s+([\s\S]*))?$/i, role: 'outline-architect' },
  { re: /^@(?:writer|作者)(?:\s+([\s\S]*))?$/i, role: 'writer' },
  { re: /^@(?:reviewer1|审查1|一审)(?:\s+([\s\S]*))?$/i, role: 'reviewer1' },
  { re: /^@(?:reviewer2|审查2|二审|终审)(?:\s+([\s\S]*))?$/i, role: 'reviewer2' }
]

/**
 * Parses `/compact [@target] [focus instructions]` from user input.
 * Returns `null` when the text is not a `/compact` command.
 */
export function parseCompactSlashCommand(rawText: string): ParsedCompactCommand | null {
  const trimmed = (rawText || '').trim()
  const match = trimmed.match(/^\/compact(?:\s+([\s\S]*))?$/i)
  if (!match) return null

  const rest = (match[1] ?? '').trim()
  if (!rest) return {}

  for (const entry of ROLE_MENTION_ALIASES) {
    const m = rest.match(entry.re)
    if (m) {
      const focus = (m[1] ?? '').trim()
      return {
        targetRole: entry.role,
        ...(focus ? { focusInstructions: focus } : {})
      }
    }
  }

  return { focusInstructions: rest }
}

/**
 * Phase-1 DSH/Codex micro-prune: strips hidden control tags and collapses oversized
 * repeated disk context dumps before summarizing or re-injecting older turns.
 */
export function microPruneTurnContent(content: string, maxChars = 1600): string {
  let cleaned = stripAgentMarkupForDisplay(content || '').trim()
  if (!cleaned) return ''

  // Collapse large injected disk snapshots so they aren't re-expanded inside transcripts
  cleaned = cleaned.replace(
    /【(?:当前项目磁盘 \.md 文件实存内容|项目磁盘实存 \.md 文件[^】]*|参考磁盘文件[^】]*|世界观设定（已落盘[^）]*）|大纲骨架（已落盘[^）]*）)】[\s\S]{450,}?(?=\n【|$)/g,
    (block) => {
      const firstLine = block.split(/\r?\n/)[0]?.trim() || '【磁盘参考资料】'
      return `${firstLine}\n[已省略磁盘原文引用，需要时可从项目磁盘读取最新 .md]`
    }
  )

  if (cleaned.length <= maxChars) return cleaned
  const headChars = Math.max(200, Math.round(maxChars * 0.72))
  const tailChars = Math.max(120, maxChars - headChars - 24)
  return `${cleaned.slice(0, headChars).trim()}\n…（已精简中间 ${cleaned.length - headChars - tailChars} 字）…\n${cleaned.slice(-tailChars).trim()}`
}

export function shouldAutoCompact(params: {
  projectedPromptTokens: number
  lastReportedRatio?: number
  contextWindowTokens: number
  threshold?: number
  compactableItemCount: number
}): boolean {
  if (params.compactableItemCount < 2) return false
  if (!Number.isFinite(params.contextWindowTokens) || params.contextWindowTokens <= 0) return false
  const threshold = params.threshold ?? DEFAULT_AUTO_COMPACT_THRESHOLD
  const projectedRatio = params.projectedPromptTokens / params.contextWindowTokens
  if (projectedRatio >= threshold) return true
  if (
    typeof params.lastReportedRatio === 'number' &&
    Number.isFinite(params.lastReportedRatio) &&
    params.lastReportedRatio >= threshold
  ) {
    return true
  }
  return false
}

export function computeDiskContextCharBudget(windowTokens: number, defaultMaxChars = 14000): number {
  if (!Number.isFinite(windowTokens) || windowTokens <= 0) return defaultMaxChars
  // Keep injected disk snapshot within ~28% of window budget (approx 1.25 CJK chars/token)
  const adaptiveMax = Math.max(1800, Math.round(windowTokens * 0.28 * 1.2))
  return Math.min(defaultMaxChars, adaptiveMax)
}

export function selectCompactionReasoning(supportedLevels: ReasoningLevel[]): ReasoningLevel {
  if (supportedLevels.includes('off')) return 'off'
  if (supportedLevels.includes('low')) return 'low'
  if (supportedLevels.includes('medium')) return 'medium'
  return supportedLevels[0] ?? 'off'
}

const ROLE_COMPACTION_SECTIONS: Record<SwarmMemberRole, string[]> = {
  coordinator: [
    '1. 核心立项共识、体裁规格与篇幅/章节约束',
    '2. 已拍板的人物设定、命名、世界观规则与卖点锚点',
    '3. 作者明确偏好、修改意见与不可违背红线',
    '4. 已落盘工程文件路径与各阶段完成状态',
    '5. 当前待办事项与下一步交接方向'
  ],
  'world-architect': [
    '1. 已确立的核心世界观规则、力量/代价体系与边界限制',
    '2. 已定型的势力/阵营、关键场景与资产表条目（含准确命名）',
    '3. 审查退回或跨职能核对后达成的修订结论',
    '4. 尚未解决的规则冲突与待核查细节'
  ],
  'outline-architect': [
    '1. 全书主线弧线与总章节/单章体量分配方案',
    '2. 已拍板的分章/分集卡点、核心反转与伏笔埋线',
    '3. 与世界观规则的绑定点及审查返修结论',
    '4. 当前大纲推进进度与待拆解章节断点'
  ],
  writer: [
    '1. 当前锁定的叙事文风、视角声口与禁止写法',
    '2. 已写章节的核心事件、人物位置/状态与收尾衔接镜头',
    '3. 不可吃书的世界观硬规则、道具与未回收伏笔清单',
    '4. 审查意见/批注修订项及当前待写章节目标'
  ],
  reviewer1: [
    '1. 历轮一审/单独审查的核心结论（PASS / REVISE）与关键问题清单',
    '2. 已确认修复并关闭的漏洞条目',
    '3. 仍需在后续轮次重点复核的高风险点（吃书/职责越界/节奏）'
  ],
  reviewer2: [
    '1. 历轮终审评估的节奏、感染力与文字质感结论',
    '2. 已完成的精修条目与声口校准要求',
    '3. 后续交付仍需把关的核心体验指标'
  ]
}

export function buildRoleCompactionPrompts(params: {
  role: SwarmMemberRole
  displayName: string
  previousSummary?: string
  turnsText: string
  projectTitle?: string
  focusInstructions?: string
}): { systemPrompt: string; userPrompt: string } {
  const sections = ROLE_COMPACTION_SECTIONS[params.role] ?? ROLE_COMPACTION_SECTIONS.coordinator
  const systemPrompt = [
    `你是墨枢 InkNexus Studio 的上下文压缩整理专家，正在为「${params.displayName}（${params.role}）」生成交接记忆摘要（Handoff Summary）。`,
    '你的任务是参照长对话压缩规范，将较早对话与已有摘要浓缩为一份高密度、可无损续接工作的新摘要：',
    '- **严格保留关键事实**：准确保留书名、角色姓名、专属名词、字数/章节指标、文件相对路径（如 `规划/worldplan.md`）、审稿结论（PASS/REVISE）及作者红线；',
    '- **去除过程废话**：剔除寒暄、重复试探、大段被后续推翻的初稿文本与冗余格式；',
    '- **增量合并**：若提供了此前已压缩的旧摘要，请将其中仍然有效的信息与本批新增对话自然融合去重；',
    '- 输出纯中文 Markdown 要点，控制篇幅精炼清晰，严禁调用任何工具，也不要伪造未发生过的内容。'
  ].join('\n')

  const userParts = [
    params.projectTitle ? `当前作品：《${params.projectTitle}》` : '',
    `目标角色：${params.displayName} (${params.role})`,
    `请按以下要点结构归纳关键记忆：\n${sections.join('\n')}`,
    params.focusInstructions?.trim()
      ? `【作者指定必须重点保留的内容】\n${params.focusInstructions.trim()}`
      : '',
    params.previousSummary?.trim()
      ? `【此前已压缩的旧记忆摘要（需与下方新滑出对话融合）】\n${params.previousSummary.trim()}`
      : '',
    `【本次需要压缩归档的较早对话记录】\n${params.turnsText}`
  ]
    .filter(Boolean)
    .join('\n\n')

  return { systemPrompt, userPrompt: userParts }
}

/**
 * Deterministic extractive fallback when an LLM compaction request fails or returns empty text.
 */
export function buildDeterministicCompactionSummary(params: {
  role: SwarmMemberRole
  displayName: string
  previousSummary?: string
  items: Array<{ label: string; content: string }>
  focusInstructions?: string
  maxChars?: number
}): string {
  const maxChars = params.maxChars ?? 2200
  const lines: string[] = []
  lines.push(`### 「${params.displayName}」会话记忆交接摘要`)
  if (params.focusInstructions?.trim()) {
    lines.push(`- **保留重点**：${params.focusInstructions.trim()}`)
  }
  if (params.previousSummary?.trim()) {
    lines.push('#### 前序压缩记忆')
    lines.push(params.previousSummary.trim().slice(0, Math.round(maxChars * 0.45)))
  }
  if (params.items.length > 0) {
    lines.push('#### 归档关键轮次要点')
    const budgetPerItem = Math.max(90, Math.floor((maxChars * 0.5) / Math.max(1, params.items.length)))
    for (const item of params.items) {
      const snippet = microPruneTurnContent(item.content, budgetPerItem)
        .replace(/\s+/g, ' ')
        .trim()
      if (snippet) {
        lines.push(`- **${item.label}**：${snippet}`)
      }
    }
  }
  return lines.join('\n').slice(0, maxChars)
}
