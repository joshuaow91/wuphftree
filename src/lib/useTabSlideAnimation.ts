import { useLayoutEffect, useRef } from 'react'

export function useTabSlideAnimation<T extends string | number>(
  order: readonly T[]
): {
  register: (key: T, node: HTMLElement | null) => void
  capture: () => void
} {
  const nodes = useRef(new Map<T, HTMLElement>())
  const previousRects = useRef(new Map<T, DOMRect>())

  useLayoutEffect(() => {
    const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    for (const key of order) {
      const node = nodes.current.get(key)
      const previous = previousRects.current.get(key)
      if (!node || !previous) continue
      const current = node.getBoundingClientRect()
      const x = previous.left - current.left
      if (reduceMotion || Math.abs(x) < 1) continue
      node.animate?.([{ transform: `translateX(${x}px)` }, { transform: 'translateX(0)' }], {
        duration: 150,
        easing: 'cubic-bezier(0.2, 0, 0, 1)'
      })
    }
    previousRects.current.clear()
  }, [order])

  return {
    register: (key, node) => {
      if (node) nodes.current.set(key, node)
      else nodes.current.delete(key)
    },
    capture: () => {
      previousRects.current = new Map(
        Array.from(nodes.current, ([key, node]) => [key, node.getBoundingClientRect()])
      )
    }
  }
}
