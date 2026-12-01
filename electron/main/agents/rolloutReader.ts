import { createReadStream } from 'fs'
import { stat } from 'fs/promises'

const DEFAULT_MAX_LINE_BYTES = 4 * 1024 * 1024
const DEFAULT_WINDOW_BYTES = 8 * 1024 * 1024

interface ScanOptions {
  start?: number
  end?: number
  discardFirstPartialLine?: boolean
  maxLineBytes?: number
}

type JsonRow = Record<string, unknown>

/**
 * Scan JSONL without ever materializing the whole file or an unbounded line.
 * Codex rollouts can grow beyond V8's maximum string length, so every rollout
 * reader must go through this function instead of readFile/readFileSync.
 */
export async function scanJsonl(
  file: string,
  onRow: (row: JsonRow) => void | Promise<void>,
  options: ScanOptions = {}
): Promise<void> {
  const maxLineBytes = options.maxLineBytes ?? DEFAULT_MAX_LINE_BYTES
  const stream = createReadStream(file, {
    encoding: 'utf8',
    start: options.start,
    end: options.end,
    highWaterMark: 64 * 1024
  })
  let pending = ''
  let droppingOversizedLine = false
  let discardFirst = options.discardFirstPartialLine === true

  const consume = async (line: string): Promise<void> => {
    if (discardFirst) {
      discardFirst = false
      return
    }
    if (!line) return
    if (Buffer.byteLength(line) > maxLineBytes) return
    let row: JsonRow
    try {
      row = JSON.parse(line) as JsonRow
    } catch {
      // A live rollout can end with a partial row. An individual malformed row
      // must not prevent WUPHFtree from discovering the remaining sessions.
      return
    }
    await onRow(row)
  }

  for await (const chunk of stream) {
    let text = chunk as string
    if (droppingOversizedLine) {
      const newline = text.indexOf('\n')
      if (newline < 0) continue
      droppingOversizedLine = false
      discardFirst = false
      text = text.slice(newline + 1)
    }
    pending += text
    let newline = pending.indexOf('\n')
    while (newline >= 0) {
      const line = pending.slice(0, newline)
      pending = pending.slice(newline + 1)
      await consume(line)
      newline = pending.indexOf('\n')
    }
    if (Buffer.byteLength(pending) > maxLineBytes) {
      pending = ''
      droppingOversizedLine = true
    }
  }
  if (!droppingOversizedLine) await consume(pending)
}

/** Read only bounded windows needed for session-list metadata. */
export async function scanJsonlHeadAndTail(
  file: string,
  onRow: (row: JsonRow) => void | Promise<void>,
  windowBytes = DEFAULT_WINDOW_BYTES
): Promise<void> {
  const fileStat = await stat(file)
  if (fileStat.size <= windowBytes * 2) {
    await scanJsonl(file, onRow)
    return
  }
  await scanJsonl(file, onRow, { start: 0, end: windowBytes - 1 })
  const tailStart = fileStat.size - windowBytes
  await scanJsonl(file, onRow, {
    start: tailStart,
    discardFirstPartialLine: tailStart > 0
  })
}
