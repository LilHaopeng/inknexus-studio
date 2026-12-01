import type { SwarmMemberRecord, SwarmMemberRole } from './types'

/** Shared launch seed so Monitor's office cat and board avatar match across the session. */
export const LAUNCH_CAT_SEED = Math.floor(Math.random() * 0xffffffff) >>> 0

export type PixelCatBreed =
  | 'orange-tabby'
  | 'white'
  | 'black'
  | 'brown-tabby'
  | 'tuxedo'
  | 'calico'
  | 'silver-tabby'
  | 'siamese'

export type PixelCatFurLength = 'short' | 'long'
export type PixelCatEarStyle = 'pointed' | 'folded'
export type PixelCatEyeColor = 'amber' | 'emerald' | 'sapphire' | 'heterochromia'
export type PixelCatAccessory = 'none' | 'red-collar-bell' | 'purple-bow' | 'blue-scarf'

export interface PixelCatTraits {
  breed: PixelCatBreed
  furLength: PixelCatFurLength
  earStyle: PixelCatEarStyle
  eyeColor: PixelCatEyeColor
  accessory: PixelCatAccessory
  coatLabel: string
  primary: string
  secondary: string
  stripe: string
  belly: string
  nose: string
  earInner: string
  eyeLeft: string
  eyeRight: string
}

