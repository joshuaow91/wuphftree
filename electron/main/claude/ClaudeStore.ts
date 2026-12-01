import { readdir, readFile, rm, unlink } from 'fs/promises'
import { homedir } from 'os'
import { join } from 'path'
import chokidar, { type FSWatcher } from 'chokidar'
import { BrowserWindow, ipcMain } from 'electron'
import { IPC } from '@shared/ipc'
import { getSessionAgents, getSessionEditedFiles } from './sessionTasks'
import { preflightCleanup } from '../session/sessionCleanup'
import { getSessionTranscript } from './sessionTranscript'
import type { ClaudeProject, ClaudeSession } from '@shared/types'
import { parseSessionFile } from './jsonlSession'
import { displayNameFromPath, slugToPathFallback } from './slug'
import { providerById, providers } from '../agents/registry'
import { sessionBindings } from '../session/SessionBindingStore'
import { codexChat } from '../chat/CodexChatSession'
import { cleanupSessionWorktrees, setInactiveWorktreeSessions } from '../git/WorktreeCleanup'

const CLAUDE_DIR = join(homedir(), '.claude')
const PROJECTS_DIR = join(CLAUDE_DIR, 'projects')
const SESSIONS_DIR = join(CLAUDE_DIR, 'sessions')

interface LiveInfo {
  pid: number
  status: string
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    // ESRCH = no such process; EPERM = alive but not ours (still alive).
    return (err as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/** Every alive process whose session file carries this sessionId (a session can
 * have several when it was opened in multiple panes). */
async function pidsForSession(sessionId: string): Promise<number[]> {
  let files: string[]
  try {
    files = await readdir(SESSIONS_DIR)
  } catch {
    return []
  }
  const pids: number[] = []
  await Promise.all(
    files
      .filter((f) => f.endsWith('.json'))
      .map(async (f) => {
        try {
          const o = JSON.parse(await readFile(join(SESSIONS_DIR, f), 'utf8')) as {
            sessionId?: string
            pid?: number
          }
          if (o.sessionId === sessionId && typeof o.pid === 'number' && isProcessAlive(o.pid))
            pids.push(o.pid)
        } catch {
          /* ignore */
        }
      })
  )
  return [...new Set(pids)]
}

/** Map of sessionId -> live info, for sessions whose pid is an alive process. */
async function readLiveSessions(): Promise<Map<string, LiveInfo>> {
  const live = new Map<string, LiveInfo>()
  let files: string[]
  try {
    files = await readdir(SESSIONS_DIR)
  } catch {
    return live
  }
  await Promise.all(
    files
      .filter((f) => f.endsWith('.json'))
      .map(async (f) => {
        try {
          const raw = await readFile(join(SESSIONS_DIR, f), 'utf8')
          const o = JSON.parse(raw) as { sessionId?: string; pid?: number; status?: string }
          if (o.sessionId && typeof o.pid === 'number' && isProcessAlive(o.pid)) {
            live.set(o.sessionId, { pid: o.pid, status: o.status ?? 'idle' })
          }
        } catch {
          /* ignore malformed session file */
        }
      })
  )
  return live
}

/** Pick the most frequent non-null cwd among a project's sessions. */
function resolveProjectPath(slug: string, sessions: ClaudeSession[]): string {
  const counts = new Map<string, number>()
  for (const s of sessions) {
    if (s.cwd) counts.set(s.cwd, (counts.get(s.cwd) ?? 0) + 1)
  }
  let best: string | null = null
  let bestN = 0
  for (const [path, n] of counts) {
    if (n > bestN) {
      best = path
      bestN = n
    }
  }
  return best ?? slugToPathFallback(slug)
}

function activityKey(s: { lastActivityAt: string | null; startedAt: string | null }): number {
  const t = s.lastActivityAt ?? s.startedAt
  return t ? Date.parse(t) : 0
}

export async function buildProjects(): Promise<ClaudeProject[]> {
  const live = await readLiveSessions()

  let slugs: string[]
  try {
    const entries = await readdir(PROJECTS_DIR, { withFileTypes: true })
    slugs = entries.filter((e) => e.isDirectory()).map((e) => e.name)
  } catch {
    return []
  }

  const projects: ClaudeProject[] = []

  await Promise.all(
    slugs.map(async (slug) => {
      const dir = join(PROJECTS_DIR, slug)
      let jsonlFiles: string[]
      try {
        jsonlFiles = (await readdir(dir)).filter((f) => f.endsWith('.jsonl'))
      } catch {
        return
      }
      if (jsonlFiles.length === 0) return

      const metas = (
        await Promise.all(jsonlFiles.map((f) => parseSessionFile(join(dir, f))))
      ).filter((m): m is NonNullable<typeof m> => m !== null)
      if (metas.length === 0) return

      const sessions: ClaudeSession[] = metas.map((m) => ({
        providerId: 'claude',
        sessionId: m.sessionId,
        title: m.title,
        cwd: m.cwd ?? '',
        gitBranch: m.gitBranch,
        startedAt: m.startedAt,
        lastActivityAt: m.lastActivityAt,
        live: live.get(m.sessionId) ?? null,
        messageCount: m.messageCount,
        permissionMode: m.permissionMode,
        busy: m.busy,
        awaitingInput: m.awaitingInput,
        note: m.note
      }))

      sessions.sort((a, b) => activityKey(b) - activityKey(a))

      const path = resolveProjectPath(slug, sessions)
      // Backfill empty cwd with the resolved project path for display/launch.
      for (const s of sessions) if (!s.cwd) s.cwd = path

      projects.push({ providerId: 'claude', slug, path, name: displayNameFromPath(path), sessions })
    })
  )

  projects.sort((a, b) => activityKey(b.sessions[0]) - activityKey(a.sessions[0]))
  return projects
}

/** Delete a session transcript (and its sidecar dir) from disk. */
export async function deleteSession(slug: string, sessionId: string): Promise<void> {
  const dir = join(PROJECTS_DIR, slug)
  await unlink(join(dir, `${sessionId}.jsonl`))
  await rm(join(dir, sessionId), { recursive: true, force: true }).catch(() => {})
}

let watchers: FSWatcher[] = []

export function registerClaudeIpc(getWindow: () => BrowserWindow | null): void {
  const owners = new Map<string, string>()
  const providerProjects = new Map<string, ClaudeProject[]>()
  const allProjects = async (refresh?: ReadonlySet<string>): Promise<ClaudeProject[]> => {
    const groups = await Promise.all(
      providers.map(async (provider) => {
        if (!refresh || refresh.has(provider.id) || !providerProjects.has(provider.id)) {
          const projects = await provider.getProjects().catch(() => [])
          providerProjects.set(provider.id, projects)
        }
        return providerProjects.get(provider.id) ?? []
      })
    )
    const projects = groups.flat()
    setInactiveWorktreeSessions(
      projects.flatMap((project) =>
        project.sessions
          .filter(
            (session) => !session.live && (session.providerId === 'claude' || session.archived)
          )
          .map((session) => session.sessionId)
      )
    )
    for (const project of projects)
      for (const session of project.sessions) owners.set(session.sessionId, session.providerId)
    return projects.sort((a, b) => {
      const ta = activityKey(a.sessions[0] ?? { lastActivityAt: null, startedAt: null })
      const tb = activityKey(b.sessions[0] ?? { lastActivityAt: null, startedAt: null })
      return tb - ta
    })
  }
  ipcMain.handle(IPC.claude.getProjects, () => allProjects())
  ipcMain.handle(
    IPC.claude.deleteSession,
    async (
      _e,
      slug: string,
      sessionId: string,
      providerId?: string,
      discardLocalChanges = false
    ) => {
      const cleanup = await cleanupSessionWorktrees(sessionId, discardLocalChanges)
      if (cleanup.status !== 'cleaned' && sessionBindings.get(sessionId)) {
        throw new Error(`Worktrees were left intact: ${cleanup.detail}`)
      }
      await providerById(providerId ?? owners.get(sessionId)).deleteSession(slug, sessionId)
      // The binding is WUPHFtree's, not the provider's, so the provider never clears it.
      // Left behind it owns a worktree that nothing can clean (close-and-clean is the
      // only remover and its row is gone) and blocks a later session reusing the branch.
      sessionBindings.remove(sessionId)
    }
  )
  // Close a live session: terminate ALL its processes (a session opened in several
  // panes has several) so the row reliably flips to dormant. The conversation
  // stays on disk and is resumable; only the running processes are killed.
  ipcMain.handle(IPC.claude.killSession, async (_e, sessionId: string) => {
    const pids = await pidsForSession(sessionId)
    for (const p of pids) {
      try {
        process.kill(p, 'SIGTERM')
      } catch {
        /* gone */
      }
    }
    // A busy claude can catch SIGTERM and linger, and an immediate refresh races
    // the processes actually dying — so escalate to SIGKILL for any survivors,
    // then refresh once they're truly gone.
    const settle = (): void => {
      for (const p of pids) {
        if (isProcessAlive(p)) {
          try {
            process.kill(p, 'SIGKILL')
          } catch {
            /* gone */
          }
        }
      }
      pushUpdate()
    }
    setTimeout(settle, 1500)
    pushUpdate() // optimistic immediate refresh
  })
  ipcMain.handle(IPC.claude.sessionAgents, (_e, sessionId: string) => getSessionAgents(sessionId))
  ipcMain.handle(IPC.claude.sessionEditedFiles, (_e, sessionId: string) =>
    getSessionEditedFiles(sessionId)
  )
  ipcMain.handle(IPC.claude.sessionTasks, (_e, sessionId: string, providerId?: string) =>
    providerById(providerId ?? owners.get(sessionId)).sessionTasks(sessionId)
  )
  ipcMain.handle(IPC.claude.sessionLinks, (_e, sessionId: string, providerId?: string) =>
    providerById(providerId ?? owners.get(sessionId)).sessionLinks(sessionId)
  )
  ipcMain.handle(IPC.claude.cleanupPreflight, (_e, sessionId: string) =>
    preflightCleanup(sessionId)
  )
  // Absent on an agent that doesn't record pr-link entries: no shipped history is the
  // right answer there, not a wrong one derived some other way.
  ipcMain.handle(IPC.claude.sessionShipped, (_e, sessionId: string, providerId?: string) => {
    const p = providerById(providerId ?? owners.get(sessionId))
    return p.sessionShipped?.(sessionId) ?? { merged: [], closed: [], open: [] }
  })
  ipcMain.handle(IPC.claude.sessionPlan, (_e, sessionId: string, providerId?: string) =>
    providerById(providerId ?? owners.get(sessionId)).sessionPlan(sessionId)
  )
  ipcMain.handle(IPC.claude.sessionPlanPath, (_e, sessionId: string, providerId?: string) => {
    const provider = providerById(providerId ?? owners.get(sessionId))
    return provider.sessionPlanPath?.(sessionId) ?? null
  })
  ipcMain.handle(IPC.claude.sessionTranscript, (_e, sessionId: string, providerId?: string) =>
    (providerId ?? owners.get(sessionId)) === 'codex'
      ? codexChat.transcript(sessionId)
      : getSessionTranscript(sessionId)
  )

  let timer: NodeJS.Timeout | null = null
  const pendingProviders = new Set<string>()
  let refreshAll = false
  let lastPayload = ''
  const pushUpdate = (providerId?: string): void => {
    if (providerId) pendingProviders.add(providerId)
    else refreshAll = true
    // Coalesce a burst without postponing forever while a transcript is streaming.
    if (timer) return
    timer = setTimeout(async () => {
      timer = null
      const refresh = refreshAll ? undefined : new Set(pendingProviders)
      pendingProviders.clear()
      refreshAll = false
      const projects = await allProjects(refresh)
      const payload = JSON.stringify(projects)
      if (payload === lastPayload) return
      lastPayload = payload
      const win = getWindow()
      if (win && !win.isDestroyed()) win.webContents.send(IPC.claude.sidebarUpdate, projects)
    }, 750)
  }

  watchers = providers.map((provider) => {
    const providerWatcher = chokidar.watch(provider.watchPaths(), {
      ignoreInitial: true,
      depth: provider.watchDepth ?? 2,
      awaitWriteFinish: { stabilityThreshold: 200, pollInterval: 50 }
    })
    providerWatcher.on('all', () => pushUpdate(provider.id))
    return providerWatcher
  })
}

export async function disposeClaudeWatcher(): Promise<void> {
  await Promise.all(watchers.map((watcher) => watcher.close()))
  watchers = []
}
