/**
 * How long ago, WITHOUT the "ago" — for a duration that reads as a state, not an event.
 * "Blocked · 8m" is a fact about right now; "blocked · 8m ago" claims it stopped being
 * blocked eight minutes back, which is the opposite of what the row means.
 */
export function elapsedTime(iso: string | null): string {
  const s = relativeTime(iso)
  if (!s) return ''
  return s === 'just now' ? 'now' : s.replace(/ ago$/, '')
}

export function relativeTime(iso: string | null): string {
  if (!iso) return ''
  const then = Date.parse(iso)
  if (Number.isNaN(then)) return ''
  const secs = Math.round((Date.now() - then) / 1000)
  if (secs < 45) return 'just now'
  const mins = Math.round(secs / 60)
  if (mins < 60) return `${mins}m ago`
  const hours = Math.round(mins / 60)
  if (hours < 24) return `${hours}h ago`
  const days = Math.round(hours / 24)
  if (days < 7) return `${days}d ago`
  const weeks = Math.round(days / 7)
  if (weeks < 5) return `${weeks}w ago`
  const months = Math.round(days / 30)
  if (months < 12) return `${months}mo ago`
  return `${Math.round(days / 365)}y ago`
}
