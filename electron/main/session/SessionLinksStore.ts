import { existsSync, readFileSync, writeFileSync } from 'fs'
import { join } from 'path'
import { app } from 'electron'
import type { SessionPrLink } from '@shared/types'

// What each session SHIPPED — the PRs it opened, harvested from the authoritative
// `pr-link` entries in its own transcript.
//
// This is deliberately NOT the session binding. The binding answers "where does this
// session work right now" (cwd, ports, dev server, diff) and is a mutable pointer that
// gets replaced; this answers "what did it already do" and only ever grows. Keeping
// them apart is what stops history from being able to claim a session has a live
// feature — see useSessionFeature's note on why a blank line beats a confident wrong
// answer. Nothing here may ever be used to derive a branch.
//
// `offsets` is what makes this affordable: transcripts are append-only, so each scan
// resumes from the byte it stopped at instead of re-reading the file. The largest
// transcript on this machine is 259MB and a live session's changes every message.

interface Entry {
  sessionId: string
  prs: SessionPrLink[]
  /** Absolute transcript path → bytes already scanned. One per file: a session's own
   *  transcript plus one per subagent. */
  offsets: Record<string, number>
}

class SessionLinksStore {
  private map: Map<string, Entry> | null = null

  private path(): string {
    return join(app.getPath('userData'), 'session-links.json')
  }

  private load(): Map<string, Entry> {
    if (this.map) return this.map
    const m = new Map<string, Entry>()
    try {
      if (existsSync(this.path())) {
        const parsed = JSON.parse(readFileSync(this.path(), 'utf8')) as Record<string, Entry>
        for (const [id, e] of Object.entries(parsed))
          // Tolerate a half-written or older-shaped file rather than throwing the whole
          // index away: a malformed entry just rescans from zero.
          if (e && Array.isArray(e.prs)) m.set(id, { ...e, offsets: e.offsets ?? {} })
      }
    } catch {
      /* start fresh — this is a cache, not a source of truth */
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

  get(sessionId: string): Entry | undefined {
    return this.load().get(sessionId)
  }

  set(entry: Entry): Entry {
    this.load().set(entry.sessionId, entry)
    this.save()
    return entry
  }
}

export const sessionLinks = new SessionLinksStore()
