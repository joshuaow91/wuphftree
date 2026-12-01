import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  Bot,
  ChevronUp,
  CircleAlert,
  FileCode2,
  FileText,
  Globe,
  GitPullRequest,
  Dog,
  Info,
  Pencil,
  Search,
  Terminal,
  type LucideIcon
} from 'lucide-react'
import type { WorkLogEntry } from './t3/timeline'
import { workLogEntryIsNotice } from './timelineRows'
import { ChatMarkdown } from './ChatMarkdown'
import { StructuredValue } from './StructuredValue'

// Renders one tool call as a compact one-liner (t3's SimpleWorkEntryRow model):
// `Heading · preview`, a per-kind icon, a status dot, and an expandable body.
// The collapsed line stays a one-liner so the timeline is scannable; the expanded
// body wears one of three AIcss treatments (by @kvnkld, aicss.dev):
//   · thinking-reasoning — a `Thought` disclosure over the model's reasoning
//   · web-search         — an animated meridian globe + rail-indented results
//   · file-diff          — a tinted +/- hunk for edit tools
// The full per-turn diff still lives in the Changed-files card; the hunk here is
// only the region this one edit replaced.

interface Input {
  type?: string
  file_path?: string
  path?: string
  imageUrl?: string
  content?: string
  old_string?: string
  new_string?: string
  edits?: { old_string?: string; new_string?: string }[]
  pattern?: string
  command?: string
  summary?: string
  query?: string
  url?: string
  details?: unknown
  prompt?: string
  model?: string | null
  reasoningEffort?: string | null
  senderThreadId?: string
  receiverThreadIds?: string[]
  agentThreadId?: string
  agentPath?: string
  agentsStates?: Record<string, unknown>
  status?: string
  durationLabel?: string
  provider?: string
}

function ViewedImage({ path }: { path: string }) {
  const [src, setSrc] = useState<string | null>(path.startsWith('data:') ? path : null)
  useEffect(() => {
    if (path.startsWith('data:')) {
      setSrc(path)
      return
    }
    let active = true
    void window.api.system.readFileDataUrl(path).then((value) => active && setSrc(value))
    return () => {
      active = false
    }
  }, [path])
  if (!src) return null
  return (
    <button
      type="button"
      className="cht-tool-image"
      title="Reveal image in Finder"
      onClick={(event) => {
        event.stopPropagation()
        void window.api.system.revealPath(path)
      }}
    >
      <img src={src} alt={`Viewed image ${path.split('/').pop() ?? ''}`} />
    </button>
  )
}

function AgentDetails({ input }: { input: Input }) {
  const receivers = input.receiverThreadIds ?? (input.agentThreadId ? [input.agentThreadId] : [])
  const states = input.agentsStates ?? {}
  return (
    <div className="cht-agent-detail">
      {(input.model || input.reasoningEffort) && (
        <div className="cht-agent-meta">
          {input.model && <span>{input.model}</span>}
          {input.reasoningEffort && <span>{input.reasoningEffort} effort</span>}
        </div>
      )}
      {input.prompt && <div className="cht-agent-prompt">{input.prompt}</div>}
      {receivers.map((id) => (
        <div className="cht-agent-node" key={id}>
          <span className={`cht-agent-state ${String(states[id] ?? input.status ?? 'running')}`} />
          <div>
            <strong>{input.agentPath || id}</strong>
            <small>{String(states[id] ?? input.status ?? 'running')}</small>
          </div>
        </div>
      ))}
      {input.senderThreadId && (
        <div className="cht-agent-parent">Parent · {input.senderThreadId}</div>
      )}
    </div>
  )
}

export type DiffRow = { t: 'ctx' | 'add' | 'del'; text: string }

// A compact replace-hunk diff from an edit's old→new region: trim the common
// head/tail, keep 2 lines of context. Used to reconstruct a turn's changed-files
// card from the transcript when no live git checkpoint exists (history replay).
function diffLines(oldStr: string, newStr: string): { rows: DiffRow[]; offset: number } {
  const a = oldStr.split('\n')
  const b = newStr.split('\n')
  let start = 0
  while (start < a.length && start < b.length && a[start] === b[start]) start++
  let endA = a.length
  let endB = b.length
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--
    endB--
  }
  const rows: DiffRow[] = []
  // How far into old_string the first rendered row sits. Added to the file line that
  // old_string itself starts at, this gives the hunk real file line numbers.
  const offset = Math.max(0, start - 2)
  for (let i = offset; i < start; i++) rows.push({ t: 'ctx', text: a[i] })
  for (let i = start; i < endA; i++) rows.push({ t: 'del', text: a[i] })
  for (let i = start; i < endB; i++) rows.push({ t: 'add', text: b[i] })
  for (let i = endA; i < Math.min(a.length, endA + 2); i++) rows.push({ t: 'ctx', text: a[i] })
  return { rows, offset }
}

