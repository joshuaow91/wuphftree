import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { homedir } from 'os'
import { basename, join } from 'path'
import { execFile, execFileSync } from 'child_process'
import { randomUUID } from 'crypto'
import { promisify } from 'util'
import { ipcMain, Notification } from 'electron'
import { IPC } from '@shared/ipc'
import type {
  AgentProviderId,
  ScheduledTask,
  ScheduledTaskInput,
  ScheduledRun
} from '@shared/types'

const pexec = promisify(execFile)
const WUPHFtree_ROOT = join(homedir(), '.wuphftree', 'schedules')
const RESULTS_ROOT = join(homedir(), '.wuphftree', 'schedule-results')
let running = new Set<string>()
let schedulerStarted = false

function tomlString(source: string, key: string): string | undefined {
  const match = source.match(new RegExp(`^${key}\\s*=\\s*"((?:\\\\.|[^"\\\\])*)"`, 'm'))
  if (!match) return undefined
  try {
    return JSON.parse(`"${match[1]}"`) as string
  } catch {
    return match[1]
  }
}

function tomlNumber(source: string, key: string): number | undefined {
  const value = source.match(new RegExp(`^${key}\\s*=\\s*(\\d+)`, 'm'))?.[1]
  return value ? Number(value) : undefined
}

const DAY: Record<string, string> = {
  MO: 'Mon',
  TU: 'Tue',
  WE: 'Wed',
  TH: 'Thu',
  FR: 'Fri',
  SA: 'Sat',
  SU: 'Sun'
}

function clock(hour: number, minute: number): string {
  const suffix = hour >= 12 ? 'PM' : 'AM'
  const h = hour % 12 || 12
  return `${h}:${String(minute).padStart(2, '0')} ${suffix}`
}

function describeSchedule(value: string): string {
  if (!value.startsWith('RRULE:')) return value || 'Schedule unavailable'
  const fields = Object.fromEntries(
    value
      .slice(6)
      .split(';')
      .map((part) => part.split('=', 2))
  )
  const at = clock(Number(fields.BYHOUR || 0), Number(fields.BYMINUTE || 0))
  if (fields.FREQ === 'DAILY') return `Daily at ${at}`
  if (fields.FREQ === 'WEEKLY') {
    const days = String(fields.BYDAY || '')
      .split(',')
      .filter(Boolean)
      .map((day) => DAY[day] || day)
    const weekdays = days.join(',') === 'Mon,Tue,Wed,Thu,Fri'
    return `${weekdays ? 'Weekdays' : days.join(', ') || 'Weekly'} at ${at}`
  }
  if (fields.FREQ === 'MONTHLY') return `Monthly at ${at}`
  return value
}

function codexTasks(): ScheduledTask[] {
  const root = join(homedir(), '.codex', 'automations')
  if (!existsSync(root)) return []
  const metadata = codexDatabaseMetadata()
  return readdirSync(root, { withFileTypes: true }).flatMap((entry) => {
    if (!entry.isDirectory()) return []
    const path = join(root, entry.name, 'automation.toml')
    if (!existsSync(path)) return []
    try {
      const text = readFileSync(path, 'utf8')
      const schedule = tomlString(text, 'rrule') || tomlString(text, 'cron') || ''
      const id = tomlString(text, 'id') || entry.name
      const meta = metadata.get(id)
      return [
        {
          id,
          providerId: 'codex' as AgentProviderId,
          name: tomlString(text, 'name') || entry.name,
          prompt: tomlString(text, 'prompt') || '',
          status: tomlString(text, 'status') === 'PAUSED' ? 'paused' : 'active',
          schedule,
          cadence: describeSchedule(schedule),
          cwd: text.match(/^cwds\s*=\s*\[\s*"([^"]+)"/m)?.[1],
          source: 'codex' as const,
          updatedAt: tomlNumber(text, 'updated_at'),
          nextRunAt: meta?.nextRunAt,
          lastRunAt: meta?.lastRunAt,
          model: tomlString(text, 'model'),
          reasoningEffort: tomlString(text, 'reasoning_effort'),
          runs: [...readSidecarRuns('codex', id), ...(meta?.runs || [])]
        }
      ]
    } catch {
      return []
    }
  })
}

