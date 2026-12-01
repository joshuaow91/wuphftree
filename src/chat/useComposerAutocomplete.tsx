import { useEffect, useRef, useState } from 'react'
import { Boxes, File as FileIcon, SquareTerminal } from 'lucide-react'
import type { AgentIntegrations } from '@shared/types'

// Inline autocomplete for the composer: @-mentions (files under the session cwd)
// and /-commands (client commands + SDK-advertised slash commands).
export interface AcCommand {
  name: string
  desc?: string
  /** Runs client-side (via onCommand) instead of being inserted to send. */
  client?: boolean
  /** Exact text inserted for provider-native commands such as Codex `$skill-name`. */
  insert?: string
}

interface AcItem {
  value: string
  label: string
  hint?: string
  group?: 'files' | 'plugins'
  iconUrl?: string
  client?: boolean
  insert?: string
}
interface AcState {
  kind: 'file' | 'command'
  start: number // index of the trigger char in the value
  query: string
  items: AcItem[]
  index: number
}

// An active @-mention: an '@' at a word boundary with no whitespace up to the caret.
function activeMention(value: string, caret: number): { start: number; query: string } | null {
  const m = /(?:^|\s)@([^\s@]*)$/.exec(value.slice(0, caret))
  if (!m) return null
  return { start: caret - m[1].length - 1, query: m[1] }
}

// An active /-command: the whole text up to the caret is "/<query>" (slash at start).
function activeCommand(value: string, caret: number): { query: string } | null {
  const m = /^\/([a-z0-9:_-]*)$/i.exec(value.slice(0, caret))
  return m ? { query: m[1] } : null
}

const baseName = (f: string): string => f.slice(f.lastIndexOf('/') + 1)

function filterFiles(files: string[], query: string): AcItem[] {
  if (!query)
    return files
      .slice(0, 20)
      .map((f) => ({ value: f, label: baseName(f), hint: f, group: 'files' }))
  const q = query.toLowerCase()
  const scored: { f: string; s: number }[] = []
  for (const f of files) {
    const bi = baseName(f).toLowerCase().indexOf(q)
    const pi = f.toLowerCase().indexOf(q)
    if (bi === -1 && pi === -1) continue
    scored.push({ f, s: bi === 0 ? 0 : bi > 0 ? 1 : 2 })
  }
  scored.sort((a, b) => a.s - b.s || a.f.length - b.f.length)
  return scored
    .slice(0, 20)
    .map(({ f }) => ({ value: f, label: baseName(f), hint: f, group: 'files' }))
}

function filterApps(apps: AgentIntegrations['apps'], query: string): AcItem[] {
  const q = query.toLowerCase()
  return apps
    .filter((app) => !q || app.name.toLowerCase().includes(q))
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((app) => ({
      value: app.callable ? app.id : `connect-app:${app.id}`,
      label: app.name,
      hint: app.description || (app.callable ? 'Use this plugin' : 'Connection required'),
      iconUrl: app.iconUrlDark || app.iconUrl,
      group: 'plugins' as const,
      client: !app.callable,
      insert: app.callable ? `[@${app.name}](plugin://${app.id}) ` : undefined
    }))
}

function filterCommands(cmds: AcCommand[], query: string): AcItem[] {
  const q = query.toLowerCase()
  return cmds
    .filter((c) => !q || c.name.toLowerCase().includes(q))
    .slice(0, 30)
    .map((c) => ({
      value: c.name,
      label: c.insert?.trim() || `/${c.name}`,
      hint: c.desc,
      client: c.client,
      insert: c.insert
    }))
}

