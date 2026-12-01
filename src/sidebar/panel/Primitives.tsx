import type { ReactNode, MouseEvent, DragEventHandler } from 'react'
import { Icon } from '../../components/Icon'

// Pure presentational building blocks for the sidebar, in Tailwind, built to the
// approved mock (sidebar-redesign.html): flat 30px rows, one grouping (bold header
// → left-rail members), hairline dividers, and a hard badge diet — status is the
// dot, the PR is the only chip. Colors come from the sx-* Tailwind tokens
// (src/chat/t3/tailwind.css @theme). No data logic — the containers pass it in.

export type DotTone = 'work' | 'amber' | 'green' | 'blue' | 'ship' | 'idle'

// Complete, static class strings per tone so Tailwind's scanner picks them up.
const DOT_TONE: Record<DotTone, string> = {
  work: 'bg-sx-accent animate-sx-breathe',
  amber: 'bg-sx-amber',
  green: 'bg-sx-green',
  blue: 'bg-sx-accent',
  ship: 'bg-sx-mauve',
  idle: 'bg-sx-faint'
}

// Default hover text per tone (session wording from the tour); a consumer can override
// with `title` where the dot means something else (e.g. Active Work: serving/main/idle).
const DOT_TITLE: Record<DotTone, string> = {
  work: 'Working',
  amber: 'Needs your attention',
  green: 'Ready to review',
  blue: 'On the main checkout',
  ship: 'Shipped — its work merged',
  idle: 'Idle'
}

export function Dot({ tone, title }: { tone: DotTone; title?: string }): JSX.Element {
  return (
    <span
      className={`relative flex-none w-[7px] h-[7px] rounded-full ${DOT_TONE[tone]}`}
      title={title ?? DOT_TITLE[tone]}
    >
      {tone === 'amber' && (
        <i className="absolute -inset-[4px] rounded-full border-[1.5px] border-sx-amber animate-sx-pulse" />
      )}
    </span>
  )
}

export function Count({ n }: { n: number }): JSX.Element {
  return (
    <span className="text-[10px] font-bold text-sx-faint bg-sx-chip rounded-full px-[7px] py-px tabular-nums">
      {n}
    </span>
  )
}

// A section header: OPEN / ACTIVE WORK / ALL REPOS. `actions` is the right-aligned
// slot (Select/+, ⑂N/resync, …). `tone` = 'open' (faint) or 'repos' (dim caret row).
export function SectionHeader({
  label,
  count,
  actions,
  onClick,
  dim,
  collapsed
}: {
  label: ReactNode
  count?: number
  actions?: ReactNode
  onClick?: () => void
  dim?: boolean
  /** When set, the section is collapsible: shows a chevron that points down when
   *  expanded and right (−90°) when collapsed. Pair with an onClick that toggles it. */
  collapsed?: boolean
}): JSX.Element {
  return (
    <div
      className={`flex items-center gap-2 pl-[16px] pr-[14px] pt-[9px] pb-[5px] text-[10px] font-bold uppercase tracking-[0.09em] ${
        dim ? 'text-sx-dim' : 'text-sx-faint'
      }${onClick ? ' cursor-pointer select-none' : ''}`}
      onClick={onClick}
    >
      {collapsed !== undefined && (
        <span
          className={`inline-flex flex-none text-sx-faint transition-transform ${collapsed ? '-rotate-90' : ''}`}
        >
          <Icon name="caret" size={9} />
        </span>
      )}
      {label}
      {count != null && <Count n={count} />}
      {actions && (
        <span
          className="ml-auto flex items-center gap-[10px] text-sx-faint"
          onClick={(e) => e.stopPropagation()}
        >
          {actions}
        </span>
      )}
    </div>
  )
}

