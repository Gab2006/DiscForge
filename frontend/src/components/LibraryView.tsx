import { memo, useCallback, useDeferredValue, useMemo, useState } from 'react'
import { m } from 'framer-motion'
import {
  Check,
  Disc3,
  FileAudio,
  FolderOpen,
  Music2,
  Pause,
  Play,
  Plus,
  SlidersHorizontal,
} from 'lucide-react'
import { api, formatBytes, formatDuration, localAudioUrl, resolveCoverSrc } from '../api'
import { useI18n, type TranslateFn } from '../i18n'
import type { AppSettings, AudioPreviewTrack, CdTrack, HistoryItem, TrackMetadata } from '../types'
import { buildCdDuplicateChecker, matchesTrackSearch } from '../utils/duplicates'
import { cardEnterTransition } from '../utils/motion'
import { TrackSearchBar } from './TrackSearchBar'

interface LibraryViewProps {
  history: HistoryItem[]
  cdTracks: CdTrack[]
  settings: AppSettings
  activePreview: AudioPreviewTrack | null
  isPlayingPreview: boolean
  onTogglePreview: (track: AudioPreviewTrack) => void
  onEditTags: (filepath: string, prefill?: Partial<TrackMetadata>) => void
  onNotify: (msg: string, tone?: 'success' | 'error') => void
}

interface LibraryTrackRowProps {
  item: HistoryItem
  idx: number
  inCd: boolean
  isPlaying: boolean
  t: TranslateFn
  onTogglePreview: (track: AudioPreviewTrack) => void
  onAddToCd: (filepath: string, title: string) => void
  onEditTags: (filepath: string, prefill?: Partial<TrackMetadata>) => void
}

const LibraryTrackRow = memo(function LibraryTrackRow({
  item,
  idx,
  inCd,
  isPlaying,
  t,
  onTogglePreview,
  onAddToCd,
  onEditTags,
}: LibraryTrackRowProps) {
  const audioSrc = localAudioUrl(item.filepath)
  const coverSrc = resolveCoverSrc(item)

  return (
    <m.div
      initial={idx < 12 ? { opacity: 0, y: 6 } : false}
      animate={{ opacity: 1, y: 0 }}
      transition={cardEnterTransition(idx)}
      className="track-row-virtual group flex flex-col sm:flex-row sm:items-center justify-between gap-3 squircle-row px-3.5 py-2.5 hover:bg-[var(--bg-surface)]/80 transition-colors"
    >
      <div className="flex items-center gap-3.5 min-w-0">
        <div
          className={`relative h-12 w-12 shrink-0 overflow-hidden squircle-sm bg-[var(--bg-surface-muted)] flex items-center justify-center border transition-colors ${
            isPlaying
              ? 'border-transparent'
              : 'border-[var(--border-hairline)] group-hover:border-transparent'
          }`}
        >
          {coverSrc ? (
            <img
              src={coverSrc}
              alt={item.title}
              loading="lazy"
              decoding="async"
              className="h-full w-full object-cover"
            />
          ) : (
            <Music2 className="h-5 w-5 text-[var(--text-tertiary)]" />
          )}
          <button
            type="button"
            onClick={() =>
              onTogglePreview({
                title: item.title,
                artist: item.artist,
                src: audioSrc,
                artwork: coverSrc,
              })
            }
            className="absolute inset-0 flex items-center justify-center bg-[var(--bg-media-overlay)] text-white opacity-0 group-hover:opacity-100 transition-opacity duration-150"
          >
            {isPlaying ? (
              <Pause className="h-4 w-4" />
            ) : (
              <Play className="h-4 w-4" />
            )}
          </button>
        </div>

        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2 leading-snug">
            <h3 className="truncate text-[13.5px] sm:text-sm font-semibold tracking-[-0.01em] text-[var(--text-primary)]">
              {item.title || item.filename}
            </h3>
            {item.id3_version && (
              <span className="shrink-0 squircle-xs bg-[var(--bg-surface-muted)] px-1.5 py-0.5 text-[10px] font-mono text-[var(--text-secondary)]">
                {item.id3_version}
              </span>
            )}
            {inCd && (
              <span className="shrink-0 squircle-xs bg-[var(--bg-control)] px-1.5 py-0.5 text-[10px] font-semibold tracking-wide text-[var(--text-primary)]">
                {t('library.inCdBadge')}
              </span>
            )}
          </div>
          <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-[var(--text-secondary)]">
            <span className="font-medium text-[var(--text-primary)]/90">
              {item.artist || t('common.unknownArtist')}
            </span>
            {item.album && (
              <>
                <span className="text-[var(--text-tertiary)]">•</span>
                <span className="text-[var(--text-secondary)]">{item.album}</span>
              </>
            )}
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] tabular-nums text-[var(--text-tertiary)]">
            <span>{formatDuration(item.duration_sec)}</span>
            <span>·</span>
            <span>{item.bitrate_kbps || 320} kbps</span>
            <span>·</span>
            <span>{formatBytes(item.size_bytes)}</span>
            {item.year && (
              <>
                <span>·</span>
                <span>{item.year}</span>
              </>
            )}
          </div>
        </div>
      </div>

      <div className="flex items-center gap-2 shrink-0 self-end sm:self-center">
        <button
          type="button"
          disabled={inCd}
          onClick={() => onAddToCd(item.filepath, item.title)}
          className={`inline-flex h-8 items-center gap-1 squircle-sm border px-2.5 text-xs transition-colors ${
            inCd
              ? 'cursor-not-allowed border-[var(--border-hairline)] bg-[var(--bg-surface-muted)] text-[var(--text-tertiary)]'
              : 'btn-secondary text-[var(--text-primary)]'
          }`}
          title={inCd ? t('library.alreadyInCdTitle') : t('library.addToCdTitle')}
        >
          {inCd ? (
            <Check className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
          ) : (
            <Plus className="h-3.5 w-3.5 text-[var(--text-primary)]" />
          )}
          <Disc3 className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          onClick={() =>
            onEditTags(item.filepath, {
              title: item.title,
              artist: item.artist,
              album: item.album,
              album_artist: item.album_artist,
              track_number: item.track_number,
              track_total: item.track_total,
              disc_number: item.disc_number,
              year: item.year,
              genre: item.genre,
              artwork_cache_url: item.artwork_cache_url,
              artwork_data_url: item.artwork_data_url,
            })
          }
          className="btn-secondary inline-flex h-8 items-center gap-1.5 squircle-sm px-3 text-xs font-medium"
        >
          <SlidersHorizontal className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
          <span>{t('library.editTags')}</span>
        </button>
        <button
          type="button"
          onClick={() => api.openFolder(item.filepath)}
          className="btn-secondary inline-flex h-8 items-center gap-1.5 squircle-sm px-2.5 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          title={t('library.showInExplorer')}
        >
          <FolderOpen className="h-3.5 w-3.5" />
        </button>
      </div>
    </m.div>
  )
})

