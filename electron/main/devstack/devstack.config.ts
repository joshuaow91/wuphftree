import { existsSync } from 'fs'
import { homedir } from 'os'
import { join } from 'path'
import { PROXY_PORT } from './ProxyService'
import type { DevService } from '@shared/types'

// The dev-stack TOPOLOGY — which repos run, how each binds its port, the reverse-proxy
// wiring, and the port/slug pools. Extracted from DevStackService so adding a repo or
// tuning ports is a data edit here, not surgery across the service.

// example_server needs the Java 25 (Corretto) toolchain. Resolve it PORTABLY instead of
// hardcoding one machine's absolute path: an explicit JAVA_HOME wins; else the Corretto
// 25 home under THIS user's Java dir if it exists; else undefined (let Gradle use the
// system default) rather than pointing at a path that only exists on one laptop.
export function resolveJavaHome(): string | undefined {
  if (process.env.JAVA_HOME) return process.env.JAVA_HOME
  const corretto25 = join(homedir(), 'Library/Java/JavaVirtualMachines/corretto-25/Contents/Home')
  return existsSync(corretto25) ? corretto25 : undefined
}

const JAVA_HOME = resolveJavaHome()

// Approach B (per-worktree stacks): a repo's dev server runs from any worktree on its
// OWN port, so multiple worktrees can run their full stacks at once. Ports are allocated
// per BRANCH — the dashboard and server on the same feature branch share a port set and
// auto-wire. The default branch keeps the canonical ports (5173/8080/9093) so the WorkOS
// redirect URI and hand-run tooling keep working; feature branches get allocated ports.
export const DEFAULT_SERVICES: DevService[] = [
  {
    repo: 'example_server',
    command: './gradlew bootRun --no-daemon',
    port: 8080,
    browserUrl: 'http://localhost:8080',
    env: {
      ...(JAVA_HOME ? { JAVA_HOME } : {}),
      GRADLE_OPTS: '-Xmx4g'
    }
  },
  {
    repo: 'example_dashboard',
    command: 'npm run dev',
    port: 5173,
    browserUrl: 'http://localhost:5173'
  }
]

// Per-repo launch wiring: which port role the service binds, how its own port is
// injected (a CLI flag appended to the command, or an env var), and any peer URLs it
// needs (templated against the branch's port set: {dashWeb}/{formWeb}/{api}/{socket},
// and {slug} for the proxy host). This is what lets a feature-branch dashboard on an
// allocated port find its feature-branch server on another allocated port.
export type PortRole = 'dashWeb' | 'formWeb' | 'api' | 'socket'
export interface Wiring {
  /** The port this service listens on. */
  role: PortRole
  /** Extra roles this service also binds (e.g. the server's socket.io port). */
  alsoBinds?: PortRole[]
  /** How the listen port is set: a CLI flag appended after `-- ` (Vite), or an env var (Spring). */
  portVia: { flag?: string; env?: string }
  /** Env referencing peer roles, templated with {role} → allocated port. */
  peerEnv?: Record<string, string>
}
export const WIRING: Record<string, Wiring> = {
  example_dashboard: {
    role: 'dashWeb',
    portVia: { flag: '--port' },
    peerEnv: {
      // Same-origin via the reverse proxy: the browser loads the worktree at
      // <slug>.localhost:7420 and calls /api and /socket.io on that SAME origin, which
      // the proxy forwards to this branch's server + socket ports. No CORS anywhere.
      // Only injected for worktrees behind the proxy — the default branch is untouched.
      //
      // ABSOLUTE (not the relative '/api'): the dashboard's endpoint layer builds
      // `${API_BASE}/v2/stores` and its fetcher then re-prepends API_BASE for any path
      // that doesn't start with 'http' — a relative base double-prepends to
      // /api/api/v2/stores. An absolute same-origin base is left as-is (still no CORS).
      VITE_API_BASE_URL: `http://{slug}.localhost:${PROXY_PORT}/api`,
      VITE_SOCKET_URL: `http://{slug}.localhost:${PROXY_PORT}`,
      // The WorkOS redirect is the proxy origin, registered once per worktree hostname
      // (not per port). {slug} is the branch's proxy host label.
      VITE_WORKOS_REDIRECT_URI: `http://{slug}.localhost:${PROXY_PORT}/auth/callback`
    }
  },
  example_form: {
    role: 'formWeb',
    portVia: { flag: '--port' },
    // Behind the proxy the form loads at its own <slug>.localhost:7420 and calls
    // `${VITE_SERVER_URL}/api/form/...` on that SAME origin — the proxy forwards /api to
    // the branch's server, so there's no CORS. Only injected for a proxied (feature-
    // branch) form; off-proxy the form uses its own committed .env, same as the dashboard.
    //
    // BOTH server-pointing vars have to be listed. peerEnv is a hand-maintained
    // allowlist, so anything absent silently keeps its .env.development value — and the
    // form's is localhost:8080, where nothing listens under the proxy. VITE_CACHE_URL
    // was missing: the form rendered its shell, then died on the first store lookup with
    // ERR_CONNECTION_REFUSED, which reads as a blank white screen.
    peerEnv: {
      VITE_SERVER_URL: `http://{slug}.localhost:${PROXY_PORT}`,
      VITE_CACHE_URL: `http://{slug}.localhost:${PROXY_PORT}/api/cache/create`
    }
  },
  example_server: {
    role: 'api',
    alsoBinds: ['socket'],
    portVia: { env: 'SERVER_PORT' },
    peerEnv: { SOCKETIO_PORT: '{socket}' }
  }
}

// Canonical ports reserved for the default branch (backward compatible + WorkOS
// redirect URI). Feature branches allocate from a pool (web) or dynamically (api).
export const CANONICAL: Record<PortRole, number> = {
  dashWeb: 5173,
  formWeb: 3000,
  api: 8080,
  socket: 9093
}

// Ports come from small readable pools, not random free ports, so they stay legible and
// stable across restarts. All four roles are INTERNAL to the reverse proxy for a feature
// branch — the browser only ever sees <slug>.localhost:7420. The canonical port sits
// just below each pool.
export const POOLS: Partial<Record<PortRole, [number, number]>> = {
  dashWeb: [5174, 5182],
  formWeb: [3001, 3009],
  api: [8081, 8089],
  socket: [9094, 9099]
}

// Proxy-host slug pool: a branch gets `wt-1`..`wt-<SLUG_POOL_SIZE>`, a fixed set of hosts
// `wt-N.localhost:7420` whose WorkOS redirect URIs are pre-registered ONCE. Keep in sync
// with the WorkOS redirect-URI list. Matches the 9-wide dashWeb port pool.
export const SLUG_POOL_SIZE = 9
