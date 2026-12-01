import { spawn, execFile, type ChildProcess } from 'child_process'
import { createServer } from 'net'
import { applyDevEnv, type DevEnvChoice, type WorkosEnv, type MongoEnv } from './workosEnv'
import { ensureCredGuard } from './credGuard'
import { proxy, PROXY_PORT } from './ProxyService'
import {
  WIRING,
  CANONICAL,
  POOLS,
  SLUG_POOL_SIZE,
  resolveJavaHome,
  type PortRole
} from './devstack.config'
import { tryGit } from '../git/exec'
import { DEFAULT_BRANCHES } from '../git/defaultBranch'
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'fs'
import { dirname, join } from 'path'
import { promisify } from 'util'
import { app } from 'electron'
import type { DevService, DevStackEntry } from '@shared/types'
import { configuredRepoServices, previewSuffix, readRepoService } from './repoConfig'
import { watchPortReadiness } from './portReadiness'
import { allocateFromPool, AllocationLock } from './poolAllocation'

const pexec = promisify(execFile)

// Shared port/proxy topology lives in ./devstack.config. Per-repository lifecycle
// commands and preview routes come only from that repo's .wuphftree/config.json.

type PortSet = Partial<Record<PortRole, number>>

// Reported when a running stack's process exits on its own (a crash / boot failure) —
// an explicit stop removes the entry first, so this never fires for a user-initiated stop.
export interface DevStackCrash {
  repo: string
  cwd: string
  code: number | null
  signal: string | null
  /** The last few non-empty output lines, so the failure reason is right there. */
  tail: string
}

// The last few meaningful (non-empty, non-marker) lines of a dev-stack log — enough
// to carry the actual error (a stack trace's summary line, a port-in-use message).
function lastLines(log: string, n = 3): string {
  return log
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('[dev stack exited'))
    .slice(-n)
    .join(' · ')
}

const MAX_LOG_CHARS = 200_000

interface Running {
  profile?: 'dev' | 'prod'
  service: DevService
  cwd: string
  branch: string
  /** Resolved ports for this instance's branch, so the widget/preview can target them. */
  ports: PortSet
  /** The port this instance listens on (its own role's port). */
  port: number
  /** The URL to open for this instance (its own web port, or the service browserUrl). */
  url: string
  /** The reverse-proxy host `<slug>.localhost` this instance registered, if any. */
  proxyHost?: string
  proc: ChildProcess
  log: string
  startedAt: number
  ready: boolean
  cancelReadiness?: () => void
  workos?: WorkosEnv
  mongo?: MongoEnv
  workosRestore?: () => void
}

interface RunningRecord {
  repo: string
  cwd: string
  branch: string
  port: number
  pid?: number
  startedAt: number
}

export class DevStackService {
  private running = new Map<string, Running>() // keyed by cwd (one stack per worktree)
  private lastLog = new Map<string, string>() // logs kept after a stack stops, keyed by cwd
  private portSets = new Map<string, PortSet>() // keyed by branch
  private slugs = new Map<string, string>() // branch → wt-N proxy slug (fixed pool)
  private records: Map<string, RunningRecord> | null = null
  private startingBranches = new Map<string, number>()
  private portAllocationLock = new AllocationLock()
  private onChange?: () => void
  private onCrash?: (info: DevStackCrash) => void

  setOnChange(cb: () => void): void {
    this.onChange = cb
  }
  setOnCrash(cb: (info: DevStackCrash) => void): void {
    this.onCrash = cb
  }
  private emit(): void {
    this.onChange?.()
  }

  private watchReadiness(entry: Running): void {
    entry.cancelReadiness = watchPortReadiness(entry.port, () => {
      if (this.running.get(entry.cwd) !== entry) return
      entry.ready = true
      entry.cancelReadiness = undefined
      this.emit()
    })
  }

  private portsPath(): string {
    return join(app.getPath('userData'), 'devstack-ports.json')
  }
  private slugsPath(): string {
    return join(app.getPath('userData'), 'devstack-slugs.json')
  }
  private runningPath(): string {
    return join(app.getPath('userData'), 'devstack-running.json')
  }

