import React from 'react'
import { Activity, Cpu, Database, Gauge, Info } from 'lucide-react'
import type { AgentSelection, AgentTelemetrySnapshot } from '@shared/types'
import { formatBackendShortName, formatModelDisplayName } from '@shared/model-families'
import { useStudioStore } from '../../store/useStudioStore'

interface TelemetryBarProps {
  telemetry: AgentTelemetrySnapshot | null
  fallbackSelection?: AgentSelection
  targetLabel?: string
  isWorking?: boolean
}

function formatTokens(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0'
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`
  return `${Math.round(n)}`
}

export const TelemetryBar: React.FC<TelemetryBarProps> = React.memo(({
  telemetry,
  fallbackSelection,
  targetLabel = '总管',
  isWorking = false
}) => {
  const localAgents = useStudioStore((s) => s.localAgents)
  const rawModel = telemetry?.model || fallbackSelection?.model || ''
  const rawBackend = telemetry?.backendId || fallbackSelection?.backendId || ''
  const matchedLocal = localAgents.find((a) => a.id === rawBackend)
  const modelName = rawModel ? formatModelDisplayName(rawModel, matchedLocal?.modelLabels) : '未选择模型'
  const backendName = formatBackendShortName(rawBackend, matchedLocal?.name)
  const used = telemetry?.contextUsedTokens ?? 0
  const windowMax = telemetry?.contextWindowTokens ?? 128_000
  const ratio =
    telemetry?.contextUsageRatio !== undefined
      ? Math.max(0, Math.min(1, telemetry.contextUsageRatio))
      : windowMax > 0
        ? Math.max(0, Math.min(1, used / windowMax))
        : 0
  const pct = Math.round(ratio * 100)

  const barTone =
    ratio > 0.9
      ? 'bg-rose-500'
      : ratio > 0.75
        ? 'bg-amber-500'
        : 'bg-gradient-to-r from-[#7855DA] to-[#4A74F5]'

  const pctTextTone =
    ratio > 0.9
      ? 'text-rose-600 dark:text-rose-400 font-semibold'
      : ratio > 0.75
        ? 'text-amber-600 dark:text-amber-400 font-semibold'
        : 'text-text-secondary'

  const hasCacheRate =
    telemetry?.cacheHitRate !== undefined &&
    telemetry?.cacheHitRate !== null &&
    Number.isFinite(telemetry.cacheHitRate)
  const cachePct = hasCacheRate ? Math.round((telemetry!.cacheHitRate ?? 0) * 100) : null
  const speed = telemetry?.tokensPerSecond ?? 0
  const isEstimated = telemetry ? telemetry.isEstimated : true

  return (
    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 border-b border-border/70 bg-surface/75 px-4 py-1.5 text-xs backdrop-blur-md">
      {/* Left: Target Agent + Model & Backend */}
      <div className="flex min-w-0 items-center gap-2">
        <span className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-surface-raised px-2 py-0.5 font-medium text-text-primary">
          <span
            className={`h-1.5 w-1.5 rounded-full ${
              isWorking ? 'animate-pulse bg-accent' : 'bg-success'
            }`}
          />
          <Cpu className="h-3 w-3 text-accent" />
          <span className="text-text-secondary">{targetLabel}</span>
          <span className="max-w-[140px] truncate font-semibold text-text-primary" title={modelName}>
            {modelName}
          </span>
          <span className="rounded bg-accent-soft/80 px-1 py-0.5 text-[0.72rem] font-medium text-accent">
            {backendName}
          </span>
        </span>
      </div>

      {/* Middle: Context Usage Progress Bar */}
      <div className="flex flex-1 min-w-[180px] max-w-[300px] items-center gap-2">
        <span className="shrink-0 text-[0.75rem] text-text-muted">上下文</span>
        <div className="relative h-1.5 flex-1 overflow-hidden rounded-full bg-border/70">
          <div
            className={`h-full rounded-full transition-all duration-300 ${barTone}`}
            style={{ width: `${Math.max(pct, used > 0 ? 3 : 0)}%` }}
          />
        </div>
        <span className={`shrink-0 tabular-nums text-[0.75rem] ${pctTextTone}`}>
          {formatTokens(used)} / {formatTokens(windowMax)} ({pct}%)
        </span>
      </div>

      {/* Right: Cache Hit Rate + Speed + Precision Badge */}
      <div className="flex flex-wrap items-center gap-2.5 text-[0.75rem] text-text-secondary">
        <span
          className="inline-flex items-center gap-1 tabular-nums"
          title={
            cachePct !== null
              ? `缓存读取 ${formatTokens(telemetry?.cacheReadTokens ?? 0)} tokens`
              : '当前引擎未上报 Prompt Cache 命中数据'
          }
        >
          <Database className="h-3 w-3 text-accent/80" />
          {cachePct !== null ? (
            <span className={cachePct >= 50 ? 'font-semibold text-success' : 'text-text-secondary'}>
              缓存命中 {cachePct}%
            </span>
          ) : (
            <span className="text-text-muted">未上报缓存</span>
          )}
        </span>

        <span className="inline-flex items-center gap-1 tabular-nums" title="实时输出速率">
          <Gauge className="h-3 w-3 text-accent/80" />
          <span className={speed > 0 ? 'font-medium text-text-primary' : 'text-text-muted'}>
            {speed > 0 ? `${speed.toFixed(1)} tok/s` : '-- tok/s'}
          </span>
        </span>

        <span
          title={
            isEstimated
              ? 'CLI 估算（部分终端未上报缓存与窗口大小）'
              : telemetry?.sourceLabel || '来自模型 API 精确 Token 与缓存遥测'
          }
          className={`inline-flex cursor-help items-center gap-1 rounded-full border px-2 py-0.5 text-[0.75rem] font-medium ${
            isEstimated
              ? 'border-amber-400/40 bg-amber-500/10 text-amber-700 dark:text-amber-300'
              : 'border-success/35 bg-success-soft text-success'
          }`}
        >
          {isEstimated ? (
            <>
              <Info className="h-2.5 w-2.5" />
              <span>CLI 估算</span>
            </>
          ) : (
            <>
              <Activity className="h-2.5 w-2.5" />
              <span>精确遥测</span>
            </>
          )}
        </span>
      </div>
    </div>
  )
})
TelemetryBar.displayName = 'TelemetryBar'