// The diff a single edit tool produced, as rows.
//
// `firstLine` is the file line the first rendered row is on, when that is knowable:
// main resolves where old_string sits (input.startLine) and this adds the trim offset.
// A MultiEdit gets none — its hunks come from different places in the file and only
// the first one's position is known, so numbering the rest would be a guess.
export function editDiffRows(
  entry: WorkLogEntry
): { path: string; rows: DiffRow[]; firstLine?: number } | null {
  const kind = entry.toolTitle || entry.label
  const input = (entry.toolData ?? {}) as Input & { startLine?: number }
  const path = input.file_path ?? input.path
  if (!path) return null
  const rows: DiffRow[] = []
  let firstLine: number | undefined
  if (kind === 'Edit') {
    const d = diffLines(input.old_string ?? '', input.new_string ?? '')
    rows.push(...d.rows)
    if (input.startLine) firstLine = input.startLine + d.offset
  } else if (kind === 'MultiEdit' && Array.isArray(input.edits)) {
    for (const e of input.edits)
      rows.push(...diffLines(e.old_string ?? '', e.new_string ?? '').rows)
  } else if (kind === 'Write' && typeof input.content === 'string') {
    for (const text of input.content.split('\n')) rows.push({ t: 'add', text })
    firstLine = input.startLine ?? 1
  } else return null
  return { path, rows, firstLine }
}

export function editStats(entry: WorkLogEntry): { path: string; add: number; del: number } | null {
  const d = editDiffRows(entry)
  if (!d) return null
  let add = 0
  let del = 0
  for (const r of d.rows) {
    if (r.t === 'add') add++
    else if (r.t === 'del') del++
  }
  return { path: d.path, add, del }
}

function icon(entry: WorkLogEntry, kind: string): LucideIcon {
  if (entry.tone === 'error') return CircleAlert
  if (entry.tone === 'info') return Info
  if (kind === 'Agent') return Bot
  if (kind === 'Edit' || kind === 'Write' || kind === 'MultiEdit' || kind === 'NotebookEdit')
    return Pencil
  if (kind === 'Read') return FileText
  if (kind === 'WebFetch') return Globe
  if (kind === 'Grep' || kind === 'Glob' || kind === 'WebSearch') return Search
  return Terminal
}

function providerIcon(input: Input): LucideIcon | null {
  const provider = String(input.provider ?? '').toLowerCase()
  if (provider.includes('github')) return GitPullRequest
  if (provider.includes('datadog')) return Dog
  return null
}

function readableToolName(kind: string, input: Input): string {
  const provider = String(input.provider ?? '').trim()
  if (!provider) return kind
  const action = kind.includes('·') ? kind.split('·').slice(1).join('·').trim() : kind
  const readable = action.replace(/^browser_/, '').replaceAll('_', ' ')
  return `${provider} · ${readable}`
}

const REDUCED_MOTION =
  typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches

// The rotating meridian globe from AIcss `web-search` (@kvnkld). Six copies of one
// meridian path, phase-offset by a sixth of the cycle, read as a single spinning
// sphere. Only shown while a web tool is in flight; reduced motion gets the static
// wireframe (SMIL can't be stopped from CSS).
const MERIDIAN = {
  L: 'M6.057 11.565 C2.081 11.565 0.371 8.159 0.371 5.964 C0.371 3.642 2.152 0.329 6.05 0.329',
  ML: 'M6.012 11.55 C4.575 10.496 3.333 8.116 3.321 5.964 C3.307 3.399 4.974 0.977 6.012 0.329',
  MR: 'M6.012 11.55 C7.211 10.781 8.715 8.287 8.715 5.964 C8.715 3.399 7.24 1.233 6.012 0.329',
  R: 'M6.012 11.55 C9.677 11.55 11.65 8.487 11.65 5.964 C11.65 3.499 9.748 0.329 6.012 0.329'
}
const MERIDIAN_VALUES = [MERIDIAN.L, MERIDIAN.ML, MERIDIAN.MR, MERIDIAN.R, MERIDIAN.L].join(';')

