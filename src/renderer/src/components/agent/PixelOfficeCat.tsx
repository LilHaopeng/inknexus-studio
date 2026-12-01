import React, { useMemo } from 'react'
import {
  LAUNCH_CAT_SEED,
  generatePixelCatTraits,
  type PixelCatTraits
} from '@shared/pixel-office'

export {
  LAUNCH_CAT_SEED,
  PIXEL_CAT_BREEDS,
  generatePixelCatTraits,
  type PixelCatAccessory,
  type PixelCatBreed,
  type PixelCatEarStyle,
  type PixelCatEyeColor,
  type PixelCatFurLength,
  type PixelCatTraits
} from '@shared/pixel-office'

interface PixelCatMarksProps {
  traits: PixelCatTraits
  state: 'nap' | 'sit' | 'alert'
}

const PixelCatFaceAndBody: React.FC<PixelCatMarksProps> = ({ traits, state }) => {
  const isLong = traits.furLength === 'long'
  const isFolded = traits.earStyle === 'folded'

  if (state === 'nap') {
    return (
      <g shapeRendering="crispEdges">
        {/* Curled sleeping cat body (16x12 local space) */}
        <rect x="2" y="6" width="12" height="5" fill={traits.primary} />
        <rect x="3" y="5" width="10" height="1" fill={traits.primary} />
        {isLong && (
          <>
            <rect x="1" y="7" width="1" height="3" fill={traits.primary} />
            <rect x="14" y="7" width="1" height="3" fill={traits.primary} />
          </>
        )}
        {/* Breed markings */}
        {(traits.breed === 'orange-tabby' ||
          traits.breed === 'brown-tabby' ||
          traits.breed === 'silver-tabby') && (
          <>
            <rect x="6" y="6" width="1" height="2" fill={traits.stripe} />
            <rect x="9" y="6" width="1" height="2" fill={traits.stripe} />
            <rect x="11" y="7" width="1" height="2" fill={traits.stripe} />
          </>
        )}
        {traits.breed === 'calico' && (
          <>
            <rect x="3" y="6" width="3" height="2" fill={traits.secondary} />
            <rect x="9" y="6" width="3" height="3" fill={traits.stripe} />
          </>
        )}
        {traits.breed === 'tuxedo' && (
          <>
            <rect x="3" y="9" width="3" height="2" fill={traits.belly} />
            <rect x="10" y="9" width="2" height="2" fill={traits.belly} />
          </>
        )}
        {traits.breed === 'siamese' && (
          <>
            <rect x="2" y="6" width="4" height="3" fill={traits.secondary} />
            <rect x="12" y="8" width="2" height="2" fill={traits.secondary} />
          </>
        )}
        {/* Sleeping head */}
        <rect x="2" y="4" width="5" height="4" fill={traits.breed === 'siamese' ? traits.secondary : traits.primary} />
        {/* Ears */}
        {isFolded ? (
          <>
            <rect x="2" y="3" width="2" height="1" fill={traits.primary} />
            <rect x="6" y="3" width="2" height="1" fill={traits.primary} />
          </>
        ) : (
          <>
            <rect x="2" y="2" width="1" height="2" fill={traits.breed === 'siamese' ? traits.secondary : traits.primary} />
            <rect x="6" y="2" width="1" height="2" fill={traits.breed === 'siamese' ? traits.secondary : traits.primary} />
          </>
        )}
        {/* Closed sleeping eye pixel */}
        <rect x="3" y="6" width="2" height="1" fill="#1E1B2E" />
        <rect x="4" y="7" width="1" height="1" fill={traits.nose} />
        {/* Accessory dot */}
        {traits.accessory === 'red-collar-bell' && (
          <>
            <rect x="6" y="8" width="2" height="1" fill="#EF4444" />
            <rect x="6" y="9" width="1" height="1" fill="#FACC15" />
          </>
        )}
        {traits.accessory === 'purple-bow' && <rect x="6" y="8" width="2" height="1" fill="#A855F7" />}
        {traits.accessory === 'blue-scarf' && <rect x="5" y="8" width="3" height="1" fill="#38BDF8" />}
        {/* Wagging curled tail */}
        <g className="pixel-cat-tail">
          <rect x="12" y="9" width="3" height="2" fill={traits.breed === 'siamese' ? traits.secondary : traits.primary} />
          {isLong && <rect x="14" y="8" width="2" height="2" fill={traits.secondary} />}
        </g>
        {/* Floating pixel Z */}
        <g className="pixel-zzz">
          <rect x="8" y="1" width="2" height="1" fill="#94A3B8" />
          <rect x="8" y="2" width="1" height="1" fill="#94A3B8" />
          <rect x="8" y="3" width="2" height="1" fill="#94A3B8" />
        </g>
      </g>
    )
  }

  const isAlert = state === 'alert'

  return (
    <g shapeRendering="crispEdges">
      {/* Tail */}
      <g className={isAlert ? 'pixel-cat-tail-alert' : 'pixel-cat-tail'}>
        <rect
          x="12"
          y={isAlert ? 3 : 6}
          width={isLong ? 3 : 2}
          height={isAlert ? 7 : 5}
          fill={traits.breed === 'siamese' ? traits.secondary : traits.primary}
        />
        <rect
          x="13"
          y={isAlert ? 2 : 5}
          width={isLong ? 2 : 1}
          height="2"
          fill={traits.breed === 'calico' ? traits.stripe : traits.secondary}
        />
      </g>

      {/* Body */}
      <rect x="4" y="7" width="8" height="6" fill={traits.primary} />
      {isLong && (
        <>
          <rect x="3" y="8" width="1" height="4" fill={traits.primary} />
          <rect x="12" y="8" width="1" height="4" fill={traits.primary} />
        </>
      )}
      {/* Belly / Tuxedo bib */}
      <rect x="6" y="8" width="4" height="5" fill={traits.belly} />
      {/* Breed body patches */}
      {(traits.breed === 'orange-tabby' ||
        traits.breed === 'brown-tabby' ||
        traits.breed === 'silver-tabby') && (
        <>
          <rect x="4" y="9" width="2" height="1" fill={traits.stripe} />
          <rect x="10" y="9" width="2" height="1" fill={traits.stripe} />
          <rect x="4" y="11" width="2" height="1" fill={traits.stripe} />
        </>
      )}
      {traits.breed === 'calico' && (
        <>
          <rect x="4" y="7" width="3" height="3" fill={traits.secondary} />
          <rect x="9" y="8" width="3" height="3" fill={traits.stripe} />
        </>
      )}
      {/* Paws */}
      <rect x="5" y="12" width="2" height="1" fill={traits.belly} />
      <rect x="9" y="12" width="2" height="1" fill={traits.belly} />

      {/* Head */}
      <rect x="3" y="2" width="10" height="6" fill={traits.primary} />
      {isLong && (
        <>
          <rect x="2" y="4" width="1" height="3" fill={traits.primary} />
          <rect x="13" y="4" width="1" height="3" fill={traits.primary} />
        </>
      )}

      {/* Breed facial markings */}
      {traits.breed === 'siamese' && <rect x="5" y="4" width="6" height="4" fill={traits.secondary} />}
      {traits.breed === 'tuxedo' && (
        <>
          <rect x="6" y="5" width="4" height="3" fill={traits.belly} />
          <rect x="7" y="4" width="2" height="1" fill={traits.belly} />
        </>
      )}
      {traits.breed === 'calico' && (
        <>
          <rect x="3" y="2" width="4" height="3" fill={traits.secondary} />
          <rect x="9" y="2" width="4" height="3" fill={traits.stripe} />
        </>
      )}
      {(traits.breed === 'orange-tabby' ||
        traits.breed === 'brown-tabby' ||
        traits.breed === 'silver-tabby') && (
        <>
          <rect x="7" y="2" width="2" height="2" fill={traits.stripe} />
          <rect x="5" y="2" width="1" height="1" fill={traits.stripe} />
          <rect x="10" y="2" width="1" height="1" fill={traits.stripe} />
        </>
      )}

      {/* Ears */}
      {isFolded ? (
        <>
          <rect x="3" y="1" width="3" height="1" fill={traits.breed === 'siamese' ? traits.secondary : traits.primary} />
          <rect x="10" y="1" width="3" height="1" fill={traits.breed === 'siamese' ? traits.secondary : traits.primary} />
        </>
      ) : (
        <>
          <rect x="3" y="0" width="2" height="2" fill={traits.breed === 'siamese' ? traits.secondary : traits.primary} />
          <rect x="11" y="0" width="2" height="2" fill={traits.breed === 'siamese' ? traits.secondary : traits.primary} />
          <rect x="4" y="1" width="1" height="1" fill={traits.earInner} />
          <rect x="11" y="1" width="1" height="1" fill={traits.earInner} />
        </>
      )}

      {/* Eyes */}
      <g className={isAlert ? undefined : 'pixel-cat-blink'}>
        <rect x="5" y="4" width="2" height="2" fill={traits.eyeLeft} />
        <rect x="9" y="4" width="2" height="2" fill={traits.eyeRight} />
        <rect x="5" y="4" width="1" height="1" fill="#0F172A" />
        <rect x="9" y="4" width="1" height="1" fill="#0F172A" />
      </g>

      {/* Nose */}
      <rect x="7" y="6" width="2" height="1" fill={traits.nose} />

      {/* Accessory */}
      {traits.accessory === 'red-collar-bell' && (
        <>
          <rect x="4" y="7" width="8" height="1" fill="#EF4444" />
          <rect x="7" y="8" width="2" height="1" fill="#FACC15" />
        </>
      )}
      {traits.accessory === 'purple-bow' && (
        <>
          <rect x="6" y="7" width="4" height="1" fill="#A855F7" />
          <rect x="7" y="8" width="2" height="1" fill="#C084FC" />
        </>
      )}
      {traits.accessory === 'blue-scarf' && (
        <>
          <rect x="4" y="7" width="8" height="1" fill="#38BDF8" />
          <rect x="9" y="8" width="2" height="2" fill="#0EA5E9" />
        </>
      )}

      {/* Alert pixel exclamation badge */}
      {isAlert && (
        <g className="pixel-alert-bounce">
          <rect x="7" y="-5" width="2" height="3" fill="#EF4444" />
          <rect x="7" y="-1" width="2" height="1" fill="#EF4444" />
        </g>
      )}
    </g>
  )
}

