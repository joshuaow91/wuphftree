import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ChevronDown } from 'lucide-react'
import type { DevStackEntry } from '@shared/types'

// Live tail of a dev stack's output in the right dock — so a failed start (port
// busy, build error) or a running server's requests are visible without leaving
// the app. Polls the already-captured buffer while open.
// Classify each line by log level and highlight timestamps/HTTP verbs so a wall
// of output is scannable — errors and warnings jump out, routine INFO recedes.
function levelOf(line: string): string {
  if (/\b(ERROR|SEVERE|Exception|FATAL)\b/.test(line)) return 'err'
  if (/\bWARN(ING)?\b/.test(line)) return 'warn'
  if (/\bINFO\b/.test(line)) return 'info'
  if (/\bDEBUG|TRACE\b/.test(line)) return 'debug'
  return ''
}
const LEVEL_RE = /\b(ERROR|SEVERE|FATAL|WARN(?:ING)?|INFO|DEBUG|TRACE)\b/
const TS_RE = /^(\d{1,2}:\d{2}:\d{2}[.,]\d{3})/
function colorize(text: string): JSX.Element[] {
  return text.split('\n').map((line, i) => {
    const level = levelOf(line)
    // Break the line into timestamp / level / rest so each can be styled.
    const ts = TS_RE.exec(line)
    let rest = ts ? line.slice(ts[0].length) : line
    const lv = LEVEL_RE.exec(rest)
    const before = lv ? rest.slice(0, lv.index) : rest
    const after = lv ? rest.slice(lv.index + lv[0].length) : ''
    return (
      <div key={i} className={`logs-line ${level}`}>
        {ts && <span className="lg-ts">{ts[0]}</span>}
        {before}
        {lv && <span className={`lg-lvl ${level}`}>{lv[0]}</span>}
        {after || (!ts && !lv ? line || '\u00a0' : '')}
      </div>
    )
  })
}

