import type { CSSProperties } from 'react'

// Ported from AIcss "orbs" by @kvnkld (aicss.dev), lattice family, variant S2 ("wave").
//
// Nine dots on a 3×3 grid at a 6px pitch. One keyframe (a swell to 1.18× and back) runs
// on every cell; the only per-cell difference is a delay derived from x+y, so a broad
// band crosses the grid on the diagonal. The spread (1500ms) is close to the wave's own
// duration (1700ms), which is what makes the sweep read as continuous — the far corner
// restarts as the near one does — rather than as nine dots blinking in turn.
//
// Replaces the G3 globe: 40 projected dots resolved to a smudge at the 16px the working
// line actually renders at. Nine dots on a 15px grid stay legible at that size.
//
// Geometry is authored on the original's 28px stage and scaled by --orb-k, so the
// hand-tuned 3px dot and 6px pitch hold at any rendered size.

const STAGE = 28
/** Lattice is N×N. */
const N = 3
/** Centre-to-centre spacing in stage px; the dot size is CSS. */
const PITCH = 6
/** Total delay spread across the diagonal, in ms. */
const SPREAD = 1500

interface Cell {
  key: number
  left: number
  top: number
  delay: number
}

const CELLS: Cell[] = (() => {
  const out: Cell[] = []
  for (let y = 0; y < N; y += 1)
    for (let x = 0; x < N; x += 1)
      out.push({
        key: y * N + x,
        left: x * PITCH,
        top: y * PITCH,
        // x+y is constant along each anti-diagonal, so a whole diagonal lights together.
        delay: ((x + y) / (2 * (N - 1))) * SPREAD
      })
  return out
})()

export function ChatOrb({ size = 16, label }: { size?: number; label?: string }) {
  return (
    <span
      className="cht-orb"
      role="img"
      aria-label={label ?? 'Working'}
      style={{ width: size, height: size, '--orb-k': size / STAGE } as CSSProperties}
    >
      <span className="cht-orb-lattice">
        {CELLS.map((c) => (
          <span
            key={c.key}
            className="cht-orb-cell"
            style={{ left: c.left, top: c.top, animationDelay: `${c.delay}ms` }}
          />
        ))}
      </span>
    </span>
  )
}
