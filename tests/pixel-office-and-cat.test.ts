import { describe, expect, it } from 'vitest'
import {
  OFFICE_DESK_LAYOUT,
  OFFICE_SEAT_OFFSET_Y,
  PIXEL_CAT_BREEDS,
  diffNewlySpawnedMemberIds,
  generatePixelCatTraits
} from '../src/shared/pixel-office'
import type { SwarmMemberRecord } from '../src/shared/types'

function makeMember(id: string, role: SwarmMemberRecord['role'], state: SwarmMemberRecord['state'] = 'waiting'): SwarmMemberRecord {
  return {
    id,
    role,
    displayName: role,
    avatarId: 'a1',
    state,
    selection: { backendId: 'api-deepseek', model: 'deepseek-flash', reasoning: 'high' },
    roundCount: 0,
    transcript: [],
    updatedAt: Date.now()
  }
}

describe('Pixel Office Cat & Walk-in Spawn Diff', () => {
  it('generates deterministic procedural cat traits across diverse coats and fur lengths', () => {
    const first = generatePixelCatTraits(123456)
    const second = generatePixelCatTraits(123456)
    expect(first).toEqual(second)
    expect(first.coatLabel.length).toBeGreaterThan(2)

    const seenBreeds = new Set<string>()
    const seenFur = new Set<string>()
    for (let s = 1; s <= 120; s++) {
      const t = generatePixelCatTraits(s * 7919)
      seenBreeds.add(t.breed)
      seenFur.add(t.furLength)
    }
    expect(seenBreeds.size).toBeGreaterThanOrEqual(PIXEL_CAT_BREEDS.length - 1)
    expect(seenFur.has('short')).toBe(true)
    expect(seenFur.has('long')).toBe(true)
  })

  it('triggers walk-in animation only for newly spawned members inside the same session', () => {
    const coord = makeMember('m_coord', 'coordinator')
    const writer = makeMember('m_writer', 'writer')
    const killedRev = makeMember('m_rev_dead', 'reviewer1', 'killed')

    // Switching sessions must not trigger walk-in for existing members
    expect(
      diffNewlySpawnedMemberIds('sess_1', 'sess_2', new Set(['m_coord']), [coord, writer])
    ).toEqual([])

    // Adding writer inside the same active session triggers walk-in for writer only
    expect(
      diffNewlySpawnedMemberIds(
        'sess_2',
        'sess_2',
        new Set(['m_coord']),
        [coord, writer, killedRev]
      )
    ).toEqual(['m_writer'])
  })

  it('positions coordinator top-center, world/outline/writer in row 1, reviewers in row 2 with seat offset below desk', () => {
    expect(OFFICE_SEAT_OFFSET_Y).toBeGreaterThan(0)
    const coord = OFFICE_DESK_LAYOUT.find((d) => d.role === 'coordinator')!
    const world = OFFICE_DESK_LAYOUT.find((d) => d.role === 'world-architect')!
    const outline = OFFICE_DESK_LAYOUT.find((d) => d.role === 'outline-architect')!
    const writer = OFFICE_DESK_LAYOUT.find((d) => d.role === 'writer')!
    const r1 = OFFICE_DESK_LAYOUT.find((d) => d.role === 'reviewer1')!
    const r2 = OFFICE_DESK_LAYOUT.find((d) => d.role === 'reviewer2')!

    expect(coord.x).toBe(160)
    expect(coord.y).toBeLessThan(world.y)
    expect(world.y).toBe(outline.y)
    expect(outline.y).toBe(writer.y)
    expect(world.x).toBeLessThan(outline.x)
    expect(outline.x).toBeLessThan(writer.x)
    expect(r1.y).toBe(r2.y)
    expect(r1.y).toBeGreaterThan(world.y)
    expect(r1.x).toBeLessThan(r2.x)
  })
})
