export interface SongCandidate {
  id: string
  source: 'itunes' | 'youtube' | string
  raw_title?: string
  title: string
  artist: string
  album: string
  album_artist: string
  track_number: string
  track_total: string
  disc_number: string
  year: string
  genre: string
  duration_sec: number
  artwork_url: string
  artwork_thumb?: string
  artwork_cache_url?: string
  preview_url?: string
  youtube_url: string
  youtube_id?: string
  channel?: string
  match_score?: number
}

export interface SearchResponse {
  query: string
  is_url: boolean
  is_apple_music?: boolean
  is_playlist?: boolean
  collection_title?: string
  itunes: SongCandidate[]
  youtube: SongCandidate[]
  errors?: string[]
}

export interface SkippedDuplicate {
  title: string
  artist: string
  reason: 'in_playlist' | 'in_queue' | 'duplicate_in_batch' | string
  matched_title: string
  matched_artist: string
}

export interface EnqueueResponse {
  jobs: DownloadJob[]
  skipped_duplicates?: SkippedDuplicate[]
  skipped_count?: number
}

export interface TrackMetadata {
  title: string
  artist: string
  album: string
  album_artist: string
  track_number: string
  track_total: string
  disc_number: string
  year: string
  genre: string
  comment: string
  artwork_url?: string
  artwork_data_url?: string
  artwork_cache_url?: string
  artwork_hash?: string
  artwork_path?: string
  clear_cover?: boolean
  duration_sec?: number
}

export type JobStatus =
  | 'queued'
  | 'resolving'
  | 'downloading'
  | 'converting'
  | 'tagging'
  | 'completed'
  | 'error'
  | 'cancelled'

export interface DownloadJob {
  id: string
  status: JobStatus
  stage_label: string
  progress: number
  speed: string
  eta: string
  error: string
  youtube_url: string
  output_dir: string
  add_to_cd: boolean
  filepath: string
  filename: string
  size_bytes: number
  created_at: number
  metadata: TrackMetadata
}

export interface HistoryItem {
  id: string
  filepath: string
  filename: string
  title: string
  artist: string
  album: string
  album_artist: string
  track_number: string
  track_total: string
  disc_number: string
  year: string
  genre: string
  duration_sec: number
  size_bytes: number
  bitrate_kbps: number
  id3_version: string
  artwork_data_url?: string
  artwork_cache_url?: string
  artwork_hash?: string
  youtube_url: string
  downloaded_at: number
}

export interface CdTrack {
  id: string
  filepath: string
  filename: string
  file_exists: boolean
  title: string
  artist: string
  album: string
  album_artist: string
  track_number: string
  year: string
  genre: string
  duration_sec: number
  size_bytes: number
  bitrate_kbps: number
  artwork_data_url?: string
  artwork_cache_url?: string
  artwork_hash?: string
  custom_name?: string
  folder?: string
  youtube_url?: string
  youtube_id?: string
}

export interface CdProjectState {
  tracks: CdTrack[]
  track_count: number
  total_bytes: number
  total_duration_sec: number
}

export interface AppSettings {
  output_dir: string
  bitrate: '128' | '192' | '256' | '320'
  sample_rate: 44100 | 48000
  id3v23: boolean
  embed_cover: boolean
  cover_max_size: number
  cd_prefix_track: boolean
  cd_capacity_mb: number
  cd_max_minutes: number
  cd_project_name: string
  cd_warn_long_names: boolean
  cd_max_filename_chars: number
  cd_max_folder_chars: number
  cd_split_folders: boolean
  cd_folder_size: number
  max_concurrent_downloads: number
  theme?: 'system' | 'light' | 'dark'
  language?: 'it' | 'en' | 'es' | 'fr' | 'de'
  sidebar_collapsed?: boolean
}

export interface AppStatePayload {
  settings?: AppSettings
  jobs?: DownloadJob[]
  history?: HistoryItem[]
  cd_project?: CdProjectState
}

export interface ResetResponse {
  ok: boolean
  cleared_history: number
  cleared_cd_tracks: number
  cleared_jobs: number
  removed_covers: number
  state: AppStatePayload
}

export interface JobProgressDelta {
  id: string
  status: JobStatus
  stage_label: string
  progress: number
  speed: string
  eta: string
}

export interface SseEventPayload {
  type:
    | 'state'
    | 'job_progress'
    | 'job_update'
    | 'jobs_sync'
    | 'cd_updated'
    | 'history_updated'
    | 'settings_updated'
    | string
  data: AppStatePayload & {
    id?: string
    status?: JobStatus
    stage_label?: string
    progress?: number
    speed?: string
    eta?: string
    job?: DownloadJob
  }
}

export interface HealthInfo {
  ok: boolean
  ffmpeg: boolean
  node: boolean
  yt_dlp_version: string
  desktop_mode: boolean
}

export interface AudioPreviewTrack {
  title: string
  artist: string
  src: string
  artwork?: string
}

