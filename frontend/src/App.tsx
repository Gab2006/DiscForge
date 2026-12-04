import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AnimatePresence, LazyMotion, MotionConfig, domAnimation, m } from 'framer-motion'
import {
  AlertCircle,
  ArrowUp,
  CheckCircle2,
  Disc3,
  Download,
  FolderOpen,
  Library,
  PanelLeftClose,
  PanelLeftOpen,
  Search,
  Settings,
  X,
} from 'lucide-react'
import { api } from './api'
import {
  AudioPlayerBar,
  PLAYER_VOLUME_STORAGE_KEY,
  getSavedPlayerVolume,
} from './components/AudioPlayerBar'
import { CdProjectView } from './components/CdProjectView'
import { DiscForgeLogo } from './components/DiscForgeLogo'
import { LibraryView } from './components/LibraryView'
import { MetadataModal } from './components/MetadataModal'
import { QueueView } from './components/QueueView'
import { SearchView } from './components/SearchView'
import { SettingsView } from './components/SettingsView'
import {
  SPRING_SNAPPY,
  useLenisContainer,
} from './utils/motion'
import { isSupportedLocale, useI18n } from './i18n'
import { useTheme } from './utils/theme'
import type {
  AppSettings,
  AppStatePayload,
  AudioPreviewTrack,
  CdProjectState,
  DownloadJob,
  HealthInfo,
  HistoryItem,
  JobStatus,
  SongCandidate,
  SseEventPayload,
  TrackMetadata,
} from './types'

const ACTIVE_JOB_STATUSES = new Set<JobStatus>([
  'queued',
  'resolving',
  'downloading',
  'converting',
  'tagging',
])

type NavTab = 'search' | 'queue' | 'cd' | 'library' | 'settings'

interface ToastItem {
  id: number
  message: string
  tone: 'success' | 'error'
}

const FALLBACK_SETTINGS: AppSettings = {
  output_dir: '',
  bitrate: '320',
  sample_rate: 44100,
  id3v23: true,
  embed_cover: true,
  cover_max_size: 500,
  cd_prefix_track: true,
  cd_capacity_mb: 700,
  cd_max_minutes: 80,
  cd_project_name: 'Il Mio CD MP3',
  cd_warn_long_names: true,
  cd_max_filename_chars: 64,
  cd_max_folder_chars: 64,
  cd_split_folders: true,
  cd_folder_size: 25,
  max_concurrent_downloads: 2,
  theme: 'system',
  language: 'en',
  sidebar_collapsed: false,
}

const SIDEBAR_COLLAPSED_STORAGE_KEY = 'discforge.sidebar_collapsed'

