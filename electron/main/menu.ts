import { app, Menu, shell, type BrowserWindow, type MenuItemConstructorOptions } from 'electron'
import { IPC } from '@shared/ipc'

// The macOS application menu. Menu items that map to an in-app action route
// through the SAME keyboard-shortcut registry the renderer uses: the click
// sends IPC → shortcuts.run(id). Their accelerators are DISPLAY-ONLY
// (registerAccelerator: false) so the renderer's own key handler stays the one
// source of truth and nothing double-fires. Standard editing/window roles keep
// their real accelerators (the renderer doesn't bind those keys).
//
// The visible app name is set here (menu label + About panel) WITHOUT calling
// app.setName — that would move app.getPath('userData') and orphan settings,
// window state, and the persist:harness browser session.

const APP_NAME = 'WUPHFtree'

export function installAppMenu(getWindow: () => BrowserWindow | null): void {
  const isMac = process.platform === 'darwin'
  const send = (id: string) => () => getWindow()?.webContents.send(IPC.menu.action, id)

  // A menu item bound to a registry action, with a display-only accelerator.
  const act = (label: string, id: string, accelerator?: string): MenuItemConstructorOptions => ({
    label,
    accelerator,
    registerAccelerator: false,
    click: send(id)
  })

  app.setAboutPanelOptions({
    applicationName: APP_NAME,
    applicationVersion: app.getVersion()
  })

  const template: MenuItemConstructorOptions[] = [
    ...(isMac
      ? [
          {
            label: APP_NAME,
            submenu: [
              { label: `About ${APP_NAME}`, role: 'about' },
              { type: 'separator' },
              act('Settings…', 'settings', 'Cmd+,'),
              { type: 'separator' },
              { role: 'services' },
              { type: 'separator' },
              { label: `Hide ${APP_NAME}`, role: 'hide' },
              { role: 'hideOthers' },
              { role: 'unhide' },
              { type: 'separator' },
              { label: `Quit ${APP_NAME}`, role: 'quit' }
            ]
          } as MenuItemConstructorOptions
        ]
      : []),
    {
      label: 'File',
      submenu: [
        act('New Session', 'new-agent', 'Cmd+N'),
        { type: 'separator' },
        act('Split Right', 'split-right', 'Cmd+D'),
        act('Split Down', 'split-down', 'Cmd+Shift+D'),
        { type: 'separator' },
        act('Close Pane', 'close-pane', 'Cmd+W'),
        ...(isMac ? [] : [{ type: 'separator' } as const, { role: 'quit' } as const])
      ]
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' }
      ]
    },
    {
      label: 'View',
      submenu: [
        act('Command Palette…', 'palette', 'Cmd+K'),
        act('Jump to Session…', 'jump-to-session', 'Cmd+P'),
        { type: 'separator' },
        act('Open Notes', 'toggle-notes', 'Cmd+E'),
        act('Theme & Appearance', 'theme', 'Cmd+Shift+T'),
        { type: 'separator' },
        { role: 'reload' },
        { role: 'toggleDevTools' },
        { role: 'togglefullscreen' }
      ]
    },
    {
      label: 'Sessions',
      submenu: [
        act('Jump to Next Waiting', 'jump-next-waiting', 'Cmd+J'),
        act('Jump to Previous Waiting', 'jump-prev-waiting', 'Cmd+Shift+J'),
        { type: 'separator' },
        act('Focus Next Pane', 'cycle-next-pane', 'Cmd+]'),
        act('Focus Previous Pane', 'cycle-prev-pane', 'Cmd+['),
        { type: 'separator' },
        act('Review Changes', 'diff-focused', 'Cmd+Shift+C'),
        act('Restart Agent', 'restart-agent', 'Cmd+Shift+R')
      ]
    },
    {
      label: 'Go',
      submenu: [
        act('Agents', 'nav-group-1', 'Cmd+1'),
        act('Ops', 'nav-group-2', 'Cmd+2'),
        act('Data', 'nav-group-3', 'Cmd+3'),
        { type: 'separator' },
        act('Sessions', 'goto:terminals'),
        act('Datadog', 'goto:datadog'),
        act('GitHub', 'goto:github'),
        act('Mongo', 'goto:mongo'),
        act('Knowledge', 'goto:knowledge'),
        { type: 'separator' },
        act('Issues', 'open-issues', 'Cmd+I')
      ]
    },
    {
      label: 'Window',
      submenu: [
        { role: 'minimize' },
        { role: 'zoom' },
        // ⌘W stays free for Close Pane — the window closes with ⌘⇧W.
        { label: 'Close Window', accelerator: 'Cmd+Shift+W', role: 'close' },
        ...(isMac ? [{ type: 'separator' } as const, { role: 'front' } as const] : [])
      ]
    },
    {
      role: 'help',
      submenu: [
        act('Keyboard Shortcuts', 'shortcuts', 'Cmd+/'),
        { type: 'separator' },
        {
          label: 'GitHub Repository',
          click: () => void shell.openExternal('https://github.com/joshuaow91/wuphftree')
        }
      ]
    }
  ]

  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}
