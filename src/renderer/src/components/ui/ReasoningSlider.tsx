import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ReasoningLevel } from '@shared/types'
import { REASONING_SHORT_LABELS, clampReasoningLevel } from '@shared/model-families'

const KNOB_SIZE = 28
const KNOB_RADIUS = KNOB_SIZE / 2
const STARFIELD_DURATION_MEAN = 1.5
const STARFIELD_DURATION_SPREAD = 0.08
const STARFIELD_MIN = 0.5
const GOLDEN_RATIO = 0.6180339887498949
const MAX_SPEED_FACTOR = 2
const MIN_HEIGHT_SLOTS = 3
const ENERGY_START = 1 / 3
const ENERGY_END = 2 / 3

const COLOR_BLUE: [number, number, number] = [77, 147, 248]
const COLOR_VIOLET: [number, number, number] = [147, 51, 234]
const COLOR_DEEP: [number, number, number] = [76, 29, 149]
const COLOR_TEXT_VIOLET: [number, number, number] = [139, 92, 246]

function clamp01(value: number): number {
  if (!(value > 0)) return 0
  return value > 1 ? 1 : value
}

function mixColor(
  from: [number, number, number],
  to: [number, number, number],
  t: number
): [number, number, number] {
  const k = clamp01(t)
  return [
    Math.round(from[0] + (to[0] - from[0]) * k),
    Math.round(from[1] + (to[1] - from[1]) * k),
    Math.round(from[2] + (to[2] - from[2]) * k)
  ]
}

function rgbOf(color: [number, number, number]): string {
  return `rgb(${color[0]},${color[1]},${color[2]})`
}

function starHash01(index: number, salt: number): number {
  const value = ((index + 1) * salt * 2654435761) % 4294967296
  return ((value >>> 8) % 1000) / 1000
}

const PARTICLES: Array<{ y: number; phase: number }> = (() => {
  const count = 22
  const out: Array<{ y: number; phase: number }> = []
  for (let i = 0; i < count; i += 1) {
    out.push({ y: 0, phase: ((i + 1) * GOLDEN_RATIO) % 1 })
  }
  const byPhase: number[] = []
  for (let i = 0; i < count; i += 1) byPhase.push(i)
  byPhase.sort((a, b) => out[a].phase - out[b].phase)

  let slots: number[] | null = null
  for (let salt = 71; salt < 4000 && slots === null; salt += 1) {
    const candidate: number[] = []
    for (let i = 0; i < count; i += 1) candidate.push(i)
    candidate.sort((a, b) => {
      const ha = starHash01(a, salt)
      const hb = starHash01(b, salt)
      return ha === hb ? a - b : ha - hb
    })
    let ok = true
    for (let k = 1; k < count && ok; k += 1) {
      if (Math.abs(candidate[k] - candidate[k - 1]) < MIN_HEIGHT_SLOTS) ok = false
    }
    if (ok) slots = candidate
  }
  if (slots === null) {
    slots = []
    for (let i = 0; i < count; i += 1) slots.push((i * 5) % count)
  }
  for (let rank = 0; rank < count; rank += 1) {
    out[byPhase[rank]].y = 8 + (slots[rank] / (count - 1)) * 84
  }
  return out
})()

export function energyForPct(pct: number): number {
  return clamp01((clamp01(pct) - ENERGY_START) / (1 - ENERGY_START))
}

export function pctForLevel(level: ReasoningLevel, supportedLevels: ReasoningLevel[]): number {
  const levels = supportedLevels.length > 0 ? supportedLevels : (['medium'] as ReasoningLevel[])
  if (levels.length <= 1) return levels[0] === 'off' ? 0 : 1
  const idx = Math.max(0, levels.indexOf(clampReasoningLevel(level, levels)))
  return idx / (levels.length - 1)
}

export function valueColorForPct(pct: number, level?: ReasoningLevel): string | undefined {
  if (level === 'off') return undefined
  return rgbOf(mixColor(COLOR_BLUE, COLOR_TEXT_VIOLET, energyForPct(pct)))
}

function fillColorForPct(pct: number): string {
  const t = clamp01(pct)
  if (t <= ENERGY_START) return rgbOf(COLOR_BLUE)
  if (t <= ENERGY_END) {
    return rgbOf(mixColor(COLOR_BLUE, COLOR_VIOLET, (t - ENERGY_START) / (ENERGY_END - ENERGY_START)))
  }
  return rgbOf(mixColor(COLOR_VIOLET, COLOR_DEEP, (t - ENERGY_END) / (1 - ENERGY_END)))
}

function fillBackgroundForPct(pct: number): string {
  return `linear-gradient(90deg, ${rgbOf(COLOR_BLUE)}, ${fillColorForPct(pct)})`
}

