import { describe, expect, it } from 'vitest'
import { renderChatMarkdownHtml } from '@shared/chat-markdown'

describe('Chat Markdown Renderer & Sanitizer', () => {
  it('renders AGY-style structured Markdown (headings, bold, ordered/unordered lists, quotes, code, tables, hr)', () => {
    const md = [
      '### 核心建议',
      '',
      '这是一个包含 **加粗卖点** 与 `行内代码` 的方案：',
      '',
      '1. **黄金三秒钩子**：反常细节切入',
      '2. **中段反转**：规则漏洞反杀',
      '',
      '- 配角动机自洽',
      '- 结尾留钩',
      '',
      '> 引用金句：真相比诡异本身更冷。',
      '',
      '---',
      '',
      '| 方案 | 节奏 |',
      '| --- | --- |',
      '| 短篇反转 | 1.5万字 |'
    ].join('\n')

    const html = renderChatMarkdownHtml(md)
    expect(html).toContain('<h3>核心建议</h3>')
    expect(html).toContain('<strong>加粗卖点</strong>')
    expect(html).toContain('<code>行内代码</code>')
    expect(html).toContain('<ol>')
    expect(html).toContain('<li><strong>黄金三秒钩子</strong>')
    expect(html).toContain('<ul>')
    expect(html).toContain('<blockquote>')
    expect(html).toContain('<hr>')
    expect(html).toContain('<table>')
    expect(html).toContain('<th>方案</th>')
  })

  it('escapes raw HTML tags and neutralizes unsafe javascript: links', () => {
    const unsafe = [
      '<script>alert(1)</script>',
      '<img src=x onerror=alert(2)>',
      '[危险链接](javascript:alert(3))',
      '[伪协议链接](https:alert(4))',
      '[安全链接](https://example.com "Demo")'
    ].join('\n\n')

    const html = renderChatMarkdownHtml(unsafe)
    expect(html).not.toContain('<script>')
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;')
    expect(html).not.toContain('<img src=x onerror=alert(2)>')
    expect(html).not.toContain('javascript:')
    expect(html).not.toContain('https:alert(4)')
    expect(html).toContain('危险链接')
    expect(html).toContain('伪协议链接')
    expect(html).toContain('<a href="https://example.com" title="Demo" target="_blank" rel="noopener noreferrer">安全链接</a>')
  })
})
