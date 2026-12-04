import { useEffect, useId, useRef, useState } from 'react'
import { AnimatePresence, m } from 'framer-motion'
import { useI18n } from '../i18n'
import type { AppSettings } from '../types'
import { APPLE_EASE } from '../utils/motion'

interface CdCapacityDiscProps {
  bitrate: AppSettings['bitrate']
  sampleRate: AppSettings['sample_rate']
  cdCapacityMb: number
}

function useAnimatedCounter(target: number, durationMs = 460): number {
  const [display, setDisplay] = useState(target)
  const currentRef = useRef(target)
  const prevTargetRef = useRef(target)
  const rafRef = useRef<number | null>(null)

  useEffect(() => {
    const prevTarget = prevTargetRef.current
    if (prevTarget === target) return
    prevTargetRef.current = target

    const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    if (reducedMotion) {
      currentRef.current = target
      setDisplay(target)
      return
    }

    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current)
    }

    const from = currentRef.current
    const startTime = performance.now()

    const tick = (now: number) => {
      const elapsed = now - startTime
      const t = Math.min(1, elapsed / durationMs)
      const eased = 1 - Math.pow(1 - t, 3)
      const next = Math.round(from + (target - from) * eased)
      currentRef.current = next
      setDisplay(next)

      if (t < 1) {
        rafRef.current = window.requestAnimationFrame(tick)
      } else {
        currentRef.current = target
        setDisplay(target)
        rafRef.current = null
      }
    }

    rafRef.current = window.requestAnimationFrame(tick)

    return () => {
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current)
        rafRef.current = null
      }
    }
  }, [target, durationMs])

  useEffect(() => {
    return () => {
      if (rafRef.current !== null) window.cancelAnimationFrame(rafRef.current)
    }
  }, [])

  return display
}

