import { exec } from 'child_process'
import { ipcMain } from 'electron'
import { IPC } from '@shared/ipc'
import type { ShellRunResult } from '@shared/types'

// The composer's `!command`, run the way the terminal runs it: the user's own
// command in the session's cwd, its output shown at once and read by the agent on the
// next turn. It is NOT a tool call, so it never reaches safetyPreToolUse or a
// permission prompt — the user typed it, exactly as they would in a terminal, and
// gating your own shell behind an approval dialog would be theatre.
//
// PATH comes from process.env, which inheritLoginPath has already replaced with the
// login shell's — without that a GUI-launched Electron sees a stub PATH and `gh`,
// `git` and every version-managed binary would be missing.

const TIMEOUT_MS = 120_000
const MAX_BUFFER = 16 * 1024 * 1024
/** Per stream. A runaway command should not push a megabyte into the next prompt. */
const MAX_CHARS = 60_000

function clip(s: string): string {
  if (s.length <= MAX_CHARS) return s
  return `${s.slice(0, MAX_CHARS)}\n… ${s.length - MAX_CHARS} more characters`
}

export function runShell(command: string, cwd: string): Promise<ShellRunResult> {
  return new Promise((resolve) => {
    exec(
      command,
      { cwd, timeout: TIMEOUT_MS, maxBuffer: MAX_BUFFER, shell: process.env.SHELL || '/bin/zsh' },
      (err, stdout, stderr) => {
        // A non-zero exit is a RESULT, not a failure to report: `grep` finding
        // nothing exits 1 and the user still wants to see it.
        const killed = !!err && (err as { killed?: boolean }).killed
        const code = err ? (typeof err.code === 'number' ? err.code : 1) : 0
        const err2 = stderr ?? ''
        resolve({
          stdout: clip(stdout ?? ''),
          stderr: clip(killed ? `${err2}\n(timed out after ${TIMEOUT_MS / 1000}s)` : err2),
          code
        })
      }
    )
  })
}

export function registerShellIpc(): void {
  ipcMain.handle(IPC.shell.run, (_e, command: string, cwd: string) => runShell(command, cwd))
}
