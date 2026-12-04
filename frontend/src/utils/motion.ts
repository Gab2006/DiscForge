import { useEffect, useRef } from 'react'
import Lenis from 'lenis'
import type { Transition, Variants } from 'framer-motion'

export const APPLE_EASE: [number, number, number, number] = [0.22, 1, 0.36, 1]

export const SPRING_SNAPPY: Transition = {
  type: 'spring',
  stiffness: 460,
  damping: 36,
  mass: 0.75,
}

export const SPRING_GENTLE: Transition = {
  type: 'spring',
  stiffness: 280,
  damping: 30,
}

export const tabTransitionVariants: Variants = {
  initial: { opacity: 0, y: 6 },
  animate: {
    opacity: 1,
    y: 0,
    transition: { duration: 0.14, ease: APPLE_EASE },
  },
}

export const modalBackdropVariants: Variants = {
  initial: { opacity: 0 },
  animate: { opacity: 1, transition: { duration: 0.16, ease: 'easeOut' } },
  exit: { opacity: 0, transition: { duration: 0.14, ease: 'easeIn' } },
}

export const modalPanelVariants: Variants = {
  initial: { opacity: 0, y: 10, scale: 0.98 },
  animate: {
    opacity: 1,
    y: 0,
    scale: 1,
    transition: { duration: 0.2, ease: APPLE_EASE },
  },
  exit: {
    opacity: 0,
    y: 8,
    scale: 0.98,
    transition: { duration: 0.14, ease: 'easeIn' },
  },
}

export const collapseBannerVariants: Variants = {
  initial: { opacity: 0, y: -6, scale: 0.99 },
  animate: {
    opacity: 1,
    y: 0,
    scale: 1,
    transition: { duration: 0.18, ease: APPLE_EASE },
  },
  exit: {
    opacity: 0,
    y: -6,
    scale: 0.99,
    transition: { duration: 0.12, ease: 'easeIn' },
  },
}

export const selectionBarVariants: Variants = {
  initial: {
    opacity: 0,
    y: -8,
    scale: 0.985,
  },
  animate: {
    opacity: 1,
    y: 0,
    scale: 1,
    transition: { duration: 0.16, ease: APPLE_EASE },
  },
  exit: {
    opacity: 0,
    y: -6,
    scale: 0.985,
    transition: { duration: 0.12, ease: 'easeIn' },
  },
}

export function cardEnterTransition(index: number): Transition {
  if (index >= 12) return { duration: 0 }
  return {
    duration: 0.16,
    delay: index * 0.014,
    ease: APPLE_EASE,
  }
}

interface UseLenisContainerOptions {
  onScroll?: (scroll: number) => void
  paused?: boolean
  duration?: number
}

/**
 * Attach a Lenis smooth-scroll instance to an internal overflow-y-auto wrapper/content pair.
 * Drives rAF on demand only while scrolling so idle frames cost 0 CPU/GPU.
 */
export function useLenisContainer<TWrapper extends HTMLElement = HTMLDivElement>(
  options: UseLenisContainerOptions = {}
) {
  const wrapperRef = useRef<TWrapper | null>(null)
  const contentRef = useRef<HTMLDivElement | null>(null)
  const lenisRef = useRef<Lenis | null>(null)
  const onScrollRef = useRef(options.onScroll)
  onScrollRef.current = options.onScroll
  const rafControlRef = useRef<{ kick: () => void; stop: () => void } | null>(null)

  useEffect(() => {
    const wrapper = wrapperRef.current
    const content = contentRef.current
    if (!wrapper || !content) return

    const instance = new Lenis({
      wrapper,
      content,
      eventsTarget: wrapper,
      autoRaf: false,
      duration: options.duration ?? 0.52,
      easing: (t) => Math.min(1, 1.001 - Math.pow(2, -10 * t)),
      smoothWheel: true,
      wheelMultiplier: 1.05,
      allowNestedScroll: true,
      respectReducedMotion: true,
    })

    let rafId: number | null = null
    let idleFrames = 0
    let wakingFromIdle = false

    const syncIdleClock = (targetNow: number) => {
      // Seed `time` just behind the current rAF timestamp so resuming after idle
      // advances ~1 frame (~16.7ms) instead of dumping the whole idle gap into frame 1.
      const seedTime = Math.max(0, targetNow - 16.67)
      instance.time = seedTime
      const nested = (
        instance as unknown as { nestedInstances?: Set<{ time: number }> }
      ).nestedInstances
      if (nested) {
        for (const child of nested) {
          child.time = seedTime
        }
      }
    }

    const stopRaf = () => {
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId)
        rafId = null
      }
      wakingFromIdle = false
    }

    const tick = (now: number) => {
      if (wakingFromIdle) {
        wakingFromIdle = false
        syncIdleClock(now)
      }
      instance.raf(now)
      if (instance.isScrolling) {
        idleFrames = 0
        rafId = window.requestAnimationFrame(tick)
      } else if (idleFrames < 3) {
        idleFrames += 1
        rafId = window.requestAnimationFrame(tick)
      } else {
        rafId = null
      }
    }

    const kickRaf = () => {
      if (instance.isStopped) return
      idleFrames = 0
      if (rafId === null) {
        wakingFromIdle = true
        rafId = window.requestAnimationFrame(tick)
      }
    }

    const origScrollTo = instance.scrollTo.bind(instance)
    instance.scrollTo = ((target, scrollOpts) => {
      origScrollTo(target, scrollOpts)
      if (scrollOpts?.immediate) {
        const now = performance.now()
        instance.time = now
        instance.raf(now)
      } else {
        kickRaf()
      }
    }) as typeof instance.scrollTo

    rafControlRef.current = { kick: kickRaf, stop: stopRaf }
    lenisRef.current = instance

    const unsubscribeScroll = instance.on('scroll', (ev) => {
      onScrollRef.current?.(ev.scroll)
    })
    const unsubscribeVirtual = instance.on('virtual-scroll', kickRaf)
    wrapper.addEventListener('wheel', kickRaf, { passive: true })
    wrapper.addEventListener('scroll', kickRaf, { passive: true })

    return () => {
      stopRaf()
      rafControlRef.current = null
      wrapper.removeEventListener('wheel', kickRaf)
      wrapper.removeEventListener('scroll', kickRaf)
      unsubscribeVirtual()
      unsubscribeScroll()
      instance.destroy()
      lenisRef.current = null
    }
  }, [options.duration])

  useEffect(() => {
    const lenis = lenisRef.current
    if (!lenis) return
    if (options.paused) {
      lenis.stop()
      rafControlRef.current?.stop()
    } else {
      lenis.start()
    }
  }, [options.paused])

  return { wrapperRef, contentRef, lenisRef }
}
