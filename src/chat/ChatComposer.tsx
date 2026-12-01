import { useEffect, useRef, useState } from 'react'
import {
  ArrowUp,
  Bug,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  CircleDot,
  Flag,
  GitPullRequest,
  Image as ImageIcon,
  Lock,
  Map,
  Paperclip,
  PencilLine,
  SearchCode,
  Settings2,
  Plus,
  Shield,
  Sparkles,
  Square,
  Unlock,
  Wand2,
  X,
  type LucideIcon
} from 'lucide-react'
import { type Attachment, attachmentLabel, parseGitHubRef } from './attachments'
import { useComposerAutocomplete, type AcCommand } from './useComposerAutocomplete'
import { registerChatFocus } from '../lib/terminalFocus'
import type { AgentIntegrations, AgentModelOption, AgentProviderId } from '@shared/types'
import { alertDialog } from '../components/Confirm'

// Claude's permission modes, in the order ⇧⇥ cycles them — the single "how much
// can the agent do" axis (what Claude Code exposes via Shift+Tab). This list is
// the agnostic seam: a non-Claude provider would supply its own set here.
// 'auto' runs tools autonomously (a classifier approves/denies) yet a genuine
// AskUserQuestion still surfaces to you — the default sweet spot.
export type PermMode =
  'auto' | 'readOnly' | 'default' | 'acceptEdits' | 'plan' | 'bypassPermissions'
const CLAUDE_MODES: { value: PermMode; label: string; icon: LucideIcon }[] = [
  { value: 'auto', label: 'Auto', icon: Wand2 },
  { value: 'default', label: 'Ask each time', icon: Lock },
  { value: 'acceptEdits', label: 'Accept edits', icon: PencilLine },
  { value: 'plan', label: 'Plan', icon: Map }
]
const CODEX_MODES: { value: PermMode; label: string; icon: LucideIcon }[] = [
  { value: 'readOnly', label: 'Read only', icon: Shield },
  { value: 'default', label: 'Ask as needed', icon: Lock },
  { value: 'bypassPermissions', label: 'Full access', icon: Unlock }
]

export interface ComposerControls {
  model: string // '' = session default
  perm: PermMode
  effort: string // '' = model default; 'off' | 'low' | 'medium' | 'high' | 'xhigh' | 'max'
  serviceTier: string
  plan: boolean
  onModel: (v: string) => void
  onPerm: (v: PermMode) => void
  onEffort: (v: string) => void
  onServiceTier: (v: string) => void
  onPlan: (v: boolean) => void
}

interface Opt {
  value: string
  label: string
  description?: string
}

// A composer pill that opens a small menu (plain CSS, matches the composer chrome).
function ConfigMenu({
  label,
  modelLabel,
  effortLabel,
  tierLabel,
  modelOptions,
  effortOptions,
  tierOptions,
  onRefreshModels,
  catalogNotice,
  controls
}: {
  label: string
  modelLabel: string
  effortLabel: string
  tierLabel: string
  modelOptions: Opt[]
  effortOptions: Opt[]
  tierOptions: Opt[]
  onRefreshModels?: () => void
  catalogNotice?: string
  controls: ComposerControls
}) {
  const [open, setOpen] = useState(false)
  const [page, setPage] = useState<'root' | 'model' | 'effort' | 'speed'>('root')
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const onDoc = (e: MouseEvent): void => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', onDoc)
    return () => document.removeEventListener('mousedown', onDoc)
  }, [open])

  return (
    <div className="cmp-pillwrap" ref={ref}>
      <button
        type="button"
        className="cmp-pill cmp-config-trigger"
        title="Model and session settings"
        onClick={() => {
          setPage('root')
          if (!open) onRefreshModels?.()
          setOpen((v) => !v)
        }}
      >
        <Sparkles size={15} />
        <span>{label}</span>
        <ChevronDown size={14} className="cmp-caret" />
      </button>
      {open && (
        <div className="cmp-menu cmp-config-menu">
          {catalogNotice && <p className="cmp-catalog-notice" role="status">{catalogNotice}</p>}
          {page === 'root' ? (
            <>
              {(
                [
                  ['model', 'Model', modelLabel],
                  ['effort', 'Effort', effortLabel],
                  ['speed', 'Speed', tierLabel]
                ] as const
              ).map(([next, title, value]) => (
                <button
                  key={next}
                  type="button"
                  className="cmp-menu-item cmp-config-row"
                  onClick={() => setPage(next)}
                >
                  <span>{title}</span>
                  <span className="cmp-config-value">{value}</span>
                  <ChevronRight size={15} />
                </button>
              ))}
            </>
          ) : (
            <ConfigSubmenu
              title={page === 'model' ? 'Model' : page === 'effort' ? 'Effort' : 'Speed'}
              options={
                page === 'model' ? modelOptions : page === 'effort' ? effortOptions : tierOptions
              }
              value={
                page === 'model'
                  ? controls.model
                  : page === 'effort'
                    ? controls.effort
                    : controls.serviceTier
              }
              onBack={() => setPage('root')}
              onSelect={(value) => {
                if (page === 'model') controls.onModel(value)
                else if (page === 'effort') controls.onEffort(value)
                else controls.onServiceTier(value)
                setPage('root')
              }}
            />
          )}
        </div>
      )}
    </div>
  )
}