export default function App() {
  const { theme, setTheme, resetTheme } = useTheme()
  const { locale, setLocale, resetLocale, t } = useI18n()
  const [activeTab, setActiveTab] = useState<NavTab>('search')
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => {
    try {
      return localStorage.getItem(SIDEBAR_COLLAPSED_STORAGE_KEY) === '1'
    } catch {
      return false
    }
  })
  const [settings, setSettings] = useState<AppSettings>(FALLBACK_SETTINGS)
  const [jobs, setJobs] = useState<DownloadJob[]>([])
  const [history, setHistory] = useState<HistoryItem[]>([])
  const [cdProject, setCdProject] = useState<CdProjectState>({
    tracks: [],
    track_count: 0,
    total_bytes: 0,
    total_duration_sec: 0,
  })
  const [health, setHealth] = useState<HealthInfo | null>(null)
  const [toasts, setToasts] = useState<ToastItem[]>([])

  // Modal state
  const [downloadModalCandidate, setDownloadModalCandidate] = useState<SongCandidate | null>(null)
  const [editModalData, setEditModalData] = useState<{
    filepath: string
    metadata: Partial<TrackMetadata>
    tagsLoading?: boolean
  } | null>(null)
  const editModalReqIdRef = useRef(0)

  // Audio preview player & Lenis smooth scroll container
  const audioRef = useRef<HTMLAudioElement | null>(null)
  const activePreviewSrcRef = useRef<string | null>(null)
  const showScrollTopRef = useRef(false)
  const [showScrollTop, setShowScrollTop] = useState(false)
  const [activePreview, setActivePreview] = useState<AudioPreviewTrack | null>(null)
  const [isPlayingPreview, setIsPlayingPreview] = useState(false)
  const [isSubModalOpen, setIsSubModalOpen] = useState(false)
  const isModalOpen = Boolean(downloadModalCandidate || editModalData || isSubModalOpen)

  useEffect(() => {
    activePreviewSrcRef.current = activePreview?.src ?? null
  }, [activePreview])

  const handleMainScroll = useCallback((scroll: number) => {
    const next = scroll > 280
    if (next !== showScrollTopRef.current) {
      showScrollTopRef.current = next
      setShowScrollTop(next)
    }
  }, [])

  const {
    wrapperRef: mainRef,
    contentRef: scrollContentRef,
    lenisRef,
  } = useLenisContainer<HTMLElement>({
    paused: isModalOpen,
    onScroll: handleMainScroll,
  })

  const toggleSidebarCollapsed = useCallback(() => {
    const next = !sidebarCollapsed
    setSidebarCollapsed(next)
    try {
      localStorage.setItem(SIDEBAR_COLLAPSED_STORAGE_KEY, next ? '1' : '0')
    } catch {
      // Ignore storage failures
    }
    api.saveSettings({ sidebar_collapsed: next }).catch(() => {})
  }, [sidebarCollapsed])

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'b') {
        const target = event.target as HTMLElement | null
        const tagName = target?.tagName
        if (tagName === 'INPUT' || tagName === 'TEXTAREA' || target?.isContentEditable) {
          return
        }
        event.preventDefault()
        toggleSidebarCollapsed()
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [toggleSidebarCollapsed])

  useEffect(() => {
    showScrollTopRef.current = false
    setShowScrollTop(false)
    setIsSubModalOpen(false)
    lenisRef.current?.scrollTo(0, { immediate: true })
    if (activeTab === 'library') {
      api
        .refreshLibrary()
        .then((res) => {
          if (res.removed_count > 0) setHistory(res.history)
        })
        .catch(() => {})
    }
  }, [activeTab, lenisRef])

  useEffect(() => {
    let lastRefreshAt = 0
    const triggerRefresh = () => {
      if (document.visibilityState === 'hidden') return
      const now = Date.now()
      if (now - lastRefreshAt < 1000) return
      lastRefreshAt = now
      api
        .refreshLibrary()
        .then((res) => {
          if (res.removed_count > 0) setHistory(res.history)
        })
        .catch(() => {})
    }
    window.addEventListener('focus', triggerRefresh)
    document.addEventListener('visibilitychange', triggerRefresh)
    return () => {
      window.removeEventListener('focus', triggerRefresh)
      document.removeEventListener('visibilitychange', triggerRefresh)
    }
  }, [])

  const notify = useCallback((message: string, tone: 'success' | 'error' = 'success') => {
    const id = Date.now() + Math.random()
    setToasts((prev) => [...prev.slice(-3), { id, message, tone }])
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id))
    }, 4500)
  }, [])

  const applySyncedSettings = useCallback(
    (nextSettings: AppSettings) => {
      setSettings(nextSettings)
      if (nextSettings.theme === 'light' || nextSettings.theme === 'dark') {
        setTheme(nextSettings.theme)
      }
      if (isSupportedLocale(nextSettings.language)) {
        setLocale(nextSettings.language)
      }
      if (typeof nextSettings.sidebar_collapsed === 'boolean') {
        setSidebarCollapsed(nextSettings.sidebar_collapsed)
        try {
          localStorage.setItem(
            SIDEBAR_COLLAPSED_STORAGE_KEY,
            nextSettings.sidebar_collapsed ? '1' : '0'
          )
        } catch {
          // Ignore storage failures
        }
      }
    },
    [setLocale, setTheme]
  )

  const applyStatePayload = useCallback(
    (payload: AppStatePayload) => {
      if (payload.settings) applySyncedSettings(payload.settings)
      if (payload.jobs) setJobs(payload.jobs)
      if (payload.history) setHistory(payload.history)
      if (payload.cd_project) setCdProject(payload.cd_project)
    },
    [applySyncedSettings]
  )

  useEffect(() => {
    api.health().then(setHealth).catch(() => {})
    api
      .getState()
      .then(applyStatePayload)
      .catch((err) => notify(err instanceof Error ? err.message : t('app.backendConnectionFailed'), 'error'))

    let hadError = false
    const sse = new EventSource('/api/events')
    sse.onopen = () => {
      if (hadError) {
        hadError = false
        api.getState().then(applyStatePayload).catch(() => {})
      }
    }
    sse.onerror = () => {
      hadError = true
    }
    sse.onmessage = (event) => {
      try {
        const parsed = JSON.parse(event.data) as SseEventPayload
        const data = parsed?.data
        if (!data) return
        switch (parsed.type) {
          case 'job_progress': {
            const jobId = data.id
            if (!jobId) break
            setJobs((prev) =>
              prev.map((j) =>
                j.id === jobId
                  ? {
                      ...j,
                      status: data.status ?? j.status,
                      stage_label: data.stage_label ?? j.stage_label,
                      progress: data.progress ?? j.progress,
                      speed: data.speed ?? '',
                      eta: data.eta ?? '',
                    }
                  : j
              )
            )
            break
          }
          case 'job_update': {
            const updated = data.job
            if (!updated) break
            setJobs((prev) => {
              const exists = prev.some((j) => j.id === updated.id)
              if (exists) {
                return prev.map((j) => (j.id === updated.id ? updated : j))
              }
              return [updated, ...prev]
            })
            break
          }
          case 'jobs_sync': {
            if (data.jobs) setJobs(data.jobs)
            break
          }
          case 'cd_updated': {
            if (data.cd_project) setCdProject(data.cd_project)
            break
          }
          case 'history_updated': {
            if (data.history) setHistory(data.history)
            break
          }
          case 'settings_updated': {
            if (data.settings) applySyncedSettings(data.settings)
            break
          }
          default:
            applyStatePayload(data)
            break
        }
      } catch {
        // ignore malformed heartbeat
      }
    }
    return () => {
      sse.close()
    }
  }, [applyStatePayload, applySyncedSettings, notify])

  const stopAndClearPreview = useCallback(() => {
    const audio = audioRef.current
    if (audio) {
      audio.pause()
      audio.removeAttribute('src')
      audio.load()
    }
    activePreviewSrcRef.current = null
    setActivePreview(null)
    setIsPlayingPreview(false)
  }, [])

  const handleTogglePreview = useCallback(
    (track: AudioPreviewTrack) => {
      const audio = audioRef.current
      if (!audio) return
      if (activePreviewSrcRef.current === track.src) {
        if (audio.paused) {
          audio.play().catch(() => {})
          setIsPlayingPreview(true)
        } else {
          audio.pause()
          setIsPlayingPreview(false)
        }
        return
      }
      activePreviewSrcRef.current = track.src
      setActivePreview(track)
      audio.volume = getSavedPlayerVolume()
      audio.src = track.src
      audio
        .play()
        .then(() => setIsPlayingPreview(true))
        .catch(() => {
          setIsPlayingPreview(false)
          notify(t('app.previewError'), 'error')
        })
    },
    [notify]
  )

  const handleOpenEditTags = useCallback(
    async (filepath: string, prefill?: Partial<TrackMetadata>) => {
      const reqId = ++editModalReqIdRef.current
      setEditModalData({ filepath, metadata: prefill ?? {}, tagsLoading: true })
      try {
        const tags = await api.readTags(filepath)
        if (editModalReqIdRef.current !== reqId) return
        setEditModalData((prev) =>
          prev && prev.filepath === filepath
            ? { filepath, metadata: tags, tagsLoading: false }
            : prev
        )
      } catch (err) {
        if (editModalReqIdRef.current !== reqId) return
        setEditModalData(null)
        notify(err instanceof Error ? err.message : t('app.readTagsError'), 'error')
      }
    },
    [notify]
  )

  const handleOpenMetadataModal = useCallback((cand: SongCandidate) => {
    setDownloadModalCandidate(cand)
  }, [])

  const handleNavigateQueue = useCallback(() => {
    setActiveTab('queue')
  }, [])

  const handleCloseDownloadModal = useCallback(() => {
    setDownloadModalCandidate(null)
  }, [])

  const handleCloseEditModal = useCallback(() => {
    editModalReqIdRef.current += 1
    setEditModalData(null)
  }, [])

  const handleResetAll = useCallback(async () => {
    const res = await api.resetAll()
    stopAndClearPreview()
    editModalReqIdRef.current += 1
    setDownloadModalCandidate(null)
    setEditModalData(null)
    setIsSubModalOpen(false)
    applyStatePayload(res.state ?? {})
    try {
      localStorage.removeItem(SIDEBAR_COLLAPSED_STORAGE_KEY)
      localStorage.removeItem(PLAYER_VOLUME_STORAGE_KEY)
    } catch {
      // Ignore storage failures
    }
    setSidebarCollapsed(false)
    resetTheme()
    resetLocale()
    notify(t('app.resetComplete'), 'success')
  }, [applyStatePayload, notify, resetLocale, resetTheme, stopAndClearPreview, t])

  const handleScrollBy = useCallback(
    (deltaY: number) => {
      const lenis = lenisRef.current
      if (lenis) {
        const next = Math.max(0, Math.min(lenis.limit, lenis.scroll + deltaY))
        lenis.scrollTo(next, { immediate: true })
        return
      }
      if (mainRef.current) {
        mainRef.current.scrollTop += deltaY
      }
    },
    [lenisRef, mainRef]
  )

  const activeJobCount = useMemo(() => {
    let count = 0
    for (const j of jobs) {
      if (ACTIVE_JOB_STATUSES.has(j.status)) count += 1
    }
    return count
  }, [jobs])

  // Isolate 250ms SSE progress ticks so SearchView/MetadataModal never re-evaluate on speed/pct changes
  const dedupJobsCacheRef = useRef<{ sig: string; list: DownloadJob[] }>({ sig: '', list: [] })
  const activeDedupJobs = useMemo(() => {
    const active = jobs.filter((j) => ACTIVE_JOB_STATUSES.has(j.status))
    const sig = active
      .map((j) => `${j.id}:${j.youtube_url}:${j.metadata.title}:${j.metadata.artist}`)
      .join('|')
    if (sig === dedupJobsCacheRef.current.sig) {
      return dedupJobsCacheRef.current.list
    }
    dedupJobsCacheRef.current = { sig, list: active }
    return active
  }, [jobs])

  const navItems: Array<{
    id: NavTab
    label: string
    icon: typeof Search
    badge?: number | string
    badgeActive?: boolean
  }> = [
    { id: 'search', label: t('nav.search'), icon: Search },
    {
      id: 'queue',
      label: t('nav.queue'),
      icon: Download,
      badge: activeJobCount > 0 ? activeJobCount : undefined,
      badgeActive: activeJobCount > 0,
    },
    {
      id: 'cd',
      label: t('nav.cd'),
      icon: Disc3,
      badge: cdProject.track_count > 0 ? cdProject.track_count : undefined,
    },
    {
      id: 'library',
      label: t('nav.library'),
      icon: Library,
      badge: history.length > 0 ? history.length : undefined,
    },
    { id: 'settings', label: t('nav.settings'), icon: Settings },
  ]

  const activeNavIndex = Math.max(
    0,
    navItems.findIndex((item) => item.id === activeTab)
  )

  return (
    <LazyMotion features={domAnimation}>
      <MotionConfig reducedMotion="user">
        <div className="flex h-screen w-screen overflow-hidden bg-[var(--bg-canvas)] text-[var(--text-primary)]">
          <audio
            ref={audioRef}
            onEnded={() => setIsPlayingPreview(false)}
            onPause={() => setIsPlayingPreview(false)}
            onPlay={() => setIsPlayingPreview(true)}
          />

          {/* Sidebar (always visible on the left; vibrancy rail with single CSS width transition & GPU-only active pill) */}
          <aside
            className={`flex shrink-0 flex-col overflow-hidden border-r border-[var(--border-hairline)] glass-sidebar transition-[width] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] ${
              sidebarCollapsed ? 'w-[65px]' : 'w-56 md:w-64'
            }`}
          >
            {/* Brand & Collapse Toggle */}
            <div className="flex h-14 shrink-0 items-center justify-between border-b border-[var(--border-hairline)] px-4">
              <div
                className={`flex min-w-0 items-center overflow-hidden whitespace-nowrap transition-opacity duration-150 ${
                  sidebarCollapsed ? 'w-0 opacity-0 pointer-events-none' : 'opacity-100'
                }`}
                aria-hidden={sidebarCollapsed}
              >
                <div className="flex items-center gap-2.5 pr-2">
                  <DiscForgeLogo className="h-7 w-7 shrink-0 shadow-[var(--shadow-control)] rounded-[7px]" />
                  <div className="flex items-center gap-1.5 leading-none">
                    <span className="text-[13px] font-semibold tracking-[-0.015em] text-[var(--text-primary)]">
                      DiscForge
                    </span>
                    <span className="squircle-xs badge-neutral px-1.5 py-0.5 text-[10px] font-medium tabular-nums">
                      MP3
                    </span>
                  </div>
                </div>
              </div>

              <button
                type="button"
                onClick={toggleSidebarCollapsed}
                className="inline-flex h-8 w-8 shrink-0 items-center justify-center squircle-sm text-[var(--text-secondary)] hover:bg-[var(--bg-control)] hover:text-[var(--text-primary)] active:scale-95 transition-[background-color,color,transform] duration-150"
                title={
                  sidebarCollapsed
                    ? t('nav.expandSidebarShortcut')
                    : t('nav.collapseSidebarShortcut')
                }
                aria-label={
                  sidebarCollapsed ? t('nav.expandSidebar') : t('nav.collapseSidebar')
                }
                aria-expanded={!sidebarCollapsed}
              >
                {sidebarCollapsed ? (
                  <PanelLeftOpen className="h-4 w-4" />
                ) : (
                  <PanelLeftClose className="h-4 w-4" />
                )}
              </button>
            </div>

            {/* Navigation */}
            <nav className="flex-1 p-3">
              <div className="relative">
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute left-0 right-0 top-0 h-9 squircle-md border border-[var(--border-hairline)] bg-[var(--bg-pill-active)] shadow-[var(--shadow-control)] transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] will-change-transform"
                  style={{
                    transform: `translate3d(0, ${activeNavIndex * 40}px, 0)`,
                  }}
                />
                <div className="space-y-1">
                  {navItems.map((item) => {
                    const Icon = item.icon
                    const isActive = activeTab === item.id
                    const collapsedTitle =
                      item.badge !== undefined ? `${item.label} (${item.badge})` : item.label
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => setActiveTab(item.id)}
                        title={sidebarCollapsed ? collapsedTitle : undefined}
                        aria-label={item.label}
                        className={`relative z-10 flex h-9 w-full items-center squircle-md px-3 text-[12.5px] font-medium active:scale-[0.985] transition-[color,background-color,transform] duration-150 ${
                          isActive
                            ? 'text-[var(--text-primary)]'
                            : 'text-[var(--text-secondary)] hover:bg-[var(--bg-control)]/60 hover:text-[var(--text-primary)]'
                        }`}
                      >
                        <Icon
                          className={`relative z-10 h-4 w-4 shrink-0 ${
                            isActive ? 'text-[var(--text-primary)]' : 'text-[var(--text-tertiary)]'
                          }`}
                        />
                        <span
                          className={`absolute right-1.5 top-1.5 z-10 h-2 w-2 rounded-full bg-[var(--cta-primary-bg)] ring-2 ring-[var(--bg-surface)] transition-[opacity,transform] duration-150 ${
                            sidebarCollapsed && item.badgeActive
                              ? 'scale-100 opacity-100'
                              : 'scale-0 opacity-0 pointer-events-none'
                          }`}
                        />
                        <span
                          className={`relative z-10 flex min-w-0 flex-1 items-center justify-between overflow-hidden whitespace-nowrap pl-2.5 transition-[opacity,transform] duration-150 ${
                            sidebarCollapsed
                              ? '-translate-x-1.5 opacity-0 pointer-events-none'
                              : 'translate-x-0 opacity-100'
                          }`}
                          aria-hidden={sidebarCollapsed}
                        >
                          <span className="truncate">{item.label}</span>
                          {item.badge !== undefined && (
                            <span
                              className={`inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-full px-1.5 text-[10px] font-semibold tabular-nums leading-none ${
                                item.badgeActive
                                  ? 'bg-[var(--cta-primary-bg)] text-[var(--cta-primary-fg)]'
                                  : 'badge-neutral'
                              }`}
                            >
                              {item.badge}
                            </span>
                          )}
                        </span>
                      </button>
                    )
                  })}
                </div>
              </div>
            </nav>

            {/* System Status & Output Folder */}
            <div className="shrink-0 border-t border-[var(--border-hairline)] p-3">
              <div
                className="folder-collapse-grid"
                data-collapsed={sidebarCollapsed ? 'true' : 'false'}
                aria-hidden={sidebarCollapsed}
                inert={sidebarCollapsed}
              >
                <div className="folder-collapse-inner">
                  <div className="mb-2.5 squircle-md border border-[var(--border-hairline)] bg-[var(--bg-surface-muted)] p-3 space-y-2 whitespace-nowrap">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="text-[var(--text-secondary)]">{t('nav.quality')}</span>
                      <span className="text-[var(--text-primary)] font-medium tabular-nums">
                        {settings.bitrate}k{' '}
                        <span className="font-mono text-[10.5px] text-[var(--text-secondary)]">
                          CBR · {settings.id3v23 ? 'ID3v2.3' : 'ID3v2.4'}
                        </span>
                      </span>
                    </div>
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="text-[var(--text-secondary)]">{t('nav.ffmpeg')}</span>
                      <span
                        className={`flex items-center gap-1.5 font-medium ${
                          health?.ffmpeg === false
                            ? 'text-[var(--sem-error-fg)]'
                            : 'text-[var(--text-primary)]'
                        }`}
                      >
                        <span
                          className={`h-1.5 w-1.5 rounded-full ${
                            health?.ffmpeg === false
                              ? 'bg-[var(--sem-error-solid)]'
                              : 'bg-[var(--text-primary)] opacity-80'
                          }`}
                        />
                        {health?.ffmpeg === false ? t('nav.missing') : t('nav.ready')}
                      </span>
                    </div>
                  </div>
                </div>
              </div>

              <button
                type="button"
                onClick={() => api.openFolder(settings.output_dir)}
                title={sidebarCollapsed ? t('nav.openMp3Folder') : undefined}
                aria-label={t('nav.openMp3Folder')}
                className="btn-secondary flex h-9 w-full items-center justify-center squircle-md px-3 text-xs font-medium overflow-hidden"
              >
                <FolderOpen className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
                <span
                  className={`whitespace-nowrap overflow-hidden transition-opacity duration-150 ${
                    sidebarCollapsed ? 'w-0 opacity-0 pl-0' : 'opacity-100 pl-2'
                  }`}
                  aria-hidden={sidebarCollapsed}
                >
                  {t('nav.openMp3Folder')}
                </span>
              </button>
            </div>
          </aside>

          {/* Main Content Shell */}
          <div className="relative flex flex-1 flex-col min-w-0">
            {/* Scrollable page body (Lenis smooth scroll) */}
            <main
              ref={mainRef}
              className="relative flex-1 overflow-y-auto bg-[var(--bg-canvas)] p-5 sm:p-6"
            >
              <div ref={scrollContentRef} className={activePreview ? 'pb-24' : undefined}>
                <div key={activeTab} className="mx-auto max-w-6xl tab-panel-enter">
                  {activeTab === 'search' && (
                    <SearchView
                      cdTracks={cdProject.tracks}
                      jobs={activeDedupJobs}
                      activePreview={activePreview}
                      isPlayingPreview={isPlayingPreview}
                      onTogglePreview={handleTogglePreview}
                      onOpenMetadataModal={handleOpenMetadataModal}
                      onNotify={notify}
                      onNavigateQueue={handleNavigateQueue}
                    />
                  )}

                  {activeTab === 'queue' && (
                    <QueueView
                      jobs={jobs}
                      outputDir={settings.output_dir}
                      activePreview={activePreview}
                      isPlayingPreview={isPlayingPreview}
                      onTogglePreview={handleTogglePreview}
                      onEditTags={handleOpenEditTags}
                      onNotify={notify}
                    />
                  )}

                  {activeTab === 'cd' && (
                    <CdProjectView
                      project={cdProject}
                      settings={settings}
                      activePreview={activePreview}
                      isPlayingPreview={isPlayingPreview}
                      scrollContainerRef={mainRef}
                      onScrollBy={handleScrollBy}
                      onModalOpenChange={setIsSubModalOpen}
                      onTogglePreview={handleTogglePreview}
                      onEditTags={handleOpenEditTags}
                      onSettingsUpdated={applySyncedSettings}
                      onNotify={notify}
                    />
                  )}

                  {activeTab === 'library' && (
                    <LibraryView
                      history={history}
                      cdTracks={cdProject.tracks}
                      settings={settings}
                      activePreview={activePreview}
                      isPlayingPreview={isPlayingPreview}
                      onTogglePreview={handleTogglePreview}
                      onEditTags={handleOpenEditTags}
                      onNotify={notify}
                    />
                  )}

                  {activeTab === 'settings' && (
                    <SettingsView
                      settings={settings}
                      theme={theme}
                      locale={locale}
                      sidebarCollapsed={sidebarCollapsed}
                      historyCount={history.length}
                      cdTrackCount={cdProject.track_count}
                      jobCount={jobs.length}
                      onThemeChange={setTheme}
                      onLanguageChange={setLocale}
                      onSettingsUpdated={applySyncedSettings}
                      onModalOpenChange={setIsSubModalOpen}
                      onResetAll={handleResetAll}
                      onNotify={notify}
                    />
                  )}
                </div>
              </div>
            </main>

            {/* Floating audio preview player centered at the bottom of the main section */}
            <AnimatePresence>
              {activePreview && (
                <AudioPlayerBar
                  key="audio-player-bar"
                  track={activePreview}
                  audioRef={audioRef}
                  isPlaying={isPlayingPreview}
                  onTogglePlay={() => handleTogglePreview(activePreview)}
                  onClose={stopAndClearPreview}
                />
              )}
            </AnimatePresence>

            {/* Smooth scroll to top button anchored to main pane */}
            <AnimatePresence>
              {showScrollTop && (
                <m.button
                  key="scroll-top-btn"
                  type="button"
                  initial={{ opacity: 0, y: 14, scale: 0.92 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: 14, scale: 0.92 }}
                  transition={SPRING_SNAPPY}
                  whileHover={{ y: -2 }}
                  whileTap={{ scale: 0.95 }}
                  onClick={() => lenisRef.current?.scrollTo(0, { duration: 0.5 })}
                  className={`glass-floating absolute left-5 z-40 inline-flex h-8 items-center gap-1.5 rounded-full border border-[var(--border-hairline)] px-3.5 text-xs font-medium text-[var(--text-primary)] hover:border-[var(--border-strong)] transition-colors duration-150 ${
                    activePreview ? 'bottom-28 sm:bottom-5' : 'bottom-5'
                  }`}
                  title={t('nav.scrollToTopTitle')}
                >
                  <ArrowUp className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
                  <span>{t('nav.scrollToTop')}</span>
                </m.button>
              )}
            </AnimatePresence>
          </div>

          <AnimatePresence>
            {/* Metadata & Download modal */}
            {downloadModalCandidate && (
              <MetadataModal
                key="download-modal"
                mode="download"
                initialCandidate={downloadModalCandidate}
                cdTracks={cdProject.tracks}
                jobs={activeDedupJobs}
                settings={settings}
                onClose={handleCloseDownloadModal}
                onDownloadSubmitted={handleNavigateQueue}
                onNotify={notify}
              />
            )}

            {/* Edit ID3 Tags modal */}
            {editModalData && (
              <MetadataModal
                key="edit-modal"
                mode="edit"
                initialFilepath={editModalData.filepath}
                initialMetadata={editModalData.metadata}
                tagsLoading={editModalData.tagsLoading}
                settings={settings}
                onClose={handleCloseEditModal}
                onNotify={notify}
              />
            )}
          </AnimatePresence>

          {/* Toast stack */}
          <div className="fixed bottom-4 right-4 z-50 flex flex-col gap-2 max-w-sm">
            <AnimatePresence initial={false}>
              {toasts.map((t) => (
                <m.div
                  key={t.id}
                  initial={{ opacity: 0, y: 16, scale: 0.94 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, x: 28, scale: 0.95 }}
                  transition={SPRING_SNAPPY}
                  className={`glass-floating flex items-center justify-between gap-3 squircle-lg border px-4 py-3 text-xs ${
                    t.tone === 'error'
                      ? 'border-[var(--sem-error-border)] text-[var(--sem-error-fg)]'
                      : 'border-[var(--border-hairline)] text-[var(--text-primary)]'
                  }`}
                >
                  <div className="flex items-center gap-2">
                    {t.tone === 'error' ? (
                      <AlertCircle className="h-4 w-4 shrink-0 text-[var(--sem-error-fg)]" />
                    ) : (
                      <CheckCircle2 className="h-4 w-4 shrink-0 text-[var(--text-primary)]" />
                    )}
                    <span>{t.message}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setToasts((prev) => prev.filter((x) => x.id !== t.id))}
                    className="text-[var(--text-tertiary)] hover:text-[var(--text-primary)] transition-colors"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </m.div>
              ))}
            </AnimatePresence>
          </div>
        </div>
      </MotionConfig>
    </LazyMotion>
  )
}
