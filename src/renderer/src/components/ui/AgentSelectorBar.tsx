import React, { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useShallow } from 'zustand/react/shallow'
import { Check, ChevronDown, ChevronLeft, ChevronRight, ChevronUp } from 'lucide-react'
import type { AgentSelection, ReasoningLevel } from '@shared/types'
import {
  REASONING_LABELS,
  REASONING_ORDER,
  REASONING_SHORT_LABELS,
  clampReasoningLevel,
  formatBackendShortName,
  formatModelDisplayName,
  groupModelsByFamily,
  parseModelEffortVariant,
  sortReasoningLevels,
  type ModelFamily
} from '@shared/model-families'
import {
  CONTEXT_WINDOW_PRESETS,
  WORKBUDDY_CONTEXT_PRESETS,
  formatContextWindowShort,
  resolveContextWindow
} from '@shared/context-window'
import { useStudioStore } from '../../store/useStudioStore'
import { ReasoningSlider, energyForPct, pctForLevel, valueColorForPct } from './ReasoningSlider'

interface AgentSelectorBarProps {
  value: AgentSelection
  onChange: (next: AgentSelection) => void
  compact?: boolean
  hideBackend?: boolean
  onlyReady?: boolean
}

interface BackendOption {
  id: string
  label: string
  shortLabel: string
  models: string[]
  modelLabels?: Record<string, string>
  supportedReasoning: ReasoningLevel[]
  tag: string
  families: ModelFamily[]
}

