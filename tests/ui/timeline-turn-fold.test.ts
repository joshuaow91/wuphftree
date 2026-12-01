import { describe, expect, it } from 'vitest'
import { deriveMessagesTimelineRows } from '../../src/chat/timelineRows'
import type { TimelineEntry } from '../../src/chat/t3/timeline'

const message = (
  id: string,
  role: 'user' | 'assistant',
  text: string,
  createdAt: string,
  turnId: string | null
): TimelineEntry => ({
  id,
  kind: 'message',
  createdAt,
  message: { id, role, text, turnId, streaming: false, createdAt, updatedAt: createdAt }
})

const work = (id: string, createdAt: string, turnId: string): TimelineEntry => ({
  id,
  kind: 'work',
  createdAt,
  entry: {
    id,
    createdAt,
    turnId,
    label: 'Ran command',
    tone: 'tool',
    toolTitle: 'Bash',
    command: 'npm test'
  }
})

const entries: TimelineEntry[] = [
  message('user-1', 'user', 'Do the work', '2026-08-27T17:00:00.000Z', null),
  message('commentary', 'assistant', 'I am checking it.', '2026-08-27T17:00:10.000Z', 'turn-1'),
  work('tool-1', '2026-08-27T17:00:30.000Z', 'turn-1'),
  message('final', 'assistant', 'Done.', '2026-08-27T17:01:10.000Z', 'turn-1')
]

describe('completed chat turns', () => {
  it('collapses commentary and tools behind a Codex-style Worked row', () => {
    const rows = deriveMessagesTimelineRows({
      timelineEntries: entries,
      isWorking: false,
      activeTurnStartedAt: null,
      activity: ''
    })

    expect(rows.map((row) => row.kind)).toEqual(['message', 'turn-fold', 'message'])
    expect(rows.find((row) => row.kind === 'turn-fold')).toMatchObject({
      label: 'Worked for 1m 10s',
      expanded: false
    })
    expect(rows.at(-1)).toMatchObject({ kind: 'message', message: { text: 'Done.' } })
  })

  it('reveals the completed turn details without hiding the final response', () => {
    const rows = deriveMessagesTimelineRows({
      timelineEntries: entries,
      expandedTurnIds: new Set(['turn-1']),
      isWorking: false,
      activeTurnStartedAt: null,
      activity: ''
    })

    expect(rows.map((row) => row.kind)).toEqual([
      'message',
      'turn-fold',
      'message',
      'work-toggle',
      'message'
    ])
  })

  it('keeps the active turn readable while work is still running', () => {
    const rows = deriveMessagesTimelineRows({
      timelineEntries: entries.slice(0, 3),
      isWorking: true,
      activeTurnStartedAt: '2026-08-27T17:00:00.000Z',
      activity: 'Running command'
    })

    expect(rows.some((row) => row.kind === 'turn-fold')).toBe(false)
    expect(rows.at(-1)?.kind).toBe('working')
  })
})

describe('active chat turns', () => {
  it('does not count a historical Agent row as a live background agent', () => {
    const staleAgent = work('stale-agent', '2026-08-27T18:00:10.000Z', 'turn-1')
    if (staleAgent.kind !== 'work') throw new Error('Expected a work entry')
    staleAgent.entry.toolTitle = 'Agent'
    staleAgent.entry.toolLifecycleStatus = 'running'

    const rows = deriveMessagesTimelineRows({
      timelineEntries: [staleAgent],
      isWorking: true,
      activeTurnStartedAt: '2026-08-27T18:01:00.000Z',
      activity: 'Background task running',
      agents: 0
    })

    expect(rows.at(-1)).toMatchObject({ kind: 'working', agents: 0 })
  })

  it('keeps each live activity batch behind one expandable Codex-style summary', () => {
    const activeEntries: TimelineEntry[] = [
      message('user-live', 'user', 'Fix it', '2026-08-27T18:00:00.000Z', null),
      message(
        'commentary-live',
        'assistant',
        'I am tracing the problem.',
        '2026-08-27T18:00:05.000Z',
        'turn-2'
      ),
      work('read-live', '2026-08-27T18:00:10.000Z', 'turn-2'),
      work('test-live', '2026-08-27T18:00:20.000Z', 'turn-2')
    ]

    const collapsed = deriveMessagesTimelineRows({
      timelineEntries: activeEntries,
      isWorking: true,
      activeTurnStartedAt: '2026-08-27T18:00:00.000Z',
      activity: 'Running tests'
    })
    expect(collapsed.map((row) => row.kind)).toEqual([
      'message',
      'message',
      'work-toggle',
      'working'
    ])
    expect(collapsed[2]).toMatchObject({
      kind: 'work-toggle',
      label: 'Ran commands',
      hiddenCount: 2,
      expanded: false
    })

    const expanded = deriveMessagesTimelineRows({
      timelineEntries: activeEntries,
      expandedWorkGroupIds: new Set(['work-group:read-live']),
      isWorking: true,
      activeTurnStartedAt: '2026-08-27T18:00:00.000Z',
      activity: 'Running tests'
    })
    expect(expanded.map((row) => row.kind)).toEqual([
      'message',
      'message',
      'work-toggle',
      'work',
      'work',
      'working'
    ])
  })
})
