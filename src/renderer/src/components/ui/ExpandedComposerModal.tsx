import React from 'react'
import { createPortal } from 'react-dom'
import { Minimize2, Send } from 'lucide-react'
import type { BusySendMode } from '@shared/types'
import { resolveComposerEnterAction } from '@shared/composer-shortcuts'

interface ExpandedComposerModalProps {
  open: boolean
  value: string
  isBusy?: boolean
  defaultBusyMode?: BusySendMode
  onChange: (v: string) => void
  onClose: () => void
  onSend: (busyModeOverride?: BusySendMode) => Promise<void>
}

export const ExpandedComposerModal: React.FC<ExpandedComposerModalProps> = ({
  open,
  value,
  isBusy = false,
  defaultBusyMode = 'queue',
  onChange,
  onClose,
  onSend
}) => {
  if (!open) return null

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-6 backdrop-blur-xs">
      <div className="flex w-full max-w-3xl flex-col rounded-2xl border border-border bg-surface p-5 shadow-2xl">
        <div className="mb-3 flex items-center justify-between">
          <h3 className="text-sm font-semibold text-text-primary">编辑长篇创作 / 修订内容</h3>
          <button
            type="button"
            title="收起到右侧栏"
            onClick={onClose}
            className="inline-flex items-center gap-1 rounded-lg border border-border px-2.5 py-1 text-xs text-text-secondary hover:border-accent hover:text-accent"
          >
            <Minimize2 className="h-3.5 w-3.5" />
            收起
          </button>
        </div>

        <textarea
          autoFocus
          rows={14}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => {
            const res = resolveComposerEnterAction({
              event: {
                key: e.key,
                shiftKey: e.shiftKey,
                ctrlKey: e.ctrlKey,
                metaKey: e.metaKey,
                altKey: e.altKey,
                isComposing: e.nativeEvent.isComposing,
                keyCode: e.keyCode
              },
              isBusy,
              defaultBusyMode
            })
            if (res.type === 'send') {
              e.preventDefault()
              onClose()
              void onSend(res.effectiveBusyMode === 'normal' ? undefined : res.effectiveBusyMode)
            }
          }}
          placeholder={
            isBusy
              ? `创作流运行中… Enter 将${defaultBusyMode === 'queue' ? '加入队列等待' : '立即插话引导'}（Ctrl+Enter 按相反模式执行，Shift+Enter 换行）`
              : '在此畅写详细的大纲思路、情节转折、人物对话或修改要求（Enter 发送，Shift+Enter 换行）...'
          }
          className="w-full resize-none rounded-xl border border-border bg-surface-raised p-4 text-sm leading-relaxed text-text-primary outline-none focus:border-accent"
        />

        <div className="mt-4 flex items-center justify-between">
          <span className="text-xs text-text-muted">
            {value.length} 字 · Enter 发送，Shift+Enter 换行
          </span>
          <button
            type="button"
            data-testid="expanded-composer-send-btn"
            disabled={!value.trim()}
            onClick={() => {
              onClose()
              void onSend()
            }}
            className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-[#7855DA] to-[#684BD2] px-5 py-2 text-xs font-semibold text-white shadow-md hover:opacity-95 disabled:opacity-45"
          >
            <Send className="h-3.5 w-3.5" />
            发送
          </button>
        </div>
      </div>
    </div>,
    document.body
  )
}