export const AgentSelectorBar: React.FC<AgentSelectorBarProps> = React.memo(({
  value,
  onChange,
  compact = false,
  hideBackend = false,
  onlyReady = true
}) => {
  const { localAgents, apiConfigs, config, setConfig, setPage } = useStudioStore(
    useShallow((s) => ({
      localAgents: s.localAgents,
      apiConfigs: s.apiConfigs,
      config: s.config,
      setConfig: s.setConfig,
      setPage: s.setPage
    }))
  )
  const [open, setOpen] = useState(false)
  const [subView, setSubView] = useState<'root' | 'models' | 'levels' | 'context'>('root')
  const [customCtxInput, setCustomCtxInput] = useState('')
  const [coords, setCoords] = useState<{ top: number; left: number; placeAbove: boolean }>({
    top: 0,
    left: 0,
    placeAbove: true
  })
  const [previewLevel, setPreviewLevel] = useState<ReasoningLevel | null>(null)
  const [previewPct, setPreviewPct] = useState<number | null>(null)
  const [showCalibrateLevels, setShowCalibrateLevels] = useState(false)

  const triggerRef = useRef<HTMLButtonElement>(null)
  const popoverRef = useRef<HTMLDivElement>(null)

  const allBackends: BackendOption[] = useMemo(() => {
    const enabledApis = apiConfigs.filter((a) => a.enabled || a.hasApiKey)
    const availableLocals = localAgents.filter((a) => a.status === 'available')
    const userOverrides = config?.modelReasoningOverrides

    const ready = [
      ...availableLocals.map((a) => {
        const models = a.models ?? []
        const supported = a.supportedReasoning?.length ? a.supportedReasoning : REASONING_ORDER
        return {
          id: a.id,
          label: a.name,
          shortLabel: formatBackendShortName(a.id, a.name),
          models,
          modelLabels: a.modelLabels,
          supportedReasoning: supported,
          tag: '本地 CLI',
          families: groupModelsByFamily(models, supported, {
            backendId: a.id,
            modelReasoningMap: a.modelReasoningMap,
            userOverrides
          })
        }
      }),
      ...enabledApis.map((a) => {
        const models = a.models?.length ? a.models : ['default']
        const supported = a.supportedReasoning?.length ? a.supportedReasoning : REASONING_ORDER
        return {
          id: a.presetId,
          label: a.name,
          shortLabel: formatBackendShortName(a.presetId, a.name),
          models,
          supportedReasoning: supported,
          tag: 'API',
          families: groupModelsByFamily(models, supported, {
            backendId: a.presetId,
            modelReasoningMap: a.modelReasoningMap,
            userOverrides,
            presetThinkingSupport: a.thinkingSupport,
            providerCustomReasoning: a.customSupportedReasoning
          })
        }
      })
    ]

    if (!onlyReady && ready.length === 0) {
      return localAgents.map((a) => {
        const models = a.models ?? []
        const supported = a.supportedReasoning?.length ? a.supportedReasoning : REASONING_ORDER
        return {
          id: a.id,
          label: a.name,
          shortLabel: formatBackendShortName(a.id, a.name),
          models,
          modelLabels: a.modelLabels,
          supportedReasoning: supported,
          tag: a.status === 'available' ? '本地 CLI' : '未安装',
          families: groupModelsByFamily(models, supported, {
            backendId: a.id,
            modelReasoningMap: a.modelReasoningMap,
            userOverrides
          })
        }
      })
    }
    return ready
  }, [apiConfigs, config?.modelReasoningOverrides, localAgents, onlyReady])

  const currentBackend = useMemo(
    () =>
      allBackends.find((b) => b.id === value.backendId) ??
      allBackends[0] ?? {
        id: value.backendId,
        label: formatBackendShortName(value.backendId, '未检测到引擎'),
        shortLabel: formatBackendShortName(value.backendId),
        models: value.model ? [value.model] : [],
        supportedReasoning: REASONING_ORDER,
        tag: '提示',
        families: groupModelsByFamily(value.model ? [value.model] : [], REASONING_ORDER)
      },
    [allBackends, value.backendId, value.model]
  )

  const families = currentBackend.families
  const selectedBaseId = parseModelEffortVariant(value.model || '').baseId
  const activeFamily = families.find((f) => f.baseId === selectedBaseId) ?? families[0]
  const supportedLevels = activeFamily?.supportedLevels ?? currentBackend.supportedReasoning ?? REASONING_ORDER
  const effectiveReasoning = clampReasoningLevel(value.reasoning, supportedLevels)

  const displayModelName = activeFamily
    ? formatModelDisplayName(activeFamily.baseId, currentBackend.modelLabels)
    : value.model
      ? formatModelDisplayName(value.model, currentBackend.modelLabels)
      : '未获取到模型'

  const shownLevel = previewLevel ?? effectiveReasoning
  const shownPct =
    previewPct !== null ? previewPct : pctForLevel(effectiveReasoning, supportedLevels)
  const shownEnergy = energyForPct(shownPct)
  const shownEffortColor = valueColorForPct(shownPct, shownLevel)

  const effectiveModel = activeFamily?.baseId || value.model || ''
  const isWorkBuddy = currentBackend.id.startsWith('workbuddy')
  const savedCtxOverride =
    value.contextWindowOverride || config?.cliContextWindows?.[currentBackend.id]
  const resolvedAutoCtx = resolveContextWindow(
    currentBackend.id,
    effectiveModel,
    currentBackend.tag === 'API'
      ? apiConfigs.find((a) => a.presetId === currentBackend.id)?.contextWindowTokens
      : undefined
  )
  const effectiveCtxDisplay = savedCtxOverride
    ? formatContextWindowShort(savedCtxOverride)
    : `自动 (${formatContextWindowShort(resolvedAutoCtx)})`

  const persistContextOverride = async (nextTokens?: number) => {
    const clean =
      typeof nextTokens === 'number' && Number.isFinite(nextTokens) && nextTokens > 0
        ? Math.round(nextTokens)
        : undefined
    const nextMap = { ...(config?.cliContextWindows ?? {}) }
    if (clean) nextMap[currentBackend.id] = clean
    else delete nextMap[currentBackend.id]
    if (config) {
      setConfig({ ...config, cliContextWindows: nextMap })
    }
    onChange({
      ...value,
      backendId: currentBackend.id,
      model: activeFamily?.baseId ?? value.model,
      reasoning: effectiveReasoning,
      contextWindowOverride: clean
    })
    try {
      const updated = await window.inknexus.config.save({ cliContextWindows: nextMap })
      setConfig(updated)
    } catch {
      // ignore persistence failure in preview mode
    }
  }

  const persistModelReasoningOverride = async (nextLevels: ReasoningLevel[] | null) => {
    const modelKey = `${currentBackend.id}::${effectiveModel || 'default'}`
    const nextMap = { ...(config?.modelReasoningOverrides ?? {}) }
    if (nextLevels && nextLevels.length > 0) {
      nextMap[modelKey] = sortReasoningLevels(nextLevels)
    } else {
      delete nextMap[modelKey]
    }
    if (config) {
      setConfig({ ...config, modelReasoningOverrides: nextMap })
    }
    if (nextLevels && nextLevels.length > 0) {
      const clampedNext = clampReasoningLevel(effectiveReasoning, nextLevels)
      if (clampedNext !== value.reasoning) {
        onChange({
          ...value,
          backendId: currentBackend.id,
          model: activeFamily?.baseId ?? value.model,
          reasoning: clampedNext
        })
      }
    }
    try {
      const updated = await window.inknexus.config.save({ modelReasoningOverrides: nextMap })
      setConfig(updated)
    } catch {
      // ignore persistence failure in preview mode
    }
  }

  const updatePosition = () => {
    const btn = triggerRef.current
    if (!btn) return
    const rect = btn.getBoundingClientRect()
    const cardWidth = Math.min(296, Math.max(220, window.innerWidth - 16))
    const estimatedHeight =
      subView === 'models' ? 320 : subView === 'context' ? 280 : subView === 'levels' ? 320 : 205
    const placeAbove = rect.top >= estimatedHeight + 16 || window.innerHeight - rect.bottom < estimatedHeight + 24
    const left = Math.max(8, Math.min(rect.right - cardWidth, window.innerWidth - cardWidth - 8))
    const top = placeAbove ? Math.max(8, rect.top - 8) : Math.min(window.innerHeight - 16, rect.bottom + 8)
    setCoords({ top, left, placeAbove })
  }

  useEffect(() => {
    if (!open) {
      setSubView('root')
      setPreviewLevel(null)
      setPreviewPct(null)
      setShowCalibrateLevels(false)
      return
    }
    updatePosition()
    const onOutside = (e: MouseEvent) => {
      const target = e.target as Node
      if (popoverRef.current?.contains(target) || triggerRef.current?.contains(target)) return
      setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    const onReflow = () => updatePosition()
    document.addEventListener('mousedown', onOutside)
    document.addEventListener('keydown', onKey)
    window.addEventListener('resize', onReflow)
    window.addEventListener('scroll', onReflow, true)
    return () => {
      document.removeEventListener('mousedown', onOutside)
      document.removeEventListener('keydown', onKey)
      window.removeEventListener('resize', onReflow)
      window.removeEventListener('scroll', onReflow, true)
    }
  }, [open, subView])

  if (allBackends.length === 0) {
    return (
      <button
        type="button"
        onClick={() => setPage('settings')}
        className="inline-flex h-8 items-center rounded-xl border border-dashed border-border bg-surface-raised px-3 text-xs text-text-muted transition hover:border-accent/50 hover:text-accent"
      >
        暂无已就绪引擎 · 点此配置 CLI 或 API
      </button>
    )
  }

  // Strictly show ONLY the models of the currently selected engine (chosen in top-left TitleBar or explicit override)
  const backendsToShow = [currentBackend]

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        data-testid="agent-selector-trigger"
        onClick={() => setOpen((v) => !v)}
        title={`当前引擎：${currentBackend.label} (${activeFamily?.baseId || value.model})`}
        className={`inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-xl border border-border/85 bg-surface px-2.5 text-xs font-medium text-text-primary transition hover:border-accent/50 hover:bg-surface-raised ${
          compact ? 'h-8' : 'h-9'
        }`}
      >
        <span className="min-w-0 max-w-[175px] truncate">{displayModelName}</span>
        <span
          className="shrink-0 whitespace-nowrap font-semibold"
          style={shownEffortColor ? { color: shownEffortColor } : { color: 'var(--text-muted)' }}
        >
          {REASONING_SHORT_LABELS[shownLevel]}
        </span>
        {open ? (
          <ChevronDown className="h-3.5 w-3.5 shrink-0 text-text-muted" />
        ) : (
          <ChevronUp className="h-3.5 w-3.5 shrink-0 text-text-muted" />
        )}
      </button>

      {open &&
        createPortal(
          <div
            ref={popoverRef}
            data-testid="effort-slider-popover"
            role="dialog"
            aria-label="模型与推理等级设置"
            style={{
              position: 'fixed',
              left: coords.left,
              top: coords.top,
              transform: coords.placeAbove ? 'translateY(-100%)' : 'translateY(0)',
              width: Math.min(296, Math.max(220, window.innerWidth - 16))
            }}
            className="no-drag z-[85] rounded-2xl border border-border bg-surface-raised p-2 text-xs text-text-primary shadow-2xl"
          >
            {subView === 'root' && (
              <div className="space-y-1.5">
                {/* Row 1: 模型 */}
                <button
                  type="button"
                  data-testid="effort-popover-model-row"
                  onClick={() => setSubView('models')}
                  className="flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-left transition hover:bg-surface"
                >
                  <span className="shrink-0 font-medium text-text-primary">模型</span>
                  <span className="flex min-w-0 items-center gap-1 text-text-secondary">
                    <span className="truncate">{displayModelName}</span>
                    <ChevronRight className="h-3.5 w-3.5 shrink-0 text-text-muted" />
                  </span>
                </button>

                {/* Row 2: 推理等级 + Starry Slider */}
                <div
                  data-testid="effort-popover-level-card"
                  style={{
                    borderColor:
                      shownEnergy > 0
                        ? `rgba(147, 51, 234, ${(0.28 + shownEnergy * 0.34).toFixed(2)})`
                        : undefined,
                    boxShadow:
                      shownEnergy > 0
                        ? `0 0 14px rgba(168, 85, 247, ${(shownEnergy * 0.16).toFixed(2)})`
                        : undefined
                  }}
                  className="rounded-xl border border-border/80 bg-surface/65 px-2.5 py-2.5 transition-[border-color,box-shadow] duration-200"
                >
                  <button
                    type="button"
                    onClick={() => setSubView('levels')}
                    className="mb-2 flex w-full items-center justify-between gap-2 text-left"
                  >
                    <span className="font-medium text-text-primary">推理等级</span>
                    <span className="inline-flex items-center gap-1">
                      <span
                        className="font-semibold transition-colors"
                        style={
                          shownEffortColor
                            ? { color: shownEffortColor }
                            : { color: 'var(--text-muted)' }
                        }
                      >
                        {REASONING_SHORT_LABELS[shownLevel]}
                      </span>
                      <ChevronRight className="h-3.5 w-3.5 text-text-muted" />
                    </span>
                  </button>

                  {supportedLevels.length <= 1 ? (
                    <div className="flex items-center justify-between rounded-lg bg-surface-raised/80 px-2 py-1 text-[0.72rem] text-text-muted">
                      <span>
                        {supportedLevels[0] === 'off'
                          ? '当前模型不支持深度思考'
                          : `固定档位：${REASONING_SHORT_LABELS[supportedLevels[0] ?? 'medium']}`}
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setShowCalibrateLevels(true)
                          setSubView('levels')
                        }}
                        className="text-accent hover:underline"
                      >
                        手动校准
                      </button>
                    </div>
                  ) : (
                    <ReasoningSlider
                      value={effectiveReasoning}
                      supportedLevels={supportedLevels}
                      onPreviewChange={(lvl, pct) => {
                        setPreviewLevel(lvl)
                        setPreviewPct(pct)
                      }}
                      onChange={(nextReasoning) => {
                        setPreviewLevel(null)
                        setPreviewPct(null)
                        onChange({
                          ...value,
                          backendId: currentBackend.id,
                          model: activeFamily?.baseId ?? value.model,
                          reasoning: nextReasoning
                        })
                      }}
                    />
                  )}
                </div>

                {/* Row 2.5: 上下文长度调节 */}
                <button
                  type="button"
                  data-testid="effort-popover-context-row"
                  onClick={() => {
                    setCustomCtxInput(savedCtxOverride ? String(savedCtxOverride) : '')
                    setSubView('context')
                  }}
                  className="flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-left transition hover:bg-surface"
                >
                  <span className="shrink-0 font-medium text-text-primary">上下文长度</span>
                  <span className="flex min-w-0 items-center gap-1 text-text-secondary">
                    <span className="truncate tabular-nums">{effectiveCtxDisplay}</span>
                    <ChevronRight className="h-3.5 w-3.5 shrink-0 text-text-muted" />
                  </span>
                </button>
              </div>
            )}

            {subView === 'models' && (
              <div className="flex max-h-[320px] flex-col">
                <button
                  type="button"
                  onClick={() => setSubView('root')}
                  className="mb-1.5 flex items-center gap-1 rounded-lg px-2 py-1.5 text-left font-semibold text-text-primary hover:bg-surface"
                >
                  <ChevronLeft className="h-3.5 w-3.5 text-text-muted" />
                  <span>选择模型</span>
                </button>
                <div className="flex-1 space-y-2 overflow-y-auto pr-0.5">
                  {backendsToShow.map((backend) => (
                    <div key={backend.id} className="space-y-0.5">
                      <div className="flex items-center justify-between px-2 py-0.5 text-xs font-semibold text-text-muted">
                        <span>{backend.label}</span>
                        <span className="rounded bg-surface px-1.5 py-0.5 text-[0.7rem]">
                          {backend.tag}
                        </span>
                      </div>
                      {backend.families.length === 0 ? (
                        <div className="rounded-xl border border-dashed border-border p-3 text-center text-xs text-text-muted">
                          未检测到可用模型，请点击左上角引擎状态栏中的「刷新检测」重新拉取。
                        </div>
                      ) : (
                        backend.families.map((fam) => {
                        const formatted = formatModelDisplayName(fam.baseId, backend.modelLabels)
                        const isSelected =
                          backend.id === currentBackend.id && fam.baseId === activeFamily?.baseId
                        return (
                          <button
                            key={`${backend.id}:${fam.baseId}`}
                            type="button"
                            onClick={() => {
                              const nextReasoning = clampReasoningLevel(
                                effectiveReasoning,
                                fam.supportedLevels
                              )
                              onChange({
                                backendId: backend.id,
                                model: fam.baseId,
                                reasoning: nextReasoning,
                                contextWindowOverride: value.contextWindowOverride ?? config?.cliContextWindows?.[backend.id]
                              })
                              setSubView('root')
                            }}
                            className={`flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-1.5 text-left transition ${
                              isSelected
                                ? 'bg-accent-soft/80 font-semibold text-accent'
                                : 'text-text-primary hover:bg-surface'
                            }`}
                          >
                            <div className="min-w-0 flex-1">
                              <div className="truncate text-xs">{formatted}</div>
                              {formatted.toLowerCase() !== fam.baseId.toLowerCase() && (
                                <div className="truncate text-[0.75rem] font-normal text-text-muted">
                                  {fam.baseId}
                                </div>
                              )}
                            </div>
                            {isSelected && <Check className="h-3.5 w-3.5 shrink-0 text-accent" />}
                          </button>
                        )
                        })
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {subView === 'levels' && (
              <div className="flex flex-col">
                <div className="mb-1.5 flex items-center justify-between">
                  <button
                    type="button"
                    onClick={() => setSubView('root')}
                    className="flex items-center gap-1 rounded-lg px-2 py-1.5 text-left font-semibold text-text-primary hover:bg-surface"
                  >
                    <ChevronLeft className="h-3.5 w-3.5 text-text-muted" />
                    <span>选择推理等级</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowCalibrateLevels((v) => !v)}
                    className="rounded-lg px-2 py-1 text-[0.7rem] font-medium text-accent hover:bg-surface"
                  >
                    {showCalibrateLevels ? '收起校准' : '手动校准档位'}
                  </button>
                </div>
                <div className="space-y-1">
                  {supportedLevels.map((lvl) => {
                    const isSelected = lvl === effectiveReasoning
                    const pct = pctForLevel(lvl, supportedLevels)
                    const color = valueColorForPct(pct, lvl)
                    return (
                      <button
                        key={lvl}
                        type="button"
                        onClick={() => {
                          onChange({
                            ...value,
                            backendId: currentBackend.id,
                            model: activeFamily?.baseId ?? value.model,
                            reasoning: lvl
                          })
                          setSubView('root')
                        }}
                        className={`flex w-full items-center justify-between rounded-xl px-2.5 py-1.5 text-left transition ${
                          isSelected
                            ? 'bg-accent-soft/80 font-semibold'
                            : 'hover:bg-surface'
                        }`}
                      >
                        <span className="flex items-center gap-2">
                          <span style={color ? { color } : undefined} className="font-semibold">
                            {REASONING_SHORT_LABELS[lvl]}
                          </span>
                          <span className="text-xs text-text-muted">
                            {REASONING_LABELS[lvl]}
                          </span>
                        </span>
                        {isSelected && <Check className="h-3.5 w-3.5 text-accent" />}
                      </button>
                    )
                  })}
                </div>
                {showCalibrateLevels && (
                  <div className="mt-2 space-y-1.5 border-t border-border/70 pt-2">
                    <div className="flex items-center justify-between px-1 text-[0.7rem] text-text-muted">
                      <span>勾选此模型支持的档位：</span>
                      <button
                        type="button"
                        onClick={() => void persistModelReasoningOverride(null)}
                        className="text-accent hover:underline"
                      >
                        恢复自动
                      </button>
                    </div>
                    <div className="grid grid-cols-3 gap-1">
                      {REASONING_ORDER.map((lvl) => {
                        const active = supportedLevels.includes(lvl)
                        return (
                          <button
                            key={lvl}
                            type="button"
                            onClick={() => {
                              const next = active
                                ? supportedLevels.length > 1
                                  ? supportedLevels.filter((x) => x !== lvl)
                                  : supportedLevels
                                : sortReasoningLevels([...supportedLevels, lvl])
                              void persistModelReasoningOverride(next)
                            }}
                            className={`rounded-lg border px-1.5 py-1 text-[0.7rem] font-medium transition ${
                              active
                                ? 'border-accent bg-accent-soft/80 text-accent'
                                : 'border-border bg-surface text-text-muted hover:border-accent/40'
                            }`}
                          >
                            {REASONING_SHORT_LABELS[lvl]}
                          </button>
                        )
                      })}
                    </div>
                  </div>
                )}
              </div>
            )}

            {subView === 'context' && (
              <div className="flex flex-col space-y-2">
                <button
                  type="button"
                  onClick={() => setSubView('root')}
                  className="flex items-center gap-1 rounded-lg px-2 py-1.5 text-left font-semibold text-text-primary hover:bg-surface"
                >
                  <ChevronLeft className="h-3.5 w-3.5 text-text-muted" />
                  <span>上下文窗口长度</span>
                </button>
                <div className="px-2 text-[0.75rem] text-text-muted">
                  {isWorkBuddy
                    ? 'WorkBuddy 支持通过 --autocompact 参数实时调节上下文阈值（100k–1M）。'
                    : `当前模型默认识别为 ${formatContextWindowShort(resolvedAutoCtx)}；如有定制可在此覆盖。`}
                </div>
                <div className="grid grid-cols-2 gap-1.5 px-1">
                  {(isWorkBuddy ? WORKBUDDY_CONTEXT_PRESETS : CONTEXT_WINDOW_PRESETS).map((preset) => {
                    const isSelected =
                      preset.value === 0 ? !savedCtxOverride : savedCtxOverride === preset.value
                    return (
                      <button
                        key={preset.value}
                        type="button"
                        onClick={() => {
                          void persistContextOverride(preset.value > 0 ? preset.value : undefined)
                          setSubView('root')
                        }}
                        className={`flex items-center justify-between rounded-xl border px-2.5 py-1.5 text-xs transition ${
                          isSelected
                            ? 'border-accent bg-accent-soft/80 font-semibold text-accent'
                            : 'border-border bg-surface text-text-primary hover:border-accent/40'
                        }`}
                      >
                        <span>
                          {preset.value === 0
                            ? `自动 (${formatContextWindowShort(resolvedAutoCtx)})`
                            : preset.label}
                        </span>
                        {isSelected && <Check className="h-3.5 w-3.5 text-accent" />}
                      </button>
                    )
                  })}
                </div>
                <div className="flex items-center gap-1.5 border-t border-border/60 px-1 pt-2">
                  <input
                    type="number"
                    min={8192}
                    step={1024}
                    value={customCtxInput}
                    onChange={(e) => setCustomCtxInput(e.target.value)}
                    placeholder="自定义 Tokens（如 400000）"
                    className="h-8 min-w-0 flex-1 rounded-lg border border-border bg-surface px-2 font-mono text-xs text-text-primary outline-none focus:border-accent"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      const n = Number(customCtxInput.trim())
                      void persistContextOverride(Number.isFinite(n) && n > 0 ? n : undefined)
                      setSubView('root')
                    }}
                    className="h-8 shrink-0 rounded-lg bg-accent px-2.5 text-xs font-medium text-on-accent hover:bg-accent-hover"
                  >
                    应用
                  </button>
                </div>
              </div>
            )}
          </div>,
          document.body
        )}
    </>
  )
})
AgentSelectorBar.displayName = 'AgentSelectorBar'
