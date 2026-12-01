import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { rocketBus, type RocketKind } from '../lib/rocketBus'

// A full-window, pointer-events-none overlay that flies a 🚀 up the screen when a
// dev server launches and tumbles one down when it stops. Each firing spawns a
// transient element (unique key), removed once its ~1.6s animation ends.
interface Shot {
  id: number
  kind: RocketKind
  x: number
}

export function RocketFx() {
  const [shots, setShots] = useState<Shot[]>([])
  const idRef = useRef(0)

  useEffect(
    () =>
      rocketBus.subscribe((kind) => {
        const id = idRef.current++
        // Fly up a lane on the right half (where the server widget lives), down
        // one on the left, so launch/crash read as opposite arcs.
        const x = kind === 'launch' ? 58 + Math.random() * 26 : 16 + Math.random() * 26
        setShots((s) => [...s, { id, kind, x }])
        setTimeout(() => setShots((s) => s.filter((r) => r.id !== id)), 2500)
      }),
    []
  )

  if (!shots.length) return null

  return createPortal(
    <div className="rocket-fx">
      {shots.map((s) => (
        <div key={s.id} className={`rocket ${s.kind}`} style={{ left: `${s.x}%` }}>
          🚀
        </div>
      ))}
    </div>,
    document.body
  )
}
