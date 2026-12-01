import { useSyncExternalStore } from 'react'
import type { ITheme } from '@xterm/xterm'
import rawThemes from './ghostty-themes.json'

export interface Theme {
  name: string
  bg: string
  fg: string
  cursor: string
  selection: string
  palette: string[] // 16 ANSI colors
}

export const THEMES = rawThemes as Theme[]
const byName = new Map(THEMES.map((t) => [t.name, t]))

export const DEFAULT_THEME = 'Catppuccin Mocha'

// ---- color helpers ----

function hexToRgb(h: string): [number, number, number] {
  const n = parseInt(h.slice(1), 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}
function rgbToHex(rgb: number[]): string {
  return (
    '#' +
    rgb
      .map((x) =>
        Math.max(0, Math.min(255, Math.round(x)))
          .toString(16)
          .padStart(2, '0')
      )
      .join('')
  )
}
function mix(a: string, b: string, t: number): string {
  const A = hexToRgb(a)
  const B = hexToRgb(b)
  return rgbToHex(A.map((x, i) => x + (B[i] - x) * t))
}
function luminance(h: string): number {
  const [r, g, b] = hexToRgb(h).map((x) => x / 255)
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
/** A theme is "dark" when its background is darker than mid-grey. */
export function isDarkTheme(t: Theme): boolean {
  return luminance(t.bg) < 0.5
}

// Map a Ghostty palette onto the app's CSS variables, coherently for light/dark.
function applyCssVars(t: Theme): void {
  const dark = luminance(t.bg) < 0.5
  const edge = dark ? '#000000' : '#ffffff'
  const deep = (amt: number): string => mix(t.bg, edge, amt)
  const r = document.documentElement.style
  const set = (k: string, v: string): void => r.setProperty(k, v)

  // Content surfaces are SOLID — text needs opaque ground to stay crisp. Glass
  // lives on the chrome tokens (--glass / --glass-thin) used by the sidebar,
  // titlebar and panels, not on the surfaces content sits on.
  set('--bg', t.bg)
  set('--bg-solid', t.bg)
  set('--bg-alt', deep(0.12))
  set('--bg-elevated', deep(0.28))
  // Chrome glass scales with --app-opacity: at 1 the sidebar/titlebar/panels are
  // effectively solid; lower lets the (theme-matched) window material through.
  // Content surfaces stay solid so text is always crisp.
  set(
    '--glass',
    `color-mix(in srgb, ${deep(0.12)} calc(var(--app-opacity, 0.9) * 100%), transparent)`
  )
  set(
    '--glass-thin',
    `color-mix(in srgb, ${deep(0.12)} calc(var(--app-opacity, 0.9) * 72%), transparent)`
  )
  set('--surface', mix(t.bg, t.fg, 0.1))
  set('--surface-hover', mix(t.bg, t.fg, 0.18))
  set('--overlay', mix(t.bg, t.fg, 0.42))
  // Hover/press overlays: a light film on dark themes, a dark film on light ones,
  // so the many rgba(255,255,255,…) assumptions get a theme-aware alternative.
  set('--film', dark ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.05)')
  set('--film-strong', dark ? 'rgba(255,255,255,0.1)' : 'rgba(0,0,0,0.08)')
  // Edges: light hairlines on dark themes, dark hairlines on light ones.
  set('--edge-lo', dark ? 'rgba(255,255,255,0.055)' : 'rgba(0,0,0,0.07)')
  set('--edge-hi', dark ? 'rgba(255,255,255,0.09)' : 'rgba(0,0,0,0.12)')
  set('--border', mix(t.bg, t.fg, 0.14))
  set('--text', t.fg)
  // Over a translucent surface the old 0.22/0.45 mixes washed out to unreadable —
  // the material sits behind the text, so secondary text needs more contrast.
  set('--text-dim', mix(t.fg, t.bg, 0.14))
  set('--text-faint', mix(t.fg, t.bg, 0.3))
  set('--accent', t.palette[4])
  set('--accent-dim', t.palette[6])
  set('--green', t.palette[2])
  set('--yellow', t.palette[3])
  set('--red', t.palette[1])
  set('--mauve', t.palette[5])
}

function withAlpha(hex: string, a: number): string {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim())
  if (!m || a >= 1) return hex
  const n = parseInt(m[1], 16)
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`
}

export function xtermTheme(t: Theme, opacity = 1): ITheme {
  const p = t.palette
  return {
    background: withAlpha(t.bg, opacity),
    foreground: t.fg,
    cursor: t.cursor,
    cursorAccent: t.bg,
    selectionBackground: t.selection,
    black: p[0],
    red: p[1],
    green: p[2],
    yellow: p[3],
    blue: p[4],
    magenta: p[5],
    cyan: p[6],
    white: p[7],
    brightBlack: p[8],
    brightRed: p[9],
    brightGreen: p[10],
    brightYellow: p[11],
    brightBlue: p[12],
    brightMagenta: p[13],
    brightCyan: p[14],
    brightWhite: p[15]
  }
}

// ---- store ----

let current: Theme = byName.get(DEFAULT_THEME) ?? THEMES[0]
const listeners = new Set<() => void>()

export const themeStore = {
  get: (): Theme => current,
  apply(name: string): void {
    const t = byName.get(name)
    if (!t) return
    current = t
    applyCssVars(t)
    // Match the native window material (under-window vibrancy) to the theme, so a
    // light theme gets a light frosted glass instead of the dark desktop bleeding
    // through.
    void window.api?.system?.setAppearance?.(luminance(t.bg) < 0.5)
    for (const l of listeners) l()
  },
  subscribe(l: () => void): () => void {
    listeners.add(l)
    return () => listeners.delete(l)
  }
}

export function useTheme(): Theme {
  return useSyncExternalStore(themeStore.subscribe, themeStore.get)
}
