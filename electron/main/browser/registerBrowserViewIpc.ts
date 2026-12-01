import { app, dialog, ipcMain, session, shell, WebContentsView, type BrowserWindow } from 'electron'
import { basename, join } from 'path'
import { IPC } from '@shared/ipc'
import type { BrowserDownloadEntry } from '@shared/types'
import {
  addDownload,
  clearDownloads,
  clearHistory,
  downloads,
  history,
  recordVisit,
  removeHistory,
  updateDownload
} from './BrowserStore'
import { importBrowserSession, type BrowserCookieSource } from './braveImport'
import { registerAgentBrowser } from '../agent/BrowserController'
import { getSettings } from '../settings/SettingsStore'
import { isCurrentFaviconResult, normalizeDeviceOptions, uniqueDownloadPath } from './browserPolicy'
import {
  trackExtensionTab,
  untrackExtensionTab,
  selectExtensionTab,
  attachContextMenu
} from './extensions'

// Main-process browser views. Each is a WebContentsView (a native layer composited
// over the renderer) keyed by a string viewId. Because the view lives here and not
// in the React DOM, switching tabs/panes just hides/repositions it — the page,
// scroll, and session survive renderer remounts.

interface Rect {
  x: number
  y: number
  width: number
  height: number
}
interface ManagedView {
  view: WebContentsView
  bounds: Rect
  wantVisible: boolean
  favicon?: string
  navigationGeneration: number
  device: { enabled: boolean; width: number; height: number; scale: number }
}

const views = new Map<string, ManagedView>()
let downloadSessionReady = false
const reservedDownloadPaths = new Set<string>()

/** Tear down every browser view (app quit / window close). WebContentsViews are
 *  not auto-destroyed with the window, so we must close them to avoid leaks. */
// Injected element-picker: highlight on hover, capture on click. Sets
// window.__wuphftreePick with the element's selector/text/rect and inferred React
// source (dev builds expose fiber._debugSource). Escape cancels. Polled by the
// pickElement handler below.
const PICKER_SCRIPT = `(() => {
  if (window.__wuphftreePickActive) return;
  window.__wuphftreePickActive = true; window.__wuphftreePick = undefined;
  const box = document.createElement('div');
  box.style.cssText = 'position:fixed;z-index:2147483647;pointer-events:none;border:2px solid #89b4fa;background:rgba(137,180,250,0.15);border-radius:2px;';
  document.documentElement.appendChild(box);
  let cur = null;
  const move = (e) => {
    const el = document.elementFromPoint(e.clientX, e.clientY);
    if (!el || el === box) return;
    cur = el; const r = el.getBoundingClientRect();
    box.style.left = r.left+'px'; box.style.top = r.top+'px'; box.style.width = r.width+'px'; box.style.height = r.height+'px';
  };
  const react = (el) => {
    const k = Object.keys(el).find(x => x.startsWith('__reactFiber$'));
    let f = k ? el[k] : null;
    while (f) {
      const s = f._debugSource;
      if (s) {
        let comp = null, g = f;
        while (g) { if (typeof g.type === 'function') { comp = g.type.displayName || g.type.name; break; } g = g.return; }
        return { fileName: s.fileName, line: s.lineNumber, column: s.columnNumber || 0, component: comp };
      }
      f = f.return;
    }
    return null;
  };
  const sel = (el) => {
    let s = el.tagName.toLowerCase();
    if (el.id) return s + '#' + el.id;
    if (el.className && typeof el.className === 'string') s += '.' + el.className.trim().split(/\\s+/).slice(0,3).join('.');
    return s;
  };
  const done = () => { window.__wuphftreePickActive = false; box.remove(); document.removeEventListener('mousemove', move, true); document.removeEventListener('click', click, true); document.removeEventListener('keydown', key, true); };
  const click = (e) => {
    e.preventDefault(); e.stopPropagation();
    const el = cur || document.elementFromPoint(e.clientX, e.clientY);
    const r = el.getBoundingClientRect();
    window.__wuphftreePick = { selector: sel(el), text: (el.textContent||'').trim().slice(0,120), tag: el.tagName.toLowerCase(), rect: { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) }, react: react(el), url: location.href };
    done();
  };
  const key = (e) => { if (e.key === 'Escape') { window.__wuphftreePick = { cancelled: true }; done(); } };
  document.addEventListener('mousemove', move, true);
  document.addEventListener('click', click, true);
  document.addEventListener('keydown', key, true);
})();`