function SearchGlobe() {
  return (
    <svg
      viewBox="0 0 12 12"
      width="13"
      height="13"
      fill="none"
      stroke="currentColor"
      strokeWidth="0.85"
      strokeLinecap="round"
      style={{ overflow: 'visible' }}
    >
      <circle cx="6" cy="6" r="5.7" opacity="0.9" />
      <line x1="0.3" y1="6" x2="11.7" y2="6" opacity="0.9" />
      {REDUCED_MOTION ? (
        <path d={MERIDIAN.ML} opacity="0.9" />
      ) : (
        ['0s', '-1.2s', '-2.4s', '-3.6s', '-4.8s', '-6s'].map((begin) => (
          <path key={begin} d={MERIDIAN.L} opacity="0">
            <animate
              attributeName="d"
              dur="7.2s"
              begin={begin}
              repeatCount="indefinite"
              calcMode="spline"
              keyTimes="0;0.25;0.5;0.75;1"
              keySplines="0.42 0 0.58 1;0.42 0 0.58 1;0.42 0 0.58 1;0.42 0 0.58 1"
              values={MERIDIAN_VALUES}
            />
            <animate
              attributeName="opacity"
              dur="7.2s"
              begin={begin}
              repeatCount="indefinite"
              calcMode="linear"
              keyTimes="0;0.05;0.7;0.75;1"
              values="0;0.9;0.9;0;0"
            />
          </path>
        ))
      )}
    </svg>
  )
}

// Height the reasoning viewport caps at, and the soft fade at each capped edge.
const THINK_MAX_H = 180
const THINK_FADE = 16

