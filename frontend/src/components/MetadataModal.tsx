import { useEffect, useMemo, useRef, useState } from 'react'
import { AnimatePresence, m } from 'framer-motion'
import {
  AlertTriangle,
  Ban,
  Check,
  Disc3,
  Download,
  ImagePlus,
  Loader2,
  Music2,
  RefreshCw,
  Save,
  Trash2,
  X,
  Youtube,
} from 'lucide-react'
import { api, formatDuration } from '../api'
import { formatDuplicateMatch, useI18n } from '../i18n'
import type { AppSettings, CdTrack, DownloadJob, JobStatus, SongCandidate, TrackMetadata } from '../types'
import { findPlaylistOrQueueDuplicate } from '../utils/duplicates'
import {
  collapseBannerVariants,
  modalBackdropVariants,
  modalPanelVariants,
} from '../utils/motion'
import { AnimatedCheckbox } from './AnimatedCheckbox'

const ACTIVE_JOB_STATUSES = new Set<JobStatus>([
  'queued',
  'resolving',
  'downloading',
  'converting',
  'tagging',
])

interface MetadataModalProps {
  mode: 'download' | 'edit'
  initialCandidate?: SongCandidate
  initialFilepath?: string
  initialMetadata?: Partial<TrackMetadata>
  tagsLoading?: boolean
  cdTracks?: CdTrack[]
  jobs?: DownloadJob[]
  settings: AppSettings
  onClose: () => void
  onDownloadSubmitted?: () => void
  onTagsSaved?: () => void
  onNotify: (message: string, tone?: 'success' | 'error') => void
}

