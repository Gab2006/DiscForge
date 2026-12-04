import { memo, useEffect, useRef, useState } from 'react'
import { AnimatePresence, m } from 'framer-motion'
import { Check, FolderOpen, Globe, Loader2, Moon, RotateCcw, Save, ShieldCheck, Sun } from 'lucide-react'
import { api } from '../api'
import { LOCALE_OPTIONS, useI18n, type Locale } from '../i18n'
import type { AppSettings } from '../types'
import { APPLE_EASE } from '../utils/motion'
import type { ThemeMode } from '../utils/theme'
import { AnimatedCheckbox } from './AnimatedCheckbox'
import { CdCapacityDisc } from './CdCapacityDisc'
import { CustomNumberInput } from './CustomNumberInput'
import { CustomSelect, type SelectOption } from './CustomSelect'
import { ResetConfirmModal } from './ResetConfirmModal'

interface SettingsViewProps {
  settings: AppSettings
  theme: ThemeMode
  locale: Locale
  sidebarCollapsed: boolean
  historyCount: number
  cdTrackCount: number
  jobCount: number
  onThemeChange: (theme: ThemeMode) => void
  onLanguageChange: (locale: Locale) => void
  onSettingsUpdated: (s: AppSettings) => void
  onModalOpenChange?: (open: boolean) => void
  onResetAll: () => Promise<void>
  onNotify: (msg: string, tone?: 'success' | 'error') => void
}

function stripSidebarPref(s: AppSettings): Omit<AppSettings, 'sidebar_collapsed'> {
  const { sidebar_collapsed: _ignored, ...rest } = s
  return rest
}

