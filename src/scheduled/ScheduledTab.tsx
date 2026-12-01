import { useEffect, useMemo, useState } from 'react'
import type {
  AgentModelOption,
  ClaudeSession,
  Repo,
  ScheduledTask,
  ScheduledTaskInput
} from '@shared/types'
import { AgentLogo } from '../app/BrandLogos'
import { Icon } from '../components/Icon'
import { Dropdown } from '../components/Dropdown'
import { ContextMenu, type ContextMenuItem } from '../components/ContextMenu'
import { ProviderSelector } from '../components/ProviderSelector'
import { workspaceBus } from '../lib/workspaceBus'
import { settingsStore } from '../lib/settingsStore'

type Filter = 'all' | 'active' | 'paused'
type Repeat = 'daily' | 'weekdays' | 'weekly'

function when(value?: number): string {
  if (!value) return 'Not run yet'
  return new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit'
  }).format(new Date(value))
}

function relativeNext(value?: number): string {
  if (!value) return ''
  const minutes = Math.max(0, Math.round((value - Date.now()) / 60_000))
  if (minutes < 60) return `Next run in ${minutes}m`
  const hours = Math.round(minutes / 60)
  return hours < 48 ? `Next run in ${hours} hours` : `Next run in ${Math.round(hours / 24)} days`
}

function toRrule(repeat: Repeat, time: string, weeklyDay: string): string {
  const [hour, minute] = time.split(':').map(Number)
  const days = repeat === 'weekdays' ? 'MO,TU,WE,TH,FR' : repeat === 'weekly' ? weeklyDay : ''
  return `RRULE:FREQ=${repeat === 'daily' ? 'DAILY' : 'WEEKLY'};BYHOUR=${hour};BYMINUTE=${minute}${days ? `;BYDAY=${days}` : ''}`
}

