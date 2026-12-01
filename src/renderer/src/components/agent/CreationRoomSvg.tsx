import React, { useEffect, useMemo, useRef, useState } from 'react'
import type { SwarmBoardMessage, SwarmMemberRecord, SwarmMemberRole } from '@shared/types'
import { useI18n } from '../../i18n'
import { useStudioStore } from '../../store/useStudioStore'
import { getPaperDollVisualTraits } from './PaperDollAvatar'
import { LAUNCH_CAT_SEED, PixelOfficeCat, generatePixelCatTraits } from './PixelOfficeCat'

import {
  OFFICE_DESK_LAYOUT,
  OFFICE_DOOR_ENTRY,
  OFFICE_SEAT_OFFSET_Y,
  SLACKING_ACTIONS,
  SLACKING_LABELS,
  diffNewlySpawnedMemberIds,
  type IdleSlackingAction
} from '@shared/pixel-office'

export {
  diffNewlySpawnedMemberIds,
  OFFICE_DESK_LAYOUT,
  OFFICE_DOOR_ENTRY,
  OFFICE_SEAT_OFFSET_Y,
  type IdleSlackingAction
} from '@shared/pixel-office'

interface CreationRoomSvgProps {
  sessionId?: string
  members: SwarmMemberRecord[]
  boardMessages: SwarmBoardMessage[]
  activePlanFiles?: string[]
  selectedMemberId?: string | null
  onSelectMember?: (memberId: string) => void
}

interface PixelCharacterSpriteProps {
  role: SwarmMemberRole
  member: SwarmMemberRecord
  mode: 'walk' | 'working' | 'waiting' | 'error'
  slackingAction: IdleSlackingAction
  isDark: boolean
}

