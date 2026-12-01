import { execFile } from 'child_process'
import { join } from 'path'
import { promisify } from 'util'
import { app, BrowserWindow, ipcMain, Notification } from 'electron'
import { IPC } from '@shared/ipc'
import { getSettings } from '../settings/SettingsStore'
import { listMyPRsAll, listReviewPRs } from '../github/GitHubService'

const pexec = promisify(execFile)
let getWin: () => BrowserWindow | null = () => null

// The "faahhhhhh" recording we already use as cmux's custom notification sound,
// copied in so it travels with the repo -- like build/icon.png, and unlike
// cmux's copy under ~/.config, which only exists on one machine.
function soundFile(): string {
  return join(app.getAppPath(), 'build', 'sounds', 'wuphftree.mp3')
}

/**
 * Play the WUPHFtree sound. afplay rather than the renderer so a notification still
 * sounds when the window is hidden, and detached from the Notification itself
 * because Electron's `sound` option only accepts sounds installed in
 * ~/Library/Sounds -- not a file we ship. Failure is silent on purpose: a
 * missing sound must never swallow the notification.
 */
export function playNotifySound(): void {
  if (process.platform !== 'darwin') return
  execFile('afplay', [soundFile()], () => {})
}

function notify(title: string, body: string): void {
  if (!Notification.isSupported()) return
  const sound = getSettings().notifySound ?? 'wuphftree'
  // 'system' lets macOS play its own sound; the others must not double up.
  const n = new Notification({ title, body, silent: sound !== 'system' })
  n.on('click', () => {
    const w = getWin()
    w?.show()
    w?.focus()
  })
  n.show()
  if (sound === 'wuphftree') playNotifySound()
}

const seenReview = new Set<string>()
let firstReview = true
const myOpen = new Map<string, { number: number; repo: string; title: string }>()
let firstMine = true

async function poll(): Promise<void> {
  const s = getSettings()

  if (s.notifyPrReview) {
    try {
      const prs = await listReviewPRs()
      for (const pr of prs) {
        if (!seenReview.has(pr.url)) {
          seenReview.add(pr.url)
          if (!firstReview) notify('Review requested', `#${pr.number} · ${pr.title}`)
        }
      }
      firstReview = false
    } catch {
      /* gh unavailable */
    }
  }

  if (s.notifyPrMerged) {
    try {
      const prs = await listMyPRsAll()
      const cur = new Set(prs.map((p) => p.url))
      for (const [url, info] of [...myOpen]) {
        if (!cur.has(url)) {
          try {
            const { stdout } = await pexec('gh', [
              'pr',
              'view',
              String(info.number),
              '-R',
              info.repo,
              '--json',
              'state'
            ])
            if (JSON.parse(stdout).state === 'MERGED' && !firstMine)
              notify('PR merged', `#${info.number} · ${info.title}`)
          } catch {
            /* ignore */
          }
          myOpen.delete(url)
        }
      }
      for (const p of prs)
        if (!myOpen.has(p.url))
          myOpen.set(p.url, { number: p.number, repo: p.repo, title: p.title })
      firstMine = false
    } catch {
      /* ignore */
    }
  }
}

export function registerNotifications(getWindow: () => BrowserWindow | null): void {
  getWin = getWindow
  ipcMain.handle(IPC.system.notify, (_e, title: string, body: string) => notify(title, body))
  // Settings previews the chime on selection, without posting a notification.
  ipcMain.handle(IPC.system.playNotifySound, () => playNotifySound())
  setTimeout(() => void poll(), 8000) // initial: seed "seen" sets without spamming
  setInterval(() => void poll(), 3 * 60 * 1000)
}