  private loadRecords(): Map<string, RunningRecord> {
    if (this.records) return this.records
    const records = new Map<string, RunningRecord>()
    try {
      if (existsSync(this.runningPath())) {
        const parsed = JSON.parse(readFileSync(this.runningPath(), 'utf8')) as RunningRecord[]
        for (const record of parsed) if (record.cwd && record.port) records.set(record.cwd, record)
      }
    } catch {
      /* corrupt/old state cannot authorize killing a process */
    }
    this.records = records
    return records
  }

  private saveRecords(): void {
    try {
      writeFileSync(this.runningPath(), JSON.stringify([...this.loadRecords().values()], null, 2))
    } catch {
      /* read-only fs — live shutdown still works this session */
    }
  }

  private remember(entry: Running): void {
    this.loadRecords().set(entry.cwd, {
      repo: entry.service.repo,
      cwd: entry.cwd,
      branch: entry.branch,
      port: entry.port,
      pid: entry.proc.pid,
      startedAt: entry.startedAt
    })
    this.saveRecords()
  }

  private forget(cwd: string): void {
    if (this.loadRecords().delete(cwd)) this.saveRecords()
  }

  services(): DevService[] {
    return configuredRepoServices()
  }

  serviceFor(repo: string, cwd?: string): DevService | undefined {
    const local = cwd ? readRepoService(cwd) : undefined
    return local ?? this.services().find((s) => s.repo === repo)
  }

  // The branch checked out in a worktree — the key that ties a feature's dashboard
  // and server (same branch, different repos) to one shared port set.
  private async branchFor(cwd: string): Promise<string> {
    // Keep the 'HEAD' fallback (NOT branchOf's null) — the branch is this stack's
    // port-set key and must always be a string.
    return (await tryGit(cwd, ['rev-parse', '--abbrev-ref', 'HEAD'])) || 'HEAD'
  }

  // Ask the OS for a free TCP port (bind :0, read it, release).
  private allocPort(): Promise<number> {
    return new Promise((resolve, reject) => {
      const srv = createServer()
      srv.unref()
      srv.on('error', reject)
      srv.listen(0, '127.0.0.1', () => {
        const addr = srv.address()
        const port = typeof addr === 'object' && addr ? addr.port : 0
        srv.close(() => (port ? resolve(port) : reject(new Error('no free port'))))
      })
    })
  }

  private loadPortSets(): void {
    if (this.portSets.size) return
    try {
      if (existsSync(this.portsPath())) {
        const parsed = JSON.parse(readFileSync(this.portsPath(), 'utf8')) as Record<string, PortSet>
        for (const [branch, set] of Object.entries(parsed)) this.portSets.set(branch, set)
      }
    } catch {
      /* start fresh */
    }
  }
  private savePortSets(): void {
    try {
      writeFileSync(this.portsPath(), JSON.stringify(Object.fromEntries(this.portSets), null, 2))
    } catch {
      /* read-only fs — in-memory still works this session */
    }
  }

  // Resolve (allocating + persisting as needed) every port role this service binds,
  // for its branch's shared set. Default branches keep canonical ports.
  private async ensurePorts(branch: string, roles: PortRole[]): Promise<PortSet> {
    return this.portAllocationLock.run(async () => {
      this.loadPortSets()
      const set: PortSet = { ...(this.portSets.get(branch) ?? {}) }
      let changed = false
      // Upgrading is only safe while nothing on this branch is live: a running stack is
      // already listening on its port, and its peers are wired to it.
      const idle = ![...this.running.values()].some((r) => r.branch === branch)
      for (const role of roles) {
        const cur = set[role]
        // Older versions persisted random ports when a fixed pool was exhausted. Replace
        // one as soon as this branch is idle; new allocations never create another.
        if (cur && (!idle || this.inPool(role, cur, branch))) continue
        const next = await this.allocRole(role, branch)
        if (next !== cur) {
          set[role] = next
          changed = true
        }
      }
      if (changed) {
        this.portSets.set(branch, set)
        this.savePortSets()
      }
      return set
    })
  }

