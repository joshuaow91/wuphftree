import { type ReactNode } from 'react'
import { Icon } from '../components/Icon'

export function GhHeader({
  children,
  onRefresh,
  count
}: {
  children?: ReactNode
  onRefresh: () => void
  count?: number
}) {
  return (
    <div className="gh-header">
      {children}
      {count !== undefined && <span className="gh-count">{count}</span>}
      <button className="tbtn" style={{ marginLeft: 'auto' }} onClick={onRefresh}>
        <Icon name="refresh" size={14} /> Refresh
      </button>
    </div>
  )
}

export function GhState({
  loading,
  error,
  empty,
  emptyText
}: {
  loading: boolean
  error: string | null
  empty: boolean
  emptyText: string
}) {
  if (loading) return <div className="gh-state">Loading…</div>
  if (error) return <div className="gh-state gh-error">{error}</div>
  if (empty) return <div className="gh-state">{emptyText}</div>
  return null
}