export function useComposerAutocomplete({
  value,
  onChange,
  cwd,
  commands,
  onCommand,
  apps
}: {
  value: string
  onChange: (v: string) => void
  cwd: string
  commands: AcCommand[]
  onCommand: (name: string) => void
  apps: AgentIntegrations['apps']
}): {
  ref: React.RefObject<HTMLTextAreaElement>
  handleChange: (v: string, caret: number) => void
  handleCaret: () => void
  handleKeyDown: (e: React.KeyboardEvent) => boolean
  popover: React.ReactNode
} {
  const ref = useRef<HTMLTextAreaElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const files = useRef<string[]>([])
  const [ac, setAc] = useState<AcState | null>(null)

  // Keep the highlighted row visible as you arrow past the scroll edge.
  useEffect(() => {
    if (!ac) return
    const el = listRef.current?.querySelector(`[data-ac-index="${ac.index}"]`) as
      HTMLElement | undefined
    el?.scrollIntoView({ block: 'nearest' })
  }, [ac?.index, ac?.query, ac?.kind])

  // Prefetch the cwd's file list once so the first '@' is instant.
  useEffect(() => {
    let alive = true
    files.current = []
    void window.api.system
      .listFiles(cwd)
      .then((f) => {
        if (alive) files.current = f
      })
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [cwd])

  // Preserve the highlighted index across re-detects with the same query (so a
  // keyup after an arrow press doesn't snap the selection back to 0).
  const applyAc = (
    kind: 'file' | 'command',
    start: number,
    query: string,
    items: AcItem[]
  ): void => {
    if (!items.length) {
      setAc(null)
      return
    }
    setAc((prev) =>
      prev && prev.kind === kind && prev.query === query
        ? { ...prev, start, items, index: Math.min(prev.index, items.length - 1) }
        : { kind, start, query, items, index: 0 }
    )
  }
  const detect = (v: string, caret: number): void => {
    const cmd = activeCommand(v, caret)
    if (cmd) {
      applyAc('command', 0, cmd.query, filterCommands(commands, cmd.query))
      return
    }
    const men = activeMention(v, caret)
    if (men) {
      const matchingApps = filterApps(apps, men.query)
      const matchingFiles = filterFiles(files.current, men.query)
      applyAc('file', men.start, men.query, [
        ...matchingFiles.slice(0, matchingApps.length ? 8 : 20),
        ...matchingApps
      ])
      return
    }
    setAc(null)
  }

  const handleChange = (v: string, caret: number): void => detect(v, caret)
  const handleCaret = (): void => {
    const ta = ref.current
    if (ta) detect(ta.value, ta.selectionStart)
  }

  const replaceRange = (start: number, end: number, insert: string): void => {
    const ta = ref.current
    if (!ta) return
    const next = value.slice(0, start) + insert + value.slice(end)
    onChange(next)
    const pos = start + insert.length
    setAc(null)
    requestAnimationFrame(() => {
      ta.focus()
      ta.setSelectionRange(pos, pos)
    })
  }

  const select = (i: number): void => {
    if (!ac) return
    const it = ac.items[i]
    const ta = ref.current
    if (!it || !ta) return
    if (ac.kind === 'command') {
      // Replace the whole leading "/token", independent of caret position in it.
      const tokenEnd = value.match(/^\/[^\s]*/)?.[0].length ?? ta.selectionStart
      if (it.client) {
        onChange(value.slice(tokenEnd))
        setAc(null)
        onCommand(it.value)
        requestAnimationFrame(() => {
          ref.current?.focus()
          ref.current?.setSelectionRange(0, 0)
        })
        return
      }
      replaceRange(0, tokenEnd, it.insert ?? `/${it.value} `)
      return
    }
    if (it.client) {
      onChange(value.slice(0, ac.start) + value.slice(ta.selectionStart))
      setAc(null)
      onCommand(it.value)
      requestAnimationFrame(() => ref.current?.focus())
      return
    }
    replaceRange(ac.start, ta.selectionStart, it.insert ?? `@${it.value} `)
  }

  // Returns true when the keystroke was consumed by the open menu.
  const handleKeyDown = (e: React.KeyboardEvent): boolean => {
    if (!ac || !ac.items.length) return false
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      setAc((a) => a && { ...a, index: (a.index + 1) % a.items.length })
      return true
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault()
      setAc((a) => a && { ...a, index: (a.index - 1 + a.items.length) % a.items.length })
      return true
    }
    if ((e.key === 'Enter' || e.key === 'Tab') && !e.shiftKey && !e.nativeEvent.isComposing) {
      // Let Shift+Tab (mode cycle) and IME-confirm Enter fall through.
      e.preventDefault()
      select(ac.index)
      return true
    }
    if (e.key === 'Escape') {
      e.preventDefault()
      setAc(null)
      return true
    }
    return false
  }

  const popover =
    ac && ac.items.length ? (
      <div className="cmp-ac" role="listbox" ref={listRef}>
        {ac.items.map((it, i) => {
          const previousGroup = i > 0 ? ac.items[i - 1].group : undefined
          return (
            <div key={`${it.group ?? ac.kind}:${it.value}`}>
              {it.group && it.group !== previousGroup && (
                <div className="cmp-ac-section">{it.group === 'plugins' ? 'Plugins' : 'Files'}</div>
              )}
              <button
                data-ac-index={i}
                type="button"
                role="option"
                aria-selected={i === ac.index}
                className={`cmp-ac-item${i === ac.index ? ' on' : ''}`}
                onMouseEnter={() => setAc((a) => a && { ...a, index: i })}
                onMouseDown={(e) => {
                  e.preventDefault()
                  select(i)
                }}
              >
                {ac.kind === 'command' ? (
                  <SquareTerminal size={13} />
                ) : it.group === 'plugins' ? (
                  it.iconUrl ? (
                    <img className="cmp-ac-icon" src={it.iconUrl} alt="" />
                  ) : (
                    <Boxes size={13} />
                  )
                ) : (
                  <FileIcon size={13} />
                )}
                <span className="cmp-ac-label">
                  {it.group === 'plugins' ? `@${it.label}` : it.label}
                </span>
                {it.hint && <span className="cmp-ac-hint">{it.hint}</span>}
              </button>
            </div>
          )
        })}
      </div>
    ) : null

  return { ref, handleChange, handleCaret, handleKeyDown, popover }
}