  /** Is this port the one the pool (or the canonical set) would hand out today? */
  private inPool(role: PortRole, port: number, branch: string): boolean {
    if (DEFAULT_BRANCHES.has(branch)) return port === CANONICAL[role]
    const pool = POOLS[role]
    // Roles with no pool (nothing to upgrade to) are always "in pool".
    if (!pool) return true
    return port >= pool[0] && port <= pool[1]
  }

  // Allocate one role's port for a branch: default branch → canonical; a pooled role →
  // a registered slot, reclaiming an owner with no running stack when necessary; a
  // role without a configured pool → an OS-assigned free port.
  private async allocRole(role: PortRole, branch: string): Promise<number> {
    if (DEFAULT_BRANCHES.has(branch)) return CANONICAL[role]
    const pool = POOLS[role]
    if (pool) {
      const values = Array.from({ length: pool[1] - pool[0] + 1 }, (_, index) => pool[0] + index)
      const assignments = [...this.portSets]
        .filter(([, set]) => set[role] !== undefined)
        .map(([owner, set]) => ({ owner, value: set[role] as number }))
      const allocation = allocateFromPool(values, assignments, branch, this.activeBranches())
      if (!allocation)
        throw new Error(
          `No ${role} dev port is available. All ${values.length} registered slots are running.`
        )
      if (allocation.reclaimOwner) this.releaseBranch(allocation.reclaimOwner)
      return allocation.value
    }
    return this.allocPort()
  }

  private activeBranches(): Set<string> {
    return new Set([
      ...[...this.running.values()].map((entry) => entry.branch),
      ...this.startingBranches.keys()
    ])
  }

  private beginStarting(branch: string): void {
    this.startingBranches.set(branch, (this.startingBranches.get(branch) ?? 0) + 1)
  }

  private endStarting(branch: string): void {
    const count = this.startingBranches.get(branch) ?? 0
    if (count <= 1) this.startingBranches.delete(branch)
    else this.startingBranches.set(branch, count - 1)
  }

  private fillTemplate(tpl: string, ports: PortSet, slug?: string): string {
    return tpl
      .replace(/\{(dashWeb|formWeb|api|socket)\}/g, (_m, role: PortRole) =>
        String(ports[role] ?? '')
      )
      .replace(/\{slug\}/g, slug ?? '')
  }

  // Assign a branch a stable slug from a FIXED pool `wt-1`..`wt-<SLUG_POOL_SIZE>`, the
  // same way ports come from a fixed pool. The proxy host is `<slug>.localhost:7420`, so
  // its ONE WorkOS redirect URI (`http://wt-N.localhost:7420/auth/callback`) is
  // pre-registered ONCE for the whole pool and reused forever — a new branch reuses a
  // free slot instead of minting a new hostname WorkOS has never seen. Persisted per
  // branch (mirrors the port set) so a branch keeps its slot across restarts.
  /** Give up a branch's proxy slug and port set after deletion or reassignment. */
  releaseBranch(branch: string): void {
    this.loadSlugs()
    this.loadPortSets()
    let changed = false
    for (const key of [...this.slugs.keys()])
      if (key.split('::')[0] === branch && this.slugs.delete(key)) changed = true
    if (changed) this.saveSlugs()
    if (this.portSets.delete(branch)) this.savePortSets()
  }

  /**
   * Drop every recorded branch that no longer exists in any repo. The safety net for
   * branches deleted outside WUPHFtree (a terminal, the GitHub UI, another clone) — and for
   * junk keys like `HEAD`, which is never a branch and once held a whole slot.
   */
  private async reclaimDeadBranches(repoPaths: string[]): Promise<void> {
    // Check both maps: a branch can hold ports without holding a proxy slug. Deleting a
    // branch through WUPHFtree releases it immediately; this also catches branches deleted
    // through a terminal, GitHub, or another clone.
    this.loadSlugs()
    this.loadPortSets()
    const branches = new Set([
      ...[...this.slugs.keys()].map((k) => k.split('::')[0]),
      ...this.portSets.keys()
    ])
    for (const branch of branches) {
      if (!branch || branch === 'HEAD') {
        this.releaseBranch(branch)
        continue
      }
      const alive = await Promise.all(
        repoPaths.map((r) => tryGit(r, ['show-ref', '--verify', `refs/heads/${branch}`]))
      )
      // A null from every repo means no repo has the ref. Only then is it safe to
      // release — a git failure for another reason returns null too, so requiring ALL
      // repos to say no keeps a transient error from evicting a live branch.
      if (alive.every((a) => a === null)) this.releaseBranch(branch)
    }
  }

