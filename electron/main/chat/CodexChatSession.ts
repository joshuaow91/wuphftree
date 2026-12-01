import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'child_process'
import { createInterface } from 'readline'
import { BrowserWindow } from 'electron'
import { IPC } from '@shared/ipc'
import { basename, join } from 'path'
import { checkpointService } from '../git/CheckpointService'
import { getSettings, setSettings } from '../settings/SettingsStore'
import { codexHistory } from './codexHistory'
import type {
  AgentIntegrations,
  AgentState,
  ChatEvent,
  ChatPermissionDecision,
  ChatSendOptions,
  AgentModelOption,
  PermissionRequestEvent,
  TranscriptItem
} from '@shared/types'

const WUPHFtree_DEVELOPER_INSTRUCTIONS = [
  'WUPHFtree provides its session Browser tab through the agent-browser MCP tools.',
  'For browser inspection and interaction, use agent-browser browser_navigate, browser_snapshot, browser_click, browser_type, browser_screenshot, and related tools; do not assume a separate Codex in-app browser is connected.',
  'When you create a user-facing document, spreadsheet, presentation, image, HTML preview, or other deliverable, call agent-browser present_artifact with its absolute path or URL so WUPHFtree can show its artifact card and preview.'
].join(' ')

type Json = Record<string, unknown>
type PendingRpc = { resolve: (value: unknown) => void; reject: (error: Error) => void }
type PendingApproval = {
  rpcId?: number | string
  request: PermissionRequestEvent
  kind: 'approval' | 'questions' | 'permissions' | 'elicitation' | 'guardian'
  params?: Json
}

interface CodexSession {
  chatId: string
  threadId: string
  turnId?: string
  usageNoticeTurnId?: string
  model: string
  text: string
  contextTokens?: number
  contextWindow?: number
  pending: Map<string, PendingApproval>
  agentParents: Map<string, string>
  pendingPatches: Map<string, unknown[]>
  cwd?: string
  checkpointKey?: string
  uiTurnId?: string
  touched: Set<string>
  initialPrompt?: string
  titleRequested?: boolean
  visualizeBuffer?: string
}

const VISUALIZE_START = '\uE200visualize\uE202'
const VISUALIZE_END = '\uE201'
const RICH_DIRECTIVE_START = '\uE200'

function visualizeArtifacts(
  text: string,
  idPrefix: string
): {
  text: string
  artifacts: import('@shared/types').ChatArtifact[]
} {
  const artifacts: import('@shared/types').ChatArtifact[] = []
  let clean = ''
  let cursor = 0
  while (cursor < text.length) {
    const start = text.indexOf(VISUALIZE_START, cursor)
    if (start < 0) {
      clean += text.slice(cursor)
      break
    }
    clean += text.slice(cursor, start)
    const payloadStart = start + VISUALIZE_START.length
    const end = text.indexOf(VISUALIZE_END, payloadStart)
    if (end < 0) {
      clean += text.slice(start)
      break
    }
    try {
      const payload = JSON.parse(text.slice(payloadStart, end)) as Json
      const uri = String(payload.path ?? payload.url ?? '')
      if (uri) {
        const file = basename(uri) || 'Visualization'
        artifacts.push({
          id: `${idPrefix}-visualize-${artifacts.length}`,
          title: file.replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' '),
          uri,
          kind: uri.startsWith('http') ? 'url' : 'html',
          description: 'Interactive visualization',
          mimeType: uri.endsWith('.html') ? 'text/html' : undefined
        })
      }
    } catch {
      clean += text.slice(start, end + VISUALIZE_END.length)
    }
    cursor = end + VISUALIZE_END.length
  }
  return { text: clean.trim(), artifacts }
}