function knobOffsetOf(pct: number): string {
  const t = Math.round(clamp01(pct) * 10000) / 10000
  return `calc(${KNOB_RADIUS}px + ${t} * (100% - ${KNOB_RADIUS * 2}px))`
}

function indexFromPct(pct: number, count: number): number {
  if (count <= 1) return 0
  return Math.max(0, Math.min(count - 1, Math.round(clamp01(pct) * (count - 1))))
}

function pctFromIndex(index: number, count: number): number {
  if (count <= 0) return 0
  if (count === 1) return 1
  const safe = Math.max(0, Math.min(count - 1, index))
  return safe / (count - 1)
}

function speedFor(pct: number): number {
  return Math.min(2, Math.max(0.35, 3 * clamp01(pct) - 1))
}

function starDurationFor(index: number, speedFactor: number): number {
  const speed = Math.min(MAX_SPEED_FACTOR, Math.max(0.35, speedFactor))
  const spread = 1 - STARFIELD_DURATION_SPREAD + 2 * STARFIELD_DURATION_SPREAD * starHash01(index, 29)
  return ((STARFIELD_DURATION_MEAN * MAX_SPEED_FACTOR) / speed) * spread
}

function starDelayFor(index: number, duration: number): number {
  const phase = PARTICLES[index]?.phase ?? 0
  const jitter = starHash01(index, 53) * 0.03
  return -((phase + jitter) % 1) * duration
}

export interface ReasoningSliderProps {
  value: ReasoningLevel
  supportedLevels: ReasoningLevel[]
  onChange: (next: ReasoningLevel) => void
  onPreviewChange?: (previewLevel: ReasoningLevel, pct: number) => void
  compact?: boolean
}

