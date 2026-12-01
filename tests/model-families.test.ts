import { describe, expect, it } from 'vitest'
import {
  formatBackendShortName,
  formatModelDisplayName,
  groupModelsByFamily,
  inferDefaultReasoningLevels,
  parseModelEffortVariant,
  resolveExecutableModelId,
  stepDownReasoningLevel
} from '../src/shared/model-families'
import { API_PROVIDER_PRESETS } from '../src/main/bridge/api-presets'

describe('Model family collapsing and Codex-style reasoning variant resolution', () => {
  it('groups suffixed effort variants into a single base model family without stripping non-effort suffixes', () => {
    const raw = [
      'gemini-4-neon-high',
      'gemini-4-neon-xhigh',
      'gemini-4-neon-medium',
      'gemini-4-neon-low',
      'claude-opus-5-5-low',
      'claude-opus-5-5-medium',
      'claude-opus-5-5-high',
      'gpt-oss-120b-medium',
      'gemini-pro-orchestrator-neon',
      'qwen4-max'
    ]

    const families = groupModelsByFamily(raw)
    expect(families.map((f) => f.baseId)).toEqual([
      'gemini-4-neon',
      'claude-opus-5-5',
      'gpt-oss-120b',
      'gemini-pro-orchestrator-neon',
      'qwen4-max'
    ])

    expect(families[0].supportedLevels).toEqual(['low', 'medium', 'high', 'xhigh'])
    expect(families[1].supportedLevels).toEqual(['low', 'medium', 'high'])
    expect(families[2].supportedLevels).toEqual(['medium'])
    // qwen4-max must NOT have -max treated as effort suffix
    expect(parseModelEffortVariant('qwen4-max')).toEqual({ baseId: 'qwen4-max' })
  })

  it('infers per-model reasoning levels across Gemini 4 Carbon/Neon, Orchestrator, GLM-5.4, and user overrides', () => {
    const agyFamilies = groupModelsByFamily(
      ['gemini-4-neon-low', 'gemini-4-neon-xhigh', 'gemini-4-carbon-low', 'gemini-4-carbon-high', 'gemini-pro-orchestrator-neon'],
      ['low', 'medium', 'high', 'xhigh'],
      { backendId: 'agy-cli' }
    )
    expect(agyFamilies.find((f) => f.baseId === 'gemini-4-carbon')?.supportedLevels).toEqual(['low', 'high'])
    expect(agyFamilies.find((f) => f.baseId === 'gemini-pro-orchestrator-neon')?.supportedLevels).toEqual(['medium'])

    const googleFamilies = groupModelsByFamily(
      ['gemini-4-neon', 'gemini-4-carbon', 'gemini-3.8-flash'],
      ['low', 'medium', 'high', 'xhigh'],
      { backendId: 'api-google', presetThinkingSupport: 'effort' }
    )
    expect(googleFamilies.find((f) => f.baseId === 'gemini-4-neon')?.supportedLevels).toEqual(['low', 'medium', 'high', 'xhigh'])
    expect(googleFamilies.find((f) => f.baseId === 'gemini-4-carbon')?.supportedLevels).toEqual(['low', 'medium', 'high'])

    const zhipuFamilies = groupModelsByFamily(['glm-5.4', 'glm-4.5'], undefined, {
      backendId: 'api-zhipu',
      userOverrides: { 'api-zhipu::glm-4.5': ['off', 'high'] }
    })
    expect(zhipuFamilies.find((f) => f.baseId === 'glm-5.4')?.supportedLevels).toEqual(['low', 'high', 'max'])
    expect(zhipuFamilies.find((f) => f.baseId === 'glm-4.5')?.supportedLevels).toEqual(['off', 'high'])
  })

  it('resolves selected base model + reasoning level back to executable CLI model variant', () => {
    const raw = [
      'gemini-4-neon-low',
      'gemini-4-neon-medium',
      'gemini-4-neon-high',
      'gemini-4-neon-xhigh',
      'claude-opus-5-5-low',
      'claude-opus-5-5-medium',
      'claude-opus-5-5-high'
    ]

    expect(resolveExecutableModelId(raw, 'gemini-4-neon', 'max')).toBe('gemini-4-neon-xhigh')
    expect(resolveExecutableModelId(raw, 'gemini-4-neon', 'off')).toBe('gemini-4-neon-low')
    expect(resolveExecutableModelId(raw, 'claude-opus-5-5', 'max')).toBe('claude-opus-5-5-high')
    expect(resolveExecutableModelId(['gpt-6.2-astra', 'gpt-6.2-sol'], 'gpt-6.2-astra', 'high')).toBe('gpt-6.2-astra')
  })

  it('formats official and CLI display labels cleanly without modifying raw IDs', () => {
    expect(formatModelDisplayName('deepseek-chat')).toBe('DeepSeek-Chat')
    expect(formatModelDisplayName('deepseek-reasoner')).toBe('DeepSeek-Reasoner')
    expect(formatModelDisplayName('DeepSeek-V4.1-Flash')).toBe('DeepSeek-V4.1-Flash')
    expect(formatModelDisplayName('claude-sonnet-4-5')).toBe('Claude Sonnet 4.5')
    expect(formatModelDisplayName('gemini-2.5-pro-high')).toBe('Gemini 2.5 Pro')
    expect(formatModelDisplayName('gemini-2.5-pro-high', { 'gemini-2.5-pro': 'Gemini 2.5 Pro (Official)' })).toBe(
      'Gemini 2.5 Pro (Official)'
    )
    expect(formatModelDisplayName('gemini-4-neon-xhigh', { 'gemini-4-neon': 'Gemini 4 Neon (XHigh)' })).toBe(
      'Gemini 4 Neon'
    )
    expect(formatBackendShortName('dsh-cli')).toBe('DSH')
    expect(formatBackendShortName('api-deepseek')).toBe('DeepSeek')
  })

  it('infers 3-tier reasoning for Spark-X2.6 / Spark-X2.6-4B and steps down tiers cleanly', () => {
    expect(inferDefaultReasoningLevels('api-spark', 'spark-x2.6-4b')).toEqual(['off', 'low', 'high'])
    expect(inferDefaultReasoningLevels('api-spark', 'spark-x2.6')).toEqual(['off', 'low', 'high'])
    const sparkPreset = API_PROVIDER_PRESETS.find((p) => p.id === 'api-spark')
    expect(sparkPreset?.defaultSupportedReasoning).toEqual(['off', 'low', 'high'])
    expect(sparkPreset?.modelReasoningMap?.['spark-x2.6-4b']).toEqual(['off', 'low', 'high'])

    expect(stepDownReasoningLevel('high', ['off', 'low', 'high'])).toBe('low')
    expect(stepDownReasoningLevel('low', ['off', 'low', 'high'])).toBe('off')
    expect(stepDownReasoningLevel('off', ['off', 'low', 'high'])).toBeNull()
    expect(stepDownReasoningLevel('high', ['low', 'medium', 'high'])).toBe('medium')
    expect(stepDownReasoningLevel('low', ['low', 'medium', 'high'])).toBeNull()
  })
})
