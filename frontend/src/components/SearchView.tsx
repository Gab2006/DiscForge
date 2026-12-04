import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { AnimatePresence, m } from 'framer-motion'
import {
  AlertTriangle,
  Ban,
  Disc3,
  Download,
  Loader2,
  Music,
  Pause,
  Play,
  Search,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  X,
  Youtube,
} from 'lucide-react'
import { api, formatDuration, resolveCoverSrc } from '../api'
import { formatDuplicateMatch, useI18n, type TranslateFn } from '../i18n'
import type { AudioPreviewTrack, CdTrack, DownloadJob, SearchResponse, SongCandidate } from '../types'
import {
  SongDuplicateIndex,
  analyzeSearchDuplicates,
  type DuplicateMatch,
} from '../utils/duplicates'
import { APPLE_EASE, cardEnterTransition, selectionBarVariants } from '../utils/motion'
import { CheckboxIndicator } from './AnimatedCheckbox'

interface SearchViewProps {
  externalQueryTrigger?: { q: string; ts: number } | null
  cdTracks: CdTrack[]
  jobs: DownloadJob[]
  activePreview: AudioPreviewTrack | null
  isPlayingPreview: boolean
  onTogglePreview: (track: AudioPreviewTrack) => void
  onOpenMetadataModal: (candidate: SongCandidate) => void
  onNotify: (msg: string, tone?: 'success' | 'error') => void
  onNavigateQueue: () => void
}

const ACTIVE_JOB_STATUSES = new Set([
  'queued',
  'resolving',
  'downloading',
  'converting',
  'tagging',
])

interface CandidateCardProps {
  cand: SongCandidate
  index: number
  dupInfo?: DuplicateMatch
  t: TranslateFn
  isSelected: boolean
  isQuickLoading: boolean
  isPreviewActive: boolean
  onToggleSelect: (cand: SongCandidate) => void
  onRemoveCandidate: (candId: string) => void
  onOpenMetadataModal: (cand: SongCandidate) => void
  onQuickDownload: (cand: SongCandidate) => void
  onTogglePreview: (track: AudioPreviewTrack) => void
}

