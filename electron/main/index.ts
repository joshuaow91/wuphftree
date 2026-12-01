import { execFile } from 'child_process'
import { existsSync, readFileSync, writeFileSync } from 'fs'
import { join } from 'path'
import {
  app,
  BrowserWindow,
  shell,
  ipcMain,
  session,
  clipboard,
  nativeTheme,
  desktopCapturer
} from 'electron'
import { IPC } from '@shared/ipc'
import type { AgentProviderId, SessionBinding, StartBoundInput } from '@shared/types'
import { inheritLoginPath } from './env/inheritLoginPath'
import { sessionBindings } from './session/SessionBindingStore'
import { ensureBinding } from './session/sessionBindingResolver'
import { startBoundSession, addRepoToFeature } from './session/startBoundSession'
import { registerDevtoolsIpc } from './devtools/registerDevtoolsIpc'
import { registerSettingsIpc } from './settings/registerSettingsIpc'
import { registerAgentIpc } from './agent/registerAgentIpc'
import { registerDatadogIpc } from './datadog/registerDatadogIpc'
import { registerObsidianIpc } from './obsidian/registerObsidianIpc'
import { registerNotesWindowIpc } from './obsidian/registerNotesWindowIpc'
import { registerMongoIpc } from './mongo/registerMongoIpc'
import { registerKnowledgeIpc } from './knowledge/registerKnowledgeIpc'
import { registerChatIpc } from './chat/registerChatIpc'
import { registerScheduledIpc } from './scheduled/registerScheduledIpc'
import { killAllChats } from './chat/ChatSession'
import { registerAutoUpdate } from './autoupdate/registerAutoUpdate'
import { checkSetup } from './system/setupCheck'
import { recordVisit, suggest } from './browser/BrowserStore'
import { assertExternalHttpUrl } from './browser/browserPolicy'
import { gitChanges, gitFileDiff } from './git/DiffService'
import {
  gitDockStatus,
  gitDockCommit,
  gitDockPush,
  gitDockPull,
  gitDockCreatePr,
  gitDockCreateBranch,
  gitDockMerge,
  gitDockAiMessage,
  gitDockChecks,
  gitDockCommits,
  gitDockDirtyRepos
} from './git/GitDockService'
import { checkpointService } from './git/CheckpointService'
import { registerNotifications } from './notifications/registerNotifications'
import { registerClaudeIpc, disposeClaudeWatcher } from './claude/ClaudeStore'
import { registerTerminalIpc, killAllTerminals } from './terminal/registerTerminalIpc'
import { registerBrowserViewIpc, destroyAllBrowserViews } from './browser/registerBrowserViewIpc'
import { setupExtensions } from './browser/extensions'
import { chromeUserAgent } from './browser/browserIdentity'
import { registerWorktreeIpc } from './git/registerWorktreeIpc'
import { registerWorktreeCleanupSchedule } from './git/WorktreeCleanup'
import { registerShellIpc } from './shell/runShell'
import { reapOrphanBindings } from './session/reapBindings'
import { registerGithubIpc } from './github/registerGithubIpc'
import { registerDevStackIpc, stopAllDevStacks } from './devstack/registerDevStackIpc'
import { installAppMenu } from './menu'

// Use a separate app identity and data directory so this public app cannot
// read or overwrite sessions, settings, or browser data from another app.
inheritLoginPath()

app.setName('WUPHFtree')
app.setPath('userData', join(app.getPath('appData'), 'wuphftree'))

let mainWindow: BrowserWindow | null = null

// ---- Persist window size/position across restarts ----

interface WindowState {
  width: number
  height: number
  x?: number
  y?: number
  maximized?: boolean
}

function windowStateFile(): string {
  return join(app.getPath('userData'), 'window-state.json')
}

function loadWindowState(): WindowState | null {
  try {
    return JSON.parse(readFileSync(windowStateFile(), 'utf8')) as WindowState
  } catch {
    return null
  }
}

let saveTimer: NodeJS.Timeout | null = null
function saveWindowState(): void {
  if (!mainWindow || mainWindow.isDestroyed()) return
  const maximized = mainWindow.isMaximized()
  const bounds = mainWindow.getNormalBounds()
  try {
    writeFileSync(windowStateFile(), JSON.stringify({ ...bounds, maximized }))
  } catch {
    /* ignore */
  }
}
function scheduleSaveWindowState(): void {
  if (saveTimer) clearTimeout(saveTimer)
  saveTimer = setTimeout(saveWindowState, 400)
}

