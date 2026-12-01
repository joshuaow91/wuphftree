import { useEffect, useMemo, useState } from 'react'
import { IconButton } from '../components/Button'
import { createPortal } from 'react-dom'
import { marked } from 'marked'
import { useModalClose } from '../components/useModalClose'

export function PlanModal({ sessionId, onClose }: { sessionId?: string; onClose: () => void }) {
  const [plan, setPlan] = useState<string | null>(null)
  useEffect(() => {
    if (sessionId) void window.api.claude.sessionPlan(sessionId).then(setPlan)
  }, [sessionId])

  const planHtml = useMemo(
    () => (plan ? (marked.parse(plan, { gfm: true, async: false }) as string) : ''),
    [plan]
  )
  const { closing, close } = useModalClose(onClose)

  return createPortal(
    <div className={`modal-backdrop${closing ? ' modal-exit' : ''}`} onMouseDown={close}>
      <div className="modal plan-modal" onMouseDown={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <span className="modal-title">Plan</span>
          <IconButton icon="close" size="xs" variant="ghost" onClick={close} />
        </div>
        <div className="modal-body">
          {planHtml ? (
            <div className="plan-md obs-md" dangerouslySetInnerHTML={{ __html: planHtml }} />
          ) : (
            <div className="term-sb-empty">
              {plan === null ? 'Loading…' : 'No plan recorded for this session.'}
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body
  )
}