  /** Repo roots to test a branch against: this checkout's own repo plus its siblings
   *  under the code root, which is how repos are laid out (~/Documents/Code/<repo>). */
  private async knownRepoPaths(cwd: string): Promise<string[]> {
    const top =
      (await tryGit(cwd, ['rev-parse', '--path-format=absolute', '--git-common-dir'])) ?? ''
    const repoRoot = top ? dirname(top) : cwd
    const codeRoot = dirname(repoRoot)
    const out = new Set<string>([repoRoot])
    try {
      for (const name of readdirSync(codeRoot))
        if (existsSync(join(codeRoot, name, '.git'))) out.add(join(codeRoot, name))
    } catch {
      /* unreadable code root — the branch's own repo is still checked */
    }
    return [...out]
  }

  private ensureSlug(branch: string, role: PortRole): string {
    this.loadSlugs()
    // Keyed per (branch, web-role) so a feature's dashboard and form each get their
    // OWN host — both same-origin with the shared server, no CORS on either.
    const key = `${branch}::${role}`
    const values = Array.from({ length: SLUG_POOL_SIZE }, (_, index) => `wt-${index + 1}`)
    const assignments = [...this.slugs].map(([owner, value]) => ({
      owner,
      activityOwner: owner.split('::')[0],
      value
    }))
    const allocation = allocateFromPool(values, assignments, key, this.activeBranches())
    if (!allocation)
      throw new Error(
        `No dev preview hostname is available. All ${SLUG_POOL_SIZE} registered wt slots are running.`
      )
    if (allocation.reclaimOwner) this.releaseBranch(allocation.reclaimOwner)
    this.slugs.set(key, allocation.value)
    this.saveSlugs()
    return allocation.value
  }

  private loadSlugs(): void {
    if (this.slugs.size) return
    try {
      if (existsSync(this.slugsPath())) {
        const parsed = JSON.parse(readFileSync(this.slugsPath(), 'utf8')) as Record<string, string>
        // Slugs are now keyed `${branch}::${role}`. Drop legacy per-branch keys (no
        // `::`) so they neither shadow the new scheme nor permanently consume pool slots.
        for (const [k, s] of Object.entries(parsed)) if (k.includes('::')) this.slugs.set(k, s)
      }
    } catch {
      /* start fresh */
    }
  }
  private saveSlugs(): void {
    try {
      writeFileSync(this.slugsPath(), JSON.stringify(Object.fromEntries(this.slugs), null, 2))
    } catch {
      /* read-only fs — in-memory still works this session */
    }
  }

  private async listenerPids(port: number): Promise<number[]> {
    // lsof may not be on a Dock-launched app's PATH.
    for (const bin of ['lsof', '/usr/sbin/lsof', '/usr/bin/lsof']) {
      try {
        const { stdout } = await pexec(bin, ['-ti', `tcp:${port}`, '-sTCP:LISTEN'])
        return stdout
          .split('\n')
          .map((value) => Number(value.trim()))
          .filter((pid) => Number.isFinite(pid) && pid > 0)
      } catch (error) {
        if ((error as { code?: string }).code !== 'ENOENT') return []
      }
    }
    return []
  }

  private async processCwd(pid: number): Promise<string | null> {
    for (const bin of ['lsof', '/usr/sbin/lsof', '/usr/bin/lsof']) {
      try {
        const { stdout } = await pexec(bin, ['-a', '-p', String(pid), '-d', 'cwd', '-Fn'])
        const line = stdout.split('\n').find((value) => value.startsWith('n'))
        return line ? line.slice(1).replace(/ \(deleted\)$/, '') : null
      } catch (error) {
        if ((error as { code?: string }).code !== 'ENOENT') return null
      }
    }
    return null
  }

  private async belongsTo(record: RunningRecord, pid: number): Promise<boolean> {
    const cwd = await this.processCwd(pid)
    return cwd === record.cwd || cwd?.startsWith(`${record.cwd}/`) === true
  }

