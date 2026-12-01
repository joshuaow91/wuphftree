import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const listProps = vi.hoisted(() => ({ current: null as Record<string, unknown> | null }))

vi.mock('@legendapp/list/react', async () => {
  const { forwardRef, useImperativeHandle } = await import('react')
  return {
    LegendList: forwardRef(function LegendListMock(props: any, ref) {
      listProps.current = props
      useImperativeHandle(ref, () => ({
        getState: () => ({ scroll: 0, scrollLength: 600, isAtEnd: true })
      }))
      return (
        <div>
          {props.data.map((item: any) => (
            <div key={item.id}>{props.renderItem({ item })}</div>
          ))}
        </div>
      )
    })
  }
})

import { ChatTimeline } from '../../src/chat/ChatTimeline'

class ResizeObserverMock {
  observe(): void {}
  disconnect(): void {}
}

class IntersectionObserverMock {
  observe(): void {}
  disconnect(): void {}
}

describe('Chat timeline scrolling', () => {
  beforeEach(() => {
    vi.stubGlobal('ResizeObserver', ResizeObserverMock)
    vi.stubGlobal('IntersectionObserver', IntersectionObserverMock)
  })

  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
    listProps.current = null
  })

  it('keeps LegendList scroll stabilization enabled while rows resize', () => {
    const timestamp = '2026-08-27T18:57:00.000Z'
    render(
      <ChatTimeline
        entries={[
          {
            id: 'message-1',
            kind: 'message',
            createdAt: timestamp,
            message: {
              id: 'message-1',
              role: 'user',
              text: 'Scroll upward while the response is streaming',
              turnId: null,
              streaming: false,
              createdAt: timestamp,
              updatedAt: timestamp
            }
          }
        ]}
        working={null}
        cwd="/tmp/repo"
        listRef={{ current: null }}
        sessionKey="session-1"
        turnDiffSummaries={{}}
      />
    )

    expect(listProps.current?.maintainVisibleContentPosition).toBe(true)
  })

  it('shows when Claude is waiting for a background agent', () => {
    render(
      <ChatTimeline
        entries={[]}
        working={{ since: Date.now(), activity: 'Waiting', agents: 1 }}
        cwd="/tmp/repo"
        listRef={{ current: null }}
        sessionKey="session-background"
        turnDiffSummaries={{}}
      />
    )

    expect(screen.getByText('Waiting…')).toBeTruthy()
    expect(screen.getByText(/1 background agent/)).toBeTruthy()
  })
})
