import { useCallback, useEffect, useRef, useState } from 'react'
import { AnimatePresence, m } from 'framer-motion'
import { Music2, Pause, Play, Volume1, Volume2, VolumeX, X } from 'lucide-react'
import { formatDuration } from '../api'
import { useI18n } from '../i18n'
import type { AudioPreviewTrack } from '../types'
import { APPLE_EASE } from '../utils/motion'

export const PLAYER_VOLUME_STORAGE_KEY = 'discforge.player_volume'

export function getSavedPlayerVolume(): number {
  try {
    const raw = localStorage.getItem(PLAYER_VOLUME_STORAGE_KEY)
    if (raw !== null) {
      const parsed = Number.parseFloat(raw)
      if (Number.isFinite(parsed) && parsed >= 0 && parsed <= 1) {
        return parsed
      }
    }
  } catch {
    // Ignore storage errors
  }
  return 0.85
}

function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n))
}

interface ScrubSliderProps {
  value: number
  max: number
  disabled?: boolean
  ariaLabel: string
  ariaValueText?: string
  step?: number
  alwaysShowThumb?: boolean
  onChangeStart?: () => void
  onChange: (next: number) => void
  onChangeEnd?: (next: number) => void
  className?: string
}

function ScrubSlider({
  value,
  max,
  disabled = false,
  ariaLabel,
  ariaValueText,
  step = 1,
  alwaysShowThumb = false,
  onChangeStart,
  onChange,
  onChangeEnd,
  className = '',
}: ScrubSliderProps) {
  const trackRef = useRef<HTMLDivElement | null>(null)
  const [dragging, setDragging] = useState(false)
  const cleanupRef = useRef<(() => void) | null>(null)
  const latestValueRef = useRef(value)

  useEffect(() => {
    return () => {
      cleanupRef.current?.()
    }
  }, [])

  const computeValueAt = useCallback(
    (clientX: number): number => {
      const el = trackRef.current
      if (!el || max <= 0) return 0
      const rect = el.getBoundingClientRect()
      if (rect.width <= 0) return 0
      const ratio = clamp((clientX - rect.left) / rect.width, 0, 1)
      return ratio * max
    },
    [max]
  )

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (disabled || e.button !== 0 || max <= 0) return
    e.preventDefault()
    cleanupRef.current?.()
    setDragging(true)
    onChangeStart?.()

    const initial = computeValueAt(e.clientX)
    latestValueRef.current = initial
    onChange(initial)

    const handleMove = (ev: PointerEvent) => {
      const next = computeValueAt(ev.clientX)
      latestValueRef.current = next
      onChange(next)
    }

    const handleEnd = () => {
      setDragging(false)
      cleanupRef.current?.()
      cleanupRef.current = null
      onChangeEnd?.(latestValueRef.current)
    }

    window.addEventListener('pointermove', handleMove)
    window.addEventListener('pointerup', handleEnd, true)
    window.addEventListener('pointercancel', handleEnd, true)
    window.addEventListener('blur', handleEnd)
    cleanupRef.current = () => {
      window.removeEventListener('pointermove', handleMove)
      window.removeEventListener('pointerup', handleEnd, true)
      window.removeEventListener('pointercancel', handleEnd, true)
      window.removeEventListener('blur', handleEnd)
    }
  }

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (disabled || max <= 0) return
    let next: number | null = null
    if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
      next = clamp(value + step, 0, max)
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
      next = clamp(value - step, 0, max)
    } else if (e.key === 'Home') {
      next = 0
    } else if (e.key === 'End') {
      next = max
    }
    if (next !== null) {
      e.preventDefault()
      onChange(next)
      onChangeEnd?.(next)
    }
  }

  const pct = max > 0 ? clamp((value / max) * 100, 0, 100) : 0

  return (
    <div
      ref={trackRef}
      role="slider"
      tabIndex={disabled ? -1 : 0}
      aria-label={ariaLabel}
      aria-valuemin={0}
      aria-valuemax={max}
      aria-valuenow={Math.round(value * 100) / 100}
      aria-valuetext={ariaValueText}
      aria-disabled={disabled}
      onPointerDown={handlePointerDown}
      onKeyDown={handleKeyDown}
      className={`group/slider relative flex h-4 items-center select-none touch-none focus:outline-none ${
        disabled ? 'opacity-40 cursor-not-allowed' : 'cursor-pointer'
      } ${className}`}
    >
      <div className="relative h-1 w-full rounded-full bg-[var(--bg-control)] transition-[height] duration-150 group-hover/slider:h-1.5">
        <div
          className="h-full rounded-full bg-[var(--text-primary)]"
          style={{ width: `${pct}%` }}
        />
        <span
          aria-hidden="true"
          className={`pointer-events-none absolute top-1/2 -translate-y-1/2 -translate-x-1/2 h-2.5 w-2.5 rounded-full bg-[var(--text-primary)] shadow-[var(--shadow-control)] transition-[opacity,transform] duration-150 ${
            alwaysShowThumb || dragging
              ? 'opacity-100 scale-100'
              : 'opacity-0 scale-75 group-hover/slider:opacity-100 group-hover/slider:scale-100 group-focus-visible/slider:opacity-100 group-focus-visible/slider:scale-100'
          }`}
          style={{ left: `${pct}%` }}
        />
      </div>
    </div>
  )
}