export const ReasoningSlider: React.FC<ReasoningSliderProps> = ({
  value,
  supportedLevels,
  onChange,
  onPreviewChange
}) => {
  const levels = useMemo(
    () => (supportedLevels.length > 0 ? supportedLevels : (['medium'] as ReasoningLevel[])),
    [supportedLevels]
  )
  const clamped = clampReasoningLevel(value, levels)
  const effectiveIdx = Math.max(0, levels.indexOf(clamped))
  const effectivePct = levels.length <= 1 ? (clamped === 'off' ? 0 : 1) : pctFromIndex(effectiveIdx, levels.length)

  const trackRef = useRef<HTMLDivElement>(null)
  const draggingRef = useRef(false)
  const [dragPct, setDragPct] = useState<number | null>(null)
  const dragPctRef = useRef<number | null>(null)

  const shownPct = dragPct !== null ? dragPct : effectivePct
  const shownIdx = dragPct !== null ? indexFromPct(dragPct, levels.length) : effectiveIdx
  const shownLevel = levels[shownIdx] ?? clamped
  const energy = energyForPct(shownPct)
  const energyOn = energy > 0
  const knobOffset = knobOffsetOf(shownPct)

  useEffect(() => {
    setDragPct(null)
    dragPctRef.current = null
  }, [value, levels.length])

  const pctAtClientX = useCallback((clientX: number): number | null => {
    const track = trackRef.current
    if (!track) return null
    const rect = track.getBoundingClientRect()
    const usable = rect.width - KNOB_RADIUS * 2
    if (!(usable > 0)) return null
    return clamp01((clientX - rect.left - KNOB_RADIUS) / usable)
  }, [])

  const updateDragFromClientX = useCallback(
    (clientX: number) => {
      const pct = pctAtClientX(clientX)
      if (pct === null) return
      dragPctRef.current = pct
      setDragPct(pct)
      const nextIdx = indexFromPct(pct, levels.length)
      const nextLvl = levels[nextIdx] ?? clamped
      onPreviewChange?.(nextLvl, pct)
    },
    [pctAtClientX, levels, clamped, onPreviewChange]
  )

  const finishDrag = useCallback(() => {
    if (!draggingRef.current) return
    draggingRef.current = false
    const finalPct = dragPctRef.current ?? effectivePct
    const snapIdx = indexFromPct(finalPct, levels.length)
    const nextLvl = levels[snapIdx] ?? clamped
    const snappedPct = levels.length <= 1 ? (nextLvl === 'off' ? 0 : 1) : pctFromIndex(snapIdx, levels.length)
    dragPctRef.current = null
    setDragPct(null)
    onPreviewChange?.(nextLvl, snappedPct)
    if (nextLvl !== clamped) {
      onChange(nextLvl)
    }
  }, [effectivePct, levels, clamped, onChange, onPreviewChange])

  useEffect(() => {
    const onGlobalUp = () => finishDrag()
    window.addEventListener('pointerup', onGlobalUp)
    window.addEventListener('pointercancel', onGlobalUp)
    return () => {
      window.removeEventListener('pointerup', onGlobalUp)
      window.removeEventListener('pointercancel', onGlobalUp)
    }
  }, [finishDrag])

  const starCount = Math.round(energy * PARTICLES.length)
  const starLayerOpacity = 0.6 + 0.4 * energy
  const positionSpeed = speedFor(shownPct)
  const fillBg = fillBackgroundForPct(shownPct)

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (levels.length <= 1) return
    let nextIdx: number | null = null
    if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') nextIdx = Math.max(0, shownIdx - 1)
    else if (e.key === 'ArrowRight' || e.key === 'ArrowUp') nextIdx = Math.min(levels.length - 1, shownIdx + 1)
    else if (e.key === 'Home') nextIdx = 0
    else if (e.key === 'End') nextIdx = levels.length - 1
    if (nextIdx === null) return
    e.preventDefault()
    e.stopPropagation()
    const nextLvl = levels[nextIdx]
    const nextPct = pctFromIndex(nextIdx, levels.length)
    onPreviewChange?.(nextLvl, nextPct)
    if (nextLvl !== clamped) onChange(nextLvl)
  }

  return (
    <div
      className="ces-inline"
      data-energy={energyOn ? '1' : '0'}
      style={{ '--ces-energy': String(energy) } as React.CSSProperties}
    >
      <div
        ref={trackRef}
        data-testid="ces-star-track"
        role="slider"
        tabIndex={0}
        aria-label="推理等级"
        aria-valuemin={0}
        aria-valuemax={Math.max(0, levels.length - 1)}
        aria-valuenow={shownIdx}
        aria-valuetext={REASONING_SHORT_LABELS[shownLevel]}
        className="ces-track"
        onPointerDown={(e) => {
          e.stopPropagation()
          draggingRef.current = true
          try {
            e.currentTarget.setPointerCapture(e.pointerId)
          } catch {
            // ignore synthetic event capture failure
          }
          updateDragFromClientX(e.clientX)
        }}
        onPointerMove={(e) => {
          if (!draggingRef.current) return
          e.stopPropagation()
          updateDragFromClientX(e.clientX)
        }}
        onPointerUp={(e) => {
          e.stopPropagation()
          finishDrag()
        }}
        onPointerCancel={() => finishDrag()}
        onKeyDown={handleKeyDown}
      >
        <div
          className="ces-fill"
          style={{
            width: knobOffset,
            background: fillBg,
            transition: draggingRef.current ? 'none' : 'width 0.16s cubic-bezier(0.22,1,0.36,1)'
          }}
        />
        <div
          className="ces-energy"
          style={{
            width: knobOffset,
            transition: draggingRef.current
              ? 'opacity 0.2s ease'
              : 'width 0.16s cubic-bezier(0.22,1,0.36,1), opacity 0.2s ease'
          }}
        >
          <div className="ces-energy__sweep" />
        </div>
        <div
          className="ces-stars"
          style={{
            width: knobOffset,
            opacity: starCount > 0 ? starLayerOpacity : 0,
            transition: draggingRef.current
              ? 'opacity 0.2s ease'
              : 'width 0.16s cubic-bezier(0.22,1,0.36,1), opacity 0.2s ease'
          }}
        >
          {PARTICLES.slice(0, starCount).map((p, s) => {
            const brightness = STARFIELD_MIN + (1 - STARFIELD_MIN) * starHash01(s, 61)
            const duration = starDurationFor(s, positionSpeed)
            const delay = starDelayFor(s, duration)
            return (
              <span
                key={`star-${s}`}
                className="ces-star"
                style={{
                  top: `${p.y}%`,
                  animationDuration: `${duration.toFixed(3)}s`,
                  animationDelay: `${delay.toFixed(3)}s`
                }}
              >
                <span
                  className="ces-star__dot"
                  style={{ '--ces-b': brightness.toFixed(3) } as React.CSSProperties}
                />
              </span>
            )
          })}
        </div>

        {levels.length > 1 &&
          levels.map((lvl, idx) => (
            <span
              key={lvl}
              className="ces-tick"
              data-on={idx <= shownIdx ? '1' : '0'}
              style={{ left: knobOffsetOf(pctFromIndex(idx, levels.length)) }}
            />
          ))}

        <div
          className="ces-knob"
          style={{
            left: knobOffset,
            transition: draggingRef.current ? 'none' : 'left 0.16s cubic-bezier(0.22,1,0.36,1)'
          }}
        />
      </div>
    </div>
  )
}