const CandidateCard = memo(function CandidateCard({
  cand,
  index,
  dupInfo,
  t,
  isSelected,
  isQuickLoading,
  isPreviewActive,
  onToggleSelect,
  onRemoveCandidate,
  onOpenMetadataModal,
  onQuickDownload,
  onTogglePreview,
}: CandidateCardProps) {
  const isDuplicate = Boolean(dupInfo)
  const dupText = dupInfo ? formatDuplicateMatch(dupInfo, t) : null
  const coverSrc = resolveCoverSrc(cand, true)
  const canPreview = Boolean(cand.preview_url)

  return (
    <m.div
      initial={index < 12 ? { opacity: 0, y: 8 } : false}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, transition: { duration: 0.12 } }}
      transition={cardEnterTransition(index)}
      role="button"
      tabIndex={0}
      aria-pressed={isSelected}
      onClick={() => onToggleSelect(cand)}
      onKeyDown={(e) => {
        if (e.key === ' ' || e.key === 'Enter') {
          e.preventDefault()
          onToggleSelect(cand)
        }
      }}
      className={`track-row-virtual group relative cursor-pointer select-none flex flex-col sm:flex-row sm:items-center justify-between gap-4 squircle-row px-3.5 py-2.5 transition-colors ${
        isDuplicate
          ? 'bg-[var(--sem-dup-bg)]'
          : isSelected
            ? 'bg-[var(--selection-row-bg)]'
            : 'bg-transparent hover:bg-[var(--bg-surface)]/80'
      }`}
    >
      <div className="flex items-center gap-3.5 min-w-0">
        <CheckboxIndicator checked={isSelected} blocked={isDuplicate} size="md" />

        <div
          className={`relative h-14 w-14 shrink-0 overflow-hidden squircle-sm bg-[var(--bg-surface-muted)] border transition-colors ${
            canPreview
              ? isPreviewActive
                ? 'border-transparent'
                : 'border-[var(--border-hairline)] group-hover:border-transparent'
              : 'border-[var(--border-hairline)]'
          }`}
        >
          {coverSrc ? (
            <img
              src={coverSrc}
              alt={cand.title}
              loading="lazy"
              decoding="async"
              className={`h-full w-full object-cover ${isDuplicate ? 'opacity-70' : ''}`}
            />
          ) : (
            <div className="flex h-full w-full items-center justify-center text-[var(--text-tertiary)]">
              <Music className="h-6 w-6" />
            </div>
          )}
          {cand.preview_url && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation()
                onTogglePreview({
                  title: cand.title,
                  artist: cand.artist,
                  src: cand.preview_url!,
                  artwork: coverSrc,
                })
              }}
              className="absolute inset-0 flex items-center justify-center bg-[var(--bg-media-overlay)] text-white opacity-0 group-hover:opacity-100 transition-opacity duration-150 cursor-pointer"
              title={t('search.preview30s')}
            >
              {isPreviewActive ? (
                <Pause className="h-5 w-5" />
              ) : (
                <Play className="h-5 w-5" />
              )}
            </button>
          )}
        </div>

        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2 leading-snug">
            <h3 className="truncate text-[13.5px] sm:text-sm font-semibold tracking-[-0.01em] text-[var(--text-primary)]">
              {cand.title}
            </h3>
            {cand.source === 'itunes' ? (
              <span className="shrink-0 squircle-xs bg-[var(--bg-control)] px-1.5 py-0.5 text-[10px] font-semibold tracking-wide text-[var(--text-primary)]">
                ID3 STUDIO
              </span>
            ) : (
              <span className="shrink-0 squircle-xs bg-[var(--bg-surface-muted)] px-1.5 py-0.5 text-[10px] font-medium tracking-wide text-[var(--text-secondary)]">
                YOUTUBE
              </span>
            )}
            {dupText && (
              <span className="badge-dup inline-flex shrink-0 items-center gap-1 squircle-xs px-1.5 py-0.5 text-[10px] font-semibold tabular-nums">
                <AlertTriangle className="h-2.5 w-2.5" />
                {dupText.label}
              </span>
            )}
          </div>

          <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-[var(--text-secondary)]">
            <span className="font-medium text-[var(--text-primary)]/90 truncate max-w-[240px]">
              {cand.artist || cand.channel || t('common.unknownArtist')}
            </span>
            {cand.album && (
              <>
                <span className="text-[var(--text-tertiary)]">•</span>
                <span className="truncate max-w-[240px] text-[var(--text-secondary)]">
                  {cand.album}
                </span>
              </>
            )}
          </div>

          <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] tabular-nums text-[var(--text-tertiary)]">
            {cand.duration_sec > 0 && <span>{formatDuration(cand.duration_sec)}</span>}
            {cand.year && (
              <>
                <span>·</span>
                <span>{cand.year}</span>
              </>
            )}
            {cand.genre && (
              <>
                <span>·</span>
                <span className="text-[var(--text-secondary)]">{cand.genre}</span>
              </>
            )}
            {cand.track_number && (
              <>
                <span>·</span>
                <span>{t('search.trackNum', { num: cand.track_number })}</span>
              </>
            )}
          </div>

          {dupText && (
            <div className="mt-1 text-[11px] text-[var(--sem-dup-fg)] truncate">{dupText.detail}</div>
          )}
        </div>
      </div>

      <div className="flex items-center gap-2 shrink-0 self-end sm:self-center">
        {isDuplicate && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation()
              onRemoveCandidate(cand.id)
            }}
            className="inline-flex h-8 cursor-pointer items-center gap-1.5 squircle-sm border border-[var(--sem-dup-border)] bg-[var(--sem-dup-bg)] px-3 text-xs font-medium text-[var(--sem-dup-fg)] hover:border-[var(--sem-error-border)] hover:bg-[var(--sem-error-bg)] hover:text-[var(--sem-error-fg)] transition-colors"
            title={t('search.removeDupTooltip')}
          >
            <Trash2 className="h-3.5 w-3.5" />
            <span>{t('common.remove')}</span>
          </button>
        )}

        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation()
            onOpenMetadataModal(cand)
          }}
          className="btn-secondary inline-flex h-8 cursor-pointer items-center gap-1.5 squircle-sm px-3 text-xs font-medium"
          title={t('search.metadataTooltip')}
        >
          <SlidersHorizontal className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
          <span>{t('search.metadataBtn')}</span>
        </button>

        <button
          type="button"
          disabled={isDuplicate || isQuickLoading}
          onClick={(e) => {
            e.stopPropagation()
            onQuickDownload(cand)
          }}
          title={dupText ? dupText.detail : t('search.downloadMp3Tooltip')}
          className={`inline-flex h-8 items-center gap-1.5 squircle-sm px-3.5 text-xs font-semibold transition-colors ${
            isDuplicate
              ? 'cursor-not-allowed border border-[var(--sem-dup-border)] bg-[var(--sem-dup-bg)] text-[var(--sem-dup-fg)] opacity-75'
              : 'btn-primary cursor-pointer disabled:opacity-50'
          }`}
        >
          {isQuickLoading ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : isDuplicate ? (
            <Ban className="h-3.5 w-3.5" />
          ) : (
            <Download className="h-3.5 w-3.5" />
          )}
          <span>
            {dupInfo?.kind === 'in_queue'
              ? t('search.alreadyInQueueBtn')
              : isDuplicate
                ? t('search.alreadyInPlaylistBtn')
                : t('search.downloadMp3Btn')}
          </span>
        </button>
      </div>
    </m.div>
  )
})

