import { describe, expect, it } from 'vitest'
import { normalizeInput } from '../../src/lib/url'

describe('browser URL normalization', () => {
  it('keeps an empty browser tab empty instead of opening a website', () => {
    expect(normalizeInput('')).toBe('about:blank')
    expect(normalizeInput('   ')).toBe('about:blank')
  })

  it('preserves typed domains and searches plain text', () => {
    expect(normalizeInput('example.com')).toBe('https://example.com')
    expect(normalizeInput('find this')).toBe('https://search.brave.com/search?q=find%20this')
  })
})
