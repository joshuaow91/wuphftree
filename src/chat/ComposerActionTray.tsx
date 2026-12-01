import type { AgentProviderId, ChatArtifact, TurnDiffSummary } from '@shared/types'
import {
  Circle,
  CircleCheck,
  CircleDot,
  FileDiff,
  FileImage,
  FileText,
  Globe2,
  Map as MapIcon,
  Presentation,
  Sheet
} from 'lucide-react'
import { FileTypeIcon } from '../components/FileTypeIcon'
import { artifactBus } from '../lib/artifactBus'
import { diffBus, type DiffTurnSource } from '../lib/diffBus'
import { ReviewChip } from '../panes/ReviewChip'
import type { WorkLogEntry } from './t3/timeline'
import type { ChatTask } from './timelineReducer'

type TrayFile = {
  path: string
  additions: number
  deletions: number
  repo?: string
  turnSource?: DiffTurnSource
}

function ArtifactIcon({ kind }: { kind: ChatArtifact['kind'] }) {
  if (kind === 'image') return <FileImage size={16} />
  if (kind === 'spreadsheet') return <Sheet size={16} />
  if (kind === 'presentation') return <Presentation size={16} />
  if (kind === 'url' || kind === 'html') return <Globe2 size={16} />
  return <FileText size={16} />
}

function changedFiles(
  summaries: Record<string, TurnDiffSummary>,
  workEntries: WorkLogEntry[],
  sessionId: string,
  cwd: string
): TrayFile[] {
  const files = new Map<string, TrayFile>()
  for (const summary of Object.values(summaries))
    for (const file of summary.files)
      files.set(file.path, {
        ...file,
        turnSource: { key: sessionId, turnId: summary.turnId, cwd }
      })
  for (const entry of workEntries)
    for (const path of entry.changedFiles ?? [])
      if (!files.has(path)) files.set(path, { path, additions: 0, deletions: 0 })
  return [...files.values()]
}

export function ComposerActionTray({
  tasks,
  artifacts,
  summaries,
  workEntries,
  sessionId,
  cwd,
  providerId,
  onInject
}: {
  tasks: ChatTask[]
  artifacts: ChatArtifact[]
  summaries: Record<string, TurnDiffSummary>
  workEntries: WorkLogEntry[]
  sessionId: string
  cwd: string
  providerId: AgentProviderId
  onInject: (text: string) => void
}) {
  const files = changedFiles(summaries, workEntries, sessionId, cwd)
  const additions = files.reduce((sum, file) => sum + file.additions, 0)
  const deletions = files.reduce((sum, file) => sum + file.deletions, 0)
  const liveTasks = tasks.filter((task) => !task.deleted)
  const doneTasks = liveTasks.filter((task) => task.status === 'completed').length
  const taskProgress = liveTasks.length ? Math.round((doneTasks / liveTasks.length) * 100) : 0
  const plan = artifacts.find(
    (artifact) =>
      artifact.uri.startsWith('wuphftree-plan://') || artifact.title.toLowerCase() === 'plan.md'
  )
  const outputs = artifacts.filter((artifact) => artifact !== plan)

  return (
    <div className="composer-action-tray" aria-label="Session actions">
      {liveTasks.length > 0 && (
        <div className="composer-action-hover composer-tasks">
          <button
            type="button"
            className="composer-tasks-trigger"
            aria-label={`Tasks ${doneTasks} of ${liveTasks.length}`}
          >
            {doneTasks === liveTasks.length ? <CircleCheck size={15} /> : <CircleDot size={15} />}
            <strong>Tasks</strong>
            <span>
              {doneTasks}/{liveTasks.length}
            </span>
            <span className="composer-task-bar" aria-hidden>
              <span style={{ width: `${taskProgress}%` }} />
            </span>
          </button>
          <div className="composer-action-popover">
            <div className="composer-action-popover-head">
              <strong>Tasks</strong>
              <span>
                {doneTasks}/{liveTasks.length} complete
              </span>
            </div>
            <ul className="composer-task-items">
              {liveTasks.map((task) => (
                <li key={task.key} className={`is-${task.status}`}>
                  {task.status === 'completed' ? (
                    <CircleCheck size={14} />
                  ) : task.status === 'in_progress' ? (
                    <CircleDot size={14} />
                  ) : (
                    <Circle size={14} />
                  )}
                  <span>{task.subject}</span>
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}
      {files.length > 0 && (
        <div className="composer-action-hover">
          <button
            type="button"
            className="composer-action-icon"
            aria-label={`${files.length} changed file${files.length === 1 ? '' : 's'}`}
          >
            <FileDiff size={16} />
            <span>{files.length}</span>
          </button>
          <div className="composer-action-popover composer-files-popover">
            <div className="composer-action-popover-head">
              <strong>Changed files</strong>
              <span>
                <b className="cht-plus">+{additions}</b> <b className="cht-minus">−{deletions}</b>
              </span>
            </div>
            {files.map((file) => (
              <button
                type="button"
                className="composer-file-row"
                key={file.path}
                aria-label={file.path.split('/').pop()}
                onClick={() =>
                  diffBus.openTab(
                    file.turnSource
                      ? ''
                      : file.path.slice(0, Math.max(0, file.path.lastIndexOf('/'))),
                    file.path,
                    file.turnSource ?? {
                      key: sessionId,
                      turnId: '',
                      cwd
                    }
                  )
                }
              >
                <FileTypeIcon path={file.path} size={14} />
                <span>{file.path.split('/').pop()}</span>
                {file.additions > 0 && <b className="cht-plus">+{file.additions}</b>}
                {file.deletions > 0 && <b className="cht-minus">−{file.deletions}</b>}
              </button>
            ))}
          </div>
        </div>
      )}
      {plan && (
        <button
          type="button"
          className="composer-artifact-action"
          title="Open completed plan"
          aria-label="Plan ready"
          onClick={() => artifactBus.open(sessionId, plan)}
        >
          <ArtifactIcon kind={plan.kind} />
          <span>Plan ready</span>
          <MapIcon size={14} />
        </button>
      )}
      {outputs.length > 0 && (
        <div className="composer-action-hover">
          <button
            type="button"
            className="composer-action-icon"
            aria-label={`${outputs.length} output${outputs.length === 1 ? '' : 's'}`}
          >
            <FileImage size={16} />
            <span>{outputs.length}</span>
          </button>
          <div className="composer-action-popover composer-outputs-popover">
            <div className="composer-action-popover-head">
              <strong>Outputs</strong>
              <span>{outputs.length}</span>
            </div>
            {outputs.map((artifact) => (
              <button
                type="button"
                className="composer-output-row"
                key={artifact.id}
                onClick={() => artifactBus.open(sessionId, artifact)}
              >
                <ArtifactIcon kind={artifact.kind} />
                <span>{artifact.title}</span>
              </button>
            ))}
          </div>
        </div>
      )}
      <ReviewChip sessionId={sessionId} providerId={providerId} onInject={onInject} />
    </div>
  )
}