const PixelCharacterSprite: React.FC<PixelCharacterSpriteProps> = ({
  role,
  member,
  mode,
  slackingAction,
  isDark
}) => {
  const traits = useMemo(
    () => getPaperDollVisualTraits(role, member.id, member.avatarId),
    [role, member.id, member.avatarId]
  )

  // Local 16x22 coordinate space anchored around character bottom-center
  const isSleeping = mode === 'waiting' && slackingAction === 'sleep'
  const isCoffee = mode === 'waiting' && slackingAction === 'coffee'
  const isPhone = mode === 'waiting' && slackingAction === 'phone'
  const isStretch = mode === 'waiting' && slackingAction === 'stretch'

  return (
    <g shapeRendering="crispEdges" className={mode === 'walk' ? 'pixel-walk-bob' : undefined}>
      {/* Back hair for long styles */}
      {(traits.hairBackIdx === 0 || traits.hairBackIdx === 1) && (
        <rect x="-5" y="-16" width="10" height={traits.hairBackIdx === 1 ? 10 : 8} fill={traits.hair} />
      )}

      {/* Torso / Outfit */}
      {isSleeping ? (
        <>
          <rect x="-5" y="-7" width="10" height="5" fill={traits.palette.outfit} />
          <rect x="-2" y="-7" width="4" height="2" fill="#FFFFFF" opacity="0.8" />
        </>
      ) : (
        <>
          <rect x="-4" y="-9" width="8" height="7" fill={traits.palette.outfit} />
          <rect x="-1" y="-9" width="2" height="3" fill="#FFFFFF" opacity="0.88" />
          <rect x="-1" y="-5" width="2" height="2" fill={traits.palette.accent} />
        </>
      )}

      {/* Legs when walking */}
      {mode === 'walk' && (
        <>
          <rect x="-3" y="-2" width="2" height="3" fill="#334155" />
          <rect x="1" y="-2" width="2" height="3" fill="#1E293B" />
        </>
      )}

      {/* Head */}
      <g transform={isSleeping ? 'translate(0, 3)' : undefined}>
        <rect x="-4" y="-17" width="8" height="8" fill={traits.skin} />
        {/* Hair top & bangs */}
        <rect x="-4" y="-18" width="8" height="3" fill={traits.hair} />
        <rect x="-5" y="-17" width="1" height="4" fill={traits.hair} />
        <rect x="4" y="-17" width="1" height="4" fill={traits.hair} />
        {traits.hairBackIdx === 2 && (
          <>
            <rect x="-6" y="-19" width="2" height="2" fill={traits.hair} />
            <rect x="4" y="-19" width="2" height="2" fill={traits.hair} />
          </>
        )}
        {traits.hairBackIdx === 3 && <rect x="4" y="-18" width="2" height="4" fill={traits.hair} />}

        {/* Eyes */}
        {isSleeping ? (
          <>
            <rect x="-3" y="-13" width="2" height="1" fill="#1E1B2E" />
            <rect x="1" y="-13" width="2" height="1" fill="#1E1B2E" />
          </>
        ) : mode === 'error' ? (
          <>
            <rect x="-3" y="-14" width="2" height="2" fill="#EF4444" />
            <rect x="1" y="-14" width="2" height="2" fill="#EF4444" />
          </>
        ) : (
          <>
            <rect x="-3" y="-14" width="2" height="2" fill="#1E1B2E" />
            <rect x="1" y="-14" width="2" height="2" fill="#1E1B2E" />
            <rect x="-3" y="-14" width="1" height="1" fill="#FFFFFF" />
            <rect x="1" y="-14" width="1" height="1" fill="#FFFFFF" />
          </>
        )}

        {/* Accessory */}
        {traits.accessoryIdx === 0 && (
          <g fill="none" stroke="#475569" strokeWidth="0.6">
            <rect x="-3.5" y="-14.5" width="3" height="2.5" />
            <rect x="0.5" y="-14.5" width="3" height="2.5" />
          </g>
        )}
        {traits.accessoryIdx === 1 && (
          <rect x="-4" y="-19" width="8" height="2" fill={traits.palette.outfit} />
        )}
        {traits.accessoryIdx === 2 && (
          <>
            <rect x="-5" y="-15" width="1" height="3" fill={traits.palette.accent} />
            <rect x="4" y="-15" width="1" height="3" fill={traits.palette.accent} />
          </>
        )}
        {traits.accessoryIdx === 3 && (
          <rect x="2" y="-16" width="2" height="1" fill={traits.palette.accent} />
        )}
      </g>

      {/* Arms / Props by state */}
      {mode === 'working' && (
        <>
          <rect x="-6" y="-11" width="2" height="4" fill={traits.palette.outfit} className="pixel-type-a" />
          <rect x="4" y="-11" width="2" height="4" fill={traits.palette.outfit} className="pixel-type-b" />
          <rect x="-6" y="-12" width="2" height="1" fill={traits.skin} className="pixel-type-a" />
          <rect x="4" y="-12" width="2" height="1" fill={traits.skin} className="pixel-type-b" />
          {role === 'writer' && (
            <g className="pixel-steam">
              <rect x="-7" y="-21" width="1" height="1" fill="#C084FC" />
              <rect x="6" y="-22" width="1" height="1" fill="#38BDF8" />
            </g>
          )}
        </>
      )}

      {mode === 'walk' && (
        <>
          <rect x="-6" y="-8" width="2" height="4" fill={traits.palette.outfit} />
          <rect x="4" y="-8" width="2" height="4" fill={traits.palette.outfit} />
        </>
      )}

      {isCoffee && (
        <>
          <rect x="-6" y="-8" width="2" height="4" fill={traits.palette.outfit} />
          <rect x="4" y="-9" width="2" height="3" fill={traits.palette.outfit} />
          {/* Coffee mug */}
          <rect x="5" y="-11" width="3" height="3" fill="#FFFFFF" />
          <rect x="5" y="-11" width="3" height="1" fill="#78350F" />
          <g className="pixel-steam">
            <rect x="6" y="-14" width="1" height="2" fill={isDark ? '#E2E8F0' : '#FFFFFF'} />
          </g>
        </>
      )}

      {isPhone && (
        <>
          <rect x="-6" y="-8" width="2" height="4" fill={traits.palette.outfit} />
          <rect x="4" y="-9" width="2" height="3" fill={traits.palette.outfit} />
          {/* Glowing pixel smartphone */}
          <rect x="5" y="-13" width="3" height="4" fill="#0F172A" />
          <rect x="5" y="-12" width="2" height="2" fill="#38BDF8" className="pixel-screen-pulse" />
        </>
      )}

      {isStretch && (
        <>
          <rect x="-6" y="-15" width="2" height="6" fill={traits.palette.outfit} />
          <rect x="4" y="-15" width="2" height="6" fill={traits.palette.outfit} />
          <rect x="-6" y="-16" width="2" height="1" fill={traits.skin} />
          <rect x="4" y="-16" width="2" height="1" fill={traits.skin} />
        </>
      )}

      {isSleeping && (
        <g className="pixel-zzz">
          <rect x="4" y="-17" width="3" height="1" fill="#94A3B8" />
          <rect x="5" y="-16" width="1" height="1" fill="#94A3B8" />
          <rect x="4" y="-15" width="3" height="1" fill="#94A3B8" />
        </g>
      )}

      {mode === 'error' && (
        <g className="pixel-alert-bounce">
          <rect x="-1" y="-24" width="2" height="3" fill="#EF4444" />
          <rect x="-1" y="-20" width="2" height="1" fill="#EF4444" />
        </g>
      )}
    </g>
  )
}

