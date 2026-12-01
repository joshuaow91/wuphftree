import { existsSync, readFileSync, writeFileSync } from 'fs'
import { join } from 'path'
import { app } from 'electron'
import type { SessionBinding } from '@shared/types'

// Persistent session ↔ branch bindings. A session is bound to a feature branch and
// the per-repo worktrees it works in; everything downstream (cwd, ports, dev server,
// browser, diff) derives from the binding instead of being inferred from the
// session's cwd. This store is intentionally additive — nothing is required to have
// a binding, and callers fall back to today's cwd-based inference when one is absent.

class SessionBindingStore {
  private map: Map<string, SessionBinding> | null = null

  private path(): string {
    return join(app.getPath('userData'), 'session-bindings.json')
  }

  private load(): Map<string, SessionBinding> {
    if (this.map) return this.map
    const m = new Map<string, SessionBinding>()
    try {
      if (existsSync(this.path())) {
        const parsed = JSON.parse(readFileSync(this.path(), 'utf8')) as Record<
          string,
          SessionBinding
        >
        for (const [id, b] of Object.entries(parsed)) m.set(id, b)
      }
    } catch {
      /* start fresh */
    }
    this.map = m
    return m
  }

  private save(): void {
    if (!this.map) return
    try {
      writeFileSync(this.path(), JSON.stringify(Object.fromEntries(this.map), null, 2))
    } catch {
      /* read-only fs — in-memory still works this session */
    }
  }

  get(sessionId: string): SessionBinding | undefined {
    return this.load().get(sessionId)
  }

  all(): SessionBinding[] {
    return [...this.load().values()]
  }

  /** Create or replace a session's binding (branch + any known worktrees). */
  set(binding: SessionBinding): SessionBinding {
    this.load().set(binding.sessionId, binding)
    this.save()
    return binding
  }

  /** Record that this session now works in `repo` at `worktreePath` (lazy add). */
  addWorktree(sessionId: string, repo: string, worktreePath: string): SessionBinding | undefined {
    const b = this.load().get(sessionId)
    if (!b) return undefined
    if (b.worktrees[repo] === worktreePath) return b
    b.worktrees = { ...b.worktrees, [repo]: worktreePath }
    this.save()
    return b
  }

  remove(sessionId: string): void {
    if (this.load().delete(sessionId)) this.save()
  }

  rekey(fromSessionId: string, toSessionId: string): SessionBinding | undefined {
    const binding = this.load().get(fromSessionId)
    if (!binding) return undefined
    this.load().delete(fromSessionId)
    const next = { ...binding, sessionId: toSessionId }
    this.load().set(toSessionId, next)
    this.save()
    return next
  }
}

export const sessionBindings = new SessionBindingStore()