  private async processTree(root: number): Promise<number[]> {
    try {
      const { stdout } = await pexec('ps', ['-axo', 'pid=,ppid='])
      const children = new Map<number, number[]>()
      for (const line of stdout.split('\n')) {
        const [pid, ppid] = line.trim().split(/\s+/).map(Number)
        if (!pid || !ppid) continue
        children.set(ppid, [...(children.get(ppid) ?? []), pid])
      }
      const result: number[] = []
      const visit = (pid: number): void => {
        for (const child of children.get(pid) ?? []) visit(child)
        result.push(pid)
      }
      visit(root)
      return result
    } catch {
      return [root]
    }
  }

  private async terminateTree(root?: number): Promise<void> {
    if (!root) return
    const pids = await this.processTree(root)
    for (const pid of pids) {
      try {
        process.kill(pid, 'SIGTERM')
      } catch {
        /* already gone */
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 800))
    for (const pid of pids) {
      try {
        process.kill(pid, 0)
        process.kill(pid, 'SIGKILL')
      } catch {
        /* already gone */
      }
    }
  }

  // Kill whatever is LISTENing on a port owned by this stack. This catches Spring
  // Boot after Gradle moves it outside the launcher's process group.
  private async freePort(port: number, allowed?: Set<number>): Promise<void> {
    const eligible = (pids: number[]): number[] =>
      allowed ? pids.filter((pid) => allowed.has(pid)) : pids
    const first = eligible(await this.listenerPids(port))
    for (const pid of first) {
      try {
        process.kill(pid, 'SIGTERM')
      } catch {
        /* gone */
      }
    }
    if (!first.length) return
    await new Promise((r) => setTimeout(r, 800))
    const still = eligible(await this.listenerPids(port))
    for (const pid of still) {
      try {
        process.kill(-pid, 'SIGKILL') // whole group, in case a supervisor respawns it
      } catch {
        try {
          process.kill(pid, 'SIGKILL')
        } catch {
          /* gone */
        }
      }
    }
    await new Promise((r) => setTimeout(r, 400))
    // If something STILL holds the port, don't launch a doomed server — say what.
    const held = await this.listenerPids(port)
    if (held.length) {
      let who = `pid ${held[0]}`
      try {
        const { stdout } = await pexec('ps', ['-o', 'command=', '-p', String(held[0])])
        if (stdout.trim()) who = stdout.trim()
      } catch {
        /* best effort */
      }
      throw new Error(
        `Port ${port} is still held by another process and couldn't be freed:\n${who}\nStop it, then try again.`
      )
    }
  }

  /** Stop WUPHFtree-owned listeners that survived a crash before accepting new starts. */
  async reapStale(): Promise<void> {
    for (const record of [...this.loadRecords().values()]) {
      const listeners = await this.listenerPids(record.port)
      const owned = []
      for (const pid of listeners) if (await this.belongsTo(record, pid)) owned.push(pid)

      const ownsLauncher = record.pid ? await this.belongsTo(record, record.pid) : false

      // A reused port is not ours to kill. Forget the stale record instead.
      if (!owned.length && !ownsLauncher) {
        this.forget(record.cwd)
        continue
      }
      try {
        if (ownsLauncher) await this.terminateTree(record.pid)
        if (owned.length) await this.freePort(record.port, new Set(owned))
        this.forget(record.cwd)
      } catch {
        // Keep the record so a later startup can retry; never hide a live orphan.
      }
    }
  }

