import { beforeEach, describe, expect, it, vi } from 'vitest'

const { handlers, panels, BrowserWindow } = vi.hoisted(() => {
  const handlers = new Map<string, (...args: any[]) => any>()
  const panels: any[] = []
  const BrowserWindow = vi.fn(function (this: any, options: unknown) {
    this.options = options
    this.visible = false
    this.destroyed = false
    this.events = new Map<string, (...args: any[]) => void>()
    this.on = vi.fn((name, fn) => this.events.set(name, fn))
    this.isVisible = () => this.visible
    this.isDestroyed = () => this.destroyed
    this.show = vi.fn(() => {
      this.visible = true
      this.events.get('show')?.()
    })
    this.hide = vi.fn(() => {
      this.visible = false
      this.events.get('hide')?.()
    })
    this.destroy = vi.fn(() => {
      this.destroyed = true
      this.events.get('closed')?.()
    })
    this.loadURL = vi.fn().mockResolvedValue(undefined)
    this.loadFile = vi.fn().mockResolvedValue(undefined)
    this.webContents = { setWindowOpenHandler: vi.fn(), on: vi.fn() }
    panels.push(this)
  })
  return { handlers, panels, BrowserWindow }
})
vi.mock('electron', () => ({
  BrowserWindow,
  ipcMain: { handle: (name: string, fn: (...args: any[]) => any) => handlers.set(name, fn) },
  shell: { openExternal: vi.fn() }
}))

import { IPC } from '../../shared/ipc'
import { registerNotesWindowIpc } from '../../electron/main/obsidian/registerNotesWindowIpc'

describe('floating Notes window', () => {
  let parent: any
  beforeEach(() => {
    panels.length = 0
    handlers.clear()
    parent = {
      isDestroyed: () => false,
      getContentBounds: () => ({ x: 100, y: 100, width: 1400, height: 900 }),
      once: vi.fn(),
      webContents: { send: vi.fn() }
    }
    registerNotesWindowIpc(() => parent)
  })
  const invoke = (channel: string) => handlers.get(channel)!()

  it('opens at the right without resizing the parent and toggles the same editor', async () => {
    await invoke(IPC.obsidian.toggleWindow)
    const panel = panels[0]
    expect(panel.options.modal).toBe(false)
    expect(panel.options).toMatchObject({ parent, frame: false, x: 1004, y: 152, width: 480 })
    expect(panel.loadFile).toHaveBeenCalledWith(expect.any(String), { hash: 'notes' })
    expect(invoke(IPC.obsidian.windowOpen)).toBe(true)
    await invoke(IPC.obsidian.toggleWindow)
    expect(panel.visible).toBe(false)
    await invoke(IPC.obsidian.toggleWindow)
    expect(panels).toHaveLength(1)
    expect(panel.visible).toBe(true)
    expect(panel.destroy).not.toHaveBeenCalled()
  })

  it('hides on X without destroying notes, and does not close on blur', async () => {
    await invoke(IPC.obsidian.toggleWindow)
    const panel = panels[0]
    expect(panel.events.has('blur')).toBe(false)
    invoke(IPC.obsidian.hideWindow)
    expect(panel.visible).toBe(false)
    expect(panel.destroy).not.toHaveBeenCalled()
    expect(parent.webContents.send).toHaveBeenLastCalledWith(IPC.obsidian.windowChanged, false)
  })

  it('destroys the child only when the app window is gone', async () => {
    await invoke(IPC.obsidian.toggleWindow)
    const event = { preventDefault: vi.fn() }
    panels[0].events.get('close')(event)
    expect(event.preventDefault).toHaveBeenCalled()
    const closeParent = parent.once.mock.calls.find(([event]: string[]) => event === 'closed')[1]
    closeParent()
    expect(panels[0].destroy).toHaveBeenCalledOnce()
  })

  it('does not reopen if toggled closed before the first load completes', async () => {
    const opening = invoke(IPC.obsidian.toggleWindow)
    await invoke(IPC.obsidian.toggleWindow)
    await opening
    expect(panels[0].visible).toBe(false)
    expect(panels[0].show).not.toHaveBeenCalled()
  })
})
