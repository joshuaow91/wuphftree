import { createPortal } from 'react-dom'
import { useAsync } from '../lib/useAsync'
import { IconButton } from '../components/Button'
import { DiffView } from '../diff/DiffView'
import { useModalClose } from '../components/useModalClose'

// The full PR diff (gh pr diff) — checkout-independent "all changes" view.
export function PrDiffModal({
  repo,
  number,
  onClose
}: {
  repo: string
  number: number
  onClose: () => void
}) {
  const diff = useAsync(() => window.api.github.prDiff(repo, number), [repo, number])
  const { closing, close } = useModalClose(onClose)
  return createPortal(
    <div className={`modal-backdrop${closing ? ' modal-exit' : ''}`} onMouseDown={close}>
      <div className="modal diff-modal" onMouseDown={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <span className="modal-title">
            PR diff · {repo.split('/')[1]} #{number}
          </span>
          <IconButton
            icon="close"
            size="xs"
            variant="ghost"
            style={{ marginLeft: 'auto' }}
            onClick={close}
          />
        </div>
        <div className="diff-modal-body">
          <DiffView text={diff.data ?? ''} loading={diff.loading} />
        </div>
      </div>
    </div>,
    document.body
  )
}
