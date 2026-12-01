import type { BusySendMode } from './types'

export interface ComposerKeyLike {
  key: string
  shiftKey?: boolean
  ctrlKey?: boolean
  metaKey?: boolean
  altKey?: boolean
  isComposing?: boolean
  keyCode?: number
  nativeEvent?: {
    isComposing?: boolean
    keyCode?: number
  }
}

export type ComposerEnterResolution =
  | { type: 'none' }
  | { type: 'send'; effectiveBusyMode: 'normal' | BusySendMode }

/**
 * Resolves Enter / Shift+Enter / Ctrl+Enter in chat composers:
 * - Never fires during IME composition (`isComposing` or `keyCode === 229`).
 * - Plain `Enter` sends (newline when paired with `Shift+Enter`).
 * - When busy, `Enter` uses `defaultBusyMode` (`queue` or `steer`), while
 *   `Ctrl+Enter` / `Cmd+Enter` triggers the opposite mode for one turn.
 */
export function resolveComposerEnterAction(params: {
  event: ComposerKeyLike
  isBusy: boolean
  defaultBusyMode: BusySendMode
}): ComposerEnterResolution {
  const { event, isBusy, defaultBusyMode } = params
  if (event.key !== 'Enter') {
    return { type: 'none' }
  }
  if (
    event.isComposing === true ||
    event.nativeEvent?.isComposing === true ||
    event.keyCode === 229 ||
    event.nativeEvent?.keyCode === 229
  ) {
    return { type: 'none' }
  }
  if (event.altKey) {
    return { type: 'none' }
  }

  const hasCtrlOrMeta = Boolean(event.ctrlKey || event.metaKey)
  if (event.shiftKey && !hasCtrlOrMeta) {
    return { type: 'none' }
  }

  if (!isBusy) {
    return { type: 'send', effectiveBusyMode: 'normal' }
  }

  if (hasCtrlOrMeta) {
    return {
      type: 'send',
      effectiveBusyMode: defaultBusyMode === 'queue' ? 'steer' : 'queue'
    }
  }

  return { type: 'send', effectiveBusyMode: defaultBusyMode }
}
