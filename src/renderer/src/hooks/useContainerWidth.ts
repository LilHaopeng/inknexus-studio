import { useEffect, useState, type RefObject } from 'react'

/**
 * Observes a container element's pixel width with rAF throttling so
 * sidebar/embedded panels adapt cleanly to their actual container width
 * rather than global viewport breakpoints.
 */
export function useContainerWidth(ref: RefObject<HTMLElement | null>): number {
  const [width, setWidth] = useState<number>(0)

  useEffect(() => {
    const el = ref.current
    if (!el) return

    let rafId: number | null = null
    const measure = () => {
      rafId = null
      const next = Math.round(el.getBoundingClientRect().width)
      setWidth((prev) => (prev === next ? prev : next))
    }

    measure()

    if (typeof ResizeObserver === 'undefined') {
      const onResize = () => {
        if (rafId !== null) return
        rafId = window.requestAnimationFrame(measure)
      }
      window.addEventListener('resize', onResize)
      return () => {
        window.removeEventListener('resize', onResize)
        if (rafId !== null) window.cancelAnimationFrame(rafId)
      }
    }

    const observer = new ResizeObserver((entries) => {
      const entry = entries[0]
      if (!entry) return
      const next = Math.round(entry.contentRect.width)
      if (rafId !== null) window.cancelAnimationFrame(rafId)
      rafId = window.requestAnimationFrame(() => {
        rafId = null
        setWidth((prev) => (prev === next ? prev : next))
      })
    })
    observer.observe(el)

    return () => {
      observer.disconnect()
      if (rafId !== null) window.cancelAnimationFrame(rafId)
    }
  }, [ref])

  return width
}
