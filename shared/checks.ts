// What a CI check state MEANS — shared, because the main process rolls a PR's checks
// up into one word and the renderer paints those same states as dots. When the two
// held their own copies of the rule they disagreed about SKIPPED, and the dock read
// "2 of 5 checks running" beside a green dot, forever, because a skipped check never
// finishes.

/** Terminal and bad. Any one of these makes the whole PR red. */
const FAILED = new Set([
  'FAILURE',
  'ERROR',
  'CANCELLED',
  'TIMED_OUT',
  'ACTION_REQUIRED',
  'STARTUP_FAILURE'
])

/** Terminal, but nothing actually ran: an `if:` condition or a path filter (SKIPPED),
 *  a check that declined to judge (NEUTRAL), a required check left behind by a newer
 *  run (STALE). Done — so they never hold the rollup at pending — but not a pass
 *  either, so they don't get counted or coloured as one. */
const SKIPPED = new Set(['SKIPPED', 'NEUTRAL', 'STALE'])

export type CheckTone = 'pass' | 'fail' | 'skip' | 'pend' | 'none'

/**
 * `none` means "no checks at all", which is not the same as "none of them passed".
 * Anything unrecognised is `pend`: a state we don't know has NOT passed, and rounding
 * an unknown up to green is the one mistake a check strip must never make. GitHub's
 * `EXPECTED` status lands here deliberately — it means a required check that has not
 * reported yet.
 */
export function checkTone(state: string | null | undefined): CheckTone {
  if (!state) return 'none'
  const s = state.toUpperCase()
  if (FAILED.has(s)) return 'fail'
  if (s === 'SUCCESS') return 'pass'
  if (SKIPPED.has(s)) return 'skip'
  return 'pend'
}

/** One red check is a red PR; anything still running holds it at pending. Derived from
 *  the same tone the dots use, so a summary can't contradict the list it summarises. */
export function rollupChecks(checks: { state: string }[]): string | null {
  if (checks.length === 0) return null
  if (checks.some((c) => checkTone(c.state) === 'fail')) return 'FAILURE'
  if (checks.some((c) => checkTone(c.state) === 'pend')) return 'PENDING'
  return 'SUCCESS'
}

/** A run's state as a word, not an enum: SUCCESS reads as "passed", IN_PROGRESS as
 *  "running", and anything unmapped falls back to its own name, lowercased. */
export function checkStateLabel(state: string): string {
  const s = (state || '').toUpperCase()
  if (s === 'SUCCESS') return 'passed'
  if (s === 'FAILURE') return 'failed'
  if (s === 'IN_PROGRESS') return 'running'
  return s.toLowerCase().replace(/_/g, ' ')
}
