import { Marked, type Tokens } from 'marked'

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function isSafeExternalUrl(rawHref: string | null | undefined): string | null {
  if (!rawHref) return null
  const trimmed = rawHref.trim()
  if (/^(https?:\/\/|mailto:)/i.test(trimmed)) {
    return trimmed
  }
  return null
}

const chatMarked = new Marked({
  gfm: true,
  breaks: true
})

chatMarked.use({
  renderer: {
    html({ text }: Tokens.HTML | Tokens.Tag): string {
      return escapeHtml(text)
    },
    link({ href, title, tokens }: Tokens.Link): string {
      const label = this.parser.parseInline(tokens)
      const safeHref = isSafeExternalUrl(href)
      if (!safeHref) return label
      const titleAttr = title ? ` title="${escapeHtml(title)}"` : ''
      return `<a href="${escapeHtml(safeHref)}"${titleAttr} target="_blank" rel="noopener noreferrer">${label}</a>`
    },
    image({ href, title, text }: Tokens.Image): string {
      const safeSrc = isSafeExternalUrl(href)
      if (!safeSrc) {
        return escapeHtml(text || href || '')
      }
      const titleAttr = title ? ` title="${escapeHtml(title)}"` : ''
      return `<img src="${escapeHtml(safeSrc)}" alt="${escapeHtml(text || '')}"${titleAttr} loading="lazy" />`
    }
  }
})

export function renderChatMarkdownHtml(markdown: string): string {
  if (!markdown || !markdown.trim()) return ''
  return chatMarked.parse(markdown, { async: false }) as string
}