  async activate(repo: string, cwd: string, env?: DevEnvChoice): Promise<void> {
    const service = this.serviceFor(repo, cwd)
    if (!service)
      throw new Error(`${repo} has no .wuphftree/config.json; add its versioned run configuration first`)

    const branch = await this.branchFor(cwd)
    this.beginStarting(branch)
    try {
      // Mark the branch as starting before removing its previous process. Otherwise,
      // another activation can reclaim this branch's ports while it is restarting.
      // A different worktree of the same repo is left running.
      await this.stop(cwd)

      const wiring = WIRING[repo]
      // A feature-branch dashboard goes behind the reverse proxy: one stable origin
      // <slug>.localhost:7420 serves it AND forwards /api + /socket.io same-origin, so
      // there's no CORS and one WorkOS redirect per host. The default branch is untouched
      // — it keeps its direct localhost:5173 and its own committed backend config.
      const isDefault = DEFAULT_BRANCHES.has(branch)
      // Both web apps (dashboard AND form) go behind the reverse proxy on a feature
      // branch — each on its own <slug>.localhost host, both same-origin with the branch's
      // shared server. Only the default branch stays on its direct localhost ports.
      const isWebApp = wiring?.role === 'dashWeb' || wiring?.role === 'formWeb'
      const useProxy = !isDefault && isWebApp
      // Sweep dead branches before assigning a proxy host. If the remaining fixed slots
      // are full, the allocator reuses one whose branch has no running WUPHFtree stack.
      if (useProxy) await this.reclaimDeadBranches(await this.knownRepoPaths(cwd))
      const slug = useProxy ? this.ensureSlug(branch, wiring!.role) : undefined
      const ports = wiring
        ? await this.ensurePorts(branch, [wiring.role, ...(wiring.alsoBinds ?? [])])
        : {}
      const ownPort = wiring ? (ports[wiring.role] ?? service.port) : service.port
      // For a proxied web app, reserve the whole branch's route ports (this app's web port
      // + shared api + socket) up front so the proxy can forward to the server even before
      // it's started.
      const routePorts = useProxy
        ? await this.ensurePorts(branch, [wiring!.role, 'api', 'socket'])
        : ports

      await this.freePort(ownPort)

      // Make sure the repo's pre-commit credential guard is installed (idempotent),
      // so a server left running against prod can't leak swapped creds via a commit.
      ensureCredGuard(repo, cwd)

      // Optionally launch against a chosen WorkOS environment by reading the repo's
      // own credentials and injecting them (server) or writing a higher-priority
      // env file (dashboard) — see workosEnv.ts.
      const wk =
        env && (env.workos || env.mongo)
          ? applyDevEnv(repo, cwd, env)
          : { env: {} as Record<string, string> }

      // Inject this instance's own port (CLI flag for Vite, env for Spring) and its
      // peer URLs, so a feature-branch dashboard talks to its feature-branch server.
      const mode =
        env?.profile === 'prod' || env?.workos === 'prod' || env?.mongo === 'prod' ? 'prod' : 'dev'
      let command = mode === 'prod' ? (service.commands?.prod ?? service.command) : service.command
      const wireEnv: Record<string, string> = {}
      if (wiring) {
        if (wiring.portVia.flag) command = `${command} -- ${wiring.portVia.flag} ${ownPort}`
        else if (wiring.portVia.env) wireEnv[wiring.portVia.env] = String(ownPort)
        // A web app's peer env is the same-origin proxy wiring ({slug}-templated) — inject
        // it only when it's actually behind the proxy, so a default-branch dashboard/form
        // stays on its own committed config. Non-web services (the server) always inject.
        const injectPeer = !isWebApp || useProxy
        if (injectPeer)
          for (const [k, tpl] of Object.entries(wiring.peerEnv ?? {}))
            wireEnv[k] = this.fillTemplate(tpl, routePorts, slug)
      }

      // Register this worktree's proxy route (once its ports are known) so the browser
      // can reach it at <slug>.localhost:7420. web is the dashboard's own Vite port.
      if (useProxy && slug) {
        proxy.register(`${slug}.localhost`, {
          web: ownPort,
          api: routePorts.api ?? CANONICAL.api,
          socket: routePorts.socket ?? CANONICAL.socket
        })
      }

      // A fresh worktree has no node_modules (deps aren't shared between worktrees), so
      // `npm run dev` would die instantly. Install first, in the same shell, so its
      // progress streams to the dev log and the server comes up right after. Node repos
      // only — Gradle/Spring resolves its own dependencies.
      if (
        /^(npm|yarn|pnpm|vite|node|next)\b/.test(service.command.trim()) &&
        existsSync(join(cwd, 'package.json')) &&
        !existsSync(join(cwd, 'node_modules'))
      ) {
        command = `npm install && ${command}`
      }

      // detached:true -> the shell becomes a process-group leader, so we can kill the
      // whole tree (npm->vite, gradle->java) with one signal to the negative pid.
      const javaHome = repo === 'example_server' ? resolveJavaHome() : undefined
      const proc = spawn(command, {
        cwd,
        shell: true,
        detached: true,
        env: {
          ...process.env,
          ...(javaHome ? { JAVA_HOME: javaHome } : {}),
          ...(service.env ?? {}),
          ...wireEnv,
          ...wk.env
        }
      })
      const proxyHost = useProxy && slug ? `${slug}.localhost` : undefined
      const suffix = previewSuffix(service, cwd, mode)
      const url = proxyHost
        ? `http://${proxyHost}:${PROXY_PORT}${suffix}`
        : wiring?.role === 'dashWeb' || wiring?.role === 'formWeb'
          ? `http://localhost:${ownPort}${suffix}`
          : (service.browserUrl ?? `http://localhost:${ownPort}`)
      const entry: Running = {
        service,
        cwd,
        branch,
        ports,
        port: ownPort,
        url,
        proxyHost,
        proc,
        log: '',
        startedAt: Date.now(),
        ready: false,
        profile: env?.profile,
        workos: env?.workos,
        mongo: env?.mongo,
        workosRestore: wk.restore
      }
      const append = (d: Buffer): void => {
        entry.log += d.toString()
        if (entry.log.length > MAX_LOG_CHARS) entry.log = entry.log.slice(-MAX_LOG_CHARS)
      }
      proc.stdout?.on('data', append)
      proc.stderr?.on('data', append)
      proc.on('exit', (code, signal) => {
        entry.cancelReadiness?.()
        append(Buffer.from(`\n[dev stack exited: code=${code ?? '?'} signal=${signal ?? '-'}]\n`))
        if (this.running.get(cwd) === entry) {
          this.lastLog.set(cwd, entry.log)
          this.running.delete(cwd)
          this.forget(cwd)
          if (entry.proxyHost) proxy.unregister(entry.proxyHost)
          // Restore the credential file even when the server exits on its own
          // (crash, lost port race) — not just on an explicit stop.
          entry.workosRestore?.()
          this.emit()
          // Reaching here means the process exited without an explicit stop — a crash
          // or a boot failure. Surface WHY instead of silently reverting to "Stopped".
          this.onCrash?.({
            repo: entry.service.repo,
            cwd,
            code: code ?? null,
            signal: signal ?? null,
            tail: lastLines(entry.log)
          })
        }
      })
      this.running.set(cwd, entry)
      this.remember(entry)
      this.emit()
      this.watchReadiness(entry)
    } finally {
      this.endStarting(branch)
    }
  }