// `filterBranch` scopes the panel to one session's stacks by the ONE deterministic key:
// a running stack whose `branch` equals the session's branch (the live git branch of its
// cwd). So the per-session Logs tab shows exactly that feature's dashboard/server and
// nothing else. `null`/absent → no stacks (the session has no dev server of its own) —
// never a fall-through to "show everything".
export function LogsPanel({
  initialRepo,
  filterBranch,
  sel: selProp,
  onSel,
  hideTabs
}: {
  initialRepo?: string
  filterBranch?: string | null
  /** Controlled selection, when the tabs live somewhere else (a split-out pane puts
   *  them in its header). Uncontrolled and self-tabbed otherwise. */
  sel?: string
  onSel?: (cwd: string) => void
  hideTabs?: boolean
}) {
  const [stacks, setStacks] = useState<DevStackEntry[]>([])
  // Selection is a worktree cwd now (dev stacks are per-worktree), not a repo.
  const [selLocal, setSelLocal] = useState<string | undefined>(undefined)
  const sel = selProp !== undefined ? selProp : selLocal
  const setSel = onSel ?? setSelLocal
  const [log, setLog] = useState('')
  const bodyRef = useRef<HTMLPreElement>(null)
  // `pinned` drives the auto-follow (a ref, so a 1s log poll doesn't re-render on it);
  // `atEnd` drives the button (state, because it has to paint). Same fact, two shapes.
  const pinned = useRef(true)
  const [atEnd, setAtEnd] = useState(true)

  const scopeKey = filterBranch ?? ''
  // Track running stacks so the switcher only offers live ones. Scoped by BRANCH: a
  // stack belongs to this session iff its branch equals the session's branch. No branch
  // → no stacks (never a fall-through to all).
  useEffect(() => {
    let active = true
    const filt = (s: DevStackEntry[]): DevStackEntry[] =>
      s.filter((x) => x.running && !!filterBranch && x.branch === filterBranch)
    const load = (): void => {
      void window.api.devstack.state().then((s) => active && setStacks(filt(s)))
    }
    load()
    const off = window.api.devstack.onStatus?.((s) => setStacks(filt(s)))
    const iv = setInterval(load, 3000)
    return () => {
      active = false
      off?.()
      clearInterval(iv)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scopeKey])

  // Default to the requested repo's running instance, else the first running one.
  const current =
    (sel && stacks.some((s) => s.cwd === sel) ? sel : undefined) ??
    (initialRepo ? stacks.find((s) => s.repo === initialRepo)?.cwd : undefined) ??
    stacks[0]?.cwd

  useEffect(() => {
    if (!current) {
      setLog('')
      return
    }
    let active = true
    const load = (): void => {
      void window.api.devstack.logs(current).then((l) => active && setLog(l))
    }
    load()
    const iv = setInterval(load, 1000)
    return () => {
      active = false
      clearInterval(iv)
    }
  }, [current])

  // A log is read from its tail, so opening the panel — or switching to another
  // stack's tab — starts at the bottom. Without this the new tab inherits wherever you
  // had scrolled the previous one, dropping you into the middle of unrelated output.
  useLayoutEffect(() => {
    pinned.current = true
    setAtEnd(true)
    const el = bodyRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [current])

  // Layout, not effect: the DOM has to be measured after the new lines are laid out,
  // or scrollHeight is the PREVIOUS render's and the tail is left just off-screen.
  useLayoutEffect(() => {
    const el = bodyRef.current
    if (el && pinned.current) el.scrollTop = el.scrollHeight
  }, [log])

  const jumpToEnd = (): void => {
    const el = bodyRef.current
    if (!el) return
    el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' })
    pinned.current = true
    setAtEnd(true)
  }

  // Sliding pill behind the active log tab (mirrors the main nav's thumb).
  const tabsRef = useRef<HTMLDivElement>(null)
  const [thumb, setThumb] = useState<{ left: number; width: number } | null>(null)
  useLayoutEffect(() => {
    const el = tabsRef.current?.querySelector('.logs-tab.on') as HTMLElement | null
    setThumb(el ? { left: el.offsetLeft, width: el.offsetWidth } : null)
  }, [current, stacks.length])

  return (
    <div className="logs-panel">
      {/* The head only exists to hold the tabs — render it at all only when it has
          them, or it leaves an empty 32px bar with a border under a header that has
          already shown you the tabs. */}
      {!hideTabs && stacks.length > 0 && (
        <div className="logs-head">
          <div className="logs-tabs" ref={tabsRef}>
            {thumb && (
              <span className="logs-thumb" style={{ left: thumb.left, width: thumb.width }} />
            )}
            {stacks.map((s) => (
              <button
                key={s.cwd}
                className={`logs-tab${s.cwd === current ? ' on' : ''}`}
                onClick={() => setSel(s.cwd)}
                // Branch and port live in the tooltip, not the tab. The panel is
                // already scoped to one session, so every tab here is on that session's
                // branch — printing it on each one restated the same string three times
                // and wrapped the tabs onto three lines.
                title={`${s.repo} · ${s.branch ?? ''} · :${s.port}\n${s.cwd}`}
              >
                {s.repo.replace('example_', '')}
              </button>
            ))}
          </div>
        </div>
      )}
      {current ? (
        <div
          ref={bodyRef as unknown as React.RefObject<HTMLDivElement>}
          className="logs-body"
          onScroll={(e) => {
            const el = e.currentTarget
            const end = el.scrollHeight - el.scrollTop - el.clientHeight < 24
            pinned.current = end
            if (end !== atEnd) setAtEnd(end)
          }}
        >
          {log ? colorize(log) : 'Waiting for output…'}
        </div>
      ) : (
        <div className="logs-empty">
          No dev server running for this session — start it from Active Work.
        </div>
      )}
      {current && !atEnd && (
        <div className="logs-scrollend">
          <button
            type="button"
            className="cht-scrollend-btn"
            title="Scroll to end"
            aria-label="Scroll to end"
            onClick={jumpToEnd}
          >
            <ChevronDown size={14} />
            Scroll to end
          </button>
        </div>
      )}
    </div>
  )
}