interface CodexAutomationMetadata {
  nextRunAt?: number
  lastRunAt?: number
  runs: ScheduledTask['runs']
}

function codexDatabaseMetadata(): Map<string, CodexAutomationMetadata> {
  const db = join(homedir(), '.codex', 'sqlite', 'codex-dev.db')
  const result = new Map<string, CodexAutomationMetadata>()
  if (!existsSync(db)) return result
  try {
    const automations = JSON.parse(
      execFileSync(
        'sqlite3',
        ['-json', db, 'select id, next_run_at, last_run_at from automations'],
        { encoding: 'utf8', timeout: 2_000 }
      ) || '[]'
    ) as Array<{ id: string; next_run_at?: number; last_run_at?: number }>
    for (const item of automations) {
      result.set(item.id, {
        nextRunAt: item.next_run_at,
        lastRunAt: item.last_run_at,
        runs: []
      })
    }
    const runs = JSON.parse(
      execFileSync(
        'sqlite3',
        [
          '-json',
          db,
          `select thread_id, automation_id, status, read_at, coalesce(inbox_title, thread_title, '') as title, coalesce(inbox_summary, '') as summary, created_at from automation_runs order by created_at desc limit 200`
        ],
        { encoding: 'utf8', timeout: 2_000 }
      ) || '[]'
    ) as Array<{
      thread_id: string
      automation_id: string
      status: string
      read_at?: number
      title: string
      summary: string
      created_at: number
    }>
    for (const run of runs) {
      const meta = result.get(run.automation_id) || { runs: [] }
      meta.runs.push({
        id: run.thread_id,
        threadId: run.thread_id,
        status: run.status,
        readAt: run.read_at,
        title: run.title || 'Scheduled run',
        summary: run.summary,
        createdAt: run.created_at
      })
      result.set(run.automation_id, meta)
    }
  } catch {
    // Older Codex builds may not have the automation tables yet. Definitions from
    // automation.toml still render; results appear automatically after migration.
  }
  return result
}

function normalizeJsonTask(
  value: Record<string, unknown>,
  fallbackId: string,
  source: 'claude' | 'wuphftree'
): ScheduledTask | null {
  const providerId = value.providerId === 'codex' ? 'codex' : 'claude'
  const name = String(value.name || value.title || '')
  if (!name) return null
  const schedule = String(value.rrule || value.cron || value.schedule || '')
  return {
    id: String(value.id || fallbackId),
    providerId,
    name,
    prompt: String(value.prompt || value.message || value.instruction || ''),
    status: value.status === 'paused' || value.enabled === false ? 'paused' : 'active',
    schedule,
    cadence: String(value.cadence || describeSchedule(schedule)),
    cwd: typeof value.cwd === 'string' ? value.cwd : undefined,
    source,
    updatedAt: typeof value.updatedAt === 'number' ? value.updatedAt : undefined,
    nextRunAt: typeof value.nextRunAt === 'number' ? value.nextRunAt : undefined,
    lastRunAt: typeof value.lastRunAt === 'number' ? value.lastRunAt : undefined,
    model: typeof value.model === 'string' ? value.model : undefined,
    reasoningEffort: typeof value.reasoningEffort === 'string' ? value.reasoningEffort : undefined,
    notifications:
      value.notifications === 'failures' || value.notifications === 'none'
        ? value.notifications
        : 'all',
    targetSessionId: typeof value.targetSessionId === 'string' ? value.targetSessionId : undefined,
    runs: Array.isArray(value.runs)
      ? value.runs.flatMap((run, index) => {
          if (!run || typeof run !== 'object') return []
          const item = run as Record<string, unknown>
          return [
            {
              id: String(item.id || `${fallbackId}-run-${index}`),
              status: String(item.status || 'completed'),
              title: String(item.title || 'Scheduled run'),
              summary: String(item.summary || ''),
              threadId: typeof item.threadId === 'string' ? item.threadId : undefined,
              createdAt: Number(item.createdAt || 0),
              readAt: typeof item.readAt === 'number' ? item.readAt : undefined
            }
          ]
        })
      : []
  }
}