  // Stop a single worktree's stack (keyed by cwd).
  async stop(cwd: string): Promise<void> {
    const r = this.running.get(cwd)
    if (!r) return
    r.cancelReadiness?.()
    this.running.delete(cwd)
    this.lastLog.set(cwd, r.log)
    if (r.proxyHost) proxy.unregister(r.proxyHost)
    try {
      await this.terminateTree(r.proc.pid)
      await this.freePort(r.port)
      this.forget(cwd)
    } finally {
      r.workosRestore?.()
    }
    this.emit()
  }

  // Stop every running worktree of a repo (used when the repo's config changes).
  async stopRepo(repo: string): Promise<void> {
    await Promise.all(
      [...this.running.entries()]
        .filter(([, running]) => running.service.repo === repo)
        .map(([cwd]) => this.stop(cwd))
    )
  }

  async stopAll(): Promise<void> {
    await Promise.all([...this.running.keys()].map((cwd) => this.stop(cwd)))
  }

  state(): DevStackEntry[] {
    return [...this.running.values()].map((r) => ({
      repo: r.service.repo,
      cwd: r.cwd,
      branch: r.branch,
      port: r.port,
      browserUrl: r.url,
      running: true,
      ready: r.ready,
      pid: r.proc.pid,
      startedAt: r.startedAt,
      workos: r.workos,
      profile: r.profile,
      mongo: r.mongo
    }))
  }

  logs(cwd: string): string {
    return this.running.get(cwd)?.log ?? this.lastLog.get(cwd) ?? ''
  }
}

export const devStack = new DevStackService()
