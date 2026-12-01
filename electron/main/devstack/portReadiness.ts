import { createConnection, type Socket } from 'net'

type ReadinessSocket = Pick<Socket, 'setTimeout' | 'once' | 'destroy'>

interface ReadinessOptions {
  host?: string
  retryMs?: number
  timeoutMs?: number
  connect?: (host: string, port: number) => ReadinessSocket
}

/** Poll a local service port until it accepts a connection. Returns a cancellation function. */
export function watchPortReadiness(
  port: number,
  onReady: () => void,
  options: ReadinessOptions = {}
): () => void {
  const host = options.host ?? 'localhost'
  const retryMs = options.retryMs ?? 250
  const timeoutMs = options.timeoutMs ?? 500
  const connect = options.connect ?? ((nextHost, nextPort) => createConnection(nextPort, nextHost))
  let cancelled = false
  let retryTimer: ReturnType<typeof setTimeout> | undefined
  let socket: ReadinessSocket | undefined

  const probe = (): void => {
    if (cancelled) return
    socket = connect(host, port)
    socket.setTimeout(timeoutMs)
    let settled = false
    const retry = (): void => {
      if (settled || cancelled) return
      settled = true
      socket?.destroy()
      retryTimer = setTimeout(probe, retryMs)
    }
    socket.once('connect', () => {
      if (settled || cancelled) return
      settled = true
      socket?.destroy()
      onReady()
    })
    socket.once('timeout', retry)
    socket.once('error', retry)
  }

  probe()
  return () => {
    cancelled = true
    if (retryTimer) clearTimeout(retryTimer)
    socket?.destroy()
  }
}
