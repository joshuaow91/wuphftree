import { createPortal } from 'react-dom'
import { diffBus } from '../lib/diffBus'
import { Icon } from '../components/Icon'
import { IconButton } from '../components/Button'
import { useModalClose } from '../components/useModalClose'
import { DiffPanel } from './DiffPanel'
import { useSuspendBrowserViews } from '../lib/browserViewBus'

export function DiffModal({
  path,
  title,
  onClose
}: {
  path: string
  title: string
  onClose: () => void
}) {
  useSuspendBrowserViews() // native browser views paint over DOM — hide while open
  const { closing, close } = useModalClose(onClose)
  return createPortal(
    <div className={`modal-backdrop${closing ? ' modal-exit' : ''}`} onMouseDown={close}>
      <div className="modal diff-modal" onMouseDown={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <span className="modal-title">Changes · {title}</span>
          <button
            className="tbtn"
            style={{ marginLeft: 'auto' }}
            onClick={() => {
              diffBus.openTab(path)
              close()
            }}
          >
            Open in Changes tab <Icon name="external" size={12} />
          </button>
          <IconButton icon="close" size="xs" variant="ghost" onClick={close} />
        </div>
        <div className="diff-modal-body">
          <DiffPanel path={path} />
        </div>
      </div>
    </div>,
    document.body
  )
}
