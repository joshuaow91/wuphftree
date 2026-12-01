import { existsSync } from 'fs'
import { basename, dirname, extname, join } from 'path'

export function assertSiteAllowed(
  url: string,
  allowedSites: string[],
  blockedSites: string[]
): void {
  const parsed = new URL(url)
  if (url === 'about:blank') return
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Browser access does not allow the ${parsed.protocol} protocol`)
  }
  const origin = parsed.origin
  if (blockedSites.includes(origin)) throw new Error(`Browser access is blocked for ${origin}`)
  if (allowedSites.length && !allowedSites.includes(origin)) {
    throw new Error(
      `Browser access has not been allowed for ${origin}. Add it in Browser settings.`
    )
  }
}

export function assertExternalHttpUrl(url: string): string {
  const parsed = new URL(url)
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`External browsers cannot open the ${parsed.protocol} protocol`)
  }
  return parsed.toString()
}

export function uniqueDownloadPath(path: string, reserved = new Set<string>()): string {
  if (!existsSync(path) && !reserved.has(path)) return path
  const extension = extname(path)
  const stem = basename(path, extension)
  const directory = dirname(path)
  let index = 1
  let candidate = join(directory, `${stem} (${index})${extension}`)
  while (existsSync(candidate) || reserved.has(candidate)) {
    candidate = join(directory, `${stem} (${++index})${extension}`)
  }
  return candidate
}

export function normalizeDeviceOptions(options: {
  enabled: boolean
  width: number
  height: number
  scale: number
}): { enabled: boolean; width: number; height: number; scale: number } {
  const finite = (value: number, fallback: number): number =>
    Number.isFinite(value) ? value : fallback
  return {
    enabled: Boolean(options.enabled),
    width: Math.min(2560, Math.max(240, Math.round(finite(options.width, 390)))),
    height: Math.min(2560, Math.max(240, Math.round(finite(options.height, 844)))),
    scale: Math.min(4, Math.max(1, finite(options.scale, 1)))
  }
}

export function isCurrentFaviconResult(
  requestedPageUrl: string,
  currentPageUrl: string,
  favicon: string | undefined
): favicon is string {
  return Boolean(favicon) && requestedPageUrl === currentPageUrl
}