function createWindow(): void {
  const state = loadWindowState()
  mainWindow = new BrowserWindow({
    width: state?.width ?? 1440,
    height: state?.height ?? 900,
    x: state?.x,
    y: state?.y,
    minWidth: 1000,
    minHeight: 640,
    show: false,
    titleBarStyle: 'hiddenInset',
    // Real macOS material behind the app (NSVisualEffectView). The chrome —
    // titlebar, sidebar, tab bar — is translucent so this shows through, giving
    // Apple's actual glass rather than a CSS impression. Requires a transparent
    // window background; content areas paint themselves opaque for legibility.
    vibrancy: 'under-window',
    visualEffectState: 'active',
    // Electron only honors alpha in backgroundColor when `transparent` is set —
    // without it #00000000 collapses to opaque black and hides the vibrancy view.
    transparent: true,
    backgroundColor: '#00000000',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false
    }
  })

  if (state?.maximized) mainWindow.maximize()

  mainWindow.on('ready-to-show', () => mainWindow?.show())
  mainWindow.on('resize', scheduleSaveWindowState)
  mainWindow.on('move', scheduleSaveWindowState)
  mainWindow.on('close', saveWindowState)

  // WebContentsViews live in the main process, so a renderer reload cannot unmount
  // and destroy them. Clear them before the new renderer mounts and recreates its tabs.
  mainWindow.webContents.on('did-start-navigation', (_event, url, _inPlace, isMainFrame) => {
    if (isMainFrame && url === mainWindow?.webContents.getURL()) destroyAllBrowserViews()
  })

  // Open target=_blank / window.open links in the system browser, not new Electron windows.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url)
    return { action: 'deny' }
  })

  // A plain <a href> click would otherwise navigate the whole renderer away from
  // the app (e.g. a link in chat replacing the harness with the target page).
  // Keep navigation inside the app; send any external URL to the system browser.
  mainWindow.webContents.on('will-navigate', (e, url) => {
    const appUrl = process.env['ELECTRON_RENDERER_URL']
    if (url.startsWith('file://') || (appUrl && url.startsWith(appUrl))) return
    e.preventDefault()
    void shell.openExternal(url)
  })

  if (process.env['ELECTRON_RENDERER_URL']) {
    mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

function registerIpc(): void {
  // System helpers.
  ipcMain.handle(IPC.system.writeClipboard, (_e, text: string) => clipboard.writeText(text))
  ipcMain.handle(IPC.system.setAppearance, (_e, dark: boolean) => {
    // The under-window vibrancy renders light or dark to match the window's
    // effective appearance, so a light theme gets a light frosted material.
    nativeTheme.themeSource = dark ? 'dark' : 'light'
  })
  ipcMain.handle(IPC.system.openExternal, (_e, url: string) => shell.openExternal(url))
  ipcMain.handle(IPC.system.revealPath, (_e, path: string) => shell.showItemInFolder(path))
  ipcMain.handle(IPC.system.openInEditor, (_e, repoPath: string) => {
    // Pick the editor by repo type: a Gradle/Maven repo (example_server) opens in
    // IntelliJ, everything else (frontend/TS) in VS Code. Fall back to the other
    // editor, then Finder, if the preferred app isn't installed.
    const isJava =
      existsSync(join(repoPath, 'build.gradle')) ||
      existsSync(join(repoPath, 'settings.gradle')) ||
      existsSync(join(repoPath, 'pom.xml'))
    const [primary, alt] = isJava
      ? ['IntelliJ IDEA', 'Visual Studio Code']
      : ['Visual Studio Code', 'IntelliJ IDEA']
    execFile('open', ['-a', primary, repoPath], (err) => {
      if (!err) return
      execFile('open', ['-a', alt, repoPath], (err2) => {
        if (err2) void shell.openPath(repoPath)
      })
    })
  })
  ipcMain.handle(IPC.system.openPathWith, (_e, path: string, app: string) => {
    const allowed = new Set([
      'Visual Studio Code',
      'Cursor',
      'IntelliJ IDEA',
      'PyCharm',
      'Xcode',
      'Ghostty',
      'Terminal'
    ])
    if (!allowed.has(app)) return
    execFile('open', ['-a', app, path], (err) => {
      if (err) void shell.openPath(path)
    })
  })
  ipcMain.handle(IPC.system.openInBrave, (_e, url: string) => {
    // Hand a URL to the installed Brave app; fall back to the default browser.
    const safeUrl = assertExternalHttpUrl(url)
    execFile('open', ['-a', 'Brave Browser', safeUrl], (err) => {
      if (err) void shell.openExternal(safeUrl)
    })
  })
  ipcMain.handle(IPC.system.openInChrome, (_e, url: string) => {
    const safeUrl = assertExternalHttpUrl(url)
    execFile('open', ['-a', 'Google Chrome', safeUrl], (err) => {
      if (err) void shell.openExternal(safeUrl)
    })
  })
  ipcMain.handle(IPC.system.checkSetup, () => checkSetup())
  ipcMain.on(IPC.browser.recordVisit, (_e, url: string, title: string) => recordVisit(url, title))
  ipcMain.handle(IPC.browser.suggest, (_e, query: string) => suggest(query))
  ipcMain.handle(IPC.diff.changes, (_e, path: string, branchMode: boolean, ref?: string) =>
    gitChanges(path, branchMode, ref)
  )
  ipcMain.handle(
    IPC.diff.fileDiff,
    (
      _e,
      path: string,
      file: string,
      branchMode: boolean,
      ref?: string,
      ignoreWs?: boolean,
      fullFiles?: boolean
    ) => gitFileDiff(path, file, branchMode, ref, ignoreWs, fullFiles)
  )
  ipcMain.handle(IPC.diff.turnChanges, (_e, key: string, turnId: string) =>
    checkpointService.turnChanges(key, turnId)
  )
  ipcMain.handle(IPC.diff.latestTurnChanges, (_e, key: string) =>
    checkpointService.latestTurnChanges(key)
  )
  ipcMain.handle(
    IPC.diff.turnFileDiff,
    (_e, key: string, turnId: string, file: string, fullFiles?: boolean) =>
      checkpointService.turnFileDiff(key, turnId, file, fullFiles)
  )
  ipcMain.handle(IPC.diff.revertTurn, (_e, key: string, turnId: string) =>
    checkpointService.revertTurn(key, turnId)
  )
  ipcMain.handle(IPC.gitdock.status, (_e, repo: string | null) => gitDockStatus(repo))
  ipcMain.handle(IPC.gitdock.commit, (_e, repo: string, message: string, files?: string[]) =>
    gitDockCommit(repo, message, files)
  )
  ipcMain.handle(IPC.gitdock.push, (_e, repo: string) => gitDockPush(repo))
  ipcMain.handle(IPC.gitdock.pull, (_e, repo: string) => gitDockPull(repo))
  ipcMain.handle(IPC.gitdock.createPr, (_e, repo: string, title: string, body: string) =>
    gitDockCreatePr(repo, title, body)
  )
  ipcMain.handle(
    IPC.gitdock.merge,
    (_e, repo: string, number: number, method?: 'squash' | 'merge' | 'rebase') =>
      gitDockMerge(repo, number, method)
  )
  ipcMain.handle(IPC.gitdock.createBranch, (_e, repo: string, name: string) =>
    gitDockCreateBranch(repo, name)
  )
  ipcMain.handle(IPC.gitdock.aiMessage, (_e, repo: string, kind: 'commit' | 'pr') =>
    gitDockAiMessage(repo, kind)
  )
  ipcMain.handle(IPC.gitdock.checks, (_e, repo: string) => gitDockChecks(repo))
  ipcMain.handle(IPC.gitdock.commits, (_e, repo: string) => gitDockCommits(repo))
  ipcMain.handle(IPC.gitdock.sessionRepos, (_e, key: string) => checkpointService.sessionRepos(key))
  ipcMain.handle(IPC.gitdock.dirtyRepos, (_e, cwd: string) => gitDockDirtyRepos(cwd))
  registerDevtoolsIpc()
  registerSettingsIpc(() => mainWindow)
  registerAgentIpc(() => mainWindow)
  registerDatadogIpc()
  registerObsidianIpc()
  registerNotesWindowIpc(() => mainWindow)
  registerMongoIpc()
  registerKnowledgeIpc()
  registerChatIpc()
  registerScheduledIpc()
  registerAutoUpdate()
  registerNotifications(() => mainWindow)

  // Feature handlers, registered as each step lands:
  registerClaudeIpc(() => mainWindow)
  registerTerminalIpc(() => mainWindow)
  registerBrowserViewIpc(() => mainWindow)
  registerWorktreeIpc()
  registerWorktreeCleanupSchedule()
  registerShellIpc()
  registerGithubIpc()
  registerDevStackIpc(() => mainWindow)

  // Session ↔ branch bindings (additive: read/write only; nothing requires one yet).
  ipcMain.handle(IPC.sessionBinding.get, (_e, sessionId: string) => sessionBindings.get(sessionId))
  ipcMain.handle(IPC.sessionBinding.ensure, (_e, sessionId: string, cwd: string) =>
    ensureBinding(sessionId, cwd)
  )
  ipcMain.handle(IPC.sessionBinding.all, () => sessionBindings.all())
  ipcMain.handle(IPC.sessionBinding.set, (_e, binding: SessionBinding) =>
    sessionBindings.set(binding)
  )
  ipcMain.handle(IPC.sessionBinding.remove, (_e, sessionId: string) =>
    sessionBindings.remove(sessionId)
  )
  ipcMain.handle(
    IPC.sessionBinding.addWorktree,
    (_e, sessionId: string, repo: string, worktreePath: string) =>
      sessionBindings.addWorktree(sessionId, repo, worktreePath)
  )

  // Create a bound session: worktree per repo on one feature branch + the binding.
  ipcMain.handle(IPC.session.startBound, (_e, input: StartBoundInput) => startBoundSession(input))
  ipcMain.handle(IPC.session.rekey, (_e, fromSessionId: string, toSessionId: string) =>
    sessionBindings.rekey(fromSessionId, toSessionId)
  )
  ipcMain.handle(
    IPC.session.addRepo,
    (_e, sessionId: string, branch: string, repo: string, providerId?: AgentProviderId) =>
      addRepoToFeature(sessionId, branch, repo, providerId)
  )
}

let shuttingDown = false
let shutdownComplete = false
app.on('before-quit', (event) => {
  if (shutdownComplete) return
  event.preventDefault()
  if (shuttingDown) return
  shuttingDown = true
  checkpointService.flush()
  void disposeClaudeWatcher()
  killAllTerminals()
  killAllChats()
  destroyAllBrowserViews()
  void stopAllDevStacks().finally(() => {
    shutdownComplete = true
    app.quit()
  })
})

// Hardware acceleration stays ON. It was briefly disabled to stop skia "Invalid
// mailbox" errors during a renderer-reload storm, but that storm's root cause (a
// killAll-on-reload + duplicate-pty loop) is fixed, and the native WebContentsView
// browser REQUIRES GPU compositing — disabling it produced "Failed to create
// context" GL errors and broken page rendering. If the skia mailbox errors ever
// recur, the targeted macOS fix is `--use-angle=metal`, not a blanket disable.

// Present the embedded browser as a normal Chrome so github.com serves its
// standard login flow (the default Electron UA can trigger odd/blocked behavior).
const CHROME_UA = chromeUserAgent(process.versions.chrome)

app.whenReady().then(() => {
  // Make embedded sites (Datadog, GitHub, …) report a dark color scheme.
  nativeTheme.themeSource = 'dark'
  session.fromPartition('persist:harness').setUserAgent(CHROME_UA)
  // Chromium does not provide a source to getDisplayMedia in Electron unless the
  // host selects one. Prefer macOS's native picker; the callback is the fallback
  // for platforms/versions without it. This powers composer Appshots.
  session.defaultSession.setDisplayMediaRequestHandler(
    (_request, callback) => {
      void desktopCapturer
        .getSources({ types: ['window', 'screen'], thumbnailSize: { width: 1600, height: 1000 } })
        .then((sources) => callback({ video: sources[0] }))
        .catch(() => callback({}))
    },
    { useSystemPicker: true }
  )
  // Dictation uses getUserMedia from WUPHFtree's own renderer. Embedded pages live in
  // separate WebContents and must not inherit microphone permission.
  session.defaultSession.setPermissionCheckHandler((webContents, permission) => {
    return permission === 'media' && webContents === mainWindow?.webContents
  })
  session.defaultSession.setPermissionRequestHandler((webContents, permission, callback) => {
    callback(permission === 'media' && webContents === mainWindow?.webContents)
  })
  registerIpc()
  installAppMenu(() => mainWindow)
  createWindow()
  // Forget bindings whose session is gone. Ten had built up before deleteSession
  // learned to clear its own; this clears the backlog and any a crash leaves behind.
  // Off the startup path — it reads every provider's project list and must never
  // delay the window.
  void reapOrphanBindings()
    .then((n) => n && console.log(`[bindings] forgot ${n} orphaned binding${n === 1 ? '' : 's'}`))
    .catch((e) => console.error('[bindings] reap failed:', (e as Error)?.message))
  // Set up Chrome-extension + Web Store support in the BACKGROUND — it must
  // finish before a browser view loads a page, which is always well after the
  // window appears, so it must never block (or hang) window creation.
  void setupExtensions('persist:harness').catch((e) =>
    console.error('[extensions] setup failed:', (e as Error)?.message)
  )

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