function hashSeed(input: number): number {
  let h = (input ^ 2166136261) >>> 0
  h = Math.imul(h ^ (h >>> 16), 0x45d9f3b) >>> 0
  h = Math.imul(h ^ (h >>> 16), 0x45d9f3b) >>> 0
  return (h ^ (h >>> 16)) >>> 0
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

interface BreedSpec {
  breed: PixelCatBreed
  nameZh: string
  primary: string
  secondary: string
  stripe: string
  belly: string
  nose: string
  earInner: string
}

export const PIXEL_CAT_BREEDS: BreedSpec[] = [
  {
    breed: 'orange-tabby',
    nameZh: '橘猫',
    primary: '#F59E0B',
    secondary: '#FBBF24',
    stripe: '#C2410C',
    belly: '#FEF3C7',
    nose: '#FB7185',
    earInner: '#FDA4AF'
  },
  {
    breed: 'white',
    nameZh: '白猫',
    primary: '#F8FAFC',
    secondary: '#E2E8F0',
    stripe: '#CBD5E1',
    belly: '#FFFFFF',
    nose: '#FDA4AF',
    earInner: '#FECDD3'
  },
  {
    breed: 'black',
    nameZh: '黑猫',
    primary: '#1E293B',
    secondary: '#334155',
    stripe: '#0F172A',
    belly: '#334155',
    nose: '#475569',
    earInner: '#64748B'
  },
  {
    breed: 'brown-tabby',
    nameZh: '狸花猫',
    primary: '#927456',
    secondary: '#B49474',
    stripe: '#3F2E21',
    belly: '#EAE0D5',
    nose: '#9F6B60',
    earInner: '#D6A29B'
  },
  {
    breed: 'tuxedo',
    nameZh: '奶牛猫',
    primary: '#1F2937',
    secondary: '#F8FAFC',
    stripe: '#111827',
    belly: '#FFFFFF',
    nose: '#FDA4AF',
    earInner: '#FECDD3'
  },
  {
    breed: 'calico',
    nameZh: '三花猫',
    primary: '#FFFBF5',
    secondary: '#F97316',
    stripe: '#292524',
    belly: '#FFFFFF',
    nose: '#FB7185',
    earInner: '#FDA4AF'
  },
  {
    breed: 'silver-tabby',
    nameZh: '美短',
    primary: '#CBD5E1',
    secondary: '#94A3B8',
    stripe: '#334155',
    belly: '#F8FAFC',
    nose: '#E11D48',
    earInner: '#FDA4AF'
  },
  {
    breed: 'siamese',
    nameZh: '暹罗猫',
    primary: '#F5EAD7',
    secondary: '#5C4033',
    stripe: '#3E2723',
    belly: '#FFF8EC',
    nose: '#4E342E',
    earInner: '#8D6E63'
  }
]

const EYE_PALETTES: Record<PixelCatEyeColor, { left: string; right: string }> = {
  amber: { left: '#F59E0B', right: '#F59E0B' },
  emerald: { left: '#10B981', right: '#10B981' },
  sapphire: { left: '#38BDF8', right: '#38BDF8' },
  heterochromia: { left: '#38BDF8', right: '#F59E0B' }
}

export function generatePixelCatTraits(seed: number = LAUNCH_CAT_SEED): PixelCatTraits {
  const rng = mulberry32(hashSeed(seed))
  const spec = PIXEL_CAT_BREEDS[Math.floor(rng() * PIXEL_CAT_BREEDS.length)]
  const furLength: PixelCatFurLength = rng() > 0.48 ? 'long' : 'short'
  const earStyle: PixelCatEarStyle = rng() > 0.78 ? 'folded' : 'pointed'
  const eyeKeys: PixelCatEyeColor[] = ['amber', 'emerald', 'sapphire', 'heterochromia']
  const eyeColor = eyeKeys[Math.floor(rng() * eyeKeys.length)]
  const accKeys: PixelCatAccessory[] = ['none', 'red-collar-bell', 'purple-bow', 'blue-scarf']
  const accessory = accKeys[Math.floor(rng() * accKeys.length)]
  const eyes = EYE_PALETTES[eyeColor]

  const furPrefix = furLength === 'long' ? '长毛' : '短毛'
  const earSuffix = earStyle === 'folded' ? '折耳' : ''

  return {
    breed: spec.breed,
    furLength,
    earStyle,
    eyeColor,
    accessory,
    coatLabel: `${furPrefix}${earSuffix}${spec.nameZh}`,
    primary: spec.primary,
    secondary: spec.secondary,
    stripe: spec.stripe,
    belly: spec.belly,
    nose: spec.nose,
    earInner: spec.earInner,
    eyeLeft: eyes.left,
    eyeRight: eyes.right
  }
}

export interface DeskNode {
  role: SwarmMemberRole
  x: number
  y: number
  deskAccent: string
  shortLabel: string
}

export const OFFICE_SEAT_OFFSET_Y = 20
export const OFFICE_DOOR_ENTRY = { x: 16, y: 128 } as const

export const OFFICE_DESK_LAYOUT: DeskNode[] = [
  { role: 'coordinator', x: 160, y: 66, deskAccent: '#8B5CF6', shortLabel: '总管' },
  { role: 'world-architect', x: 74, y: 124, deskAccent: '#14B8A6', shortLabel: '世界观' },
  { role: 'outline-architect', x: 160, y: 124, deskAccent: '#3B82F6', shortLabel: '大纲' },
  { role: 'writer', x: 246, y: 124, deskAccent: '#A855F7', shortLabel: '作者' },
  { role: 'reviewer1', x: 112, y: 182, deskAccent: '#10B981', shortLabel: '审查1' },
  { role: 'reviewer2', x: 208, y: 182, deskAccent: '#F59E0B', shortLabel: '审查2' }
]

export type IdleSlackingAction = 'coffee' | 'sleep' | 'phone' | 'stretch'

export const SLACKING_ACTIONS: IdleSlackingAction[] = ['coffee', 'sleep', 'phone', 'stretch']
export const SLACKING_LABELS: Record<IdleSlackingAction, string> = {
  coffee: '喝咖啡摸鱼中',
  sleep: '趴桌打盹中',
  phone: '刷手机摸鱼中',
  stretch: '伸懒腰放空中'
}

export function diffNewlySpawnedMemberIds(
  prevSessionId: string | undefined,
  nextSessionId: string | undefined,
  prevMemberIds: Set<string>,
  nextMembers: SwarmMemberRecord[]
): string[] {
  if (!prevSessionId || prevSessionId !== nextSessionId) {
    return []
  }
  return nextMembers
    .filter((m) => m.state !== 'killed' && !prevMemberIds.has(m.id))
    .map((m) => m.id)
}
