import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { AnimatePresence, m } from 'framer-motion'
import {
  AlertTriangle,
  ArrowLeft,
  ChevronRight,
  Loader2,
  RotateCcw,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react'
import { useI18n } from '../i18n'
import { APPLE_EASE, modalBackdropVariants, modalPanelVariants } from '../utils/motion'

interface ResetConfirmModalProps {
  historyCount: number
  cdTrackCount: number
  jobCount: number
  resetting: boolean
  onConfirm: () => Promise<void>
  onClose: () => void
}

const stepSlideVariants = {
  initial: (dir: 1 | -1) => ({ opacity: 0, x: dir * 12 }),
  animate: {
    opacity: 1,
    x: 0,
    transition: { duration: 0.2, ease: APPLE_EASE },
  },
  exit: (dir: 1 | -1) => ({
    opacity: 0,
    x: dir * -12,
    position: 'absolute' as const,
    top: 0,
    left: 0,
    right: 0,
    pointerEvents: 'none' as const,
    transition: { duration: 0.16, ease: APPLE_EASE },
  }),
}

export function ResetConfirmModal({
  historyCount,
  cdTrackCount,
  jobCount,
  resetting,
  onConfirm,
  onClose,
}: ResetConfirmModalProps) {
  const { t } = useI18n()
  const [step, setStep] = useState<1 | 2>(1)
  const [direction, setDirection] = useState<1 | -1>(1)
  const [bodyHeight, setBodyHeight] = useState<number | null>(null)
  const [enableHeightAnim, setEnableHeightAnim] = useState(false)
  const measureRef = useRef<HTMLDivElement | null>(null)

  const goToStep = (next: 1 | 2) => {
    setDirection(next > step ? 1 : -1)
    setEnableHeightAnim(true)
    setStep(next)
  }

  useLayoutEffect(() => {
    const container = measureRef.current
    if (!container) return
    const activeEl = container.querySelector<HTMLElement>(`[data-step="${step}"]`)
    if (!activeEl) return

    const updateHeight = () => {
      const nextHeight = activeEl.offsetHeight
      if (nextHeight > 0) {
        setBodyHeight(nextHeight)
      }
    }

    updateHeight()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(updateHeight)
    observer.observe(activeEl)
    return () => observer.disconnect()
  }, [step])

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !resetting) {
        onClose()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [resetting, onClose])

  return createPortal(
    <m.div
      variants={modalBackdropVariants}
      initial="initial"
      animate="animate"
      exit="exit"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !resetting) onClose()
      }}
      className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--bg-modal-backdrop)] p-4"
    >
      <m.div
        role="dialog"
        aria-modal="true"
        aria-labelledby="reset-modal-title"
        variants={modalPanelVariants}
        className="glass-modal w-full max-w-md squircle-xl border border-[var(--border-hairline)] overflow-hidden"
      >
        <div className="flex items-start justify-between gap-3 border-b border-[var(--border-hairline)] px-6 py-4">
          <div className="flex items-center gap-3 min-w-0">
            <div
              className={`flex h-9 w-9 shrink-0 items-center justify-center squircle-sm border transition-colors duration-200 ${
                step === 2 ? 'badge-error' : 'badge-warn'
              }`}
            >
              {step === 2 ? (
                <Trash2 className="h-4.5 w-4.5" />
              ) : (
                <AlertTriangle className="h-4.5 w-4.5" />
              )}
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 mb-0.5">
                <span
                  className={`inline-flex items-center squircle-xs px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide tabular-nums transition-colors duration-200 ${
                    step === 2 ? 'badge-error' : 'badge-warn'
                  }`}
                >
                  {t('resetModal.stepBadge', { step })}
                </span>
              </div>
              <h2
                id="reset-modal-title"
                className="text-[15px] font-semibold tracking-[-0.015em] text-[var(--text-primary)]"
              >
                {step === 1
                  ? t('resetModal.titleStep1')
                  : t('resetModal.titleStep2')}
              </h2>
            </div>
          </div>

          <button
            type="button"
            disabled={resetting}
            onClick={onClose}
            aria-label={t('common.closeWindow')}
            className="squircle-sm p-1.5 text-[var(--text-secondary)] hover:bg-[var(--bg-control)] hover:text-[var(--text-primary)] disabled:opacity-40 transition-colors"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <m.div
          animate={bodyHeight !== null ? { height: bodyHeight } : undefined}
          transition={
            enableHeightAnim
              ? { duration: 0.24, ease: APPLE_EASE }
              : { duration: 0 }
          }
          className="relative overflow-hidden"
        >
          <div ref={measureRef} className="relative">
            <AnimatePresence initial={false} custom={direction}>
              {step === 1 ? (
                <m.div
                  key="step-1"
                  data-step="1"
                  custom={direction}
                  variants={stepSlideVariants}
                  initial="initial"
                  animate="animate"
                  exit="exit"
                >
                  <div className="p-6 space-y-4">
                    <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
                      {t('resetModal.intro')}
                    </p>

                    <div className="squircle-md border border-[var(--border-hairline)] bg-[var(--bg-surface-muted)] p-4 space-y-2 text-xs">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[var(--text-secondary)]">{t('resetModal.libraryRow')}</span>
                        <span className="font-mono font-semibold text-[var(--text-primary)] tabular-nums">
                          {historyCount} {historyCount === 1 ? t('common.trackSingular') : t('common.trackPlural')}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[var(--text-secondary)]">{t('resetModal.cdRow')}</span>
                        <span className="font-mono font-semibold text-[var(--text-primary)] tabular-nums">
                          {cdTrackCount} {cdTrackCount === 1 ? t('common.cdTrackSingular') : t('common.cdTrackPlural')}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[var(--text-secondary)]">{t('resetModal.queueRow')}</span>
                        <span className="font-mono font-semibold text-[var(--text-primary)] tabular-nums">
                          {jobCount > 0 ? t('resetModal.queueCount', { count: jobCount }) : t('resetModal.queueCleared')}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[var(--text-secondary)]">{t('resetModal.settingsRow')}</span>
                        <span className="font-mono font-semibold text-[var(--text-primary)]">
                          {t('resetModal.defaults')}
                        </span>
                      </div>

                      <div className="pt-2.5 mt-2 border-t border-[var(--border-hairline)] flex items-start gap-2 text-[11px] text-[var(--text-secondary)]">
                        <ShieldCheck className="h-3.5 w-3.5 shrink-0 mt-0.5 text-[var(--text-primary)]" />
                        <span>
                          {t('resetModal.mp3SafeNoticePrefix')}<code className="text-[var(--text-primary)]">.mp3</code>{t('resetModal.mp3SafeNoticeSuffix')}
                        </span>
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center justify-end gap-2.5 border-t border-[var(--border-hairline)] bg-[var(--bg-surface-muted)]/60 px-6 py-4">
                    <button
                      type="button"
                      onClick={onClose}
                      className="btn-secondary h-9 squircle-md px-3.5 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                    >
                      {t('common.cancel')}
                    </button>
                    <button
                      type="button"
                      onClick={() => goToStep(2)}
                      className="btn-primary inline-flex h-9 items-center gap-1.5 squircle-md px-4 text-xs font-semibold"
                    >
                      <span>{t('common.continue')}</span>
                      <ChevronRight className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </m.div>
              ) : (
                <m.div
                  key="step-2"
                  data-step="2"
                  custom={direction}
                  variants={stepSlideVariants}
                  initial="initial"
                  animate="animate"
                  exit="exit"
                >
                  <div className="p-6 space-y-4">
                    <div className="squircle-md border border-[var(--sem-error-border)] bg-[var(--sem-error-bg)] p-4 space-y-2">
                      <p className="text-xs font-semibold text-[var(--sem-error-fg)]">
                        {t('resetModal.irreversibleTitle')}
                      </p>
                      <p className="text-xs text-[var(--text-primary)] leading-relaxed">
                        {t('resetModal.irreversibleDesc')}
                      </p>
                    </div>
                    <p className="text-[11px] text-[var(--text-secondary)]">
                      {t('resetModal.confirmQuestion')}
                    </p>
                  </div>

                  <div className="flex items-center justify-between gap-2.5 border-t border-[var(--border-hairline)] bg-[var(--bg-surface-muted)]/60 px-6 py-4">
                    <button
                      type="button"
                      disabled={resetting}
                      onClick={() => goToStep(1)}
                      className="btn-secondary inline-flex h-9 items-center gap-1.5 squircle-md px-3 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-40"
                    >
                      <ArrowLeft className="h-3.5 w-3.5" />
                      <span>{t('common.back')}</span>
                    </button>

                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={resetting}
                        onClick={() => void onConfirm()}
                        className="inline-flex h-9 items-center gap-1.5 squircle-md bg-[var(--sem-error-solid)] px-4 text-xs font-semibold text-white shadow-[var(--shadow-control)] hover:brightness-110 active:scale-[0.985] disabled:opacity-50 transition-all"
                      >
                        {resetting ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <RotateCcw className="h-3.5 w-3.5" />
                        )}
                        <span>{resetting ? t('resetModal.resettingBtn') : t('resetModal.confirmBtn')}</span>
                      </button>
                    </div>
                  </div>
                </m.div>
              )}
            </AnimatePresence>
          </div>
        </m.div>
      </m.div>
    </m.div>,
    document.body
  )
}