function PermissionMenu({
  mode,
  modes,
  onChange
}: {
  mode: PermMode
  modes: typeof CLAUDE_MODES
  onChange: (mode: PermMode) => void
}): JSX.Element {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const current = modes.find((item) => item.value === mode) ?? modes[0]
  const CurrentIcon = current.icon
  useEffect(() => {
    if (!open) return
    const close = (event: MouseEvent): void => {
      if (!ref.current?.contains(event.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', close)
    return () => document.removeEventListener('mousedown', close)
  }, [open])
  return (
    <div className="cmp-pillwrap" ref={ref}>
      <button
        type="button"
        className="cmp-pill cmp-permission-trigger"
        title="Permissions · Shift+Tab to cycle"
        onClick={() => setOpen((value) => !value)}
      >
        <CurrentIcon size={14} />
        <span>{current.label}</span>
        <kbd>⇧Tab</kbd>
        <ChevronDown size={13} className="cmp-caret" />
      </button>
      {open && (
        <div className="cmp-menu cmp-permission-menu">
          {modes.map((item) => {
            const ModeIcon = item.icon
            return (
              <button
                key={item.value}
                type="button"
                className="cmp-menu-item cmp-config-option"
                onClick={() => {
                  onChange(item.value)
                  setOpen(false)
                }}
              >
                <ModeIcon size={15} />
                <span>{item.label}</span>
                {item.value === mode && <Check size={15} />}
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}

function ConfigSubmenu({
  title,
  options,
  value,
  onBack,
  onSelect
}: {
  title: string
  options: Opt[]
  value: string
  onBack: () => void
  onSelect: (value: string) => void
}) {
  return (
    <>
      <button type="button" className="cmp-config-back" onClick={onBack}>
        <ChevronLeft size={15} />
        {title}
      </button>
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          className="cmp-menu-item cmp-config-option"
          onClick={() => onSelect(option.value)}
        >
          <span>{option.label}</span>
          {option.description && <small>{option.description}</small>}
          {option.value === value && <Check size={15} />}
        </button>
      ))}
    </>
  )
}

// Fallback only: the live list comes from the SDK's supportedModels() (see claudeModels in
// ChatSession). This array is what the picker shows if that call fails, so it can go stale —
// it exists to keep the picker usable, not to be complete. Aliases resolve to the latest of
// each; the 1M id pins the long-context Opus. Selecting one stays on the subscription — no
// separate API billing.
const MODELS: Opt[] = [
  { value: '', label: 'Default' },
  { value: 'claude-opus-5', label: 'Opus 5' },
  { value: 'claude-opus-4-8', label: 'Opus 4.8' },
  { value: 'claude-opus-4-8[1m]', label: 'Opus 4.8 · 1M' },
  { value: 'claude-sonnet-5', label: 'Sonnet 5' },
  { value: 'claude-haiku-4-5-20251001', label: 'Haiku 4.5' },
  { value: 'claude-fable-5', label: 'Fable 5' }
]

// Both providers report their own models now, so the picker is built from that list rather
// than a per-provider constant. Claude keeps MODELS as a last resort: an empty list means the
// lookup failed, and an empty picker is worse than a stale one.
export function buildModelOptions(
  providerId: AgentProviderId,
  models: AgentModelOption[]
): Opt[] {
  const visible = models.filter((m) => !m.hidden)
  if (providerId === 'codex')
    return [
      { value: '', label: 'Account default' },
      ...visible.map((m) => ({
        value: m.value,
        label: m.label,
        description: m.upgradeModel
          ? `Moves to ${m.upgradeModel}${m.retirementAt ? ` · retires ${new Date(m.retirementAt * 1000).toLocaleDateString()}` : ''}`
          : [m.specialty, m.description, m.inputModalities?.join(' + ')].filter(Boolean).join(' · ')
      }))
    ]
  if (!visible.length) return MODELS
  return [
    { value: '', label: 'Default' },
    ...visible.map((m) => ({ value: m.value, label: m.label, description: m.description }))
  ]
}

// Reasoning effort. '' is UNSET and resolves to high (see ChatPane) — the model default
// asks for no thinking at all, which is not what anyone wants from this pane. 'off'
// disables extended thinking; the levels enable adaptive thinking at that effort. Higher
// levels use more of your subscription's allowance, but never a separate charge.
const EFFORTS: Opt[] = [
  { value: '', label: 'Default (High)' },
  { value: 'off', label: 'Thinking off' },
  { value: 'low', label: 'Low' },
  { value: 'medium', label: 'Medium' },
  { value: 'high', label: 'High' },
  { value: 'xhigh', label: 'Extra high' },
  { value: 'max', label: 'Max' }
]

const ATTACH_ICON: Record<Attachment['kind'], LucideIcon> = {
  file: Paperclip,
  image: ImageIcon,
  pr: GitPullRequest,
  issue: CircleDot
}

// The context-usage ring, clickable for context actions (compact / clear).
function ContextMeter({
  pct,
  cost,
  onCompact,
  onClear,
  canClear
}: {
  pct: number
  cost: number
  onCompact: () => void
  onClear: () => void
  canClear: boolean
}) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const onDoc = (e: MouseEvent): void => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', onDoc)
    return () => document.removeEventListener('mousedown', onDoc)
  }, [open])
  // Progress ring drawn as an SVG: a faint track circle plus an accent arc whose
  // stroke-dashoffset fills to pct. The svg is rotated -90deg so 0% starts at 12
  // o'clock; round linecaps keep the arc crisp at this small size.
  const clamped = Math.max(0, Math.min(pct, 100))
  const radius = 8
  const circumference = 2 * Math.PI * radius
  const dashOffset = circumference * (1 - clamped / 100)
  return (
    <div className="cmp-pillwrap" ref={ref}>
      <button
        type="button"
        className="cmp-meter"
        title={`${pct}% of context used — click for options`}
        onClick={() => setOpen((v) => !v)}
        aria-label={`${pct}% of context used`}
      >
        <svg className="cmp-meter-ring" viewBox="0 0 20 20" width="18" height="18" aria-hidden>
          <circle className="cmp-meter-track" cx="10" cy="10" r={radius} />
          <circle
            className="cmp-meter-arc"
            cx="10"
            cy="10"
            r={radius}
            strokeDasharray={circumference}
            strokeDashoffset={dashOffset}
          />
        </svg>
      </button>
      {open && (
        <div className="cmp-menu right">
          <div className="cmp-menu-head">
            {pct}% of context used
            {cost > 0 && <span className="cmp-menu-cost">${cost.toFixed(cost < 1 ? 3 : 2)}</span>}
          </div>
          <button
            type="button"
            className="cmp-menu-item"
            onClick={() => {
              onCompact()
              setOpen(false)
            }}
          >
            Compact — summarize to free space
          </button>
          {canClear && (
            <button
              type="button"
              className="cmp-menu-item"
              onClick={() => {
                onClear()
                setOpen(false)
              }}
            >
              Clear — start fresh context
            </button>
          )}
        </div>
      )}
    </div>
  )
}

// The send control. Idle → a plain send button. While a turn runs and there's
// something staged, a caret exposes the two send modes (queue vs interrupt) that
// ⏎ / ⌘⏎ also drive; with nothing staged it's the stop button.
function SendButton({
  busy,
  canSend,
  followUpMode,
  onSend,
  onSendInterrupt,
  onStop
}: {
  busy: boolean
  canSend: boolean
  followUpMode: 'queue' | 'steer'
  onSend: () => void
  onSendInterrupt: () => void
  onStop: () => void
}) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const onDoc = (e: MouseEvent): void => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', onDoc)
    return () => document.removeEventListener('mousedown', onDoc)
  }, [open])

  if (busy && !canSend) {
    return (
      <button type="button" className="cmp-send stop" onClick={onStop} title="Stop">
        <Square size={10} strokeWidth={2.5} fill="currentColor" />
      </button>
    )
  }

  const menu = open && (
    <div className="cmp-send-menu">
      <button
        type="button"
        className="cmp-send-opt"
        onClick={() => {
          onSend()
          setOpen(false)
        }}
      >
        <span className="cmp-send-opt-t">{followUpMode === 'queue' ? 'Queue' : 'Steer'}</span>
        <span className="sc-keys">
          <kbd className="sc-key">⏎</kbd>
        </span>
        <em>
          {followUpMode === 'queue'
            ? 'send after the current turn finishes'
            : 'the agent reads it while it works'}
        </em>
      </button>
      <button
        type="button"
        className="cmp-send-opt"
        onClick={() => {
          onSendInterrupt()
          setOpen(false)
        }}
      >
        <span className="cmp-send-opt-t">Interrupt</span>
        <span className="sc-keys">
          <kbd className="sc-key">⌘</kbd>
          <kbd className="sc-key">⏎</kbd>
        </span>
        <em>stop the turn and take this next</em>
      </button>
    </div>
  )

  // Busy with something staged → a split button: primary send + a caret for the
  // two send modes. Otherwise the plain round send button.
  return (
    <div className="cmp-sendwrap" ref={ref}>
      {menu}
      {busy && canSend ? (
        <div className="cmp-send-split">
          <button
            type="button"
            className="cmp-send cmp-send-main"
            onClick={onSend}
            title={`${followUpMode === 'queue' ? 'Queue' : 'Steer'} (⏎) · ⌘⏎ to interrupt`}
          >
            <ArrowUp size={16} strokeWidth={2} />
          </button>
          <button
            type="button"
            className={`cmp-send-caret${open ? ' on' : ''}`}
            title="Send options"
            onClick={() => setOpen((v) => !v)}
          >
            <ChevronUp size={14} />
          </button>
        </div>
      ) : (
        <button
          type="button"
          className="cmp-send"
          onClick={onSend}
          disabled={!canSend}
          title={busy ? `${followUpMode === 'queue' ? 'Queue' : 'Steer'} (⏎)` : 'Send (⏎)'}
        >
          <ArrowUp size={16} strokeWidth={2} />
        </button>
      )}
    </div>
  )
}

// The "+" attach control: a small menu to add files or an image. Pasting or
// dragging covers the fast path; this is the explicit picker.
function AttachMenu({
  onAttach,
  onAttachImage,
  onAppshot,
  onReview,
  onCodexControls,
  onRecordSkill,
  providerId
}: {
  onAttach: () => void
  onAttachImage: () => void
  onAppshot: () => void
  onReview?: () => void
  onCodexControls?: () => void
  onRecordSkill?: () => void
  providerId: AgentProviderId
}) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const onDoc = (e: MouseEvent): void => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', onDoc)
    return () => document.removeEventListener('mousedown', onDoc)
  }, [open])
  return (
    <div className="cmp-attachwrap" ref={ref}>
      <button
        type="button"
        className={`cmp-iconbtn${open ? ' on' : ''}`}
        title="Attach"
        onClick={() => setOpen((v) => !v)}
      >
        <Plus size={18} />
      </button>
      {open && (
        <div className="cmp-attach-menu">
          <button
            type="button"
            className="cmp-attach-mi"
            onClick={() => {
              onAttach()
              setOpen(false)
            }}
          >
            <Paperclip size={14} />
            <span>Add files…</span>
          </button>
          <button
            type="button"
            className="cmp-attach-mi"
            onClick={() => {
              onAppshot()
              setOpen(false)
            }}
          >
            <ImageIcon size={14} />
            <span>Attach appshot…</span>
          </button>
          {providerId === 'codex' && (
            <>
              <div className="cmp-attach-sep" />
              <button
                type="button"
                className="cmp-attach-mi"
                onClick={() => {
                  onReview?.()
                  setOpen(false)
                }}
              >
                <SearchCode size={14} />
                <span>Review code…</span>
              </button>
              <button
                type="button"
                className="cmp-attach-mi"
                onClick={() => {
                  onCodexControls?.()
                  setOpen(false)
                }}
              >
                <Settings2 size={14} />
                <span>Codex controls…</span>
              </button>
              <button
                type="button"
                className="cmp-attach-mi"
                onClick={() => {
                  onCodexControls?.()
                  setOpen(false)
                }}
              >
                <Flag size={14} />
                <span>Set a goal…</span>
              </button>
              <button
                type="button"
                className="cmp-attach-mi"
                onClick={() => {
                  onRecordSkill?.()
                  setOpen(false)
                }}
              >
                <CircleDot size={14} />
                <span>Record a skill…</span>
              </button>
            </>
          )}
          <button
            type="button"
            className="cmp-attach-mi"
            onClick={() => {
              onAttachImage()
              setOpen(false)
            }}
          >
            <ImageIcon size={14} />
            <span>Add image…</span>
          </button>
        </div>
      )}
    </div>
  )
}

