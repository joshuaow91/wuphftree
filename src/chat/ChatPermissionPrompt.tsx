import { useState } from 'react'
import {
  Check,
  ChevronLeft,
  ChevronRight,
  ClipboardList,
  Folder,
  ShieldQuestion,
  Terminal,
  X
} from 'lucide-react'
import type { ChatPermissionDecision } from '@shared/types'
import type { PermissionReq } from './timelineReducer'
import { ChatMarkdown } from './ChatMarkdown'

// The interactive approval the SDK's canUseTool round-trips to us: either a plain
// allow/deny on a tool, or an AskUserQuestion with choices to pick. Docks above
// the composer while the agent is blocked waiting for the answer.

// A one-line gist of what the tool will do, from its input.
function summarize(toolName: string, input: unknown): string {
  const o = (input ?? {}) as Record<string, unknown>
  if (toolName === 'Bash' && typeof o.command === 'string') return o.command
  const path = o.file_path ?? o.path
  if (typeof path === 'string') return path
  if (toolName === 'ExitPlanMode' && typeof o.plan === 'string') return o.plan
  const s = JSON.stringify(o)
  return s === '{}' ? '' : s.length > 240 ? `${s.slice(0, 240)}…` : s
}

function RichApproval({ req }: { req: PermissionReq }) {
  const input = (req.input ?? {}) as Record<string, unknown>
  const command =
    typeof input.command === 'string'
      ? input.command
      : Array.isArray(input.command)
        ? input.command.join(' ')
        : ''
  const rows = [
    ['Working directory', input.cwd],
    ['Writable root', input.grantRoot],
    ['Reason', input.reason]
  ].filter((row): row is [string, string] => typeof row[1] === 'string' && !!row[1])
  const structured = (
    [
      ['Parsed actions', input.commandActions],
      ['Additional permissions', input.additionalPermissions ?? input.permissions],
      ['Network changes', input.proposedNetworkPolicyAmendments ?? input.networkApprovalContext],
      ['Execution policy', input.proposedExecpolicyAmendment],
      ['Patch', input.patch ?? input.changes]
    ] as [string, unknown][]
  ).filter(([, value]) => value != null)
  return (
    <div className="perm-rich">
      {command && (
        <div className="perm-command">
          <Terminal size={14} />
          <code>{command}</code>
        </div>
      )}
      {rows.map(([label, value]) => (
        <div className="perm-meta" key={label}>
          {label === 'Writable root' && <Folder size={13} />}
          <span>{label}</span>
          <code>{value}</code>
        </div>
      ))}
      {structured.map(([label, value]) => (
        <details className="perm-native-detail" key={label}>
          <summary>{label}</summary>
          <pre>{JSON.stringify(value, null, 2)}</pre>
        </details>
      ))}
    </div>
  )
}