interface AudioPlayerBarProps {
  track: AudioPreviewTrack
  audioRef: React.RefObject<HTMLAudioElement | null>
  isPlaying: boolean
  onTogglePlay: () => void
  onClose: () => void
}

export function AudioPlayerBar({
  track,
  audioRef,
  isPlaying,
  onTogglePlay,
  onClose,
}: AudioPlayerBarProps) {
  const { t } = useI18n()
  const [currentTime, setCurrentTime] = useState(0)
  const [duration, setDuration] = useState(0)
  const [volume, setVolume] = useState<number>(() => getSavedPlayerVolume())
  const [muted, setMuted] = useState(false)
  const isSeekingRef = useRef(false)
  const lastNonZeroVolumeRef = useRef<number>(volume > 0 ? volume : 0.85)

  // Reset timeline counters when switching tracks
  useEffect(() => {
    const audio = audioRef.current
    if (!audio) return
    setCurrentTime(audio.currentTime || 0)
    setDuration(Number.isFinite(audio.duration) ? audio.duration : 0)
  }, [audioRef, track.src])

  // Keep audio element volume synced immediately
  useEffect(() => {
    const audio = audioRef.current
    if (!audio) return
    const effective = muted ? 0 : volume
    audio.volume = effective
    audio.muted = muted
  }, [audioRef, muted, volume, track.src])

  // Listen to native media events + drive 60fps progress only while playing
  useEffect(() => {
    const audio = audioRef.current
    if (!audio) return

    const syncMetadata = () => {
      setDuration(Number.isFinite(audio.duration) ? audio.duration : 0)
    }
    const syncTime = () => {
      if (!isSeekingRef.current) {
        setCurrentTime(audio.currentTime || 0)
      }
    }
    const handleEnded = () => {
      setCurrentTime(Number.isFinite(audio.duration) ? audio.duration : 0)
    }

    audio.addEventListener('loadedmetadata', syncMetadata)
    audio.addEventListener('durationchange', syncMetadata)
    audio.addEventListener('timeupdate', syncTime)
    audio.addEventListener('ended', handleEnded)

    let rafId: number | null = null
    const pump = () => {
      if (!isSeekingRef.current) {
        setCurrentTime(audio.currentTime || 0)
      }
      if (isPlaying && !audio.paused) {
        rafId = window.requestAnimationFrame(pump)
      } else {
        rafId = null
      }
    }

    if (isPlaying) {
      rafId = window.requestAnimationFrame(pump)
    }

    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId)
      audio.removeEventListener('loadedmetadata', syncMetadata)
      audio.removeEventListener('durationchange', syncMetadata)
      audio.removeEventListener('timeupdate', syncTime)
      audio.removeEventListener('ended', handleEnded)
    }
  }, [audioRef, isPlaying, track.src])

  const handleSeekStart = () => {
    isSeekingRef.current = true
  }

  const handleSeekMove = (nextTime: number) => {
    setCurrentTime(nextTime)
  }

  const handleSeekCommit = (nextTime: number) => {
    const audio = audioRef.current
    if (audio && Number.isFinite(nextTime)) {
      audio.currentTime = nextTime
    }
    isSeekingRef.current = false
  }

  const handleVolumeChange = (nextVol: number) => {
    const clamped = clamp(nextVol, 0, 1)
    setVolume(clamped)
    if (clamped > 0) {
      lastNonZeroVolumeRef.current = clamped
      if (muted) setMuted(false)
    }
    try {
      localStorage.setItem(PLAYER_VOLUME_STORAGE_KEY, String(Math.round(clamped * 100) / 100))
    } catch {
      // Ignore storage errors
    }
  }

  const handleToggleMute = () => {
    if (muted || volume === 0) {
      const restore = lastNonZeroVolumeRef.current > 0 ? lastNonZeroVolumeRef.current : 0.85
      setMuted(false)
      if (volume === 0) {
        handleVolumeChange(restore)
      }
    } else {
      lastNonZeroVolumeRef.current = volume
      setMuted(true)
    }
  }

  const displayVol = muted ? 0 : volume
  const VolumeIcon = displayVol === 0 ? VolumeX : displayVol < 0.5 ? Volume1 : Volume2

  return (
    <m.div
      role="region"
      aria-label={t('player.regionLabel')}
      initial={{ opacity: 0, y: 14, scale: 0.97 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={{ opacity: 0, y: 14, scale: 0.97 }}
      transition={{ duration: 0.2, ease: APPLE_EASE }}
      className="pointer-events-none absolute inset-x-0 bottom-4 z-40 flex justify-center px-4"
    >
      <div className="pointer-events-auto glass-floating w-full max-w-[540px] squircle-xl border border-[var(--border-hairline)] px-4 py-3">
        {/* Top Row: Track Info (left), Centered Play/Pause (center), Volume & Close (right) */}
        <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-3">
          <div className="flex min-w-0 items-center gap-3">
            <div className="relative h-10 w-10 shrink-0 overflow-hidden squircle-sm border border-[var(--border-hairline)] bg-[var(--bg-surface-muted)] flex items-center justify-center">
              {track.artwork ? (
                <img
                  src={track.artwork}
                  alt={track.title}
                  className="h-full w-full object-cover"
                />
              ) : (
                <Music2 className="h-4 w-4 text-[var(--text-tertiary)]" />
              )}
            </div>

            <div className="min-w-0 flex-1 leading-tight">
              <div className="truncate text-[13px] font-semibold tracking-[-0.01em] text-[var(--text-primary)]">
                {track.title}
              </div>
              <div className="truncate text-[11px] text-[var(--text-secondary)] mt-0.5">
                {track.artist || t('common.unknownArtist')}
              </div>
            </div>
          </div>

          <m.button
            type="button"
            onClick={onTogglePlay}
            whileTap={{ scale: 0.92 }}
            aria-label={isPlaying ? t('player.pause') : t('player.play')}
            title={isPlaying ? t('player.pauseTitle') : t('player.play')}
            className="btn-primary relative flex h-10 w-10 shrink-0 items-center justify-center rounded-full"
          >
            <AnimatePresence mode="wait" initial={false}>
              {isPlaying ? (
                <m.span
                  key="pause"
                  initial={{ opacity: 0, scale: 0.6, rotate: -18 }}
                  animate={{ opacity: 1, scale: 1, rotate: 0 }}
                  exit={{ opacity: 0, scale: 0.6, rotate: 18 }}
                  transition={{ duration: 0.14, ease: APPLE_EASE }}
                  className="flex items-center justify-center"
                >
                  <Pause className="h-[18px] w-[18px]" />
                </m.span>
              ) : (
                <m.span
                  key="play"
                  initial={{ opacity: 0, scale: 0.6, rotate: 18 }}
                  animate={{ opacity: 1, scale: 1, rotate: 0 }}
                  exit={{ opacity: 0, scale: 0.6, rotate: -18 }}
                  transition={{ duration: 0.14, ease: APPLE_EASE }}
                  className="flex items-center justify-center"
                >
                  <Play className="h-[18px] w-[18px] ml-0.5" />
                </m.span>
              )}
            </AnimatePresence>
          </m.button>

          <div className="flex items-center justify-end gap-1.5">
            <button
              type="button"
              onClick={handleToggleMute}
              aria-label={displayVol === 0 ? t('player.unmute') : t('player.mute')}
              title={t('player.volumeTitle', { pct: Math.round(displayVol * 100) })}
              className="flex h-7 w-7 items-center justify-center squircle-xs text-[var(--text-secondary)] hover:bg-[var(--bg-control)] hover:text-[var(--text-primary)] transition-colors"
            >
              <VolumeIcon className="h-4 w-4" />
            </button>
            <ScrubSlider
              value={displayVol}
              max={1}
              step={0.05}
              alwaysShowThumb
              ariaLabel={t('player.volumeLabel')}
              ariaValueText={`${Math.round(displayVol * 100)}%`}
              onChange={handleVolumeChange}
              className="w-16 sm:w-20"
            />
            <button
              type="button"
              onClick={onClose}
              aria-label={t('player.closePlayer')}
              title={t('player.closePlayer')}
              className="flex h-7 w-7 shrink-0 items-center justify-center squircle-xs text-[var(--text-tertiary)] hover:bg-[var(--bg-control)] hover:text-[var(--text-primary)] transition-colors"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        {/* Bottom Row: Elapsed Time, Progress Seek Bar, Total Duration */}
        <div className="mt-2.5 flex items-center gap-2.5">
          <span className="w-10 shrink-0 text-right font-mono text-[11px] tabular-nums text-[var(--text-secondary)]">
            {formatDuration(currentTime)}
          </span>
          <ScrubSlider
            value={currentTime}
            max={duration}
            disabled={duration <= 0}
            step={5}
            ariaLabel={t('player.seekLabel')}
            ariaValueText={t('player.seekValueText', {
              current: formatDuration(currentTime),
              total: formatDuration(duration),
            })}
            onChangeStart={handleSeekStart}
            onChange={handleSeekMove}
            onChangeEnd={handleSeekCommit}
            className="flex-1"
          />
          <span className="w-10 shrink-0 font-mono text-[11px] tabular-nums text-[var(--text-tertiary)]">
            {duration > 0 ? formatDuration(duration) : '--:--'}
          </span>
        </div>
      </div>
    </m.div>
  )
}
