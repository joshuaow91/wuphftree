import { useEffect, useRef, useState } from 'react'

// Reveal streamed text at a steady rate instead of in whatever sized lumps the model
// happens to send.
//
// The agent's text_delta events are NOT token-sized — a fast turn delivers whole
// sentences at once, so the prose lands in visible slabs. Nothing in WUPHFtree batches them
// (main emits per delta, the renderer has no throttle); the chunkiness is the wire
// shape.
//
// AIcss's StreamingText (by @kvnkld, aicss.dev) is a demo typewriter: it restarts from
// index 0 whenever `text` changes, which for a live stream would restart the reveal on
// every delta and never finish. This keeps a persistent cursor instead and only ever
// moves it forward, draining the backlog proportionally: far behind → catch up fast,
// nearly caught up → glide. The cursor is a ref so a re-render can't rewind it.
//
// It never delays FINISHED text: a completed message, a replayed transcript, or reduced
// motion all snap to full immediately. The only thing being smoothed is the live tail.

/** Above this, snap. Markdown re-parses on every revealed frame, and a huge message is
 *  both expensive to re-parse and long past the point where the reveal reads as typing. */
const MAX_SMOOTH = 8000
/** Backlog is drained over roughly this many ms, so the reveal tracks the stream. */
const DRAIN_MS = 220
/** Floor so a nearly-caught-up tail still advances instead of crawling. */
const MIN_RATE = 0.04
/** Markdown parsing and layout are the expensive part of streaming. Thirty visual
 * updates per second stays fluid while leaving alternate frames free for scrolling. */
const MIN_FRAME_MS = 32

const reducedMotion = (): boolean =>
  typeof window !== 'undefined' &&
  window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true

export function useSmoothText(text: string, streaming: boolean): string {
  const [shown, setShown] = useState(text)
  const cursor = useRef(text.length)

  useEffect(() => {
    // A message can be replaced wholesale (history replay, an edit): never let the
    // cursor sit beyond the text it indexes into.
    if (cursor.current > text.length) cursor.current = text.length

    if (!streaming || reducedMotion() || text.length > MAX_SMOOTH) {
      cursor.current = text.length
      setShown(text)
      return
    }

    let raf = 0
    let last = performance.now()
    const tick = (now: number): void => {
      if (now - last < MIN_FRAME_MS) {
        raf = requestAnimationFrame(tick)
        return
      }
      const dt = Math.min(now - last, 100) // a backgrounded tab must not lurch on return
      last = now
      const backlog = text.length - cursor.current
      if (backlog > 0) {
        const rate = Math.max(MIN_RATE, backlog / DRAIN_MS) // chars per ms
        cursor.current = Math.min(text.length, cursor.current + rate * dt)
        setShown(text.slice(0, Math.floor(cursor.current)))
      }
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [text, streaming])

  return shown
}
