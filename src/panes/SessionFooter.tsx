import { useEffect, useMemo, useState } from 'react'
import type {
  AgentProviderId,
  DevStackEntry,
  GhPullRequest,
  Repo,
  SessionBinding
} from '@shared/types'
import { ContextMenu, type ContextMenuItem } from '../components/ContextMenu'
import { alertDialog } from '../components/Confirm'
import { Icon } from '../components/Icon'
import { Tooltip } from '../components/Tooltip'
import { RepoMultiPicker } from '../sidebar/RepoMultiPicker'
import { displayRepo, editorForRepo, shortRepo, WORKOS_REPOS } from '../sidebar/featureActions'
import { jsonEqual } from '../lib/equality'

type Menu = { x: number; y: number; upY: number; items: ContextMenuItem[] } | null

export function SessionFooter({
  sessionId,
  providerId,
  cwd,
  repos,
  onPreview
}: {
  sessionId: string
  providerId: AgentProviderId
  cwd: string
  repos: Repo[]
  onPreview: (url?: string) => void
}): JSX.Element {
  const [binding, setBinding] = useState<SessionBinding | null>(null)
  const [stacks, setStacks] = useState<DevStackEntry[]>([])
  const [pullRequests, setPullRequests] = useState<GhPullRequest[]>([])
  const [menu, setMenu] = useState<Menu>(null)
  const [adding, setAdding] = useState(false)

  const loadBinding = (): void => {
    void window.api.sessionBinding
      .ensure(sessionId, cwd)
      .then((value) =>
        setBinding((current) => (jsonEqual(current, value ?? null) ? current : (value ?? null)))
      )
      .catch(() => setBinding(null))
  }

  useEffect(() => {
    loadBinding()
    void window.api.devstack
      .state()
      .then((next) => setStacks((current) => (jsonEqual(current, next) ? current : next)))
      .catch(() => setStacks([]))
    const off = window.api.devstack.onStatus?.((next) =>
      setStacks((current) => (jsonEqual(current, next) ? current : next))
    )
    const timer = window.setInterval(loadBinding, 4000)
    return () => {
      off?.()
      window.clearInterval(timer)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId, cwd])

  useEffect(() => {
    let alive = true
    const load = (): void =>
      void window.api.github
        .myPRsAll()
        .then(
          (items) =>
            alive && setPullRequests((current) => (jsonEqual(current, items) ? current : items))
        )
        .catch(() => alive && setPullRequests([]))
    load()
    const timer = window.setInterval(load, 60_000)
    return () => {
      alive = false
      window.clearInterval(timer)
    }
  }, [sessionId])

  const entries = useMemo(
    () =>
      Object.entries(binding?.worktrees ?? {}).map(([name, path]) => ({
        name,
        path,
        stack: stacks.find((stack) => stack.cwd === path && stack.running)
      })),
    [binding, stacks]
  )
  const running = entries.filter((entry) => entry.stack)
  const starting = running.some((entry) => !entry.stack?.ready)
  const boundServer = entries.find((entry) => entry.name === 'example_server')
  const backendReady = !boundServer || boundServer.stack?.ready === true
  const previews = running
    .filter((entry) => backendReady && entry.stack?.ready && !!entry.stack.browserUrl)
    .sort((a, b) => {
      const isWeb = (name: string): number =>
        name === 'example_dashboard' || name === 'example_form' ? 0 : 1
      return isWeb(a.name) - isWeb(b.name)
    })
  const externalPreviews = previews.filter(
    (entry) =>
      (entry.name === 'example_dashboard' || entry.name === 'example_form') && !!entry.stack?.browserUrl
  )
  const prs = pullRequests.filter(
    (pr) =>
      pr.headRefName === binding?.branch &&
      entries.some(
        (entry) =>
          pr.repo === entry.name ||
          pr.repo.endsWith(`/${entry.name}`) ||
          pr.repo.endsWith(entry.name)
      )
  )
  const openMenu = (event: React.MouseEvent, items: ContextMenuItem[]): void => {
    event.stopPropagation()
    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect()
    setMenu({ x: rect.left, y: rect.bottom + 4, upY: rect.top - 4, items })
  }
  const start = (env: 'dev' | 'prod'): void => {
    for (const entry of entries)
      void window.api.devstack.configured(entry.path).then((configured) => {
        if (!configured) return
        void window.api.devstack.activate(entry.name, entry.path, {
          profile: env,
          workos: WORKOS_REPOS.has(entry.name) ? env : undefined,
          mongo: entry.name === 'example_server' ? env : undefined
        })
      })
  }
  const manage = async (action: 'Restart' | 'Stop', targets: typeof running): Promise<void> => {
    const results = await Promise.allSettled(
      targets.map((entry) =>
        action === 'Stop'
          ? window.api.devstack.stop(entry.path)
          : window.api.devstack.activate(entry.name, entry.path, {
              profile: entry.stack?.profile,
              workos: entry.stack?.workos,
              mongo: entry.stack?.mongo
            })
      )
    )
    const failures = results.flatMap((result, index) =>
      result.status === 'rejected'
        ? [`${shortRepo(targets[index].name)}: ${String(result.reason)}`]
        : []
    )
    if (failures.length) await alertDialog(`${action} failed`, failures.join('\n'))
  }
  const manageItems = (action: 'Restart' | 'Stop'): ContextMenuItem[] => [
    { label: `${action} all`, onClick: () => void manage(action, running) },
    ...running.map((entry, index) => ({
      label: `${action} ${shortRepo(entry.name)}`,
      separatorBefore: index === 0,
      onClick: () => void manage(action, [entry])
    }))
  ]
  const startItems: ContextMenuItem[] = running.length
    ? [
        {
          label: 'Open externally',
          icon: 'external',
          disabled: !previews.length,
          submenu: previews.map((entry) => ({
            label: shortRepo(entry.name),
            onClick: () => void window.api.system.openExternal(entry.stack!.browserUrl!)
          }))
        },
        {
          label: 'Open in WUPHFtree',
          icon: 'globe',
          disabled: !previews.length,
          submenu: previews.map((entry) => ({
            label: shortRepo(entry.name),
            onClick: () => onPreview(entry.stack!.browserUrl)
          }))
        },
        { label: 'Restart', icon: 'refresh', submenu: manageItems('Restart') },
        {
          label: 'Stop',
          icon: 'stop',
          submenu: manageItems('Stop')
        }
      ]
    : [
        { label: 'Start dev servers · dev', icon: 'play', onClick: () => start('dev') },
        { label: 'Start dev servers · PROD', icon: 'play', onClick: () => start('prod') }
      ]
  const itemsForRepo = (entry: (typeof entries)[number]): ContextMenuItem[] => [
    {
      label: `Open ${displayRepo(entry.name)} in ${editorForRepo(entry.name)}`,
      icon: 'code',
      onClick: () => void window.api.system.openInEditor(entry.path)
    },
    ...(entry.stack?.browserUrl
      ? [
          {
            label: `Open preview · ${shortRepo(entry.name)}`,
            icon: 'globe',
            onClick: () => void window.api.system.openExternal(entry.stack!.browserUrl!)
          }
        ]
      : [])
  ]
  const repoItems: ContextMenuItem[] = entries.flatMap(itemsForRepo)
  const externalPreviewItems: ContextMenuItem[] = externalPreviews.map((entry) => ({
    label: `Open ${displayRepo(entry.name)} preview`,
    icon: 'external',
    onClick: () => void window.api.system.openExternal(entry.stack!.browserUrl!)
  }))

  return (
    <div className="session-footer" onClick={(event) => event.stopPropagation()}>
      <button
        type="button"
        className="session-footer-item session-footer-branch"
        title={binding?.branch ?? 'No branch bound'}
        onClick={(event) => openMenu(event, repoItems)}
      >
        <Icon name="branch" size={12} />
        <span>{binding?.branch ?? 'Unbound'}</span>
      </button>

      {entries.map((entry) => {
        const items = itemsForRepo(entry)
        return (
          <button
            key={entry.name}
            type="button"
            className="session-footer-item"
            onClick={(event) => openMenu(event, items)}
            title={`${displayRepo(entry.name)} · ${entry.path}`}
          >
            <Icon name="worktree" size={12} />
            <span>{displayRepo(entry.name)}</span>
          </button>
        )
      })}

      <Tooltip tip="Add repos to this session">
        <button className="session-footer-icon" type="button" onClick={() => setAdding(true)}>
          <Icon name="plus" size={13} />
        </button>
      </Tooltip>

      {prs.map((pr) => (
        <Tooltip key={`${pr.repo}:${pr.number}`} tip={`${pr.repo} · ${pr.title}`}>
          <button
            type="button"
            className="session-footer-item session-footer-pr"
            onClick={() => void window.api.system.openExternal(pr.url)}
          >
            <Icon name="pr" size={12} />
            <span>
              {shortRepo(pr.repo.split('/').pop() ?? pr.repo)} #{pr.number}
            </span>
          </button>
        </Tooltip>
      ))}

      <span className="session-footer-spacer" />

      <button
        type="button"
        className={`session-footer-item${running.length ? ' running' : ''}`}
        onClick={(event) => openMenu(event, startItems)}
      >
        {starting ? (
          <span className="session-footer-spinner">
            <Icon name="circleWork" size={11} />
          </span>
        ) : running.length ? (
          <span className="session-footer-status" />
        ) : (
          <Icon name="play" size={11} />
        )}
        <span>
          {starting
            ? 'Starting servers…'
            : running.length
              ? `${running.length} running`
              : 'Start servers'}
        </span>
        <Icon name="caret" size={10} />
      </button>

      <Tooltip tip="Preview in WUPHFtree">
        <button
          className="session-footer-icon"
          type="button"
          aria-label="Preview in WUPHFtree"
          disabled={!previews.length}
          onClick={() => onPreview(previews[0]?.stack?.browserUrl)}
        >
          <Icon name="globe" size={13} />
        </button>
      </Tooltip>
      <Tooltip tip="Open preview in browser">
        <button
          className="session-footer-icon"
          type="button"
          aria-label="Open preview in browser"
          disabled={!externalPreviews.length}
          onClick={(event) => {
            if (externalPreviews.length > 1) {
              openMenu(event, externalPreviewItems)
              return
            }
            const url = externalPreviews[0]?.stack?.browserUrl
            if (url) void window.api.system.openExternal(url)
          }}
        >
          <Icon name="external" size={13} />
        </button>
      </Tooltip>
      <Tooltip tip="Open in editor">
        <button
          className="session-footer-icon"
          type="button"
          aria-label="Open in editor"
          disabled={!entries.length}
          onClick={(event) => openMenu(event, repoItems)}
        >
          <Icon name="code" size={13} />
        </button>
      </Tooltip>

      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          upY={menu.upY}
          items={menu.items}
          onClose={() => setMenu(null)}
          alignLeft
        />
      )}
      {adding && (
        <RepoMultiPicker
          repos={repos}
          excluded={new Set(entries.map((entry) => entry.name))}
          onClose={() => setAdding(false)}
          onAdd={(selected) => {
            const branch = binding?.branch ?? `feature/wip-${sessionId.slice(0, 8)}`
            void Promise.all(
              selected.map((repo) =>
                window.api.session.addRepo(sessionId, branch, repo.name, providerId)
              )
            )
              .catch((error) =>
                alertDialog(
                  'Could not add repository',
                  error instanceof Error ? error.message : String(error)
                )
              )
              .finally(loadBinding)
          }}
        />
      )}
    </div>
  )
}