function AskQuestions({
  req,
  onRespond,
  agentName
}: {
  req: PermissionReq
  onRespond: (d: ChatPermissionDecision) => void
  agentName: string
}) {
  const questions = req.questions ?? []
  // Multiple questions are walked one at a time with a stepper (like the terminal),
  // so each question is focused and the card stays short.
  const [step, setStep] = useState(0)
  const [picked, setPicked] = useState<Record<string, string[]>>({})
  const [custom, setCustom] = useState<Record<string, string>>({})
  const q = questions[step]
  const multiStep = questions.length > 1
  const soloSingle = questions.length === 1 && !q.multiSelect

  // Every question also accepts a freeform answer (AskUserQuestion's implicit
  // "Other"). Combine the picked options with any typed text.
  const answerFor = (x: (typeof questions)[number], p = picked, c = custom): string => {
    const chosen = p[x.id] ?? []
    const extra = (c[x.id] ?? '').trim()
    if (x.multiSelect) return [...chosen, extra].filter(Boolean).join(', ')
    return extra || chosen[0] || ''
  }

  const submit = (p = picked, c = custom): void => {
    const flat: Record<string, string> = {}
    for (const x of questions) flat[x.question] = answerFor(x, p, c)
    onRespond({ behavior: 'allow', answers: flat })
  }

  const choose = (label: string): void => {
    // A lone single-select question commits immediately (one tap, terminal-style).
    if (soloSingle) {
      onRespond({ behavior: 'allow', answers: { [q.question]: label } })
      return
    }
    // Picking a preset clears any typed text for single-select (they're exclusive).
    if (!q.multiSelect) setCustom((prev) => ({ ...prev, [q.id]: '' }))
    setPicked((prev) => {
      const cur = prev[q.id] ?? []
      const next = q.multiSelect
        ? cur.includes(label)
          ? cur.filter((l) => l !== label)
          : [...cur, label]
        : [label]
      return { ...prev, [q.id]: next }
    })
  }

  const setCustomText = (val: string): void => {
    setCustom((prev) => ({ ...prev, [q.id]: val }))
    // Typing overrides a single-select radio choice.
    if (!q.multiSelect && val.trim()) setPicked((prev) => ({ ...prev, [q.id]: [] }))
  }

  const answered = !!answerFor(q)
  const allAnswered = questions.every((x) => !!answerFor(x))
  const last = step === questions.length - 1

  const onCustomKey = (e: React.KeyboardEvent): void => {
    if (e.key !== 'Enter') return
    e.preventDefault()
    if (last) {
      if (allAnswered) submit()
    } else if (answered) setStep(step + 1)
  }

  return (
    <div className="perm perm-ask">
      <div className="perm-head">
        <ShieldQuestion size={15} />
        <span>{agentName} has a question</span>
        {multiStep && (
          <span className="perm-steps">
            {questions.map((_, i) => (
              <span key={i} className={`perm-step-dot${i === step ? ' on' : ''}`} />
            ))}
          </span>
        )}
      </div>

      <div className="perm-q" key={q.id}>
        <div className="perm-q-top">
          <span className="perm-q-header">{q.header}</span>
          <span className="perm-q-kind">{q.multiSelect ? 'Select any' : 'Select one'}</span>
        </div>
        <div className="perm-q-text">{q.question}</div>
        <div className="perm-q-opts" role={q.multiSelect ? 'group' : 'radiogroup'}>
          {q.options.map((o) => {
            const on = (picked[q.id] ?? []).includes(o.label)
            return (
              <button
                key={o.label}
                type="button"
                role={q.multiSelect ? 'checkbox' : 'radio'}
                aria-checked={on}
                className={`perm-opt${on ? ' on' : ''}`}
                onClick={() => choose(o.label)}
              >
                <span className={`perm-mark ${q.multiSelect ? 'box' : 'radio'}${on ? ' on' : ''}`}>
                  {on && q.multiSelect && <Check size={11} strokeWidth={3.5} />}
                </span>
                <span className="perm-opt-body">
                  <span className="perm-opt-label">{o.label}</span>
                  {o.description && <span className="perm-opt-desc">{o.description}</span>}
                </span>
              </button>
            )
          })}
          <div className="perm-other">
            <input
              className="perm-other-input"
              value={custom[q.id] ?? ''}
              placeholder="Or type your own answer…"
              onChange={(e) => setCustomText(e.target.value)}
              onKeyDown={onCustomKey}
            />
          </div>
        </div>
      </div>

      <div className="perm-actions between">
        <button type="button" className="perm-btn" onClick={() => onRespond({ behavior: 'deny' })}>
          <X size={14} /> Dismiss
        </button>
        <div className="perm-nav">
          {multiStep && step > 0 && (
            <button type="button" className="perm-btn" onClick={() => setStep(step - 1)}>
              <ChevronLeft size={14} /> Back
            </button>
          )}
          {multiStep && !last && (
            <button
              type="button"
              className="perm-btn primary"
              disabled={!answered}
              onClick={() => setStep(step + 1)}
            >
              Next <ChevronRight size={14} />
            </button>
          )}
          {last && (
            <button
              type="button"
              className="perm-btn primary"
              disabled={!allAnswered}
              onClick={() => submit()}
            >
              <Check size={14} /> Submit
            </button>
          )}
        </div>
      </div>
    </div>
  )
}

