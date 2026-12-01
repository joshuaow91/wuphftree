import http from 'http'
import net from 'net'
import type { Socket } from 'net'

// One reverse proxy for every per-worktree dev stack. Each worktree is reachable at a
// stable host `<slug>.localhost:7420`; browsers resolve `*.localhost` to loopback with
// no /etc/hosts or DNS. Routing is by the request's Host header → the worktree's ports,
// then by path:
//   /api/*        → the worktree's server (API) port
//   /socket.io/*  → the worktree's socket.io port (incl. the WS upgrade)
//   everything    → the worktree's Vite dev server (incl. the HMR WS upgrade)
// Because the browser only ever talks to one origin per worktree, API + socket are
// same-origin — there is NO CORS anywhere, and no per-port OAuth redirect registration.
//
// When forwarding to Vite we rewrite the outgoing Host to `localhost:<web>` so Vite's
// dev-server host check passes; api/socket keep the original Host.

// NOT 7000/5000: macOS AirPlay Receiver (ControlCenter) squats those and answers with
// a 403, shadowing any dev server. 7420 is free of macOS services and not a Chrome-
// blocked port. Must stay fixed — the WorkOS redirect URIs are registered against it.
export const PROXY_PORT = 7420

export interface RoutePorts {
  /** Vite dev server port (the worktree's dashboard/form web port). */
  web: number
  /** example_server API port. */
  api: number
  /** socket.io port. */
  socket: number
}

type Target = 'web' | 'api' | 'socket'

const HOST_ONLY = /:\d+$/

export class ProxyService {
  private routes = new Map<string, RoutePorts>() // keyed by lowercase host (no port)
  private server?: http.Server
  private listening = false

  // Register/replace a worktree's route. Starts the shared proxy lazily on first use.
  register(host: string, ports: RoutePorts): void {
    this.routes.set(host.toLowerCase(), ports)
    this.ensureListening()
  }

  unregister(host: string): void {
    this.routes.delete(host.toLowerCase())
  }

  private hostKey(rawHost: string | undefined): string {
    return (rawHost ?? '').replace(HOST_ONLY, '').toLowerCase()
  }

  private routeFor(rawHost: string | undefined): RoutePorts | undefined {
    return this.routes.get(this.hostKey(rawHost))
  }

  // Which backend port a path maps to. /api and /socket.io are exact-prefix matched so
  // an app path like /apiary or /socket.iouser can't be misrouted.
  private targetFor(url: string | undefined): Target {
    const path = url ?? '/'
    if (path === '/api' || path.startsWith('/api/') || path.startsWith('/api?')) return 'api'
    if (path === '/socket.io' || path.startsWith('/socket.io/') || path.startsWith('/socket.io?'))
      return 'socket'
    return 'web'
  }

  private portFor(ports: RoutePorts, target: Target): number {
    return target === 'api' ? ports.api : target === 'socket' ? ports.socket : ports.web
  }

  private ensureListening(): void {
    if (this.server) return
    const server = http.createServer((req, res) => this.onRequest(req, res))
    server.on('upgrade', (req, socket, head) => this.onUpgrade(req, socket as Socket, head))
    // A backend that resets/refuses connection must not take the proxy down.
    server.on('clientError', (_err, socket) => {
      try {
        ;(socket as Socket).end('HTTP/1.1 400 Bad Request\r\n\r\n')
      } catch {
        /* socket already gone */
      }
    })
    server.on('error', (err: NodeJS.ErrnoException) => {
      if (err.code === 'EADDRINUSE') {
        console.error(`[wuphftree proxy] port ${PROXY_PORT} in use — reverse proxy disabled`)
      } else {
        console.error('[wuphftree proxy] server error:', err)
      }
      this.server = undefined
      this.listening = false
    })
    server.listen(PROXY_PORT, '127.0.0.1', () => {
      this.listening = true
      console.log(`[wuphftree proxy] listening on http://localhost:${PROXY_PORT}`)
    })
    this.server = server
  }

  private onRequest(req: http.IncomingMessage, res: http.ServerResponse): void {
    try {
      const route = this.routeFor(req.headers.host)
      if (!route) {
        res.writeHead(404, { 'content-type': 'text/plain' })
        res.end(`No dev stack registered for host ${req.headers.host ?? '(none)'}`)
        return
      }
      const target = this.targetFor(req.url)
      const port = this.portFor(route, target)
      const headers = { ...req.headers }
      // Vite's host check rejects an unknown Host; make it look like a direct localhost hit.
      if (target === 'web') headers.host = `localhost:${port}`

      // Dial 'localhost', not a hardcoded 127.0.0.1: Vite binds IPv6-only ([::1]) by
      // default while the java server binds both families — autoSelectFamily (Node ≥20)
      // races ::1 and 127.0.0.1 so we reach whichever loopback the backend chose.
      const proxyReq = http.request(
        { host: 'localhost', port, method: req.method, path: req.url, headers },
        (proxyRes) => {
          res.writeHead(proxyRes.statusCode ?? 502, proxyRes.headers)
          proxyRes.pipe(res)
        }
      )
      proxyReq.on('error', (err) => {
        if (!res.headersSent) res.writeHead(502, { 'content-type': 'text/plain' })
        res.end(`Bad gateway: ${(err as Error).message}`)
      })
      req.pipe(proxyReq)
    } catch (err) {
      try {
        if (!res.headersSent) res.writeHead(502, { 'content-type': 'text/plain' })
        res.end(`Proxy error: ${(err as Error).message}`)
      } catch {
        /* response already torn down */
      }
    }
  }

  // Tunnel a WebSocket upgrade to the right backend: /socket.io → socket, else → Vite
  // HMR. We reconstruct the raw upgrade request on a plain TCP socket and pipe both ways.
  private onUpgrade(req: http.IncomingMessage, clientSocket: Socket, head: Buffer): void {
    const route = this.routeFor(req.headers.host)
    if (!route) {
      clientSocket.end('HTTP/1.1 404 Not Found\r\n\r\n')
      return
    }
    const target = this.targetFor(req.url)
    const port = this.portFor(route, target)
    const headers = { ...req.headers }
    if (target === 'web') headers.host = `localhost:${port}`

    const upstream = net.connect({ port, host: 'localhost' }, () => {
      const lines = [`${req.method} ${req.url} HTTP/1.1`]
      for (const [k, v] of Object.entries(headers)) {
        if (v == null) continue
        if (Array.isArray(v)) for (const one of v) lines.push(`${k}: ${one}`)
        else lines.push(`${k}: ${v}`)
      }
      upstream.write(lines.join('\r\n') + '\r\n\r\n')
      if (head && head.length) upstream.write(head)
      upstream.pipe(clientSocket)
      clientSocket.pipe(upstream)
    })
    const teardown = (): void => {
      try {
        upstream.destroy()
      } catch {
        /* gone */
      }
      try {
        clientSocket.destroy()
      } catch {
        /* gone */
      }
    }
    upstream.on('error', teardown)
    clientSocket.on('error', teardown)
  }

  isListening(): boolean {
    return this.listening
  }
}

export const proxy = new ProxyService()
