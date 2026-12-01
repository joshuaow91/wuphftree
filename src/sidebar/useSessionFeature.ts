import { useEffect, useMemo, useState } from 'react'
import type { ClaudeSession, SessionBinding } from '@shared/types'
import type { BranchIndex, BranchRow } from './useBranchIndex'
import { mergeBranchRows, sortFeatureEntries } from './featureActions'

// What a session is working on: its live feature branch and the repos checked out on
// it. This is the join that the previous unified-sidebar attempt got wrong, so the
// rule it follows is narrow on purpose:
//
//   a session's feature comes from its BINDING's worktrees, or it has no feature.
//
// It deliberately does NOT use `resolveSessionContext`. That resolver exists to always
// produce an answer for Diff/Logs/Browser, so when a session's bound worktree is gone
// it falls back to the repo's MAIN checkout and reports whatever branch that happens
// to be on right now. In a list, that fallback is a lie that reads as truth: three
// finished sessions all rendered as the same live feature, with its PRs and its
// running servers. A blank line is correct where a confident wrong answer is not.

export interface SessionFeature {
  /** The live branch, read back from the worktree — not the recorded one, which goes
   *  stale after a `feature/wip-*` → real-name rename. */
  branch: string
  /** Repos checked out on that branch, most-live first. */
  entries: BranchRow[]
}

// A session sitting on a shared canonical checkout has no feature. Without this guard
// it would join to every repo currently on its default branch — the same failure as
// the main-checkout fallback, arrived at from the other direction.
const NOT_A_FEATURE = new Set(['main', 'master', 'HEAD'])

function isFeatureBranch(branch: string | null | undefined): branch is string {
  return !!branch && !NOT_A_FEATURE.has(branch)
}

/** Session bindings, polled — they're written by session startup and by "add repo". */
function useBindings(): SessionBinding[] {
  const [bindings, setBindings] = useState<SessionBinding[]>([])
  useEffect(() => {
    let alive = true
    let signature = ''
    const load = (): void =>
      void window.api.sessionBinding
        .all()
        .then((b) => {
          if (!alive) return
          const next = JSON.stringify(b)
          if (next === signature) return
          signature = next
          setBindings(b)
        })
        .catch(() => undefined)
    load()
    const iv = setInterval(load, 4000)
    return () => {
      alive = false
      clearInterval(iv)
    }
  }, [])
  return bindings
}

export function useSessionFeature(
  sessions: ClaudeSession[],
  index: BranchIndex
): Map<string, SessionFeature> {
  const bindings = useBindings()

  const boundPaths = useMemo(
    () => [...new Set(bindings.flatMap((b) => Object.values(b.worktrees)))].sort(),
    [bindings]
  )
  // NUL-joined so it doubles as the effect's dependency key and its path list: NUL is
  // the one byte a filesystem path can never contain, so the round-trip is lossless.
  const pathsKey = boundPaths.join('\u0000')

  // The live branch at each bound worktree path. A missing entry or a null value means
  // "gone or not a checkout" — `branchOf` returns null when git can't run there
  // (electron/main/git/exec.ts), which is exactly the orphaned-worktree signal.
  const [liveBranch, setLiveBranch] = useState<Record<string, string | null>>({})
  useEffect(() => {
    let alive = true
    const paths = pathsKey ? pathsKey.split('\u0000') : []
    const load = (): void => {
      void Promise.all(
        paths.map((p) =>
          window.api.worktree
            .branchOf(p)
            .then((b) => [p, b] as const)
            .catch(() => [p, null] as const)
        )
      ).then((pairs) => alive && setLiveBranch(Object.fromEntries(pairs)))
    }
    load()
    // A worktree is created, renamed and removed from outside this window, so re-read
    // on focus — same cadence as the branch index rather than a tighter poll.
    window.addEventListener('focus', load)
    return () => {
      alive = false
      window.removeEventListener('focus', load)
    }
  }, [pathsKey])

  const { checkedOut, openPrs, repos } = index

  // Paths that are LINKED worktrees. `git worktree list` reports the main checkout
  // first, which is what `isMain` marks — so everything else is a per-feature checkout.
  const linked = useMemo(
    () => new Set(repos.flatMap((r) => r.worktrees.filter((w) => !w.isMain).map((w) => w.path))),
    [repos]
  )

  return useMemo(() => {
    const rowsByBranch = new Map<string, BranchRow[]>()
    for (const r of mergeBranchRows(checkedOut, openPrs)) {
      const arr = rowsByBranch.get(r.branch)
      if (arr) arr.push(r)
      else rowsByBranch.set(r.branch, [r])
    }

    const bindingOf = new Map(bindings.map((b) => [b.sessionId, b]))
    const out = new Map<string, SessionFeature>()

    for (const s of sessions) {
      const binding = bindingOf.get(s.sessionId)
      let branch: string | null = null

      if (binding) {
        // Bound: read the branch back from the bound paths, but weigh them differently.
        //
        // A LINKED WORKTREE is cut for one feature and nothing else touches it, so its
        // live branch is authoritative — that's what makes a `feature/wip-*` → real-name
        // rename resolve correctly instead of pinning to the stale recorded name.
        //
        // A MAIN CHECKOUT is shared. Its current branch is evidence about the checkout,
        // not about this session, so it only counts when it CORROBORATES the recorded
        // branch. Taking it on its own is how three finished sessions once rendered as
        // whatever `example_dashboard` happened to be on.
        const paths = Object.values(binding.worktrees)
        const live = (p: string): string | null | undefined => liveBranch[p]

        const fromWorktree = paths.filter((p) => linked.has(p) && isFeatureBranch(live(p)))
        // Among several worktrees, the one still on the recorded branch wins; otherwise
        // the first, which is the single-worktree rename case.
        branch =
          fromWorktree.map(live).find((b) => b === binding.branch) ??
          (fromWorktree.length ? (live(fromWorktree[0]) as string) : null) ??
          // No surviving worktree: a bound main checkout may still vouch for the branch.
          paths.map(live).find((b) => isFeatureBranch(b) && b === binding.branch) ??
          null
      } else if (isFeatureBranch(s.gitBranch)) {
        // Unbound (legacy, pre-binding): trust the transcript's branch only when that
        // branch is actually checked out somewhere right now.
        if (rowsByBranch.has(s.gitBranch)) branch = s.gitBranch
      }

      if (!branch) continue
      const entries = rowsByBranch.get(branch)
      if (!entries?.length) continue
      out.set(s.sessionId, { branch, entries: sortFeatureEntries(entries) })
    }
    return out
  }, [sessions, bindings, liveBranch, linked, checkedOut, openPrs])
}
