import { execFile } from 'child_process'
import { readFileSync, readdirSync, writeFileSync } from 'fs'
import { homedir } from 'os'
import { join } from 'path'
import { promisify } from 'util'
import { app, BrowserWindow, ipcMain } from 'electron'
import { IPC } from '@shared/ipc'
import type { TerminalSpawnOptions } from '@shared/types'
import type { AgentState } from '@shared/types'
import { XtermPtyBackend } from './XtermPtyBackend'
import { classify, onUserInput, visibleTail } from './agentState'

const pexec = promisify(execFile)

// Resolve the claude session currently running inside a pty (by its pid). Walks
// the process tree so it stays correct across `/clear` (which spawns a new
// session id on the same pty) — far more robust than the renderer guessing.
async function sessionForPtyPid(ptyPid: number): Promise<string | null> {
  const sdir = join(homedir(), '.claude', 'sessions')
  const live: { pid: number; sessionId: string; updatedAt: number }[] = []
  try {
    for (const f of readdirSync(sdir)) {
      if (!f.endsWith('.json')) continue
      try {
        const o = JSON.parse(readFileSync(join(sdir, f), 'utf8')) as {
          pid?: number
          sessionId?: string
          updatedAt?: number
        }
        if (o.sessionId && typeof o.pid === 'number')
          live.push({ pid: o.pid, sessionId: o.sessionId, updatedAt: o.updatedAt ?? 0 })
      } catch {
        /* ignore */
      }
    }
  } catch {
    return null
  }
  if (!live.length) return null

  const ppid: Record<number, number> = {}
  try {
    const { stdout } = await pexec('ps', ['-axo', 'pid=,ppid='])
    for (const line of stdout.split('\n')) {
      const m = line.trim().match(/^(\d+)\s+(\d+)$/)
      if (m) ppid[Number(m[1])] = Number(m[2])
    }
  } catch {
    return null
  }
  const isDescendant = (pid: number): boolean => {
    let p = pid
    for (let n = 0; p && p !== 1 && n < 50; n++) {
      if (p === ptyPid) return true
      p = ppid[p]
    }
    return false
  }
  const matches = live.filter((s) => isDescendant(s.pid)).sort((a, b) => b.updatedAt - a.updatedAt)
  return matches[0]?.sessionId ?? null
}

const backend = new XtermPtyBackend()

type PtySession = ReturnType<XtermPtyBackend['spawn']>
const sessions = new Map<string, PtySession>()
// Recent output per session, so a re-mounted pane (layout change / reorder) can
// replay history instead of showing a blank terminal. The PTY keeps running.
const buffers = new Map<string, string>()
// Trailing output replayed into a re-mounted pane (restart / layout change). Larger
// = more scrollable history survives a re-mount, at a few MB of memory per session
// and a slightly slower one-time replay. Claude's TUI churns a lot of redraw bytes,
// so keep this generous. Pairs with xterm's `scrollback` line cap in TerminalPane.
const MAX_BUFFER = 4 * 1024 * 1024

// Maps a live pty -> the claude session id it's resuming, so we can adopt an
// existing process instead of spawning a duplicate. A renderer reload (sleep/wake
// or the dev boot race) re-runs layout hydration; without this, every reload
// spawns a fresh `claude --resume <id>`, piling up duplicate processes that all
// hammer the API for the same conversation (rate limits) and clobber its shared
// transcript. We dedup only on resume/session-id commands so multiple *fresh*
// `claude` panes in the same cwd are still allowed.
const resumeKeys = new Map<string, string>()
function resumeIdOf(cmd?: string): string | null {
  const m = cmd?.match(
    /(?:--(?:resume|session-id)[= ]+|\bcodex\s+resume\s+|\bpi\s+--session\s+)([a-f0-9-]{8,})/i
  )
  return m ? m[1] : null
}

// What each pane's agent is doing, derived from its output (see agentState.ts).
const states = new Map<string, AgentState>()
const classifyTimers = new Map<string, NodeJS.Timeout>()

