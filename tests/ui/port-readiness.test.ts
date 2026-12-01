import { EventEmitter } from 'events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { watchPortReadiness } from '../../electron/main/devstack/portReadiness'

class FakeSocket extends EventEmitter {
  destroy = vi.fn()
  setTimeout = vi.fn()

  override once(event: string, listener: (...args: never[]) => void): this {
    return super.once(event, listener)
  }
}

describe('watchPortReadiness', () => {
  afterEach(() => vi.useRealTimers())

  it('reports ready after the port accepts a connection', () => {
    const socket = new FakeSocket()
    const ready = vi.fn()
    const connect = vi.fn(() => socket)
    watchPortReadiness(8080, ready, { connect })

    socket.emit('connect')

    expect(ready).toHaveBeenCalledOnce()
    expect(connect).toHaveBeenCalledWith('localhost', 8080)
    expect(socket.destroy).toHaveBeenCalledOnce()
  })

  it('retries once when timeout and error arrive for the same attempt', () => {
    vi.useFakeTimers()
    const first = new FakeSocket()
    const second = new FakeSocket()
    const connect = vi.fn().mockReturnValueOnce(first).mockReturnValueOnce(second)
    const ready = vi.fn()
    watchPortReadiness(8080, ready, { connect, retryMs: 25 })

    first.emit('timeout')
    first.emit('error', new Error('closed'))
    vi.advanceTimersByTime(25)
    second.emit('connect')

    expect(connect).toHaveBeenCalledTimes(2)
    expect(ready).toHaveBeenCalledOnce()
  })

  it('cancels retries and ignores a late connection', () => {
    vi.useFakeTimers()
    const socket = new FakeSocket()
    const connect = vi.fn(() => socket)
    const ready = vi.fn()
    const cancel = watchPortReadiness(8080, ready, { connect, retryMs: 25 })

    socket.emit('error', new Error('closed'))
    cancel()
    vi.advanceTimersByTime(25)
    socket.emit('connect')

    expect(connect).toHaveBeenCalledOnce()
    expect(ready).not.toHaveBeenCalled()
  })
})
