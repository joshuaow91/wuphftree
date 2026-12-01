import { readFile } from 'fs/promises'
import { webContents, type WebContents } from 'electron'
import { getSettings, onSettingsChanged } from '../settings/SettingsStore'
import { assertSiteAllowed } from '../browser/browserPolicy'

// Drives the dedicated "agent" webview so Claude (via the MCP server) can browse,
// inspect, and interact with the page the way a person would.

let targetId: number | null = null
const candidates: number[] = []
const consoleBuffer: { level: string; message: string; at: number }[] = []
const networkBuffer: { method: string; url: string; status?: number; at: number }[] = []
const attached = new Set<number>()
const cdpAttached = new Set<number>()
const cdpHandlers = new Map<number, (...args: unknown[]) => void>()
const cdpPending = new Map<number, Promise<void>>()

onSettingsChanged((settings) => {
  if (settings.browserFullCdpAccess) {
    const wc = currentTarget()
    if (wc) void attachCdp(wc)
    return
  }
  networkBuffer.splice(0)
  for (const id of [...cdpAttached]) void detachCdp(id)
  for (const [id, pending] of cdpPending) void pending.then(() => detachCdp(id))
})

export function setAgentTarget(id: number | null): void {
  // Detach the previous target's CDP so a page that was under agent control
  // becomes a plain browser again (Cloudflare/Turnstile block debugger-attached
  // pages) — important for the per-session preview's opt-in "Agent control".
  if (targetId != null && targetId !== id) detachTarget(targetId)
  targetId = id
  if (id != null) {
    registerAgentBrowser(id)
    attachListeners(id)
    const wc = webContents.fromId(id)
    if (wc && getSettings().browserFullCdpAccess) void attachCdp(wc)
  }
}

/** Register a session BrowserView as soon as main creates it. Renderer focus will
 * still choose the preferred session, but MCP calls no longer race React mount. */
export function registerAgentBrowser(id: number): void {
  const previous = candidates.indexOf(id)
  if (previous >= 0) candidates.splice(previous, 1)
  candidates.push(id)
  if (targetId == null) targetId = id
  attachListeners(id)
}

function detachTarget(id: number): void {
  void detachCdp(id)
}

async function detachCdp(id: number): Promise<void> {
  const wc = webContents.fromId(id)
  try {
    if (wc?.debugger.isAttached()) await wc.debugger.sendCommand('Network.disable')
    const handler = cdpHandlers.get(id)
    if (handler) wc?.debugger.removeListener('message', handler)
    wc?.debugger.detach()
  } catch {
    /* not attached / already gone */
  }
  cdpAttached.delete(id)
  cdpHandlers.delete(id)
}

function currentTarget(): WebContents | null {
  if (targetId != null) {
    const selected = webContents.fromId(targetId)
    if (selected && !selected.isDestroyed()) return selected
    targetId = null
  }
  for (let index = candidates.length - 1; index >= 0; index--) {
    const id = candidates[index]
    const candidate = webContents.fromId(id)
    if (!candidate || candidate.isDestroyed()) {
      candidates.splice(index, 1)
      continue
    }
    targetId = id
    attachListeners(id)
    return candidate
  }
  return null
}

function target(): WebContents {
  const wc = currentTarget()
  if (!wc) throw new Error('The focused session browser is still initializing. Retry shortly.')
  return wc
}

function attachListeners(id: number): void {
  if (attached.has(id)) return
  const wc = webContents.fromId(id)
  if (!wc) return
  attached.add(id)

  wc.on('console-message', (_e, level, message) => {
    consoleBuffer.push({ level: String(level), message, at: Date.now() })
    if (consoleBuffer.length > 500) consoleBuffer.shift()
  })

  const enforceNavigation = (event: Electron.Event, url: string): void => {
    try {
      const settings = getSettings()
      assertSiteAllowed(url, settings.browserAllowedSites, settings.browserBlockedSites)
    } catch {
      event.preventDefault()
    }
  }
  wc.on('will-navigate', enforceNavigation)
  wc.on('will-redirect', enforceNavigation)

  // Network inspection is elevated. Basic page control does not need a debugger
  // attachment and remains available when full CDP access is off.
  if (targetId === id && getSettings().browserFullCdpAccess) void attachCdp(wc)

  wc.once('destroyed', () => {
    attached.delete(id)
    cdpAttached.delete(id)
    const index = candidates.indexOf(id)
    if (index >= 0) candidates.splice(index, 1)
    if (targetId === id) targetId = null
  })
}

