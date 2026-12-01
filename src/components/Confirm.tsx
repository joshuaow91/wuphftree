import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { useSuspendBrowserViews } from '../lib/browserViewBus'

// Native window.confirm/alert are Chromium chrome: unstyleable, and they block
// the renderer while open. This is the same prompt in the app's own material,
// with a promise-shaped API so call sites read exactly as they did before.

export interface ConfirmOptions {
  title: string
  /** Optional detail — monospace, for paths and branch lists. */
  detail?: string
  confirmLabel?: string
  danger?: boolean
  /** Single-button acknowledgement instead of a choice. */
  alert?: boolean
}

type Pending = ConfirmOptions & { resolve: (ok: boolean) => void }

let push: ((p: Pending) => void) | null = null

export function confirmDialog(opts: ConfirmOptions): Promise<boolean> {
  return new Promise((resolve) => {
    if (!push) return resolve(window.confirm(opts.title))
    push({ ...opts, resolve })
  })
}

export function alertDialog(message: string, detail?: string): Promise<boolean> {
  // Most call sites pass "Headline:\n<detail>" as one string — split it so the
  // headline stays a headline instead of becoming a wall of bold text.
  const [head, ...rest] = message.split('\n')
  return confirmDialog({
    title: head.replace(/:$/, ''),
    detail: detail ?? (rest.join('\n').trim() || undefined),
    alert: true,
    confirmLabel: 'OK'
  })
}

export function ConfirmHost() {
  const [queue, setQueue] = useState<Pending[]>([])
  const [closing, setClosing] = useState(false)
  const current = queue[0]

  useEffect(() => {
    push = (p) => setQueue((q) => [...q, p])
    return () => {
      push = null
    }
  }, [])

  // Resolve right away, then let the dialog animate out before it's dequeued.
  const close = (ok: boolean): void => {
    if (closing) return
    current?.resolve(ok)
    setClosing(true)
    setTimeout(() => {
      setClosing(false)
      setQueue((q) => q.slice(1))
    }, 180)
  }

  useSuspendBrowserViews(!!current) // native browser views paint over DOM — only while a dialog is up

  useEffect(() => {
    if (!current) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') close(false)
      if (e.key === 'Enter') close(true)
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  })

  if (!current) return null

  return createPortal(
    <div
      className={`cf-scrim${closing ? ' modal-exit' : ''}`}
      onMouseDown={() => !current.alert && close(false)}
    >
      <div className="cf" onMouseDown={(e) => e.stopPropagation()} role="alertdialog">
        <div className="cf-title">{current.title}</div>
        {current.detail && <pre className="cf-detail">{current.detail}</pre>}
        <div className="cf-actions">
          {!current.alert && (
            <button className="cf-btn" onClick={() => close(false)}>
              Cancel
            </button>
          )}
          <button
            className={`cf-btn primary${current.danger ? ' danger' : ''}`}
            autoFocus
            onClick={() => close(true)}
          >
            {current.confirmLabel ?? 'Confirm'}
          </button>
        </div>
      </div>
    </div>,
    document.body
  )
}
