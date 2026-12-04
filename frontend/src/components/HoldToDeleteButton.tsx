import { useCallback, useEffect, useRef, useState } from 'react'
import { Trash2 } from 'lucide-react'
import { useI18n } from '../i18n'

interface HoldToDeleteButtonProps {
  idleLabel?: string
  holdingLabel?: string
  durationMs?: number
  disabled?: boolean
  onConfirm: () => void | Promise<void>
  className?: string
  innerClassName?: string
  iconClassName?: string
  title?: string
}

export function HoldToDeleteButton({
  idleLabel,
  holdingLabel,
  durationMs = 2000,
  disabled = false,
  onConfirm,
  className = '',
  innerClassName = 'px-2.5 h-8 text-xs font-medium justify-center',
  iconClassName = 'h-3.5 w-3.5',
  title,
}: HoldToDeleteButtonProps) {
  const { t } = useI18n()
  const resolvedIdleLabel = idleLabel ?? t('common.delete')
  const resolvedHoldingLabel = holdingLabel ?? t('common.hold')
  const resolvedTitle = title ?? t('common.holdToDeleteTitle')
  const [holding, setHolding] = useState(false)
  const fillLayerRef = useRef<HTMLSpanElement | null>(null)
  const rafRef = useRef<number | null>(null)
  const startTimeRef = useRef<number>(0)
  const activeRef = useRef(false)
  const onConfirmRef = useRef(onConfirm)
  onConfirmRef.current = onConfirm

  const resetFillVisual = useCallback((smooth: boolean) => {
    const el = fillLayerRef.current
    if (!el) return
    el.style.transition = smooth ? 'clip-path 160ms ease-out' : 'none'
    el.style.clipPath = 'inset(0 100% 0 0)'
  }, [])

  const cancelHold = useCallback(() => {
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current)
      rafRef.current = null
    }
    if (activeRef.current) {
      activeRef.current = false
      setHolding(false)
    }
    resetFillVisual(true)
  }, [resetFillVisual])

  useEffect(() => {
    if (disabled) {
      cancelHold()
    }
  }, [disabled, cancelHold])

  useEffect(() => {
    return () => {
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current)
      }
    }
  }, [])

  const startHold = useCallback(() => {
    if (disabled || activeRef.current) return
    activeRef.current = true
    setHolding(true)
    startTimeRef.current = performance.now()
    resetFillVisual(false)

    const tick = (now: number) => {
      if (!activeRef.current) return
      const elapsed = now - startTimeRef.current
      const progress = Math.min(1, Math.max(0, elapsed / durationMs))
      const el = fillLayerRef.current
      if (el) {
        const rightInset = Math.max(0, (1 - progress) * 100)
        el.style.clipPath = `inset(0 ${rightInset.toFixed(2)}% 0 0)`
      }
      if (progress >= 1) {
        activeRef.current = false
        rafRef.current = null
        setHolding(false)
        resetFillVisual(false)
        void onConfirmRef.current()
        return
      }
      rafRef.current = window.requestAnimationFrame(tick)
    }

    rafRef.current = window.requestAnimationFrame(tick)
  }, [disabled, durationMs, resetFillVisual])

  const labelContent = (
    <span className="inline-grid place-items-center tabular-nums">
      <span
        className={`[grid-area:1/1] whitespace-nowrap transition-opacity duration-100 ${
          holding ? 'opacity-0' : 'opacity-100'
        }`}
      >
        {resolvedIdleLabel}
      </span>
      <span
        aria-hidden={!holding}
        className={`[grid-area:1/1] whitespace-nowrap transition-opacity duration-100 ${
          holding ? 'opacity-100' : 'opacity-0'
        }`}
      >
        {resolvedHoldingLabel}
      </span>
    </span>
  )

  return (
    <button
      type="button"
      disabled={disabled}
      title={resolvedTitle}
      aria-label={t('common.holdToDeleteAria', { label: resolvedIdleLabel })}
      onPointerDown={(e) => {
        if (e.button !== 0 || disabled) return
        e.preventDefault()
        startHold()
      }}
      onPointerUp={cancelHold}
      onPointerLeave={cancelHold}
      onPointerCancel={cancelHold}
      onBlur={cancelHold}
      onKeyDown={(e) => {
        if ((e.key === 'Enter' || e.key === ' ') && !e.repeat) {
          e.preventDefault()
          startHold()
        }
      }}
      onKeyUp={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          cancelHold()
        }
      }}
      className={`relative inline-flex overflow-hidden select-none transition-transform duration-100 ${
        holding ? 'scale-[0.98]' : ''
      } disabled:opacity-45 disabled:pointer-events-none ${className}`}
    >
      {/* Base layer */}
      <span className={`relative z-10 inline-flex w-full items-center gap-1.5 ${innerClassName}`}>
        <Trash2 className={`${iconClassName} shrink-0`} />
        {labelContent}
      </span>

      {/* Sweeping solid-red fill overlay clipped cleanly left-to-right at 60fps */}
      <span
        ref={fillLayerRef}
        aria-hidden="true"
        style={{ clipPath: 'inset(0 100% 0 0)' }}
        className={`pointer-events-none absolute inset-0 z-20 inline-flex w-full items-center gap-1.5 bg-[var(--sem-error-solid)] text-white ${innerClassName}`}
      >
        <Trash2 className={`${iconClassName} shrink-0`} />
        {labelContent}
      </span>
    </button>
  )
}
