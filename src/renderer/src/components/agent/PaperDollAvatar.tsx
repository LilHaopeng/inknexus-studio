import React, { useMemo } from 'react'
import type { SwarmMemberRecord, SwarmMemberRole } from '@shared/types'
import { PixelOfficeCatAvatar } from './PixelOfficeCat'

/** Generated once per app launch so every run creates a fresh, playful cast of paper dolls. */
const LAUNCH_AVATAR_SEED = Math.floor(Math.random() * 0xffffffff) >>> 0

function hashStr(input: string): number {
  let h = 2166136261 >>> 0
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a |= 0
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export type PaperDollRole = SwarmMemberRole | 'monitor'

interface PaperDollAvatarProps {
  role: PaperDollRole
  memberId?: string
  avatarId?: string
  state?: SwarmMemberRecord['state']
  size?: number
  seedOverride?: number
  className?: string
}

export const SKIN_TONES = ['#FFE3D3', '#FAD4BE', '#F4C6A8', '#E9B493']
export const HAIR_COLORS = ['#2A2540', '#4A3248', '#1F2F46', '#6C3E38', '#4F446E', '#8A5A44']
export const ROLE_ACCENTS: Record<PaperDollRole, { bg1: string; bg2: string; outfit: string; accent: string }> = {
  coordinator: { bg1: '#EDE7FF', bg2: '#D8CCFA', outfit: '#6B4BD6', accent: '#A78BFA' },
  'world-architect': { bg1: '#E0F7F4', bg2: '#BCECE4', outfit: '#0F766E', accent: '#2DD4BF' },
  'outline-architect': { bg1: '#E0EEFF', bg2: '#C7DDFE', outfit: '#2563EB', accent: '#60A5FA' },
  writer: { bg1: '#F3E8FF', bg2: '#E3D0FF', outfit: '#7C3AED', accent: '#C084FC' },
  reviewer1: { bg1: '#DCFCE7', bg2: '#BBF7D0', outfit: '#059669', accent: '#34D399' },
  reviewer2: { bg1: '#FEF3C7', bg2: '#FDE68A', outfit: '#D97706', accent: '#FBBF24' },
  monitor: { bg1: '#E2E8F0', bg2: '#CBD5E1', outfit: '#334155', accent: '#38BDF8' }
}

export function getPaperDollVisualTraits(
  role: PaperDollRole,
  memberId = '',
  avatarId = '',
  seedOverride?: number
) {
  const baseSeed = seedOverride ?? LAUNCH_AVATAR_SEED
  const combined = (baseSeed ^ hashStr(`${role}:${memberId}:${avatarId}`)) >>> 0
  const rng = mulberry32(combined)
  const pick = <T,>(arr: T[]): T => arr[Math.floor(rng() * arr.length)]
  const roleHintNum = avatarId ? Number(avatarId.replace(/\D/g, '')) || 0 : 0
  return {
    skin: pick(SKIN_TONES),
    hair: pick(HAIR_COLORS),
    hairBackIdx: (Math.floor(rng() * 5) + roleHintNum) % 5,
    hairFrontIdx: Math.floor(rng() * 5),
    eyeStyleIdx: Math.floor(rng() * 4),
    browStyleIdx: Math.floor(rng() * 3),
    accessoryIdx: Math.floor(rng() * 6),
    blush: rng() > 0.25,
    palette: ROLE_ACCENTS[role] ?? ROLE_ACCENTS.writer,
    clipId: `pd_${role}_${combined.toString(36)}`
  }
}

export const PaperDollAvatar: React.FC<PaperDollAvatarProps> = ({
  role,
  memberId = '',
  avatarId = '',
  state = 'waiting',
  size = 40,
  seedOverride,
  className = ''
}) => {
  const traits = useMemo(
    () => getPaperDollVisualTraits(role, memberId, avatarId, seedOverride),
    [role, memberId, avatarId, seedOverride]
  )

  const palette = ROLE_ACCENTS[role] ?? ROLE_ACCENTS.writer
  const uid = traits.clipId

  if (role === 'monitor') {
    return (
      <PixelOfficeCatAvatar
        size={size}
        state={state}
        seedOverride={seedOverride}
        className={className}
      />
    )
  }

  // Back hair paths behind the head
  const renderBackHair = () => {
    switch (traits.hairBackIdx) {
      case 0: // Bob cut
        return <path d="M16 32 C15 17, 25 10, 32 10 C39 10, 49 17, 48 32 L47 46 L17 46 Z" fill={traits.hair} />
      case 1: // Long wave
        return <path d="M15 30 C14 14, 24 9, 32 9 C40 9, 50 14, 49 30 L51 54 C46 56, 42 54, 42 54 L22 54 C22 54, 18 56, 13 54 Z" fill={traits.hair} />
      case 2: // Twin buns
        return (
          <g fill={traits.hair}>
            <circle cx="15" cy="18" r="6.5" />
            <circle cx="49" cy="18" r="6.5" />
            <circle cx="32" cy="24" r="16" />
          </g>
        )
      case 3: // High ponytail
        return (
          <g fill={traits.hair}>
            <path d="M38 11 C49 8, 55 18, 52 33 C50 26, 46 21, 41 18 Z" />
            <circle cx="32" cy="24" r="15.5" />
          </g>
        )
      default: // Crisp short
        return <circle cx="32" cy="24" r="16" fill={traits.hair} />
    }
  }

  // Front bangs over forehead
  const renderFrontHair = () => {
    switch (traits.hairFrontIdx) {
      case 0: // Side-swept bangs
        return <path d="M17 24 C17 13, 25 9, 34 9 C42 9, 47 15, 47 24 C42 18, 35 16, 28 19 C23 21, 20 23, 17 24 Z" fill={traits.hair} />
      case 1: // Straight hime fringe
        return <path d="M17 23 C17 12, 24 9, 32 9 C40 9, 47 12, 47 23 L43 21 L39 23 L32 21 L25 23 L21 21 Z" fill={traits.hair} />
      case 2: // Curtained middle part
        return (
          <path
            d="M17 25 C17 13, 24 9, 32 9 C40 9, 47 13, 47 25 C43 21, 38 15, 32 14 C26 15, 21 21, 17 25 Z"
            fill={traits.hair}
          />
        )
      case 3: // Spiky energetic tuft
        return (
          <path
            d="M17 24 C17 13, 24 8, 32 9 C40 8, 47 13, 47 24 L43 19 L37 22 L33 16 L28 22 L22 18 Z"
            fill={traits.hair}
          />
        )
      default: // Soft rounded arch
        return <path d="M17 23 C18 12, 25 9, 32 9 C39 9, 46 12, 47 23 C41 19, 23 19, 17 23 Z" fill={traits.hair} />
    }
  }

  const renderEyes = () => {
    if (state === 'error') {
      return (
        <g stroke="#2C2338" strokeWidth="1.9" strokeLinecap="round">
          <path d="M22.5 27.5 L26.5 31.5 M26.5 27.5 L22.5 31.5" />
          <path d="M37.5 27.5 L41.5 31.5 M41.5 27.5 L37.5 31.5" />
        </g>
      )
    }
    switch (traits.eyeStyleIdx) {
      case 0: // Big sparkly
        return (
          <g>
            <ellipse cx="25" cy="29.5" rx="2.4" ry="2.8" fill="#231D34" />
            <ellipse cx="39" cy="29.5" rx="2.4" ry="2.8" fill="#231D34" />
            <circle cx="25.9" cy="28.5" r="0.9" fill="#FFFFFF" />
            <circle cx="39.9" cy="28.5" r="0.9" fill="#FFFFFF" />
          </g>
        )
      case 1: // Calm almond
        return (
          <g>
            <ellipse cx="25" cy="30" rx="2.5" ry="1.9" fill="#231D34" />
            <ellipse cx="39" cy="30" rx="2.5" ry="1.9" fill="#231D34" />
            <circle cx="25.8" cy="29.4" r="0.75" fill="#FFFFFF" />
            <circle cx="39.8" cy="29.4" r="0.75" fill="#FFFFFF" />
          </g>
        )
      case 2: // Cheerful curved
        return (
          <g fill="none" stroke="#231D34" strokeWidth="2" strokeLinecap="round">
            <path d="M22.5 30 Q25 27.2 27.5 30" />
            <path d="M36.5 30 Q39 27.2 41.5 30" />
          </g>
        )
      default: // Focused dots
        return (
          <g>
            <circle cx="25" cy="29.8" r="2.2" fill="#231D34" />
            <circle cx="39" cy="29.8" r="2.2" fill="#231D34" />
            <circle cx="25.6" cy="29" r="0.75" fill="#FFFFFF" />
            <circle cx="39.6" cy="29" r="0.75" fill="#FFFFFF" />
          </g>
        )
    }
  }

  const renderMouth = () => {
    if (state === 'error') {
      return <path d="M28.5 38 Q32 35.5 35.5 38" fill="none" stroke="#8C4949" strokeWidth="1.6" strokeLinecap="round" />
    }
    if (state === 'working') {
      return <ellipse cx="32" cy="36.8" rx="2.1" ry="1.5" fill="#D9737D" />
    }
    return <path d="M28.5 36.2 Q32 39 35.5 36.2" fill="none" stroke="#A85763" strokeWidth="1.7" strokeLinecap="round" />
  }

  const renderAccessory = () => {
    switch (traits.accessoryIdx) {
      case 0: // Round glasses
        return (
          <g fill="none" stroke="#475569" strokeWidth="1.25">
            <circle cx="25" cy="29.8" r="4.3" />
            <circle cx="39" cy="29.8" r="4.3" />
            <path d="M29.3 29.8 L34.7 29.8" />
          </g>
        )
      case 1: // Beret
        return (
          <path
            d="M17 16 C18 9, 29 5, 42 8 C47 9.5, 48 14, 44 16 C35 13, 25 13, 17 16 Z"
            fill={palette.outfit}
          />
        )
      case 2: // Studio headset
        return (
          <g>
            <path d="M16 29 C16 14, 48 14, 48 29" fill="none" stroke={palette.accent} strokeWidth="2.1" />
            <rect x="14" y="26" width="3.5" height="7" rx="1.5" fill={palette.outfit} />
            <rect x="46.5" y="26" width="3.5" height="7" rx="1.5" fill={palette.outfit} />
          </g>
        )
      case 3: // Hairclip
        return <rect x="40" y="16" width="6.5" height="2.4" rx="1.2" transform="rotate(-15 43 17)" fill={palette.accent} />
      default:
        return null
    }
  }

  return (
    <svg
      data-testid="paper-doll-avatar"
      data-role={role}
      width={size}
      height={size}
      viewBox="0 0 64 64"
      className={`shrink-0 select-none ${className}`}
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={`${uid}_bg`} x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor={palette.bg1} />
          <stop offset="100%" stopColor={palette.bg2} />
        </linearGradient>
        <clipPath id={`${uid}_clip`}>
          <circle cx="32" cy="32" r="30" />
        </clipPath>
      </defs>

      <circle cx="32" cy="32" r="30" fill={`url(#${uid}_bg)`} stroke={palette.accent} strokeWidth="1.6" />

      <g clipPath={`url(#${uid}_clip)`}>
        {/* Back hair layer */}
        {renderBackHair()}

        {/* Shoulders / outfit layer */}
        <path d="M13 64 C14 48, 22 44, 32 44 C42 44, 50 48, 51 64 Z" fill={palette.outfit} />
        <path d="M25 45 L32 52 L39 45" fill="#FFFFFF" opacity="0.88" />
        {/* Role emblem dot */}
        <circle cx="32" cy="54.5" r="2.2" fill={palette.accent} />

        {/* Neck */}
        <rect x="28" y="39" width="8" height="7" rx="3" fill={traits.skin} />

        {/* Head base */}
        <ellipse cx="32" cy="28" rx="14" ry="14.5" fill={traits.skin} />

        {/* Ears */}
        <circle cx="17.8" cy="29.5" r="2.6" fill={traits.skin} />
        <circle cx="46.2" cy="29.5" r="2.6" fill={traits.skin} />

        {/* Blush */}
        {traits.blush && (
          <g fill="#F48FB1" opacity="0.34">
            <ellipse cx="22.5" cy="33.2" rx="2.6" ry="1.4" />
            <ellipse cx="41.5" cy="33.2" rx="2.6" ry="1.4" />
          </g>
        )}

        {/* Eyebrows */}
        <g stroke={traits.hair} strokeWidth="1.4" strokeLinecap="round" fill="none" opacity="0.8">
          <path d={traits.browStyleIdx === 1 ? 'M22 25 L27.5 24.5' : 'M22 25 Q24.8 23.5 27.5 25'} />
          <path d={traits.browStyleIdx === 1 ? 'M36.5 24.5 L42 25' : 'M36.5 25 Q39.2 23.5 42 25'} />
        </g>

        {/* Eyes & Mouth */}
        {renderEyes()}
        {renderMouth()}

        {/* Front hair layer */}
        {renderFrontHair()}

        {/* Accessory */}
        {renderAccessory()}
      </g>
    </svg>
  )
}
