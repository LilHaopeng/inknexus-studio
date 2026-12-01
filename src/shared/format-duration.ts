/**
 * Formats elapsed duration compactly for process feedback headers and step tickers:
 * - < 60s -> `Ns` (e.g. `1s`, `18s`, `59s`)
 * - >= 60s -> `Xm Ys` (e.g. `1m 12s`)
 */
export function formatCompactElapsed(ms: number, allowZero = false): string {
  const safeMs = Number.isFinite(ms) && ms > 0 ? ms : 0
  const totalSec = allowZero ? Math.floor(safeMs / 1000) : Math.max(1, Math.floor(safeMs / 1000))
  if (totalSec < 60) {
    return `${totalSec}s`
  }
  const mins = Math.floor(totalSec / 60)
  const secs = totalSec % 60
  return `${mins}m ${secs}s`
}
