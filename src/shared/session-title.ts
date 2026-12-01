import type { AgentSessionRecord, ChatMessage } from './types'

function extractBasename(filePath: string): string {
  const cleaned = (filePath || '').replace(/[\\/]+$/, '')
  if (!cleaned) return ''
  const sepIdx = Math.max(cleaned.lastIndexOf('/'), cleaned.lastIndexOf('\\'))
  return sepIdx >= 0 ? cleaned.slice(sepIdx + 1) : cleaned
}

const IGNORED_BOOK_TITLES = new Set([
  '用户使用声明',
  '投稿建书填表清单',
  '创作企划确认',
  '未分类作品'
])

function normalizeBookTitleCandidate(raw: string): string {
  return raw.replace(/[《》]/g, '').replace(/\s+/g, ' ').trim()
}

function isUsefulBookTitle(raw: string): boolean {
  const clean = normalizeBookTitleCandidate(raw)
  if (!clean || clean.length > 24) return false
  if (IGNORED_BOOK_TITLES.has(clean)) return false
  if (/^\d{2}_/.test(clean) || /\.(md|txt|docx|pdf|zip)$/i.test(clean)) return false
  return true
}

function summarizeUserMessage(raw: string): string {
  let text = (raw || '')
    .replace(/https?:\/\/\S+/gi, ' ')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/【[^】\r\n]{1,30}】/g, ' ')
    .replace(/\[[^\]\r\n]{1,24}\]/g, ' ')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/[*_`>#~]/g, '')
    .replace(/\s+/g, ' ')
    .trim()

  if (!text) return ''

  // Strip common conversational opener phrases so the core topic remains
  const stripped = text
    .replace(
      /^(?:请先|请帮我|麻烦帮我|帮我|请问|我想先|我想|打算|准备)(?:写一篇|写一本|开一本|构思一部|筹备一部|创作一部|写一个|聊聊|看下|看看|分析一下|梳理一下)?(?:适合长线连载的)?\s*/i,
      ''
    )
    .replace(/^(?:这个思路|这个点子|以下思路)(?:有什么好作品|怎么样|如何)?\s*/i, '')
    .trim()

  const target = stripped.length >= 4 ? stripped : text
  const firstClause = target.split(/[。！？!?\n；;]/)[0]?.trim() || target
  const cleaned = firstClause.replace(/^[，,：:\-—\s]+|[，,：:\-—\s]+$/g, '').trim()
  if (!cleaned) return ''
  if (cleaned.length <= 16) return cleaned
  return `${cleaned.slice(0, 15).trim()}…`
}

/**
 * Derives a concise, meaningful session title from chat messages when no project is bound yet.
 */
export function deriveSessionTitleFromMessages(messages?: ChatMessage[]): string | null {
  if (!messages || messages.length === 0) return null

  // 1. Latest suggested title from a Coordinator plan confirmation card
  for (let i = messages.length - 1; i >= 0; i--) {
    const candidate = messages[i]?.confirmCard?.suggestedTitle?.trim()
    if (candidate && isUsefulBookTitle(candidate)) {
      return `《${normalizeBookTitleCandidate(candidate)}》`
    }
  }

  // 2. Explicit 《书名》 in user messages first, then assistant replies
  const orderedForBookMatch = [
    ...messages.filter((m) => m.role === 'user'),
    ...messages.filter((m) => m.role === 'assistant')
  ]
  for (const m of orderedForBookMatch) {
    if (!m?.content) continue
    const matches = m.content.matchAll(/《([^《》\r\n]{1,26})》/g)
    for (const match of matches) {
      if (match[1] && isUsefulBookTitle(match[1])) {
        return `《${normalizeBookTitleCandidate(match[1])}》`
      }
    }
  }

  // 3. Semantic summary of the first non-empty user message
  const firstUser = messages.find((m) => m.role === 'user' && m.content.trim().length > 0)
  if (firstUser) {
    const summary = summarizeUserMessage(firstUser.content)
    if (summary) return summary
  }

  return null
}

/**
 * Computes the canonical display title of a session with strict priority:
 * 1. User manual/fork `customTitle`
 * 2. Bound projects (`《Book》的创作` or `一共 N 部作品的创作`)
 * 3. Derived topic/book title from messages when pre-project (`projectRoots.length === 0`)
 * 4. Fallback `新创作会话`
 */
export function computeSessionTitle(
  session: Pick<AgentSessionRecord, 'customTitle' | 'projectRoots'> & { messages?: ChatMessage[] },
  resolveProjectTitle?: (projectRoot: string) => string
): string {
  if (session.customTitle && session.customTitle.trim().length > 0) {
    return session.customTitle.trim()
  }
  const roots = session.projectRoots ?? []
  if (roots.length === 1) {
    const title = resolveProjectTitle?.(roots[0])?.trim() || extractBasename(roots[0])
    return `《${title}》的创作`
  }
  if (roots.length > 1) {
    return `一共 ${roots.length} 部作品的创作`
  }
  const derived = deriveSessionTitleFromMessages(session.messages)
  if (derived) {
    return derived
  }
  return '新创作会话'
}