// A status bucket header inside a section: label · count chip. No swatch — every row
// beneath it already carries the state dot, so a fifth one in the heading restates what
// the rows say. It counts like a SectionHeader but deliberately does NOT collapse: the
// buckets are how the list is read, and a folded one hides work rather than tidying it.
export function BucketHeader({
  label,
  first,
  collapsed,
  onClick
}: {
  label: ReactNode
  /** The first bucket sits directly under the SESSIONS header and needs no gap above
   *  it — the gap exists to separate one bucket from the PREVIOUS one. */
  first?: boolean
  /** Archived retains this legacy affordance internally; callers can omit it to keep
   *  every status heading text-only. */
  collapsed?: boolean
  onClick?: () => void
}): JSX.Element {
  return (
    <div
      // A gap ABOVE the header, tight below it: proximity binds the header to the rows
      // it labels and marks the seam from the bucket before. 19px was more air than the
      // separation needed and pushed rows off screen; 13px reads as a break without
      // spending a row's worth of height on every bucket.
      // A simple text heading like Codex's Projects label; row dots below carry the
      // status semantics, so the heading needs neither an icon nor a count badge.
      className={`group/bucket flex select-none items-center gap-[7px] pl-[16px] pr-[14px] ${
        first ? 'pt-[16px]' : 'pt-[18px]'
      } pb-[3px]${onClick ? ' cursor-pointer' : ''}`}
      onClick={onClick}
    >
      <span className="text-[13.5px] font-[500] tracking-[-0.01em] text-sx-faint opacity-60">
        {label}
      </span>
      {collapsed !== undefined && (
        <span
          className={`inline-flex flex-none text-sx-faint transition-all ${
            collapsed ? '-rotate-90 opacity-100' : 'opacity-0 group-hover/bucket:opacity-100'
          }`}
        >
          <Icon name="caret" size={12} />
        </span>
      )}
    </div>
  )
}

// A combined window uses the same flat title → rows grammar as a status bucket.
// Its membership is conveyed by proximity, not a legacy rail/card/count treatment.
export function Group({
  header,
  children
}: {
  header: ReactNode
  children: ReactNode
}): JSX.Element {
  return (
    <div className="pt-[4px] pb-[5px]">
      {header}
      <div className="space-y-px">{children}</div>
    </div>
  )
}

