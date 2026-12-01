import { useEffect, useRef } from 'react'
import { petById } from './sprites'

// A pixel-art pet that roams over the whole app. The canvas is pointer-events:none
// so it never blocks anything; it tracks the cursor to stay out of the way, wanders
// to random spots, and hops toward wherever you click.

const SCALE = 6 // css px per sprite pixel (char-grid pets)
const IMG_SCALE = 2.6 // css px per image pixel (image pets)
const SPEED = 52 // px/sec while wandering
const FLEE = 96 // keep at least this far from the cursor
const FRAME_MS = 150
const DRAW_INTERVAL_MS = 1000 / 30

export function PetOverlay({ avatarId }: { avatarId: string }) {
  const canvasRef = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    const sprite = petById(avatarId)
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    // Image sprite (traced art) vs. char-grid sprite (blocky).
    let img: HTMLImageElement | null = null
    if (sprite.image) {
      img = new Image()
      img.src = sprite.image
    }
    const frames = sprite.frames
    const COLS = frames
      ? Math.max(
          ...Object.values(frames)
            .flat()
            .map((r) => r.length)
        )
      : 0
    const ROWS = frames ? Math.max(...Object.values(frames).map((f) => f.length)) : 0
    const wCss = sprite.imageWH ? sprite.imageWH.w * IMG_SCALE : COLS * SCALE
    const hCss = sprite.imageWH ? sprite.imageWH.h * IMG_SCALE : ROWS * SCALE

    let dpr = window.devicePixelRatio || 1
    const resize = (): void => {
      dpr = window.devicePixelRatio || 1
      canvas.width = Math.floor(window.innerWidth * dpr)
      canvas.height = Math.floor(window.innerHeight * dpr)
      canvas.style.width = `${window.innerWidth}px`
      canvas.style.height = `${window.innerHeight}px`
      ctx.imageSmoothingEnabled = false
    }
    resize()

    let x = window.innerWidth * 0.5
    let y = window.innerHeight * 0.55
    let tx = x
    let ty = y
    let facing = 1
    let frame = 0
    let frameT = 0
    let moving = false
    let hop = 0
    let retargetAt = 0
    const cursor = { x: -9999, y: -9999 }

    const clamp = (): void => {
      tx = Math.max(wCss / 2 + 8, Math.min(window.innerWidth - wCss / 2 - 8, tx))
      ty = Math.max(hCss + 40, Math.min(window.innerHeight - 8, ty))
    }
    const pickTarget = (): void => {
      tx = 40 + Math.random() * (window.innerWidth - 80)
      ty = 80 + Math.random() * (window.innerHeight - 140)
      clamp()
    }

    const onMove = (e: MouseEvent): void => {
      cursor.x = e.clientX
      cursor.y = e.clientY
    }
    const onClick = (e: MouseEvent): void => {
      hop = 0.5 // a startled hop
      tx = e.clientX
      ty = e.clientY
      clamp()
      retargetAt = performance.now() + 2600
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('click', onClick)
    window.addEventListener('resize', resize)

    const drawSprite = (rows: string[], ox: number, oy: number): void => {
      const p = SCALE * dpr
      for (let r = 0; r < rows.length; r++) {
        const row = rows[r]
        for (let c = 0; c < row.length; c++) {
          const color = sprite.palette[row[c]]
          if (!color) continue
          const col = facing > 0 ? c : COLS - 1 - c
          ctx.fillStyle = color
          ctx.fillRect(Math.round(ox + col * p), Math.round(oy + r * p), Math.ceil(p), Math.ceil(p))
        }
      }
    }

    let raf = 0
    let last = performance.now()
    let lastDraw = 0
    const tick = (now: number): void => {
      raf = requestAnimationFrame(tick)
      // The pet is decorative. Redrawing a full-window, high-DPI canvas at 60 Hz
      // steals compositor time from the scroll surfaces; 30 Hz still looks fluid.
      if (document.hidden || now - lastDraw < DRAW_INTERVAL_MS) return
      lastDraw = now
      const dt = Math.min(0.05, (now - last) / 1000)
      last = now

      if (now > retargetAt) {
        pickTarget()
        retargetAt = now + 2500 + Math.random() * 3500
      }

      // Stay away from the cursor: if it's close, steer directly away from it.
      const cdx = x - cursor.x
      const cdy = y - cursor.y
      const cdist = Math.hypot(cdx, cdy) || 1
      let fleeing = false
      if (cdist < FLEE) {
        fleeing = true
        tx = x + (cdx / cdist) * 240
        ty = y + (cdy / cdist) * 240
        clamp()
      }

      const dx = tx - x
      const dy = ty - y
      const dist = Math.hypot(dx, dy)
      moving = dist > 4
      if (moving) {
        const sp = SPEED * (fleeing ? 2.6 : 1) * dt
        x += (dx / dist) * sp
        y += (dy / dist) * sp
        if (Math.abs(dx) > 1.5) facing = dx > 0 ? 1 : -1
        frameT += dt * 1000
        if (frameT > FRAME_MS) {
          frameT = 0
          frame ^= 1
        }
      }

      let hopY = 0
      if (hop > 0) {
        hop = Math.max(0, hop - dt)
        hopY = Math.sin((1 - hop / 0.5) * Math.PI) * 12 // clean parabolic hop
      }
      // A small walk bob for image pets (they don't have step frames).
      const bob = moving ? Math.abs(Math.sin(frameT / 90)) * 3 : 0

      ctx.clearRect(0, 0, canvas.width, canvas.height)
      const oy = (y - hCss - hopY - bob) * dpr
      if (img && sprite.imageWH) {
        if (img.complete && img.naturalWidth) {
          const w = wCss * dpr
          const h = hCss * dpr
          ctx.imageSmoothingEnabled = false
          ctx.save()
          ctx.translate(x * dpr, 0)
          if (facing < 0) ctx.scale(-1, 1)
          ctx.drawImage(img, -w / 2, oy, w, h)
          ctx.restore()
        }
      } else if (frames) {
        const rows = moving ? (frame === 0 ? frames.walkA : frames.walkB) : frames.idle
        drawSprite(rows, (x - wCss / 2) * dpr, oy)
      }
    }
    raf = requestAnimationFrame(tick)

    return () => {
      cancelAnimationFrame(raf)
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('click', onClick)
      window.removeEventListener('resize', resize)
    }
  }, [avatarId])

  return <canvas ref={canvasRef} className="pet-overlay" aria-hidden />
}
