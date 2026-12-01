import { describe, expect, it } from 'vitest'
import { initChatState, reduceChat } from '../../src/chat/timelineReducer'

describe('live changed files', () => {
  it('captures Claude MultiEdit and Codex file-change paths', () => {
    const claude = reduceChat(initChatState(), {
      type: 'event',
      event: {
        kind: 'tool_use',
        id: 'claude-edit',
        name: 'MultiEdit',
        input: { file_path: '/repo/A.ts' }
      }
    })
    const codex = reduceChat(claude, {
      type: 'event',
      event: {
        kind: 'tool_use',
        id: 'codex-edit',
        name: 'Editing 2 files',
        input: { details: [{ path: '/repo/B.ts' }, { path: '/repo/C.ts' }] }
      }
    })

    expect(codex.workEntries.map((entry) => entry.changedFiles)).toEqual([
      ['/repo/A.ts'],
      ['/repo/B.ts', '/repo/C.ts']
    ])
  })
})