export function ChatComposer({
  value,
  onChange,
  cwd,
  commands,
  onCommand,
  onSend,
  onSendInterrupt,
  followUpMode,
  onStop,
  onIssues,
  busy,
  contextPct,
  sessionCost,
  controls,
  queued,
  onUnqueue,
  onEditQueued,
  onSendQueuedNow,
  attachments,
  onAttach,
  onAttachImage,
  onReview,
  onCodexControls,
  onPasteImage,
  onPasteRef,
  onRemoveAttachment,
  onCompact,
  onClear,
  canClear,
  issuesOpen,
  focusKey,
  providerId,
  models,
  onRefreshModels,
  apps
}: {
  value: string
  onChange: (v: string) => void
  cwd: string
  commands: AcCommand[]
  onCommand: (name: string) => void
  onSend: () => void
  onSendInterrupt: () => void
  followUpMode: 'queue' | 'steer'
  onStop: () => void
  onIssues: () => void
  busy: boolean
  contextPct: number
  sessionCost: number
  controls: ComposerControls
  queued: { text: string; attachments: Attachment[] }[]
  onUnqueue: (i: number) => void
  onEditQueued: (i: number) => void
  onSendQueuedNow: (i: number) => void
  attachments: Attachment[]
  onAttach: () => void
  onAttachImage: () => void
  onReview?: () => void
  onCodexControls?: () => void
  onPasteImage: (dataUrl: string) => void
  onPasteRef: (url: string) => void
  onRemoveAttachment: (i: number) => void
  onCompact: () => void
  onClear: () => void
  canClear: boolean
  issuesOpen?: boolean
  /** Session id under which to register this composer's focus, so keyboard pane-nav
   *  can drop the cursor into the chat. */
  focusKey?: string
  providerId: AgentProviderId
  models: AgentModelOption[]
  onRefreshModels?: () => void
  apps: AgentIntegrations['apps']
}) {
  const ac = useComposerAutocomplete({ value, onChange, cwd, commands, onCommand, apps })
  // Register the composer's textarea focus so ⌥⌘arrows / ⌘]/⌘[ can land in the chat,
  // mirroring how a terminal pane grabs the keyboard.
  useEffect(() => {
    if (!focusKey) return
    return registerChatFocus(focusKey, () => ac.ref.current?.focus())
  }, [focusKey, ac.ref])

  const cycleMode = (): void => {
    const available = providerId === 'codex' ? CODEX_MODES : CLAUDE_MODES
    const i = available.findIndex((m) => m.value === controls.perm)
    controls.onPerm(available[(i + 1) % available.length].value)
  }

  const onKey = (e: React.KeyboardEvent): void => {
    // ⇧⇥ cycles the permission mode, mirroring Claude Code.
    if (e.key === 'Tab' && e.shiftKey) {
      e.preventDefault()
      cycleMode()
      return
    }
    // Guard isComposing so confirming a CJK/IME candidate with ⏎ doesn't send.
    if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
      // ⌘/Ctrl+⏎ = send now: while a turn runs it interrupts and sends immediately.
      if (e.metaKey || e.ctrlKey) {
        e.preventDefault()
        onSendInterrupt()
        return
      }
      // ⏎ sends. While a turn is in flight this queues instead of blocking, so you
      // can stack follow-ups the way you would in the terminal.
      if (!e.shiftKey) {
        e.preventDefault()
        onSend()
      }
    }
  }

  const onPaste = (e: React.ClipboardEvent): void => {
    // Image in the clipboard → attach it rather than dropping binary into the box.
    const img = Array.from(e.clipboardData.items).find((it) => it.type.startsWith('image/'))
    if (img) {
      const file = img.getAsFile()
      if (file) {
        e.preventDefault()
        const reader = new FileReader()
        reader.onload = (): void => {
          if (typeof reader.result === 'string') onPasteImage(reader.result)
        }
        reader.readAsDataURL(file)
        return
      }
    }
    // A lone GitHub PR/issue URL → attach as a ref pill instead of the raw link.
    const text = e.clipboardData.getData('text').trim()
    if (text && !/\s/.test(text) && parseGitHubRef(text)) {
      e.preventDefault()
      onPasteRef(text)
    }
  }

  const modelOptions = buildModelOptions(providerId, models)
  const modes = providerId === 'codex' ? CODEX_MODES : CLAUDE_MODES
  const selectedModel =
    models.find((m) => m.value === controls.model) ?? models.find((m) => m.isDefault)
  const effortOptions: Opt[] =
    providerId === 'codex' && selectedModel?.efforts.length
      ? [
          {
            value: '',
            label: `Default${selectedModel.defaultEffort ? ` (${selectedModel.defaultEffort})` : ''}`
          },
          ...selectedModel.efforts.map((value) => ({
            value,
            label: value === 'xhigh' ? 'Extra high' : value.charAt(0).toUpperCase() + value.slice(1)
          }))
        ]
      : EFFORTS
  const rawModelLabel =
    modelOptions.find((m) => m.value && m.value === controls.model)?.label ||
    (providerId === 'codex' ? 'Codex default' : 'Claude')
  const modelLabel =
    providerId === 'codex'
      ? rawModelLabel.replace(/^GPT-/i, '').replace(/-(Sol|Terra|Luna|Mini)$/i, ' $1')
      : rawModelLabel
  const effortLabelRaw =
    effortOptions.find((e) => e.value && e.value === controls.effort)?.label || 'Effort'
  const effortLabel = providerId === 'codex' && effortLabelRaw === 'Low' ? 'Light' : effortLabelRaw
  const tierOptions: Opt[] = [
    {
      value: '',
      label: `Default${selectedModel?.defaultServiceTier ? ` (${selectedModel.defaultServiceTier})` : ''}`
    },
    ...(selectedModel?.serviceTiers ?? []).map((tier) => ({
      value: tier.value,
      label: tier.label
    }))
  ]
  const tierLabel =
    tierOptions.find((tier) => tier.value && tier.value === controls.serviceTier)?.label ||
    'Standard'
  const canSend = !!value.trim() || attachments.length > 0
  const captureAppshot = async (): Promise<void> => {
    let stream: MediaStream
    try {
      stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false })
    } catch (error) {
      void alertDialog(
        'Appshot could not start',
        error instanceof Error ? error.message : String(error)
      )
      return
    }
    try {
      const video = document.createElement('video')
      video.srcObject = stream
      await video.play()
      const canvas = document.createElement('canvas')
      canvas.width = video.videoWidth
      canvas.height = video.videoHeight
      canvas.getContext('2d')?.drawImage(video, 0, 0)
      onPasteImage(canvas.toDataURL('image/png'))
    } finally {
      stream.getTracks().forEach((track) => track.stop())
    }
  }

  return (
    <div className="cmp-wrap">
      <div className="cmp">
        {attachments.length > 0 && (
          <div className="cmp-attach">
            {attachments.map((a, i) => {
              const Ico = ATTACH_ICON[a.kind]
              const title = a.kind === 'pr' || a.kind === 'issue' ? a.title : a.path
              return (
                <button
                  key={i}
                  type="button"
                  className={`cmp-attach-chip kind-${a.kind}`}
                  title={`${title} — click to remove`}
                  onClick={() => onRemoveAttachment(i)}
                >
                  <Ico size={12} />
                  <span className="cmp-attach-name">{attachmentLabel(a)}</span>
                  <X size={12} />
                </button>
              )
            })}
          </div>
        )}
        {queued.length > 0 && (
          <div className="cmp-queue">
            {queued.map((q, i) => (
              <div key={i} className="cmp-queue-chip" title="Queued follow-up">
                <span className="cmp-queue-text">
                  {q.text ||
                    `📎 ${q.attachments.length} file${q.attachments.length === 1 ? '' : 's'}`}
                </span>
                <button
                  type="button"
                  className="cmp-queue-act"
                  title="Edit — pull back into the composer"
                  onClick={() => onEditQueued(i)}
                >
                  <PencilLine size={12} />
                </button>
                <button
                  type="button"
                  className="cmp-queue-act"
                  title="Send now — interrupts the running turn"
                  onClick={() => onSendQueuedNow(i)}
                >
                  <ArrowUp size={12} />
                </button>
                <button
                  type="button"
                  className="cmp-queue-act"
                  title="Remove"
                  onClick={() => onUnqueue(i)}
                >
                  <X size={12} />
                </button>
              </div>
            ))}
          </div>
        )}
        <div className="cmp-card">
          {ac.popover}
          <textarea
            ref={ac.ref}
            className="cmp-input"
            value={value}
            onChange={(e) => {
              onChange(e.target.value)
              ac.handleChange(e.target.value, e.target.selectionStart)
            }}
            onKeyDown={(e) => {
              // Autocomplete gets first refusal (its own ESC closes the menu and
              // consumes the key). A free ESC while a turn is running interrupts it.
              if (ac.handleKeyDown(e)) return
              if (e.key === 'Escape' && busy) {
                e.preventDefault()
                onStop()
                return
              }
              onKey(e)
            }}
            onKeyUp={ac.handleCaret}
            onClick={ac.handleCaret}
            onPaste={onPaste}
            rows={1}
            placeholder={busy ? 'Queue a follow-up…' : 'Message the agent…'}
          />
          <div className="cmp-bar">
            <ConfigMenu
              label={`${modelLabel}${controls.effort ? ` · ${effortLabel}` : ''}`}
              modelLabel={modelLabel}
              effortLabel={effortLabel}
              tierLabel={tierLabel}
              modelOptions={modelOptions}
              onRefreshModels={onRefreshModels}
              catalogNotice={models.some((model) => model.catalogSource === 'bundled')
                ? 'Showing bundled models. Account catalog unavailable.'
                : !models.length ? 'Live model list unavailable or loading. Showing defaults.' : undefined}
              effortOptions={effortOptions}
              tierOptions={tierOptions}
              controls={controls}
            />
            <PermissionMenu mode={controls.perm} modes={modes} onChange={controls.onPerm} />
            {providerId === 'codex' && (
              <button
                type="button"
                className={`cmp-plan-toggle${controls.plan ? ' on' : ''}`}
                onClick={() => controls.onPlan(!controls.plan)}
                title="Toggle Plan mode"
                aria-pressed={controls.plan}
              >
                <Map size={14} />
                <span>Plan</span>
              </button>
            )}
            <span className="cmp-div" aria-hidden />
            <button
              type="button"
              className={`cmp-pill${issuesOpen ? ' on' : ''}`}
              onClick={onIssues}
              title="Link a GitHub issue"
            >
              <Bug size={15} />
              <span>Issues</span>
            </button>

            <div className="cmp-right">
              <AttachMenu
                providerId={providerId}
                onAttach={onAttach}
                onAttachImage={onAttachImage}
                onAppshot={() => void captureAppshot()}
                onReview={onReview}
                onCodexControls={onCodexControls}
                onRecordSkill={() =>
                  onChange(
                    '$skill-creator Create a reusable skill from the workflow in this conversation. Ask me which turns and resources to include, preview the generated SKILL.md, validate it, and let me choose personal or repository scope before saving.'
                  )
                }
              />
              <ContextMeter
                pct={contextPct}
                cost={sessionCost}
                onCompact={onCompact}
                onClear={onClear}
                canClear={canClear}
              />
              <SendButton
                busy={busy}
                canSend={canSend}
                followUpMode={followUpMode}
                onSend={onSend}
                onSendInterrupt={onSendInterrupt}
                onStop={onStop}
              />
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
