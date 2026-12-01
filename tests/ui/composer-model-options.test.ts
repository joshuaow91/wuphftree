import { describe, expect, it } from 'vitest'
import type { AgentModelOption } from '@shared/types'
import { buildModelOptions } from '../../src/chat/ChatComposer'

const model = (value: string, label: string, extra: Partial<AgentModelOption> = {}) =>
  ({ value, label, efforts: [], serviceTiers: [], ...extra }) as AgentModelOption

describe('buildModelOptions', () => {
  it('lists the models Claude reports, so a new release needs no code change', () => {
    const options = buildModelOptions('claude', [
      model('claude-opus-5-5', 'Opus 5.5'),
      model('claude-sonnet-5', 'Sonnet 5')
    ])

    expect(options.map((o) => o.value)).toEqual(['', 'claude-opus-5-5', 'claude-sonnet-5'])
    expect(options[0].label).toBe('Default')
    expect(options[1].label).toBe('Opus 5.5')
  })

  it('falls back to the static list when the lookup returns nothing', () => {
    const options = buildModelOptions('claude', [])

    expect(options.length).toBeGreaterThan(1)
    expect(options.map((o) => o.value)).toContain('claude-opus-5')
  })

  it('hides models flagged hidden', () => {
    const options = buildModelOptions('claude', [
      model('claude-opus-5-5', 'Opus 5.5'),
      model('claude-internal', 'Internal', { hidden: true })
    ])

    expect(options.map((o) => o.value)).toEqual(['', 'claude-opus-5-5'])
  })

  it('keeps the Codex retirement note', () => {
    const options = buildModelOptions('codex', [
      model('gpt-old', 'GPT Old', { upgradeModel: 'gpt-new', retirementAt: 1767225600 })
    ])

    expect(options[0].label).toBe('Account default')
    expect(options[1].description).toContain('Moves to gpt-new')
    expect(options[1].description).toContain('retires')
  })
})
