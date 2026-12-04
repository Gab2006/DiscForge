import { memo, useCallback, useDeferredValue, useMemo, useState } from 'react'
import { AnimatePresence, m } from 'framer-motion'
import {
  AlertCircle,
  CheckCircle2,
  FolderOpen,
  Loader2,
  Music2,
  Pause,
  Play,
  RotateCcw,
  SlidersHorizontal,
  Trash2,
  X,
} from 'lucide-react'
import { api, formatBytes, localAudioUrl, resolveCoverSrc } from '../api'
import { useI18n, type TranslateFn } from '../i18n'
import type { AudioPreviewTrack, DownloadJob, TrackMetadata } from '../types'
import { matchesTrackSearch } from '../utils/duplicates'
import { cardEnterTransition } from '../utils/motion'
import { TrackSearchBar } from './TrackSearchBar'

interface QueueViewProps {
  jobs: DownloadJob[]
  outputDir: string
  activePreview: AudioPreviewTrack | null
  isPlayingPreview: boolean
  onTogglePreview: (track: AudioPreviewTrack) => void
  onEditTags: (filepath: string, prefill?: Partial<TrackMetadata>) => void
  onNotify: (msg: string, tone?: 'success' | 'error') => void
}

const STATUS_CLASSES: Record<DownloadJob['status'], string> = {
  queued: 'border-[var(--border-hairline)] bg-[var(--bg-surface-muted)] text-[var(--text-secondary)]',
  resolving: 'border-[var(--border-control)] bg-[var(--bg-control)] text-[var(--text-primary)]',
  downloading: 'border-[var(--border-control)] bg-[var(--bg-control)] text-[var(--text-primary)]',
  converting: 'border-[var(--border-control)] bg-[var(--bg-control)] text-[var(--text-primary)]',
  tagging: 'border-[var(--border-control)] bg-[var(--bg-control)] text-[var(--text-primary)]',
  completed: 'border-transparent bg-[var(--cta-primary-bg)] text-[var(--cta-primary-fg)]',
  error: 'badge-error',
  cancelled: 'border-[var(--border-hairline)] bg-[var(--bg-surface-muted)] text-[var(--text-tertiary)]',
}

interface QueueJobCardProps {
  job: DownloadJob
  index: number
  isPlaying: boolean
  t: TranslateFn
  onCancel: (id: string) => void
  onRetry: (id: string) => void
  onEditTags: (filepath: string, prefill?: Partial<TrackMetadata>) => void
  onTogglePreview: (track: AudioPreviewTrack) => void
}

