import { useEffect, useRef } from 'react'
import { Search, X } from 'lucide-react'
import { useI18n } from '../i18n'

interface TrackSearchBarProps {
  value: string
  onChange: (value: string) => void
  placeholder: string
  totalCount: number
  filteredCount: number
}

export function TrackSearchBar({
  value,
  onChange,
  placeholder,
  totalCount,
  filteredCount,
}: TrackSearchBarProps) {
  const { t } = useI18n()
  const inputRef = useRef<HTMLInputElement>(null)
  const hasQuery = value.trim().length > 0

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        inputRef.current?.focus()
        inputRef.current?.select()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  return (
    <div className="relative flex items-center">
      <Search className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-[var(--text-tertiary)]" />
      <input
        ref={inputRef}
        type="text"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        className="h-10 w-full rounded-full bg-[var(--bg-surface)] pl-10 pr-28 text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] shadow-[var(--shadow-control)] focus:outline-none focus:ring-2 focus:ring-[var(--border-strong)] transition-shadow"
      />
      <div className="absolute right-3 top-1/2 -translate-y-1/2 flex items-center gap-1.5">
        {hasQuery ? (
          <>
            <span className="rounded-full bg-[var(--bg-control)] px-2 py-0.5 text-[11px] font-medium tabular-nums text-[var(--text-secondary)]">
              {filteredCount} / {totalCount}
            </span>
            <button
              type="button"
              onClick={() => {
                onChange('')
                inputRef.current?.focus()
              }}
              aria-label={t('common.clearSearch')}
              title={t('common.clearSearch')}
              className="flex h-6 w-6 items-center justify-center rounded-full bg-[var(--bg-control)] text-[var(--text-secondary)] hover:bg-[var(--bg-control-hover)] hover:text-[var(--text-primary)] transition-colors"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </>
        ) : (
          <kbd className="pointer-events-none hidden sm:inline-flex items-center pr-1 text-[11px] font-medium tabular-nums text-[var(--text-tertiary)]">
            Ctrl+K
          </kbd>
        )}
      </div>
    </div>
  )
}
