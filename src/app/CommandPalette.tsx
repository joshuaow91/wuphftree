import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useSuspendBrowserViews } from '../lib/browserViewBus'
import { useRepos } from '../sidebar/useRepos'
import { useFlatSessions } from '../sidebar/useFlatSessions'
import { launchClaude } from '../lib/launchClaude'
import { sessionAlerts } from '../lib/sessionAlerts'
import { useAgentInfo } from '../lib/useAgentInfo'
import { terminalBus } from '../lib/terminalBus'
import { diffBus } from '../lib/diffBus'
import { Icon } from '../components/Icon'
import { useModalClose } from '../components/useModalClose'
import { chordTokens, shortcutFor } from '../lib/shortcuts'
import { relativeTime } from '../lib/time'
import { confirmDialog } from '../components/Confirm'

interface Cmd {
  id: string
  label: string
  group: string
  icon: string
  /** Chord tokens (e.g. ['⌘','1']) shown right-aligned when this command has a key. */
  keys?: string[]
  /** Right-aligned meta (e.g. relative last-active time) for session rows. */
  sub?: string
  /** Live agent status ('waiting' | 'busy' | …) — drives the live dot. */
  live?: string
  /** When present, the row shows a hover trash button that runs this. */
  onDelete?: () => void
  run: () => void
}

// The category header carries the group's icon; rows stay light on their own.
const GROUP_ICON: Record<string, string> = {
  Navigate: 'sidebar',
  Actions: 'rocket',
  Sessions: 'bot',
  Diffs: 'diff',
  Repos: 'branch'
}

// Commands that have a global keyboard shortcut — show its chord inline so the
// palette teaches the key right where you'd run the action. A tab maps to the
// nav-group key that lands on it.
const TAB_SHORTCUT: Record<string, string> = {
  terminals: 'nav-group-1',
  datadog: 'nav-group-2',
  mongo: 'nav-group-3'
}
const keysFor = (shortcutId: string | undefined): string[] | undefined => {
  const def = shortcutId ? shortcutFor(shortcutId) : undefined
  return def ? chordTokens(def.keys) : undefined
}

