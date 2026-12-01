import {
  AtSign,
  Bot,
  ChevronRight,
  FileText,
  Globe2,
  Lightbulb,
  MonitorCog,
  Paperclip,
  Plus,
  TerminalSquare,
  Wrench
} from 'lucide-react'
import { useState, type ReactNode } from 'react'
import type { ChatArtifact } from '@shared/types'
import type { WorkLogEntry } from './t3/timeline'

export interface SummarySource {
  key: string
  label: string
  kind: 'web' | 'tool' | 'file'
  value?: string
}

function toolName(entry: WorkLogEntry): string {
  return entry.toolTitle || entry.label
}

function toolInput(entry: WorkLogEntry): Record<string, unknown> {
  return entry.toolData && typeof entry.toolData === 'object'
    ? (entry.toolData as Record<string, unknown>)
    : {}
}

function uniqueSources(entries: WorkLogEntry[], attachedFiles: string[]): SummarySource[] {
  const sources = new Map<string, SummarySource>()
  for (const path of attachedFiles) {
    const label = path.slice(path.lastIndexOf('/') + 1)
    sources.set(`file:${path}`, { key: `file:${path}`, label, kind: 'file', value: path })
  }
  for (const entry of entries) {
    const name = toolName(entry)
    const input = toolInput(entry)
    const web =
      input.type === 'webSearch' ||
      /web(search|fetch)|searching web|opening page|finding on page/i.test(name)
    if (web) {
      const value = String(input.url ?? input.summary ?? input.query ?? '').trim()
      sources.set('web', { key: 'web', label: 'Web search', kind: 'web', value })
      continue
    }
    const provider = String(input.providerName ?? input.serverName ?? input.server ?? '').trim()
    const source = (provider || name).split(' · ')[0].trim()
    if (
      !source ||
      /thinking|notice|planning|read|write|edit|agent|computer|image|screenshot|compact|background|process/i.test(
        source
      )
    )
      continue
    const key = source.toLowerCase()
    if (!sources.has(key)) sources.set(key, { key, label: source, kind: 'tool', value: source })
  }
  return [...sources.values()].slice(-4)
}

function latestMatching(entries: WorkLogEntry[], pattern: RegExp): WorkLogEntry[] {
  return entries.filter((entry) =>
    pattern.test(`${toolName(entry)} ${JSON.stringify(toolInput(entry))}`)
  )
}

function activityLabel(entry: WorkLogEntry): string {
  const detail = (entry.detail ?? '').trim()
  return !detail || /^(completed|running|failed|done)$/i.test(detail) ? toolName(entry) : detail
}

function uniqueBy<T>(items: T[], key: (item: T) => string): T[] {
  const values = new Map<string, T>()
  for (const item of items) values.set(key(item), item)
  return [...values.values()]
}

function SummarySection({
  label,
  action,
  accessory,
  children
}: {
  label: string
  action?: () => void
  accessory?: ReactNode
  children: ReactNode
}) {
  return (
    <section className="codex-summary-section">
      <header>
        <span>{label}</span>
        {action && (
          <button type="button" onClick={action} aria-label={`Add ${label.toLowerCase()}`}>
            <Plus size={16} />
          </button>
        )}
        {!action && accessory && (
          <span className="codex-summary-section-accessory">{accessory}</span>
        )}
      </header>
      {children}
    </section>
  )
}

function SummaryItem({
  icon,
  children,
  onClick,
  muted = false
}: {
  icon: ReactNode
  children: ReactNode
  onClick?: () => void
  muted?: boolean
}) {
  const content = (
    <>
      <span className="codex-summary-item-icon">{icon}</span>
      <span>{children}</span>
    </>
  )
  return onClick ? (
    <button
      type="button"
      className={`codex-summary-item${muted ? ' muted' : ''}`}
      onClick={onClick}
    >
      {content}
    </button>
  ) : (
    <div className={`codex-summary-item${muted ? ' muted' : ''}`}>{content}</div>
  )
}