export const CreationRoomSvg: React.FC<CreationRoomSvgProps> = React.memo(({
  sessionId,
  members,
  boardMessages,
  selectedMemberId,
  onSelectMember
}) => {
  const { t } = useI18n()
  const themeSetting = useStudioStore((s) => s.config?.theme ?? 'aurora-light')
  const [systemDark, setSystemDark] = useState<boolean>(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-color-scheme: dark)').matches
      : false
  )

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    const onChange = (ev: MediaQueryListEvent) => setSystemDark(ev.matches)
    setSystemDark(mq.matches)
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [])

  const isDark = themeSetting === 'aurora-dark' || (themeSetting === 'system' && systemDark)

  // Rotate idle slacking action every 11s (skip while window is hidden)
  const [slackingTick, setSlackingTick] = useState(0)
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return
      setSlackingTick((n) => (n + 1) % SLACKING_ACTIONS.length)
    }, 11000)
    return () => window.clearInterval(timer)
  }, [])

  // Track newly spawned members in the same session to trigger door + walk-in animation
  const prevSessionRef = useRef<string | undefined>(sessionId)
  const prevMemberIdsRef = useRef<Set<string>>(
    new Set(members.filter((m) => m.state !== 'killed').map((m) => m.id))
  )
  const doorTimerRef = useRef<number | null>(null)
  const walkTimersRef = useRef<Map<string, number>>(new Map())
  const [walkingIds, setWalkingIds] = useState<Set<string>>(new Set())
  const [doorOpen, setDoorOpen] = useState(false)

  const settleWalkingMember = (memberId: string) => {
    const existingTimer = walkTimersRef.current.get(memberId)
    if (existingTimer !== undefined) {
      window.clearTimeout(existingTimer)
      walkTimersRef.current.delete(memberId)
    }
    setWalkingIds((prev) => {
      if (!prev.has(memberId)) return prev
      const next = new Set(prev)
      next.delete(memberId)
      return next
    })
  }

  // Only reset and cancel animation timers when switching sessions or unmounting,
  // NOT on every streaming `members` array update!
  useEffect(() => {
    setDoorOpen(false)
    setWalkingIds(new Set())
    return () => {
      if (doorTimerRef.current !== null) {
        window.clearTimeout(doorTimerRef.current)
        doorTimerRef.current = null
      }
      for (const timer of walkTimersRef.current.values()) {
        window.clearTimeout(timer)
      }
      walkTimersRef.current.clear()
    }
  }, [sessionId])

  useEffect(() => {
    const spawned = diffNewlySpawnedMemberIds(
      prevSessionRef.current,
      sessionId,
      prevMemberIdsRef.current,
      members
    )
    prevSessionRef.current = sessionId
    prevMemberIdsRef.current = new Set(members.filter((m) => m.state !== 'killed').map((m) => m.id))

    if (spawned.length === 0) return

    setDoorOpen(true)
    if (doorTimerRef.current !== null) {
      window.clearTimeout(doorTimerRef.current)
    }
    doorTimerRef.current = window.setTimeout(() => {
      setDoorOpen(false)
      doorTimerRef.current = null
    }, 1100)

    setWalkingIds((prev) => {
      const next = new Set(prev)
      for (const id of spawned) next.add(id)
      return next
    })

    for (const id of spawned) {
      const prevWalkTimer = walkTimersRef.current.get(id)
      if (prevWalkTimer !== undefined) {
        window.clearTimeout(prevWalkTimer)
      }
      const timer = window.setTimeout(() => {
        walkTimersRef.current.delete(id)
        setWalkingIds((prev) => {
          if (!prev.has(id)) return prev
          const next = new Set(prev)
          next.delete(id)
          return next
        })
      }, 1650)
      walkTimersRef.current.set(id, timer)
    }
  }, [members, sessionId])

  const catTraits = useMemo(() => generatePixelCatTraits(LAUNCH_CAT_SEED), [])

  const memberByRole = useMemo(() => {
    const map = new Map<SwarmMemberRole, SwarmMemberRecord>()
    for (const m of members) {
      if (m.state !== 'killed') {
        map.set(m.role, m)
      }
    }
    return map
  }, [members])

  const latestMsg = boardMessages[boardMessages.length - 1]
  const monitorAlert =
    latestMsg?.fromRole === 'monitor' || members.some((m) => m.state === 'error')
  const workingMember = members.find((m) => m.state === 'working')
  const catState: 'nap' | 'sit' | 'alert' = monitorAlert
    ? 'alert'
    : workingMember
      ? 'sit'
      : 'nap'

  // Transient one-shot flight animation when Coordinator dispatches or members hand off/communicate (no persistent line)
  const prevLatestBoardIdRef = useRef<string | undefined>(latestMsg?.id)
  const pulseTimerRef = useRef<number | null>(null)
  const [activePulse, setActivePulse] = useState<{
    id: string
    fromX: number
    fromY: number
    toX: number
    toY: number
    isAlert: boolean
    durationMs: number
  } | null>(null)

  useEffect(() => {
    prevLatestBoardIdRef.current = boardMessages[boardMessages.length - 1]?.id
    setActivePulse(null)
    if (pulseTimerRef.current !== null) {
      window.clearTimeout(pulseTimerRef.current)
      pulseTimerRef.current = null
    }
    return () => {
      if (pulseTimerRef.current !== null) {
        window.clearTimeout(pulseTimerRef.current)
        pulseTimerRef.current = null
      }
    }
  }, [sessionId])

  useEffect(() => {
    const newest = boardMessages[boardMessages.length - 1]
    if (!newest || newest.id === prevLatestBoardIdRef.current) return
    prevLatestBoardIdRef.current = newest.id

    const senderDesk = OFFICE_DESK_LAYOUT.find((d) => d.role === newest.fromRole)
    const receiverDesk =
      newest.toRole !== 'all' && newest.toRole !== 'user'
        ? OFFICE_DESK_LAYOUT.find((d) => d.role === newest.toRole)
        : undefined
    if (!senderDesk || !receiverDesk || senderDesk.role === receiverDesk.role) return

    const durationMs = newest.fromRole === 'coordinator' ? 1200 : 1500
    if (pulseTimerRef.current !== null) {
      window.clearTimeout(pulseTimerRef.current)
    }
    setActivePulse({
      id: newest.id,
      fromX: senderDesk.x,
      fromY: senderDesk.y - 4,
      toX: receiverDesk.x,
      toY: receiverDesk.y - 4,
      isAlert: newest.fromRole === 'monitor',
      durationMs
    })
    pulseTimerRef.current = window.setTimeout(() => {
      setActivePulse(null)
      pulseTimerRef.current = null
    }, durationMs + 50)
  }, [boardMessages])

  const getRoleName = (role: SwarmMemberRole): string => {
    switch (role) {
      case 'coordinator':
        return t('role.coordinator')
      case 'world-architect':
        return t('role.world-architect')
      case 'outline-architect':
        return t('role.outline-architect')
      case 'writer':
        return t('role.writer')
      case 'reviewer1':
        return t('role.reviewer1')
      case 'reviewer2':
        return t('role.reviewer2')
    }
  }

  // Day/Night dynamic color palette
  const wallBg = isDark ? '#1D2036' : '#F4F1FA'
  const wallTrim = isDark ? '#323759' : '#DDD6EE'
  const floorBase = isDark ? '#25263B' : '#EFE2D0'
  const floorPlank = isDark ? '#2C2E47' : '#E5D3BC'
  const skyTop = isDark ? '#0B1026' : '#7DD3FC'
  const skyBottom = isDark ? '#1E1B4B' : '#E0F2FE'
  const deskTop = isDark ? '#785642' : '#D4A373'
  const deskFront = isDark ? '#5C3D2E' : '#B07D52'

  return (
    <div
      data-testid="creation-room-svg"
      data-day-night={isDark ? 'night' : 'day'}
      className="relative overflow-hidden rounded-xl border border-border/80 bg-surface-raised/90 p-1.5 shadow-inner"
    >
      <svg
        viewBox="0 0 320 222"
        className="h-auto w-full select-none"
        shapeRendering="crispEdges"
        role="img"
        aria-label={t('crew.roomTitle')}
      >
        <defs>
          <pattern id="ink_pixel_parquet" width="16" height="8" patternUnits="userSpaceOnUse">
            <rect
              x="0"
              y="0"
              width="16"
              height="8"
              fill={floorBase}
              className="office-day-night-transition"
            />
            <rect
              x="0"
              y="0"
              width="8"
              height="4"
              fill={floorPlank}
              className="office-day-night-transition"
            />
            <rect
              x="8"
              y="4"
              width="8"
              height="4"
              fill={floorPlank}
              className="office-day-night-transition"
            />
          </pattern>
          <linearGradient id="ink_office_sky" x1="0%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" stopColor={skyTop} className="office-day-night-transition" />
            <stop offset="100%" stopColor={skyBottom} className="office-day-night-transition" />
          </linearGradient>
        </defs>

        {/* Studio Floor */}
        <rect x="0" y="42" width="320" height="180" fill="url(#ink_pixel_parquet)" />

        {/* Back Wall */}
        <rect
          x="0"
          y="0"
          width="320"
          height="42"
          fill={wallBg}
          className="office-day-night-transition"
        />
        <rect
          x="0"
          y="40"
          width="320"
          height="3"
          fill={wallTrim}
          className="office-day-night-transition"
        />

        {/* Panoramic Left & Right Windows (Day/Night Animated Sky) */}
        {[14, 224].map((wx, wIdx) => (
          <g key={`win-${wx}`} transform={`translate(${wx}, 5)`}>
            {/* Window outer frame */}
            <rect x="0" y="0" width="82" height="31" fill={isDark ? '#334155' : '#C4B5FD'} className="office-day-night-transition" />
            <rect x="2" y="2" width="78" height="27" fill="url(#ink_office_sky)" />

            {/* Day Sun & Clouds */}
            <g
              style={{
                opacity: isDark ? 0 : 1,
                transform: isDark ? 'translateY(14px)' : 'translateY(0px)'
              }}
              className="office-day-night-transition"
            >
              {wIdx === 0 && (
                <>
                  <rect x="14" y="6" width="8" height="8" fill="#FACC15" />
                  <rect x="13" y="8" width="10" height="4" fill="#FDE047" />
                  <rect x="16" y="5" width="4" height="10" fill="#FDE047" />
                </>
              )}
              <g className="pixel-cloud">
                <rect x="42" y="10" width="14" height="4" fill="#FFFFFF" opacity="0.92" />
                <rect x="45" y="8" width="8" height="2" fill="#FFFFFF" opacity="0.92" />
              </g>
              {wIdx === 1 && (
                <g className="pixel-cloud">
                  <rect x="10" y="13" width="12" height="4" fill="#FFFFFF" opacity="0.88" />
                  <rect x="13" y="11" width="6" height="2" fill="#FFFFFF" opacity="0.88" />
                </g>
              )}
            </g>

            {/* Night Moon, Stars & City Skyline */}
            <g
              style={{
                opacity: isDark ? 1 : 0,
                transform: isDark ? 'translateY(0px)' : 'translateY(12px)'
              }}
              className="office-day-night-transition"
            >
              {wIdx === 1 && (
                <>
                  <rect x="56" y="5" width="7" height="7" fill="#FEF08A" />
                  <rect x="59" y="5" width="4" height="4" fill={skyTop} />
                </>
              )}
              <rect x="10" y="6" width="1" height="1" fill="#F8FAFC" className="pixel-star" />
              <rect x="28" y="9" width="1" height="1" fill="#E0E7FF" className="pixel-star" />
              <rect x="46" y="6" width="1" height="1" fill="#F8FAFC" className="pixel-star" />
              <rect x="68" y="13" width="1" height="1" fill="#E0E7FF" className="pixel-star" />
              {/* Distant pixel buildings */}
              <rect x="4" y="19" width="14" height="10" fill="#1E293B" />
              <rect x="20" y="16" width="12" height="13" fill="#0F172A" />
              <rect x="35" y="20" width="16" height="9" fill="#1E293B" />
              <rect x="54" y="17" width="12" height="12" fill="#0F172A" />
              <rect x="8" y="22" width="2" height="2" fill="#FBBF24" />
              <rect x="24" y="19" width="2" height="2" fill="#FBBF24" />
              <rect x="41" y="23" width="2" height="2" fill="#FDE047" />
              <rect x="59" y="21" width="2" height="2" fill="#FBBF24" />
            </g>

            {/* Window Crossbars */}
            <rect x="40" y="2" width="2" height="27" fill={isDark ? '#334155' : '#DDD6FE'} className="office-day-night-transition" />
            <rect x="2" y="16" width="78" height="2" fill={isDark ? '#334155' : '#DDD6FE'} className="office-day-night-transition" />
          </g>
        ))}

        {/* Diagonal Warm Sunlight Beams during Day */}
        <g style={{ opacity: isDark ? 0 : 0.14 }} className="office-day-night-transition">
          <polygon points="18,42 92,42 120,104 34,104" fill="#FEF08A" />
          <polygon points="228,42 302,42 316,104 244,104" fill="#FEF08A" />
        </g>

        {/* Central plan.md Pixel Whiteboard */}
        <g transform="translate(108, 4)">
          <rect x="0" y="0" width="104" height="34" fill={isDark ? '#334155' : '#A78BFA'} className="office-day-night-transition" />
          <rect x="2" y="2" width="100" height="30" fill={isDark ? '#1E293B' : '#FFFFFF'} className="office-day-night-transition" />
          {/* Board magnet pins */}
          <rect x="6" y="5" width="3" height="3" fill="#EF4444" />
          <rect x="95" y="5" width="3" height="3" fill="#10B981" />
          <text
            x="52"
            y="13"
            textAnchor="middle"
            fontSize="6.5"
            fontWeight="700"
            fill={isDark ? '#E2E8F0' : '#312E81'}
          >
            plan.md · 工作室白板
          </text>
          <text
            x="52"
            y="24"
            textAnchor="middle"
            fontSize="5.5"
            fill={isDark ? '#A78BFA' : '#6D28D9'}
          >
            {workingMember
              ? `${workingMember.displayName}: ${(workingMember.currentTaskTitle || t('crew.state.working')).slice(0, 14)}`
              : monitorAlert
                ? `${t('role.monitor')}: 发现异常提醒`
                : members.length === 0
                  ? '工位已备好 · 等待角色入场'
                  : `${members.filter((m) => m.state !== 'killed').length} 位成员就位`}
          </text>
        </g>

        {/* Left Bookshelf & Potted Plant */}
        <g transform="translate(6, 46)">
          <rect x="0" y="0" width="20" height="24" fill="#78350F" />
          <rect x="2" y="2" width="16" height="9" fill="#451A03" />
          <rect x="2" y="13" width="16" height="9" fill="#451A03" />
          <rect x="3" y="4" width="3" height="7" fill="#EC4899" />
          <rect x="7" y="5" width="3" height="6" fill="#3B82F6" />
          <rect x="11" y="3" width="3" height="8" fill="#10B981" />
          <rect x="4" y="15" width="3" height="7" fill="#F59E0B" />
          <rect x="8" y="14" width="4" height="8" fill="#8B5CF6" />
          <rect x="13" y="16" width="3" height="6" fill="#06B6D4" />
        </g>

        {/* Right Potted Plant */}
        <g transform="translate(294, 48)">
          <rect x="4" y="12" width="10" height="8" fill="#B45309" />
          <rect x="3" y="11" width="12" height="2" fill="#D97706" />
          <rect x="6" y="4" width="6" height="7" fill="#10B981" />
          <rect x="4" y="6" width="3" height="4" fill="#059669" />
          <rect x="11" y="5" width="3" height="4" fill="#34D399" />
          <rect x="8" y="2" width="2" height="4" fill="#34D399" />
        </g>

        {/* Coffee Machine Corner */}
        <g transform="translate(286, 108)">
          <rect x="0" y="8" width="24" height="12" fill={deskTop} className="office-day-night-transition" />
          <rect x="0" y="20" width="24" height="4" fill={deskFront} className="office-day-night-transition" />
          <rect x="4" y="0" width="12" height="10" fill="#475569" />
          <rect x="6" y="2" width="8" height="3" fill="#1E293B" />
          <rect x="8" y="6" width="4" height="3" fill="#FFFFFF" />
          <rect x="9" y="10" width="2" height="1" fill="#78350F" />
          <rect x="18" y="5" width="3" height="3" fill="#F8FAFC" />
          <g className="pixel-steam">
            <rect x="19" y="1" width="1" height="2" fill="#FFFFFF" />
          </g>
        </g>

        {/* Office Entrance Door (Left Wall) */}
        <g transform="translate(2, 112)">
          <rect x="0" y="0" width="18" height="32" fill={isDark ? '#475569' : '#94A3B8'} />
          {/* Warm hallway when door swings open */}
          <rect x="2" y="2" width="14" height="28" fill={doorOpen ? '#FDE68A' : isDark ? '#334155' : '#CBD5E1'} />
          {/* Door leaf */}
          <rect
            x="2"
            y="2"
            width={doorOpen ? 5 : 14}
            height="28"
            fill={isDark ? '#78350F' : '#B45309'}
            className="office-day-night-transition"
          />
          <rect x={doorOpen ? 5 : 12} y="15" width="2" height="2" fill="#FACC15" />
        </g>

        {/* Transient Inter-Desk Collaboration Pulse (One-shot Pixel Envelope, no persistent line) */}
        {activePulse && (
          <g key={activePulse.id}>
            <rect x="-3.5" y="-2.5" width="7" height="5" fill={activePulse.isAlert ? '#EF4444' : '#8B5CF6'} />
            <rect x="-2.5" y="-1.5" width="5" height="3" fill="#FFFFFF" />
            <rect x="-1.5" y="-0.5" width="3" height="1" fill={activePulse.isAlert ? '#FCA5A5' : '#C4B5FD'} />
            <animateMotion
              dur={`${activePulse.durationMs}ms`}
              repeatCount="1"
              fill="remove"
              path={`M ${activePulse.fromX} ${activePulse.fromY} Q 160 118 ${activePulse.toX} ${activePulse.toY}`}
            />
          </g>
        )}

        {/* 6 Permanent Office Desks (Always rendered; characters sit BELOW the desk in front of the monitor) */}
        {OFFICE_DESK_LAYOUT.map((desk, idx) => {
          const member = memberByRole.get(desk.role)
          const isPresent = Boolean(member)
          const isWalking = Boolean(member && walkingIds.has(member.id))
          const isWorking = member?.state === 'working' && !isWalking
          const isError = member?.state === 'error'
          const isSelected = Boolean(member && selectedMemberId === member.id)
          const roleLabel = getRoleName(desk.role)
          const slackAction = SLACKING_ACTIONS[(slackingTick + idx) % SLACKING_ACTIONS.length]

          const spriteMode: 'walk' | 'working' | 'waiting' | 'error' = isWalking
            ? 'walk'
            : isError
              ? 'error'
              : isWorking
                ? 'working'
                : 'waiting'

          const hoverLabel = !member
            ? `${roleLabel} · 空工位（未生成）`
            : isWalking
              ? `${member.displayName || roleLabel} · 推门入座中…`
              : isError
                ? `${member.displayName || roleLabel} · 运行异常`
                : isWorking
                  ? `${member.displayName || roleLabel} · ${
                      desk.role === 'writer'
                        ? '正在码字中'
                        : desk.role === 'coordinator'
                          ? '正在统筹派单'
                          : desk.role.startsWith('reviewer')
                            ? '正在审校核验'
                            : '正在推演设定'
                    }`
                  : `${member.displayName || roleLabel} · ${SLACKING_LABELS[slackAction]}`

          return (
            <g
              key={desk.role}
              onClick={() => {
                if (member && onSelectMember) onSelectMember(member.id)
              }}
              style={{ cursor: member ? 'pointer' : 'default' }}
            >
              <title>{hoverLabel}</title>

              {/* Desk & Forward-Facing Monitor (rendered BEHIND seated character) */}
              <g transform={`translate(${desk.x}, ${desk.y})`}>
                {/* Desk Tabletop & Front Panel */}
                <rect
                  x="-26"
                  y="-1"
                  width="52"
                  height="7"
                  fill={deskTop}
                  className="office-day-night-transition"
                />
                <rect
                  x="-26"
                  y="6"
                  width="52"
                  height="3"
                  fill={deskFront}
                  className="office-day-night-transition"
                />
                <rect x="-24" y="9" width="4" height="3" fill="#451A03" />
                <rect x="20" y="9" width="4" height="3" fill="#451A03" />

                {/* Monitor facing front/down toward character below desk */}
                <rect x="-3" y="-3" width="6" height="2" fill="#334155" />
                <rect x="-10" y="-15" width="20" height="12" fill="#1E293B" />
                <rect
                  x="-8"
                  y="-13"
                  width="16"
                  height="8"
                  fill={
                    !isPresent
                      ? '#0F172A'
                      : isError
                        ? '#991B1B'
                        : isWorking
                          ? '#0EA5E9'
                          : '#1E293B'
                  }
                />
                {/* Screen Content Pixels */}
                {isPresent && isWorking && (
                  <g className="pixel-screen-pulse">
                    <rect x="-7" y="-12" width="10" height="1" fill="#E0F2FE" />
                    <rect x="-7" y="-10" width="13" height="1" fill="#BAE6FD" />
                    <rect x="-7" y="-8" width="8" height="1" fill="#7DD3FC" />
                    <rect x="3" y="-8" width="3" height="2" fill={desk.deskAccent} />
                  </g>
                )}
                {isPresent && !isWorking && !isError && (
                  <rect x="-2" y="-10" width="4" height="2" fill={desk.deskAccent} opacity="0.65" />
                )}
                {isPresent && isError && (
                  <rect x="-1" y="-11" width="2" height="4" fill="#FCA5A5" />
                )}

                {/* Keyboard at lower edge of tabletop facing character */}
                <rect x="-7" y="3" width="14" height="2" fill={isDark ? '#475569' : '#E2E8F0'} />

                {/* Desk Lamp (auto lights up warmly at night) */}
                <rect x="16" y="-8" width="2" height="6" fill="#475569" />
                <rect x="14" y="-10" width="6" height="3" fill={isDark ? '#FACC15' : '#94A3B8'} className="office-day-night-transition" />
                {isDark && (
                  <polygon
                    points="14,-7 20,-7 24,5 10,5"
                    fill="#FEF08A"
                    opacity="0.22"
                    className="office-day-night-transition"
                  />
                )}
              </g>

              {/* Chair positioned BELOW desk, in front of monitor */}
              <g transform={`translate(${desk.x}, ${desk.y + OFFICE_SEAT_OFFSET_Y})`}>
                <rect x="-8" y="-10" width="16" height="8" fill={isDark ? '#334155' : '#64748B'} />
                <rect x="-6" y="-9" width="12" height="6" fill={isSelected ? '#7C3AED' : '#475569'} />
                <rect x="-7" y="-2" width="14" height="3" fill={isDark ? '#1E293B' : '#475569'} />
              </g>

              {/* Seated Character BELOW desk & in front of screen (render AFTER desk so never obscured) */}
              {isPresent && member && !isWalking && (
                <g transform={`translate(${desk.x}, ${desk.y + OFFICE_SEAT_OFFSET_Y})`}>
                  <PixelCharacterSprite
                    role={desk.role}
                    member={member}
                    mode={spriteMode}
                    slackingAction={slackAction}
                    isDark={isDark}
                  />
                </g>
              )}

              {/* Role Nameplate cleanly below seat */}
              <g transform={`translate(${desk.x}, ${desk.y})`}>
                <rect
                  x="-17"
                  y="22"
                  width="34"
                  height="6"
                  fill={isPresent ? (isDark ? '#1E1B2E' : '#FFFFFF') : isDark ? '#27273D' : '#E2E8F0'}
                  opacity={isPresent ? 0.92 : 0.72}
                />
                <text
                  x="0"
                  y="26.5"
                  textAnchor="middle"
                  fontSize="4.6"
                  fontWeight="700"
                  fill={isPresent ? (isDark ? '#EDE9FE' : '#1E1B2E') : '#94A3B8'}
                >
                  {desk.shortLabel}
                </text>
              </g>
            </g>
          )
        })}

        {/* Walking Characters Entering From Office Door */}
        {members
          .filter((m) => m.state !== 'killed' && walkingIds.has(m.id))
          .map((member) => {
            const targetDesk = OFFICE_DESK_LAYOUT.find((d) => d.role === member.role)
            if (!targetDesk) return null
            const style = {
              '--walk-start-x': `${OFFICE_DOOR_ENTRY.x}px`,
              '--walk-start-y': `${OFFICE_DOOR_ENTRY.y}px`,
              '--walk-to-x': `${targetDesk.x}px`,
              '--walk-to-y': `${targetDesk.y + OFFICE_SEAT_OFFSET_Y}px`
            } as React.CSSProperties

            return (
              <g
                key={`walk-${member.id}`}
                className="pixel-walk-in"
                style={style}
                onAnimationEnd={() => settleWalkingMember(member.id)}
              >
                <PixelCharacterSprite
                  role={member.role}
                  member={member}
                  mode="walk"
                  slackingAction="coffee"
                  isDark={isDark}
                />
              </g>
            )
          })}

        {/* Monitor Office Cat (Procedural Paper-Doll Pixel Cat) */}
        <g>
          <title>
            {`监察哨 · ${catTraits.coatLabel}（${
              catState === 'alert' ? '警觉巡查中' : catState === 'sit' ? '清醒值守中' : '猫窝打盹中'
            }）`}
          </title>
          <PixelOfficeCat x={286} y={194} state={catState} traits={catTraits} />
        </g>
      </svg>
    </div>
  )
})
CreationRoomSvg.displayName = 'CreationRoomSvg'
