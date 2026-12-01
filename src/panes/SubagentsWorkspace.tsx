import { useEffect, useMemo, useState } from 'react'
import { ArrowLeft, Bot } from 'lucide-react'
import type { CodexSubagent, CodexThreadItem, TranscriptItem } from '@shared/types'
import { ChatMarkdown } from '../chat/ChatMarkdown'

function duration(agent: CodexSubagent): string {
  const start = Date.parse(agent.startedAt ?? '')
  const end = Date.parse(agent.lastActivityAt ?? '')
  if (!Number.isFinite(start) || !Number.isFinite(end)) return ''
  const seconds = Math.max(0, Math.floor((end - start) / 1000))
  if (seconds < 60) return `${seconds}s`
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ${seconds % 60}s`
  return `${Math.floor(seconds / 3600)}h ${Math.floor((seconds % 3600) / 60)}m`
}

function itemLabel(item: CodexThreadItem): string | null {
  if (item.type === 'reasoning')
    return typeof item.summary === 'string' ? item.summary : 'Reasoning'
  if (item.type === 'commandExecution')
    return `Ran ${String(item.command ?? item.name ?? 'command')}`
  if (item.type === 'fileChange') return 'Edited files'
  if (item.type === 'mcpToolCall') return String(item.tool ?? item.name ?? 'Used tool')
  if (item.type === 'collabAgentToolCall') return 'Subagent activity'
  return null
}

function History({ items }: { items: TranscriptItem[] }): JSX.Element {
  return (
    <div className="subagents-history">
      {items.map((entry, index) => {
        if (entry.role === 'user' || entry.role === 'assistant')
          return (
            <div key={index} className={`subagents-message is-${entry.role}`}>
              <ChatMarkdown text={entry.text} />
            </div>
          )
        if (entry.role !== 'codex_item') return null
        const item = entry.item
        if (
          (item.type === 'agentMessage' || item.type === 'userMessage') &&
          typeof item.text === 'string'
        )
          return (
            <div
              key={String(item.id ?? index)}
              className={`subagents-message is-${item.type === 'userMessage' ? 'user' : 'assistant'}`}
            >
              <ChatMarkdown text={item.text} />
            </div>
          )
        const label = itemLabel(item)
        return label ? (
          <div key={String(item.id ?? index)} className="subagents-work-line">
            {label}
          </div>
        ) : null
      })}
    </div>
  )
}

export function SubagentsWorkspace({ agents }: { agents: CodexSubagent[] }): JSX.Element {
  const [selected, setSelected] = useState<string | null>(null)
  const [items, setItems] = useState<TranscriptItem[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const agent = agents.find((candidate) => candidate.sessionId === selected)
  const groups = useMemo(
    () => ({
      working: agents.filter((a) => a.status === 'working'),
      done: agents.filter((a) => a.status === 'done')
    }),
    [agents]
  )
  useEffect(() => {
    if (!selected) {
      setItems([])
      return
    }
    let active = true
    setLoading(true)
    setError(null)
    void window.api.claude
      .sessionTranscript(selected, 'codex')
      .then((next) => {
        if (active) setItems(next)
      })
      .catch((reason) => {
        if (active) setError(reason instanceof Error ? reason.message : String(reason))
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [selected])
  if (agent)
    return (
      <section className="subagents-workspace is-detail">
        <header className="subagents-detail-header">
          <button type="button" aria-label="Back to subagents" onClick={() => setSelected(null)}>
            <ArrowLeft size={16} />
          </button>
          <Bot size={17} />
          <strong>{agent.name}</strong>
        </header>
        {loading ? (
          <div className="subagents-empty">Loading history…</div>
        ) : error ? (
          <div className="subagents-empty">Could not load history: {error}</div>
        ) : (
          <History items={items} />
        )}
      </section>
    )
  const group = (label: string, rows: CodexSubagent[]) =>
    rows.length ? (
      <section className="subagents-group">
        <h3>
          {label} · {rows.length}
        </h3>
        {rows.map((child) => (
          <button type="button" key={child.sessionId} onClick={() => setSelected(child.sessionId)}>
            <Bot size={18} />
            <span>
              <strong>{child.name}</strong>
              <small>{child.status === 'working' ? 'Working' : child.note || 'Done'}</small>
            </span>
            <time>{duration(child)}</time>
          </button>
        ))}
      </section>
    ) : null
  return (
    <section className="subagents-workspace">
      {group('Active', groups.working)}
      {group('Done', groups.done)}
      {!agents.length && <div className="subagents-empty">No subagents for this session.</div>}
    </section>
  )
}
