import { useCallback } from 'react'
import type { AppLocale } from '@shared/types'
import {
  LOCALE_OPTIONS,
  getAllLocaleKeys,
  hasTranslationKey,
  translate,
  type TranslationKey
} from '@shared/i18n'
import { useStudioStore } from '../store/useStudioStore'

export { LOCALE_OPTIONS, getAllLocaleKeys, hasTranslationKey, translate, type TranslationKey }

export function useI18n(): {
  locale: AppLocale
  t: (key: TranslationKey, vars?: Record<string, string | number>) => string
} {
  const locale = useStudioStore((s) => s.config?.locale ?? 'zh-CN')
  const t = useCallback(
    (key: TranslationKey, vars?: Record<string, string | number>) => translate(locale, key, vars),
    [locale]
  )
  return { locale, t }
}
