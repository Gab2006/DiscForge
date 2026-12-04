import { useCallback, useEffect, useRef, useState } from 'react'
import { ChevronDown, ChevronUp } from 'lucide-react'

interface CustomNumberInputProps {
  id?: string
  value: number
  min: number
  max: number
  step?: number
  fallbackValue?: number
  disabled?: boolean
  ariaLabel?: string
  onChange: (value: number) => void
  className?: string
}

function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n))
}

export function CustomNumberInput({
  id,
  value,
  min,
  max,
  step = 1,
  fallbackValue,
  disabled = false,
  ariaLabel,
  onChange,
  className = '',
}: CustomNumberInputProps) {
  const [draft, setDraft] = useState<string>(() => String(value))
  const [isFocused, setIsFocused] = useState(false)

  const currentRef = useRef<number>(value)
  const delayTimerRef = useRef<number | null>(null)
  const repeatTimerRef = useRef<number | null>(null)
  const windowCleanupRef = useRef<(() => void) | null>(null)
  const usedPointerRef = useRef(false)

  useEffect(() => {
    currentRef.current = value
    if (!isFocused) {
      setDraft(String(value))
    }
  }, [value, isFocused])

  const stopRepeat = useCallback(() => {
    if (delayTimerRef.current !== null) {
      window.clearTimeout(delayTimerRef.current)
      delayTimerRef.current = null
    }
    if (repeatTimerRef.current !== null) {
      window.clearInterval(repeatTimerRef.current)
      repeatTimerRef.current = null
    }
    if (windowCleanupRef.current) {
      windowCleanupRef.current()
      windowCleanupRef.current = null
    }
  }, [])

  useEffect(() => {
    return () => stopRepeat()
  }, [stopRepeat])

  useEffect(() => {
    if (disabled) stopRepeat()
  }, [disabled, stopRepeat])

  const stepBy = useCallback(
    (delta: number): number => {
      const parsed = Number.parseInt(draft, 10)
      const base = Number.isFinite(parsed) ? parsed : currentRef.current
      const next = clamp(base + delta, min, max)
      currentRef.current = next
      setDraft(String(next))
      if (next !== value || draft !== String(next)) {
        onChange(next)
      }
      return next
    },
    [draft, max, min, onChange, value]
  )

  const stepFromRef = useCallback(
    (delta: number): boolean => {
      const next = clamp(currentRef.current + delta, min, max)
      const changed = next !== currentRef.current
      currentRef.current = next
      setDraft(String(next))
      onChange(next)
      return changed && next > min && next < max
    },
    [max, min, onChange]
  )

  const handleStepPointerDown = (
    e: React.PointerEvent<HTMLButtonElement>,
    direction: 1 | -1
  ) => {
    if (disabled || e.button !== 0) return
    e.preventDefault()
    usedPointerRef.current = true
    stopRepeat()

    const delta = direction * (e.shiftKey ? step * 10 : step)
    const parsed = Number.parseInt(draft, 10)
    if (Number.isFinite(parsed)) {
      currentRef.current = parsed
    }

    const canContinue = stepFromRef(delta)
    if (!canContinue) return

    const onGlobalPointerEnd = () => stopRepeat()
    window.addEventListener('pointerup', onGlobalPointerEnd, true)
    window.addEventListener('pointercancel', onGlobalPointerEnd, true)
    window.addEventListener('blur', onGlobalPointerEnd)
    windowCleanupRef.current = () => {
      window.removeEventListener('pointerup', onGlobalPointerEnd, true)
      window.removeEventListener('pointercancel', onGlobalPointerEnd, true)
      window.removeEventListener('blur', onGlobalPointerEnd)
    }

    delayTimerRef.current = window.setTimeout(() => {
      repeatTimerRef.current = window.setInterval(() => {
        if (!stepFromRef(delta)) {
          stopRepeat()
        }
      }, 55)
    }, 360)
  }

  const handleStepClick = (
    e: React.MouseEvent<HTMLButtonElement>,
    direction: 1 | -1
  ) => {
    if (usedPointerRef.current) {
      usedPointerRef.current = false
      return
    }
    if (disabled) return
    const delta = direction * (e.shiftKey ? step * 10 : step)
    stepBy(delta)
  }

  const commitDraft = useCallback((): { committed: number; adjusted: boolean } => {
    const trimmed = draft.trim()
    const parsed = Number.parseInt(trimmed, 10)
    if (!trimmed || !Number.isFinite(parsed)) {
      const fallback = clamp(fallbackValue ?? value, min, max)
      currentRef.current = fallback
      setDraft(String(fallback))
      if (fallback !== value) onChange(fallback)
      return { committed: fallback, adjusted: fallback !== value }
    }
    const clamped = clamp(parsed, min, max)
    const adjusted = clamped !== parsed
    currentRef.current = clamped
    setDraft(String(clamped))
    if (clamped !== value) {
      onChange(clamped)
    }
    return { committed: clamped, adjusted }
  }, [draft, fallbackValue, max, min, onChange, value])

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const digitsOnly = e.target.value.replace(/\D+/g, '')
    setDraft(digitsOnly)
    if (!digitsOnly) return
    const parsed = Number.parseInt(digitsOnly, 10)
    if (Number.isFinite(parsed) && parsed >= min && parsed <= max) {
      currentRef.current = parsed
      onChange(parsed)
    }
  }

  const handleInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (disabled) return
    const multiplier = e.shiftKey ? 10 : 1
    if (e.key === 'ArrowUp') {
      e.preventDefault()
      stepBy(step * multiplier)
    } else if (e.key === 'ArrowDown') {
      e.preventDefault()
      stepBy(-step * multiplier)
    } else if (e.key === 'PageUp') {
      e.preventDefault()
      stepBy(step * 10)
    } else if (e.key === 'PageDown') {
      e.preventDefault()
      stepBy(-step * 10)
    } else if (e.key === 'Enter') {
      const { adjusted } = commitDraft()
      if (adjusted) {
        e.preventDefault()
      }
    }
  }

  const parsedDraft = Number.parseInt(draft, 10)
  const effectiveNum = Number.isFinite(parsedDraft) ? parsedDraft : value
  const atMin = effectiveNum <= min
  const atMax = effectiveNum >= max

  return (
    <div
      className={`input-apple flex h-9 w-full items-center overflow-hidden squircle-md ${
        disabled
          ? 'opacity-45 pointer-events-none cursor-not-allowed'
          : 'hover:border-[var(--border-strong)]/60'
      } ${className}`}
    >
      <input
        id={id}
        type="text"
        inputMode="numeric"
        role="spinbutton"
        aria-label={ariaLabel}
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuenow={clamp(effectiveNum, min, max)}
        disabled={disabled}
        value={draft}
        onFocus={(e) => {
          setIsFocused(true)
          e.currentTarget.select()
        }}
        onBlur={() => {
          setIsFocused(false)
          commitDraft()
        }}
        onChange={handleInputChange}
        onKeyDown={handleInputKeyDown}
        className="h-full min-w-0 flex-1 bg-transparent pl-3 pr-2 text-xs font-medium text-[var(--text-primary)] tabular-nums focus:outline-none disabled:cursor-not-allowed"
      />

      <div className="mr-1 flex w-6 shrink-0 flex-col justify-center gap-px self-stretch py-[3px]">
        <button
          type="button"
          tabIndex={-1}
          disabled={disabled || atMax}
          aria-label={ariaLabel ? `Aumenta ${ariaLabel}` : 'Aumenta valore'}
          onPointerDown={(e) => handleStepPointerDown(e, 1)}
          onPointerUp={stopRepeat}
          onPointerLeave={stopRepeat}
          onPointerCancel={stopRepeat}
          onClick={(e) => handleStepClick(e, 1)}
          className="group flex flex-1 items-center justify-center rounded-[6px] text-[var(--text-secondary)] transition-colors duration-150 hover:bg-[var(--bg-control)] hover:text-[var(--text-primary)] active:bg-[var(--bg-control-hover)] focus:outline-none disabled:opacity-30 disabled:pointer-events-none"
        >
          <ChevronUp className="h-3 w-3 stroke-[2.25] transition-transform duration-100 group-active:scale-90" />
        </button>
        <button
          type="button"
          tabIndex={-1}
          disabled={disabled || atMin}
          aria-label={ariaLabel ? `Riduci ${ariaLabel}` : 'Riduci valore'}
          onPointerDown={(e) => handleStepPointerDown(e, -1)}
          onPointerUp={stopRepeat}
          onPointerLeave={stopRepeat}
          onPointerCancel={stopRepeat}
          onClick={(e) => handleStepClick(e, -1)}
          className="group flex flex-1 items-center justify-center rounded-[6px] text-[var(--text-secondary)] transition-colors duration-150 hover:bg-[var(--bg-control)] hover:text-[var(--text-primary)] active:bg-[var(--bg-control-hover)] focus:outline-none disabled:opacity-30 disabled:pointer-events-none"
        >
          <ChevronDown className="h-3 w-3 stroke-[2.25] transition-transform duration-100 group-active:scale-90" />
        </button>
      </div>
    </div>
  )
}