interface PixelOfficeCatProps {
  x: number
  y: number
  state: 'nap' | 'sit' | 'alert'
  traits?: PixelCatTraits
  seedOverride?: number
}

export const PixelOfficeCat: React.FC<PixelOfficeCatProps> = ({
  x,
  y,
  state,
  traits: passedTraits,
  seedOverride
}) => {
  const traits = useMemo(
    () => passedTraits ?? generatePixelCatTraits(seedOverride ?? LAUNCH_CAT_SEED),
    [passedTraits, seedOverride]
  )

  return (
    <g transform={`translate(${x}, ${y})`} shapeRendering="crispEdges">
      <title>{`监察哨 · ${traits.coatLabel}（${
        state === 'alert' ? '警觉巡查中！' : state === 'sit' ? '清醒巡视中' : '猫窝打盹中'
      }）`}</title>
      {/* Cozy pixel cat cushion bed */}
      <rect x="0" y="9" width="16" height="5" fill="#7C3AED" opacity="0.26" />
      <rect x="1" y="8" width="14" height="5" fill="#EDE9FE" />
      <rect x="2" y="9" width="12" height="3" fill="#DDD6FE" />
      <rect x="1" y="13" width="14" height="1" fill="#A78BFA" />
      <PixelCatFaceAndBody traits={traits} state={state} />
    </g>
  )
}

