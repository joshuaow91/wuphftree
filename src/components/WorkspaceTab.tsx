import type { DragEventHandler, MouseEventHandler, ReactNode, Ref } from 'react'
import { Icon } from './Icon'
import { TabMarqueeLabel } from './TabMarqueeLabel'

export function WorkspaceTab({
  tabRef,
  className = '',
  labelClassName = '',
  active,
  title,
  icon,
  children,
  closeLabel,
  draggable = false,
  onSelect,
  onDoubleClick,
  onClose,
  onDragStart,
  onDragOver,
  onDragEnd,
  onDrop
}: {
  tabRef?: Ref<HTMLDivElement>
  className?: string
  labelClassName?: string
  active: boolean
  title: string
  icon: ReactNode
  children: string
  closeLabel?: string
  draggable?: boolean
  onSelect: () => void
  onDoubleClick?: MouseEventHandler<HTMLButtonElement>
  onClose?: () => void
  onDragStart?: DragEventHandler<HTMLDivElement>
  onDragOver?: DragEventHandler<HTMLDivElement>
  onDragEnd?: DragEventHandler<HTMLDivElement>
  onDrop?: DragEventHandler<HTMLDivElement>
}): JSX.Element {
  return (
    <div
      ref={tabRef}
      className={`workspace-tab${active ? ' is-active' : ''}${className ? ` ${className}` : ''}`}
      title={title}
      draggable={draggable}
      onDragStart={onDragStart}
      onDragOver={onDragOver}
      onDragEnd={onDragEnd}
      onDrop={onDrop}
    >
      <button
        className="workspace-tab-main"
        aria-pressed={active}
        onClick={onSelect}
        onDoubleClick={onDoubleClick}
      >
        {icon}
        <TabMarqueeLabel className={labelClassName}>{children}</TabMarqueeLabel>
      </button>
      {onClose && (
        <button
          className="workspace-tab-close"
          title={closeLabel}
          aria-label={closeLabel}
          onClick={(event) => {
            event.stopPropagation()
            onClose()
          }}
        >
          <Icon name="close" size={13} />
        </button>
      )}
    </div>
  )
}