async function attachCdp(wc: WebContents): Promise<void> {
  if (cdpAttached.has(wc.id)) return
  const existing = cdpPending.get(wc.id)
  if (existing) return existing
  const pending = (async (): Promise<void> => {
    try {
      wc.debugger.attach('1.3')
      await wc.debugger.sendCommand('Network.enable')
      if (!getSettings().browserFullCdpAccess) {
        try {
          await wc.debugger.sendCommand('Network.disable')
          wc.debugger.detach()
        } catch {
          /* already detached */
        }
        return
      }
      const handler = (_e: unknown, method: string, params: unknown): void => {
        if (method === 'Network.requestWillBeSent') {
          const p = params as { request: { method: string; url: string } }
          networkBuffer.push({ method: p.request.method, url: p.request.url, at: Date.now() })
          if (networkBuffer.length > 500) networkBuffer.shift()
        } else if (method === 'Network.responseReceived') {
          const p = params as { response: { url: string; status: number } }
          const e = [...networkBuffer]
            .reverse()
            .find((n) => n.url === p.response.url && n.status === undefined)
          if (e) e.status = p.response.status
        }
      }
      wc.debugger.on('message', handler)
      cdpHandlers.set(wc.id, handler as (...args: unknown[]) => void)
      cdpAttached.add(wc.id)
    } catch {
      await detachCdp(wc.id)
    }
  })()
  cdpPending.set(wc.id, pending)
  try {
    await pending
  } finally {
    if (cdpPending.get(wc.id) === pending) cdpPending.delete(wc.id)
  }
}

async function evalInPage<T>(expr: string): Promise<T> {
  return (await target().executeJavaScript(expr, true)) as T
}

// ---- snapshot: assign refs to interactive elements ----

const SNAPSHOT_SCRIPT = `(() => {
  const sel = 'a,button,input,textarea,select,[role=button],[role=link],[role=tab],[role=menuitem],[contenteditable=true],[onclick]';
  const els = Array.from(document.querySelectorAll(sel));
  let i = 0;
  const out = [];
  for (const el of els) {
    const r = el.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) continue;
    const style = getComputedStyle(el);
    if (style.visibility === 'hidden' || style.display === 'none') continue;
    const ref = 'e' + (++i);
    el.setAttribute('data-agent-ref', ref);
    const name = (el.getAttribute('aria-label') || el.innerText || el.value || el.getAttribute('placeholder') || el.getAttribute('title') || '').trim().slice(0, 120);
    out.push({
      ref,
      tag: el.tagName.toLowerCase(),
      role: el.getAttribute('role') || el.tagName.toLowerCase(),
      name,
      value: el.value !== undefined ? String(el.value).slice(0,120) : undefined,
      href: el.getAttribute('href') || undefined
    });
  }
  return { url: location.href, title: document.title, elements: out };
})()`

export async function snapshot(): Promise<unknown> {
  return evalInPage(SNAPSHOT_SCRIPT)
}

function findRefExpr(ref: string): string {
  return `document.querySelector('[data-agent-ref=${JSON.stringify(ref)}]')`
}

export async function navigate(url: string): Promise<{ url: string; title: string }> {
  const settings = getSettings()
  assertSiteAllowed(url, settings.browserAllowedSites, settings.browserBlockedSites)
  const wc = target()
  await wc.loadURL(url)
  return { url: wc.getURL(), title: wc.getTitle() }
}

export async function click(ref: string): Promise<string> {
  const expr = `(() => { const el = ${findRefExpr(ref)}; if (!el) return 'not found'; el.scrollIntoView({block:'center'}); el.click(); return 'clicked'; })()`
  return evalInPage<string>(expr)
}

