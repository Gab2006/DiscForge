import { useEffect, useState } from 'react'
import { m } from 'framer-motion'
import { FolderPlus, Loader2, X } from 'lucide-react'
import { useI18n } from '../i18n'
import { modalBackdropVariants, modalPanelVariants } from '../utils/motion'
import { sanitizeFolderNameClient } from '../utils/cdSelection'

interface CdFolderModalProps {
  trackCount: number
  existingFolderNames: string[]
  maxFolderChars: number
  creating: boolean
  onConfirm: (folderName: string) => void
  onClose: () => void
}

export function CdFolderModal({
  trackCount,
  existingFolderNames,
  maxFolderChars,
  creating,
  onConfirm,
  onClose,
}: CdFolderModalProps) {
  const { t } = useI18n()
  const [name, setName] = useState('')

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !creating) {
        onClose()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [creating, onClose])

  const sanitized = sanitizeFolderNameClient(name, maxFolderChars)
  const conflict = existingFolderNames.find(
    (existing) => existing.toLowerCase() === sanitized.toLowerCase()
  )
  const isValid = sanitized.length > 0 && !conflict

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    if (!isValid || creating) return
    onConfirm(sanitized)
  }

  return (
    <m.div
      variants={modalBackdropVariants}
      initial="initial"
      animate="animate"
      exit="exit"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !creating) onClose()
      }}
      className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--bg-modal-backdrop)] p-4"
    >
      <m.form
        variants={modalPanelVariants}
        onSubmit={handleSubmit}
        className="glass-modal w-full max-w-md squircle-xl border border-[var(--border-hairline)] overflow-hidden"
      >
        <div className="flex items-start justify-between gap-3 border-b border-[var(--border-hairline)] px-6 py-4">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center squircle-sm border border-[var(--border-hairline)] bg-[var(--bg-control)] text-[var(--text-primary)]">
              <FolderPlus className="h-4.5 w-4.5" />
            </div>
            <div>
              <h2 className="text-[15px] font-semibold tracking-[-0.015em] text-[var(--text-primary)]">
                {t('cdFolderModal.title')}
              </h2>
              <p className="text-[11px] text-[var(--text-secondary)]">
                {trackCount === 1
                  ? t('cdFolderModal.subtitleOne', { count: trackCount })
                  : t('cdFolderModal.subtitleMany', { count: trackCount })}
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={creating}
            onClick={onClose}
            className="squircle-sm p-1.5 text-[var(--text-secondary)] hover:bg-[var(--bg-control)] hover:text-[var(--text-primary)] disabled:opacity-40 transition-colors"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="p-6 space-y-2.5">
          <label
            className="block text-xs font-medium text-[var(--text-primary)]"
            htmlFor="cd-folder-name-input"
          >
            {t('cdFolderModal.nameLabel')}
          </label>
          <input
            id="cd-folder-name-input"
            type="text"
            autoFocus
            maxLength={maxFolderChars}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={t('cdFolderModal.placeholder')}
            className="input-apple h-9 w-full squircle-md px-3 text-xs"
          />

          <div className="flex items-center justify-between text-[11px]">
            {conflict ? (
              <span className="text-[var(--sem-dup-fg)] font-medium">
                {t('cdFolderModal.conflictError', { name: conflict })}
              </span>
            ) : sanitized ? (
              <span className="truncate text-[var(--text-secondary)]">
                {t('cdFolderModal.previewLabel')}{' '}
                <span className="font-mono text-[var(--text-primary)]">{sanitized}/</span>
              </span>
            ) : (
              <span className="text-[var(--text-tertiary)]">
                {t('cdFolderModal.sanitizeHint')}
              </span>
            )}
            <span className="shrink-0 tabular-nums text-[var(--text-secondary)]">
              {sanitized.length}/{maxFolderChars}
            </span>
          </div>
        </div>

        <div className="flex items-center justify-end gap-2.5 border-t border-[var(--border-hairline)] bg-[var(--bg-surface-muted)]/60 px-6 py-4">
          <button
            type="button"
            disabled={creating}
            onClick={onClose}
            className="btn-secondary h-9 squircle-md px-3.5 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-40"
          >
            {t('common.cancel')}
          </button>
          <button
            type="submit"
            disabled={!isValid || creating}
            className="btn-primary inline-flex h-9 items-center gap-1.5 squircle-md px-4 text-xs font-semibold disabled:opacity-40"
          >
            {creating ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <FolderPlus className="h-3.5 w-3.5" />
            )}
            <span>{t('cdFolderModal.createBtn')}</span>
          </button>
        </div>
      </m.form>
    </m.div>
  )
}
