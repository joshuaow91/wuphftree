import { useMemo, useRef } from 'react'
import { useClaudeProjects } from '../sidebar/useClaudeProjects'
import { useSettings } from '../lib/settingsStore'
import { launchClaude } from '../lib/launchClaude'
import { sessionAlerts } from '../lib/sessionAlerts'
import { useShortcut } from '../lib/shortcuts'

// Owns ⌘J / ⌘⇧J. Isolated in its own component so subscribing to the live
// project tree (which updates often) doesn't re-render the whole app shell.
//
// "Waiting" is the exact signal the sidebar shows as "Waiting for your answer"
// (s.live.status === 'waiting'), so ⌘J jumps to precisely those agents. It
// reuses launchClaude — the same path as clicking a sidebar row — so it focuses
// the session's open pane (no duplicate) or opens it, and switches to Sessions.
export function WaitingJump() {
  const { projects } = useClaudeProjects()
  const titles = useSettings()?.sessionTitles ?? {}

  const waiting = useMemo(() => {
    const out: { sessionId: string; cwd: string; title: string; providerId: 'claude' | 'codex' }[] =
      []
    for (const p of projects)
      for (const s of p.sessions)
        if (s.live?.status === 'waiting')
          out.push({
            sessionId: s.sessionId,
            cwd: s.cwd,
            title: titles[s.sessionId] ?? s.title,
            providerId: s.providerId
          })
    return out
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projects, JSON.stringify(titles)])

  const listRef = useRef(waiting)
  listRef.current = waiting
  const idx = useRef(-1)

  const jump = (dir: 1 | -1): void => {
    const list = listRef.current
    if (!list.length) return
    idx.current = (idx.current + dir + list.length) % list.length
    const t = list[idx.current]
    sessionAlerts.clear(t.sessionId)
    launchClaude({ providerId: t.providerId, cwd: t.cwd, resumeId: t.sessionId, label: t.title })
  }

  useShortcut('jump-next-waiting', () => jump(1), [])
  useShortcut('jump-prev-waiting', () => jump(-1), [])

  return null
}