export async function type(ref: string, text: string, submit = false): Promise<string> {
  const expr = `(() => {
    const el = ${findRefExpr(ref)};
    if (!el) return 'not found';
    el.focus();
    const set = Object.getOwnPropertyDescriptor(el.__proto__, 'value');
    if (set && set.set) set.set.call(el, ${JSON.stringify(text)}); else el.value = ${JSON.stringify(text)};
    el.dispatchEvent(new Event('input', {bubbles:true}));
    el.dispatchEvent(new Event('change', {bubbles:true}));
    ${submit ? 'if (el.form) el.form.requestSubmit ? el.form.requestSubmit() : el.form.submit();' : ''}
    return 'typed';
  })()`
  return evalInPage<string>(expr)
}

export async function pressKey(key: string): Promise<string> {
  const wc = target()
  wc.focus()
  wc.sendInputEvent({ type: 'keyDown', keyCode: key })
  wc.sendInputEvent({ type: 'char', keyCode: key })
  wc.sendInputEvent({ type: 'keyUp', keyCode: key })
  return 'pressed ' + key
}

export async function screenshot(): Promise<string> {
  const image = await target().capturePage()
  return image.toPNG().toString('base64')
}

export async function evaluate(expression: string): Promise<unknown> {
  const result = await evalInPage<unknown>(
    `(() => { try { return JSON.stringify(${expression}); } catch (e) { return 'ERror: ' + e.message; } })()`
  )
  try {
    return JSON.parse(result as string)
  } catch {
    return result
  }
}

export function getConsole(limit = 50): typeof consoleBuffer {
  return consoleBuffer.slice(-limit)
}

export function getNetwork(limit = 50): typeof networkBuffer {
  if (!getSettings().browserFullCdpAccess)
    throw new Error('Enable full CDP access in Browser settings first.')
  void attachCdp(target())
  return networkBuffer.slice(-limit)
}

export async function getCookies(): Promise<unknown> {
  const wc = target()
  return wc.session.cookies.get({ url: wc.getURL() })
}

export async function getStorage(): Promise<unknown> {
  return evalInPage(`({
    local: Object.fromEntries(Object.entries(localStorage)),
    session: Object.fromEntries(Object.entries(sessionStorage))
  })`)
}

export async function waitFor(opts: {
  selector?: string
  text?: string
  timeoutMs?: number
}): Promise<string> {
  const deadline = Date.now() + (opts.timeoutMs ?? 8000)
  const check = opts.selector
    ? `!!document.querySelector(${JSON.stringify(opts.selector)})`
    : `document.body && document.body.innerText.includes(${JSON.stringify(opts.text ?? '')})`
  while (Date.now() < deadline) {
    if (await evalInPage<boolean>(`(() => { try { return ${check}; } catch { return false; } })()`))
      return 'found'
    await new Promise((r) => setTimeout(r, 250))
  }
  return 'timeout'
}

export async function uploadFile(ref: string, paths: string[]): Promise<string> {
  if (!getSettings().browserFullCdpAccess)
    throw new Error('Enable full CDP access in Browser settings first.')
  const wc = target()
  await attachCdp(wc)
  // Resolve the backend node id for the file input and set files via CDP.
  const obj = await evalInPage<{ value: string }>(
    `(() => { const el = ${findRefExpr(ref)}; if(!el) return {value:'not found'}; el.scrollIntoView(); return {value:'ok'}; })()`
  )
  if (obj.value !== 'ok') return 'not found'
  // Read files to ensure they exist; CDP setFileInputFiles takes absolute paths.
  for (const p of paths)
    await readFile(p).catch(() => {
      throw new Error('Cannot read file: ' + p)
    })
  try {
    const doc = (await wc.debugger.sendCommand('DOM.getDocument')) as { root: { nodeId: number } }
    const node = (await wc.debugger.sendCommand('DOM.querySelector', {
      nodeId: doc.root.nodeId,
      selector: `[data-agent-ref="${ref}"]`
    })) as { nodeId: number }
    await wc.debugger.sendCommand('DOM.setFileInputFiles', { files: paths, nodeId: node.nodeId })
    return 'uploaded'
  } catch (e) {
    return 'error: ' + (e as Error).message
  }
}

export function agentReady(): boolean {
  return currentTarget() != null
}

export async function waitForAgentReady(timeoutMs = 3000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  do {
    if (agentReady()) return true
    await new Promise((resolve) => setTimeout(resolve, 50))
  } while (Date.now() < deadline)
  return false
}
