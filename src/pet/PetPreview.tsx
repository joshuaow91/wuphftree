import { useEffect, useRef } from 'react'
import type { PetSprite } from './sprites'

// Draws a pet's idle frame, scaled to fit `size`, centered. Used in the picker.
export function PetPreview({ sprite, size = 52 }: { sprite: PetSprite; size?: number }) {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const c = ref.current
    if (!c) return
    const ctx = c.getContext('2d')
    if (!ctx) return
    const dpr = window.devicePixelRatio || 1
    c.width = size * dpr
    c.height = size * dpr
    ctx.imageSmoothingEnabled = false
    ctx.clearRect(0, 0, c.width, c.height)

    if (sprite.image && sprite.imageWH) {
      const img = new Image()
      img.onload = (): void => {
        const s = Math.max(
          1,
          Math.min((c.width - 8) / sprite.imageWH!.w, (c.height - 8) / sprite.imageWH!.h)
        )
        const w = sprite.imageWH!.w * s
        const h = sprite.imageWH!.h * s
        ctx.imageSmoothingEnabled = false
        ctx.drawImage(img, (c.width - w) / 2, (c.height - h) / 2, w, h)
      }
      img.src = sprite.image
      return
    }
    if (!sprite.frames) return
    const rows = sprite.frames.idle
    const cols = Math.max(...rows.map((r) => r.length))
    const scale = Math.max(1, Math.floor((size - 8) / Math.max(cols, rows.length)))
    const p = scale * dpr
    const ox = (c.width - cols * p) / 2
    const oy = (c.height - rows.length * p) / 2
    for (let r = 0; r < rows.length; r++) {
      for (let col = 0; col < rows[r].length; col++) {
        const color = sprite.palette[rows[r][col]]
        if (!color) continue
        ctx.fillStyle = color
        ctx.fillRect(Math.round(ox + col * p), Math.round(oy + r * p), Math.ceil(p), Math.ceil(p))
      }
    }
  }, [sprite, size])
  return <canvas ref={ref} style={{ width: size, height: size }} className="pet-preview" />
}