// Plan mode: Claude finished planning and called ExitPlanMode. Show the plan and
// let the user approve (→ implement in this turn) or keep refining.
function PlanProposal({
  req,
  onRespond,
  agentName
}: {
  req: PermissionReq
  onRespond: (d: ChatPermissionDecision) => void
  agentName: string
}) {
  const plan = ((req.input ?? {}) as { plan?: string }).plan ?? ''
  return (
    <div className="perm perm-plan">
      <div className="perm-head">
        <ClipboardList size={15} />
        <span>{agentName} proposed a plan</span>
      </div>
      {plan && (
        <div className="perm-plan-body">
          <ChatMarkdown text={plan} />
        </div>
      )}
      {/* The terminal's plan prompt offers a mode per approval, not one Yes — approving
          into auto vs. auto-accept-edits vs. manual decides how the rest of the turn
          runs, so the chat offers the same three. Kept on one row: stacked, four
          buttons took more of the dock than the plan they're about. */}
      <div className="perm-actions perm-actions-plan">
        <button type="button" className="perm-btn" onClick={() => onRespond({ behavior: 'deny' })}>
          <X size={14} /> Keep planning
        </button>
        <span className="perm-approve-label">Approve and&hellip;</span>
        <button
          type="button"
          className="perm-btn"
          title="Approve the plan and prompt before each edit"
          onClick={() => onRespond({ behavior: 'allow', mode: 'default' })}
        >
          manually approve
        </button>
        <button
          type="button"
          className="perm-btn"
          title="Approve the plan and auto-accept file edits"
          onClick={() => onRespond({ behavior: 'allow', mode: 'acceptEdits' })}
        >
          auto-accept edits
        </button>
        <button
          type="button"
          className="perm-btn primary"
          title="Approve the plan and continue in auto mode"
          onClick={() => onRespond({ behavior: 'allow', mode: 'auto' })}
        >
          <Check size={14} /> use auto mode
        </button>
      </div>
    </div>
  )
}

export function ChatPermissionPrompt({
  req,
  onRespond,
  agentName = 'Claude'
}: {
  req: PermissionReq
  onRespond: (d: ChatPermissionDecision) => void
  agentName?: string
}) {
  if (req.toolName === 'ExitPlanMode')
    return <PlanProposal req={req} onRespond={onRespond} agentName={agentName} />
  if (req.questions?.length)
    return <AskQuestions req={req} onRespond={onRespond} agentName={agentName} />

  const detail = summarize(req.toolName, req.input)
  const native = !!req.approvalType
  const input = (req.input ?? {}) as Record<string, unknown>
  const available = JSON.stringify(req.availableDecisions ?? [])
  const canSession =
    req.approvalType === 'permissions' ||
    available.includes('acceptForSession') ||
    available.includes('accept_for_session')
  return (
    <div className="perm">
      <div className="perm-head">
        <ShieldQuestion size={15} />
        <span>{req.title || `${agentName} wants to use ${req.toolName}`}</span>
      </div>
      {native ? <RichApproval req={req} /> : detail && <div className="perm-detail">{detail}</div>}
      <div className="perm-actions">
        <button
          type="button"
          className="perm-btn"
          onClick={() => onRespond({ behavior: 'deny', approvalDecision: 'decline' })}
        >
          <X size={14} /> Reject action
        </button>
        {native && req.approvalType !== 'permissions' && (
          <button
            type="button"
            className="perm-btn"
            onClick={() => onRespond({ behavior: 'deny', approvalDecision: 'cancel' })}
          >
            Cancel turn
          </button>
        )}
        <button
          type="button"
          className="perm-btn primary"
          onClick={() =>
            onRespond({ behavior: 'allow', approvalDecision: 'accept', scope: 'turn' })
          }
        >
          <Check size={14} /> Allow once
        </button>
        {canSession && (
          <button
            type="button"
            className="perm-btn primary"
            onClick={() =>
              onRespond({
                behavior: 'allow',
                approvalDecision: 'acceptForSession',
                scope: 'session'
              })
            }
          >
            <Check size={14} /> Allow for session
          </button>
        )}
        {input.proposedExecpolicyAmendment != null && (
          <button
            type="button"
            className="perm-btn primary"
            title="Allow this action and remember the proposed command policy"
            onClick={() =>
              onRespond({
                behavior: 'allow',
                approvalDecision: {
                  acceptWithExecpolicyAmendment: {
                    execpolicy_amendment: input.proposedExecpolicyAmendment
                  }
                }
              })
            }
          >
            Allow matching commands
          </button>
        )}
        {Array.isArray(input.proposedNetworkPolicyAmendments) &&
          input.proposedNetworkPolicyAmendments.map((amendment, index) => (
            <button
              type="button"
              className="perm-btn primary"
              key={index}
              title="Apply this network policy amendment"
              onClick={() =>
                onRespond({
                  behavior: 'allow',
                  approvalDecision: {
                    applyNetworkPolicyAmendment: { network_policy_amendment: amendment }
                  }
                })
              }
            >
              Apply network rule
            </button>
          ))}
      </div>
    </div>
  )
}