export function destroyAllBrowserViews(): void {
  for (const m of views.values()) {
    try {
      m.view.webContents.close()
    } catch {
      /* ignore */
    }
  }
  views.clear()
}

export function registerBrowserViewIpc(getWindow: () => BrowserWindow | null): void {
  const browserSession = session.fromPartition('persist:harness')
  if (!downloadSessionReady) {
    downloadSessionReady = true
    browserSession.on('will-download', async (_event, item) => {
      const settings = getSettings()
      let savePath = uniqueDownloadPath(
        join(appDownloads(), item.getFilename()),
        reservedDownloadPaths
      )
      if (settings.browserAskWhereToSave) {
        item.pause()
        try {
          const owner = getWindow()
          const options = { defaultPath: savePath }
          const result = owner
            ? await dialog.showSaveDialog(owner, options)
            : await dialog.showSaveDialog(options)
          if (result.canceled || !result.filePath) return item.cancel()
          savePath = result.filePath
        } catch {
          return item.cancel()
        }
      }
      reservedDownloadPaths.add(savePath)
      item.setSavePath(savePath)
      if (item.isPaused()) item.resume()
      const entry: BrowserDownloadEntry = {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        filename: basename(savePath),
        path: savePath,
        url: item.getURL(),
        state: 'progressing',
        receivedBytes: 0,
        totalBytes: item.getTotalBytes(),
        startedAt: Date.now()
      }
      addDownload(entry)
      item.on('updated', (_e, state) => {
        updateDownload(entry.id, {
          state: state === 'interrupted' ? 'interrupted' : 'progressing',
          receivedBytes: item.getReceivedBytes(),
          totalBytes: item.getTotalBytes()
        })
      })
      item.once('done', (_e, state) => {
        reservedDownloadPaths.delete(savePath)
        updateDownload(
          entry.id,
          {
            state,
            receivedBytes: item.getReceivedBytes(),
            totalBytes: item.getTotalBytes()
          },
          true
        )
      })
    })
  }

  const appDownloads = (): string => getSettings().browserDownloadPath || app.getPath('downloads')
  ipcMain.handle(IPC.browser.history, (_event, query: string) => history(query))
  ipcMain.handle(IPC.browser.removeHistory, (_event, url: string) => removeHistory(url))
  ipcMain.handle(IPC.browser.downloads, () => downloads())
  ipcMain.handle(IPC.browser.showDownloads, () => shell.openPath(appDownloads()))
  ipcMain.handle(IPC.browser.showDownload, (_event, path: string) => {
    if (downloads().some((download) => download.path === path)) shell.showItemInFolder(path)
  })
  ipcMain.handle(
    IPC.browser.clearData,
    async (_event, types: Array<'cookies' | 'siteData' | 'cache' | 'downloads' | 'history'>) => {
      if (types.includes('history')) clearHistory()
      if (types.includes('downloads')) clearDownloads()
      const storages: Electron.ClearStorageDataOptions['storages'] = []
      if (types.includes('cookies')) storages.push('cookies')
      if (types.includes('siteData')) storages.push('localstorage', 'indexdb', 'serviceworkers')
      if (storages.length) await browserSession.clearStorageData({ storages })
      if (types.includes('cache')) await browserSession.clearCache()
    }
  )
  // Import a Chrome/Brave login into the persistent browser session (bypasses
  // embedded bot checks like WorkOS/Cloudflare Turnstile).
  ipcMain.handle(
    IPC.browser.importSession,
    (_event, source: BrowserCookieSource, currentUrl?: string) =>
      importBrowserSession(source, currentUrl)
  )

  // Pick-an-element: inject the picker, then poll for the result (~3 min timeout).
  ipcMain.handle(IPC.browserView.pickElement, async (_e, id: string) => {
    const m = views.get(id)
    if (!m) return null
    const wc = m.view.webContents
    await wc.executeJavaScript(PICKER_SCRIPT)
    for (let i = 0; i < 900; i++) {
      const r = await wc.executeJavaScript('window.__wuphftreePick || null')
      if (r) {
        await wc.executeJavaScript('window.__wuphftreePick = undefined')
        return r.cancelled ? null : r
      }
      await new Promise((res) => setTimeout(res, 200))
    }
    await wc.executeJavaScript('window.__wuphftreePickActive = false')
    return null
  })

  const send = (channel: string, payload: unknown): void => {
    const win = getWindow()
    if (win && !win.isDestroyed()) win.webContents.send(channel, payload)
  }

  const pushState = (id: string): void => {
    const m = views.get(id)
    if (!m || m.view.webContents.isDestroyed()) return
    const wc = m.view.webContents
    send(IPC.browserView.state, {
      id,
      url: wc.getURL(),
      title: wc.getTitle(),
      canGoBack: wc.navigationHistory.canGoBack(),
      canGoForward: wc.navigationHistory.canGoForward(),
      loading: wc.isLoading(),
      webContentsId: wc.id,
      favicon: m.favicon
    })
  }

  // Push the desired visibility + bounds to the native view. Bounds are DIPs
  // (logical points) straight from the renderer's getBoundingClientRect — do NOT
  // scale by devicePixelRatio.
  const apply = (m: ManagedView): void => {
    try {
      m.view.setVisible(m.wantVisible)
      if (m.wantVisible) {
        m.view.setBounds({
          x: Math.round(m.bounds.x),
          y: Math.round(m.bounds.y),
          width: Math.round(m.bounds.width),
          height: Math.round(m.bounds.height)
        })
      }
    } catch {
      /* view detached */
    }
  }

  ipcMain.handle(
    IPC.browserView.create,
    (_e, id: string, url: string, partition: string): number => {
      const win = getWindow()
      if (!win) return -1
      const existing = views.get(id)
      if (existing) {
        if (id.endsWith('-b') || id.includes('-b-'))
          registerAgentBrowser(existing.view.webContents.id)
        if (existing.view.webContents.getURL() !== url) {
          void existing.view.webContents.loadURL(url)
        }
        queueMicrotask(() => pushState(id))
        return existing.view.webContents.id
      }

      const view = new WebContentsView({ webPreferences: { partition } })
      view.setBackgroundColor('#1e1e2e')
      win.contentView.addChildView(view)
      const m: ManagedView = {
        view,
        bounds: { x: 0, y: 0, width: 0, height: 0 },
        wantVisible: false,
        navigationGeneration: 0,
        device: { enabled: false, width: 390, height: 844, scale: 3 }
      }
      views.set(id, m)
      view.setVisible(false)

      const wc = view.webContents
      if (id.endsWith('-b') || id.includes('-b-')) registerAgentBrowser(wc.id)
      // Register with the Chrome-extension engine so content scripts, the action
      // API, and contextMenus apply to this page; add a Chrome-style right-click
      // menu (merged with any installed extensions' contextMenus).
      trackExtensionTab(wc, win)
      attachContextMenu(wc, (url) => {
        if (url && url !== 'about:blank') send(IPC.browser.openTab, { url, sourceId: wc.id })
      })

      // Links opening a new window become a new workspace tab (reuses the
      // existing browser:openTab routing).
      wc.setWindowOpenHandler(({ url: target }) => {
        if (target && target !== 'about:blank')
          send(IPC.browser.openTab, { url: target, sourceId: wc.id })
        return { action: 'deny' }
      })
      const onNav = (): void => pushState(id)
      wc.on('did-navigate', () => {
        m.favicon = undefined // new page — drop the old favicon until it reports one
        onNav()
      })
      wc.on('did-navigate-in-page', onNav)
      wc.on('did-start-loading', () => {
        m.navigationGeneration++
        onNav()
      })
      wc.on('did-stop-loading', () => {
        onNav()
        if (!m.favicon) {
          const faviconPageUrl = wc.getURL()
          const faviconGeneration = m.navigationGeneration
          void wc
            .executeJavaScript(
              `(() => {
              const icon = document.querySelector('link[rel~="icon"]')
              if (icon instanceof HTMLLinkElement && icon.href) return icon.href
              try { return new URL('/favicon.ico', location.href).href } catch { return undefined }
            })()`
            )
            .then((favicon: string | undefined) => {
              if (
                wc.isDestroyed() ||
                m.navigationGeneration !== faviconGeneration ||
                !isCurrentFaviconResult(faviconPageUrl, wc.getURL(), favicon)
              )
                return
              m.favicon = favicon
              pushState(id)
            })
            .catch(() => undefined)
        }
        try {
          recordVisit(wc.getURL(), wc.getTitle())
        } catch {
          /* ignore */
        }
      })
      wc.on('page-title-updated', onNav)
      wc.on('page-favicon-updated', (_e, favicons) => {
        m.favicon = favicons?.[0]
        pushState(id)
      })

      // found-in-page results -> renderer find bar.
      wc.on('found-in-page', (_e, result) => {
        send(IPC.browserView.findResult, {
          id,
          activeMatchOrdinal: result.activeMatchOrdinal,
          matches: result.matches
        })
      })

      // The page is a native view, so when it has focus the renderer DOM never
      // sees browser keyboard shortcuts. Intercept the common ones and forward
      // them so the React UI can act (find bar, address focus, tab ops, nav).
      wc.on('before-input-event', (event, input) => {
        if (input.type !== 'keyDown') return
        const mod = input.meta || input.control
        if (!mod) return
        const k = input.key.toLowerCase()
        const fwd = (action: string): void => {
          event.preventDefault()
          send(IPC.browserView.shortcut, { id, action })
        }
        if (k === 'f') fwd('find')
        else if (k === 'l') fwd('focusAddress')
        else if (k === 'r') fwd('reload')
        else if (k === 't') fwd('newTab')
        else if (k === 'w') fwd('closeTab')
        else if (k === '[') fwd('back')
        else if (k === ']') fwd('forward')
      })

      void wc.loadURL(url)
      return wc.id
    }
  )

  const destroyView = (id: string): void => {
    const m = views.get(id)
    if (!m) return
    try {
      if (!m.view.webContents.isDestroyed()) untrackExtensionTab(m.view.webContents)
    } catch {
      /* ignore */
    }
    try {
      getWindow()?.contentView.removeChildView(m.view)
    } catch {
      /* ignore */
    }
    try {
      m.view.webContents.close()
    } catch {
      /* ignore */
    }
    views.delete(id)
  }

  ipcMain.handle(IPC.browserView.destroy, (_e, id: string) => {
    destroyView(id)
  })

  ipcMain.handle(IPC.browserView.destroyPrefix, (_e, prefix: string) => {
    if (!/^pane-\d+-b-$/.test(prefix)) return
    for (const id of [...views.keys()]) {
      if (id.startsWith(prefix)) destroyView(id)
    }
  })

  ipcMain.handle(IPC.browserView.setBounds, (_e, id: string, bounds: Rect) => {
    const m = views.get(id)
    if (!m) return
    m.bounds = bounds
    apply(m)
  })

  ipcMain.handle(IPC.browserView.setVisible, (_e, id: string, visible: boolean) => {
    const m = views.get(id)
    if (!m) return
    m.wantVisible = visible
    apply(m)
    // Tell the extension engine which tab is active (chrome.tabs active queries,
    // action API targeting the foreground page).
    if (visible && !m.view.webContents.isDestroyed()) selectExtensionTab(m.view.webContents)
  })

  ipcMain.handle(IPC.browserView.loadURL, (_e, id: string, url: string) => {
    const m = views.get(id)
    if (m) void m.view.webContents.loadURL(url)
  })
  ipcMain.handle(IPC.browserView.goBack, (_e, id: string) => {
    const wc = views.get(id)?.view.webContents
    if (wc?.navigationHistory.canGoBack()) wc.navigationHistory.goBack()
  })
  ipcMain.handle(IPC.browserView.goForward, (_e, id: string) => {
    const wc = views.get(id)?.view.webContents
    if (wc?.navigationHistory.canGoForward()) wc.navigationHistory.goForward()
  })
  ipcMain.handle(IPC.browserView.reload, (_e, id: string) => {
    views.get(id)?.view.webContents.reload()
  })
  ipcMain.handle(IPC.browserView.stop, (_e, id: string) => {
    views.get(id)?.view.webContents.stop()
  })

  ipcMain.handle(
    IPC.browserView.find,
    (_e, id: string, text: string, forward: boolean, findNext: boolean) => {
      const wc = views.get(id)?.view.webContents
      if (wc && text) wc.findInPage(text, { forward, findNext })
    }
  )
  ipcMain.handle(IPC.browserView.stopFind, (_e, id: string) => {
    views.get(id)?.view.webContents.stopFindInPage('clearSelection')
  })
  ipcMain.handle(IPC.browserView.print, (_e, id: string) => {
    views.get(id)?.view.webContents.print({ printBackground: true })
  })
  ipcMain.handle(IPC.browserView.snapshot, async (_e, id: string): Promise<string | null> => {
    const wc = views.get(id)?.view.webContents
    if (!wc || wc.isDestroyed()) return null
    return (await wc.capturePage()).toDataURL()
  })
  ipcMain.handle(IPC.browserView.capture, async (_e, id: string): Promise<string | null> => {
    const wc = views.get(id)?.view.webContents
    if (!wc) return null
    const options = {
      defaultPath: join(
        appDownloads(),
        `Screenshot ${new Date().toISOString().replace(/[:.]/g, '-')}.png`
      ),
      filters: [{ name: 'PNG image', extensions: ['png'] }]
    }
    const owner = getWindow()
    const result = owner
      ? await dialog.showSaveDialog(owner, options)
      : await dialog.showSaveDialog(options)
    if (result.canceled || !result.filePath) return null
    const image = await wc.capturePage()
    await import('fs/promises').then(({ writeFile }) => writeFile(result.filePath!, image.toPNG()))
    return result.filePath
  })
  ipcMain.handle(IPC.browserView.zoom, (_e, id: string, action: 'in' | 'out' | 'reset') => {
    const wc = views.get(id)?.view.webContents
    if (!wc) return 100
    const next =
      action === 'reset'
        ? 1
        : Math.min(5, Math.max(0.25, wc.getZoomFactor() + (action === 'in' ? 0.1 : -0.1)))
    wc.setZoomFactor(next)
    return Math.round(next * 100)
  })
  ipcMain.handle(IPC.browserView.zoomTo, (_e, id: string, percent: number) => {
    const wc = views.get(id)?.view.webContents
    if (!wc) return 100
    const normalized = Math.min(500, Math.max(25, Number.isFinite(percent) ? percent : 100))
    wc.setZoomFactor(normalized / 100)
    return Math.round(normalized)
  })
  ipcMain.handle(
    IPC.browserView.device,
    (
      _e,
      id: string,
      options: { enabled: boolean; width: number; height: number; scale: number }
    ) => {
      const wc = views.get(id)?.view.webContents
      const managed = views.get(id)
      if (!wc || !managed) return
      const normalized = normalizeDeviceOptions(options)
      managed.device = normalized
      if (options.enabled) {
        const { width, height, scale } = normalized
        wc.enableDeviceEmulation({
          screenPosition: 'mobile',
          screenSize: { width, height },
          viewPosition: { x: 0, y: 0 },
          deviceScaleFactor: scale,
          viewSize: { width, height },
          scale: 1
        })
      } else wc.disableDeviceEmulation()
    }
  )
  ipcMain.handle(
    IPC.browserView.deviceState,
    (_e, id: string) =>
      views.get(id)?.device ?? { enabled: false, width: 390, height: 844, scale: 3 }
  )
  ipcMain.handle(IPC.browserView.openDevTools, (_e, id: string) => {
    const wc = views.get(id)?.view.webContents
    if (wc) wc.openDevTools({ mode: 'detach' })
  })
}