export const LibraryView = memo(function LibraryView({
  history,
  cdTracks,
  settings,
  activePreview,
  isPlayingPreview,
  onTogglePreview,
  onEditTags,
  onNotify,
}: LibraryViewProps) {
  const { t } = useI18n()
  const [filter, setFilter] = useState('')
  const deferredFilter = useDeferredValue(filter)

  const isTrackInCd = useMemo(() => buildCdDuplicateChecker(cdTracks), [cdTracks])

  const filtered = useMemo(() => {
    if (!deferredFilter.trim()) return history
    return history.filter((item) =>
      matchesTrackSearch(
        deferredFilter,
        [
          item.title,
          item.artist,
          item.album,
          item.genre,
          item.year,
          item.filename,
        ],
        item
      )
    )
  }, [history, deferredFilter])

  const handleOpenLocalMp3 = async () => {
    try {
      const res = await api.pickDialog('mp3', settings.output_dir)
      if (Array.isArray(res.selection) && res.selection.length > 0) {
        onEditTags(res.selection[0])
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : t('library.openMp3Error'), 'error')
    }
  }

  const handleAddToCd = useCallback(
    async (filepath: string, title: string) => {
      try {
        const res = await api.cdAddSingle(filepath)
        if (res.already_in_cd || res.added.length === 0) {
          onNotify(t('library.alreadyInCdToast', { title }), 'error')
          return
        }
        onNotify(t('library.addedToCdToast', { title }), 'success')
      } catch (err) {
        onNotify(err instanceof Error ? err.message : t('library.fileNotFound'), 'error')
      }
    },
    [onNotify, t]
  )

  return (
    <div className="space-y-7">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 px-1">
        <div>
          <h1 className="text-lg font-semibold tracking-[-0.02em] text-[var(--text-primary)]">
            {t('library.title')}
          </h1>
          <p className="text-xs text-[var(--text-secondary)] mt-0.5 tabular-nums">
            {t('library.subtitle', { count: history.length })}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handleOpenLocalMp3}
            className="btn-primary inline-flex h-9 items-center gap-1.5 squircle-md px-3.5 text-xs font-semibold"
          >
            <FileAudio className="h-3.5 w-3.5" />
            <span>{t('library.openLocalMp3')}</span>
          </button>
          <button
            type="button"
            onClick={() => api.openFolder(settings.output_dir)}
            className="btn-secondary inline-flex h-9 items-center gap-1.5 squircle-md px-3 text-xs font-medium"
          >
            <FolderOpen className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
            <span>{t('library.outputFolder')}</span>
          </button>
        </div>
      </div>

      {/* Filter */}
      {history.length > 0 && (
        <TrackSearchBar
          value={filter}
          onChange={setFilter}
          placeholder={t('library.searchPlaceholder')}
          totalCount={history.length}
          filteredCount={filtered.length}
        />
      )}

      {filtered.length === 0 ? (
        <div className="px-6 py-14 text-center space-y-3">
          <Music2 className="mx-auto h-8 w-8 text-[var(--text-tertiary)]" />
          <div>
            <p className="text-sm font-semibold text-[var(--text-primary)]">
              {history.length === 0
                ? t('library.emptyTitle')
                : t('library.noMatchTitle', { query: filter.trim() })}
            </p>
            <p className="text-xs text-[var(--text-secondary)] mt-1">
              {history.length === 0
                ? t('library.emptyDesc')
                : t('library.noMatchDesc')}
            </p>
          </div>
          {history.length > 0 && (
            <button
              type="button"
              onClick={() => setFilter('')}
              className="btn-secondary inline-flex h-8 items-center gap-1.5 squircle-sm px-3 text-xs font-medium"
            >
              {t('library.showAll')}
            </button>
          )}
        </div>
      ) : (
        <div className="space-y-3">
          {filtered.map((item, idx) => {
            const audioSrc = localAudioUrl(item.filepath)
            const isPlaying = activePreview?.src === audioSrc && isPlayingPreview
            const inCd = isTrackInCd(item)

            return (
              <LibraryTrackRow
                key={item.id}
                item={item}
                idx={idx}
                inCd={inCd}
                isPlaying={isPlaying}
                t={t}
                onTogglePreview={onTogglePreview}
                onAddToCd={handleAddToCd}
                onEditTags={onEditTags}
              />
            )
          })}
        </div>
      )}
    </div>
  )
})