function cleanTitle(value: string): string {
  return value
    .trim()
    .replace(/^['"`]+|['"`]+$/g, '')
    .replace(/[.!:;]+$/g, '')
    .replace(/\s+/g, ' ')
    .slice(0, 70)
}

class CodexAppServer {
  private child: ChildProcessWithoutNullStreams | null = null
  private nextId = 1
  private pending = new Map<number, PendingRpc>()
  private ready: Promise<void> | null = null
  private sessions = new Map<string, CodexSession>()
  private byThread = new Map<string, CodexSession>()
  /** Threads returned by thread/start that have not had their first turn yet. They
   *  stay loaded/subscribed; thread/resume is only valid once a rollout is stored. */
  private freshThreads = new Set<string>()
  private skillsByCwd = new Map<string, Map<string, string>>()
  // App Server repeats the same failed MCP startup status whenever a thread is
  // initialized. Keep the warning useful without adding it to every turn.
  private mcpStartupWarnings = new Map<string, string>()
  private gracefulStop = false

  private broadcastNotice(text: string, level: 'info' | 'notice' | 'warning' = 'info'): void {
    for (const live of this.sessions.values())
      this.emit(live.chatId, { kind: 'notice', level, text })
  }

  private threadControls(permissionMode?: string, cwd?: string): Json {
    const fullAccess = permissionMode === 'bypassPermissions'
    const readOnly = permissionMode === 'readOnly'
    return {
      approvalPolicy: fullAccess ? 'never' : 'on-request',
      sandboxPolicy: fullAccess
        ? { type: 'dangerFullAccess' }
        : readOnly
          ? { type: 'readOnly', networkAccess: true }
          : {
              type: 'workspaceWrite',
              writableRoots: cwd ? [cwd] : [],
              networkAccess: true,
              excludeTmpdirEnvVar: false,
              excludeSlashTmp: false
            }
    }
  }

  private threadStartControls(permissionMode?: string): Json {
    const fullAccess = permissionMode === 'bypassPermissions'
    const readOnly = permissionMode === 'readOnly'
    return {
      approvalPolicy: fullAccess ? 'never' : 'on-request',
      sandbox: fullAccess ? 'danger-full-access' : readOnly ? 'read-only' : 'workspace-write'
    }
  }

  private generateTitle(session: CodexSession): void {
    if (session.titleRequested || !session.initialPrompt) return
    if (getSettings().sessionTitles[session.threadId]) return
    session.titleRequested = true
    const prompt =
      'Write a concise 3-7 word title for this coding session. Return only the title, with no quotes or punctuation.\n\nUser request:\n' +
      session.initialPrompt.slice(0, 4000)
    execFile(
      'codex',
      ['exec', '--ephemeral', '--skip-git-repo-check', prompt],
      { timeout: 120000, maxBuffer: 1024 * 1024 },
      (error, stdout) => {
        if (error) return
        const title = cleanTitle(stdout)
        if (!title || getSettings().sessionTitles[session.threadId]) return
        const settings = getSettings()
        setSettings({ sessionTitles: { ...settings.sessionTitles, [session.threadId]: title } })
        this.emit(session.chatId, { kind: 'session_title', title })
      }
    )
  }

  private emit(chatId: string, event: ChatEvent): void {
    for (const w of BrowserWindow.getAllWindows())
      w.webContents.send(IPC.chat.event, { chatId, event })
  }

  private status(session: CodexSession, state: AgentState, note?: string): void {
    for (const w of BrowserWindow.getAllWindows())
      w.webContents.send(IPC.chat.status, { sessionId: session.threadId, state, note })
  }

  private write(value: unknown): void {
    this.child?.stdin.write(`${JSON.stringify(value)}\n`)
  }

  private request(method: string, params: Json = {}): Promise<unknown> {
    const id = this.nextId++
    this.write({ method, id, params })
    return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }))
  }

  private async resumeThread(threadId: string): Promise<Json> {
    const deadline = Date.now() + 5000
    for (;;) {
      try {
        return (await this.request('thread/resume', { threadId, excludeTurns: true })) as Json
      } catch (error) {
        const activeWriter = /already has an active writer/i.test((error as Error).message)
        if (!activeWriter || Date.now() >= deadline) throw error
        await new Promise((resolve) => setTimeout(resolve, 250))
      }
    }
  }

  private async connect(): Promise<void> {
    if (this.ready) return this.ready
    this.ready = new Promise<void>((resolve, reject) => {
      const child = spawn('codex', ['app-server', '--stdio'], {
        stdio: ['pipe', 'pipe', 'pipe'],
        env: process.env
      })
      this.child = child
      child.once('error', reject)
      child.once('exit', (code) => {
        const error = new Error(`Codex App Server exited (${code ?? 'signal'})`)
        for (const p of this.pending.values()) p.reject(error)
        this.pending.clear()
        if (!this.gracefulStop) {
          for (const s of this.sessions.values()) {
            this.emit(s.chatId, { kind: 'error', message: error.message })
          }
        }
        this.sessions.clear()
        this.byThread.clear()
        this.freshThreads.clear()
        this.child = null
        this.ready = null
        this.gracefulStop = false
      })
      child.stderr.on('data', (data) => console.error(`[codex app-server] ${String(data).trim()}`))
      const lines = createInterface({ input: child.stdout, crlfDelay: Infinity })
      lines.on('line', (line) => {
        try {
          this.handle(JSON.parse(line) as Json)
        } catch (e) {
          console.error('[codex app-server] malformed response', e)
        }
      })
      void this.request('initialize', {
        clientInfo: { name: 'wuphftree', title: 'WUPHFtree', version: '0.1.0' },
        capabilities: { experimentalApi: true }
      }).then(() => {
        this.write({ method: 'initialized', params: {} })
        resolve()
      }, reject)
    })
    return this.ready
  }

  async models(): Promise<AgentModelOption[]> {
    let data: Json[] = []
    let bundledCatalog = false
    try {
      await this.connect()
      const result = (await this.request('model/list', {
        limit: 100,
        includeHidden: false
      })) as Json
      data = Array.isArray(result.data) ? (result.data as Json[]) : []
    } catch (error) {
      console.warn('[codex app-server] model/list failed; using bundled catalog', error)
    }
    // A reconnecting daemon can briefly return an empty catalog. The CLI ships the
    // same catalog locally, so keep the model picker useful while account data loads.
    if (!data.length) {
      bundledCatalog = true
      const raw = await new Promise<string>((resolve, reject) =>
        execFile(
          'codex',
          ['debug', 'models', '--bundled'],
          { maxBuffer: 8 * 1024 * 1024 },
          (error, stdout) => (error ? reject(error) : resolve(stdout))
        )
      ).catch(() => '')
      try {
        const bundled = JSON.parse(raw) as Json
        data = Array.isArray(bundled.models) ? (bundled.models as Json[]) : []
      } catch {
        data = []
      }
    }
    return data
      .filter((model) => model.visibility !== 'hidden' && model.visibility !== 'hide')
      .map((model) => ({
        catalogSource: bundledCatalog ? ('bundled' as const) : ('live' as const),
        value: String(model.model ?? model.id ?? model.slug ?? ''),
        label: String(
          model.displayName ?? model.display_name ?? model.model ?? model.id ?? model.slug ?? ''
        ),
        description: typeof model.description === 'string' ? model.description : undefined,
        efforts: Array.isArray(model.supportedReasoningEfforts ?? model.supported_reasoning_levels)
          ? ((model.supportedReasoningEfforts ?? model.supported_reasoning_levels) as Json[]).map(
              (option) => String(option.reasoningEffort ?? option.effort ?? '')
            )
          : [],
        defaultEffort:
          typeof (model.defaultReasoningEffort ?? model.default_reasoning_level) === 'string'
            ? String(model.defaultReasoningEffort ?? model.default_reasoning_level)
            : undefined,
        isDefault: model.isDefault === true,
        serviceTiers: Array.isArray(model.serviceTiers ?? model.service_tiers)
          ? ((model.serviceTiers ?? model.service_tiers) as Json[]).map((tier) => ({
              value: String(tier.id ?? ''),
              label: String(tier.name ?? tier.id ?? ''),
              description: typeof tier.description === 'string' ? tier.description : undefined
            }))
          : [],
        defaultServiceTier:
          typeof model.defaultServiceTier === 'string' ? model.defaultServiceTier : undefined,
        inputModalities: Array.isArray(model.inputModalities)
          ? model.inputModalities.map(String)
          : undefined,
        specialty: typeof model.modelSpecialty === 'string' ? model.modelSpecialty : undefined,
        hidden: model.hidden === true,
        availabilityNote:
          model.availabilityNux == null ? undefined : this.stringify(model.availabilityNux),
        supportsPersonality: model.supportsPersonality === true,
        multiAgentVersion:
          typeof model.multiAgentVersion === 'string' ? model.multiAgentVersion : undefined,
        upgradeModel:
          typeof ((model.upgradeInfo ?? {}) as Json).model === 'string'
            ? String(((model.upgradeInfo ?? {}) as Json).model)
            : undefined,
        retirementAt:
          typeof ((model.upgradeInfo ?? {}) as Json).retirementAt === 'number'
            ? Number(((model.upgradeInfo ?? {}) as Json).retirementAt)
            : undefined
      }))
      .filter((model) => model.value)
  }

  async integrations(cwd: string, threadId?: string): Promise<AgentIntegrations> {
    await this.connect()
    const loadedThreadId = threadId && this.byThread.has(threadId) ? threadId : undefined
    const [skillsResult, mcpResult, appsResult] = (await Promise.all([
      this.request('skills/list', { cwds: [cwd], forceReload: false }),
      this.request('mcpServerStatus/list', {
        limit: 100,
        detail: 'toolsAndAuthOnly',
        threadId: loadedThreadId
      }),
      this.request('app/installed', {
        threadId: loadedThreadId,
        forceRefresh: false
      })
    ])) as Json[]
    const skillEntry = (Array.isArray(skillsResult.data) ? skillsResult.data[0] : {}) as Json
    const rawSkills = Array.isArray(skillEntry.skills) ? (skillEntry.skills as Json[]) : []
    const skills = rawSkills.map((skill) => ({
      name: String(skill.name ?? ''),
      description: String(skill.description ?? skill.shortDescription ?? ''),
      path: String(skill.path ?? ''),
      enabled: skill.enabled !== false
    }))
    this.skillsByCwd.set(cwd, new Map(skills.map((skill) => [skill.name, skill.path])))
    const rawMcp = Array.isArray(mcpResult.data) ? (mcpResult.data as Json[]) : []
    const mcpServers = rawMcp.map((server) => ({
      name: String(server.name ?? ''),
      status:
        server.authStatus === 'notLoggedIn'
          ? 'needs-auth'
          : server.serverInfo
            ? 'connected'
            : 'configured'
    }))
    const rawApps = Array.isArray(appsResult.apps) ? (appsResult.apps as Json[]) : []
    const appIds = rawApps.map((app) => String(app.id ?? '')).filter(Boolean)
    const appDetails = appIds.length
      ? ((await this.request('app/read', { appIds }).catch(() => ({ apps: [] }))) as Json)
      : ({ apps: [] } as Json)
    const detailsById = new Map(
      (Array.isArray(appDetails.apps) ? (appDetails.apps as Json[]) : []).map((app) => [
        String(app.id ?? ''),
        app
      ])
    )
    const apps = rawApps.map((app) => {
      const id = String(app.id ?? '')
      const details = detailsById.get(id)
      return {
        id,
        name: String(details?.name ?? app.runtimeName ?? id),
        description: typeof details?.description === 'string' ? details.description : undefined,
        iconUrl: typeof details?.iconUrl === 'string' ? details.iconUrl : undefined,
        iconUrlDark: typeof details?.iconUrlDark === 'string' ? details.iconUrlDark : undefined,
        enabled: app.enabled === true,
        callable: app.callable === true
      }
    })
    return { skills, mcpServers, apps }
  }

  async clear(chatId: string, cwd: string, opts: ChatSendOptions): Promise<string> {
    await this.connect()
    const previous = this.sessions.get(chatId)
    if (previous) {
      if (previous.turnId)
        await this.request('turn/interrupt', {
          threadId: previous.threadId,
          turnId: previous.turnId
        }).catch(() => {})
      await this.request('thread/unsubscribe', { threadId: previous.threadId }).catch(() => {})
      this.byThread.delete(previous.threadId)
    }
    const result = (await this.request('thread/start', {
      cwd,
      runtimeWorkspaceRoots: [cwd],
      model: opts.model,
      serviceTier: opts.serviceTier,
      developerInstructions: WUPHFtree_DEVELOPER_INSTRUCTIONS,
      ...this.threadStartControls(opts.permissionMode)
    })) as Json
    const threadId = String(((result.thread ?? {}) as Json).id ?? '')
    if (!threadId) throw new Error('Codex App Server did not return a thread id')
    this.sessions.delete(chatId)
    this.freshThreads.add(threadId)
    return threadId
  }

  async compact(chatId: string, threadId: string): Promise<void> {
    await this.connect()
    const session = this.sessions.get(chatId)
    await this.request('thread/compact/start', { threadId: session?.threadId ?? threadId })
  }

  private handle(message: Json): void {
    if (typeof message.id === 'number' && (message.result !== undefined || message.error)) {
      const p = this.pending.get(message.id)
      if (!p) return
      this.pending.delete(message.id)
      if (message.error)
        p.reject(new Error(String((message.error as Json).message ?? 'Codex error')))
      else p.resolve(message.result)
      return
    }
    const method = typeof message.method === 'string' ? message.method : ''
    const params = (message.params ?? {}) as Json
    if (
      message.id !== undefined &&
      (method.includes('requestApproval') ||
        method === 'applyPatchApproval' ||
        method === 'execCommandApproval' ||
        method === 'item/tool/requestUserInput' ||
        method === 'mcpServer/elicitation/request')
    ) {
      this.approval(message.id as number | string, method, params)
      return
    }
    if (method === 'account/rateLimits/updated') {
      // App Server can publish this after nearly every model/tool round-trip. One
      // quiet marker per active turn is enough; the latest numeric usage still
      // flows through thread/tokenUsage/updated into the composer context meter.
      for (const live of this.sessions.values()) {
        if (!live.turnId || live.usageNoticeTurnId === live.turnId) continue
        live.usageNoticeTurnId = live.turnId
        this.emit(live.chatId, {
          kind: 'notice',
          level: 'info',
          text: 'Codex usage updated'
        })
      }
      return
    }
    if (method === 'account/updated') {
      this.broadcastNotice('Codex account state updated', 'info')
      return
    }
    // These notifications are connection-scoped and often have no thread id.
    // Handle them before thread routing or they silently disappear.
    if (method === 'deprecationNotice') {
      this.broadcastNotice(
        [params.summary, params.details].filter((value) => typeof value === 'string').join(' · ') ||
          'Codex deprecation notice',
        'warning'
      )
      return
    }
    if (method === 'remoteControl/status/changed') {
      this.broadcastNotice(`Remote control ${this.stringify(params.status ?? 'updated')}`, 'notice')
      return
    }
    if (method === 'account/login/completed') {
      this.broadcastNotice(
        params.success === false
          ? `Codex login failed · ${String(params.error ?? 'unknown error')}`
          : 'Codex login completed',
        params.success === false ? 'warning' : 'info'
      )
      return
    }
    if (method === 'mcpServer/oauthLogin/completed') {
      const text = `${String(params.name ?? 'MCP server')} authentication ${params.success === false ? 'failed' : 'completed'}${params.error ? ` · ${String(params.error)}` : ''}`
      const target = typeof params.threadId === 'string' ? this.byThread.get(params.threadId) : null
      if (target)
        this.emit(target.chatId, {
          kind: 'notice',
          level: params.success === false ? 'warning' : 'info',
          text
        })
      else this.broadcastNotice(text, params.success === false ? 'warning' : 'info')
      return
    }
    if (method === 'mcpServer/startupStatus/updated') {
      const name = String(params.name ?? 'MCP server')
      const text = `${name} · ${this.stringify(params.status ?? 'updated')}${params.error ? ` · ${String(params.error)}` : ''}`
      if (!params.error) {
        this.mcpStartupWarnings.delete(name)
        return
      }
      if (this.mcpStartupWarnings.get(name) === text) return
      this.mcpStartupWarnings.set(name, text)
      const target = typeof params.threadId === 'string' ? this.byThread.get(params.threadId) : null
      if (target)
        this.emit(target.chatId, {
          kind: 'notice',
          level: params.error ? 'warning' : 'info',
          text
        })
      else if (params.error) this.broadcastNotice(text, 'warning')
      return
    }
    if (method === 'skills/changed' || method === 'app/list/updated') {
      for (const live of this.sessions.values())
        this.emit(live.chatId, {
          kind: 'integrations_changed',
          source: method === 'skills/changed' ? 'skills' : 'apps'
        })
      return
    }
    const threadId = String(params.threadId ?? (params.thread as Json | undefined)?.id ?? '')
    const session = this.byThread.get(threadId)
    if (!session) return

    if (method === 'thread/queue/changed') {
      this.emit(session.chatId, { kind: 'queue_changed' })
    } else if (method === 'thread/name/updated') {
      const title = String(params.name ?? params.title ?? '').trim()
      if (title) this.emit(session.chatId, { kind: 'session_title', title })
    } else if (method === 'guardianWarning') {
      this.emit(session.chatId, {
        kind: 'notice',
        level: 'warning',
        text: String(params.message ?? 'Codex Guardian warning')
      })
    } else if (method === 'autoApprovalReview/strictReviewRequired') {
      this.emit(session.chatId, {
        kind: 'notice',
        level: 'warning',
        text: 'Codex requires a strict approval review before this action can continue'
      })
      this.status(session, 'blocked', 'Strict approval review required')
    } else if (method === 'thread/settings/updated') {
      this.emit(session.chatId, {
        kind: 'notice',
        level: 'info',
        text: 'Codex thread settings updated'
      })
    } else if (
      method === 'thread/environment/connected' ||
      method === 'thread/environment/disconnected'
    ) {
      this.emit(session.chatId, {
        kind: 'notice',
        level: 'info',
        text: method.endsWith('disconnected')
          ? 'Remote environment disconnected'
          : 'Remote environment connected'
      })
    } else if (method === 'turn/started') {
      session.turnId = String((params.turn as Json | undefined)?.id ?? '')
      if (session.turnId)
        this.emit(session.chatId, { kind: 'turn_started', providerTurnId: session.turnId })
      session.text = ''
      session.visualizeBuffer = undefined
      // Do not depend on a later thread/status notification to arm completion.
      // Some App Server versions begin emitting items before that notification.
      this.status(session, 'working')
    } else if (method === 'thread/status/changed') {
      const status = (params.status ?? {}) as Json
      const flags = Array.isArray(status.activeFlags) ? status.activeFlags.map(String) : []
      if (status.type === 'active')
        this.status(
          session,
          flags.includes('waitingOnApproval') || flags.includes('waitingOnUserInput')
            ? 'blocked'
            : 'working'
        )
      else if (status.type === 'systemError') this.status(session, 'idle', 'Codex system error')
      else if (status.type === 'idle' && !session.turnId) this.status(session, 'idle')
    } else if (method === 'item/agentMessage/delta') {
      const delta = String(params.delta ?? '')
      const start = delta.indexOf(RICH_DIRECTIVE_START)
      if (session.visualizeBuffer || start >= 0) {
        const visiblePrefix = session.visualizeBuffer ? '' : delta.slice(0, start)
        if (visiblePrefix) {
          session.text += visiblePrefix
          this.emit(session.chatId, {
            kind: 'assistant_text',
            text: visiblePrefix,
            providerTurnId: session.turnId
          })
        }
        session.visualizeBuffer = (session.visualizeBuffer ?? '') + delta.slice(Math.max(0, start))
        if (session.visualizeBuffer.includes(VISUALIZE_END)) {
          const parsed = visualizeArtifacts(
            session.visualizeBuffer,
            session.turnId ?? session.threadId
          )
          for (const artifact of parsed.artifacts)
            this.emit(session.chatId, { kind: 'artifact', artifact })
          if (parsed.text) {
            session.text += parsed.text
            this.emit(session.chatId, {
              kind: 'assistant_text',
              text: parsed.text,
              providerTurnId: session.turnId
            })
          }
          session.visualizeBuffer = undefined
        }
      } else {
        session.text += delta
        this.emit(session.chatId, {
          kind: 'assistant_text',
          text: delta,
          providerTurnId: session.turnId
        })
      }
    } else if (
      method === 'item/reasoning/summaryTextDelta' ||
      method === 'item/reasoning/textDelta' ||
      method === 'item/reasoning/summaryPartAdded'
    ) {
      this.emit(session.chatId, { kind: 'thinking', text: String(params.delta ?? '') })
    } else if (method === 'item/commandExecution/outputDelta') {
      this.emit(session.chatId, {
        kind: 'tool_output',
        toolUseId: String(params.itemId ?? ''),
        content: String(params.delta ?? '')
      })
    } else if (method === 'item/commandExecution/terminalInteraction') {
      this.emit(session.chatId, {
        kind: 'tool_output',
        toolUseId: String(params.itemId ?? ''),
        content: this.stringify(params.interaction ?? params)
      })
    } else if (method === 'item/fileChange/outputDelta') {
      this.emit(session.chatId, {
        kind: 'tool_output',
        toolUseId: String(params.itemId ?? ''),
        content: String(params.delta ?? '')
      })
    } else if (method === 'item/plan/delta') {
      this.emit(session.chatId, { kind: 'thinking', text: String(params.delta ?? '') })
    } else if (method === 'item/fileChange/patchUpdated') {
      session.pendingPatches.set(
        String(params.itemId ?? ''),
        Array.isArray(params.changes) ? params.changes : []
      )
    } else if (method === 'item/mcpToolCall/progress') {
      this.emit(session.chatId, {
        kind: 'tool_output',
        toolUseId: String(params.itemId ?? params.callId ?? 'mcp'),
        content: this.stringify(params.progress ?? params.message ?? params)
      })
    } else if (method === 'thread/goal/updated' || method === 'thread/goal/cleared') {
      this.emit(session.chatId, {
        kind: 'notice',
        level: 'info',
        text: method.endsWith('cleared')
          ? 'Thread goal cleared'
          : `Thread goal updated · ${String(((params.goal ?? {}) as Json).objective ?? '')}`
      })
    } else if (method === 'thread/compacted') {
      this.emit(session.chatId, {
        kind: 'notice',
        level: 'info',
        text: 'Context compacted'
      })
    } else if (method === 'item/started') {
      this.itemStarted(session, (params.item ?? {}) as Json)
    } else if (method === 'item/completed') {
      this.itemCompleted(session, (params.item ?? {}) as Json)
    } else if (method === 'item/autoApprovalReview/completed') {
      const review = (params.review ?? {}) as Json
      if (review.status === 'denied') {
        const action = (params.action ?? {}) as Json
        const requestId = `guardian:${String(params.reviewId ?? Date.now())}`
        const request: PermissionRequestEvent = {
          kind: 'permission_request',
          requestId,
          toolName: 'Guardian denied action',
          title: String(review.rationale ?? 'Codex Guardian denied this action'),
          input: { ...params, ...action, reason: review.rationale, action },
          approvalType:
            action.type === 'applyPatch'
              ? 'patch'
              : action.type === 'networkAccess'
                ? 'permissions'
                : 'command'
        }
        session.pending.set(requestId, { request, kind: 'guardian', params })
        this.emit(session.chatId, request)
        this.status(session, 'blocked', request.title)
      }
    } else if (method === 'thread/tokenUsage/updated') {
      const usage = (params.tokenUsage ?? params.usage ?? {}) as Json
      const last = (usage.last ?? {}) as Json
      session.contextTokens = Number(last.totalTokens ?? 0) || undefined
      session.contextWindow = Number(usage.modelContextWindow ?? 0) || undefined
      this.emit(session.chatId, {
        kind: 'usage',
        outputTokens: Number(last.outputTokens ?? 0) || undefined
      })
    } else if (method === 'turn/plan/updated') {
      const plan = Array.isArray(params.plan)
        ? (params.plan as Json[]).map((item) => {
            const status: 'pending' | 'inProgress' | 'completed' =
              item.status === 'inProgress' || item.status === 'completed' ? item.status : 'pending'
            return { step: String(item.step ?? ''), status }
          })
        : []
      this.emit(session.chatId, {
        kind: 'plan_update',
        explanation: typeof params.explanation === 'string' ? params.explanation : undefined,
        plan
      })
    } else if (method === 'turn/diff/updated') {
      const diff = String(params.diff ?? '')
      const cwd = session.cwd
      if (cwd) {
        for (const match of diff.matchAll(/^diff --git a\/(.+?) b\/(.+)$/gm))
          session.touched.add(join(cwd, match[2]))
      }
    } else if (method === 'hook/started') {
      const hook = (params.hook ?? params) as Json
      this.status(session, 'working')
      this.emit(session.chatId, {
        kind: 'tool_use',
        id: this.eventId(session, 'hook', hook),
        name: 'Hook',
        input: { ...hook, summary: String(hook.name ?? hook.type ?? 'Project hook') }
      })
    } else if (method === 'hook/completed') {
      const hook = (params.hook ?? params) as Json
      this.emit(session.chatId, {
        kind: 'tool_result',
        toolUseId: this.eventId(session, 'hook', hook),
        content: this.stringify(hook.output ?? hook.result ?? hook.status ?? 'completed'),
        isError: hook.status === 'failed'
      })
      // Hooks can be post-turn. In that case turn/completed has already fired,
      // but the session was genuinely working until this completion arrived.
      if (!session.turnId)
        this.status(session, hook.status === 'failed' ? 'idle' : 'done', 'Hook completed')
    } else if (method === 'model/safetyBuffering/updated') {
      const phase = String(params.phase ?? params.status ?? 'updated')
      this.emit(session.chatId, {
        kind: 'notice',
        level: 'info',
        text: `Safety buffering ${phase}`
      })
    } else if (method === 'model/rerouted') {
      this.emit(session.chatId, {
        kind: 'notice',
        level: 'notice',
        text: `Model rerouted${params.toModel ? ` to ${String(params.toModel)}` : ''}`
      })
    } else if (method === 'model/verification') {
      this.emit(session.chatId, {
        kind: 'notice',
        level: 'info',
        text: `Model verification: ${String(params.status ?? params.message ?? 'updated')}`
      })
    } else if (method === 'warning' || method === 'configWarning') {
      this.emit(session.chatId, {
        kind: 'notice',
        level: 'warning',
        text: String(params.message ?? params.warning ?? 'Codex warning')
      })
    } else if (method === 'turn/completed') {
      const turn = (params.turn ?? {}) as Json
      const failed = turn.status === 'failed'
      if (session.visualizeBuffer) {
        const parsed = visualizeArtifacts(
          session.visualizeBuffer,
          session.turnId ?? session.threadId
        )
        for (const artifact of parsed.artifacts)
          this.emit(session.chatId, { kind: 'artifact', artifact })
        if (parsed.text) {
          session.text += parsed.text
          this.emit(session.chatId, {
            kind: 'assistant_text',
            text: parsed.text,
            providerTurnId: session.turnId
          })
        }
        session.visualizeBuffer = undefined
      }
      if (failed) {
        const error = (turn.error ?? {}) as Json
        this.emit(session.chatId, {
          kind: 'error',
          message: String(error.message ?? 'Codex turn failed')
        })
      }
      this.emit(session.chatId, {
        kind: 'result',
        text: session.text,
        isError: failed,
        contextTokens: session.contextTokens,
        contextWindow: session.contextWindow
      })
      if (session.uiTurnId && session.checkpointKey && session.cwd) {
        void checkpointService
          .captureTurn(session.checkpointKey, session.cwd, session.uiTurnId, [...session.touched])
          .then((summary) => this.emit(session.chatId, { kind: 'turn_diff', summary }))
          .catch(() => {})
      }
      this.emit(session.chatId, { kind: 'done' })
      const note = failed
        ? String(((turn.error ?? {}) as Json).message ?? 'Codex turn failed')
        : turn.status === 'interrupted'
          ? 'Interrupted'
          : session.text.trim().replace(/\s+/g, ' ').slice(0, 90)
      this.status(session, failed ? 'idle' : 'done', note || undefined)
      session.turnId = undefined
      if (!failed) this.generateTitle(session)
    } else if (method === 'error') {
      const error = (params.error ?? {}) as Json
      this.emit(session.chatId, { kind: 'error', message: String(error.message ?? 'Codex error') })
    }
  }

  private stringify(value: unknown): string {
    if (typeof value === 'string') return value
    if (value === undefined || value === null) return ''
    try {
      return JSON.stringify(value, null, 2)
    } catch {
      return String(value)
    }
  }

  private eventId(session: CodexSession, prefix: string, value: Json): string {
    const supplied = value.id ?? value.hookId ?? value.itemId
    if (supplied) return `${prefix}-${String(supplied)}`
    return `${prefix}-${session.turnId ?? session.threadId}`
  }

  private itemPresentation(item: Json): { name: string; input: Json } | null {
    const type = String(item.type ?? '')
    if (type === 'commandExecution') {
      const command = String(item.command ?? '')
      const actions = Array.isArray(item.commandActions) ? (item.commandActions as Json[]) : []
      const first = actions[0] ?? {}
      const actionType = String(first.type ?? '')
      const name =
        actionType === 'read'
          ? 'Reading file'
          : actionType === 'listFiles'
            ? 'Listing files'
            : actionType === 'search'
              ? 'Searching'
              : command.includes('test')
                ? 'Running tests'
                : 'Running command'
      const target = first.path ?? first.query
      const duration = Number(item.durationMs ?? 0)
      return {
        name,
        input: {
          ...item,
          command,
          summary: target ? String(target) : command,
          durationLabel: duration > 0 ? `${Math.round(duration / 100) / 10}s` : undefined,
          details: {
            command,
            cwd: item.cwd,
            source: item.source,
            processId: item.processId,
            commandActions: actions,
            exitCode: item.exitCode,
            durationMs: item.durationMs,
            pluginId: item.pluginId,
            scriptPath: item.scriptPath
          }
        }
      }
    }
    if (type === 'fileChange') {
      const changes = Array.isArray(item.changes) ? (item.changes as Json[]) : []
      const paths = changes.map((change) => String(change.path ?? '')).filter(Boolean)
      return {
        name:
          paths.length === 1
            ? 'Editing file'
            : `Editing ${paths.length || ''} files`.replace('  ', ' '),
        input: { ...item, summary: paths.join(', '), path: paths[0], details: changes }
      }
    }
    if (type === 'mcpToolCall') {
      const app = (item.appContext ?? {}) as Json
      const server = String(item.server ?? 'MCP')
      const tool = String(item.tool ?? 'tool')
      const args = (item.arguments ?? {}) as Json
      const target = args.url ?? args.query ?? args.path ?? args.ref
      return {
        name: String(app.actionName ?? app.appName ?? `${server} · ${tool}`),
        input: {
          ...item,
          provider: String(app.appName ?? server),
          arguments: item.arguments,
          summary: target == null ? tool.replaceAll('_', ' ') : String(target),
          details: args
        }
      }
    }
    if (type === 'dynamicToolCall') {
      const tool = String(item.tool ?? item.name ?? 'tool')
      return {
        name: tool,
        input: { ...item, summary: `Dynamic tool · ${tool}`, details: item.arguments ?? item.input }
      }
    }
    if (type === 'collabAgentToolCall') {
      const toolValue = item.tool
      const tool =
        typeof toolValue === 'string'
          ? toolValue
          : String(((toolValue ?? {}) as Json).type ?? ((toolValue ?? {}) as Json).name ?? 'agent')
      const labels: Record<string, string> = {
        spawnAgent: 'Starting agent',
        spawn: 'Starting agent',
        sendInput: 'Messaging agent',
        sendMessage: 'Messaging agent',
        wait: 'Waiting on agent',
        closeAgent: 'Closing agent'
      }
      return {
        name: 'Agent',
        input: {
          ...item,
          actionLabel: labels[tool] ?? 'Agent activity',
          summary: String(
            item.prompt ??
              ((Array.isArray(item.receiverThreadIds) ? item.receiverThreadIds.join(', ') : '') ||
                tool)
          ),
          details: item
        }
      }
    }
    if (type === 'subAgentActivity')
      return {
        name: 'Agent',
        input: {
          ...item,
          actionLabel: 'Subagent activity',
          summary: String(item.agentPath ?? item.agentThreadId ?? item.kind ?? 'Subagent activity'),
          details: item
        }
      }
    if (type === 'webSearch') {
      const action = (item.action ?? {}) as Json
      const actionType = String(action.type ?? '')
        .replaceAll('_', '')
        .toLowerCase()
      const name =
        actionType === 'openpage'
          ? 'Opening page'
          : actionType === 'findinpage'
            ? 'Finding on page'
            : 'Searching web'
      const queries = Array.isArray(action.queries) ? action.queries.map(String) : []
      const summary = action.query ?? queries[0] ?? action.pattern ?? action.url ?? item.query
      const results = Array.isArray(item.results) ? item.results : []
      return {
        name,
        input: {
          ...item,
          ...action,
          type: 'webSearch',
          actionType,
          queries,
          summary,
          details: results.length ? results : undefined
        }
      }
    }
    if (type === 'imageView')
      return {
        name: 'Viewing image',
        input: { ...item, summary: item.path ?? item.imageUrl, details: item.path ?? item.imageUrl }
      }
    if (type === 'imageGeneration')
      return {
        name: 'Generating image',
        input: {
          ...item,
          summary: item.revisedPrompt ?? item.savedPath ?? item.status,
          path: item.savedPath,
          details: item.failure ?? item.result ?? item
        }
      }
    if (type === 'sleep')
      return {
        name: 'Waiting',
        input: { ...item, summary: `${Number(item.durationMs ?? 0) / 1000}s`, details: item }
      }
    if (type === 'hookPrompt') {
      const fragments = Array.isArray(item.fragments) ? (item.fragments as Json[]) : []
      const text = fragments.map((fragment) => String(fragment.text ?? '')).join('')
      return { name: 'Hook prompt', input: { ...item, summary: text, details: fragments } }
    }
    if (type === 'plan')
      return {
        name: 'Planning',
        input: { ...item, summary: item.text, details: item.text ?? item.plan }
      }
    if (type === 'enteredReviewMode')
      return {
        name: 'Entering review',
        input: { ...item, summary: item.review, details: item.review }
      }
    if (type === 'exitedReviewMode')
      return {
        name: 'Finishing review',
        input: { ...item, summary: item.review, details: item.review }
      }
    if (type === 'contextCompaction')
      return {
        name: 'Compacting context',
        input: { ...item, summary: item.status, details: item }
      }
    return null
  }

  private itemStarted(session: CodexSession, item: Json): void {
    const presentation = this.itemPresentation(item)
    if (!presentation) return
    const toolName = String(item.tool ?? item.name ?? '')
    if (toolName.endsWith('present_artifact')) {
      const args = ((item.arguments ?? item.input ?? {}) as Json) || {}
      if (typeof args.uri === 'string' && typeof args.title === 'string') {
        this.emit(session.chatId, {
          kind: 'artifact',
          artifact: {
            id: String(item.id ?? `${session.turnId}-artifact`),
            title: args.title,
            uri: args.uri,
            kind: String(args.kind ?? 'file') as import('@shared/types').ArtifactKind,
            description: typeof args.description === 'string' ? args.description : undefined,
            mimeType: typeof args.mimeType === 'string' ? args.mimeType : undefined
          }
        })
        return
      }
    }
    const itemId = String(item.id ?? `${item.type}-${session.turnId ?? session.threadId}`)
    if (item.type === 'collabAgentToolCall' && Array.isArray(item.receiverThreadIds)) {
      for (const threadId of item.receiverThreadIds)
        session.agentParents.set(String(threadId), itemId)
    }
    const parentToolUseId =
      item.type === 'subAgentActivity'
        ? session.agentParents.get(String(item.agentThreadId ?? ''))
        : undefined
    this.emit(session.chatId, {
      kind: 'tool_use',
      id: itemId,
      ...presentation,
      parentToolUseId
    })
  }

  private itemCompleted(session: CodexSession, item: Json): void {
    if (item.type === 'agentMessage') {
      if (item.memoryCitation)
        this.emit(session.chatId, {
          kind: 'notice',
          level: 'info',
          text: `Memory citation · ${this.stringify(item.memoryCitation)}`
        })
      if (item.delivery && this.stringify(item.delivery).toLowerCase().includes('fail'))
        this.emit(session.chatId, {
          kind: 'notice',
          level: 'warning',
          text: `Message delivery · ${this.stringify(item.delivery)}`
        })
    }
    if (!this.itemPresentation(item)) return
    if (
      (item.type === 'imageGeneration' || item.type === 'imageView') &&
      item.status !== 'failed'
    ) {
      const uri = String(item.savedPath ?? item.path ?? item.imageUrl ?? item.result ?? '')
      if (uri) {
        this.emit(session.chatId, {
          kind: 'artifact',
          artifact: {
            id: String(item.id ?? `${session.turnId}-generated-image`),
            title: item.type === 'imageView' ? 'Viewed image' : 'Generated image',
            uri,
            kind: 'image',
            description: typeof item.revisedPrompt === 'string' ? item.revisedPrompt : undefined
          }
        })
      }
    }
    const content = item.aggregatedOutput ?? item.result ?? item.error ?? item.status ?? 'completed'
    this.emit(session.chatId, {
      kind: 'tool_result',
      toolUseId: String(item.id ?? `${item.type}-${session.turnId ?? session.threadId}`),
      content: this.stringify(content),
      isError: item.status === 'failed' || item.status === 'declined'
    })
  }

  private approval(rpcId: number | string, method: string, params: Json): void {
    const session = this.byThread.get(String(params.threadId ?? ''))
    if (!session) {
      this.write({ id: rpcId, result: { decision: 'decline' } })
      return
    }
    const requestId = String(rpcId)
    if (method === 'mcpServer/elicitation/request') {
      const schema = (params.requestedSchema ?? {}) as Json
      const properties = (schema.properties ?? {}) as Json
      const questions =
        params.mode === 'url'
          ? [
              {
                id: 'confirm',
                header: String(params.serverName ?? 'MCP'),
                question: String(params.message ?? params.url ?? 'Open this authorization flow?'),
                options: [{ label: 'Continue', description: String(params.url ?? '') }],
                multiSelect: false
              }
            ]
          : Object.entries(properties).map(([id, raw]) => {
              const field = (raw ?? {}) as Json
              const values = Array.isArray(field.enum) ? field.enum : []
              return {
                id,
                header: String(field.title ?? id),
                question: String(field.description ?? field.title ?? id),
                options: values.map((value) => ({ label: String(value), description: '' })),
                multiSelect: false
              }
            })
      const request: PermissionRequestEvent = {
        kind: 'permission_request',
        requestId,
        toolName: 'MCP elicitation',
        title: String(params.message ?? `Input requested by ${params.serverName ?? 'MCP'}`),
        input: params,
        questions,
        approvalType: 'elicitation'
      }
      session.pending.set(requestId, { rpcId, request, kind: 'elicitation', params })
      this.emit(session.chatId, request)
      this.status(session, 'blocked', request.title)
      return
    }
    if (method === 'item/tool/requestUserInput') {
      const questions = Array.isArray(params.questions)
        ? (params.questions as Json[]).map((q, index) => ({
            id: String(q.id ?? `q-${index}`),
            header: String(q.header ?? `Question ${index + 1}`),
            question: String(q.question ?? ''),
            options: Array.isArray(q.options)
              ? (q.options as Json[]).map((o) => ({
                  label: String(o.label ?? ''),
                  description: String(o.description ?? '')
                }))
              : [],
            multiSelect: q.multiSelect === true
          }))
        : []
      const request: PermissionRequestEvent = {
        kind: 'permission_request',
        requestId,
        toolName: 'AskUserQuestion',
        title: questions[0]?.question,
        input: { questions },
        questions,
        approvalType: 'question'
      }
      session.pending.set(requestId, { rpcId, request, kind: 'questions' })
      this.emit(session.chatId, request)
      this.status(session, 'blocked', questions[0]?.question)
      return
    }
    if (method === 'item/permissions/requestApproval') {
      const request: PermissionRequestEvent = {
        kind: 'permission_request',
        requestId,
        toolName: 'Permissions',
        title: String(params.reason ?? 'Grant additional permissions'),
        input: params,
        approvalType: 'permissions'
      }
      session.pending.set(requestId, { rpcId, request, kind: 'permissions', params })
      this.emit(session.chatId, request)
      this.status(session, 'blocked', request.title)
      return
    }
    const isFile = method === 'item/fileChange/requestApproval'
    const isPatch = method === 'applyPatchApproval'
    const isLegacyCommand = method === 'execCommandApproval'
    const file = params.grantRoot
    const approvalInput = isFile
      ? { ...params, changes: session.pendingPatches.get(String(params.itemId ?? '')) ?? [] }
      : params
    const request: PermissionRequestEvent = {
      kind: 'permission_request',
      requestId,
      toolName: isFile || isPatch ? 'Edit' : 'Bash',
      title: String(params.reason ?? (file ? `Edit files under ${file}` : 'Run command')),
      input: approvalInput,
      approvalType: isFile
        ? 'fileChange'
        : isPatch
          ? 'patch'
          : isLegacyCommand
            ? 'legacyCommand'
            : 'command',
      availableDecisions: Array.isArray(params.availableDecisions)
        ? params.availableDecisions
        : undefined
    }
    session.pending.set(requestId, { rpcId, request, kind: 'approval', params })
    this.emit(session.chatId, request)
    this.status(session, 'blocked', request.title)
  }

  async send(
    chatId: string,
    cwd: string,
    text: string,
    resumeId?: string,
    opts: ChatSendOptions = {}
  ): Promise<void> {
    try {
      await this.connect()
      let session = this.sessions.get(chatId)
      if (!session) {
        let result: Json
        const isFreshThread = !!resumeId && this.freshThreads.delete(resumeId)
        if (isFreshThread) {
          // thread/start already loaded and subscribed this empty thread. Go directly
          // to its first turn; resuming here fails because no rollout exists yet.
          result = { thread: { id: resumeId } }
        } else if (resumeId && !opts.newSession) {
          result = await this.resumeThread(resumeId)
        } else {
          result = (await this.request('thread/start', {
            cwd,
            runtimeWorkspaceRoots: [cwd],
            model: opts.model,
            serviceTier: opts.serviceTier,
            developerInstructions: WUPHFtree_DEVELOPER_INSTRUCTIONS,
            ...this.threadStartControls(opts.permissionMode)
          })) as Json
        }
        const thread = (result.thread ?? {}) as Json
        const threadId = String(thread.id ?? resumeId ?? '')
        if (!threadId) throw new Error('Codex App Server did not return a thread id')
        session = {
          chatId,
          threadId,
          model: String(result.model ?? opts.model ?? ''),
          text: '',
          pending: new Map(),
          agentParents: new Map(),
          pendingPatches: new Map(),
          touched: new Set(),
          // Existing imported/resumed sessions keep their established title. Only a
          // session WUPHFtree just created needs the Claude-style generated title.
          titleRequested: !!resumeId && !isFreshThread && !opts.newSession
        }
        this.sessions.set(chatId, session)
        this.byThread.set(threadId, session)
        this.emit(chatId, { kind: 'session', sessionId: threadId, model: session.model })
      }
      // Collaboration mode persists on an App Server thread. Omitting this field
      // after Plan was enabled leaves the resumed thread in Plan even though WUPHFtree's
      // composer says it is off. Always send the user's current choice so the next
      // turn explicitly transitions back to the normal execution instructions.
      const collaborationMode = {
        mode: opts.planMode ? 'plan' : 'default',
        settings: {
          model: opts.model || session.model,
          reasoning_effort: opts.effort || null,
          developer_instructions: null
        }
      }
      session.cwd = cwd
      session.initialPrompt ??= text
      session.checkpointKey = opts.checkpointKey
      session.uiTurnId = opts.turnId
      session.touched.clear()
      if (opts.turnId && opts.checkpointKey)
        await checkpointService
          .captureBaseline(opts.checkpointKey, cwd, opts.turnId)
          .catch(() => {})
      const typedInput: Json[] = []
      const token = /\[@([^\]]+)\]\(plugin:\/\/([^)]+)\)|\$([A-Za-z0-9_.-]+)/g
      let cursor = 0
      for (const match of text.matchAll(token)) {
        const index = match.index ?? 0
        if (index > cursor)
          typedInput.push({ type: 'text', text: text.slice(cursor, index), text_elements: [] })
        if (match[1] && match[2]) {
          typedInput.push({ type: 'mention', name: match[1], path: `plugin://${match[2]}` })
        } else {
          const skillName = match[3]
          const skillPath = skillName ? this.skillsByCwd.get(cwd)?.get(skillName) : undefined
          if (skillName && skillPath)
            typedInput.push({ type: 'skill', name: skillName, path: skillPath })
          else typedInput.push({ type: 'text', text: match[0], text_elements: [] })
        }
        cursor = index + match[0].length
      }
      if (cursor < text.length)
        typedInput.push({ type: 'text', text: text.slice(cursor), text_elements: [] })
      if (!typedInput.length) typedInput.push({ type: 'text', text, text_elements: [] })
      const localImages = (opts.attachments ?? [])
        .filter((attachment) => attachment.kind === 'image' && attachment.path)
        .map((attachment) => ({ type: 'localImage', path: attachment.path as string }))
      const result = (await this.request('turn/start', {
        threadId: session.threadId,
        input: [...typedInput, ...localImages],
        cwd,
        runtimeWorkspaceRoots: [cwd],
        model: opts.model,
        effort: opts.effort,
        serviceTier: opts.serviceTier,
        collaborationMode,
        ...this.threadControls(opts.permissionMode, cwd)
      })) as Json
      session.turnId = String(((result.turn ?? {}) as Json).id ?? '')
      this.status(session, 'working')
    } catch (e) {
      this.emit(chatId, { kind: 'error', message: (e as Error).message })
      this.emit(chatId, { kind: 'done' })
      const session = this.sessions.get(chatId)
      if (session) this.status(session, 'idle', (e as Error).message)
    }
  }

  async createThread(cwd: string, model?: string): Promise<string> {
    await this.connect()
    const result = (await this.request('thread/start', {
      cwd,
      runtimeWorkspaceRoots: [cwd],
      model: model || undefined,
      developerInstructions: WUPHFtree_DEVELOPER_INSTRUCTIONS,
      approvalPolicy: 'on-request',
      sandbox: 'workspace-write'
    })) as Json
    const id = String(((result.thread ?? {}) as Json).id ?? '')
    if (!id) throw new Error('Codex App Server did not return a thread id')
    this.freshThreads.add(id)
    return id
  }

  async setModel(chatId: string, model: string): Promise<void> {
    const session = this.sessions.get(chatId)
    if (!session) return
    session.model = model
    await this.request('thread/settings/update', {
      threadId: session.threadId,
      model: model || null
    })
  }

  async setPermissionMode(chatId: string, permissionMode: string): Promise<void> {
    const session = this.sessions.get(chatId)
    if (!session) return
    await this.request('thread/settings/update', {
      threadId: session.threadId,
      ...this.threadControls(permissionMode, session.cwd)
    })
  }

  async transcript(threadId: string): Promise<TranscriptItem[]> {
    await this.connect()
    const entries = await codexHistory((method, params) => this.request(method, params), threadId)
    const out: TranscriptItem[] = []
    for (const entry of entries) {
      const item = (entry.item ?? entry) as Json
      const turnId = typeof entry.turnId === 'string' ? entry.turnId : undefined
      const type = String(item.type ?? '')
      let nativeItem = turnId ? { ...item, turnId } : item
      if (type === 'agentMessage' && item.text) {
        const parsed = visualizeArtifacts(
          String(item.text),
          String(item.id ?? `item-${out.length}`)
        )
        for (const artifact of parsed.artifacts) out.push({ role: 'artifact', artifact })
        nativeItem = { ...nativeItem, text: parsed.text }
      }
      if (nativeItem.id && nativeItem.type) {
        // Preserve the complete App Server ThreadItem. The renderer derives its
        // current presentation from this object, without discarding fields that
        // older WUPHFtree builds did not know about.
        out.push({
          role: 'codex_item',
          item: nativeItem as import('@shared/types').CodexThreadItem
        })
      }
    }
    return out
  }

  async steer(chatId: string, text: string): Promise<boolean> {
    const s = this.sessions.get(chatId)
    if (!s?.turnId) return false
    await this.request('turn/steer', {
      threadId: s.threadId,
      expectedTurnId: s.turnId,
      input: [{ type: 'text', text, text_elements: [] }]
    })
    return true
  }

  async queueList(threadId: string): Promise<import('@shared/types').CodexQueuedSubmission[]> {
    await this.connect()
    const result = (await this.request('thread/queue/list', { threadId, limit: 100 })) as Json
    const data = Array.isArray(result.data) ? (result.data as Json[]) : []
    return data.map((entry) => {
      const input = Array.isArray(entry.input) ? (entry.input as Json[]) : []
      return {
        id: String(entry.id ?? ''),
        clientUserMessageId: String(entry.clientUserMessageId ?? ''),
        text: input
          .filter((part) => part.type === 'text')
          .map((part) => String(part.text ?? ''))
          .join('')
      }
    })
  }

  async queueAdd(
    threadId: string,
    text: string
  ): Promise<import('@shared/types').CodexQueuedSubmission> {
    await this.connect()
    const result = (await this.request('thread/queue/add', {
      threadId,
      input: [{ type: 'text', text, text_elements: [] }],
      clientUserMessageId: crypto.randomUUID()
    })) as Json
    const entry = (result.queuedSubmission ?? {}) as Json
    return {
      id: String(entry.id ?? ''),
      clientUserMessageId: String(entry.clientUserMessageId ?? ''),
      text
    }
  }

  async queueUpdate(threadId: string, id: string, text: string): Promise<void> {
    await this.connect()
    await this.request('thread/queue/update', {
      threadId,
      queuedSubmissionId: id,
      input: [{ type: 'text', text, text_elements: [] }]
    })
  }

  async queueDelete(threadId: string, id: string): Promise<void> {
    await this.connect()
    await this.request('thread/queue/delete', { threadId, queuedSubmissionId: id })
  }

  async queueReorder(threadId: string, ids: string[]): Promise<void> {
    await this.connect()
    await this.request('thread/queue/reorder', { threadId, queuedSubmissionIds: ids })
  }

  async queueStart(threadId: string, id?: string): Promise<void> {
    await this.connect()
    await this.request('thread/queue/start', { threadId, queuedSubmissionId: id ?? null })
  }

  async subscribe(chatId: string, threadId: string): Promise<void> {
    const loaded = this.byThread.get(threadId)
    if (loaded) {
      // A pane id is local UI identity, while a Codex thread id is durable provider
      // identity. Reopening/forking can bind a new pane to an already-loaded thread;
      // make that pane address the live session instead of silently returning and
      // leaving capability calls pointed at stale state.
      if (loaded.chatId !== chatId) this.sessions.delete(loaded.chatId)
      loaded.chatId = chatId
      this.sessions.set(chatId, loaded)
      this.emit(chatId, { kind: 'session', sessionId: threadId, model: loaded.model })
      return
    }
    const result = await this.resumeThread(threadId)
    const session: CodexSession = {
      chatId,
      threadId,
      model: String(result.model ?? ''),
      text: '',
      pending: new Map(),
      agentParents: new Map(),
      pendingPatches: new Map(),
      touched: new Set(),
      titleRequested: true
    }
    this.sessions.set(chatId, session)
    this.byThread.set(threadId, session)
    this.emit(chatId, { kind: 'session', sessionId: threadId, model: session.model })
  }

  /** Reacquire a thread after Codex reports that another client owns its writer.
   * App Server intentionally has no force-takeover method: the other client must
   * close first, then a fresh thread/resume establishes WUPHFtree as the writer. */
  async retryWriter(chatId: string, threadId: string): Promise<void> {
    const stale = this.byThread.get(threadId)
    if (stale) {
      this.sessions.delete(stale.chatId)
      this.byThread.delete(threadId)
    }
    try {
      await this.subscribe(chatId, threadId)
    } catch (error) {
      if (!/\bis archived\b/i.test((error as Error).message)) throw error
      await this.request('thread/unarchive', { threadId })
      await this.subscribe(chatId, threadId)
    }
  }

  async reviewStart(
    threadId: string,
    target: import('@shared/types').CodexReviewTarget
  ): Promise<string> {
    await this.connect()
    const result = (await this.request('review/start', {
      threadId,
      target,
      delivery: 'inline'
    })) as Json
    return String(result.reviewThreadId ?? threadId)
  }

  /** App Server features that do not fit the provider-neutral chat seam yet.
   * Keep this deliberately explicit: it is an IPC security boundary, not a raw
   * JSON-RPC escape hatch. */
  async capability(method: string, params: Json = {}): Promise<unknown> {
    const requestedThreadId = String(params.threadId ?? '')
    const requestedChatId = String(params.chatId ?? '')
    // Transcript replay can render a thread before this App Server process has
    // resumed/subscribed it. Capabilities are interactive, so attach the pane to
    // the native thread before issuing them. This is especially important after
    // an app restart, where the rollout exists on disk but App Server otherwise
    // answers settings requests with "thread not found".
    if (
      requestedThreadId &&
      requestedChatId &&
      this.sessions.get(requestedChatId)?.threadId !== requestedThreadId
    )
      await this.subscribe(requestedChatId, requestedThreadId)
    const allowed = new Set([
      'thread/goal/get',
      'thread/goal/set',
      'thread/goal/clear',
      'thread/fork',
      'thread/rollback',
      'thread/revert',
      'thread/search',
      'thread/searchOccurrences',
      'thread/settings/update',
      'thread/section/move',
      'threadSection/list',
      'threadSection/create',
      'threadSection/update',
      'threadSection/delete',
      'thread/backgroundTerminals/list',
      'thread/backgroundTerminals/clean',
      'thread/backgroundTerminals/terminate',
      'thread/shellCommand',
      'permissionProfile/list',
      'collaborationMode/list',
      'plugin/list',
      'plugin/search',
      'plugin/installed',
      'plugin/read',
      'plugin/skill/read',
      'plugin/share/save',
      'plugin/share/updateTargets',
      'plugin/share/list',
      'plugin/share/checkout',
      'plugin/share/delete',
      'plugin/install',
      'plugin/uninstall',
      'skills/list',
      'skills/extraRoots/set',
      'skills/config/write',
      'hooks/list',
      'marketplace/add',
      'marketplace/remove',
      'marketplace/upgrade',
      'app/list',
      'app/installed',
      'app/read',
      'mcpServerStatus/list',
      'mcpServer/oauth/login',
      'mcpServer/resource/read',
      'mcpServer/tool/call',
      'config/mcpServer/reload',
      'account/read',
      'account/login/start',
      'account/login/cancel',
      'account/logout',
      'account/bedrock/discover',
      'account/bedrock/setup',
      'account/workspaceMessages/read',
      'account/usage/read',
      'account/rateLimits/read',
      'account/rateLimitResetCredit/consume',
      'account/sendAddCreditsNudgeEmail',
      'modelProvider/capabilities/read',
      'server/diagnostics',
      'config/read',
      'config/value/write',
      'configRequirements/read',
      'experimentalFeature/list',
      'experimentalFeature/enablement/set',
      'remoteControl/status/read',
      'remoteControl/enable',
      'remoteControl/disable',
      'remoteControl/pairing/start',
      'remoteControl/pairing/status',
      'remoteControl/client/list',
      'remoteControl/client/revoke',
      'environment/info',
      'environment/status',
      'environment/add',
      'getConversationSummary',
      'feedback/upload'
    ])
    if (!allowed.has(method)) throw new Error(`Unsupported Codex capability: ${method}`)
    await this.connect()
    const requestParams = { ...params }
    delete requestParams.chatId
    if (method === 'getConversationSummary') delete requestParams.threadId
    return this.request(method, requestParams)
  }

  interrupt(chatId: string): void {
    const s = this.sessions.get(chatId)
    if (s?.turnId) void this.request('turn/interrupt', { threadId: s.threadId, turnId: s.turnId })
  }

  /** Release the standalone App Server's rollout writer before launching Codex's TUI.
   *  App Server has no immediate thread-unload method: unsubscribe retains the
   *  writer for 30 minutes, so a graceful process stop is the only immediate handoff.
   *  Idle sibling chats resume lazily on their next send; an active sibling turn is
   *  never sacrificed for this switch. */
  async handoff(chatId: string): Promise<boolean> {
    const target = this.sessions.get(chatId)
    if (!target || !this.child) return true
    const activeSibling = [...this.sessions.values()].find(
      (session) => session.chatId !== chatId && session.turnId
    )
    if (activeSibling) {
      this.emit(chatId, {
        kind: 'error',
        message: 'Wait for the other running Codex turn before switching this session to Terminal.'
      })
      return false
    }
    if (target.turnId) {
      await this.request('turn/interrupt', {
        threadId: target.threadId,
        turnId: target.turnId
      }).catch(() => {})
      const deadline = Date.now() + 5000
      while (target.turnId && Date.now() < deadline)
        await new Promise((resolve) => setTimeout(resolve, 50))
      if (target.turnId) {
        this.emit(chatId, {
          kind: 'error',
          message: 'Codex is still stopping this turn. Try switching to Terminal again.'
        })
        return false
      }
    }
    const child = this.child
    if (child.exitCode != null) return true
    this.gracefulStop = true
    await new Promise<void>((resolve) => {
      child.once('exit', () => resolve())
      child.kill()
    })
    return true
  }

  end(chatId: string): void {
    const s = this.sessions.get(chatId)
    if (!s) return
    this.interrupt(chatId)
    void this.request('thread/unsubscribe', { threadId: s.threadId }).catch(() => {})
    this.sessions.delete(chatId)
    this.byThread.delete(s.threadId)
  }

  async deleteThread(threadId: string): Promise<void> {
    await this.connect()
    // Use the server holding the rollout writer; a separate CLI cannot acquire it.
    await this.request('thread/delete', { threadId })
    for (const session of this.sessions.values()) {
      if (session.threadId === threadId) this.sessions.delete(session.chatId)
    }
    this.byThread.delete(threadId)
    this.freshThreads.delete(threadId)
  }

  respond(chatId: string, requestId: string, decision: ChatPermissionDecision): void {
    const s = this.sessions.get(chatId)
    const p = s?.pending.get(requestId)
    if (!s || !p) return
    s.pending.delete(requestId)
    if (p.kind === 'guardian') {
      if (decision.behavior === 'allow') {
        void this.request('thread/approveGuardianDeniedAction', {
          threadId: s.threadId,
          event: p.params
        })
      }
    } else if (p.kind === 'elicitation') {
      const content = Object.fromEntries(
        (p.request.questions ?? []).map((q) => [q.id, decision.answers?.[q.question] ?? ''])
      )
      this.write({
        id: p.rpcId!,
        result: {
          action: decision.behavior === 'allow' ? 'accept' : 'decline',
          content: decision.behavior === 'allow' && p.params?.mode !== 'url' ? content : null,
          _meta: null
        }
      })
    } else if (p.kind === 'questions') {
      const answers = Object.fromEntries(
        (p.request.questions ?? []).map((q) => [
          q.id,
          {
            answers: String(decision.answers?.[q.question] ?? '')
              .split(',')
              .filter(Boolean)
          }
        ])
      )
      this.write({ id: p.rpcId!, result: { answers } })
    } else if (p.kind === 'permissions') {
      const requested = (p.params?.permissions ?? {}) as Json
      const permissions =
        decision.behavior === 'allow'
          ? Object.fromEntries(Object.entries(requested).filter(([, value]) => value != null))
          : {}
      this.write({ id: p.rpcId!, result: { permissions, scope: decision.scope ?? 'turn' } })
    } else {
      const nativeDecision =
        decision.approvalDecision ?? (decision.behavior === 'allow' ? 'accept' : 'decline')
      this.write({
        id: p.rpcId!,
        result: { decision: nativeDecision }
      })
    }
    this.status(s, s.pending.size ? 'blocked' : 'working')
  }

  outstanding(chatId: string): PermissionRequestEvent[] {
    return [...(this.sessions.get(chatId)?.pending.values() ?? [])].map((p) => p.request)
  }
}

export const codexChat = new CodexAppServer()
