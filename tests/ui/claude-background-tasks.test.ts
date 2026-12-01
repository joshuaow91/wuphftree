import { describe, expect, it } from 'vitest'
import { initChatState, reduceChat } from '../../src/chat/timelineReducer'

describe('Claude background task state', () => {
  it('replaces the live task set while preserving each task start time', () => {
    const first = reduceChat(
      initChatState(),
      {
        type: 'event',
        event: {
          kind: 'background_tasks_changed',
          tasks: [{ taskId: 'review', taskType: 'agent', description: 'Review the diff' }]
        }
      },
      '2026-08-28T16:10:00.000Z'
    )
    const updated = reduceChat(
      first,
      {
        type: 'event',
        event: {
          kind: 'background_tasks_changed',
          tasks: [{ taskId: 'review', taskType: 'agent', description: 'Reviewing tests' }]
        }
      },
      '2026-08-28T16:11:00.000Z'
    )

    expect(updated.backgroundTasks).toEqual([
      {
        taskId: 'review',
        taskType: 'agent',
        description: 'Reviewing tests',
        startedAt: '2026-08-28T16:10:00.000Z'
      }
    ])
    expect(
      reduceChat(
        updated,
        { type: 'event', event: { kind: 'background_tasks_changed', tasks: [] } },
        '2026-08-28T16:12:00.000Z'
      ).backgroundTasks
    ).toEqual([])
  })
})