export function MetadataModal({
  mode,
  initialCandidate,
  initialFilepath,
  initialMetadata,
  tagsLoading = false,
  cdTracks = [],
  jobs = [],
  settings,
  onClose,
  onDownloadSubmitted,
  onTagsSaved,
  onNotify,
}: MetadataModalProps) {
  const { t } = useI18n()
  const [title, setTitle] = useState(initialCandidate?.title ?? initialMetadata?.title ?? '')
  const [artist, setArtist] = useState(initialCandidate?.artist ?? initialMetadata?.artist ?? '')
  const [album, setAlbum] = useState(initialCandidate?.album ?? initialMetadata?.album ?? '')
  const [albumArtist, setAlbumArtist] = useState(
    initialCandidate?.album_artist ?? initialMetadata?.album_artist ?? initialCandidate?.artist ?? ''
  )
  const [trackNumber, setTrackNumber] = useState(
    initialCandidate?.track_number ?? initialMetadata?.track_number ?? ''
  )
  const [trackTotal, setTrackTotal] = useState(
    initialCandidate?.track_total ?? initialMetadata?.track_total ?? ''
  )
  const [discNumber, setDiscNumber] = useState(
    initialCandidate?.disc_number ?? initialMetadata?.disc_number ?? '1'
  )
  const [year, setYear] = useState(initialCandidate?.year ?? initialMetadata?.year ?? '')
  const [genre, setGenre] = useState(initialCandidate?.genre ?? initialMetadata?.genre ?? '')
  const [comment, setComment] = useState(initialMetadata?.comment ?? '')

  const [artworkUrl, setArtworkUrl] = useState(
    initialCandidate?.artwork_url ?? initialMetadata?.artwork_url ?? ''
  )
  const [artworkDataUrl, setArtworkDataUrl] = useState(initialMetadata?.artwork_data_url ?? '')
  const [artworkCacheUrl, setArtworkCacheUrl] = useState(
    initialMetadata?.artwork_cache_url ?? initialCandidate?.artwork_cache_url ?? ''
  )
  const [artworkPath, setArtworkPath] = useState('')
  const [clearCover, setClearCover] = useState(false)

  const [addToCd, setAddToCd] = useState(true)
  const [youtubeUrl, setYoutubeUrl] = useState(initialCandidate?.youtube_url ?? '')
  const [ytCandidates, setYtCandidates] = useState<SongCandidate[]>([])
  const [resolvingYt, setResolvingYt] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const hasAutoResolvedRef = useRef(false)
  const prevInitialMetadataRef = useRef<Partial<TrackMetadata> | undefined>(initialMetadata)
  const formSnapshotRef = useRef({
    title,
    artist,
    album,
    albumArtist,
    trackNumber,
    trackTotal,
    discNumber,
    year,
    genre,
    comment,
    clearCover,
    artworkPath,
    artworkDataUrl,
    artworkCacheUrl,
    artworkUrl,
  })
  formSnapshotRef.current = {
    title,
    artist,
    album,
    albumArtist,
    trackNumber,
    trackTotal,
    discNumber,
    year,
    genre,
    comment,
    clearCover,
    artworkPath,
    artworkDataUrl,
    artworkCacheUrl,
    artworkUrl,
  }

  useEffect(() => {
    if (mode !== 'edit' || !initialMetadata || prevInitialMetadataRef.current === initialMetadata) {
      return
    }
    const prev = prevInitialMetadataRef.current ?? {}
    prevInitialMetadataRef.current = initialMetadata
    const cur = formSnapshotRef.current
    if (cur.title === (prev.title ?? '')) setTitle(initialMetadata.title ?? '')
    if (cur.artist === (prev.artist ?? '')) setArtist(initialMetadata.artist ?? '')
    if (cur.album === (prev.album ?? '')) setAlbum(initialMetadata.album ?? '')
    if (cur.albumArtist === (prev.album_artist ?? '')) {
      setAlbumArtist(initialMetadata.album_artist ?? '')
    }
    if (cur.trackNumber === (prev.track_number ?? '')) {
      setTrackNumber(initialMetadata.track_number ?? '')
    }
    if (cur.trackTotal === (prev.track_total ?? '')) setTrackTotal(initialMetadata.track_total ?? '')
    if (cur.discNumber === (prev.disc_number ?? '1')) setDiscNumber(initialMetadata.disc_number ?? '1')
    if (cur.year === (prev.year ?? '')) setYear(initialMetadata.year ?? '')
    if (cur.genre === (prev.genre ?? '')) setGenre(initialMetadata.genre ?? '')
    if (cur.comment === (prev.comment ?? '')) setComment(initialMetadata.comment ?? '')
    if (!cur.clearCover && !cur.artworkPath && cur.artworkDataUrl === (prev.artwork_data_url ?? '')) {
      setArtworkDataUrl(initialMetadata.artwork_data_url ?? '')
    }
    if (!cur.clearCover && cur.artworkCacheUrl === (prev.artwork_cache_url ?? '')) {
      setArtworkCacheUrl(initialMetadata.artwork_cache_url ?? '')
    }
    if (!cur.clearCover && cur.artworkUrl === (prev.artwork_url ?? '')) {
      setArtworkUrl(initialMetadata.artwork_url ?? '')
    }
  }, [mode, initialMetadata])

  useEffect(() => {
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', handleEsc)
    return () => window.removeEventListener('keydown', handleEsc)
  }, [onClose])

  useEffect(() => {
    if (hasAutoResolvedRef.current) return
    const initTitle = initialCandidate?.title ?? initialMetadata?.title ?? ''
    const initArtist = initialCandidate?.artist ?? initialMetadata?.artist ?? ''
    if (mode === 'download' && !initialCandidate?.youtube_url && (initTitle || initArtist)) {
      hasAutoResolvedRef.current = true
      let active = true
      setResolvingYt(true)
      api
        .resolveSource(initTitle, initArtist, initialCandidate?.duration_sec || 0)
        .then((res) => {
          if (!active) return
          setYtCandidates(res.candidates || [])
          if (res.best?.youtube_url) {
            setYoutubeUrl(res.best.youtube_url)
          }
        })
        .catch(() => {})
        .finally(() => {
          if (active) setResolvingYt(false)
        })
      return () => {
        active = false
      }
    }
  }, [mode, initialCandidate, initialMetadata])

  const previewCover = clearCover
    ? ''
    : artworkDataUrl ||
      (artworkPath ? `/api/local-image?path=${encodeURIComponent(artworkPath)}` : '') ||
      artworkCacheUrl ||
      artworkUrl

  const handlePickImageFile = async () => {
    try {
      const res = await api.pickDialog('image', settings.output_dir)
      if (typeof res.selection === 'string' && res.selection) {
        setArtworkPath(res.selection)
        setArtworkDataUrl('')
        setArtworkCacheUrl('')
        setClearCover(false)
        onNotify(t('metadataModal.imageSelectedToast'), 'success')
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : t('metadataModal.imageSelectError'), 'error')
    }
  }

  const handleFileInputCover = (file: File | undefined) => {
    if (!file) return
    const reader = new FileReader()
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setArtworkDataUrl(reader.result)
        setArtworkPath('')
        setArtworkCacheUrl('')
        setClearCover(false)
      }
    }
    reader.readAsDataURL(file)
  }

  const handleReResolveYoutube = async () => {
    if (!title.trim() && !artist.trim()) return
    setResolvingYt(true)
    try {
      const res = await api.resolveSource(title, artist, initialCandidate?.duration_sec || 0)
      setYtCandidates(res.candidates || [])
      if (res.best?.youtube_url) {
        setYoutubeUrl(res.best.youtube_url)
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : t('metadataModal.sourceSearchFailed'), 'error')
    } finally {
      setResolvingYt(false)
    }
  }

  const filenamePreview = (() => {
    const cleanArtist = artist.trim()
    const cleanTitle = title.trim() || t('common.defaultTrackName')
    const base = cleanArtist ? `${cleanArtist} - ${cleanTitle}` : cleanTitle
    const prefix =
      settings.cd_prefix_track && /^\d+$/.test(trackNumber.trim())
        ? `${trackNumber.trim().padStart(2, '0')} - `
        : ''
    return `${prefix}${base}.mp3`.replace(/[<>:"/\\|?*]/g, '')
  })()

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

  const duplicateMatch = useMemo(() => {
    if (mode !== 'download') return null
    return findPlaylistOrQueueDuplicate(
      {
        title,
        artist,
        youtube_url: youtubeUrl,
        youtube_id: initialCandidate?.youtube_id,
        raw_title: initialCandidate?.raw_title,
        channel: initialCandidate?.channel,
        source: initialCandidate?.source,
      },
      cdTracks,
      activeJobsForDedup
    )
  }, [mode, title, artist, youtubeUrl, initialCandidate, cdTracks, activeJobsForDedup])

  const dupFormatted = useMemo(
    () => (duplicateMatch ? formatDuplicateMatch(duplicateMatch, t) : null),
    [duplicateMatch, t]
  )

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!title.trim()) {
      onNotify(t('metadataModal.missingTitleError'), 'error')
      return
    }
    if (mode === 'download' && dupFormatted) {
      onNotify(dupFormatted.detail, 'error')
      return
    }
    setSubmitting(true)
    try {
      if (mode === 'download') {
        const res = await api.enqueue([
          {
            title: title.trim(),
            artist: artist.trim(),
            album: album.trim(),
            album_artist: albumArtist.trim() || artist.trim(),
            track_number: trackNumber.trim(),
            track_total: trackTotal.trim(),
            disc_number: discNumber.trim() || '1',
            year: year.trim(),
            genre: genre.trim(),
            comment: comment.trim(),
            artwork_url: clearCover ? '' : artworkUrl.trim(),
            artwork_data_url: clearCover ? '' : artworkDataUrl,
            artwork_path: clearCover ? '' : artworkPath,
            duration_sec: initialCandidate?.duration_sec || 0,
            youtube_url: youtubeUrl.trim(),
            youtube_id: initialCandidate?.youtube_id || '',
            raw_title: initialCandidate?.raw_title || '',
            channel: initialCandidate?.channel || '',
            source: initialCandidate?.source || '',
            add_to_cd: addToCd,
          },
        ])
        if (!res.jobs || res.jobs.length === 0) {
          onNotify(t('metadataModal.alreadyInPlaylistOrQueueSkip'), 'error')
          return
        }
        onNotify(t('metadataModal.addedToQueueToast', { title: title.trim() }), 'success')
        onDownloadSubmitted?.()
        onClose()
      } else if (initialFilepath) {
        await api.updateTags(initialFilepath, {
          title: title.trim(),
          artist: artist.trim(),
          album: album.trim(),
          album_artist: albumArtist.trim(),
          track_number: trackNumber.trim(),
          track_total: trackTotal.trim(),
          disc_number: discNumber.trim(),
          year: year.trim(),
          genre: genre.trim(),
          comment: comment.trim(),
          artwork_url: clearCover ? '' : artworkUrl.trim(),
          artwork_data_url: clearCover ? '' : artworkDataUrl,
          artwork_path: clearCover ? '' : artworkPath,
          clear_cover: clearCover,
        })
        onNotify(t('metadataModal.tagsSavedToast'), 'success')
        onTagsSaved?.()
        onClose()
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : t('metadataModal.operationFailed'), 'error')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <m.div
      variants={modalBackdropVariants}
      initial="initial"
      animate="animate"
      exit="exit"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
      className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--bg-modal-backdrop)] p-4"
    >
      <m.div
        variants={modalPanelVariants}
        initial="initial"
        animate="animate"
        exit="exit"
        className="glass-modal w-full max-w-4xl max-h-[92vh] overflow-hidden squircle-xl border border-[var(--border-hairline)] flex flex-col"
      >
        {/* Fixed Header */}
        <div className="shrink-0 flex items-center justify-between border-b border-[var(--border-hairline)] px-6 py-4">
          <div className="flex items-center gap-3 min-w-0">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center squircle-sm border border-[var(--border-hairline)] bg-[var(--bg-control)] text-[var(--text-primary)]">
              <Disc3 className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <h2 className="flex items-center gap-2 text-[15px] font-semibold tracking-[-0.015em] text-[var(--text-primary)]">
                <span>
                  {mode === 'download'
                    ? t('metadataModal.titleDownload')
                    : t('metadataModal.titleEdit')}
                </span>
                {tagsLoading && (
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--text-tertiary)]" />
                )}
              </h2>
              <p className="text-[11px] text-[var(--text-secondary)] font-mono truncate max-w-xl">
                {mode === 'download' ? filenamePreview : initialFilepath}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="squircle-sm p-1.5 text-[var(--text-secondary)] hover:bg-[var(--bg-control)] hover:text-[var(--text-primary)] transition-colors"
            aria-label={t('common.close')}
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Form with scrollable body + anchored footer */}
        <form onSubmit={handleSubmit} className="flex flex-1 flex-col min-h-0 overflow-hidden">
          <div className="flex-1 overflow-y-auto overscroll-contain p-6">
            <div className="space-y-4">
              <div className="grid grid-cols-1 md:grid-cols-12 gap-6">
                {/* Left column: Cover art + Source selector */}
                <div className="md:col-span-4 space-y-4">
                  <div className="squircle-lg border border-[var(--border-hairline)] bg-[var(--bg-surface-muted)] p-3">
                    <div className="aspect-square w-full overflow-hidden squircle-md border border-[var(--border-hairline)] bg-[var(--bg-surface)] flex items-center justify-center relative group">
                      {previewCover ? (
                        <img
                          src={previewCover}
                          alt={t('metadataModal.coverAlt')}
                          className="h-full w-full object-cover"
                        />
                      ) : (
                        <div className="flex flex-col items-center gap-2 text-[var(--text-tertiary)]">
                          <Music2 className="h-10 w-10" />
                          <span className="text-xs">
                            {artworkPath ? t('metadataModal.localImageReady') : t('metadataModal.noCover')}
                          </span>
                        </div>
                      )}
                    </div>

                    <div className="mt-3 grid grid-cols-2 gap-2">
                      <label className="btn-secondary flex h-8 cursor-pointer items-center justify-center gap-1.5 squircle-sm px-2.5 text-xs font-medium">
                        <ImagePlus className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
                        <span>{t('metadataModal.uploadFile')}</span>
                        <input
                          type="file"
                          accept="image/jpeg,image/png,image/webp"
                          className="hidden"
                          onChange={(e) => handleFileInputCover(e.target.files?.[0])}
                        />
                      </label>
                      <button
                        type="button"
                        onClick={() => {
                          setArtworkDataUrl('')
                          setArtworkUrl('')
                          setArtworkCacheUrl('')
                          setArtworkPath('')
                          setClearCover(true)
                        }}
                        className="btn-secondary flex h-8 items-center justify-center gap-1.5 squircle-sm px-2.5 text-xs font-medium text-[var(--text-secondary)] hover:border-[var(--sem-error-border)] hover:bg-[var(--sem-error-bg)] hover:text-[var(--sem-error-fg)]"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        <span>{t('common.remove')}</span>
                      </button>
                    </div>

                    <button
                      type="button"
                      onClick={handlePickImageFile}
                      className="mt-2 h-8 w-full squircle-sm border border-dashed border-[var(--border-control)] text-[11px] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] transition-colors"
                    >
                      {t('metadataModal.browseFromPc')}
                    </button>

                    <div className="mt-3">
                      <label className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">
                        {t('metadataModal.coverUrlLabel')}
                      </label>
                      <input
                        type="url"
                        value={artworkUrl}
                        onChange={(e) => {
                          setArtworkUrl(e.target.value)
                          setArtworkDataUrl('')
                          setArtworkCacheUrl('')
                          setClearCover(false)
                        }}
                        placeholder="https://..."
                        className="input-apple h-8 w-full squircle-sm px-2.5 text-xs font-mono"
                      />
                    </div>
                  </div>

                  {mode === 'download' && (
                    <div className="squircle-lg border border-[var(--border-hairline)] bg-[var(--bg-surface-muted)] p-3 space-y-2.5">
                      <div className="flex items-center justify-between">
                        <div className="flex items-center gap-1.5 text-xs font-medium text-[var(--text-primary)]">
                          <Youtube className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
                          <span>{t('metadataModal.audioSource')}</span>
                        </div>
                        <button
                          type="button"
                          onClick={handleReResolveYoutube}
                          disabled={resolvingYt}
                          className="flex items-center gap-1 text-[11px] font-medium text-[var(--text-primary)] hover:underline disabled:opacity-50"
                        >
                          <RefreshCw className={`h-3 w-3 ${resolvingYt ? 'animate-spin' : ''}`} />
                          {t('metadataModal.findMatch')}
                        </button>
                      </div>

                      {resolvingYt ? (
                        <div className="flex items-center gap-2 py-2 text-xs text-[var(--text-secondary)]">
                          <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--text-primary)]" />
                          <span>{t('metadataModal.resolvingAudio')}</span>
                        </div>
                      ) : ytCandidates.length > 0 ? (
                        <div data-lenis-prevent className="space-y-1.5 max-h-40 overflow-y-auto pr-1">
                          {ytCandidates.slice(0, 4).map((cand) => {
                            const selected = youtubeUrl === cand.youtube_url
                            return (
                              <button
                                key={cand.id}
                                type="button"
                                onClick={() => setYoutubeUrl(cand.youtube_url)}
                                className={`w-full text-left squircle-sm border p-2 transition-colors ${
                                  selected
                                    ? 'border-[var(--selection-row-border)] bg-[var(--selection-row-bg)] shadow-[var(--shadow-control)]'
                                    : 'border-[var(--border-hairline)] bg-[var(--bg-surface)] hover:border-[var(--border-control)]'
                                }`}
                              >
                                <div className="flex items-start justify-between gap-2">
                                  <span className="text-[11px] font-medium text-[var(--text-primary)] line-clamp-2">
                                    {cand.raw_title || cand.title}
                                  </span>
                                  {selected && (
                                    <Check className="h-3.5 w-3.5 shrink-0 text-[var(--text-primary)]" />
                                  )}
                                </div>
                                <div className="mt-1 flex items-center justify-between text-[10px] text-[var(--text-secondary)]">
                                  <span className="truncate max-w-[140px]">{cand.channel}</span>
                                  <span className="tabular-nums">
                                    {formatDuration(cand.duration_sec)}
                                  </span>
                                </div>
                              </button>
                            )
                          })}
                        </div>
                      ) : (
                        <input
                          type="url"
                          value={youtubeUrl}
                          onChange={(e) => setYoutubeUrl(e.target.value)}
                          placeholder={t('metadataModal.youtubeUrlPlaceholder')}
                          className="input-apple h-8 w-full squircle-sm px-2.5 text-xs font-mono"
                        />
                      )}
                    </div>
                  )}
                </div>

                {/* Right column: ID3 Tags */}
                <div className="md:col-span-8 space-y-4">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                    <div className="sm:col-span-2">
                      <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5">
                        {t('metadataModal.titleLabel')}
                      </label>
                      <input
                        type="text"
                        required
                        value={title}
                        onChange={(e) => setTitle(e.target.value)}
                        placeholder={t('metadataModal.titlePlaceholder')}
                        className="input-apple h-9 w-full squircle-md px-3 text-[13px]"
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5">
                        {t('metadataModal.artistLabel')}
                      </label>
                      <input
                        type="text"
                        value={artist}
                        onChange={(e) => setArtist(e.target.value)}
                        placeholder={t('metadataModal.artistPlaceholder')}
                        className="input-apple h-9 w-full squircle-md px-3 text-[13px]"
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5">
                        {t('metadataModal.albumLabel')}
                      </label>
                      <input
                        type="text"
                        value={album}
                        onChange={(e) => setAlbum(e.target.value)}
                        placeholder={t('metadataModal.albumPlaceholder')}
                        className="input-apple h-9 w-full squircle-md px-3 text-[13px]"
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5">
                        {t('metadataModal.albumArtistLabel')}
                      </label>
                      <input
                        type="text"
                        value={albumArtist}
                        onChange={(e) => setAlbumArtist(e.target.value)}
                        placeholder={t('metadataModal.albumArtistPlaceholder')}
                        className="input-apple h-9 w-full squircle-md px-3 text-[13px]"
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5">
                        {t('metadataModal.genreLabel')}
                      </label>
                      <input
                        type="text"
                        value={genre}
                        onChange={(e) => setGenre(e.target.value)}
                        placeholder={t('metadataModal.genrePlaceholder')}
                        className="input-apple h-9 w-full squircle-md px-3 text-[13px]"
                      />
                    </div>

                    <div className="grid grid-cols-3 gap-2">
                      <div>
                        <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5">
                          {t('metadataModal.trackNumberLabel')}
                        </label>
                        <input
                          type="text"
                          value={trackNumber}
                          onChange={(e) => setTrackNumber(e.target.value)}
                          placeholder="1"
                          className="input-apple h-9 w-full squircle-md px-3 text-[13px] tabular-nums"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5">
                          {t('metadataModal.trackTotalLabel')}
                        </label>
                        <input
                          type="text"
                          value={trackTotal}
                          onChange={(e) => setTrackTotal(e.target.value)}
                          placeholder="12"
                          className="input-apple h-9 w-full squircle-md px-3 text-[13px] tabular-nums"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5">
                          {t('metadataModal.discLabel')}
                        </label>
                        <input
                          type="text"
                          value={discNumber}
                          onChange={(e) => setDiscNumber(e.target.value)}
                          placeholder="1"
                          className="input-apple h-9 w-full squircle-md px-3 text-[13px] tabular-nums"
                        />
                      </div>
                    </div>

                    <div>
                      <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5">
                        {t('metadataModal.yearLabel')}
                      </label>
                      <input
                        type="text"
                        maxLength={4}
                        value={year}
                        onChange={(e) => setYear(e.target.value)}
                        placeholder="2013"
                        className="input-apple h-9 w-full squircle-md px-3 text-[13px] tabular-nums"
                      />
                    </div>

                    <div className="sm:col-span-2">
                      <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5">
                        {t('metadataModal.commentLabel')}
                      </label>
                      <input
                        type="text"
                        value={comment}
                        onChange={(e) => setComment(e.target.value)}
                        placeholder={t('metadataModal.commentPlaceholder')}
                        className="input-apple h-9 w-full squircle-md px-3 text-[13px]"
                      />
                    </div>
                  </div>

                  {/* CD Compatibility Notice */}
                  <div className="squircle-md border border-[var(--border-hairline)] bg-[var(--bg-surface-muted)] p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="space-y-0.5">
                      <div className="flex items-center gap-2 text-xs font-medium text-[var(--text-primary)] tabular-nums">
                        <span className="h-2 w-2 rounded-full bg-[var(--text-primary)] opacity-80" />
                        <span>
                          {t('metadataModal.encodingLine', {
                            id3: settings.id3v23 ? 'ID3v2.3 + ID3v1' : 'ID3v2.4',
                            bitrate: settings.bitrate,
                            rate: settings.sample_rate / 1000,
                          })}
                        </span>
                      </div>
                      <p className="text-[11px] text-[var(--text-secondary)]">
                        {t('metadataModal.encodingDesc')}
                      </p>
                    </div>

                    {mode === 'download' && (
                      <label className="flex h-8 items-center gap-2 cursor-pointer select-none shrink-0 squircle-sm border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3">
                        <AnimatedCheckbox
                          checked={addToCd}
                          onChange={setAddToCd}
                          size="sm"
                        />
                        <span className="text-xs font-medium text-[var(--text-primary)]">
                          {t('metadataModal.addToCdLabel')}
                        </span>
                      </label>
                    )}
                  </div>
                </div>
              </div>

              <AnimatePresence>
                {duplicateMatch && dupFormatted && (
                  <m.div
                    key="dup-modal-alert"
                    variants={collapseBannerVariants}
                    initial="initial"
                    animate="animate"
                    exit="exit"
                    className="badge-dup flex items-center gap-2.5 squircle-md px-4 py-3 text-xs"
                  >
                    <AlertTriangle className="h-4 w-4 shrink-0" />
                    <span>
                      <strong className="font-semibold">{dupFormatted.label}:</strong>{' '}
                      {dupFormatted.detail}. {t('metadataModal.duplicateAlertSuffix')}
                    </span>
                  </m.div>
                )}
              </AnimatePresence>
            </div>
          </div>

          {/* Fixed Footer actions */}
          <div className="shrink-0 flex items-center justify-end gap-2.5 border-t border-[var(--border-hairline)] bg-[var(--bg-surface-muted)]/60 px-6 py-4">
            <button
              type="button"
              onClick={onClose}
              className="btn-secondary h-9 squircle-md px-4 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            >
              {t('common.cancel')}
            </button>
            <button
              type="submit"
              disabled={submitting || Boolean(duplicateMatch)}
              className={`inline-flex h-9 items-center gap-2 squircle-md px-5 text-xs font-semibold disabled:cursor-not-allowed ${
                duplicateMatch
                  ? 'border border-[var(--sem-dup-border)] bg-[var(--sem-dup-bg)] text-[var(--sem-dup-fg)] opacity-75'
                  : 'btn-primary disabled:opacity-45'
              }`}
            >
              {submitting ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : duplicateMatch ? (
                <Ban className="h-3.5 w-3.5" />
              ) : mode === 'download' ? (
                <Download className="h-3.5 w-3.5" />
              ) : (
                <Save className="h-3.5 w-3.5" />
              )}
              <span className="tabular-nums">
                {duplicateMatch
                  ? duplicateMatch.kind === 'in_queue'
                    ? t('search.alreadyInQueueBtn')
                    : t('search.alreadyInPlaylistBtn')
                  : mode === 'download'
                    ? t('metadataModal.downloadBtn', { bitrate: settings.bitrate })
                    : t('metadataModal.saveTagsBtn')}
              </span>
            </button>
          </div>
        </form>
      </m.div>
    </m.div>
  )
}
