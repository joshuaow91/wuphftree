import { BrowserWindow, ipcMain, shell } from 'electron'
import { join } from 'path'
import { IPC } from '@shared/ipc'

export function registerNotesWindowIpc(getWindow: () => BrowserWindow | null): void {
  let notes: BrowserWindow | null = null
  let wanted = false
  let loaded = false
  const publish = (): void => {
    const parent = getWindow()
    if (parent && !parent.isDestroyed())
      parent.webContents.send(IPC.obsidian.windowChanged, notes?.isVisible() ?? false)
  }
  ipcMain.handle(IPC.obsidian.windowOpen, () => notes?.isVisible() ?? false)
  ipcMain.handle(IPC.obsidian.hideWindow, () => {
    wanted = false
    notes?.hide()
  })
  ipcMain.handle(IPC.obsidian.toggleWindow, async () => {
    if (notes) {
      wanted = !wanted
      if (!wanted) notes.hide()
      else if (loaded) notes.show()
      return
    }
    const parent = getWindow()
    if (!parent || parent.isDestroyed()) return
    const bounds = parent.getContentBounds()
    const panel = new BrowserWindow({
      parent,
      modal: false,
      title: 'Notes',
      x: bounds.x + bounds.width - 496,
      y: bounds.y + 52,
      width: 480,
      height: Math.min(600, bounds.height - 80),
      minWidth: 320,
      minHeight: 280,
      frame: false,
      show: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      webPreferences: { preload: join(__dirname, '../preload/index.js'), sandbox: false }
    })
    notes = panel
    wanted = true
    loaded = false
    // Keep the editor mounted so hiding Notes cannot discard pending autosaves.
    panel.on('close', (event) => {
      if (parent.isDestroyed()) return
      event.preventDefault()
      wanted = false
      panel.hide()
    })
    panel.on('show', publish)
    panel.on('hide', publish)
    panel.on('closed', () => {
      notes = null
      publish()
    })
    parent.once('closed', () => {
      if (!panel.isDestroyed()) panel.destroy()
    })
    panel.webContents.setWindowOpenHandler(({ url }) => {
      void shell.openExternal(url)
      return { action: 'deny' }
    })
    panel.webContents.on('will-navigate', (event) => event.preventDefault())
    try {
      const renderer = process.env['ELECTRON_RENDERER_URL']
      if (renderer) await panel.loadURL(`${renderer.replace(/\/$/, '')}/#notes`)
      else await panel.loadFile(join(__dirname, '../renderer/index.html'), { hash: 'notes' })
      loaded = true
      if (!panel.isDestroyed() && wanted) panel.show()
    } catch (error) {
      panel.destroy()
      throw error
    }
  })
}
