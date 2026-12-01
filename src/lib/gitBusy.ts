// Is a user-initiated git mutation in flight?
//
// The branch index polls every 30s, and its poll runs `diff.changes` for every repo,
// which shells `git status --porcelain` — a command that WRITES .git/index.lock. A pull
// needs that same lock for `git stash push`, so a tick landing inside pullDefault (whose
// fetch alone takes a second or two) made the stash fail with "could not write index".
// example_dashboard hit it every time: it is the repo that is always dirty from local dev
// config, so it is the only one that takes the stash path at all.
//
// A background refresh during a mutation is wrong regardless of locking — it samples a
// tree that is being rewritten — so the poll simply steps aside. Nothing is lost:
// `run()` refreshes when the mutation finishes.
//
// This narrows the window rather than closing it: a tick that started microseconds
// before the mutation is already running. The complete fix is a per-repo queue in
// electron/main/git/exec.ts, which has no serialization at all today.

let depth = 0

export const gitBusy = {
  begin(): void {
    depth += 1
  },
  end(): void {
    depth = Math.max(0, depth - 1)
  },
  /** True while any mutating git action is running. */
  active(): boolean {
    return depth > 0
  }
}