interface PixelOfficeCatAvatarProps {
  size?: number
  state?: 'working' | 'waiting' | 'stopped' | 'killed' | 'error'
  seedOverride?: number
  className?: string
}

export const PixelOfficeCatAvatar: React.FC<PixelOfficeCatAvatarProps> = ({
  size = 40,
  state = 'waiting',
  seedOverride,
  className = ''
}) => {
  const traits = useMemo(
    () => generatePixelCatTraits(seedOverride ?? LAUNCH_CAT_SEED),
    [seedOverride]
  )
  const catState: 'nap' | 'sit' | 'alert' = state === 'error' ? 'alert' : 'sit'

  return (
    <svg
      data-testid="paper-doll-avatar"
      data-role="monitor"
      width={size}
      height={size}
      viewBox="0 0 20 20"
      shapeRendering="crispEdges"
      className={`shrink-0 select-none ${className}`}
      aria-hidden="true"
    >
      <title>{`监察哨 · ${traits.coatLabel}`}</title>
      <rect x="0" y="0" width="20" height="20" rx="10" fill="#E2E8F0" />
      <rect x="1" y="1" width="18" height="18" rx="9" fill="#F1F5F9" stroke="#38BDF8" strokeWidth="0.8" />
      <g transform="translate(2, 3)">
        <PixelCatFaceAndBody traits={traits} state={catState} />
      </g>
    </svg>
  )
}