const QueueJobCard = memo(function QueueJobCard({
  job,
  index,
  isPlaying,
  t,
  onCancel,
  onRetry,
  onEditTags,
  onTogglePreview,
}: QueueJobCardProps) {
  const badgeClasses = STATUS_CLASSES[job.status]
  const badgeLabel = t(`queue.status.${job.status}`)
  const isActive = ['queued', 'resolving', 'downloading', 'converting', 'tagging'].includes(
    job.status
  )
  const cover = resolveCoverSrc(job.metadata)
  const audioSrc = job.filepath ? localAudioUrl(job.filepath) : ''
  const canPreview = Boolean(job.status === 'completed' && audioSrc)

  return (
    <m.div
      initial={index < 12 ? { opacity: 0, y: 8 } : false}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, transition: { duration: 0.12 } }}
      transition={cardEnterTransition(index)}
      className="track-row-virtual group squircle-row px-3.5 py-2.5 transition-colors hover:bg-[var(--bg-surface)]/80"
    >
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-center gap-3.5 min-w-0">
          <div
            className={`relative h-12 w-12 shrink-0 overflow-hidden squircle-sm bg-[var(--bg-surface-muted)] flex items-center justify-center border transition-colors ${
              canPreview
                ? isPlaying
                  ? 'border-transparent'
                  : 'border-[var(--border-hairline)] group-hover:border-transparent'
                : 'border-[var(--border-hairline)]'
            }`}
          >
            {cover ? (
              <img
                src={cover}
                alt={job.metadata.title}
                loading="lazy"
                decoding="async"
                className="h-full w-full object-cover"
              />
            ) : (
              <Music2 className="h-5 w-5 text-[var(--text-tertiary)]" />
            )}
            {canPreview && (
              <button
                type="button"
                onClick={() =>
                  onTogglePreview({
                    title: job.metadata.title,
                    artist: job.metadata.artist,
                    src: audioSrc,
                    artwork: cover,
                  })
                }
                className="absolute inset-0 flex items-center justify-center bg-[var(--bg-media-overlay)] text-white opacity-0 group-hover:opacity-100 transition-opacity duration-150"
                title={t('queue.listenDownloaded')}
              >
                {isPlaying ? (
                  <Pause className="h-4 w-4" />
                ) : (
                  <Play className="h-4 w-4" />
                )}
              </button>
            )}
          </div>

          <div className="min-w-0">
            <div className="flex items-center gap-2 leading-snug">
              <h3 className="truncate text-[13.5px] sm:text-sm font-semibold tracking-[-0.01em] text-[var(--text-primary)]">
                {job.metadata.title}
              </h3>
              <span
                className={`shrink-0 squircle-xs px-1.5 py-0.5 text-[10px] font-semibold tracking-wide tabular-nums ${badgeClasses}`}
              >
                {badgeLabel}
              </span>
            </div>

            <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-[var(--text-secondary)]">
              <span className="font-medium text-[var(--text-primary)]/90">
                {job.metadata.artist || t('common.unknownArtist')}
              </span>
              {job.metadata.album && (
                <>
                  <span className="text-[var(--text-tertiary)]">•</span>
                  <span className="text-[var(--text-secondary)]">{job.metadata.album}</span>
                </>
              )}
            </div>

            <div className="mt-1 text-[11px] text-[var(--text-tertiary)] truncate">
              {job.status === 'completed' ? (
                <>
                  <span className="font-mono">{job.filename}</span>
                  {' · '}
                  <span className="tabular-nums">{formatBytes(job.size_bytes)}</span>
                </>
              ) : job.status === 'error' ? (
                <span className="text-[var(--sem-error-fg)]">{job.error}</span>
              ) : (
                job.stage_label
              )}
            </div>
          </div>
        </div>

        {/* Action controls */}
        <div className="flex items-center gap-2 shrink-0 self-end sm:self-center">
          {isActive && (
            <button
              type="button"
              onClick={() => onCancel(job.id)}
              className="btn-secondary inline-flex h-8 items-center gap-1 squircle-sm px-3 text-xs font-medium text-[var(--text-secondary)] hover:border-[var(--sem-error-border)] hover:bg-[var(--sem-error-bg)] hover:text-[var(--sem-error-fg)]"
            >
              <X className="h-3.5 w-3.5" />
              <span>{t('common.cancel')}</span>
            </button>
          )}

          {(job.status === 'error' || job.status === 'cancelled') && (
            <button
              type="button"
              onClick={() => onRetry(job.id)}
              className="btn-secondary inline-flex h-8 items-center gap-1.5 squircle-sm px-3 text-xs font-medium"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>{t('queue.retry')}</span>
            </button>
          )}

          {job.status === 'completed' && job.filepath && (
            <>
              <button
                type="button"
                onClick={() => onEditTags(job.filepath, job.metadata)}
                className="btn-secondary inline-flex h-8 items-center gap-1.5 squircle-sm px-3 text-xs font-medium"
              >
                <SlidersHorizontal className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
                <span>{t('queue.id3Tags')}</span>
              </button>
              <button
                type="button"
                onClick={() => api.openFolder(job.filepath)}
                className="btn-secondary inline-flex h-8 items-center gap-1.5 squircle-sm px-3 text-xs font-medium"
              >
                <FolderOpen className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
                <span>{t('queue.showInFolder')}</span>
              </button>
            </>
          )}
        </div>
      </div>

      {/* Progress bar */}
      {isActive && (
        <div className="mt-3 space-y-1.5">
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--bg-control)]">
            <div
              className="h-full w-full origin-left rounded-full bg-[var(--cta-primary-bg)] transition-transform duration-300 ease-out will-change-transform"
              style={{
                transform: `scaleX(${Math.max(0.04, Math.min(1, job.progress / 100))})`,
              }}
            />
          </div>
          <div className="flex items-center justify-between text-[11px] tabular-nums text-[var(--text-secondary)]">
            <span className="flex items-center gap-1.5">
              <Loader2 className="h-3 w-3 animate-spin text-[var(--text-primary)]" />
              {job.stage_label}
            </span>
            <span>
              {job.progress.toFixed(0)}%
              {job.speed ? ` · ${job.speed}` : ''}
              {job.eta ? ` · ETA ${job.eta}` : ''}
            </span>
          </div>
        </div>
      )}

      {job.status === 'error' && (
        <div className="badge-error mt-2.5 flex items-center gap-2 squircle-sm px-3 py-2 text-xs">
          <AlertCircle className="h-3.5 w-3.5 shrink-0" />
          <span className="truncate">{job.error}</span>
        </div>
      )}

      {job.status === 'completed' && (
        <div className="mt-2 flex items-center gap-1.5 text-[11px] text-[var(--text-secondary)]">
          <CheckCircle2 className="h-3.5 w-3.5 text-[var(--text-primary)]" />
          <span>{t('queue.readyWithTags')}</span>
        </div>
      )}
    </m.div>
  )
})