export function GroupHeader({
  name,
  id,
  onDoubleClick,
  title,
  actions
}: {
  name: ReactNode
  id?: string
  onDoubleClick?: () => void
  title?: string
  /** Right-aligned trailing slot (e.g. a branch's dev-stack controls); always shown. */
  actions?: ReactNode
}): JSX.Element {
  return (
    <div
      className="group/gh flex items-center gap-[7px] pl-[16px] pr-[14px] pt-[4px] pb-[3px]"
      onDoubleClick={onDoubleClick}
      title={title}
    >
      <span className="min-w-0 truncate text-[13.5px] font-[500] tracking-[-0.01em] text-sx-faint opacity-60">
        {name}
      </span>
      {id && <span className="font-mono text-[10px] text-sx-faint">#{id}</span>}
      {actions && <span className="ml-auto flex items-center gap-[4px]">{actions}</span>}
    </div>
  )
}

const ROW_LABEL: Record<'session' | 'repo' | 'allrepo', string> = {
  session: 'flex-1 text-[15px] font-[450] tracking-[-0.01em] text-sx-text',
  repo: 'flex-1 text-[12.5px] font-[550] text-sx-dim',
  // all-repos keeps the name content-sized so the branch sits right after it;
  // the branch (flex-1) then fills the middle and pushes meta (port/launch) right.
  allrepo: 'flex-none text-[12.5px] text-sx-text'
}

// The single flat 30px row used for sessions, feature-repos, and all-repos. The dot
// carries status; `meta` is the right-aligned slot; `label` is a slot so it can be a
// name span or a rename input. `after` sits between label and meta (e.g. a branch).
export function Row({
  kind,
  dotTone,
  dotTitle,
  dot,
  label,
  after,
  meta,
  sub,
  on,
  needs,
  unread,
  onClick,
  onContextMenu,
  onMouseEnter,
  onMouseLeave,
  title,
  dataFlipKey,
  draggable,
  dropTarget,
  onDragStart,
  onDragOver,
  onDrop,
  onDragEnd
}: {
  kind: 'session' | 'repo' | 'allrepo'
  dotTone: DotTone
  /** Overrides the status-dot hover text (else a tone default). */
  dotTitle?: string
  /** Replaces the status dot (e.g. a checkbox in select mode). */
  dot?: ReactNode
  label: ReactNode
  /** Flex element between label and meta (all-repos branch name). */
  after?: ReactNode
  meta?: ReactNode
  /** A second line under the row, INSIDE the interactive container — so hover,
   *  selection and the needs-attention tint cover the whole item, not just line 1. */
  sub?: ReactNode
  on?: boolean
  needs?: boolean
  /** Finished a turn and you haven't opened it since — the mail-client "unread" bit.
   *  Kept separate from `needs` on purpose: blocked is "this can't continue without
   *  you" and earns the amber row tint, unread is "there's a result waiting" and must
   *  not shout as loudly, or every finished turn would look like an escalation.
   *  Carried by weight + the dot halo, never by a tint or a badge — the row tint stays
   *  exclusively blocked's, and the mock's badge diet leaves the PR as the only chip. */
  unread?: boolean
  onClick?: (e: MouseEvent) => void
  onContextMenu?: (e: MouseEvent) => void
  onMouseEnter?: (e: MouseEvent) => void
  onMouseLeave?: (e: MouseEvent) => void
  title?: string
  dataFlipKey?: string
  /** Drag-to-reorder (pinned repos). dropTarget paints an accent line on top. */
  draggable?: boolean
  dropTarget?: boolean
  onDragStart?: DragEventHandler
  onDragOver?: DragEventHandler
  onDrop?: DragEventHandler
  onDragEnd?: DragEventHandler
}): JSX.Element {
  const bg = needs
    ? 'bg-sx-needs hover:bg-sx-surface'
    : on
      ? 'bg-sx-on hover:bg-sx-surface'
      : 'hover:bg-sx-surface'
  // .sb-scroll measures its native scrollbar gutter into --sb-gutter. The CSS class
  // derives the right margin from the same 8px target as the left—no platform guess.
  const shape = kind === 'session' ? ' sb-session-shape rounded-[10px]' : ''
  const signal = needs
    ? ' relative before:absolute before:left-0 before:top-[9px] before:bottom-[9px] before:w-[2px] before:rounded-full before:bg-sx-amber'
    : unread
      ? ' relative before:absolute before:left-0 before:top-[9px] before:bottom-[9px] before:w-[2px] before:rounded-full before:bg-sx-accent'
      : ''
  return (
    <div
      className={`sb-panel-row group/row cursor-pointer transition-colors duration-100 ${bg}${shape}${signal}${
        dropTarget ? ' border-t-[2px] border-solid border-sx-accent' : ''
      }`}
      onClick={onClick}
      onContextMenu={onContextMenu}
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
      title={title}
      data-flip-key={dataFlipKey}
      draggable={draggable}
      onDragStart={onDragStart}
      onDragOver={onDragOver}
      onDrop={onDrop}
      onDragEnd={onDragEnd}
    >
      {/* Line 1 gives up 6px of its slack when there's a line 2, so the pair occupies
          30 + 18 rather than 30 + 18 + a gap that would read as two separate rows. */}
      <div
        className={`flex items-center gap-[8px] ${sub ? 'h-[27px] pt-[4px]' : kind === 'session' ? 'h-[34px]' : 'h-[29px]'} ${kind === 'session' ? 'pl-[8px] pr-[3px]' : 'pl-[18px] pr-[12px]'}`}
      >
        {dot !== undefined ? (
          dot
        ) : kind === 'session' ? null : (
          <Dot tone={dotTone} title={dotTitle} />
        )}
        {/* Weight, not color: the label already spends its color budget on the theme's
            text token, and dimming the READ rows instead would have made a settled list
            look disabled. Bold-until-opened is also the convention every inbox uses, so
            it needs no explaining. */}
        <span
          className={`min-w-0 ${kind === 'session' ? 'flex-1 overflow-hidden' : 'truncate'} ${ROW_LABEL[kind]}${unread ? ' font-[650]' : ''}`}
        >
          {label}
        </span>
        {after}
        {meta && <span className="ml-auto flex flex-none items-center gap-2">{meta}</span>}
      </div>
      {sub}
    </div>
  )
}

/** Line 2 of a session row: the branch sits on the same left edge as the title. */
export function SubLine({ children }: { children: ReactNode }): JSX.Element {
  return (
    <div className="flex h-[18px] items-center gap-[6px] pb-[5px] pl-[8px] pr-[3px]">
      {children}
    </div>
  )
}

export function Divider(): JSX.Element {
  return <div className="h-px mx-[14px] my-2 bg-sx-border" />
}

// ---- inline bits (muted; the PR is the only chip) ----

export function Time({ children }: { children: ReactNode }): JSX.Element {
  return (
    <span className="text-[11px] text-sx-faint tabular-nums opacity-55 transition-opacity group-hover/row:opacity-100">
      {children}
    </span>
  )
}

// The port lane: green `:5174` when running dev, red when running against PROD, and a
// faint em-dash when nothing's running. PROD is folded into the chip's color (no sibling
// dot), so the lane is always a single fixed-width token that lines up down the column.
export function Port({ port, prod }: { port?: number; prod?: boolean }): JSX.Element {
  if (port == null)
    return (
      <span className="font-mono text-[10.5px] text-sx-faint" title="No dev server running">
        —
      </span>
    )
  return (
    <span
      className={`font-mono text-[10.5px] ${prod ? 'text-sx-red' : 'text-sx-green'}`}
      title={
        prod
          ? `Running against PROD (WorkOS + Mongo) on port ${port}`
          : `Dev server running on port ${port}`
      }
    >
      :{port}
    </span>
  )
}

export function Changed({ n }: { n: number }): JSX.Element {
  return (
    <span
      className="font-mono text-[10.5px] text-sx-amber"
      title={`${n} uncommitted change${n === 1 ? '' : 's'}`}
    >
      +{n}
    </span>
  )
}

export function WorktreeGlyph({ path }: { path?: string }): JSX.Element {
  return (
    <span
      className="inline-flex text-sx-faint"
      title={path ? `Checked out in a worktree\n${path}` : 'Checked out in a separate worktree'}
    >
      <Icon name="worktree" size={12} />
    </span>
  )
}

export function PrChip({
  number,
  draft,
  dnm,
  prTitle
}: {
  number: number
  draft?: boolean
  dnm?: boolean
  /** The PR title, for the hover tooltip. */
  prTitle?: string
}): JSX.Element {
  const tone = dnm ? 'text-sx-red bg-sx-pr-red' : 'text-sx-green bg-sx-pr-green'
  const status = dnm ? 'do not merge' : draft ? 'draft' : 'open'
  return (
    <span
      className={`font-mono text-[10px] font-semibold rounded-[5px] px-[5px] py-px ${tone}`}
      title={`PR #${number}${prTitle ? ` · ${prTitle}` : ''} · ${status}`}
    >
      {draft ? 'draft' : `#${number}`}
    </span>
  )
}

export function Branch({ children }: { children: ReactNode }): JSX.Element {
  return (
    <span className="flex-1 min-w-0 truncate font-mono text-[11px] text-sx-faint ml-[10px]">
      {children}
    </span>
  )
}

export function Launch({ onClick }: { onClick: (e: MouseEvent) => void }): JSX.Element {
  return (
    <button
      className="inline-flex flex-none text-sx-green opacity-[0.35] group-hover/row:opacity-100"
      title="Start dev server"
      onClick={onClick}
    >
      <Icon name="rocket" size={12} />
    </button>
  )
}