function CreateInspector({
  initialProvider,
  onClose,
  onCreated
}: {
  initialProvider: 'claude' | 'codex'
  onClose: () => void
  onCreated: (task: ScheduledTask) => void
}): JSX.Element {
  const [providerId, setProvider] = useState<'claude' | 'codex'>(initialProvider)
  const [name, setName] = useState('')
  const [prompt, setPrompt] = useState('')
  const [repeat, setRepeat] = useState<Repeat>('weekdays')
  const [time, setTime] = useState('09:00')
  const [weeklyDay, setWeeklyDay] = useState('MO')
  const [cwd, setCwd] = useState('')
  const [model, setModel] = useState('')
  const [effort, setEffort] = useState('medium')
  const [notifications, setNotifications] = useState<'all' | 'failures' | 'none'>('all')
  const [repos, setRepos] = useState<Repo[]>([])
  const [models, setModels] = useState<AgentModelOption[]>([])
  const [sessions, setSessions] = useState<ClaudeSession[]>([])
  const [targetSessionId, setTargetSessionId] = useState('')
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    void window.api.worktree.listRepos().then(setRepos)
  }, [])
  useEffect(() => {
    void window.api.claude
      .getProjects()
      .then((projects) => setSessions(projects.flatMap((project) => project.sessions)))
  }, [])
  useEffect(() => {
    setModel('')
    setTargetSessionId('')
    void window.api.chat.models(providerId).then((items) => {
      setModels(items)
      setModel(items.find((item) => item.isDefault)?.value || items[0]?.value || '')
    })
  }, [providerId])

  const save = async (): Promise<void> => {
    if (!name.trim() || !prompt.trim()) return
    setSaving(true)
    try {
      const input: ScheduledTaskInput = {
        providerId,
        name,
        prompt,
        rrule: toRrule(repeat, time, weeklyDay),
        cwd: cwd || undefined,
        model: model || undefined,
        reasoningEffort: providerId === 'codex' ? effort : undefined,
        notifications,
        targetSessionId
      }
      const task = await window.api.scheduled.create(input)
      const currentSettings = settingsStore.get()
      await settingsStore.update({
        scheduledSessionIds: [
          ...new Set([...(currentSettings?.scheduledSessionIds ?? []), targetSessionId])
        ]
      })
      onCreated(task)
    } finally {
      setSaving(false)
    }
  }

  return (
    <aside className="scheduled-detail scheduled-create">
      <div className="scheduled-detail-topline">
        <strong>New scheduled task</strong>
        <button onClick={onClose} title="Close">
          <Icon name="close" size={16} />
        </button>
      </div>
      <div className="scheduled-provider-picker">
        <ProviderSelector value={providerId} onChange={setProvider} />
      </div>
      <label className="scheduled-field">
        <span>Name</span>
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Daily brief"
          autoFocus
        />
      </label>
      <label className="scheduled-field">
        <span>Instructions</span>
        <textarea
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          placeholder="Describe what the agent should do…"
          rows={5}
        />
      </label>
      <section className="scheduled-card">
        <h3>Details</h3>
        <div className="scheduled-form-card">
          <label>
            <span>Project</span>
            <Dropdown
              value={cwd}
              options={[
                { value: '', label: 'None' },
                ...repos.map((repo) => ({ value: repo.path, label: repo.name }))
              ]}
              onChange={setCwd}
              align="right"
              minWidth={190}
            />
          </label>
          <label>
            <span>Results chat</span>
            <Dropdown
              value={targetSessionId}
              options={sessions
                .filter((session) => session.providerId === providerId)
                .map((session) => ({
                  value: session.sessionId,
                  label: session.title || 'Untitled chat',
                  sublabel: session.gitBranch || undefined
                }))}
              onChange={setTargetSessionId}
              align="right"
              minWidth={230}
              placeholder="Choose a chat"
              searchable
            />
          </label>
          <label>
            <span>Model</span>
            <Dropdown
              value={model}
              options={models.map((item) => ({ value: item.value, label: item.label }))}
              onChange={setModel}
              align="right"
              minWidth={190}
            />
          </label>
          {providerId === 'codex' && (
            <label>
              <span>Reasoning</span>
              <Dropdown
                value={effort}
                options={[
                  { value: 'low', label: 'Light' },
                  { value: 'medium', label: 'Medium' },
                  { value: 'high', label: 'High' },
                  { value: 'xhigh', label: 'Extra high' }
                ]}
                onChange={setEffort}
                align="right"
              />
            </label>
          )}
        </div>
      </section>
      <section className="scheduled-card">
        <h3>Frequency</h3>
        <div className="scheduled-form-card">
          <label>
            <span>Repeat</span>
            <Dropdown
              value={repeat}
              options={[
                { value: 'daily', label: 'Daily' },
                { value: 'weekdays', label: 'Weekdays' },
                { value: 'weekly', label: 'Weekly' }
              ]}
              onChange={(value) => setRepeat(value as Repeat)}
              align="right"
            />
          </label>
          {repeat === 'weekly' && (
            <label>
              <span>On</span>
              <Dropdown
                value={weeklyDay}
                options={[
                  ['MO', 'Monday'],
                  ['TU', 'Tuesday'],
                  ['WE', 'Wednesday'],
                  ['TH', 'Thursday'],
                  ['FR', 'Friday'],
                  ['SA', 'Saturday'],
                  ['SU', 'Sunday']
                ].map(([value, label]) => ({ value, label }))}
                onChange={setWeeklyDay}
                align="right"
              />
            </label>
          )}
          <label>
            <span>At</span>
            <input type="time" value={time} onChange={(e) => setTime(e.target.value)} />
          </label>
          <label>
            <span>Notifications</span>
            <Dropdown
              value={notifications}
              options={[
                { value: 'all', label: 'All runs' },
                { value: 'failures', label: 'Failures only' },
                { value: 'none', label: 'None' }
              ]}
              onChange={(value) => setNotifications(value as typeof notifications)}
              align="right"
            />
          </label>
        </div>
      </section>
      <div className="scheduled-create-actions">
        <button onClick={onClose}>Cancel</button>
        <button
          className="primary"
          disabled={!name.trim() || !prompt.trim() || !targetSessionId || saving}
          onClick={() => void save()}
        >
          {saving ? 'Creating…' : 'Create task'}
        </button>
      </div>
    </aside>
  )
}