export function CdCapacityDisc({
  bitrate,
  sampleRate,
  cdCapacityMb,
}: CdCapacityDiscProps) {
  const { t } = useI18n()
  const [hovered, setHovered] = useState(false)
  const uid = useId().replace(/:/g, '')
  const maskId = `cd-hole-mask-${uid}`
  const gradId = `cd-metal-grad-${uid}`
  const glintId = `cd-glint-grad-${uid}`

  const safeCapacity = cdCapacityMb || 700
  const bitrateKbps = Number(bitrate) || 320
  // 48 kHz adds slight MP3 frame/resampling overhead (~2%) compared to 44.1 kHz CD standard
  const sampleRateFactor = sampleRate === 48000 ? 1.02 : 1.0
  const mbPerMin = (bitrateKbps * sampleRateFactor * 60) / 8000
  const estimatedMinutes = Math.max(1, Math.floor(safeCapacity / mbPerMin))
  const estimatedTracks = Math.max(1, Math.floor(estimatedMinutes / 4))

  const displayTracks = useAnimatedCounter(estimatedTracks)
  const displayMinutes = useAnimatedCounter(estimatedMinutes)

  return (
    <div className="squircle-md border border-[var(--border-hairline)] bg-[var(--bg-surface-muted)] px-3.5 py-2.5 flex items-center gap-3.5">
      {/* Realistic CD Disc with overlaid estimate */}
      <button
        type="button"
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
        onFocus={() => setHovered(true)}
        onBlur={() => setHovered(false)}
        aria-label={
          hovered
            ? `${t('cd.audioCdLabel', { min: estimatedMinutes })}`
            : `${t('settings.cdEstimateTitle', { mb: safeCapacity })}: ~${estimatedTracks} ${t('settings.cdEstimateTracksUnit')}, ~${estimatedMinutes} ${t('settings.cdEstimateMinutesUnit')}`
        }
        className="group relative h-[88px] w-[88px] shrink-0 rounded-full flex items-center justify-center cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--border-strong)] transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] hover:scale-[1.04]"
      >
        <svg
          viewBox="0 0 120 120"
          className="h-full w-full drop-shadow-[0_2px_6px_rgba(0,0,0,0.18)]"
          aria-hidden="true"
        >
          <defs>
            {/* Mask cuts a true spindle hole in the center of the CD */}
            <mask id={maskId}>
              <rect x="0" y="0" width="120" height="120" fill="white" />
              <circle cx="60" cy="60" r="10.5" fill="black" />
            </mask>

            {/* Metallic brushed silver disc gradient matching classic CD look */}
            <linearGradient id={gradId} x1="15%" y1="10%" x2="85%" y2="90%">
              <stop offset="0%" stopColor="#B8BEC9" />
              <stop offset="28%" stopColor="#E4E7ED" />
              <stop offset="50%" stopColor="#F8F9FB" />
              <stop offset="72%" stopColor="#D3D8E2" />
              <stop offset="100%" stopColor="#AEB5C2" />
            </linearGradient>

            {/* Subtle diagonal optical reflection sweep */}
            <linearGradient id={glintId} x1="0%" y1="100%" x2="100%" y2="0%">
              <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0" />
              <stop offset="42%" stopColor="#FFFFFF" stopOpacity="0.06" />
              <stop offset="50%" stopColor="#FFFFFF" stopOpacity="0.45" />
              <stop offset="58%" stopColor="#FFFFFF" stopOpacity="0.06" />
              <stop offset="100%" stopColor="#FFFFFF" stopOpacity="0" />
            </linearGradient>
          </defs>

          <g mask={`url(#${maskId})`}>
            {/* Main metallic CD body */}
            <circle
              cx="60"
              cy="60"
              r="56"
              fill={`url(#${gradId})`}
              stroke="#8A919E"
              strokeWidth="1.8"
            />

            {/* Optical reflection band */}
            <circle
              cx="60"
              cy="60"
              r="55"
              fill={`url(#${glintId})`}
              className="origin-center transition-transform duration-500 ease-[cubic-bezier(0.22,1,0.36,1)] group-hover:rotate-18"
            />

            {/* Subtle outer & inner data track rings */}
            <circle
              cx="60"
              cy="60"
              r="51.5"
              fill="none"
              stroke="#7A818E"
              strokeWidth="0.5"
              strokeOpacity="0.28"
            />
            <circle
              cx="60"
              cy="60"
              r="24"
              fill="#D9DDE5"
              fillOpacity="0.35"
              stroke="#8A919E"
              strokeWidth="1.6"
            />
          </g>

          {/* Center spindle hole rim */}
          <circle
            cx="60"
            cy="60"
            r="10.5"
            fill="none"
            stroke="#8A919E"
            strokeWidth="1.8"
          />
        </svg>

        {/* Overlaid estimate pill ("in sovraimpressione") */}
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
          <div className="rounded-full border border-black/15 bg-zinc-950/78 px-2 py-0.5 backdrop-blur-md shadow-[0_2px_8px_rgba(0,0,0,0.28)]">
            <AnimatePresence mode="wait" initial={false}>
              {hovered ? (
                <m.div
                  key="minutes-view"
                  initial={{ opacity: 0, scale: 0.9 }}
                  animate={{ opacity: 1, scale: 1 }}
                  exit={{ opacity: 0, scale: 0.9 }}
                  transition={{ duration: 0.15, ease: APPLE_EASE }}
                  className="flex items-baseline gap-1 leading-none"
                >
                  <span className="font-mono text-[12px] font-bold tracking-tight tabular-nums text-white">
                    ~{displayMinutes}
                  </span>
                  <span className="text-[8.5px] font-semibold uppercase tracking-wider text-zinc-300">
                    {t('settings.cdEstimateMinutesUnit')}
                  </span>
                </m.div>
              ) : (
                <m.div
                  key="tracks-view"
                  initial={{ opacity: 0, scale: 0.9 }}
                  animate={{ opacity: 1, scale: 1 }}
                  exit={{ opacity: 0, scale: 0.9 }}
                  transition={{ duration: 0.15, ease: APPLE_EASE }}
                  className="flex items-baseline gap-1 leading-none"
                >
                  <span className="font-mono text-[12px] font-bold tracking-tight tabular-nums text-white">
                    ~{displayTracks}
                  </span>
                  <span className="text-[8.5px] font-semibold uppercase tracking-wider text-zinc-300">
                    {t('settings.cdEstimateTracksUnit')}
                  </span>
                </m.div>
              )}
            </AnimatePresence>
          </div>
        </div>
      </button>

      {/* Companion info stack */}
      <div className="min-w-0 flex-1 space-y-1">
        <div className="text-xs font-semibold text-[var(--text-primary)] tabular-nums truncate">
          {t('settings.cdEstimateTitle', { mb: safeCapacity })}
        </div>
        <div className="font-mono text-[11px] tabular-nums text-[var(--text-secondary)]">
          {bitrate} kbps · {(sampleRate / 1000).toFixed(1).replace(/\.0$/, '')} kHz
        </div>
      </div>
    </div>
  )
}
