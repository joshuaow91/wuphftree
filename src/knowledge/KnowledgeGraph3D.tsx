import { useEffect, useRef, useState } from 'react'
import type { RepoKnowledge } from '@shared/types'

// A 3D force-directed constellation of the repos and how they relate. Nodes
// settle into a cloud, the whole thing slow-orbits (drag to spin), depth drives
// size/opacity, and hovering a repo lights up its connections. Pure canvas —
// perspective projection by hand, no 3D library.

interface Node {
  repo: RepoKnowledge
  x: number
  y: number
  z: number
  vx: number
  vy: number
  vz: number
  deg: number
  hue: number
  // per-frame projected values
  sx: number
  sy: number
  depth: number
  scale: number
}

const STACK_HUE: [RegExp, number][] = [
  [/spring|java|kotlin/i, 28], // amber
  [/react|typescript|vite|next/i, 200], // cyan
  [/node|express|nest/i, 140], // green
  [/python|django|flask/i, 48], // yellow
  [/rust|go\b/i, 12], // red-orange
  [/mongo|postgres|sql|db/i, 270], // violet
  [/electron/i, 190]
]
function hueFor(stack: string): number {
  for (const [re, h] of STACK_HUE) if (re.test(stack)) return h
  return 210
}

export function KnowledgeGraph3D({
  graph,
  onSelect,
  selected
}: {
  graph: RepoKnowledge[]
  onSelect: (repo: RepoKnowledge | null) => void
  selected: RepoKnowledge | null
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const [hover, setHover] = useState<string | null>(null)
  const stateRef = useRef({
    nodes: [] as Node[],
    edges: [] as [number, number][],
    rotX: -0.35,
    rotY: 0,
    autoY: 0.0022,
    dragging: false,
    lastX: 0,
    lastY: 0,
    hover: null as string | null,
    selected: null as string | null,
    stars: [] as { x: number; y: number; z: number; s: number; ph: number; hue: number }[],
    nebula: [] as {
      x: number
      y: number
      z: number
      r: number
      hue: number
      dx: number
      dy: number
    }[],
    t: 0
  })

  // Build the node/edge graph and seed a 3D layout whenever the data changes.
  useEffect(() => {
    const idx = new Map(graph.map((r, i) => [r.name, i]))
    const nodes: Node[] = graph.map((r, i) => {
      const t = (i / Math.max(1, graph.length)) * Math.PI * 2
      const r0 = 120 + (i % 3) * 30
      return {
        repo: r,
        x: Math.cos(t) * r0 + (Math.random() - 0.5) * 40,
        y: (Math.random() - 0.5) * 180,
        z: Math.sin(t) * r0 + (Math.random() - 0.5) * 40,
        vx: 0,
        vy: 0,
        vz: 0,
        deg: 0,
        hue: hueFor(r.stack),
        sx: 0,
        sy: 0,
        depth: 0,
        scale: 1
      }
    })
    const edges: [number, number][] = []
    graph.forEach((r, i) =>
      r.related.forEach((rel) => {
        const j = idx.get(rel)
        if (j != null && j !== i && !edges.some((e) => e[0] === j && e[1] === i)) {
          edges.push([i, j])
          nodes[i].deg++
          nodes[j].deg++
        }
      })
    )
    // Settle with a quick force sim: repulsion + edge springs + centering.
    for (let iter = 0; iter < 260; iter++) {
      for (let a = 0; a < nodes.length; a++) {
        const na = nodes[a]
        for (let b = a + 1; b < nodes.length; b++) {
          const nb = nodes[b]
          let dx = na.x - nb.x,
            dy = na.y - nb.y,
            dz = na.z - nb.z
          let d2 = dx * dx + dy * dy + dz * dz || 1
          const f = 26000 / d2
          const d = Math.sqrt(d2)
          dx /= d
          dy /= d
          dz /= d
          na.vx += dx * f
          na.vy += dy * f
          na.vz += dz * f
          nb.vx -= dx * f
          nb.vy -= dy * f
          nb.vz -= dz * f
        }
        na.vx -= na.x * 0.012
        na.vy -= na.y * 0.012
        na.vz -= na.z * 0.012
      }
      for (const [a, b] of edges) {
        const na = nodes[a],
          nb = nodes[b]
        const dx = nb.x - na.x,
          dy = nb.y - na.y,
          dz = nb.z - na.z
        const d = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1
        const f = (d - 150) * 0.02
        na.vx += (dx / d) * f
        na.vy += (dy / d) * f
        na.vz += (dz / d) * f
        nb.vx -= (dx / d) * f
        nb.vy -= (dy / d) * f
        nb.vz -= (dz / d) * f
      }
      for (const n of nodes) {
        n.x += n.vx * 0.02
        n.y += n.vy * 0.02
        n.z += n.vz * 0.02
        n.vx *= 0.82
        n.vy *= 0.82
        n.vz *= 0.82
      }
    }
    stateRef.current.nodes = nodes
    stateRef.current.edges = edges

    // A galaxy behind the graph: a rotating starfield + a few drifting nebula clouds.
    if (stateRef.current.stars.length === 0) {
      const stars = []
      // halo — sparse stars on a big sphere shell
      for (let i = 0; i < 380; i++) {
        const u = Math.random() * 2 - 1
        const th = Math.random() * Math.PI * 2
        const rr = 900 + Math.random() * 1000
        const sq = Math.sqrt(1 - u * u)
        stars.push({
          x: Math.cos(th) * sq * rr,
          y: u * rr,
          z: Math.sin(th) * sq * rr,
          s: 0.4 + Math.random() * 1.3,
          ph: Math.random() * Math.PI * 2,
          hue: Math.random() < 0.7 ? 210 : Math.random() < 0.5 ? 265 : 30
        })
      }
      // galactic disk — dense band, flattened onto a plane and tilted, so it
      // reads as a milky-way arm sweeping through when you orbit.
      const tilt = 0.5
      for (let i = 0; i < 900; i++) {
        const th = Math.random() * Math.PI * 2
        const rad = 200 + Math.pow(Math.random(), 0.6) * 1300
        const dx = Math.cos(th) * rad
        const dz = Math.sin(th) * rad
        const dy = (Math.random() - 0.5) * 90 * (1 - rad / 1600) // thin, thinner outward
        stars.push({
          x: dx,
          y: dy * Math.cos(tilt) - dz * Math.sin(tilt),
          z: dy * Math.sin(tilt) + dz * Math.cos(tilt),
          s: 0.4 + Math.random() * 1.6,
          ph: Math.random() * Math.PI * 2,
          hue: Math.random() < 0.6 ? 210 : Math.random() < 0.5 ? 40 : 280
        })
      }
      stateRef.current.stars = stars
      stateRef.current.nebula = [
        { x: -260, y: -120, z: -200, r: 520, hue: 265, dx: 0.06, dy: 0.03 },
        { x: 300, y: 160, z: -120, r: 460, hue: 205, dx: -0.05, dy: 0.04 },
        { x: 40, y: -220, z: 260, r: 400, hue: 320, dx: 0.03, dy: -0.05 },
        { x: -160, y: 240, z: 180, r: 380, hue: 190, dx: -0.04, dy: -0.02 }
      ]
    }
  }, [graph])

  useEffect(() => {
    stateRef.current.selected = selected?.name ?? null
  }, [selected])
  useEffect(() => {
    stateRef.current.hover = hover
  }, [hover])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')!
    // Offscreen bloom buffer: bright cores are drawn here, blurred, then added
    // back over the crisp frame for a real glow.
    const bloom = document.createElement('canvas')
    const bctx = bloom.getContext('2d')!
    const shooters: { x: number; y: number; vx: number; vy: number; life: number; hue: number }[] =
      []
    let raf = 0
    let W = 0,
      H = 0,
      dpr = 1
    const resize = (): void => {
      const r = canvas.getBoundingClientRect()
      dpr = window.devicePixelRatio || 1
      W = r.width
      H = r.height
      canvas.width = W * dpr
      canvas.height = H * dpr
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      bloom.width = Math.max(1, Math.floor(W / 2))
      bloom.height = Math.max(1, Math.floor(H / 2))
    }
    resize()
    const ro = new ResizeObserver(resize)
    ro.observe(canvas)

    const draw = (): void => {
      const s = stateRef.current
      if (!s.dragging) s.rotY += s.autoY
      const cx = W / 2,
        cy = H / 2
      const focal = 620
      const cosY = Math.cos(s.rotY),
        sinY = Math.sin(s.rotY)
      const cosX = Math.cos(s.rotX),
        sinX = Math.sin(s.rotX)

      // project (with a subtle breathing drift so it never looks frozen)
      for (let ni = 0; ni < s.nodes.length; ni++) {
        const n = s.nodes[ni]
        const bx = n.x + Math.sin(s.t * 0.5 + ni) * 3
        const by = n.y + Math.cos(s.t * 0.45 + ni * 1.3) * 3
        const bz = n.z + Math.sin(s.t * 0.4 + ni * 0.7) * 3
        let x = bx * cosY - bz * sinY
        let z = bx * sinY + bz * cosY
        let y = by * cosX - z * sinX
        z = by * sinX + z * cosX
        const p = focal / (focal + z)
        n.sx = cx + x * p
        n.sy = cy + y * p
        n.depth = z
        n.scale = p
      }
      const order = [...s.nodes].sort((a, b) => a.depth - b.depth)

      s.t += 0.016
      bctx.setTransform(1, 0, 0, 1, 0, 0)
      bctx.clearRect(0, 0, bloom.width, bloom.height)
      bctx.scale(0.5, 0.5)

      // deep-space ground
      ctx.clearRect(0, 0, W, H)
      const space = ctx.createRadialGradient(cx, cy, 0, cx, cy, Math.max(W, H) * 0.75)
      space.addColorStop(0, 'rgba(14,16,32,1)')
      space.addColorStop(1, 'rgba(4,5,14,1)')
      ctx.fillStyle = space
      ctx.fillRect(0, 0, W, H)

      // galactic core — a luminous heart at the projected origin
      ctx.globalCompositeOperation = 'lighter'
      {
        let z = 0
        const p0 = focal / (focal + z)
        const coreR = 240 * p0
        const gc = ctx.createRadialGradient(cx, cy, 0, cx, cy, coreR)
        gc.addColorStop(0, 'hsla(45, 80%, 80%, 0.10)')
        gc.addColorStop(0.3, 'hsla(35, 85%, 65%, 0.06)')
        gc.addColorStop(0.7, 'hsla(280, 70%, 55%, 0.03)')
        gc.addColorStop(1, 'hsla(0,0%,0%,0)')
        ctx.fillStyle = gc
        ctx.beginPath()
        ctx.arc(cx, cy, coreR, 0, Math.PI * 2)
        ctx.fill()
      }

      // nebula clouds — big soft blobs, drifting and projected so they parallax
      for (const n of s.nebula) {
        const px = n.x + Math.sin(s.t * 0.2 + n.hue) * 30 * n.dx * 6
        const py = n.y + Math.cos(s.t * 0.18 + n.hue) * 30 * n.dy * 6
        let x = px * cosY - n.z * sinY
        let z = px * sinY + n.z * cosY
        let y = py * cosX - z * sinX
        z = py * sinX + z * cosX
        const p = focal / (focal + z)
        const sx = cx + x * p
        const sy = cy + y * p
        const rr = n.r * p
        const g = ctx.createRadialGradient(sx, sy, 0, sx, sy, rr)
        g.addColorStop(0, `hsla(${n.hue}, 70%, 55%, 0.10)`)
        g.addColorStop(0.5, `hsla(${n.hue}, 70%, 50%, 0.04)`)
        g.addColorStop(1, 'hsla(0,0%,0%,0)')
        ctx.fillStyle = g
        ctx.beginPath()
        ctx.arc(sx, sy, rr, 0, Math.PI * 2)
        ctx.fill()
      }

      // starfield — rotates with the scene, twinkles
      for (const st of s.stars) {
        let x = st.x * cosY - st.z * sinY
        let z = st.x * sinY + st.z * cosY
        let y = st.y * cosX - z * sinX
        z = st.y * sinX + z * cosX
        if (focal + z <= 1) continue
        const p = focal / (focal + z)
        const sx = cx + x * p
        const sy = cy + y * p
        if (sx < -10 || sx > W + 10 || sy < -10 || sy > H + 10) continue
        const tw = 0.5 + 0.5 * Math.sin(s.t * 2 + st.ph)
        const a = (0.15 + tw * 0.55) * Math.min(1, p * 1.3)
        ctx.fillStyle = `hsla(${st.hue}, 70%, 88%, ${a})`
        ctx.beginPath()
        ctx.arc(sx, sy, st.s * p, 0, Math.PI * 2)
        ctx.fill()
      }

      // shooting stars — rare bright streaks with a fading tail
      if (Math.random() < 0.0032 && shooters.length < 2) {
        const edge = Math.random()
        const sx0 = edge * W
        const sy0 = Math.random() * H * 0.45
        const ang = Math.PI * (0.12 + Math.random() * 0.16) + (edge > 0.5 ? Math.PI * 0.66 : 0)
        const sp = 2.2 + Math.random() * 1.8
        shooters.push({
          x: sx0,
          y: sy0,
          vx: Math.cos(ang) * sp * (edge > 0.5 ? -1 : 1),
          vy: Math.sin(ang) * sp,
          life: 1,
          hue: Math.random() < 0.5 ? 205 : 280
        })
      }
      for (let i = shooters.length - 1; i >= 0; i--) {
        const sh = shooters[i]
        sh.x += sh.vx
        sh.y += sh.vy
        sh.life -= 0.0045
        if (sh.life <= 0 || sh.x < -80 || sh.x > W + 80 || sh.y > H + 80) {
          shooters.splice(i, 1)
          continue
        }
        const tail = 26
        const grad = ctx.createLinearGradient(sh.x, sh.y, sh.x - sh.vx * tail, sh.y - sh.vy * tail)
        grad.addColorStop(0, `hsla(${sh.hue}, 90%, 88%, ${sh.life})`)
        grad.addColorStop(1, `hsla(${sh.hue}, 90%, 88%, 0)`)
        ctx.strokeStyle = grad
        ctx.lineWidth = 1.2
        ctx.beginPath()
        ctx.moveTo(sh.x, sh.y)
        ctx.lineTo(sh.x - sh.vx * tail, sh.y - sh.vy * tail)
        ctx.stroke()
        ctx.fillStyle = `hsla(${sh.hue}, 100%, 92%, ${sh.life * 0.8})`
        ctx.beginPath()
        ctx.arc(sh.x, sh.y, 1.4, 0, Math.PI * 2)
        ctx.fill()
      }
      ctx.globalCompositeOperation = 'source-over'

      const active = s.hover ?? s.selected
      const neighbors = new Set<string>()
      if (active) {
        for (const [a, b] of s.edges) {
          if (s.nodes[a].repo.name === active) neighbors.add(s.nodes[b].repo.name)
          if (s.nodes[b].repo.name === active) neighbors.add(s.nodes[a].repo.name)
        }
      }

      // edges
      ctx.lineWidth = 1
      for (const [a, b] of s.edges) {
        const na = s.nodes[a],
          nb = s.nodes[b]
        const depthA = (na.scale + nb.scale) / 2
        const on = !active || na.repo.name === active || nb.repo.name === active
        const alpha = on ? 0.06 + depthA * 0.22 : 0.03
        const grad = ctx.createLinearGradient(na.sx, na.sy, nb.sx, nb.sy)
        grad.addColorStop(0, `hsla(${na.hue}, 80%, 65%, ${alpha})`)
        grad.addColorStop(1, `hsla(${nb.hue}, 80%, 65%, ${alpha})`)
        ctx.strokeStyle = grad
        ctx.lineWidth = on && active ? 1.6 : 1
        ctx.beginPath()
        ctx.moveTo(na.sx, na.sy)
        ctx.lineTo(nb.sx, nb.sy)
        ctx.stroke()
      }

      // nodes (back-to-front)
      for (const n of order) {
        const isActive = n.repo.name === active
        const isNeighbor = neighbors.has(n.repo.name)
        const dim = active && !isActive && !isNeighbor
        const ghost = n.repo.present === false || !n.repo.purpose
        const sat = ghost ? 6 : 90
        const base = 4 + Math.min(10, n.deg * 1.6)
        const r = base * n.scale * (isActive ? 1.5 : 1) * (ghost ? 0.8 : 1)
        const lum = (ghost ? 42 : 55) + n.scale * 15
        const a = (dim ? 0.25 : 0.55 + n.scale * 0.45) * (ghost ? 0.6 : 1)

        const pulse = isActive ? 1 + 0.12 * Math.sin(s.t * 4) : 1
        // bloom (additive)
        ctx.globalCompositeOperation = 'lighter'
        const glow = ctx.createRadialGradient(n.sx, n.sy, 0, n.sx, n.sy, r * 5)
        glow.addColorStop(0, `hsla(${n.hue}, ${sat}%, ${lum}%, ${a * 0.55})`)
        glow.addColorStop(0.4, `hsla(${n.hue}, ${sat}%, ${lum}%, ${a * 0.18})`)
        glow.addColorStop(1, `hsla(${n.hue}, ${sat}%, ${lum}%, 0)`)
        ctx.fillStyle = glow
        ctx.beginPath()
        ctx.arc(n.sx, n.sy, r * 5 * pulse, 0, Math.PI * 2)
        ctx.fill()
        ctx.globalCompositeOperation = 'source-over'

        // core with a bright center
        const core = ctx.createRadialGradient(n.sx - r * 0.3, n.sy - r * 0.3, 0, n.sx, n.sy, r)
        core.addColorStop(0, `hsla(${n.hue}, ${ghost ? 10 : 100}%, ${ghost ? 70 : 92}%, ${a})`)
        core.addColorStop(1, `hsla(${n.hue}, ${sat}%, ${lum + 8}%, ${a})`)
        ctx.fillStyle = core
        ctx.beginPath()
        ctx.arc(n.sx, n.sy, r * pulse, 0, Math.PI * 2)
        ctx.fill()

        // feed the bloom buffer (bright, larger)
        if (!dim && !ghost) {
          bctx.fillStyle = `hsla(${n.hue}, 95%, 75%, ${a * 0.9})`
          bctx.beginPath()
          bctx.arc(n.sx, n.sy, r * 1.6 * pulse, 0, Math.PI * 2)
          bctx.fill()
        }
        // rim — dashed for ghost (not-cloned) repos
        ctx.setLineDash(ghost ? [2, 3] : [])
        ctx.strokeStyle = `hsla(${n.hue}, ${sat}%, ${ghost ? 70 : 85}%, ${dim ? 0.15 : ghost ? 0.4 : 0.6})`
        ctx.lineWidth = 1
        ctx.stroke()
        ctx.setLineDash([])

        if (isActive) {
          ctx.strokeStyle = `hsla(${n.hue}, 100%, 80%, 0.9)`
          ctx.lineWidth = 1.5
          ctx.beginPath()
          ctx.arc(n.sx, n.sy, r + 6, 0, Math.PI * 2)
          ctx.stroke()
          // expanding ripples
          for (let ri = 0; ri < 2; ri++) {
            const rp = (s.t * 0.6 + ri * 0.5) % 1
            ctx.strokeStyle = `hsla(${n.hue}, 100%, 82%, ${(1 - rp) * 0.5})`
            ctx.lineWidth = 1
            ctx.beginPath()
            ctx.arc(n.sx, n.sy, r + 6 + rp * 34, 0, Math.PI * 2)
            ctx.stroke()
          }
        }

        // label — near nodes always, others on activity
        if (n.scale > 0.86 || isActive || isNeighbor) {
          ctx.font = `${isActive ? 12 : 11}px -apple-system, system-ui, sans-serif`
          ctx.fillStyle = `rgba(238,241,251,${dim ? 0.25 : 0.35 + n.scale * 0.55})`
          ctx.textAlign = 'center'
          ctx.fillText(n.repo.name, n.sx, n.sy - r - 7)
        }
      }
      // bloom pass — blur the bright buffer and add it back
      ctx.save()
      ctx.globalCompositeOperation = 'lighter'
      ctx.filter = 'blur(7px)'
      ctx.drawImage(bloom, 0, 0, W, H)
      ctx.filter = 'none'
      ctx.restore()

      // cinematic vignette
      const vig = ctx.createRadialGradient(
        cx,
        cy,
        Math.min(W, H) * 0.35,
        cx,
        cy,
        Math.max(W, H) * 0.72
      )
      vig.addColorStop(0, 'rgba(0,0,0,0)')
      vig.addColorStop(1, 'rgba(2,3,10,0.55)')
      ctx.fillStyle = vig
      ctx.fillRect(0, 0, W, H)

      raf = requestAnimationFrame(draw)
    }
    raf = requestAnimationFrame(draw)

    // interaction
    const pick = (mx: number, my: number): Node | null => {
      let best: Node | null = null
      let bd = 22 * 22
      for (const n of stateRef.current.nodes) {
        const dx = n.sx - mx,
          dy = n.sy - my
        const d = dx * dx + dy * dy
        const rr = (14 + n.deg) * (0.6 + n.scale)
        if (d < Math.max(bd, rr * rr) && n.depth > (best?.depth ?? -Infinity)) {
          if (d < rr * rr) {
            best = n
            bd = d
          }
        }
      }
      return best
    }
    const onMove = (e: MouseEvent): void => {
      const r = canvas.getBoundingClientRect()
      const mx = e.clientX - r.left,
        my = e.clientY - r.top
      const s = stateRef.current
      if (s.dragging) {
        s.rotY += (mx - s.lastX) * 0.008
        s.rotX += (my - s.lastY) * 0.008
        s.rotX = Math.max(-1.4, Math.min(1.4, s.rotX))
        s.lastX = mx
        s.lastY = my
        return
      }
      const hit = pick(mx, my)
      setHover(hit?.repo.name ?? null)
      canvas.style.cursor = hit ? 'pointer' : 'grab'
    }
    const onDown = (e: MouseEvent): void => {
      const r = canvas.getBoundingClientRect()
      const mx = e.clientX - r.left,
        my = e.clientY - r.top
      const hit = pick(mx, my)
      if (hit) {
        onSelect(hit.repo)
        return
      }
      const s = stateRef.current
      s.dragging = true
      s.lastX = mx
      s.lastY = my
      canvas.style.cursor = 'grabbing'
    }
    const onUp = (): void => {
      stateRef.current.dragging = false
      canvas.style.cursor = 'grab'
    }
    canvas.addEventListener('mousemove', onMove)
    canvas.addEventListener('mousedown', onDown)
    window.addEventListener('mouseup', onUp)
    return () => {
      cancelAnimationFrame(raf)
      ro.disconnect()
      canvas.removeEventListener('mousemove', onMove)
      canvas.removeEventListener('mousedown', onDown)
      window.removeEventListener('mouseup', onUp)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  return <canvas ref={canvasRef} className="kg3d-canvas" />
}