export function ScheduledTab(): JSX.Element {
  const [tasks, setTasks] = useState<ScheduledTask[]>([])
  const [knownSessions, setKnownSessions] = useState<ClaudeSession[]>([])
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [filter, setFilter] = useState<Filter>('all')
  const [query, setQuery] = useState('')
  const [loading, setLoading] = useState(true)
  const [creating, setCreating] = useState(false)
  const [createProvider, setCreateProvider] = useState<'claude' | 'codex'>('codex')
  const [createMenu, setCreateMenu] = useState<{ x: number; y: number; upY: number } | null>(null)
  const [menu, setMenu] = useState<{
    task: ScheduledTask
    x: number
    y: number
    upY: number
  } | null>(null)
  const [runError, setRunError] = useState('')
  const reload = (showLoading = false): void => {
    if (showLoading) setLoading(true)
    void window.api.scheduled
      .list()
      .then((next) => {
        setTasks(next)
        setSelectedId((current) =>
          current && next.some((task) => task.id === current) ? current : next[0]?.id || null
        )
      })
      .finally(() => {
        if (showLoading) setLoading(false)
      })
  }
  useEffect(() => {
    reload(true)
  }, [])
  useEffect(() => {
    void window.api.claude
      .getProjects()
      .then((projects) => setKnownSessions(projects.flatMap((project) => project.sessions)))
  }, [])
  useEffect(() => {
    const timer = window.setInterval(
      () => reload(false),
      tasks.some((task) => task.running) ? 2_000 : 30_000
    )
    return () => window.clearInterval(timer)
  }, [tasks.some((task) => task.running)])
  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase()
    return tasks.filter(
      (task) =>
        (filter === 'all' || task.status === filter) &&
        (!needle || `${task.name} ${task.prompt} ${task.providerId}`.toLowerCase().includes(needle))
    )
  }, [filter, query, tasks])
  const selected = tasks.find((task) => task.id === selectedId) || null
  const selectedTarget = selected?.targetSessionId
    ? knownSessions.find((session) => session.sessionId === selected.targetSessionId)
    : undefined
  const act = async (task: ScheduledTask, action: 'run' | 'status' | 'delete'): Promise<void> => {
    setMenu(null)
    setRunError('')
    try {
      if (action === 'run') {
        setTasks((current) =>
          current.map((item) =>
            item.id === task.id && item.providerId === task.providerId
              ? { ...item, running: true }
              : item
          )
        )
        await window.api.scheduled.runNow(task.providerId, task.id)
      }
      if (action === 'status')
        await window.api.scheduled.setStatus(
          task.providerId,
          task.id,
          task.status === 'active' ? 'paused' : 'active'
        )
      if (action === 'delete') await window.api.scheduled.delete(task.providerId, task.id)
      reload()
    } catch (error) {
      setTasks((current) =>
        current.map((item) =>
          item.id === task.id && item.providerId === task.providerId
            ? { ...item, running: false }
            : item
        )
      )
      setRunError(error instanceof Error ? error.message : String(error))
    }
  }

  return (
    <div className={`scheduled-page${selected || creating ? ' has-detail' : ''}`}>
      <main className="scheduled-main">
        <div className="scheduled-toolbar">
          <div className="scheduled-filters" role="tablist">
            {(['all', 'active', 'paused'] as const).map((value) => (
              <button
                key={value}
                className={filter === value ? 'active' : ''}
                onClick={() => setFilter(value)}
              >
                {value[0].toUpperCase() + value.slice(1)}
              </button>
            ))}
          </div>
          <button
            className="scheduled-create-button"
            onClick={(event) => {
              const rect = event.currentTarget.getBoundingClientRect()
              setCreateMenu({ x: rect.right, y: rect.bottom + 4, upY: rect.top - 4 })
            }}
          >
            Create <Icon name="caret" size={14} />
          </button>
        </div>
        <label className="scheduled-search">
          <Icon name="search" size={16} />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search scheduled tasks"
          />
        </label>
        {runError && (
          <div className="scheduled-run-error" role="alert">
            <Icon name="warning" size={15} />
            <span>{runError}</span>
          </div>
        )}
        <section className="scheduled-list" aria-live="polite">
          {loading && <div className="scheduled-empty">Loading schedules…</div>}
          {!loading && !visible.length && (
            <div className="scheduled-empty">
              <Icon name="scheduled" size={22} />
              <strong>No scheduled tasks</strong>
              <span>Create recurring work for Claude or Codex.</span>
            </div>
          )}
          {visible.map((task) => (
            <div
              key={`${task.providerId}:${task.id}`}
              className={`scheduled-row${selected?.id === task.id ? ' selected' : ''}${task.running ? ' running' : ''}`}
              onClick={() => {
                setCreating(false)
                setSelectedId(task.id)
              }}
            >
              <span className="scheduled-provider">
                <AgentLogo providerId={task.providerId} size={17} />
              </span>
              <span className="scheduled-row-copy">
                <strong>{task.name}</strong>
                <span>
                  {task.running
                    ? 'Running now…'
                    : `${task.cadence}${relativeNext(task.nextRunAt) ? ` · ${relativeNext(task.nextRunAt)}` : ''}`}
                </span>
              </span>
              <button
                className="scheduled-more"
                onClick={(e) => {
                  e.stopPropagation()
                  const rect = e.currentTarget.getBoundingClientRect()
                  setMenu({ task, x: rect.right, y: rect.bottom + 4, upY: rect.top - 4 })
                }}
                title="Task actions"
              >
                <Icon name="more" size={17} />
              </button>
            </div>
          ))}
        </section>
        <section className="scheduled-suggestions">
          <h2>Suggestions</h2>
          <button onClick={() => setCreating(true)}>
            <Icon name="notebook" size={17} />
            <span>
              <strong>Weekly review</strong>
              <small>Turn recent work into a concise Friday status update</small>
            </span>
          </button>
          <button onClick={() => setCreating(true)}>
            <Icon name="search" size={17} />
            <span>
              <strong>Follow-up monitor</strong>
              <small>Review recent activity and flag anything needing attention</small>
            </span>
          </button>
        </section>
      </main>
      {creating && (
        <CreateInspector
          initialProvider={createProvider}
          onClose={() => setCreating(false)}
          onCreated={(task) => {
            setCreating(false)
            reload()
            setSelectedId(task.id)
          }}
        />
      )}
      {!creating && selected && (
        <aside className="scheduled-detail">
          <div className="scheduled-detail-topline">
            <span className={`scheduled-state ${selected.status}`}>{selected.status}</span>
            <div>
              <button
                title={selected.status === 'active' ? 'Pause' : 'Resume'}
                onClick={() => void act(selected, 'status')}
              >
                <Icon name={selected.status === 'active' ? 'circleSlash' : 'play'} size={15} />
              </button>
              <button onClick={() => setSelectedId(null)} title="Close details">
                <Icon name="close" size={16} />
              </button>
            </div>
          </div>
          <div className="scheduled-detail-title">
            <AgentLogo providerId={selected.providerId} size={18} />
            <div>
              <h2>{selected.name}</h2>
              <span>{selected.providerId === 'codex' ? 'Codex' : 'Claude'}</span>
            </div>
          </div>
          <div className="scheduled-prompt">{selected.prompt || 'No prompt saved.'}</div>
          <section className="scheduled-card">
            <h3>Details</h3>
            <dl>
              <div>
                <dt>Results chat</dt>
                <dd>
                  {selectedTarget?.title ||
                    (selected.targetSessionId ? 'Linked chat' : 'Not linked')}
                </dd>
              </div>
              <div>
                <dt>Project</dt>
                <dd>{selected.cwd || 'None'}</dd>
              </div>
              {selected.model && (
                <div>
                  <dt>Model</dt>
                  <dd>{selected.model}</dd>
                </div>
              )}
              {selected.reasoningEffort && (
                <div>
                  <dt>Reasoning</dt>
                  <dd>{selected.reasoningEffort}</dd>
                </div>
              )}
            </dl>
          </section>
          <section className="scheduled-card">
            <h3>Frequency</h3>
            <dl>
              <div>
                <dt>Repeat</dt>
                <dd>{selected.cadence.split(' at ')[0]}</dd>
              </div>
              <div>
                <dt>At</dt>
                <dd>{selected.cadence.split(' at ')[1] || selected.cadence}</dd>
              </div>
              <div>
                <dt>Next run</dt>
                <dd>{selected.nextRunAt ? when(selected.nextRunAt) : 'Provider managed'}</dd>
              </div>
            </dl>
          </section>
          <section className="scheduled-runs">
            <h3>
              Recent runs <span>{selected.runs.length}</span>
            </h3>
            {!selected.runs.length && <p>No results yet. Completed runs will appear here.</p>}
            {selected.runs.map((run) => (
              <article key={run.id}>
                <div>
                  <strong>{run.title}</strong>
                  <time>{when(run.createdAt)}</time>
                </div>
                {run.summary && <p>{run.summary}</p>}
                <span>{run.status}</span>
              </article>
            ))}
          </section>
        </aside>
      )}
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          upY={menu.upY}
          onClose={() => setMenu(null)}
          items={
            [
              {
                label: menu.task.running ? 'Running…' : 'Run now',
                icon: 'play',
                onClick: () => {
                  if (!menu.task.running) void act(menu.task, 'run')
                }
              },
              {
                label: menu.task.status === 'active' ? 'Pause' : 'Resume',
                icon: menu.task.status === 'active' ? 'circleSlash' : 'play',
                onClick: () => void act(menu.task, 'status')
              },
              {
                label: 'Delete',
                icon: 'trash',
                danger: true,
                onClick: () => void act(menu.task, 'delete')
              }
            ] satisfies ContextMenuItem[]
          }
        />
      )}
      {createMenu && (
        <ContextMenu
          x={createMenu.x}
          y={createMenu.y}
          upY={createMenu.upY}
          onClose={() => setCreateMenu(null)}
          items={
            [
              {
                label: 'Set up with chat',
                icon: 'quickChat',
                submenu: [
                  {
                    label: 'Codex',
                    icon: 'sparkles',
                    onClick: () => workspaceBus.act()?.scheduleWithChat('codex')
                  },
                  {
                    label: 'Claude',
                    icon: 'bot',
                    onClick: () => workspaceBus.act()?.scheduleWithChat('claude')
                  }
                ]
              },
              {
                label: 'Set up manually',
                icon: 'edit',
                submenu: [
                  {
                    label: 'Codex',
                    icon: 'sparkles',
                    onClick: () => {
                      setCreateProvider('codex')
                      setCreating(true)
                      setSelectedId(null)
                    }
                  },
                  {
                    label: 'Claude',
                    icon: 'bot',
                    onClick: () => {
                      setCreateProvider('claude')
                      setCreating(true)
                      setSelectedId(null)
                    }
                  }
                ]
              }
            ] satisfies ContextMenuItem[]
          }
        />
      )}
    </div>
  )
}
