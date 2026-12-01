import React, { useMemo } from 'react'
import { renderChatMarkdownHtml } from '@shared/chat-markdown'

interface ChatMarkdownProps {
  content: string
  className?: string
}

export const ChatMarkdown: React.FC<ChatMarkdownProps> = ({ content, className = '' }) => {
  const html = useMemo(() => renderChatMarkdownHtml(content), [content])

  return (
    <div
      data-testid="chat-markdown-body"
      className={`chat-markdown select-text cursor-text break-words ${className}`}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  )
}
