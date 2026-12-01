import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DevStackEntry } from '../../shared/types'
import { waitForReadyDevStack } from '../../src/lib/devStackReadiness'

const entry = (ready: boolean): DevStackEntry => ({
  repo: 'example_server',
  cwd: '/repo/server',
  port: 8080,
  running: true,
  ready
})

describe('waitForReadyDevStack', () => {
  afterEach(() => vi.useRealTimers())

  it('waits for a starting service to become ready', async () => {
    let listener: (entries: DevStackEntry[]) => void = () => undefined
    const promise = waitForReadyDevStack(
      async () => [entry(false)],
      (next) => {
        listener = next
        return vi.fn()
      },
      (candidate) => candidate.cwd === '/repo/server'
    )

    await Promise.resolve()
    listener([entry(true)])

    await expect(promise).resolves.toMatchObject({ ready: true })
  })

  it('rejects and unsubscribes when readiness times out', async () => {
    vi.useFakeTimers()
    const off = vi.fn()
    const promise = waitForReadyDevStack(
      async () => [entry(false)],
      () => off,
      () => true,
      25
    )

    await Promise.resolve()
    vi.advanceTimersByTime(25)

    await expect(promise).rejects.toThrow('did not become ready in time')
    expect(off).toHaveBeenCalledOnce()
  })

  it('rejects immediately when an observed starting service exits', async () => {
    let listener: (entries: DevStackEntry[]) => void = () => undefined
    const promise = waitForReadyDevStack(
      async () => [entry(false)],
      (next) => {
        listener = next
        return vi.fn()
      },
      () => true
    )

    await Promise.resolve()
    listener([])

    await expect(promise).rejects.toThrow('stopped before it became ready')
  })

  it('does not lose an exit event while the initial state load is pending', async () => {
    let listener: (entries: DevStackEntry[]) => void = () => undefined
    let finishLoad: (entries: DevStackEntry[]) => void = () => undefined
    const load = new Promise<DevStackEntry[]>((resolve) => {
      finishLoad = resolve
    })
    const promise = waitForReadyDevStack(
      () => load,
      (next) => {
        listener = next
        return vi.fn()
      },
      () => true
    )

    listener([])
    finishLoad([entry(false)])

    await expect(promise).rejects.toThrow('stopped before it became ready')
  })
})