export function CodexPinnedSummary({
  presentation = 'overlay',
  artifacts,
  workEntries,
  attachedFiles,
  onOpenArtifact,
  onCreateOutput,
  onOpenSource,
  onOpenSubagents,
  onUsePlugins,
  onAttachSources
}: {
  presentation?: 'rail' | 'overlay'
  artifacts: ChatArtifact[]
  workEntries: WorkLogEntry[]
  attachedFiles: string[]
  onOpenArtifact: (artifact: ChatArtifact) => void
  onCreateOutput: (kind: 'file' | 'site') => void
  onOpenSource: (source: SummarySource) => void
  onOpenSubagents: () => void
  onUsePlugins: () => void
  onAttachSources: () => void
}) {
  const [outputMenuOpen, setOutputMenuOpen] = useState(false)
  const [sourceMenuOpen, setSourceMenuOpen] = useState(false)
  const [sourcesExpanded, setSourcesExpanded] = useState(false)
  const plan = artifacts.find(
    (artifact) =>
      artifact.uri.startsWith('wuphftree-plan://') || artifact.title.toLowerCase() === 'plan.md'
  )
  const outputs = artifacts.filter((artifact) => artifact !== plan)
  const subagents = uniqueBy(
    workEntries.filter((entry) => {
      const input = toolInput(entry)
      const tool =
        typeof input.tool === 'string'
          ? input.tool
          : String((input.tool as Record<string, unknown> | undefined)?.type ?? '')
      return (
        input.type === 'subAgentActivity' ||
        (input.type === 'collabAgentToolCall' && /spawn/i.test(tool)) ||
        (/^agent$/i.test(toolName(entry)) &&
          /starting agent/i.test(String(input.actionLabel ?? '')))
      )
    }),
    (entry) => {
      const input = toolInput(entry)
      const receivers = Array.isArray(input.receiverThreadIds)
        ? input.receiverThreadIds.join(',')
        : input.receiverThreadId
      return String(receivers ?? input.agentThreadId ?? input.agentId ?? input.taskName ?? entry.id)
    }
  )
  const processes = latestMatching(workEntries, /background|process|exec_command|bash/i).filter(
    (entry) => entry.toolLifecycleStatus === 'running'
  )
  const computerUse = uniqueBy(
    latestMatching(workEntries, /computer|screenshot|click|viewing image/i),
    (entry) => toolName(entry).toLowerCase()
  )
  const sources = uniqueSources(workEntries, attachedFiles)

  return (
    <aside className={`codex-summary-card is-${presentation}`} aria-label="Session summary">
      {plan && (
        <SummarySection label="Plan">
          <SummaryItem icon={<Lightbulb size={17} />} onClick={() => onOpenArtifact(plan)}>
            {plan.title === 'Plan' ? 'View plan' : plan.title}
          </SummaryItem>
        </SummarySection>
      )}

      <SummarySection label="Outputs" action={() => setOutputMenuOpen((open) => !open)}>
        {outputs.length ? (
          outputs.slice(0, 4).map((artifact) => (
            <SummaryItem
              key={artifact.id}
              icon={<Plus size={16} />}
              onClick={() => onOpenArtifact(artifact)}
            >
              {artifact.title}
            </SummaryItem>
          ))
        ) : (
          <SummaryItem
            icon={<Plus size={16} />}
            muted
            onClick={() => setOutputMenuOpen((open) => !open)}
          >
            Create a file or site
          </SummaryItem>
        )}
        {outputMenuOpen && (
          <div className="codex-summary-output-menu">
            <button type="button" onClick={() => onCreateOutput('file')}>
              Create a file
            </button>
            <button type="button" onClick={() => onCreateOutput('site')}>
              Create a site
            </button>
          </div>
        )}
      </SummarySection>

      {processes.length > 0 && (
        <SummarySection label="Background processes">
          {processes.slice(-3).map((entry) => (
            <SummaryItem key={entry.id} icon={<TerminalSquare size={16} />}>
              {activityLabel(entry)}
            </SummaryItem>
          ))}
        </SummarySection>
      )}

      {computerUse.length > 0 && (
        <SummarySection label="Computer use">
          {computerUse.slice(-2).map((entry) => (
            <SummaryItem key={entry.id} icon={<MonitorCog size={16} />}>
              {activityLabel(entry)}
            </SummaryItem>
          ))}
        </SummarySection>
      )}

      {subagents.length > 0 && (
        <SummarySection label="Subagents">
          <SummaryItem icon={<Bot size={17} />} onClick={onOpenSubagents}>
            {subagents.filter((entry) => entry.toolLifecycleStatus === 'running').length ||
              subagents.length}{' '}
            {subagents.some((entry) => entry.toolLifecycleStatus === 'running')
              ? 'working'
              : 'used'}
          </SummaryItem>
        </SummarySection>
      )}

      <SummarySection label="Sources" action={() => setSourceMenuOpen((open) => !open)}>
        {sourceMenuOpen && (
          <div className="codex-summary-source-menu">
            <button type="button" onClick={onUsePlugins}>
              <AtSign size={17} />
              <span>Use plugins</span>
              <ChevronRight size={17} />
            </button>
            <button type="button" onClick={onAttachSources}>
              <Paperclip size={17} />
              <span>Attach files or folders</span>
            </button>
          </div>
        )}
        {sources.slice(0, sourcesExpanded ? undefined : 3).map((source) => (
          <SummaryItem
            key={source.key}
            icon={
              source.kind === 'web' ? (
                <Globe2 size={16} />
              ) : source.kind === 'file' ? (
                <FileText size={16} />
              ) : (
                <Wrench size={16} />
              )
            }
            onClick={() => onOpenSource(source)}
          >
            {source.label}
          </SummaryItem>
        ))}
        {sources.length > 3 && (
          <SummaryItem
            icon={<Globe2 size={16} />}
            muted
            onClick={() => setSourcesExpanded((expanded) => !expanded)}
          >
            {sourcesExpanded ? 'Show less' : 'View all'}
          </SummaryItem>
        )}
      </SummarySection>
    </aside>
  )
}
