import { useEffect, useRef } from 'react'

export function TabMarqueeLabel({
  children,
  className = ''
}: {
  children: string
  className?: string
}): JSX.Element {
  const viewportRef = useRef<HTMLSpanElement>(null)
  const textRef = useRef<HTMLSpanElement>(null)

  useEffect(() => {
    const viewport = viewportRef.current
    const text = textRef.current
    if (!viewport || !text) return
    const measure = (): void => {
      const distance = Math.max(0, text.scrollWidth - viewport.clientWidth)
      viewport.classList.toggle('is-overflowing', distance > 1)
      viewport.style.setProperty('--workspace-tab-marquee-distance', `${-distance}px`)
      viewport.style.setProperty(
        '--workspace-tab-marquee-duration',
        `${Math.max(1800, distance * 34)}ms`
      )
    }
    if (typeof ResizeObserver === 'undefined') {
      measure()
      return
    }
    const observer = new ResizeObserver(measure)
    observer.observe(viewport)
    observer.observe(text)
    measure()
    return () => observer.disconnect()
  }, [children])

  return (
    <span ref={viewportRef} className={`workspace-tab-marquee ${className}`}>
      <span ref={textRef} className="workspace-tab-marquee-text">
        {children}
      </span>
    </span>
  )
}
