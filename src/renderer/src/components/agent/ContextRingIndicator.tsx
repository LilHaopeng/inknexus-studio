import React, { useMemo, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import type { AgentSelection, AgentTelemetrySnapshot } from '@shared/types'
import { computeContextRingState } from '@shared/context-window'
import { useStudioStore } from '../../store/useStudioStore'

interface ContextRingIndicatorProps {
  telemetry: AgentTelemetrySnapshot | null
  selection: AgentSelection
}

function formatCompactTokens(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0'
  if (n >= 1_000_000) {
    const val = n / 1_000_000
    return Number.isInteger(val) ? `${val}M` : `${Number(val.toFixed(1))}M`
  }
  if (n >= 1000) {
    return `${Math.round(n / 1000)}k`
  }
  return `${Math.round(n)}`
}

export const ContextRingIndicator: React.FC<ContextRingIndicatorProps> = React.memo(({
  telemetry,
  selection
}) => {
  const { apiConfigs, localAgents, config } = useStudioStore(
    useShallow((s) => ({
      apiConfigs: s.apiConfigs,
      localAgents: s.localAgents,
      config: s.config
    }))
  )
  const [hovered, setHovered] = useState(false)

  const configuredApi = useMemo(
    () => apiConfigs.find((a) => a.presetId === selection.backendId),
    [apiConfigs, selection.backendId]
  )
  const localBackend = useMemo(
    () => localAgents.find((a) => a.id === selection.backendId),
    [localAgents, selection.backendId]
  )

  const {
    effectiveModel,
    windowMax,
    used,
    ratio,
    usedPct,
    remainPct,
    telemetryMatchesSelection
  } = computeContextRingState({
    telemetry,
    selection,
    cliContextWindows: config?.cliContextWindows,
    apiContextWindowTokens: configuredApi?.contextWindowTokens,
    localBackendModels: localBackend?.models
  })

  const activeTelemetry = telemetryMatchesSelection ? telemetry : null

  const size = 20
  const strokeWidth = 2.6
  const radius = (size - strokeWidth) / 2
  const circumference = 2 * Math.PI * radius
  const dashOffset = circumference * (1 - (used > 0 ? Math.max(ratio, 0.03) : 0))

  const strokeColor =
    ratio > 0.9 ? '#ef4444' : ratio > 0.75 ? '#f59e0b' : 'var(--accent)'

  const cacheRate =
    activeTelemetry?.cacheHitRate !== undefined &&
    activeTelemetry?.cacheHitRate !== null &&
    Number.isFinite(activeTelemetry.cacheHitRate)
      ? Math.round(activeTelemetry.cacheHitRate * 100)
      : null
  const speed = activeTelemetry?.tokensPerSecond ?? 0
  const statusHint = activeTelemetry?.sourceLabel
    ? activeTelemetry.sourceLabel
    : effectiveModel
      ? `${effectiveModel} · 等待首轮统计`
      : '请先选择 CLI 或 API 引擎'

  return (
    <div
      className="relative inline-flex shrink-0 items-center"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
    >
      <button
        type="button"
        data-testid="context-ring-trigger"
        aria-label={`上下文窗口：${usedPct}% 已用（剩余 ${remainPct}%）`}
        className="flex h-7 w-7 items-center justify-center rounded-lg text-text-secondary transition hover:bg-surface hover:text-text-primary"
      >
        <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="-rotate-90">
          <circle
            cx={size / 2}
            cy={size / 2}
            r={radius}
            fill="none"
            stroke="currentColor"
            strokeOpacity={0.2}
            strokeWidth={strokeWidth}
          />
          <circle
            cx={size / 2}
            cy={size / 2}
            r={radius}
            fill="none"
            stroke={strokeColor}
            strokeWidth={strokeWidth}
            strokeLinecap="round"
            strokeDasharray={circumference}
            strokeDashoffset={dashOffset}
            style={{ transition: 'stroke-dashoffset 250ms ease' }}
          />
        </svg>
      </button>

      {hovered && (
        <div
          data-testid="context-ring-tooltip"
          role="tooltip"
          className="pointer-events-none absolute bottom-full right-0 z-[95] mb-2 w-max min-w-[215px] rounded-xl bg-[#24262e] px-3.5 py-2.5 text-center text-xs leading-relaxed text-white shadow-xl"
        >
          <div className="text-white/75">上下文窗口：</div>
          <div className="font-semibold tabular-nums">
            {usedPct}% 已用（剩余 {remainPct}%）
          </div>
          <div className="mt-0.5 tabular-nums text-white/90">
            已用 {formatCompactTokens(used)} 标记，共 {formatCompactTokens(windowMax)}
          </div>
          {(cacheRate !== null || speed > 0) ? (
            <div className="mt-1 border-t border-white/15 pt-1 text-xs tabular-nums text-white/75">
              {cacheRate !== null ? `缓存命中 ${cacheRate}%` : '无缓存数据'}
              {speed > 0 ? ` · ${speed.toFixed(1)} tok/s` : ''}
            </div>
          ) : (
            <div className="mt-1 max-w-[240px] truncate border-t border-white/15 pt-1 text-[0.72rem] text-white/60">
              {statusHint}
            </div>
          )}
          <div className="mt-1 text-[0.68rem] text-white/55">
            ≥80% 自动压缩 · 输入 /compact 手动压缩
          </div>
        </div>
      )}
    </div>
  )
})
ContextRingIndicator.displayName = 'ContextRingIndicator'
