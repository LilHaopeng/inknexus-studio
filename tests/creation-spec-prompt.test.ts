import { describe, expect, it } from 'vitest'
import {
  buildSpecChangePrompt,
  buildWordCountDirective,
  buildWritingStyleDirective,
  formatWordCountLabel,
  getWritingStyleOptionsForMode,
  getWritingStyleOptionsWithSelection
} from '../src/shared/creation-spec'

describe('Creation spec summary formatting & auto-composed change prompt', () => {
  it('formats target word counts cleanly in Chinese wan-characters', () => {
    expect(formatWordCountLabel(10000)).toBe('1万字')
    expect(formatWordCountLabel(120000)).toBe('12万字')
    expect(formatWordCountLabel(15000)).toBe('1.5万字')
    expect(formatWordCountLabel(4500)).toBe('4500字')
  })

  it('builds structured spec-change prompt showing old -> new transitions and unchanged fields', () => {
    const prompt = buildSpecChangePrompt({
      prev: {
        mode: 'long-novel',
        subTemplate: 'long-webnovel',
        targetWordCount: 120000,
        reviewMode: 'single'
      },
      next: {
        mode: 'short-webnovel',
        subTemplate: 'short-flash',
        targetWordCount: 30000,
        reviewMode: 'single',
        writingStyle: 'custom',
        writingStyleCustom: ''
      },
      extraNote: '强化开篇悬疑反转节奏'
    })

    expect(prompt).toContain('【创作配置变更通知】')
    expect(prompt).toContain('长文小说 → 短篇网文')
    expect(prompt).toContain('商业连载长篇网文 → 超短篇脑洞')
    expect(prompt).toContain('12万字（允许上下浮动 ±10%） → 3万字（允许上下浮动 ±10%）')
    expect(prompt).toContain('体量约束：')
    expect(prompt).toContain('单独审查（保持不变）')
    expect(prompt).toContain('二次确认')
    expect(prompt).toContain('强化开篇悬疑反转节奏')
  })

  it('builds Skill-backed writing style directives and empty-custom fallback instructions', () => {
    const longStyles = getWritingStyleOptionsForMode('long-novel')
    expect(longStyles.some((s) => s.label === '冷硬白描')).toBe(true)
    expect(longStyles.some((s) => s.label === '清冷克制叙事')).toBe(true)
    expect(longStyles[longStyles.length - 1]?.id).toBe('custom')

    const presetDir = buildWritingStyleDirective('cold-sketch', '', 'long-novel')
    expect(presetDir).toContain('冷硬白描')
    expect(presetDir).toContain('Skill')

    const customFilled = buildWritingStyleDirective('custom', '晚清民俗志怪+冷幽默', 'long-novel')
    expect(customFilled).toContain('晚清民俗志怪+冷幽默')

    const customEmpty = buildWritingStyleDirective('custom', '   ', 'long-novel')
    expect(customEmpty).toContain('二次确认')
    expect(customEmpty).toContain('自主决定')
  })

  it('builds word count tolerance directives for +-10%, custom%, at-least, at-most, and unlimited', () => {
    expect(buildWordCountDirective(100000, 'pm-10')).toContain('±10%')
    expect(buildWordCountDirective(100000, 'pm-custom', 25)).toContain('±25%')
    expect(buildWordCountDirective(100000, 'at-least')).toContain('只允许更多')
    expect(buildWordCountDirective(100000, 'at-most')).toContain('不得超过')
    expect(buildWordCountDirective(100000, 'unlimited')).toContain('不设硬性上限')
  })

  it('preserves cross-mode writing style options so dropdowns never fall back to auto', () => {
    const opts = getWritingStyleOptionsWithSelection('short-webnovel', 'cold-sketch')
    expect(opts.some((o) => o.id === 'cold-sketch' && o.label === '冷硬白描')).toBe(true)
    const autoOpts = getWritingStyleOptionsWithSelection('short-webnovel', 'auto')
    expect(autoOpts.some((o) => o.id === 'cold-sketch')).toBe(false)
  })
})
