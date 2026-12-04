import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { AnimatePresence, m } from 'framer-motion'
import { Check, ChevronDown } from 'lucide-react'
import { APPLE_EASE } from '../utils/motion'

export interface SelectOption<T extends string | number> {
  value: T
  label: string
}

interface CustomSelectProps<T extends string | number> {
  value: T
  options: SelectOption<T>[]
  onChange: (value: T) => void
  className?: string
  ariaLabel?: string
}

export function CustomSelect<T extends string | number>({
  value,
  options,
  onChange,
  className = 'w-full',
  ariaLabel,
}: CustomSelectProps<T>) {
  const [open, setOpen] = useState(false)
  const [openUpward, setOpenUpward] = useState(false)
  const [focusedIndex, setFocusedIndex] = useState<number>(() =>
    Math.max(0, options.findIndex((o) => o.value === value))
  )
  const containerRef = useRef<HTMLDivElement | null>(null)
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const listboxId = useId()

  const selectedOption = options.find((o) => o.value === value) ?? options[0]

  useLayoutEffect(() => {
    if (!open || !containerRef.current) return
    const rect = containerRef.current.getBoundingClientRect()
    const estimatedHeight = options.length * 36 + 16
    const spaceBelow = window.innerHeight - rect.bottom
    const spaceAbove = rect.top
    setOpenUpward(spaceBelow < estimatedHeight && spaceAbove > spaceBelow)
  }, [open, options.length])

  useEffect(() => {
    if (!open) return
    const handlePointerDown = (e: PointerEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false)
      }
    }
    const handleResizeOrBlur = () => setOpen(false)
    window.addEventListener('pointerdown', handlePointerDown, true)
    window.addEventListener('resize', handleResizeOrBlur)
    window.addEventListener('blur', handleResizeOrBlur)
    return () => {
      window.removeEventListener('pointerdown', handlePointerDown, true)
      window.removeEventListener('resize', handleResizeOrBlur)
      window.removeEventListener('blur', handleResizeOrBlur)
    }
  }, [open])

  const handleToggle = () => {
    setOpen((prev) => {
      const next = !prev
      if (next) {
        setFocusedIndex(Math.max(0, options.findIndex((o) => o.value === value)))
      }
      return next
    })
  }

  const handleSelect = (nextValue: T) => {
    onChange(nextValue)
    setOpen(false)
    triggerRef.current?.focus()
  }

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (!open) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Enter' || e.key === ' ') {
        e.preventDefault()
        setFocusedIndex(Math.max(0, options.findIndex((o) => o.value === value)))
        setOpen(true)
      }
      return
    }

    switch (e.key) {
      case 'Escape':
        e.preventDefault()
        setOpen(false)
        triggerRef.current?.focus()
        break
      case 'ArrowDown':
        e.preventDefault()
        setFocusedIndex((prev) => (prev + 1) % options.length)
        break
      case 'ArrowUp':
        e.preventDefault()
        setFocusedIndex((prev) => (prev - 1 + options.length) % options.length)
        break
      case 'Home':
        e.preventDefault()
        setFocusedIndex(0)
        break
      case 'End':
        e.preventDefault()
        setFocusedIndex(options.length - 1)
        break
      case 'Enter':
      case ' ':
        e.preventDefault()
        if (options[focusedIndex]) {
          handleSelect(options[focusedIndex].value)
        }
        break
      case 'Tab':
        setOpen(false)
        break
    }
  }

  return (
    <div
      ref={containerRef}
      onKeyDown={handleKeyDown}
      className={`relative ${className}`}
    >
      <button
        ref={triggerRef}
        type="button"
        role="combobox"
        aria-expanded={open}
        aria-haspopup="listbox"
        aria-controls={open ? listboxId : undefined}
        aria-label={ariaLabel}
        onClick={handleToggle}
        className={`input-apple flex h-9 w-full items-center justify-between gap-2 squircle-md px-3 text-left text-xs tabular-nums transition-all ${
          open
            ? 'border-[var(--border-strong)] shadow-[0_0_0_3px_var(--selection-row-bg)]'
            : 'hover:border-[var(--border-strong)]/60'
        }`}
      >
        <span className="truncate font-medium text-[var(--text-primary)]">
          {selectedOption?.label ?? ''}
        </span>
        <ChevronDown
          className={`h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)] transition-transform duration-200 ${
            open ? 'rotate-180 text-[var(--text-primary)]' : ''
          }`}
        />
      </button>

      <AnimatePresence>
        {open && (
          <m.div
            id={listboxId}
            role="listbox"
            initial={{ opacity: 0, y: openUpward ? 4 : -4, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: openUpward ? 4 : -4, scale: 0.98 }}
            transition={{ duration: 0.14, ease: APPLE_EASE }}
            className={`glass-menu absolute left-0 right-0 z-50 squircle-md border border-[var(--border-hairline)] p-1.5 ${
              openUpward ? 'bottom-full mb-1.5 origin-bottom' : 'top-full mt-1.5 origin-top'
            }`}
          >
            <div className="space-y-0.5 max-h-60 overflow-y-auto overscroll-contain">
              {options.map((opt, idx) => {
                const isSelected = opt.value === value
                const isFocused = idx === focusedIndex
                return (
                  <button
                    key={String(opt.value)}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    onMouseEnter={() => setFocusedIndex(idx)}
                    onClick={() => handleSelect(opt.value)}
                    className={`flex w-full items-center justify-between gap-2.5 squircle-sm px-2.5 py-2 text-left text-xs tabular-nums transition-colors ${
                      isSelected
                        ? 'bg-[var(--bg-control)] text-[var(--text-primary)] font-medium'
                        : isFocused
                          ? 'bg-[var(--bg-control)]/60 text-[var(--text-primary)]'
                          : 'text-[var(--text-secondary)] hover:bg-[var(--bg-control)]/60 hover:text-[var(--text-primary)]'
                    }`}
                  >
                    <span className="truncate">{opt.label}</span>
                    {isSelected && (
                      <Check className="h-3.5 w-3.5 shrink-0 text-[var(--text-primary)]" />
                    )}
                  </button>
                )
              })}
            </div>
          </m.div>
        )}
      </AnimatePresence>
    </div>
  )
}