export const SearchView = memo(function SearchView({
  externalQueryTrigger,
  cdTracks,
  jobs,
  activePreview,
  isPlayingPreview,
  onTogglePreview,
  onOpenMetadataModal,
  onNotify,
  onNavigateQueue,
}: SearchViewProps) {
  const { t } = useI18n()
  const [query, setQuery] = useState('')
  const [mode, setMode] = useState<'smart' | 'itunes' | 'youtube'>('smart')
  const [loading, setLoading] = useState(false)
  const [results, setResults] = useState<SearchResponse | null>(null)
  const [selectedMap, setSelectedMap] = useState<Record<string, SongCandidate>>({})
  const [addToCdDefault, setAddToCdDefault] = useState(true)
  const [batchDownloading, setBatchDownloading] = useState(false)
  const [quickLoadingId, setQuickLoadingId] = useState<string | null>(null)
  const [removedAllAsDuplicates, setRemovedAllAsDuplicates] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const searchHeroRef = useRef<HTMLDivElement>(null)
  const controlsInnerRef = useRef<HTMLDivElement>(null)
  const pendingSearchLiftRef = useRef<{ heroTop: number; controlsLeft: number } | null>(null)
  const liftCleanupTimerRef = useRef<number | null>(null)

  const runSearch = async (term: string, searchMode = mode) => {
    const trimmed = term.trim()
    if (!trimmed) return
    if (!loading && !results && searchHeroRef.current) {
      const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
      if (!reducedMotion) {
        pendingSearchLiftRef.current = {
          heroTop: searchHeroRef.current.getBoundingClientRect().top,
          controlsLeft: controlsInnerRef.current?.getBoundingClientRect().left ?? 0,
        }
      }
    }
    setLoading(true)
    setRemovedAllAsDuplicates(false)
    try {
      const data = await api.search(trimmed, searchMode)
      setResults(data)
      setSelectedMap({})
      if (data.errors && data.errors.length > 0) {
        onNotify(t('search.searchWarning', { errors: data.errors.join('; ') }), 'error')
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : t('search.searchError'), 'error')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    if (externalQueryTrigger?.q) {
      setQuery(externalQueryTrigger.q)
      runSearch(externalQueryTrigger.q, mode)
    }
  }, [externalQueryTrigger])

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

  const isPlaylistResults = Boolean(
    results?.is_playlist ||
      results?.is_apple_music ||
      (results?.is_url && (results?.youtube.length ?? 0) > 1)
  )

  const activeJobsKey = useMemo(
    () =>
      jobs
        .filter((j) => ACTIVE_JOB_STATUSES.has(j.status))
        .map((j) => `${j.id}:${j.youtube_url}:${j.metadata.title}:${j.metadata.artist}`)
        .join('|'),
    [jobs]
  )

  const jobsRef = useRef(jobs)
  jobsRef.current = jobs

  const activeJobsForDedup = useMemo(
    () => jobsRef.current.filter((j) => ACTIVE_JOB_STATUSES.has(j.status)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [activeJobsKey]
  )

  const duplicateMap = useMemo(() => {
    if (!results) return new Map<string, DuplicateMatch>()
    return analyzeSearchDuplicates(
      results.itunes,
      results.youtube,
      cdTracks,
      activeJobsForDedup,
      isPlaylistResults
    )
  }, [results, cdTracks, activeJobsForDedup, isPlaylistResults])

  const duplicateMapRef = useRef(duplicateMap)
  duplicateMapRef.current = duplicateMap

  const itunesNewItems = useMemo(
    () => (results ? results.itunes.filter((c) => !duplicateMap.has(c.id)) : []),
    [results, duplicateMap]
  )
  const youtubeNewItems = useMemo(
    () => (results ? results.youtube.filter((c) => !duplicateMap.has(c.id)) : []),
    [results, duplicateMap]
  )

  const itunesDuplicatesCount = (results?.itunes.length ?? 0) - itunesNewItems.length
  const youtubeDuplicatesCount = (results?.youtube.length ?? 0) - youtubeNewItems.length
  const totalDuplicatesCount = itunesDuplicatesCount + youtubeDuplicatesCount

  const selectedList = useMemo(
    () => Object.values(selectedMap).filter((c) => !duplicateMap.has(c.id)),
    [selectedMap, duplicateMap]
  )

  const toggleSelect = useCallback(
    (cand: SongCandidate) => {
      const dup = duplicateMapRef.current.get(cand.id)
      if (dup) {
        onNotify(formatDuplicateMatch(dup, t).detail || t('search.alreadyInPlaylist'), 'error')
        return
      }
      setSelectedMap((prev) => {
        const next = { ...prev }
        if (next[cand.id]) {
          delete next[cand.id]
        } else {
          next[cand.id] = cand
        }
        return next
      })
    },
    [onNotify, t]
  )

  const addToCdRef = useRef(addToCdDefault)
  addToCdRef.current = addToCdDefault

  const buildEnqueueItem = useCallback(
    (cand: SongCandidate) => ({
      title: cand.title,
      artist: cand.artist,
      album: cand.album,
      album_artist: cand.album_artist || cand.artist,
      track_number: cand.track_number,
      track_total: cand.track_total,
      disc_number: cand.disc_number,
      year: cand.year,
      genre: cand.genre,
      artwork_url: cand.artwork_url,
      duration_sec: cand.duration_sec,
      youtube_url: cand.youtube_url,
      youtube_id: cand.youtube_id,
      raw_title: cand.raw_title,
      channel: cand.channel,
      source: cand.source,
      add_to_cd: addToCdRef.current,
    }),
    []
  )

  const handleQuickDownload = useCallback(
    async (cand: SongCandidate) => {
      const dup = duplicateMapRef.current.get(cand.id)
      if (dup) {
        onNotify(formatDuplicateMatch(dup, t).detail, 'error')
        return
      }
      setQuickLoadingId(cand.id)
      try {
        const res = await api.enqueue([buildEnqueueItem(cand)])
        if (!res.jobs || res.jobs.length === 0) {
          onNotify(t('search.alreadyInPlaylistOrQueueSkip', { title: cand.title }), 'error')
          return
        }
        onNotify(t('search.addedToQueue', { title: cand.title }), 'success')
      } catch (err) {
        onNotify(err instanceof Error ? err.message : t('search.downloadStartError'), 'error')
      } finally {
        setQuickLoadingId(null)
      }
    },
    [buildEnqueueItem, onNotify, t]
  )

  const handleBatchDownload = async (itemsToQueue: SongCandidate[] = selectedList) => {
    const nonDuplicates = itemsToQueue.filter((c) => !duplicateMap.has(c.id))
    const uniqueBatch: SongCandidate[] = []
    const batchIndex = new SongDuplicateIndex<SongCandidate>()
    let skippedIntraBatch = 0
    for (const cand of nonDuplicates) {
      if (batchIndex.findMatch(cand) !== null) {
        skippedIntraBatch += 1
      } else {
        uniqueBatch.push(cand)
        batchIndex.add(cand)
      }
    }
    const skippedBeforeRequest = itemsToQueue.length - uniqueBatch.length

    if (uniqueBatch.length === 0) {
      onNotify(t('search.batchNoNew'), 'error')
      return
    }

    setBatchDownloading(true)
    try {
      const res = await api.enqueue(uniqueBatch.map(buildEnqueueItem))
      const createdCount = res.jobs?.length ?? 0
      const skippedTotal = skippedBeforeRequest + (res.skipped_count ?? 0)

      if (createdCount === 0) {
        onNotify(t('search.batchAllPresent'), 'error')
        return
      }

      if (skippedTotal > 0 || skippedIntraBatch > 0) {
        onNotify(
          t('search.batchQueuedWithSkipped', { created: createdCount, skipped: skippedTotal }),
          'success'
        )
      } else {
        onNotify(t('search.batchQueued', { created: createdCount }), 'success')
      }
      setSelectedMap({})
      onNavigateQueue()
    } catch (err) {
      onNotify(err instanceof Error ? err.message : t('search.batchError'), 'error')
    } finally {
      setBatchDownloading(false)
    }
  }

  const handleSelectAllFrom = (list: SongCandidate[]) => {
    const next: Record<string, SongCandidate> = { ...selectedMap }
    const chosenIndex = new SongDuplicateIndex<SongCandidate>(Object.values(next))
    for (const c of list) {
      if (duplicateMap.has(c.id)) continue
      if (chosenIndex.findMatch(c) !== null) continue
      next[c.id] = c
      chosenIndex.add(c)
    }
    setSelectedMap(next)
  }

  const handleRemoveDuplicates = () => {
    if (!results || totalDuplicatesCount === 0) return
    const removedCount = totalDuplicatesCount
    const remainingItunes = results.itunes.filter((c) => !duplicateMap.has(c.id))
    const remainingYoutube = results.youtube.filter((c) => !duplicateMap.has(c.id))
    setRemovedAllAsDuplicates(remainingItunes.length === 0 && remainingYoutube.length === 0)
    setResults((prev) => {
      if (!prev) return prev
      return {
        ...prev,
        itunes: remainingItunes,
        youtube: remainingYoutube,
      }
    })
    setSelectedMap((prev) => {
      const next: Record<string, SongCandidate> = {}
      for (const [id, cand] of Object.entries(prev)) {
        if (!duplicateMap.has(id)) next[id] = cand
      }
      return next
    })
    onNotify(
      removedCount === 1
        ? t('search.removedDupOne', { count: removedCount })
        : t('search.removedDupMany', { count: removedCount }),
      'success'
    )
  }

  const resultsRef = useRef(results)
  resultsRef.current = results

  const handleRemoveCandidate = useCallback((candId: string) => {
    const current = resultsRef.current
    if (current) {
      const remainingItunes = current.itunes.filter((c) => c.id !== candId)
      const remainingYoutube = current.youtube.filter((c) => c.id !== candId)
      if (remainingItunes.length === 0 && remainingYoutube.length === 0) {
        setRemovedAllAsDuplicates(true)
      }
      setResults({
        ...current,
        itunes: remainingItunes,
        youtube: remainingYoutube,
      })
    }
    setSelectedMap((prev) => {
      if (!prev[candId]) return prev
      const next = { ...prev }
      delete next[candId]
      return next
    })
  }, [])

  const renderCandidateCard = (cand: SongCandidate, index: number) => {
    const dupInfo = duplicateMap.get(cand.id)
    const isDuplicate = Boolean(dupInfo)
    const isSelected = !isDuplicate && Boolean(selectedMap[cand.id])
    const isPreviewActive = Boolean(
      cand.preview_url && activePreview?.src === cand.preview_url && isPlayingPreview
    )

    return (
      <CandidateCard
        key={cand.id}
        cand={cand}
        index={index}
        dupInfo={dupInfo}
        t={t}
        isSelected={isSelected}
        isQuickLoading={quickLoadingId === cand.id}
        isPreviewActive={isPreviewActive}
        onToggleSelect={toggleSelect}
        onRemoveCandidate={handleRemoveCandidate}
        onOpenMetadataModal={onOpenMetadataModal}
        onQuickDownload={handleQuickDownload}
        onTogglePreview={onTogglePreview}
      />
    )
  }

  const isIdle = !loading && !results

  useLayoutEffect(() => {
    const snap = pendingSearchLiftRef.current
    if (isIdle || !snap) return
    pendingSearchLiftRef.current = null

    const heroEl = searchHeroRef.current
    if (!heroEl) return
    const controlsEl = controlsInnerRef.current

    if (liftCleanupTimerRef.current !== null) {
      window.clearTimeout(liftCleanupTimerRef.current)
      liftCleanupTimerRef.current = null
    }

    const nextHeroTop = heroEl.getBoundingClientRect().top
    const deltaY = snap.heroTop - nextHeroTop
    const deltaX = controlsEl ? snap.controlsLeft - controlsEl.getBoundingClientRect().left : 0

    if (Math.abs(deltaY) < 2 && Math.abs(deltaX) < 2) return

    heroEl.style.transition = 'none'
    heroEl.style.transform = `translate3d(0, ${deltaY}px, 0)`
    heroEl.style.willChange = 'transform'

    if (controlsEl && Math.abs(deltaX) >= 2) {
      controlsEl.style.transition = 'none'
      controlsEl.style.transform = `translate3d(${deltaX}px, 0, 0)`
      controlsEl.style.willChange = 'transform'
    }

    // Commit inverted starting positions in one layout flush before playing GPU transition
    void heroEl.offsetHeight

    const transitionSpec = 'transform 340ms cubic-bezier(0.22, 1, 0.36, 1)'
    heroEl.style.transition = transitionSpec
    heroEl.style.transform = 'translate3d(0, 0, 0)'

    if (controlsEl && Math.abs(deltaX) >= 2) {
      controlsEl.style.transition = transitionSpec
      controlsEl.style.transform = 'translate3d(0, 0, 0)'
    }

    liftCleanupTimerRef.current = window.setTimeout(() => {
      heroEl.style.transition = ''
      heroEl.style.transform = ''
      heroEl.style.willChange = ''
      if (controlsEl) {
        controlsEl.style.transition = ''
        controlsEl.style.transform = ''
        controlsEl.style.willChange = ''
      }
      liftCleanupTimerRef.current = null
    }, 360)
  }, [isIdle])

  useEffect(() => {
    return () => {
      if (liftCleanupTimerRef.current !== null) {
        window.clearTimeout(liftCleanupTimerRef.current)
      }
    }
  }, [])

  return (
    <div>
      <div
        className={
          isIdle
            ? 'min-h-[calc(100vh-5.5rem)] sm:min-h-[calc(100vh-6rem)] md:min-h-[calc(100vh-3rem)] flex flex-col items-center justify-center py-6'
            : 'w-full mb-8'
        }
      >
        <div ref={searchHeroRef} className="w-full space-y-5">
          {/* Unified Google Gemini-style search bar */}
          <form
            onSubmit={(e) => {
              e.preventDefault()
              runSearch(query, mode)
            }}
            className="flex w-full items-center gap-3 rounded-full bg-[var(--bg-surface)] py-3 pl-6 pr-3 shadow-[var(--shadow-floating)] transition-shadow focus-within:shadow-[0_0_0_3px_var(--selection-row-bg),var(--shadow-floating)]"
          >
            <input
              ref={inputRef}
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t('search.placeholder')}
              className="w-full bg-transparent py-2.5 text-base sm:text-[17px] text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:outline-none"
            />
            {query ? (
              <button
                type="button"
                onClick={() => {
                  setQuery('')
                  inputRef.current?.focus()
                }}
                aria-label={t('common.clearText')}
                title={t('common.clearText')}
                className="btn-secondary flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              >
                <X className="h-4 w-4" />
              </button>
            ) : (
              <kbd className="pointer-events-none hidden sm:inline-flex shrink-0 items-center px-2 text-[11px] font-medium tabular-nums text-[var(--text-tertiary)]">
                Ctrl+K
              </kbd>
            )}
            <button
              type="submit"
              disabled={loading || !query.trim()}
              className="btn-silver inline-flex h-12 cursor-pointer items-center justify-center gap-2 rounded-full px-7 text-sm font-semibold disabled:opacity-40 disabled:cursor-not-allowed shrink-0"
            >
              {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4" />}
              <span>{loading ? t('search.searching') : t('search.searchBtn')}</span>
            </button>
          </form>

          {/* Controls below search bar */}
          <div className={`flex ${isIdle ? 'justify-center' : 'justify-start px-1'}`}>
            <div
              ref={controlsInnerRef}
              className={`inline-flex flex-wrap items-center gap-2.5 ${
                isIdle ? 'justify-center' : 'justify-start'
              }`}
            >
            <div className="inline-flex flex-wrap rounded-full border border-[var(--border-hairline)] bg-[var(--bg-surface-muted)] p-1">
              {(
                [
                  { id: 'smart', label: t('search.modeSmart') },
                  { id: 'itunes', label: t('search.modeItunes') },
                  { id: 'youtube', label: t('search.modeYoutube') },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => {
                    setMode(tab.id)
                    if (query.trim()) runSearch(query, tab.id)
                  }}
                  className={`cursor-pointer rounded-full px-3.5 py-1.5 text-xs font-medium transition-all ${
                    mode === tab.id
                      ? 'bg-[var(--bg-pill-active)] text-[var(--text-primary)] shadow-[var(--shadow-control)]'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            <button
              type="button"
              aria-pressed={addToCdDefault}
              onClick={() => setAddToCdDefault((v) => !v)}
              className={`inline-flex h-9 cursor-pointer items-center gap-2 rounded-full border px-4 text-xs transition-all select-none ${
                addToCdDefault
                  ? 'border-transparent bg-[var(--cta-primary-bg)] text-[var(--cta-primary-fg)] font-semibold shadow-[var(--shadow-control)]'
                  : 'border-[var(--border-hairline)] bg-[var(--bg-surface-muted)] text-[var(--text-secondary)] font-medium hover:border-[var(--border-control)] hover:text-[var(--text-primary)]'
              }`}
            >
              <Disc3 className="h-3.5 w-3.5 shrink-0" />
              <span>{t('search.autoAddToCd')}</span>
            </button>
            </div>
          </div>
        </div>
      </div>

      <AnimatePresence initial={false}>
        {selectedList.length > 0 && (
          <m.div
            key="search-selection-bar"
            variants={selectionBarVariants}
            initial="initial"
            animate="animate"
            exit="exit"
            className="sticky top-2 z-20 mb-3.5"
          >
            <div className="glass-floating flex flex-wrap items-center justify-between gap-3 squircle-lg border border-[var(--border-hairline)] px-4 py-2.5">
              <div className="flex items-center gap-2.5 text-xs">
                <span className="inline-flex h-6 min-w-6 items-center justify-center squircle-xs bg-[var(--cta-primary-bg)] px-2 font-semibold tabular-nums text-[var(--cta-primary-fg)]">
                  {selectedList.length}
                </span>
                <span className="font-medium text-[var(--text-primary)]">
                  {selectedList.length === 1
                    ? t('search.selectedOne')
                    : t('search.selectedMany')}
                </span>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setSelectedMap({})}
                  className="btn-secondary h-8 cursor-pointer squircle-sm px-3 text-xs font-medium text-[var(--text-secondary)]"
                >
                  {t('common.deselect')}
                </button>
                <button
                  type="button"
                  disabled={batchDownloading}
                  onClick={() => handleBatchDownload(selectedList)}
                  className="btn-primary inline-flex h-8 cursor-pointer items-center gap-1.5 squircle-sm px-4 text-xs font-semibold disabled:opacity-50"
                >
                  {batchDownloading ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Download className="h-3.5 w-3.5" />
                  )}
                  <span className="tabular-nums">{t('search.downloadAll', { count: selectedList.length })}</span>
                </button>
              </div>
            </div>
          </m.div>
        )}
      </AnimatePresence>

      {loading && (
        <m.div
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.24, delay: 0.08, ease: APPLE_EASE }}
          className="card-apple flex flex-col items-center justify-center squircle-lg px-6 py-12 text-center"
        >
          <Loader2 className="h-7 w-7 animate-spin text-[var(--text-primary)] mb-3" />
          <p className="text-sm font-semibold text-[var(--text-primary)]">
            {t('search.loadingTitle')}
          </p>
          <p className="text-xs text-[var(--text-secondary)] mt-1">
            {t('search.loadingSubtitle')}
          </p>
        </m.div>
      )}

      {!loading && results && (
        <div className="space-y-5">
          {!results.is_apple_music && !isPlaylistResults && totalDuplicatesCount > 0 && (
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 squircle-lg border border-[var(--sem-dup-border)] bg-[var(--sem-dup-bg)] p-4">
              <div className="flex items-center gap-2.5 text-xs text-[var(--sem-dup-fg)]">
                <AlertTriangle className="h-4 w-4 shrink-0" />
                <span>
                  <strong className="font-semibold tabular-nums">{totalDuplicatesCount}</strong>{' '}
                  {totalDuplicatesCount === 1
                    ? t('search.dupBannerOne')
                    : t('search.dupBannerMany')}
                </span>
              </div>
              <button
                type="button"
                onClick={handleRemoveDuplicates}
                className="inline-flex h-8 cursor-pointer items-center justify-center gap-1.5 squircle-sm border border-[var(--sem-dup-border)] bg-[var(--bg-surface)] px-3.5 text-xs font-semibold text-[var(--sem-dup-fg)] hover:opacity-85 transition-opacity shrink-0"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span className="tabular-nums">{t('search.removeDuplicatesBtn', { count: totalDuplicatesCount })}</span>
              </button>
            </div>
          )}

          {results.itunes.length > 0 && (
            <section className="space-y-3">
              {results.is_apple_music && (
                <div className="card-apple flex flex-col sm:flex-row sm:items-center justify-between gap-3 squircle-lg p-5">
                  <div>
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
                      {t('search.appleExtractedLabel')}
                    </div>
                    <div className="text-[15px] font-semibold tracking-[-0.015em] text-[var(--text-primary)] mt-0.5 tabular-nums">
                      {results.collection_title || t('search.appleExtractedFallback')} {t('search.tracksCount', { count: results.itunes.length })}
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-2 text-xs tabular-nums">
                      <span className="font-medium text-[var(--text-primary)]">
                        {t('search.newCount', { count: itunesNewItems.length })}
                      </span>
                      {itunesDuplicatesCount > 0 && (
                        <>
                          <span className="text-[var(--text-tertiary)]">·</span>
                          <span className="font-medium text-[var(--sem-dup-fg)]">
                            {t('search.dupsPresentCount', { count: itunesDuplicatesCount })}
                          </span>
                        </>
                      )}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    {totalDuplicatesCount > 0 && (
                      <button
                        type="button"
                        onClick={handleRemoveDuplicates}
                        className="inline-flex h-9 cursor-pointer items-center justify-center gap-1.5 squircle-md border border-[var(--sem-dup-border)] bg-[var(--sem-dup-bg)] px-3.5 text-xs font-semibold text-[var(--sem-dup-fg)] hover:opacity-85 transition-opacity"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        <span className="tabular-nums">{t('search.removeDuplicatesBtn', { count: totalDuplicatesCount })}</span>
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={batchDownloading || itunesNewItems.length === 0}
                      onClick={() => handleBatchDownload(itunesNewItems)}
                      title={
                        itunesNewItems.length === 0
                          ? t('search.allInPlaylistTitle')
                          : t('search.downloadNewTitle')
                      }
                      className="btn-primary inline-flex h-9 cursor-pointer items-center justify-center gap-2 squircle-md px-4 text-xs font-semibold disabled:opacity-45 disabled:cursor-not-allowed"
                    >
                      {batchDownloading ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Download className="h-3.5 w-3.5" />
                      )}
                      <span className="tabular-nums">
                        {itunesNewItems.length === 0
                          ? t('search.allInPlaylistBtn')
                          : itunesDuplicatesCount > 0
                            ? t('search.downloadNewBtn', { count: itunesNewItems.length })
                            : t('search.downloadAll', { count: itunesNewItems.length })}
                      </span>
                    </button>
                  </div>
                </div>
              )}

              <div className="flex items-center justify-between gap-2 px-1">
                <div className="flex items-center gap-2">
                  <Sparkles className="h-4 w-4 text-[var(--text-secondary)]" />
                  <h2 className="text-[15px] font-semibold tracking-[-0.015em] text-[var(--text-primary)]">
                    {t('search.studioResultsTitle')}
                  </h2>
                  <span className="badge-neutral rounded-full px-2 py-0.5 text-[11px] font-medium tabular-nums">
                    {results.itunes.length}
                  </span>
                </div>
                <div className="flex items-center gap-3">
                  {itunesNewItems.length > 1 && (
                    <button
                      type="button"
                      onClick={() => handleSelectAllFrom(results.itunes)}
                      className="cursor-pointer text-xs font-medium text-[var(--text-primary)] hover:underline tabular-nums"
                    >
                      {t('search.selectNewBtn', { count: itunesNewItems.length })}
                    </button>
                  )}
                  <span className="hidden sm:inline text-[11px] text-[var(--text-tertiary)]">
                    {t('search.studioResultsHint')}
                  </span>
                </div>
              </div>
              <div className="space-y-3">
                <AnimatePresence initial={false}>
                  {results.itunes.map((cand, idx) => renderCandidateCard(cand, idx))}
                </AnimatePresence>
              </div>
            </section>
          )}

          {results.youtube.length > 0 && (
            <section className="space-y-3">
              {!results.is_apple_music && isPlaylistResults && (
                <div className="card-apple flex flex-col sm:flex-row sm:items-center justify-between gap-3 squircle-lg p-5">
                  <div>
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
                      {t('search.youtubePlaylistLabel')}
                    </div>
                    <div className="text-[15px] font-semibold tracking-[-0.015em] text-[var(--text-primary)] mt-0.5 tabular-nums">
                      {results.collection_title || t('search.youtubePlaylistFallback')} {t('search.tracksCount', { count: results.youtube.length })}
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-2 text-xs tabular-nums">
                      <span className="font-medium text-[var(--text-primary)]">
                        {t('search.newCount', { count: youtubeNewItems.length })}
                      </span>
                      {youtubeDuplicatesCount > 0 && (
                        <>
                          <span className="text-[var(--text-tertiary)]">·</span>
                          <span className="font-medium text-[var(--sem-dup-fg)]">
                            {t('search.dupsPresentCount', { count: youtubeDuplicatesCount })}
                          </span>
                        </>
                      )}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    {totalDuplicatesCount > 0 && (
                      <button
                        type="button"
                        onClick={handleRemoveDuplicates}
                        className="inline-flex h-9 cursor-pointer items-center justify-center gap-1.5 squircle-md border border-[var(--sem-dup-border)] bg-[var(--sem-dup-bg)] px-3.5 text-xs font-semibold text-[var(--sem-dup-fg)] hover:opacity-85 transition-opacity"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        <span className="tabular-nums">{t('search.removeDuplicatesBtn', { count: totalDuplicatesCount })}</span>
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={batchDownloading || youtubeNewItems.length === 0}
                      onClick={() => handleBatchDownload(youtubeNewItems)}
                      className="btn-primary inline-flex h-9 cursor-pointer items-center justify-center gap-2 squircle-md px-4 text-xs font-semibold disabled:opacity-45 disabled:cursor-not-allowed"
                    >
                      {batchDownloading ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Download className="h-3.5 w-3.5" />
                      )}
                      <span className="tabular-nums">
                        {youtubeNewItems.length === 0
                          ? t('search.allInPlaylistBtn')
                          : youtubeDuplicatesCount > 0
                            ? t('search.downloadNewBtn', { count: youtubeNewItems.length })
                            : t('search.downloadAll', { count: youtubeNewItems.length })}
                      </span>
                    </button>
                  </div>
                </div>
              )}

              <div className="flex items-center justify-between gap-2 px-1">
                <div className="flex items-center gap-2">
                  <Youtube className="h-4 w-4 text-[var(--text-secondary)]" />
                  <h2 className="text-[15px] font-semibold tracking-[-0.015em] text-[var(--text-primary)]">
                    {t('search.youtubeResultsTitle')}
                  </h2>
                  <span className="badge-neutral rounded-full px-2 py-0.5 text-[11px] font-medium tabular-nums">
                    {results.youtube.length}
                  </span>
                </div>
                <div className="flex items-center gap-3">
                  {youtubeNewItems.length > 1 && (
                    <button
                      type="button"
                      onClick={() => handleSelectAllFrom(results.youtube)}
                      className="cursor-pointer text-xs font-medium text-[var(--text-primary)] hover:underline tabular-nums"
                    >
                      {t('search.selectNewBtn', { count: youtubeNewItems.length })}
                    </button>
                  )}
                  <span className="hidden sm:inline text-[11px] text-[var(--text-tertiary)]">
                    {t('search.youtubeResultsHint')}
                  </span>
                </div>
              </div>
              <div className="space-y-3">
                <AnimatePresence initial={false}>
                  {results.youtube.map((cand, idx) => renderCandidateCard(cand, idx))}
                </AnimatePresence>
              </div>
            </section>
          )}

          {results.itunes.length === 0 && results.youtube.length === 0 && (
            <div className="card-apple squircle-lg px-6 py-12 text-center">
              {removedAllAsDuplicates ? (
                <>
                  <p className="text-sm font-semibold text-[var(--text-primary)]">
                    {t('search.allDupRemovedTitle')}
                  </p>
                  <p className="text-xs text-[var(--text-secondary)] mt-1">
                    {t('search.allDupRemovedDesc')}
                  </p>
                </>
              ) : (
                <>
                  <p className="text-sm font-semibold text-[var(--text-primary)]">
                    {t('search.noResultsTitle', { query: results.query })}
                  </p>
                  <p className="text-xs text-[var(--text-secondary)] mt-1">
                    {t('search.noResultsDesc')}
                  </p>
                </>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  )
})
