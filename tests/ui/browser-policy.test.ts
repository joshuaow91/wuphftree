import { mkdtempSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { describe, expect, it } from 'vitest'
import {
  assertSiteAllowed,
  assertExternalHttpUrl,
  isCurrentFaviconResult,
  normalizeDeviceOptions,
  uniqueDownloadPath
} from '../../electron/main/browser/browserPolicy'

describe('browser policy', () => {
  it('only hands HTTP pages to an external browser', () => {
    expect(assertExternalHttpUrl('https://example.com/path')).toBe('https://example.com/path')
    expect(() => assertExternalHttpUrl('file:///etc/passwd')).toThrow('file:')
    expect(() => assertExternalHttpUrl('custom://host/path')).toThrow('custom:')
    expect(() => assertExternalHttpUrl('about:blank')).toThrow('about:')
  })

  it('blocks disallowed origins for direct and event-driven navigation checks', () => {
    expect(() =>
      assertSiteAllowed('https://blocked.example/path', [], ['https://blocked.example'])
    ).toThrow('blocked')
    expect(() =>
      assertSiteAllowed('https://other.example/path', ['https://allowed.example'], [])
    ).toThrow('not been allowed')
    expect(() =>
      assertSiteAllowed('https://allowed.example/path', ['https://allowed.example'], [])
    ).not.toThrow()
    expect(() => assertSiteAllowed('file:///etc/passwd', [], [])).toThrow('file:')
    expect(() => assertSiteAllowed('custom://host/path', [], [])).toThrow('custom:')
    expect(() => assertSiteAllowed('about:blank', [], [])).not.toThrow()
  })

  it('allocates a browser-style filename instead of overwriting an existing download', () => {
    const directory = mkdtempSync(join(tmpdir(), 'wuphftree-download-'))
    writeFileSync(join(directory, 'report.pdf'), 'first')
    writeFileSync(join(directory, 'report (1).pdf'), 'second')
    expect(uniqueDownloadPath(join(directory, 'report.pdf'))).toBe(
      join(directory, 'report (2).pdf')
    )
    const reserved = new Set([join(directory, 'new.pdf')])
    expect(uniqueDownloadPath(join(directory, 'new.pdf'), reserved)).toBe(
      join(directory, 'new (1).pdf')
    )
  })

  it('normalizes malformed device emulation values before storing them', () => {
    expect(
      normalizeDeviceOptions({ enabled: true, width: -1, height: Number.NaN, scale: 99 })
    ).toEqual({ enabled: true, width: 240, height: 844, scale: 4 })
  })

  it('rejects a delayed favicon result after navigation changes the page', () => {
    expect(
      isCurrentFaviconResult(
        'https://first.example/page',
        'https://second.example/page',
        'https://first.example/favicon.ico'
      )
    ).toBe(false)
    expect(
      isCurrentFaviconResult(
        'https://second.example/page',
        'https://second.example/page',
        'https://second.example/favicon.ico'
      )
    ).toBe(true)
  })
})
