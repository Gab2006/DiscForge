import { useEffect, useRef } from 'react'
import { Ban } from 'lucide-react'

interface CheckboxIndicatorProps {
  checked: boolean
  blocked?: boolean
  size?: 'sm' | 'md' | 'lg'
  className?: string
}

const SIZE_CLASSES: Record<NonNullable<CheckboxIndicatorProps['size']>, string> = {
  sm: 'h-4 w-4 rounded-[5px]',
  md: 'h-[18px] w-[18px] rounded-[6px]',
  lg: 'h-5 w-5 rounded-[6px]',
}

const ICON_SIZE_CLASSES: Record<NonNullable<CheckboxIndicatorProps['size']>, string> = {
  sm: 'h-2.5 w-2.5',
  md: 'h-3 w-3',
  lg: 'h-3 w-3',
}

/**
 * Pure CSS GPU-animated checkbox box + SVG checkmark stroke draw/undraw.
 * Avoids mounting per-row Framer Motion instances in long track lists.
 */
export function CheckboxIndicator({
  checked,
  blocked = false,
  size = 'md',
  className = '',
}: CheckboxIndicatorProps) {
  const mountedRef = useRef(false)
  useEffect(() => {
    mountedRef.current = true
  }, [])

  const sizeCls = SIZE_CLASSES[size]
  const iconCls = ICON_SIZE_CLASSES[size]

  return (
    <span
      aria-hidden="true"
      data-checked={checked ? 'true' : 'false'}
      data-blocked={blocked ? 'true' : 'false'}
      data-mounted={mountedRef.current ? 'true' : 'false'}
      className={`cb-indicator relative inline-flex shrink-0 items-center justify-center border ${sizeCls} ${
        blocked
          ? 'border-[var(--sem-dup-border)] bg-[var(--sem-dup-bg)] text-[var(--sem-dup-fg)]'
          : checked
            ? 'border-[var(--cta-primary-bg)] bg-[var(--cta-primary-bg)] text-[var(--cta-primary-fg)]'
            : 'border-[var(--border-control)] bg-[var(--bg-input)] hover:border-[var(--border-strong)]'
      } ${className}`}
    >
      {blocked ? (
        <Ban className={iconCls} />
      ) : (
        <svg viewBox="0 0 12 12" fill="none" className={`cb-check-svg ${iconCls}`}>
          <path
            d="M2.25 6.3L4.8 8.85L9.75 3.45"
            stroke="currentColor"
            strokeWidth={2}
            strokeLinecap="round"
            strokeLinejoin="round"
            className="cb-check-path"
          />
        </svg>
      )}
    </span>
  )
}

interface AnimatedCheckboxProps {
  checked: boolean
  onChange: (checked: boolean) => void
  disabled?: boolean
  size?: 'sm' | 'md' | 'lg'
  className?: string
  ariaLabel?: string
}

/**
 * Accessible animated checkbox wrapping a hidden native input for label & keyboard support.
 */
export function AnimatedCheckbox({
  checked,
  onChange,
  disabled = false,
  size = 'md',
  className = '',
  ariaLabel,
}: AnimatedCheckboxProps) {
  return (
    <span className={`relative inline-flex shrink-0 items-center justify-center ${className}`}>
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        aria-label={ariaLabel}
        onChange={(e) => onChange(e.target.checked)}
        className="peer sr-only"
      />
      <CheckboxIndicator
        checked={checked}
        size={size}
        className="peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-[var(--border-strong)]"
      />
    </span>
  )
}

