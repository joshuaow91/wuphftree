import { execFile } from 'child_process'
import { readFileSync, statSync } from 'fs'
import { homedir } from 'os'
import { join } from 'path'
import { promisify } from 'util'
import type { ClaudeProject, ClaudeSession, CodexSubagent, SessionRef } from '@shared/types'
import { discoverRepos } from '../git/WorktreeService'
import type { AgentProvider } from './types'
import { scanJsonl, scanJsonlHeadAndTail } from './rolloutReader'
import { codexSource, listRollouts } from './rolloutDiscovery'
import { codexChat } from '../chat/CodexChatSession'

const pexec = promisify(execFile)
const DIR = join(homedir(), '.codex')
const SESSIONS = join(DIR, 'sessions')
const ARCHIVED_SESSIONS = join(DIR, 'archived_sessions')

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`
}

// NOTE: built to Codex's documented rollout format; validate against a real
// ~/.codex/sessions/**/rollout-*.jsonl once a teammate actually uses Codex.

interface CodexMeta {
  sessionId: string
  cwd: string
  title: string
  startedAt: string | null
  lastActivityAt: string | null
  messageCount: number
  note: string | null
  parentSessionId: string | null
  agentPath: string | null
  agentNickname: string | null
  completed: boolean
  archived: boolean
  ephemeral: boolean
}

const rolloutMetaCache = new Map<string, { mtimeMs: number; size: number; meta: CodexMeta }>()

async function mapWithConcurrency<T, R>(
  values: T[],
  concurrency: number,
  mapper: (value: T) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(values.length)
  let next = 0
  const workers = Array.from({ length: Math.min(concurrency, values.length) }, async () => {
    while (next < values.length) {
      const index = next++
      results[index] = await mapper(values[index])
    }
  })
  await Promise.all(workers)
  return results
}

function firstText(v: unknown): string | null {
  if (typeof v === 'string') return v
  if (Array.isArray(v)) {
    for (const part of v) {
      const t = (part as { text?: string })?.text
      if (typeof t === 'string' && t.trim()) return t
    }
  }
  return null
}

function isInjectedUserContext(text: string): boolean {
  const value = text.trimStart()
  return (
    value.startsWith('<recommended_plugins>') ||
    value.startsWith('# AGENTS.md instructions') ||
    value.startsWith('<environment_context>') ||
    value.startsWith('<skills_instructions>')
  )
}

async function parseRollout(file: string): Promise<CodexMeta | null> {
  let fileStat
  try {
    fileStat = statSync(file)
  } catch {
    return null
  }
  const cached = rolloutMetaCache.get(file)
  if (cached && cached.mtimeMs === fileStat.mtimeMs && cached.size === fileStat.size)
    return cached.meta

  let sessionId = ''
  let cwd = ''
  let startedAt: string | null = null
  let title = ''
  let messageCount = 0
  let note: string | null = null
  let sawRow = false
  let parentSessionId: string | null = null
  let agentPath: string | null = null
  let agentNickname: string | null = null
  let completed = false
  let ephemeral = false
  try {
    await scanJsonlHeadAndTail(file, (o) => {
      sawRow = true
      const payload = (o.payload as Record<string, unknown>) ?? o
      // Forked rollouts include inherited parent metadata later in the file.
      // Only the first row describes this rollout.
      if (o.type === 'session_meta' && !sessionId) {
        const source = codexSource(payload.source)
        parentSessionId = source.parentSessionId
        agentPath = source.agentPath
        agentNickname = source.agentNickname
        ephemeral = source.ephemeral
      }
      if (
        (o.type === 'event_msg' && payload.type === 'task_complete') ||
        o.type === 'task_complete'
      )
        completed = true
      if (!sessionId && typeof (payload.id ?? o.id) === 'string')
        sessionId = String(payload.id ?? o.id)
      if (!cwd && typeof payload.cwd === 'string') cwd = payload.cwd as string
      if (!startedAt && typeof (o.timestamp ?? payload.timestamp) === 'string')
        startedAt = String(o.timestamp ?? payload.timestamp)
      const role = payload.role ?? o.role
      if (o.type === 'response_item' && (role === 'user' || role === 'assistant')) {
        messageCount++
        const t = firstText(payload.content ?? o.content)
        if (!title && role === 'user' && t && !isInjectedUserContext(t))
          title = t.split('\n')[0].slice(0, 80)
        if (role === 'assistant' && t)
          note =
            t
              .split('\n')
              .find((line) => line.trim())
              ?.trim()
              .slice(0, 90) ?? null
      }
    })
  } catch {
    return null
  }
  if (!sawRow) return null
  if (!sessionId) {
    const m = file.match(/rollout-.*-([0-9a-f-]{36})\.jsonl$/i)
    sessionId = m ? m[1] : file
  }
  const meta = {
    sessionId,
    cwd,
    title: title || '(codex session)',
    startedAt,
    lastActivityAt: fileStat.mtimeMs ? new Date(fileStat.mtimeMs).toISOString() : startedAt,
    messageCount,
    note,
    parentSessionId,
    agentPath,
    agentNickname,
    completed,
    archived: file.startsWith(`${ARCHIVED_SESSIONS}/`),
    ephemeral
  }
  rolloutMetaCache.set(file, { mtimeMs: fileStat.mtimeMs, size: fileStat.size, meta })
  return meta
}

function findRolloutSync(sessionId: string): string | null {
  // synchronous best-effort lookup by id in filename or content
  const stack = [SESSIONS, ARCHIVED_SESSIONS]
  while (stack.length) {
    const dir = stack.pop()!
    let entries
    try {
      entries = require('fs').readdirSync(dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const e of entries) {
      const full = join(dir, e.name)
      if (e.isDirectory()) stack.push(full)
      else if (e.name.includes(sessionId)) return full
    }
  }
  return null
}

const sessionPlanCache = new Map<string, { mtimeMs: number; size: number; plan: string }>()

async function sessionPlanFromRollout(sessionId: string): Promise<string> {
  const file = findRolloutSync(sessionId)
  if (!file) return ''
  let stat
  try {
    stat = statSync(file)
  } catch {
    return ''
  }
  const cached = sessionPlanCache.get(file)
  if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) return cached.plan
  try {
    let latest = ''
    await scanJsonl(file, (row) => {
      const typedRow = row as {
        payload?: { role?: string; message?: string; content?: Array<{ text?: string }> }
      }
      const payload = typedRow.payload
      if (payload?.role && payload.role !== 'assistant') return
      const candidates = [
        typeof payload?.message === 'string' ? payload.message : '',
        ...(Array.isArray(payload?.content)
          ? payload.content.map((part) => (typeof part.text === 'string' ? part.text : ''))
          : [])
      ]
      for (const text of candidates) {
        if (!text.includes('<proposed_plan>')) continue
        const match = /<proposed_plan>\s*([\s\S]*?)\s*<\/proposed_plan>/.exec(text)
        if (match?.[1]) latest = match[1].trim()
      }
    })
    sessionPlanCache.set(file, { mtimeMs: stat.mtimeMs, size: stat.size, plan: latest })
    return latest
  } catch {
    return ''
  }
}

export const codexProvider: AgentProvider = {
  id: 'codex',
  label: 'Codex',
  cli: 'codex',
  watchPaths: () => [SESSIONS, ARCHIVED_SESSIONS],
  watchDepth: 4,

  async isInstalled() {
    try {
      const { stdout } = await pexec('codex', ['--version'])
      return { ok: true, version: stdout.split('\n')[0].trim() }
    } catch {
      return { ok: false, version: '' }
    }
  },

  async getProjects() {
    const files = await listRollouts([SESSIONS, ARCHIVED_SESSIONS])
    const metas = (await mapWithConcurrency(files, 8, parseRollout)).filter(
      (m): m is CodexMeta => m !== null
    )
    const visibleMetas = metas.filter((meta) => !meta.ephemeral)
    const byCwd = new Map<string, ClaudeSession[]>()
    const children = new Map<string, CodexSubagent[]>()
    for (const m of visibleMetas.filter((meta) => meta.parentSessionId)) {
      const pathName = m.agentPath?.split('/').filter(Boolean).pop() ?? m.title
      const name = pathName.replaceAll('_', ' ').replace(/\b\w/g, (letter) => letter.toUpperCase())
      const list = children.get(m.parentSessionId!) ?? []
      list.push({
        sessionId: m.sessionId,
        parentSessionId: m.parentSessionId!,
        name,
        nickname: m.agentNickname,
        cwd: m.cwd || '(unknown)',
        startedAt: m.startedAt,
        lastActivityAt: m.lastActivityAt,
        status: m.completed ? 'done' : 'working',
        note: m.note
      })
      children.set(m.parentSessionId!, list)
    }
    for (const m of visibleMetas.filter((meta) => !meta.parentSessionId)) {
      const cwd = m.cwd || '(unknown)'
      const list = byCwd.get(cwd) ?? []
      list.push({
        providerId: 'codex',
        sessionId: m.sessionId,
        title: m.title,
        cwd,
        gitBranch: null,
        startedAt: m.startedAt,
        lastActivityAt: m.lastActivityAt,
        live: null,
        permissionMode: null,
        messageCount: m.messageCount,
        // Stored rollouts do not provide a reliable live status. App Server does.
        busy: false,
        awaitingInput: false,
        archived: m.archived,
        note: m.note,
        subagents: (children.get(m.sessionId) ?? []).sort(
          (a, b) => Date.parse(b.lastActivityAt ?? '') - Date.parse(a.lastActivityAt ?? '')
        )
      })
      byCwd.set(cwd, list)
    }
    const projects: ClaudeProject[] = []
    for (const [path, sessions] of byCwd) {
      sessions.sort(
        (a, b) => Date.parse(b.lastActivityAt ?? '') - Date.parse(a.lastActivityAt ?? '')
      )
      projects.push({
        providerId: 'codex',
        slug: path,
        path,
        name: path.split('/').filter(Boolean).pop() ?? path,
        sessions
      })
    }
    projects.sort(
      (a, b) =>
        Date.parse(b.sessions[0]?.lastActivityAt ?? '') -
        Date.parse(a.sessions[0]?.lastActivityAt ?? '')
    )
    return projects
  },

  async deleteSession(_slug, sessionId) {
    await codexChat.deleteThread(sessionId)
  },

  async sessionTasks() {
    return [] // Codex plan/todo extraction pending real rollout data
  },

  async sessionPlan(sessionId) {
    return await sessionPlanFromRollout(sessionId)
  },

  async sessionPlanPath(sessionId) {
    return findRolloutSync(sessionId)
  },

  async sessionLinks(sessionId) {
    const file = findRolloutSync(sessionId)
    if (!file) return []
    const owners = new Set(
      (await discoverRepos()).map((r) => r.nameWithOwner?.split('/')[0]).filter(Boolean) as string[]
    )
    const refs = new Map<string, SessionRef>()
    const re = /github\.com\/([\w.-]+)\/([\w.-]+)\/(pull|issues)\/(\d+)/g
    try {
      await scanJsonl(file, (entry) => {
        if (entry.type !== 'event_msg') return
        const payload = (entry.payload ?? {}) as Record<string, unknown>
        if (payload.type !== 'user_message' || typeof payload.message !== 'string') return
        let match: RegExpExecArray | null
        re.lastIndex = 0
        while ((match = re.exec(payload.message))) {
          const [, owner, repo, kind, num] = match
          if (!owners.has(owner)) continue
          const isPr = kind === 'pull'
          const url = `https://github.com/${owner}/${repo}/${isPr ? 'pull' : 'issues'}/${num}`
          refs.set(url, {
            kind: isPr ? 'pr' : 'issue',
            repo: `${owner}/${repo}`,
            number: Number(num),
            url
          })
        }
      })
    } catch {
      return []
    }
    return [...refs.values()]
  },

  buildCommand({ resumeId, mapFile, prompt }) {
    let cmd = resumeId ? `codex resume ${resumeId}` : 'codex'
    if (mapFile) {
      try {
        const map = readFileSync(mapFile, 'utf8')
        cmd += ` -c ${shellQuote(`developer_instructions=${JSON.stringify(map)}`)}`
      } catch {
        // A missing generated map should not prevent Codex from starting.
      }
    }
    if (prompt) cmd += ` '${prompt.replace(/'/g, `'\\''`)}'`
    return cmd
  },

  async oneShot(prompt) {
    const { stdout } = await pexec('codex', ['exec', '--ephemeral', prompt], {
      timeout: 120000,
      maxBuffer: 1024 * 1024
    })
    return stdout
  },

  async registerMcp(scriptPath, controlUrl) {
    // Let Codex own config serialization and schema compatibility.
    try {
      if (await this.checkMcp()) return { ok: true, message: 'Already connected.' }
      await pexec('codex', [
        'mcp',
        'add',
        '--env',
        `CONTROL_URL=${controlUrl}`,
        'agent-browser',
        '--',
        'node',
        scriptPath
      ])
      return { ok: true, message: 'Added to ~/.codex/config.toml. Restart codex to load it.' }
    } catch (e) {
      return { ok: false, message: (e as Error).message }
    }
  },

  async checkMcp() {
    try {
      await pexec('codex', ['mcp', 'get', 'agent-browser'])
      return true
    } catch {
      return false
    }
  }
}