export const SettingsView = memo(function SettingsView({
  settings,
  theme,
  locale,
  sidebarCollapsed,
  historyCount,
  cdTrackCount,
  jobCount,
  onThemeChange,
  onLanguageChange,
  onSettingsUpdated,
  onModalOpenChange,
  onResetAll,
  onNotify,
}: SettingsViewProps) {
  const { t } = useI18n()
  const [form, setForm] = useState<AppSettings>(settings)
  const prevSettingsRef = useRef<AppSettings>(settings)
  const savedTimerRef = useRef<number | null>(null)
  const [saving, setSaving] = useState(false)
  const [savedFeedback, setSavedFeedback] = useState(false)
  const [showResetModal, setShowResetModal] = useState(false)
  const [resetting, setResetting] = useState(false)

  useEffect(() => {
    return () => {
      if (savedTimerRef.current !== null) {
        window.clearTimeout(savedTimerRef.current)
      }
    }
  }, [])

  useEffect(() => {
    const prev = prevSettingsRef.current
    prevSettingsRef.current = settings
    // Avoid discarding unsaved form inputs if only sidebar_collapsed was toggled
    if (JSON.stringify(stripSidebarPref(prev)) !== JSON.stringify(stripSidebarPref(settings))) {
      setForm(settings)
    } else if (prev.sidebar_collapsed !== settings.sidebar_collapsed) {
      setForm((curr) => ({ ...curr, sidebar_collapsed: settings.sidebar_collapsed }))
    }
  }, [settings])

  useEffect(() => {
    onModalOpenChange?.(showResetModal)
  }, [onModalOpenChange, showResetModal])

  const handleBrowseFolder = async () => {
    try {
      const res = await api.pickDialog('folder', form.output_dir)
      if (typeof res.selection === 'string' && res.selection) {
        setForm((prev) => ({ ...prev, output_dir: res.selection as string }))
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : t('settings.folderSelectError'), 'error')
    }
  }

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault()
    if (savedTimerRef.current !== null) {
      window.clearTimeout(savedTimerRef.current)
      savedTimerRef.current = null
    }
    setSavedFeedback(false)
    setSaving(true)
    try {
      const payloadToSave: AppSettings = {
        ...form,
        theme: form.theme === 'light' || form.theme === 'dark' ? form.theme : theme,
        language: form.language ?? locale,
        sidebar_collapsed: sidebarCollapsed,
      }
      const updated = await api.saveSettings(payloadToSave)
      setForm(updated)
      onSettingsUpdated(updated)
      setSavedFeedback(true)
      savedTimerRef.current = window.setTimeout(() => {
        savedTimerRef.current = null
        setSavedFeedback(false)
      }, 2000)
    } catch (err) {
      onNotify(err instanceof Error ? err.message : t('settings.saveError'), 'error')
    } finally {
      setSaving(false)
    }
  }

  const handleConfirmReset = async () => {
    if (savedTimerRef.current !== null) {
      window.clearTimeout(savedTimerRef.current)
      savedTimerRef.current = null
    }
    setSavedFeedback(false)
    setResetting(true)
    try {
      await onResetAll()
      setShowResetModal(false)
    } catch (err) {
      onNotify(err instanceof Error ? err.message : t('settings.resetError'), 'error')
    } finally {
      setResetting(false)
    }
  }

  const bitrateOptions: SelectOption<AppSettings['bitrate']>[] = [
    { value: '320', label: t('settings.bitrate320') },
    { value: '256', label: t('settings.bitrate256') },
    { value: '192', label: t('settings.bitrate192') },
    { value: '128', label: t('settings.bitrate128') },
  ]

  const sampleRateOptions: SelectOption<AppSettings['sample_rate']>[] = [
    { value: 44100, label: t('settings.sampleRate44100') },
    { value: 48000, label: t('settings.sampleRate48000') },
  ]

  const concurrencyOptions: SelectOption<number>[] = [
    { value: 1, label: t('settings.concurrency1') },
    { value: 2, label: t('settings.concurrency2') },
    { value: 3, label: '3' },
    { value: 4, label: '4' },
  ]

  const languageOptions: SelectOption<Locale>[] = LOCALE_OPTIONS

  return (
    <form onSubmit={handleSave} className="w-full space-y-6">
      {/* Clean borderless header */}
      <div className="px-1">
        <h1 className="text-lg font-semibold tracking-[-0.02em] text-[var(--text-primary)]">
          {t('settings.title')}
        </h1>
        <p className="text-xs text-[var(--text-secondary)] mt-0.5">
          {t('settings.subtitle')}
        </p>
      </div>

      {/* Balanced 2-column grid */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 items-stretch">
        {/* Card 1: Appearance & Output folder */}
        <div className="card-apple squircle-lg p-6 flex flex-col justify-between gap-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h2 className="text-[15px] font-semibold tracking-[-0.015em] text-[var(--text-primary)]">
                {t('settings.appearanceTitle')}
              </h2>
              <p className="text-xs text-[var(--text-secondary)] mt-0.5">
                {t('settings.appearanceDesc')}
              </p>
            </div>

            <div
              role="radiogroup"
              aria-label={t('settings.themeGroupLabel')}
              className="relative grid grid-cols-2 shrink-0 self-start sm:self-auto squircle-md border border-[var(--border-hairline)] bg-[var(--bg-control)] p-[3px]"
            >
              <span
                aria-hidden="true"
                className="pointer-events-none absolute top-[3px] bottom-[3px] left-[3px] w-[calc(50%-3px)] squircle-sm bg-[var(--bg-pill-active)] shadow-[var(--shadow-control)] transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] will-change-transform"
                style={{
                  transform: theme === 'dark' ? 'translate3d(100%, 0, 0)' : 'translate3d(0, 0, 0)',
                }}
              />
              {(
                [
                  { id: 'light', label: t('settings.themeLight'), Icon: Sun },
                  { id: 'dark', label: t('settings.themeDark'), Icon: Moon },
                ] as const
              ).map(({ id, label, Icon }) => {
                const active = theme === id
                return (
                  <button
                    key={id}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    onClick={() => {
                      onThemeChange(id)
                      setForm((prev) => ({ ...prev, theme: id }))
                    }}
                    className={`relative z-10 inline-flex h-8 items-center justify-center gap-1.5 squircle-sm px-3.5 text-xs font-medium transition-colors ${
                      active
                        ? 'text-[var(--text-primary)]'
                        : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    <Icon className="h-3.5 w-3.5" />
                    <span>{label}</span>
                  </button>
                )
              })}
            </div>
          </div>

          <div className="border-t border-[var(--border-hairline)] pt-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <div className="flex items-center gap-1.5">
                <Globe className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
                <h2 className="text-[15px] font-semibold tracking-[-0.015em] text-[var(--text-primary)]">
                  {t('settings.languageTitle')}
                </h2>
              </div>
              <p className="text-xs text-[var(--text-secondary)] mt-0.5">
                {t('settings.languageDesc')}
              </p>
            </div>
            <CustomSelect
              value={locale}
              options={languageOptions}
              ariaLabel={t('settings.languageLabel')}
              className="w-full sm:w-44 shrink-0"
              onChange={(val) => {
                onLanguageChange(val)
                setForm((prev) => ({ ...prev, language: val }))
              }}
            />
          </div>

          <div className="border-t border-[var(--border-hairline)] pt-5 space-y-2.5">
            <div>
              <h2 className="text-[15px] font-semibold tracking-[-0.015em] text-[var(--text-primary)]">
                {t('settings.outputDirTitle')}
              </h2>
              <p className="text-xs text-[var(--text-secondary)] mt-0.5">
                {t('settings.outputDirDesc')}
              </p>
            </div>
            <div className="flex flex-col sm:flex-row gap-2">
              <input
                type="text"
                value={form.output_dir}
                onChange={(e) => setForm((p) => ({ ...p, output_dir: e.target.value }))}
                className="input-apple h-9 flex-1 squircle-md px-3 text-xs font-mono"
              />
              <button
                type="button"
                onClick={handleBrowseFolder}
                className="btn-secondary inline-flex h-9 items-center justify-center gap-1.5 squircle-md px-3.5 text-xs font-medium shrink-0"
              >
                <FolderOpen className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
                <span>{t('common.browse')}</span>
              </button>
            </div>
          </div>
        </div>

        {/* Card 2: Audio Quality & Concurrency */}
        <div className="card-apple squircle-lg p-6 flex flex-col justify-between gap-4">
          <div className="space-y-4">
            <div>
              <h2 className="text-[15px] font-semibold tracking-[-0.015em] text-[var(--text-primary)]">
                {t('settings.qualityTitle')}
              </h2>
              <p className="text-xs text-[var(--text-secondary)] mt-0.5">
                {t('settings.qualityDesc')}
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5">
                  {t('settings.bitrateLabel')}
                </label>
                <CustomSelect
                  value={form.bitrate}
                  options={bitrateOptions}
                  ariaLabel={t('settings.bitrateLabel')}
                  onChange={(val) => setForm((p) => ({ ...p, bitrate: val }))}
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5">
                  {t('settings.sampleRateLabel')}
                </label>
                <CustomSelect
                  value={form.sample_rate}
                  options={sampleRateOptions}
                  ariaLabel={t('settings.sampleRateLabel')}
                  onChange={(val) => setForm((p) => ({ ...p, sample_rate: val }))}
                />
              </div>

              <div className="sm:col-span-2">
                <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5">
                  {t('settings.concurrencyLabel')}
                </label>
                <CustomSelect
                  value={form.max_concurrent_downloads}
                  options={concurrencyOptions}
                  ariaLabel={t('settings.concurrencyLabel')}
                  className="w-full sm:w-64"
                  onChange={(val) => setForm((p) => ({ ...p, max_concurrent_downloads: val }))}
                />
              </div>
            </div>
          </div>

          <CdCapacityDisc
            bitrate={form.bitrate}
            sampleRate={form.sample_rate}
            cdCapacityMb={form.cd_capacity_mb || 700}
          />
        </div>

        {/* Card 3: Full-width ID3 & CD compatibility */}
        <div className="card-apple squircle-lg p-6 space-y-5 lg:col-span-2">
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-4 w-4 text-[var(--text-secondary)]" />
            <h2 className="text-[15px] font-semibold tracking-[-0.015em] text-[var(--text-primary)]">
              {t('settings.cdCompatTitle')}
            </h2>
          </div>

          {/* Borderless 2-column independent stacks for uniform vertical spacing */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-x-10 gap-y-5">
            <div className="space-y-5">
              <label className="flex items-start gap-3 cursor-pointer">
                <AnimatedCheckbox
                  checked={form.id3v23}
                  onChange={(checked) => setForm((p) => ({ ...p, id3v23: checked }))}
                  className="mt-0.5"
                />
                <div>
                  <div className="text-xs font-medium text-[var(--text-primary)] leading-snug">
                    {t('settings.id3v23Label')}
                  </div>
                  <div className="text-[11px] text-[var(--text-secondary)] mt-1 leading-relaxed">
                    {t('settings.id3v23Desc')}
                  </div>
                </div>
              </label>

              <label className="flex items-start gap-3 cursor-pointer">
                <AnimatedCheckbox
                  checked={form.cd_prefix_track}
                  onChange={(checked) => setForm((p) => ({ ...p, cd_prefix_track: checked }))}
                  className="mt-0.5"
                />
                <div>
                  <div className="text-xs font-medium text-[var(--text-primary)] leading-snug">
                    {t('settings.prefixTrackLabel')}
                  </div>
                  <div className="text-[11px] text-[var(--text-secondary)] mt-1 leading-relaxed">
                    {t('settings.prefixTrackDesc')}
                  </div>
                </div>
              </label>

              <label className="flex items-start gap-3 cursor-pointer">
                <AnimatedCheckbox
                  checked={form.cd_split_folders}
                  onChange={(checked) => setForm((p) => ({ ...p, cd_split_folders: checked }))}
                  className="mt-0.5"
                />
                <div>
                  <div className="text-xs font-medium text-[var(--text-primary)] tabular-nums leading-snug">
                    {t('settings.splitFoldersLabel', { count: form.cd_folder_size || 25 })}
                  </div>
                  <div className="text-[11px] text-[var(--text-secondary)] mt-1 leading-relaxed">
                    {t('settings.splitFoldersDesc')}
                  </div>
                </div>
              </label>
            </div>

            <div className="space-y-5">
              <label className="flex items-start gap-3 cursor-pointer">
                <AnimatedCheckbox
                  checked={form.embed_cover}
                  onChange={(checked) => setForm((p) => ({ ...p, embed_cover: checked }))}
                  className="mt-0.5"
                />
                <div>
                  <div className="text-xs font-medium text-[var(--text-primary)] leading-snug">
                    {t('settings.embedCoverLabel')}
                  </div>
                  <div className="text-[11px] text-[var(--text-secondary)] mt-1 leading-relaxed">
                    {t('settings.embedCoverDesc')}
                  </div>
                </div>
              </label>

              <label className="flex items-start gap-3 cursor-pointer">
                <AnimatedCheckbox
                  checked={form.cd_warn_long_names}
                  onChange={(checked) => setForm((p) => ({ ...p, cd_warn_long_names: checked }))}
                  className="mt-0.5"
                />
                <div>
                  <div className="text-xs font-medium text-[var(--text-primary)] tabular-nums leading-snug">
                    {t('settings.warnLongNamesLabel', { chars: form.cd_max_filename_chars || 64 })}
                  </div>
                  <div className="text-[11px] text-[var(--text-secondary)] mt-1 leading-relaxed">
                    {t('settings.warnLongNamesDesc')}
                  </div>
                </div>
              </label>
            </div>
          </div>

          {/* Aligned 5-column numeric parameter grid */}
          <div className="border-t border-[var(--border-hairline)] pt-5 grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-4">
            <div>
              <label
                htmlFor="setting-cd-capacity-mb"
                className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5"
              >
                {t('settings.cdCapacityLabel')}
              </label>
              <CustomNumberInput
                id="setting-cd-capacity-mb"
                ariaLabel={t('settings.cdCapacityLabel')}
                min={100}
                max={4700}
                fallbackValue={700}
                value={form.cd_capacity_mb}
                onChange={(val) => setForm((p) => ({ ...p, cd_capacity_mb: val }))}
              />
            </div>
            <div>
              <label
                htmlFor="setting-cd-max-minutes"
                className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5"
              >
                {t('settings.cdDurationLabel')}
              </label>
              <CustomNumberInput
                id="setting-cd-max-minutes"
                ariaLabel={t('settings.cdDurationLabel')}
                min={20}
                max={300}
                fallbackValue={80}
                value={form.cd_max_minutes}
                onChange={(val) => setForm((p) => ({ ...p, cd_max_minutes: val }))}
              />
            </div>
            <div>
              <label
                htmlFor="setting-cd-max-filename-chars"
                className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5"
              >
                {t('settings.maxFilenameCharsLabel')}
              </label>
              <CustomNumberInput
                id="setting-cd-max-filename-chars"
                ariaLabel={t('settings.maxFilenameCharsLabel')}
                min={31}
                max={120}
                fallbackValue={64}
                value={form.cd_max_filename_chars}
                onChange={(val) => setForm((p) => ({ ...p, cd_max_filename_chars: val }))}
              />
            </div>
            <div>
              <label
                htmlFor="setting-cd-max-folder-chars"
                className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5"
              >
                {t('settings.maxFolderCharsLabel')}
              </label>
              <CustomNumberInput
                id="setting-cd-max-folder-chars"
                ariaLabel={t('settings.maxFolderCharsLabel')}
                min={16}
                max={120}
                fallbackValue={64}
                value={form.cd_max_folder_chars}
                onChange={(val) => setForm((p) => ({ ...p, cd_max_folder_chars: val }))}
              />
            </div>
            <div>
              <label
                htmlFor="setting-cd-folder-size"
                className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5"
              >
                {t('settings.tracksPerFolderLabel')}
              </label>
              <CustomNumberInput
                id="setting-cd-folder-size"
                ariaLabel={t('settings.tracksPerFolderLabel')}
                min={5}
                max={250}
                fallbackValue={25}
                disabled={!form.cd_split_folders}
                value={form.cd_folder_size}
                onChange={(val) => setForm((p) => ({ ...p, cd_folder_size: val }))}
              />
            </div>
          </div>
        </div>
      </div>

      <div className="flex items-center justify-end gap-3">
        <button
          type="button"
          disabled={saving || resetting}
          onClick={() => setShowResetModal(true)}
          title={t('settings.resetBtnTitle')}
          className="inline-flex h-10 items-center gap-2 squircle-md border border-[var(--sem-error-border)] bg-[var(--sem-error-bg)] px-4 text-xs font-semibold text-[var(--sem-error-fg)] hover:bg-[var(--sem-error-solid)] hover:text-white hover:border-[var(--sem-error-solid)] active:scale-[0.985] disabled:opacity-50 transition-all"
        >
          <RotateCcw className="h-3.5 w-3.5" />
          <span>{t('settings.resetBtn')}</span>
        </button>

        <button
          type="submit"
          disabled={saving || resetting}
          className="btn-primary inline-flex h-10 items-center gap-2 squircle-md px-5 text-xs font-semibold disabled:opacity-50"
        >
          <span className="relative inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center">
            <AnimatePresence mode="wait" initial={false}>
              {saving ? (
                <m.span
                  key="saving"
                  initial={{ opacity: 0, scale: 0.75 }}
                  animate={{ opacity: 1, scale: 1 }}
                  exit={{ opacity: 0, scale: 0.75 }}
                  transition={{ duration: 0.12 }}
                  className="inline-flex"
                >
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                </m.span>
              ) : savedFeedback ? (
                <m.span
                  key="saved"
                  initial={{ opacity: 0, scale: 0.65 }}
                  animate={{ opacity: 1, scale: 1 }}
                  exit={{ opacity: 0, scale: 0.75 }}
                  transition={{ duration: 0.16, ease: APPLE_EASE }}
                  className="inline-flex text-emerald-400 [[data-theme='dark']_&]:text-emerald-700"
                >
                  <Check className="h-3.5 w-3.5 stroke-[2.5]" />
                </m.span>
              ) : (
                <m.span
                  key="idle"
                  initial={{ opacity: 0, scale: 0.75 }}
                  animate={{ opacity: 1, scale: 1 }}
                  exit={{ opacity: 0, scale: 0.75 }}
                  transition={{ duration: 0.14, ease: APPLE_EASE }}
                  className="inline-flex"
                >
                  <Save className="h-3.5 w-3.5" />
                </m.span>
              )}
            </AnimatePresence>
          </span>
          <span>{t('settings.saveBtn')}</span>
        </button>
      </div>

      <AnimatePresence>
        {showResetModal && (
          <ResetConfirmModal
            key="reset-confirm-modal"
            historyCount={historyCount}
            cdTrackCount={cdTrackCount}
            jobCount={jobCount}
            resetting={resetting}
            onConfirm={handleConfirmReset}
            onClose={() => setShowResetModal(false)}
          />
        )}
      </AnimatePresence>
    </form>
  )
})