// The AIcss `thinking-reasoning` disclosure.
//
// While the entry is STILL RECEIVING chunks it opens itself and follows the text, the
// way the terminal shows reasoning as it arrives; when the turn moves on it folds back
// to the "Thought · N words" summary. Folding it the whole time is what made the chat
// look like it was doing less than the TUI for the same work.
//
// `live` only forces it open — a manual toggle still wins afterwards, so collapsing a
// long ramble mid-stream sticks.
function ThinkingRow({ entry, live }: { entry: WorkLogEntry; live?: boolean }) {
  const [open, setOpen] = useState(!!live)
  const wasLive = useRef(!!live)
  useEffect(() => {
    // Open on the transition into live; leave the user's choice alone otherwise.
    if (live && !wasLive.current) setOpen(true)
    wasLive.current = !!live
  }, [live])
  const [fade, setFade] = useState({ top: false, bottom: false })
  const viewRef = useRef<HTMLDivElement>(null)

  const detail = (entry.detail ?? '').trim()
  const paragraphs = detail.split(/\n{2,}/).filter(Boolean)
  const words = detail ? detail.split(/\s+/).length : 0

  const measure = (): void => {
    const el = viewRef.current
    if (!el) return
    setFade({
      top: el.scrollTop > 1,
      bottom: el.scrollTop + el.clientHeight < el.scrollHeight - 1
    })
  }
  useLayoutEffect(() => {
    if (open) measure()
  }, [open])

  // While it streams, keep the newest reasoning in view — the viewport caps at 180px, so
  // without this a long thought scrolls its own tail out of sight and the row looks
  // frozen on its opening sentence.
  useLayoutEffect(() => {
    const el = viewRef.current
    if (!live || !open || !el) return
    el.scrollTop = el.scrollHeight
    measure()
  }, [live, open, detail])

  if (!detail) return null

  const mask = `linear-gradient(to bottom, transparent 0, #000 ${
    fade.top ? THINK_FADE : 0
  }px, #000 calc(100% - ${fade.bottom ? THINK_FADE : 0}px), transparent 100%)`

  return (
    <div className="cht-think">
      <button
        type="button"
        className="cht-think-head"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <span className="cht-think-label">
          <span className="cht-think-verb">Thought</span> · {words} word
          {words === 1 ? '' : 's'}
        </span>
        <ChevronUp size={12} className="cht-think-car" />
      </button>
      <div className={`cht-think-collapsible${open ? '' : ' collapsed'}`}>
        <div className="cht-think-inner">
          <div
            ref={viewRef}
            className="cht-think-view"
            style={{ maxHeight: THINK_MAX_H, WebkitMaskImage: mask, maskImage: mask }}
            onScroll={measure}
          >
            <div className="cht-think-stream">
              {paragraphs.map((p, i) => (
                <p key={i} className="cht-think-sentence">
                  {p}
                </p>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}

const short = (p?: string): string | undefined => (p ? p.split('/').slice(-2).join('/') : undefined)

// Raw expandable body: command + output.
function toolBody(entry: WorkLogEntry): string | null {
  const input = (entry.toolData ?? {}) as Input
  const details =
    typeof input.details === 'string'
      ? input.details
      : input.details == null
        ? null
        : JSON.stringify(input.details, null, 2)
  return (
    [entry.command && `$ ${entry.command}`, details, entry.detail].filter(Boolean).join('\n\n') ||
    null
  )
}

// The hunk one edit tool replaced, in the AIcss `file-diff` treatment: a tinted row
// per line with a left accent bar and a sign column. There are no line numbers —
// `editDiffRows` reconstructs the hunk from the tool's old/new strings and has no
// file offsets to show, so the original's two number gutters are dropped rather
// than faked.
const DIFF_ROW_CAP = 200

/** The two gutters a unified diff carries: a context line advances both sides, a
 *  deletion only the old, an addition only the new. Null when the hunk's position in
 *  the file is unknown — blank columns beat invented ones. */
function lineNumbers(rows: DiffRow[], firstLine?: number): { old?: number; new?: number }[] | null {
  if (!firstLine) return null
  let o = firstLine
  let n = firstLine
  return rows.map((r) =>
    r.t === 'ctx' ? { old: o++, new: n++ } : r.t === 'del' ? { old: o++ } : { new: n++ }
  )
}

function EditDiff({ entry }: { entry: WorkLogEntry }) {
  const diff = editDiffRows(entry)
  if (!diff) return null
  // A Write reports the whole file as additions; cap it so one row can't push
  // thousands of nodes into the virtualized timeline.
  const shown = diff.rows.slice(0, DIFF_ROW_CAP)
  const rest = diff.rows.length - shown.length
  const add = diff.rows.filter((r) => r.t === 'add').length
  const del = diff.rows.filter((r) => r.t === 'del').length
  const gutters = lineNumbers(shown, diff.firstLine)
  return (
    <div className="cht-diff">
      <div className="cht-diff-head">
        <FileCode2 size={12} />
        <span className="cht-diff-file" title={diff.path}>
          {short(diff.path)}
        </span>
        <span className="cht-diff-stat">
          {add > 0 && <span className="add">+{add}</span>}
          {del > 0 && <span className="del">−{del}</span>}
        </span>
      </div>
      <div className={`cht-diff-body${gutters ? ' numbered' : ''}`}>
        {shown.map((r, i) => (
          <div key={i} className={`cht-diff-row ${r.t}`}>
            {gutters && (
              <>
                <span className="cht-ln">{gutters[i].old ?? ''}</span>
                <span className="cht-ln">{gutters[i].new ?? ''}</span>
              </>
            )}
            <span className="cht-diff-sign">{r.t === 'add' ? '+' : r.t === 'del' ? '−' : ''}</span>
            <code>{r.text || ' '}</code>
          </div>
        ))}
        {rest > 0 && (
          <div className="cht-diff-row more">
            {gutters && (
              <>
                <span className="cht-ln" />
                <span className="cht-ln" />
              </>
            )}
            <span className="cht-diff-sign" />
            <code>
              … {rest} more line{rest === 1 ? '' : 's'}
            </code>
          </div>
        )}
      </div>
    </div>
  )
}

// How long a tool has been running, ticking beside its dot — the terminal shows this
// per call. Held back for the first few seconds so fast tools don't flash a timer.
function LiveTimer({ since }: { since: string }) {
  const [, force] = useState(0)
  useEffect(() => {
    const iv = setInterval(() => force((n) => n + 1), 1000)
    return () => clearInterval(iv)
  }, [])
  const secs = Math.max(0, Math.floor((Date.now() - new Date(since).getTime()) / 1000))
  if (secs < 3) return null
  return (
    <span className="cht-tool-time">
      {secs < 60 ? `${secs}s` : `${Math.floor(secs / 60)}m ${secs % 60}s`}
    </span>
  )
}

// A hunk this size or smaller shows itself. Above it the row stays a one-liner with
// its +/− counts: a 200-line Write is a fact about the turn, not something to read
// inline, and unfolding it would push the actual conversation off the screen.
const AUTO_DIFF_ROWS = 24

export function ToolRow({ entry, live }: { entry: WorkLogEntry; live?: boolean }) {
  // `open` is the user's disclosure of the raw body (command + tool output). The diff
  // is separate and opens itself when it is small enough to read, so a change is
  // visible AS IT HAPPENS rather than only in the changed-files card at turn end.
  const [open, setOpen] = useState(false)
  const diffSize = editDiffRows(entry)?.rows.length ?? 0
  const autoDiff = diffSize > 0 && diffSize <= AUTO_DIFF_ROWS
  const kind = entry.toolTitle || entry.label
  const input = (entry.toolData ?? {}) as Input & { description?: string; subagent_type?: string }
  const isChild = !!entry.parentToolUseId
  const isAgent = kind === 'Agent'
  const isReview = kind === 'Entering review' || kind === 'Finishing review'
  const isWeb =
    kind === 'WebSearch' ||
    kind === 'WebFetch' ||
    kind === 'Searching web' ||
    kind === 'Opening page' ||
    kind === 'Finding on page' ||
    input.type === 'webSearch'
  const viewedImagePath =
    kind === 'Viewing image' ? String(input.path ?? input.imageUrl ?? input.summary ?? '') : ''
  const isErr = entry.tone === 'error' || entry.toolLifecycleStatus === 'failed'
  // A notice's message IS the line — hiding it behind the expander is what made a
  // failed turn look empty.
  const isNotice = workLogEntryIsNotice(entry)
  const noticeLines = isNotice ? (entry.detail ?? '').trim().split('\n') : []
  const status = entry.toolLifecycleStatus
  const running = status === 'running'

  // Reasoning gets its own disclosure rather than the generic tool line.
  if (entry.tone === 'thinking') return <ThinkingRow entry={entry} live={live} />

  const Icon = providerIcon(input) ?? icon(entry, kind)
  const displayName = readableToolName(kind, input)

  // Collapsed line: the tool + its target (path / command / pattern). For a
  // subagent (Agent tool) it's the delegated task description.
  const preview = isNotice
    ? noticeLines[0]
    : isAgent
      ? (input.description ?? input.prompt ?? input.subagent_type ?? input.agentPath)
      : kind === 'Bash'
        ? entry.command
        : (input.summary ?? input.query ?? input.url)
          ? String(input.summary ?? input.query ?? input.url)
          : kind === 'Grep' || kind === 'Glob'
            ? input.pattern
            : (short(input.file_path ?? input.path) ?? entry.changedFiles?.join(', '))

  const body = isNotice ? (noticeLines.length > 1 ? noticeLines.join('\n') : null) : toolBody(entry)
  const structuredBody =
    !isNotice && input.details != null && typeof input.details !== 'string' ? input.details : null
  const stats = isErr ? null : editStats(entry)
  const showDiff = !!stats && stats.add + stats.del > 0
  const expandable = !!body || showDiff || isAgent

  return (
    <div
      className={`cht-tool${expandable ? ' expandable' : ''}${isErr ? ' err' : ''}${
        isChild ? ' child' : ''
      }${isAgent ? ' agent' : ''}${isWeb ? ' web' : ''}${running ? ' running' : ''}`}
    >
      <div
        className="cht-tool-head"
        role={expandable ? 'button' : undefined}
        tabIndex={expandable ? 0 : undefined}
        aria-expanded={expandable ? open || autoDiff : undefined}
        aria-label={`${isAgent ? 'Subagent' : displayName}${preview ? `: ${preview}` : ''}${
          expandable ? `, ${open || autoDiff ? 'collapse' : 'expand'} details` : ''
        }`}
        onClick={expandable ? () => setOpen((v) => !v) : undefined}
        onKeyDown={
          expandable
            ? (event) => {
                if (event.key !== 'Enter' && event.key !== ' ') return
                event.preventDefault()
                setOpen((value) => !value)
              }
            : undefined
        }
      >
        <span className="cht-tool-ico">
          {isWeb && running ? <SearchGlobe /> : <Icon size={13} />}
        </span>
        <span className="cht-tool-name">{isAgent ? 'Subagent' : displayName}</span>
        {preview && <span className="cht-tool-prev">{isWeb ? `“${preview}”` : preview}</span>}
        {stats && (stats.add > 0 || stats.del > 0) && (
          <span className="cht-tool-stat">
            {stats.add > 0 && <span className="cht-plus">+{stats.add}</span>}
            {stats.del > 0 && <span className="cht-minus">−{stats.del}</span>}
          </span>
        )}
        {!running && input.durationLabel && (
          <span className="cht-tool-duration">{input.durationLabel}</span>
        )}
        {running && <LiveTimer since={entry.createdAt} />}
        {running && <span className="cht-dot running" />}
        {status === 'completed' && <span className="cht-dot done" />}
        {(status === 'failed' || isErr) && <span className="cht-dot err" />}
      </div>
      {viewedImagePath && <ViewedImage path={viewedImagePath} />}
      {(open || autoDiff) && showDiff && <EditDiff entry={entry} />}
      {open && isAgent && <AgentDetails input={input} />}
      {open && isReview && body && (
        <div className="cht-review-result">
          <ChatMarkdown text={body} />
        </div>
      )}
      {open && structuredBody != null && !isAgent && !isReview && (
        <StructuredValue value={structuredBody} />
      )}
      {open && body && structuredBody == null && !isAgent && !isReview && (
        <pre className="cht-tool-body">{body}</pre>
      )}
    </div>
  )
}
