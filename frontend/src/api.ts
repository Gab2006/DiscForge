import type {
  AppSettings,
  AppStatePayload,
  CdTrack,
  DownloadJob,
  EnqueueResponse,
  HealthInfo,
  HistoryItem,
  ResetResponse,
  SearchResponse,
  SkippedDuplicate,
  SongCandidate,
  TrackMetadata,
} from './types'

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json', ...(init?.headers || {}) },
    ...init,
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    throw new Error(data.error || `Errore HTTP ${res.status}`)
  }
  return data as T
}

export const api = {
  health: () => requestJson<HealthInfo>('/api/health'),
  getState: () => requestJson<AppStatePayload>('/api/state'),

  search: (query: string, mode: 'smart' | 'itunes' | 'youtube' = 'smart') =>
    requestJson<SearchResponse>(
      `/api/search?q=${encodeURIComponent(query)}&mode=${encodeURIComponent(mode)}`
    ),

  resolveSource: (title: string, artist: string, duration_sec: number) =>
    requestJson<{ best: SongCandidate | null; candidates: SongCandidate[] }>('/api/resolve-source', {
      method: 'POST',
      body: JSON.stringify({ title, artist, duration_sec }),
    }),

  enqueue: (
    items: Array<
      Partial<TrackMetadata> & {
        youtube_url?: string
        youtube_id?: string
        raw_title?: string
        channel?: string
        source?: string
        add_to_cd?: boolean
        output_dir?: string
      }
    >
  ) =>
    requestJson<EnqueueResponse>('/api/queue', {
      method: 'POST',
      body: JSON.stringify({ items }),
    }),

  cancelJob: (jobId: string) =>
    requestJson<{ ok: boolean }>(`/api/queue/${encodeURIComponent(jobId)}`, {
      method: 'DELETE',
    }),

  retryJob: (jobId: string) =>
    requestJson<{ job: DownloadJob }>(`/api/queue/${encodeURIComponent(jobId)}/retry`, {
      method: 'POST',
    }),

  clearQueue: () => requestJson<{ ok: boolean }>('/api/queue/clear', { method: 'POST' }),

  cdAddFiles: (filepaths: string[]) =>
    requestJson<{ added: CdTrack[]; skipped_duplicates?: SkippedDuplicate[]; skipped_count?: number }>(
      '/api/cd-project/add',
      {
        method: 'POST',
        body: JSON.stringify({ filepaths }),
      }
    ),

  cdAddSingle: (filepath: string) =>
    requestJson<{ added: CdTrack[]; already_in_cd?: boolean; skipped_count?: number }>(
      '/api/cd-project/add',
      {
        method: 'POST',
        body: JSON.stringify({ filepath }),
      }
    ),

  cdReorder: (ordered_ids: string[], track_folders?: Record<string, string>) =>
    requestJson<{ tracks: CdTrack[] }>('/api/cd-project/reorder', {
      method: 'POST',
      body: JSON.stringify({ ordered_ids, track_folders }),
    }),

  cdMoveBlock: (track_ids: string[], direction: 'up' | 'down' | 'top' | 'bottom') =>
    requestJson<{ moved: boolean; tracks: CdTrack[] }>('/api/cd-project/move-block', {
      method: 'POST',
      body: JSON.stringify({ track_ids, direction }),
    }),

  cdRemoveBatch: (track_ids: string[]) =>
    requestJson<{ removed_count: number; removed_ids: string[]; tracks: CdTrack[] }>(
      '/api/cd-project/remove-batch',
      {
        method: 'POST',
        body: JSON.stringify({ track_ids }),
      }
    ),

  cdCreateFolder: (name: string, track_ids: string[]) =>
    requestJson<{ folder_name: string; track_count: number; tracks: CdTrack[] }>(
      '/api/cd-project/folder',
      {
        method: 'POST',
        body: JSON.stringify({ name, track_ids }),
      }
    ),

  cdAssignFolder: (name: string, track_ids: string[]) =>
    requestJson<{ folder_name: string; tracks: CdTrack[] }>('/api/cd-project/folder/assign', {
      method: 'POST',
      body: JSON.stringify({ name, track_ids }),
    }),

  cdRenameFolder: (old_name: string, new_name: string) =>
    requestJson<{ folder_name: string; tracks: CdTrack[] }>('/api/cd-project/folder/rename', {
      method: 'POST',
      body: JSON.stringify({ old_name, new_name }),
    }),

  cdDissolveFolder: (name: string) =>
    requestJson<{ dissolved: boolean; tracks: CdTrack[] }>('/api/cd-project/folder/dissolve', {
      method: 'POST',
      body: JSON.stringify({ name }),
    }),

  cdRemove: (trackId: string) =>
    requestJson<{ ok: boolean }>(`/api/cd-project/${encodeURIComponent(trackId)}`, {
      method: 'DELETE',
    }),

  cdClear: () => requestJson<{ ok: boolean }>('/api/cd-project/clear', { method: 'POST' }),

  cdRemoveDuplicates: () =>
    requestJson<{ removed_count: number; removed_ids: string[]; tracks: CdTrack[] }>(
      '/api/cd-project/remove-duplicates',
      { method: 'POST' }
    ),

  cdRename: (trackId: string, name: string) =>
    requestJson<{ track: CdTrack }>(`/api/cd-project/${encodeURIComponent(trackId)}/rename`, {
      method: 'POST',
      body: JSON.stringify({ name }),
    }),

  cdSyncTags: (rename_files = true) =>
    requestJson<{ updated: number; errors: string[] }>('/api/cd-project/sync-tags', {
      method: 'POST',
      body: JSON.stringify({ rename_files }),
    }),

  cdExport: (
    destination_dir?: string,
    project_name?: string,
    split_folders?: boolean,
    folder_size?: number
  ) =>
    requestJson<{
      export_dir: string
      exported_count: number
      folder_count?: number
      folders?: string[]
      errors: string[]
    }>('/api/cd-project/export', {
      method: 'POST',
      body: JSON.stringify({ destination_dir, project_name, split_folders, folder_size }),
    }),

  readTags: (filepath: string) =>
    requestJson<TrackMetadata & { filepath: string; filename: string; bitrate_kbps: number; sample_rate: number; id3_version: string; size_bytes: number; duration_sec: number }>(
      '/api/tags/read',
      {
        method: 'POST',
        body: JSON.stringify({ filepath }),
      }
    ),

  updateTags: (filepath: string, metadata: Partial<TrackMetadata>) =>
    requestJson<TrackMetadata & { filepath: string; filename: string; artwork_data_url: string }>(
      '/api/tags/update',
      {
        method: 'POST',
        body: JSON.stringify({ filepath, metadata }),
      }
    ),

  getSettings: () => requestJson<AppSettings>('/api/settings'),
  saveSettings: (updates: Partial<AppSettings>) =>
    requestJson<AppSettings>('/api/settings', {
      method: 'PUT',
      body: JSON.stringify(updates),
    }),

  resetAll: () =>
    requestJson<ResetResponse>('/api/reset', {
      method: 'POST',
    }),

  refreshLibrary: () =>
    requestJson<{ removed_count: number; history: HistoryItem[] }>('/api/library/refresh', {
      method: 'POST',
    }),

  openFolder: (path?: string) =>
    requestJson<{ ok: boolean }>('/api/open-folder', {
      method: 'POST',
      body: JSON.stringify({ path }),
    }),

  pickDialog: (kind: 'folder' | 'mp3' | 'image', initial_dir?: string) =>
    requestJson<{ selection: string | string[] | null }>(`/api/dialog/${kind}`, {
      method: 'POST',
      body: JSON.stringify({ initial_dir }),
    }),
}

export function formatDuration(seconds: number): string {
  const s = Math.max(0, Math.round(seconds || 0))
  const hrs = Math.floor(s / 3600)
  const mins = Math.floor((s % 3600) / 60)
  const secs = s % 60
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`
}

export function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 MB'
  const mb = bytes / (1024 * 1024)
  if (mb < 1) {
    return `${Math.round(bytes / 1024)} KB`
  }
  return `${mb.toFixed(1)} MB`
}

export function localAudioUrl(filepath: string): string {
  return `/api/local-audio?path=${encodeURIComponent(filepath)}`
}

export function resolveCoverSrc(
  item:
    | {
        artwork_data_url?: string
        artwork_cache_url?: string
        artwork_url?: string
        artwork_thumb?: string
      }
    | null
    | undefined,
  preferThumb = false
): string {
  if (!item) return ''
  if (preferThumb) {
    return item.artwork_thumb || item.artwork_cache_url || item.artwork_data_url || item.artwork_url || ''
  }
  return item.artwork_data_url || item.artwork_cache_url || item.artwork_url || item.artwork_thumb || ''
}

