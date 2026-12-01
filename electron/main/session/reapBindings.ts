import { providers } from '../agents/registry'
import { sessionBindings } from './SessionBindingStore'

// A binding outlives its session when the session is deleted rather than cleaned up:
// deleteSession only unlinks the transcript, so the branch and worktrees it names are
// left owned by a row that no longer exists. Nothing can clean those — close-and-clean
// is the only thing that removes a worktree, and it needs the session to act on. Worse,
// preflight reads the leftovers as "bound to another session" and refuses to clean a
// FUTURE session that reuses the branch name.
//
// Forgetting a binding deletes nothing on disk. It drops an association whose owner is
// already gone, and callers fall back to cwd inference when a binding is absent.
export async function reapOrphanBindings(): Promise<number> {
  const known = new Set<string>()
  for (const p of providers) {
    try {
      for (const project of await p.getProjects())
        for (const s of project.sessions) known.add(s.sessionId)
    } catch {
      // One provider that can't enumerate means we cannot tell orphaned from
      // unlisted, and reaping on a partial view would forget live sessions.
      return 0
    }
  }
  // An empty roster is the same blindness by another route (no CLI installed, an
  // unreadable projects dir) — every binding would look orphaned.
  if (!known.size) return 0

  let reaped = 0
  for (const b of sessionBindings.all()) {
    if (known.has(b.sessionId)) continue
    sessionBindings.remove(b.sessionId)
    reaped += 1
  }
  return reaped
}