export const QueueView = memo(function QueueView({
  jobs,
  outputDir,
  activePreview,
  isPlayingPreview,
  onTogglePreview,
  onEditTags,
  onNotify,
}: QueueViewProps) {
  const { t } = useI18n()
  const [filter, setFilter] = useState('')
  const deferredFilter = useDeferredValue(filter)

  const { activeCount, completedCount, hasFinished } = useMemo(() => {
    let active = 0
    let completed = 0
    let finished = false
    for (const j of jobs) {
      if (j.status === 'completed') {
        completed += 1
        finished = true
      } else if (j.status === 'error' || j.status === 'cancelled') {
        finished = true
      } else {
        active += 1
      }
    }
    return { activeCount: active, completedCount: completed, hasFinished: finished }
  }, [jobs])

  const filteredJobs = useMemo(() => {
    if (!deferredFilter.trim()) return jobs
    return jobs.filter((job) =>
      matchesTrackSearch(
        deferredFilter,
        [
          job.metadata.title,
          job.metadata.artist,
          job.metadata.album,
          job.metadata.genre,
          job.filename,
          job.stage_label,
          t(`queue.status.${job.status}`),
        ],
        job
      )
    )
  }, [jobs, deferredFilter, t])

  const handleCancel = useCallback(
    async (id: string) => {
      try {
        await api.cancelJob(id)
      } catch (err) {
        onNotify(err instanceof Error ? err.message : t('queue.cancelError'), 'error')
      }
    },
    [onNotify, t]
  )

  const handleRetry = useCallback(
    async (id: string) => {
      try {
        await api.retryJob(id)
        onNotify(t('queue.restarted'), 'success')
      } catch (err) {
        onNotify(err instanceof Error ? err.message : t('queue.restartError'), 'error')
      }
    },
    [onNotify, t]
  )

  const handleClearFinished = async () => {
    try {
      await api.clearQueue()
    } catch (err) {
      onNotify(err instanceof Error ? err.message : t('queue.clearError'), 'error')
    }
  }

  return (
    <div className="space-y-7">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-1">
        <div className="min-w-0">
          <h1 className="text-lg font-semibold tracking-[-0.02em] text-[var(--text-primary)]">
            {t('queue.title')}
          </h1>
          <p className="text-xs text-[var(--text-secondary)] mt-0.5 tabular-nums truncate">
            {t('queue.stats', { active: activeCount, completed: completedCount })}{' '}
            <span className="font-mono text-[11px]">{outputDir}</span>
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => api.openFolder(outputDir)}
            className="btn-secondary inline-flex h-9 items-center gap-1.5 squircle-md px-3 text-xs font-medium"
          >
            <FolderOpen className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
            <span>{t('queue.openFolder')}</span>
          </button>

          {hasFinished && (
            <button
              type="button"
              onClick={handleClearFinished}
              className="btn-secondary inline-flex h-9 items-center gap-1.5 squircle-md px-3 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            >
              <Trash2 className="h-3.5 w-3.5" />
              <span>{t('queue.clearFinished')}</span>
            </button>
          )}
        </div>
      </div>

      {/* Search bar */}
      {jobs.length > 0 && (
        <TrackSearchBar
          value={filter}
          onChange={setFilter}
          placeholder={t('queue.searchPlaceholder')}
          totalCount={jobs.length}
          filteredCount={filteredJobs.length}
        />
      )}

      {/* Job cards */}
      {jobs.length === 0 ? (
        <div className="min-h-[calc(100vh-13rem)] flex flex-col items-center justify-center px-6 py-12 text-center">
          <Music2 className="h-8 w-8 text-[var(--text-tertiary)] mb-3" />
          <p className="text-sm font-semibold text-[var(--text-primary)]">
            {t('queue.emptyTitle')}
          </p>
          <p className="text-xs text-[var(--text-secondary)] mt-1">
            {t('queue.emptyDesc')}
          </p>
        </div>
      ) : filteredJobs.length === 0 ? (
        <div className="px-6 py-14 text-center space-y-3">
          <Music2 className="mx-auto h-8 w-8 text-[var(--text-tertiary)]" />
          <div>
            <p className="text-sm font-semibold text-[var(--text-primary)]">
              {t('queue.noMatchTitle', { query: filter.trim() })}
            </p>
            <p className="text-xs text-[var(--text-secondary)] mt-1">
              {t('queue.noMatchDesc')}
            </p>
          </div>
          <button
            type="button"
            onClick={() => setFilter('')}
            className="btn-secondary inline-flex h-8 items-center gap-1.5 squircle-sm px-3 text-xs font-medium"
          >
            {t('queue.showAll')}
          </button>
        </div>
      ) : (
        <div className="space-y-3">
          <AnimatePresence initial={false}>
            {filteredJobs.map((job, idx) => {
              const audioSrc = job.filepath ? localAudioUrl(job.filepath) : ''
              const isPlaying = Boolean(
                audioSrc && activePreview?.src === audioSrc && isPlayingPreview
              )
              return (
                <QueueJobCard
                  key={job.id}
                  job={job}
                  index={idx}
                  isPlaying={isPlaying}
                  t={t}
                  onCancel={handleCancel}
                  onRetry={handleRetry}
                  onEditTags={onEditTags}
                  onTogglePreview={onTogglePreview}
                />
              )
            })}
          </AnimatePresence>
        </div>
      )}
    </div>
  )
})