/** Claude Code has no Codex-style native automation directory today. We still
 * discover durable Claude schedules created by WUPHFtree or a future Claude install,
 * without treating transcript references or project source as scheduled work. */
function jsonTasksIn(directory: string, source: 'claude' | 'wuphftree'): ScheduledTask[] {
  if (!existsSync(directory)) return []
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    if (!entry.isFile() || !entry.name.endsWith('.json')) return []
    try {
      const parsed = JSON.parse(readFileSync(join(directory, entry.name), 'utf8')) as unknown
      const values = Array.isArray(parsed) ? parsed : [parsed]
      return values.flatMap((value, index) => {
        if (!value || typeof value !== 'object') return []
        const task = normalizeJsonTask(
          value as Record<string, unknown>,
          `${basename(entry.name, '.json')}-${index}`,
          source
        )
        return task ? [task] : []
      })
    } catch {
      return []
    }
  })
}

function listScheduledTasks(): ScheduledTask[] {
  const home = homedir()
  const tasks = [
    ...codexTasks(),
    ...jsonTasksIn(join(home, '.claude', 'schedules'), 'claude'),
    ...jsonTasksIn(join(home, '.claude', 'automations'), 'claude'),
    ...jsonTasksIn(join(home, '.wuphftree', 'schedules'), 'wuphftree')
  ]
  const seen = new Set<string>()
  return tasks
    .filter((task) => {
      const key = `${task.providerId}:${task.id}`
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
    .map((task) => ({ ...task, running: running.has(`${task.providerId}:${task.id}`) }))
    .sort(
      (a, b) =>
        Number(b.status === 'active') - Number(a.status === 'active') ||
        a.name.localeCompare(b.name)
    )
}

function wuphftreePath(id: string): string {
  return join(WUPHFtree_ROOT, `${id}.json`)
}

function resultsPath(providerId: AgentProviderId, id: string): string {
  return join(RESULTS_ROOT, `${providerId}-${id}.json`)
}

function readSidecarRuns(providerId: AgentProviderId, id: string): ScheduledRun[] {
  try {
    const value = JSON.parse(readFileSync(resultsPath(providerId, id), 'utf8'))
    return Array.isArray(value) ? (value as ScheduledRun[]) : []
  } catch {
    return []
  }
}

function appendSidecarRun(providerId: AgentProviderId, id: string, run: ScheduledRun): void {
  mkdirSync(RESULTS_ROOT, { recursive: true })
  writeFileSync(
    resultsPath(providerId, id),
    `${JSON.stringify([run, ...readSidecarRuns(providerId, id)].slice(0, 50), null, 2)}\n`,
    'utf8'
  )
}

function readWuphftreeTask(id: string): ScheduledTask | null {
  try {
    const value = JSON.parse(readFileSync(wuphftreePath(id), 'utf8')) as Record<string, unknown>
    return normalizeJsonTask(value, id, 'wuphftree')
  } catch {
    return null
  }
}

function writeWuphftreeTask(task: ScheduledTask): void {
  mkdirSync(WUPHFtree_ROOT, { recursive: true })
  writeFileSync(wuphftreePath(task.id), `${JSON.stringify(task, null, 2)}\n`, 'utf8')
}

function nextOccurrence(rrule: string, after = Date.now()): number {
  const fields = Object.fromEntries(
    rrule
      .replace(/^RRULE:/, '')
      .split(';')
      .map((part) => part.split('=', 2))
  )
  const hour = Number(fields.BYHOUR || 9)
  const minute = Number(fields.BYMINUTE || 0)
  const allowed = String(fields.BYDAY || '')
    .split(',')
    .filter(Boolean)
  const dayCode = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA']
  for (let offset = 0; offset <= 370; offset++) {
    const date = new Date(after)
    date.setDate(date.getDate() + offset)
    date.setHours(hour, minute, 0, 0)
    if (date.getTime() <= after) continue
    if (fields.FREQ === 'WEEKLY' && allowed.length && !allowed.includes(dayCode[date.getDay()]))
      continue
    return date.getTime()
  }
  return after + 24 * 60 * 60 * 1000
}

function createTask(input: ScheduledTaskInput): ScheduledTask {
  const now = Date.now()
  const id = `${input.providerId}-${randomUUID()}`
  const task: ScheduledTask = {
    id,
    providerId: input.providerId,
    name: input.name.trim(),
    prompt: input.prompt.trim(),
    status: 'active',
    schedule: input.rrule,
    cadence: describeSchedule(input.rrule),
    cwd: input.cwd,
    source: 'wuphftree',
    updatedAt: now,
    nextRunAt: nextOccurrence(input.rrule, now),
    model: input.model,
    reasoningEffort: input.reasoningEffort,
    notifications: input.notifications || 'all',
    targetSessionId: input.targetSessionId,
    runs: []
  }
  writeWuphftreeTask(task)
  return task
}

function editNativeCodexStatus(id: string, status: 'active' | 'paused'): void {
  const path = join(homedir(), '.codex', 'automations', id, 'automation.toml')
  if (!existsSync(path)) throw new Error('Codex automation not found.')
  const current = readFileSync(path, 'utf8')
  const value = status === 'active' ? 'ACTIVE' : 'PAUSED'
  writeFileSync(path, current.replace(/^status\s*=\s*"[^"]*"/m, `status = "${value}"`), 'utf8')
}

function setTaskStatus(providerId: AgentProviderId, id: string, status: 'active' | 'paused'): void {
  const local = readWuphftreeTask(id)
  if (local) {
    writeWuphftreeTask({
      ...local,
      status,
      updatedAt: Date.now(),
      nextRunAt: status === 'active' ? nextOccurrence(local.schedule) : local.nextRunAt
    })
    return
  }
  if (providerId === 'codex') editNativeCodexStatus(id, status)
}

function deleteTask(providerId: AgentProviderId, id: string): void {
  if (existsSync(resultsPath(providerId, id))) rmSync(resultsPath(providerId, id))
  if (existsSync(wuphftreePath(id))) {
    rmSync(wuphftreePath(id))
    return
  }
  if (providerId === 'codex') {
    const target = join(homedir(), '.codex', 'automations', id)
    if (existsSync(target)) rmSync(target, { recursive: true })
  }
}

function notifyResult(task: ScheduledTask, ok: boolean): void {
  const notifications = task.notifications || 'all'
  if (notifications === 'none' || (notifications === 'failures' && ok)) return
  if (Notification.isSupported())
    new Notification({
      title: `${task.name} ${ok ? 'finished' : 'failed'}`,
      body: `${task.providerId === 'codex' ? 'Codex' : 'Claude'} scheduled task`
    }).show()
}

async function runTask(providerId: AgentProviderId, id: string): Promise<void> {
  const task = listScheduledTasks().find((item) => item.providerId === providerId && item.id === id)
  if (!task) throw new Error('Scheduled task not found.')
  const key = `${providerId}:${id}`
  if (running.has(key)) return
  running.add(key)
  const started = Date.now()
  let output = ''
  let threadId: string | undefined
  let status = 'completed'
  try {
    const args =
      providerId === 'claude'
        ? [
            '-p',
            '--output-format',
            'json',
            ...(task.model ? ['--model', task.model] : []),
            task.prompt
          ]
        : [
            'exec',
            '--json',
            ...(task.model ? ['-m', task.model] : []),
            ...(task.reasoningEffort
              ? ['-c', `model_reasoning_effort="${task.reasoningEffort}"`]
              : []),
            task.prompt
          ]
    const result = await pexec(providerId, args, {
      cwd: task.cwd?.replace(/^~/, homedir()) || homedir(),
      timeout: 30 * 60_000,
      maxBuffer: 8 * 1024 * 1024
    })
    const raw = String(result.stdout || '').trim()
    if (providerId === 'claude') {
      try {
        const parsed = JSON.parse(raw) as {
          result?: string
          session_id?: string
          is_error?: boolean
        }
        output = parsed.result || raw
        threadId = parsed.session_id
        if (parsed.is_error) status = 'failed'
      } catch {
        output = raw
      }
    } else {
      const messages: string[] = []
      for (const line of raw.split('\n')) {
        try {
          const event = JSON.parse(line) as {
            type?: string
            thread_id?: string
            item?: { type?: string; text?: string }
          }
          if (event.type === 'thread.started') threadId = event.thread_id
          if (
            event.type === 'item.completed' &&
            event.item?.type === 'agent_message' &&
            event.item.text
          )
            messages.push(event.item.text)
        } catch {
          /* keep the raw output fallback */
        }
      }
      output = messages.join('\n\n') || raw
    }
  } catch (error) {
    status = 'failed'
    const failure = error as Error & { stdout?: string; stderr?: string }
    output = `${failure.stdout || ''}\n${failure.stderr || ''}`.trim() || failure.message
  } finally {
    running.delete(key)
  }
  const run: ScheduledRun = {
    id: randomUUID(),
    status,
    title: status === 'completed' ? `${task.name} completed` : `${task.name} failed`,
    summary: output.slice(0, 12_000),
    threadId,
    createdAt: started
  }
  const local = readWuphftreeTask(id)
  if (local)
    writeWuphftreeTask({
      ...local,
      lastRunAt: started,
      nextRunAt: nextOccurrence(local.schedule, started),
      updatedAt: Date.now(),
      runs: [run, ...local.runs].slice(0, 50)
    })
  else appendSidecarRun(providerId, id, run)
  notifyResult(task, status === 'completed')
}

/** A manual run is intentionally detached from IPC. The renderer needs an
 * immediate acknowledgement so it can show progress while the provider turn
 * continues, instead of leaving the menu action apparently unresponsive. */
function startTask(providerId: AgentProviderId, id: string): void {
  const task = listScheduledTasks().find((item) => item.providerId === providerId && item.id === id)
  if (!task) throw new Error('Scheduled task not found.')
  if (running.has(`${providerId}:${id}`)) return
  void runTask(providerId, id)
}

async function tick(): Promise<void> {
  for (const task of jsonTasksIn(WUPHFtree_ROOT, 'wuphftree')) {
    if (task.status === 'active' && task.nextRunAt && task.nextRunAt <= Date.now())
      void runTask(task.providerId, task.id)
  }
}

function startScheduler(): void {
  if (schedulerStarted) return
  schedulerStarted = true
  setTimeout(() => void tick(), 5_000)
  setInterval(() => void tick(), 30_000)
}

export function registerScheduledIpc(): void {
  ipcMain.handle(IPC.scheduled.list, () => listScheduledTasks())
  ipcMain.handle(IPC.scheduled.create, (_event, input: ScheduledTaskInput) => createTask(input))
  ipcMain.handle(
    IPC.scheduled.setStatus,
    (_event, providerId: AgentProviderId, id: string, status: 'active' | 'paused') =>
      setTaskStatus(providerId, id, status)
  )
  ipcMain.handle(IPC.scheduled.runNow, (_event, providerId: AgentProviderId, id: string) =>
    startTask(providerId, id)
  )
  ipcMain.handle(IPC.scheduled.delete, (_event, providerId: AgentProviderId, id: string) =>
    deleteTask(providerId, id)
  )
  startScheduler()
}
