import { IconButton } from '../components/Button'
import { Icon } from '../components/Icon'

export function CodexWriterHandoff({
  archived,
  busy,
  onContinue,
  onDismiss
}: {
  archived: boolean
  busy: boolean
  onContinue: () => void
  onDismiss: () => void
}) {
  return (
    <div className="writer-handoff-wrap" role="status">
      <div className="writer-handoff">
        <div className="writer-handoff-mark" aria-hidden="true">
          <Icon name="panels-top-left" size={17} />
        </div>
        <div className="writer-handoff-copy">
          <strong>{archived ? 'This thread is archived' : 'This is open in another app'}</strong>
          <span>
            {archived ? 'Unarchive it to continue here.' : 'Close it there to continue here.'}
          </span>
        </div>
        <button
          type="button"
          className="btn btn-md btn-surface writer-handoff-continue"
          disabled={busy}
          onClick={onContinue}
        >
          <span className="btn-label">
            {busy ? 'Checking…' : archived ? 'Unarchive and continue' : 'Retry'}
          </span>
          <Icon name="refresh-cw" size={14} />
        </button>
        <IconButton icon="x" size="md" aria-label="Dismiss" title="Dismiss" onClick={onDismiss} />
      </div>
    </div>
  )
}