export function CommandPalette({
  tabs,
  navigate,
  scope = 'all',
  onClose
}: {
  tabs: { id: string; label: string }[]
  navigate: (tab: string) => void
  /** `sessions` narrows the palette to open sessions only (⌘P). */
  scope?: 'all' | 'sessions'
  onClose: () => void
}) {
  useSuspendBrowserViews() // native browser views paint over DOM — hide while open
  const { repos } = useRepos()
  const sessions = useFlatSessions()
  const agent = useAgentInfo()
  const [q, setQ] = useState('')
  const [sel, setSel] = useState(0)
  const listRef = useRef<HTMLDivElement>(null)

  const cmds = useMemo<Cmd[]>(() => {
    const out: Cmd[] = []
    for (const t of tabs)
      out.push({
        id: `tab:${t.id}`,
        label: `Go to ${t.label}`,
        group: 'Navigate',
        icon: 'sidebar',
        keys: keysFor(TAB_SHORTCUT[t.id]),
        run: () => navigate(t.id)
      })
    out.push({
      id: 'new-terminal',
      label: 'New terminal',
      group: 'Actions',
      icon: 'terminal',
      keys: keysFor('new-agent'),
      run: () => terminalBus.open({ cwd: repos[0]?.path ?? '~' })
    })
    for (const s of sessions.slice(0, 80))
      out.push({
        id: `resume:${s.sessionId}`,
        label: s.title,
        group: 'Sessions',
        icon: 'bot',
        sub: relativeTime(s.lastActivityAt),
        live: s.live?.status,
        onDelete: async () => {
          const ok = await confirmDialog({
            title: `Delete "${s.title}"?`,
            detail: s.cwd,
            confirmLabel: 'Delete',
            danger: true
          })
          if (ok) void window.api.claude.deleteSession(s.projectSlug, s.sessionId)
        },
        // Acknowledge here for the same reason the sidebar row and ⌘J do: resuming a
        // session IS reading it, and the palette reaches the "already open, just focus
        // it" branch of openTab, which never touches the alert. Without this the row
        // stayed unread after you'd opened it from here.
        run: () => {
          sessionAlerts.clear(s.sessionId)
          void launchClaude({
            providerId: s.providerId,
            cwd: s.cwd,
            resumeId: s.sessionId,
            label: s.title
          })
        }
      })
    for (const s of sessions.slice(0, 80))
      out.push({
        id: `diff:${s.sessionId}`,
        label: s.title,
        group: 'Diffs',
        icon: 'diff',
        run: () => diffBus.openModal(s.cwd, s.title)
      })
    for (const r of repos) {
      out.push({
        id: `claude:${r.path}`,
        label: `${agent.cli} in ${r.name}`,
        group: 'Repos',
        icon: 'bot',
        run: () => launchClaude({ cwd: r.path, label: r.name })
      })
      out.push({
        id: `changes:${r.path}`,
        label: `Changes · ${r.name}`,
        group: 'Repos',
        icon: 'diff',
        run: () => {
          diffBus.openTab(r.path)
          navigate('changes')
        }
      })
    }
    return out
  }, [tabs, navigate, repos, sessions, agent])

  const filtered = useMemo(() => {
    const scoped = scope === 'sessions' ? cmds.filter((c) => c.group === 'Sessions') : cmds
    const term = q.trim().toLowerCase()
    const list = term ? scoped.filter((c) => c.label.toLowerCase().includes(term)) : scoped
    return list.slice(0, 50)
  }, [cmds, q, scope])

  // Render grouped by category while keeping one flat index for keyboard nav —
  // each item carries its position in `filtered` so arrows and hover agree.
  const groups = useMemo(() => {
    const order: string[] = []
    const map = new Map<string, { cmd: Cmd; idx: number }[]>()
    filtered.forEach((c, idx) => {
      if (!map.has(c.group)) {
        map.set(c.group, [])
        order.push(c.group)
      }
      map.get(c.group)!.push({ cmd: c, idx })
    })
    return order.map((g) => ({ group: g, items: map.get(g)! }))
  }, [filtered])

  useEffect(() => setSel(0), [q])
  useEffect(() => {
    listRef.current?.querySelector('.cmd-row.sel')?.scrollIntoView({ block: 'nearest' })
  }, [sel])

  const { closing, close } = useModalClose(onClose)
  const run = (c: Cmd): void => {
    c.run()
    close()
  }

  return createPortal(
    <div
      className={`modal-backdrop cmd-backdrop${closing ? ' modal-exit' : ''}`}
      onMouseDown={close}
    >
      <div className="cmd-palette" onMouseDown={(e) => e.stopPropagation()}>
        <div className="app-search cmd-search">
          <Icon name="command" size={15} />
          <input
            autoFocus
            placeholder={
              scope === 'sessions'
                ? 'Jump to a session…'
                : 'Jump to a tab, session, repo… or run an action'
            }
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') {
                e.preventDefault()
                setSel((i) => Math.min(i + 1, filtered.length - 1))
              } else if (e.key === 'ArrowUp') {
                e.preventDefault()
                setSel((i) => Math.max(i - 1, 0))
              } else if (e.key === 'Enter') {
                e.preventDefault()
                if (filtered[sel]) run(filtered[sel])
              } else if (e.key === 'Escape') {
                close()
              }
            }}
          />
        </div>
        <div className="cmd-list" ref={listRef}>
          {filtered.length === 0 && <div className="cmd-empty">No matches.</div>}
          {groups.map((g) => (
            <div key={g.group} className="cmd-group-block">
              <div className="cmd-group-head">
                <Icon name={GROUP_ICON[g.group] ?? 'circle'} size={11} />
                {g.group}
              </div>
              {g.items.map(({ cmd, idx }) => (
                <div
                  key={cmd.id}
                  className={`cmd-row${idx === sel ? ' sel' : ''}`}
                  onMouseEnter={() => setSel(idx)}
                  onMouseDown={(e) => {
                    e.preventDefault()
                    run(cmd)
                  }}
                >
                  <span className="cmd-row-ico">
                    <Icon name={cmd.icon} size={14} />
                  </span>
                  <span className="cmd-label">{cmd.label}</span>
                  {cmd.live && (
                    <span
                      className={`cmd-live ${cmd.live}`}
                      title={`Live · ${cmd.live}`}
                      aria-label={`live: ${cmd.live}`}
                    />
                  )}
                  {cmd.sub && <span className="cmd-sub">{cmd.sub}</span>}
                  {cmd.keys && (
                    <span className="cmd-keys">
                      {cmd.keys.map((k, i) => (
                        <kbd key={i} className="sc-key">
                          {k}
                        </kbd>
                      ))}
                    </span>
                  )}
                  {cmd.onDelete && (
                    <button
                      className="cmd-del"
                      title="Delete session"
                      onMouseDown={(e) => {
                        e.preventDefault()
                        e.stopPropagation()
                        cmd.onDelete!()
                      }}
                    >
                      <Icon name="trash" size={13} />
                    </button>
                  )}
                </div>
              ))}
            </div>
          ))}
        </div>
      </div>
    </div>,
    document.body
  )
}