export function registerTerminalIpc(getWindow: () => BrowserWindow | null): void {
  const send = (channel: string, payload: unknown): void => {
    const win = getWindow()
    if (win && !win.isDestroyed()) win.webContents.send(channel, payload)
  }

  const setState = (id: string, next: AgentState): void => {
    if (states.get(id) === next) return
    states.set(id, next)
    send(IPC.terminal.state, { id, state: next })
  }

  // Coalesce: a busy agent emits constantly, and we only care about transitions.
  const scheduleClassify = (id: string): void => {
    if (classifyTimers.has(id)) return
    classifyTimers.set(
      id,
      setTimeout(() => {
        classifyTimers.delete(id)
        const prev = states.get(id) ?? 'idle'
        setState(id, classify(visibleTail(buffers.get(id) ?? ''), prev))
      }, 350)
    )
  }

  ipcMain.handle(IPC.terminal.create, (_e, opts: TerminalSpawnOptions): string => {
    // Adopt an already-running pty for the same resumed session rather than
    // spawning a duplicate (handlers run to completion, so same-tick hydration
    // calls can't race past this check).
    const resumeId = resumeIdOf(opts.initialCommand)
    if (resumeId) {
      for (const [id, rid] of resumeKeys) {
        if (rid === resumeId && sessions.has(id)) return id
      }
    }

    const session = backend.spawn(opts)
    sessions.set(session.id, session)
    buffers.set(session.id, '')
    if (resumeId) resumeKeys.set(session.id, resumeId)

    session.onData((data) => {
      const buf = (buffers.get(session.id) ?? '') + data
      buffers.set(session.id, buf.length > MAX_BUFFER ? buf.slice(-MAX_BUFFER) : buf)
      send(IPC.terminal.data, { id: session.id, data })
      scheduleClassify(session.id)
    })
    session.onExit(({ exitCode, signal }) => {
      send(IPC.terminal.exit, { id: session.id, exitCode, signal })
      sessions.delete(session.id)
      buffers.delete(session.id)
      resumeKeys.delete(session.id)
      clearTimeout(classifyTimers.get(session.id))
      classifyTimers.delete(session.id)
      states.delete(session.id)
    })

    return session.id
  })

  ipcMain.handle(IPC.terminal.getBuffer, (_e, id: string): string => buffers.get(id) ?? '')

  ipcMain.handle(IPC.terminal.sessionFor, (_e, id: string): Promise<string | null> => {
    const s = sessions.get(id)
    return s ? sessionForPtyPid(s.pid) : Promise.resolve(null)
  })

  // Durable layout backup on disk, mirroring the renderer's localStorage. Survives
  // an HMR/state wipe so the layout can always be recovered (see getLayout below).
  const layoutFile = (): string => join(app.getPath('userData'), 'terminal-layout.json')
  ipcMain.handle(IPC.terminal.saveLayout, (_e, json: string) => {
    try {
      if (json && json.length > 2) writeFileSync(layoutFile(), json)
    } catch {
      /* ignore */
    }
  })
  ipcMain.handle(IPC.terminal.getLayout, (): string => {
    try {
      return readFileSync(layoutFile(), 'utf8')
    } catch {
      return ''
    }
  })

  ipcMain.on(IPC.terminal.write, (_e, id: string, data: string) => {
    // Engaging with a finished run clears it back to idle.
    const prev = states.get(id)
    if (prev) setState(id, onUserInput(prev))
    sessions.get(id)?.write(data)
  })

  ipcMain.on(IPC.terminal.resize, (_e, id: string, cols: number, rows: number) => {
    sessions.get(id)?.resize(cols, rows)
  })

  ipcMain.on(IPC.terminal.kill, (_e, id: string) => {
    const session = sessions.get(id)
    if (session) {
      session.kill()
      sessions.delete(id)
      buffers.delete(id)
    }
  })

  ipcMain.handle(IPC.terminal.killAndWait, async (_e, id: string): Promise<void> => {
    const session = sessions.get(id)
    if (!session) return
    await new Promise<void>((resolve) => {
      let settled = false
      const finish = (): void => {
        if (settled) return
        settled = true
        resolve()
      }
      // Codex closes its rollout writer immediately after process exit, but the
      // release reaches App Server asynchronously. Give that cleanup one tick.
      session.onExit(() => setTimeout(finish, 300))
      session.kill()
      // A broken pty should not strand the renderer forever. Normal Codex/Claude
      // exits arrive almost immediately; this is only an error-path ceiling.
      setTimeout(finish, 5000)
    })
    sessions.delete(id)
    buffers.delete(id)
    resumeKeys.delete(id)
  })
}

export function killAllTerminals(): void {
  for (const session of sessions.values()) session.kill()
  sessions.clear()
}
