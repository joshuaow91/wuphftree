import { ipcMain, Notification, type BrowserWindow } from 'electron'
import { IPC } from '@shared/ipc'
import { devStack } from './DevStackService'
import { readRepoService } from './repoConfig'

// The harness repo shows as example_wuphftree; keep the crash toast consistent with the UI.
function displayRepo(repo: string): string {
  return repo === 'wuphftree' ? 'example_wuphftree' : repo
}

export function registerDevStackIpc(getWindow: () => BrowserWindow | null): void {
  const startup = devStack
    .reapStale()
    .catch((error) => console.error('[devstack] stale-process cleanup failed:', error))
  // Push stack state to the renderer whenever it changes (start/stop/exit), so the
  // sidebar's Activate badges stay live without polling.
  devStack.setOnChange(() => {
    const win = getWindow()
    if (win && !win.isDestroyed()) win.webContents.send(IPC.devstack.status, devStack.state())
  })

  // A dev server that dies on its own used to silently revert to "Stopped" — tell the
  // user why (exit code + the tail of its log), so a flaky boot is diagnosable. The
  // full log is still under ⌘L (Dev Server Logs).
  devStack.setOnCrash(({ repo, code, signal, tail }) => {
    if (!Notification.isSupported()) return
    const how = code != null ? `exit ${code}` : signal ? `signal ${signal}` : 'stopped'
    const n = new Notification({
      title: `${displayRepo(repo)} dev server stopped (${how})`,
      body: tail || "No output captured — open the session's Logs tab for the full log.",
      silent: true
    })
    n.on('click', () => {
      const w = getWindow()
      w?.show()
      w?.focus()
    })
    n.show()
  })

  ipcMain.handle(IPC.devstack.services, () => devStack.services())
  ipcMain.handle(IPC.devstack.configured, (_e, cwd: string) => Boolean(readRepoService(cwd)))
  ipcMain.handle(IPC.devstack.state, async () => {
    await startup
    return devStack.state()
  })
  ipcMain.handle(
    IPC.devstack.activate,
    async (
      _e,
      repo: string,
      cwd: string,
      env?: { profile?: 'dev' | 'prod'; workos?: 'dev' | 'prod'; mongo?: 'dev' | 'prod' }
    ) => {
      await startup
      await devStack.activate(repo, cwd, env)
      return devStack.state()
    }
  )
  ipcMain.handle(IPC.devstack.stop, async (_e, cwd: string) => {
    await startup
    await devStack.stop(cwd)
    return devStack.state()
  })
  ipcMain.handle(IPC.devstack.logs, (_e, cwd: string) => devStack.logs(cwd))
}

export function stopAllDevStacks(): Promise<void> {
  return devStack.stopAll()
}
