import { memo, useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { AnimatePresence, m } from 'framer-motion'
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Check,
  CheckCircle2,
  CheckSquare,
  ChevronDown,
  Disc3,
  Folder,
  FolderMinus,
  FolderOpen,
  FolderOutput,
  FolderPlus,
  GripVertical,
  Loader2,
  Music2,
  Pause,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react'
import { api, formatBytes, formatDuration, localAudioUrl, resolveCoverSrc } from '../api'
import { formatDuplicateMatch, useI18n, type TranslateFn } from '../i18n'
import type { AppSettings, AudioPreviewTrack, CdProjectState, CdTrack, TrackMetadata } from '../types'
import { analyzeCdProjectDuplicates, matchesTrackSearch, type DuplicateMatch } from '../utils/duplicates'
import {
  getBlockMoveAvailability,
  sanitizeFolderNameClient,
  summarizeCdFolders,
  type BlockMoveDirection,
  type CdFolderSummary,
} from '../utils/cdSelection'
import { collapseBannerVariants, selectionBarVariants } from '../utils/motion'
import { CdContextMenu } from './CdContextMenu'
import { CdFolderModal } from './CdFolderModal'
import { HoldToDeleteButton } from './HoldToDeleteButton'
import { TrackSearchBar } from './TrackSearchBar'
import { AnimatedCheckbox, CheckboxIndicator } from './AnimatedCheckbox'

interface CdProjectViewProps {
  project: CdProjectState
  settings: AppSettings
  activePreview: AudioPreviewTrack | null
  isPlayingPreview: boolean
  scrollContainerRef?: React.RefObject<HTMLElement | null>
  onScrollBy?: (deltaY: number) => void
  onModalOpenChange?: (open: boolean) => void
  onTogglePreview: (track: AudioPreviewTrack) => void
  onEditTags: (filepath: string, prefill?: Partial<TrackMetadata>) => void
  onSettingsUpdated: (settings: AppSettings) => void
  onNotify: (msg: string, tone?: 'success' | 'error') => void
}

interface MarqueeBox {
  left: number
  top: number
  width: number
  height: number
}

interface ContextMenuState {
  x: number
  y: number
}

const WINDOWS_RESERVED = new Set([
  'CON', 'PRN', 'AUX', 'NUL',
  'COM1', 'COM2', 'COM3', 'COM4', 'COM5', 'COM6', 'COM7', 'COM8', 'COM9',
  'LPT1', 'LPT2', 'LPT3', 'LPT4', 'LPT5', 'LPT6', 'LPT7', 'LPT8', 'LPT9',
])

function sanitizeFilenameClient(name: string, maxLen = 120): string {
  let cleaned = (name || '')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '')
    .replace(/\s+/g, ' ')
    .replace(/^[ .]+|[ .]+$/g, '')
  if (!cleaned) cleaned = 'traccia'
  const stem = cleaned.split('.')[0].toUpperCase()
  if (WINDOWS_RESERVED.has(stem)) cleaned = `_${cleaned}`
  if (cleaned.length > maxLen) cleaned = cleaned.slice(0, maxLen).replace(/[ .]+$/g, '')
  return cleaned || 'traccia'
}

function getTrackBaseName(track: CdTrack): string {
  if (track.custom_name?.trim()) return track.custom_name.trim()
  const artist = (track.artist || '').trim()
  const title = (track.title || track.filename.replace(/\.mp3$/i, '')).trim()
  return artist ? `${artist} - ${title}` : title
}

function getProjectedExportFilename(track: CdTrack, index: number, overrideBase?: string): string {
  const prefix = `${String(index + 1).padStart(2, '0')} - `
  const base = (overrideBase ?? getTrackBaseName(track)).trim()
  return `${sanitizeFilenameClient(`${prefix}${base}`)}.mp3`
}

function suggestShortBase(track: CdTrack, index: number, maxChars: number): string {
  const prefixLen = `${String(index + 1).padStart(2, '0')} - `.length
  const maxBaseLen = Math.max(12, maxChars - prefixLen - 4)
  let base = getTrackBaseName(track)
    .replace(/\s*[\(\[]\s*(?:feat\.?|ft\.?|featuring|with)\s+[^\)\]]+[\)\]]/gi, '')
    .replace(
      /\s*[\(\[]\s*(?:radio\s*(?:edit|version)|bonus\s*track|remaster(?:ed)?(?:\s*\d{4})?|official\s*(?:video|audio)|explicit|clean)\s*[\)\]]/gi,
      ''
    )
    .replace(/\s+/g, ' ')
    .trim()
  base = sanitizeFilenameClient(base, 110)
  if (base.length <= maxBaseLen) return base
  const cut = base.slice(0, maxBaseLen)
  const lastSpace = cut.lastIndexOf(' ')
  const trimmed = (lastSpace >= Math.floor(maxBaseLen * 0.6) ? cut.slice(0, lastSpace) : cut)
    .replace(/[\s\-.,]+$/g, '')
    .trim()
  return trimmed || cut.trim()
}

interface CustomFolderHeaderProps {
  folder: CdFolderSummary
  groupKey: string
  t: TranslateFn
  isCollapsed: boolean
  isDragDropTarget: boolean
  allFolderTracksSelected: boolean
  isFiltered: boolean
  canMoveUp: boolean
  canMoveDown: boolean
  isRenaming: boolean
  renamingValue: string
  maxFolderChars: number
  warnLongNames: boolean
  savingFolderAction: boolean
  onToggleCollapseGroup: (groupKey: string) => void
  onToggleSelectFolder: (folder: CdFolderSummary) => void
  onMoveFolder: (folder: CdFolderSummary, direction: 'up' | 'down') => void
  onStartRenameFolder: (folderName: string) => void
  onRenamingValueChange: (val: string) => void
  onConfirmRenameFolder: (oldName: string) => void
  onCancelRenameFolder: () => void
  onDissolveFolder: (folderName: string) => void
  onFolderContextMenu: (e: React.MouseEvent, folder: CdFolderSummary) => void
}

const CustomFolderHeader = memo(function CustomFolderHeader({
  folder,
  groupKey,
  t,
  isCollapsed,
  isDragDropTarget,
  allFolderTracksSelected,
  isFiltered,
  canMoveUp,
  canMoveDown,
  isRenaming,
  renamingValue,
  maxFolderChars,
  warnLongNames,
  savingFolderAction,
  onToggleCollapseGroup,
  onToggleSelectFolder,
  onMoveFolder,
  onStartRenameFolder,
  onRenamingValueChange,
  onConfirmRenameFolder,
  onCancelRenameFolder,
  onDissolveFolder,
  onFolderContextMenu,
}: CustomFolderHeaderProps) {
  const isLongFolder = warnLongNames && folder.name.length > maxFolderChars
  const sanitizedRename = sanitizeFolderNameClient(renamingValue, maxFolderChars)

  return (
    <div
      data-no-marquee="true"
      data-folder-drop-target={isFiltered ? undefined : folder.name}
      onContextMenu={(e) => onFolderContextMenu(e, folder)}
      className={`flex flex-wrap items-center justify-between gap-2 squircle-md px-3.5 py-2 transition-[background-color,transform] duration-150 ${
        isDragDropTarget
          ? 'bg-[var(--selection-row-bg)] ring-1 ring-[var(--selection-row-border)] scale-[1.005]'
          : allFolderTracksSelected
            ? 'bg-[var(--selection-row-bg)]'
            : isLongFolder
              ? 'bg-[var(--sem-warn-bg)]'
              : 'bg-[var(--bg-surface)] shadow-[var(--shadow-control)]'
      }`}
    >
      <div className="flex items-center gap-2.5 min-w-0 flex-1">
        <button
          type="button"
          onClick={() => onToggleSelectFolder(folder)}
          className="inline-flex shrink-0 items-center justify-center"
          title={
            allFolderTracksSelected
              ? t('cd.deselectFolderTracks')
              : t('cd.selectFolderTracks')
          }
        >
          <CheckboxIndicator checked={allFolderTracksSelected} size="lg" />
        </button>

        <button
          type="button"
          onClick={() => onToggleCollapseGroup(groupKey)}
          aria-expanded={!isCollapsed}
          title={isCollapsed ? t('cd.expandFolder') : t('cd.collapseFolder')}
          className="inline-flex h-6 w-6 shrink-0 items-center justify-center squircle-xs text-[var(--text-secondary)] hover:bg-[var(--bg-control)] hover:text-[var(--text-primary)] transition-colors"
        >
          <ChevronDown
            className={`h-3.5 w-3.5 transition-transform duration-200 ${
              isCollapsed ? '-rotate-90' : ''
            }`}
          />
        </button>

        {isCollapsed ? (
          <Folder className="h-4 w-4 shrink-0 text-[var(--text-secondary)]" />
        ) : (
          <FolderOpen className="h-4 w-4 shrink-0 text-[var(--text-primary)]" />
        )}

        {isRenaming ? (
          <div className="flex items-center gap-1.5 flex-1 max-w-sm">
            <input
              type="text"
              autoFocus
              maxLength={maxFolderChars}
              value={renamingValue}
              onChange={(e) => onRenamingValueChange(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  onConfirmRenameFolder(folder.name)
                } else if (e.key === 'Escape') {
                  onCancelRenameFolder()
                }
              }}
              className="input-apple h-7 w-full squircle-xs px-2 text-xs font-medium"
            />
            <span className="shrink-0 text-[10px] tabular-nums text-[var(--text-secondary)]">
              {sanitizedRename.length}/{maxFolderChars}
            </span>
            <button
              type="button"
              disabled={savingFolderAction || !sanitizedRename}
              onClick={() => onConfirmRenameFolder(folder.name)}
              className="btn-primary squircle-xs p-1 disabled:opacity-40"
              title={t('cd.saveFolderNameTitle')}
            >
              <Check className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={onCancelRenameFolder}
              className="btn-secondary squircle-xs p-1 text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              title={t('common.cancel')}
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => onToggleCollapseGroup(groupKey)}
            aria-expanded={!isCollapsed}
            title={isCollapsed ? t('cd.expandFolder') : t('cd.collapseFolder')}
            className="flex flex-wrap items-center gap-2 min-w-0 text-left"
          >
            <span className="truncate text-xs font-semibold text-[var(--text-primary)]">
              {folder.name}
            </span>
            <span className="squircle-xs bg-[var(--bg-control)] px-1.5 py-0.5 text-[10px] tabular-nums text-[var(--text-secondary)]">
              {folder.trackCount} {folder.trackCount === 1 ? t('common.trackSingular') : t('common.trackPlural')} ·{' '}
              {formatDuration(folder.totalDurationSec)} · {formatBytes(folder.totalBytes)}
            </span>
            {isLongFolder && (
              <span
                className="badge-warn squircle-xs px-1.5 py-0.5 text-[10px] font-semibold tabular-nums"
                title={t('cd.longFolderTitle', { max: maxFolderChars })}
              >
                {t('cd.longFolderBadge', { len: folder.name.length, max: maxFolderChars })}
              </span>
            )}
          </button>
        )}
      </div>

      {!isRenaming && (
        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            disabled={isFiltered || !canMoveUp || savingFolderAction}
            onClick={() => onMoveFolder(folder, 'up')}
            className="inline-flex items-center justify-center squircle-xs p-1 text-[var(--text-secondary)] hover:bg-[var(--bg-control)] hover:text-[var(--text-primary)] disabled:pointer-events-none disabled:opacity-25 transition-colors"
            title={t('cd.moveFolderUp')}
          >
            <ArrowUp className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            disabled={isFiltered || !canMoveDown || savingFolderAction}
            onClick={() => onMoveFolder(folder, 'down')}
            className="inline-flex items-center justify-center squircle-xs p-1 text-[var(--text-secondary)] hover:bg-[var(--bg-control)] hover:text-[var(--text-primary)] disabled:pointer-events-none disabled:opacity-25 transition-colors"
            title={t('cd.moveFolderDown')}
          >
            <ArrowDown className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            disabled={savingFolderAction}
            onClick={() => onStartRenameFolder(folder.name)}
            className="btn-secondary inline-flex items-center gap-1 squircle-xs px-2 py-1 text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-40"
            title={t('cd.renameFolderTitle')}
          >
            <Pencil className="h-3 w-3" />
            <span className="hidden sm:inline">{t('common.rename')}</span>
          </button>
          <button
            type="button"
            disabled={savingFolderAction}
            onClick={() => onDissolveFolder(folder.name)}
            className="btn-secondary inline-flex items-center gap-1 squircle-xs px-2 py-1 text-[11px] font-medium text-[var(--text-secondary)] hover:border-[var(--sem-warn-border)] hover:text-[var(--sem-warn-fg)] disabled:opacity-40"
            title={t('cd.dissolveFolderTitle')}
          >
            <FolderMinus className="h-3 w-3" />
            <span className="hidden sm:inline">{t('cd.dissolveFolderBtn')}</span>
          </button>
        </div>
      )}
    </div>
  )
})

interface CdTrackRowProps {
  track: CdTrack
  index: number
  t: TranslateFn
  isFiltered: boolean
  isSelected: boolean
  isDragging: boolean
  isPlaying: boolean
  canMoveSingleUp: boolean
  canMoveSingleDown: boolean
  dupInfo?: DuplicateMatch
  projectedName: string
  isLongName: boolean
  maxFilenameChars: number
  isEditing: boolean
  editingName: string
  savingRename: boolean
  onToggleTrackCheckbox: (trackId: string) => void
  onHandlePointerDown: (
    e: React.PointerEvent<HTMLDivElement>,
    trackId: string,
    cardEl: HTMLElement | null
  ) => void
  onTogglePreview: (track: AudioPreviewTrack) => void
  onMoveTrack: (trackId: string, delta: number) => void
  onToggleRename: (track: CdTrack) => void
  onEditingNameChange: (value: string) => void
  onSaveRename: (trackId: string) => void
  onCancelRename: () => void
  onEditTags: (filepath: string, prefill?: Partial<TrackMetadata>) => void
  onRemoveTrack: (trackId: string) => void
}

const CdTrackRow = memo(function CdTrackRow({
  track,
  index,
  t,
  isFiltered,
  isSelected,
  isDragging,
  isPlaying,
  canMoveSingleUp,
  canMoveSingleDown,
  dupInfo,
  projectedName,
  isLongName,
  maxFilenameChars,
  isEditing,
  editingName,
  savingRename,
  onToggleTrackCheckbox,
  onHandlePointerDown,
  onTogglePreview,
  onMoveTrack,
  onToggleRename,
  onEditingNameChange,
  onSaveRename,
  onCancelRename,
  onEditTags,
  onRemoveTrack,
}: CdTrackRowProps) {
  const cardRef = useRef<HTMLDivElement | null>(null)
  const dupText = dupInfo ? formatDuplicateMatch(dupInfo, t, true) : null
  const audioSrc = track.filepath ? localAudioUrl(track.filepath) : ''
  const coverSrc = resolveCoverSrc(track)
  const editedPreview = isEditing ? getProjectedExportFilename(track, index, editingName) : ''
  const editedTooLong = editedPreview.length > maxFilenameChars
  const inFolder = Boolean((track.folder || '').trim())

  return (
    <div
      ref={cardRef}
      data-track-card-id={track.id}
      className={`${isEditing ? '' : 'track-row-virtual '}group flex flex-col gap-3 squircle-row px-3.5 py-2.5 transition-[opacity,background-color] duration-150 ${
        inFolder && !isFiltered ? 'ml-5 ' : ''
      }${
        isDragging
          ? 'bg-[var(--selection-row-bg)] opacity-35 ring-1 ring-dashed ring-[var(--selection-row-border)]'
          : isSelected
            ? 'bg-[var(--selection-row-bg)]'
            : dupInfo
              ? 'bg-[var(--sem-dup-bg)]'
              : isLongName
                ? 'bg-[var(--sem-warn-bg)]'
                : 'bg-transparent hover:bg-[var(--bg-surface)]/80'
      }`}
    >
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div
              data-drag-handle="true"
              onPointerDown={(e) => {
                if (!isFiltered && !isEditing) {
                  onHandlePointerDown(e, track.id, cardRef.current)
                }
              }}
              className={
                isFiltered || isEditing
                  ? 'cursor-not-allowed p-1 -m-1 text-[var(--text-tertiary)] opacity-40'
                  : 'touch-none cursor-grab active:cursor-grabbing p-1 -m-1 text-[var(--text-tertiary)] hover:text-[var(--text-primary)]'
              }
              title={
                isFiltered
                  ? t('cd.dragDisabledFiltered')
                  : t('cd.dragToReorder')
              }
            >
              <GripVertical className="h-4 w-4" />
            </div>

            <button
              type="button"
              onClick={() => onToggleTrackCheckbox(track.id)}
              className={`inline-flex shrink-0 items-center justify-center transition-opacity ${
                isSelected ? 'opacity-100' : 'opacity-70 group-hover:opacity-100'
              }`}
              title={isSelected ? t('cd.deselectTrack') : t('cd.selectTrack')}
              aria-label={t('cd.selectTrackAria', { name: track.title || track.filename })}
            >
              <CheckboxIndicator checked={isSelected} size="sm" />
            </button>

            <span className="w-7 text-center tabular-nums text-xs font-semibold text-[var(--text-primary)] shrink-0">
              {String(index + 1).padStart(2, '0')}
            </span>

            <div
              className={`relative h-11 w-11 shrink-0 overflow-hidden squircle-sm bg-[var(--bg-surface-muted)] flex items-center justify-center border transition-colors ${
                track.file_exists && audioSrc
                  ? isPlaying
                    ? 'border-transparent'
                    : 'border-[var(--border-hairline)] group-hover:border-transparent'
                  : 'border-[var(--border-hairline)]'
              }`}
            >
              {coverSrc ? (
                <img
                  src={coverSrc}
                  alt={track.title}
                  loading="lazy"
                  decoding="async"
                  draggable={false}
                  className="h-full w-full object-cover"
                />
              ) : (
                <Music2 className="h-4 w-4 text-[var(--text-tertiary)]" />
              )}
              {track.file_exists && audioSrc && (
                <button
                  type="button"
                  onClick={() =>
                    onTogglePreview({
                      title: track.title,
                      artist: track.artist,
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
              )}
            </div>

            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2 leading-snug">
                <h3 className="truncate text-[13.5px] sm:text-sm font-medium tracking-[-0.01em] text-[var(--text-primary)]">
                  {track.title || track.filename}
                </h3>
                {isFiltered && track.folder && (
                  <span className="inline-flex shrink-0 items-center gap-1 squircle-xs bg-[var(--bg-control)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-secondary)]">
                    <Folder className="h-2.5 w-2.5" />
                    {track.folder}
                  </span>
                )}
                {dupText && (
                  <span className="badge-dup inline-flex shrink-0 items-center gap-1 squircle-xs px-1.5 py-0.5 text-[10px] font-semibold tabular-nums">
                    <AlertTriangle className="h-2.5 w-2.5" />
                    {dupText.label}
                  </span>
                )}
                {isLongName && (
                  <span className="badge-warn inline-flex shrink-0 items-center gap-1 squircle-xs px-1.5 py-0.5 text-[10px] font-semibold tabular-nums">
                    <AlertTriangle className="h-2.5 w-2.5" />
                    {t('cd.longNameBadge', { len: projectedName.length, max: maxFilenameChars })}
                  </span>
                )}
                {track.custom_name && !isLongName && (
                  <span className="shrink-0 squircle-xs bg-[var(--bg-control)] px-1.5 py-0.5 text-[10px] tabular-nums text-[var(--text-secondary)]">
                    {projectedName.length}/{maxFilenameChars} {t('common.charsShort')}
                  </span>
                )}
                {!track.file_exists && (
                  <span className="badge-error squircle-xs px-1.5 py-0.5 text-[10px] font-semibold">
                    {t('cd.missingFileBadge')}
                  </span>
                )}
              </div>
              <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-[var(--text-secondary)]">
                <span className="font-medium text-[var(--text-primary)]/90">
                  {track.artist || t('common.unknownArtist')}
                </span>
                {track.album && (
                  <>
                    <span className="text-[var(--text-tertiary)]">·</span>
                    <span className="truncate max-w-[200px]">{track.album}</span>
                  </>
                )}
                {track.year && (
                  <>
                    <span className="text-[var(--text-tertiary)]">·</span>
                    <span className="tabular-nums">{track.year}</span>
                  </>
                )}
              </div>
              {dupText && (
                <div className="mt-1 text-[11px] text-[var(--sem-dup-fg)] truncate">
                  {dupText.detail}
                </div>
              )}
              {isLongName && !isEditing && (
                <div className="mt-1 text-[11px] text-[var(--sem-warn-fg)] truncate">
                  <span className="tabular-nums">{t('cd.cdFilePreviewLabel', { len: projectedName.length })}</span>{' '}
                  <span className="font-mono">{projectedName}</span>
                </div>
              )}
            </div>
          </div>

          <div className="flex items-center justify-between sm:justify-end gap-3 shrink-0">
            <div className="flex items-center gap-2 text-[11px] tabular-nums text-[var(--text-tertiary)]">
              <span>{formatDuration(track.duration_sec)}</span>
              <span>·</span>
              <span>{formatBytes(track.size_bytes)}</span>
            </div>

            <div className="flex items-center gap-0.5">
              <button
                type="button"
                disabled={isFiltered || !canMoveSingleUp}
                onClick={() => onMoveTrack(track.id, -1)}
                className="inline-flex items-center justify-center squircle-xs p-1.5 text-[var(--text-secondary)] hover:bg-[var(--bg-control)] hover:text-[var(--text-primary)] disabled:pointer-events-none disabled:opacity-25 transition-colors"
                title={isFiltered ? t('cd.clearSearchToReorder') : t('cd.moveUp')}
              >
                <ArrowUp className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                disabled={isFiltered || !canMoveSingleDown}
                onClick={() => onMoveTrack(track.id, 1)}
                className="inline-flex items-center justify-center squircle-xs p-1.5 text-[var(--text-secondary)] hover:bg-[var(--bg-control)] hover:text-[var(--text-primary)] disabled:pointer-events-none disabled:opacity-25 transition-colors"
                title={isFiltered ? t('cd.clearSearchToReorder') : t('cd.moveDown')}
              >
                <ArrowDown className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => onToggleRename(track)}
                className={`mx-0.5 inline-flex items-center gap-1 squircle-xs border px-2 py-1.5 text-[11px] font-medium transition-colors ${
                  isLongName
                    ? 'badge-warn hover:opacity-85'
                    : 'btn-secondary text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
                title={t('cd.renameForCdTitle', { max: maxFilenameChars })}
              >
                <Pencil className="h-3 w-3" />
                <span>{isLongName ? t('cd.changeNameBtn') : t('common.rename')}</span>
              </button>
              {track.file_exists && (
                <button
                  type="button"
                  onClick={() =>
                    onEditTags(track.filepath, {
                      title: track.title,
                      artist: track.artist,
                      album: track.album,
                      album_artist: track.album_artist,
                      track_number: track.track_number,
                      year: track.year,
                      genre: track.genre,
                      artwork_cache_url: track.artwork_cache_url,
                      artwork_data_url: track.artwork_data_url,
                    })
                  }
                  className="inline-flex items-center justify-center squircle-xs p-1.5 text-[var(--text-secondary)] hover:bg-[var(--bg-control)] hover:text-[var(--text-primary)] transition-colors"
                  title={t('cd.editId3TagsTitle')}
                >
                  <SlidersHorizontal className="h-3.5 w-3.5" />
                </button>
              )}
              <button
                type="button"
                onClick={() => onRemoveTrack(track.id)}
                className={`inline-flex items-center justify-center squircle-xs p-1.5 transition-colors ${
                  dupInfo
                    ? 'bg-[var(--sem-dup-bg)] text-[var(--sem-dup-fg)] hover:bg-[var(--sem-error-bg)] hover:text-[var(--sem-error-fg)]'
                    : 'text-[var(--text-tertiary)] hover:bg-[var(--sem-error-bg)] hover:text-[var(--sem-error-fg)]'
                }`}
                title={t('cd.removeFromCdTitle')}
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        </div>

        {isEditing && (
          <div
            data-rename-panel="true"
            data-no-marquee="true"
            className="squircle-md border border-[var(--border-hairline)] bg-[var(--bg-surface-muted)] p-3 space-y-2.5"
          >
            <div className="flex flex-col sm:flex-row sm:items-center gap-2">
              <div className="input-apple flex flex-1 items-center squircle-sm px-2.5 py-1.5">
                <span className="shrink-0 text-xs font-mono text-[var(--text-tertiary)] select-none mr-1">
                  {String(index + 1).padStart(2, '0')} -
                </span>
                <input
                  type="text"
                  autoFocus
                  value={editingName}
                  onChange={(e) => onEditingNameChange(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault()
                      onSaveRename(track.id)
                    } else if (e.key === 'Escape') {
                      onCancelRename()
                    }
                  }}
                  placeholder={t('cd.shortNamePlaceholder')}
                  className="w-full bg-transparent text-xs text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:outline-none"
                />
                <span className="shrink-0 text-xs font-mono text-[var(--text-tertiary)] select-none ml-1">
                  .mp3
                </span>
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => onEditingNameChange(suggestShortBase(track, index, maxFilenameChars))}
                  className="btn-secondary inline-flex h-8 items-center gap-1 squircle-sm px-2.5 text-[11px] font-medium"
                  title={t('cd.autoShortenTitle')}
                >
                  <Sparkles className="h-3 w-3 text-[var(--text-secondary)]" />
                  <span>{t('cd.autoShortenBtn')}</span>
                </button>
                <button
                  type="button"
                  disabled={savingRename || !editingName.trim()}
                  onClick={() => onSaveRename(track.id)}
                  className="btn-primary inline-flex h-8 items-center gap-1 squircle-sm px-3 text-[11px] font-semibold disabled:opacity-45"
                >
                  {savingRename ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <Check className="h-3 w-3" />
                  )}
                  <span>{t('common.save')}</span>
                </button>
                <button
                  type="button"
                  onClick={onCancelRename}
                  className="btn-secondary inline-flex h-8 items-center justify-center squircle-sm px-2 text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  title={t('common.cancel')}
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
              <span className="text-[var(--text-secondary)] truncate max-w-2xl">
                {t('cd.cdPreviewPrefix')}{' '}
                <span className="font-mono text-[var(--text-primary)]">{editedPreview}</span>
              </span>
              <span
                className={`tabular-nums font-semibold ${
                  editedTooLong ? 'text-[var(--sem-warn-fg)]' : 'text-[var(--text-primary)]'
                }`}
              >
                {editedPreview.length} / {maxFilenameChars} {t('common.charsShort')}
              </span>
            </div>
          </div>
        )}
    </div>
  )
})

export const CdProjectView = memo(function CdProjectView({
  project,
  settings,
  activePreview,
  isPlayingPreview,
  scrollContainerRef,
  onScrollBy,
  onModalOpenChange,
  onTogglePreview,
  onEditTags,
  onSettingsUpdated,
  onNotify,
}: CdProjectViewProps) {
  const { t } = useI18n()
  const [projectName, setProjectName] = useState(settings.cd_project_name || t('common.defaultCdProjectName'))
  const [syncing, setSyncing] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [removingDupes, setRemovingDupes] = useState(false)
  const [optimisticTracks, setOptimisticTracks] = useState<CdTrack[] | null>(null)
  const [dragOverlay, setDragOverlay] = useState<{
    leadTrack: CdTrack
    count: number
    draggedIds: Set<string>
    left: number
    width: number
    initialY: number
  } | null>(null)
  const [hoveredFolderTarget, setHoveredFolderTarget] = useState<string | null>(null)
  const [filter, setFilter] = useState('')
  const [onlyLongNames, setOnlyLongNames] = useState(false)
  const [editingTrackId, setEditingTrackId] = useState<string | null>(null)
  const [editingName, setEditingName] = useState('')
  const [savingRename, setSavingRename] = useState(false)

  // Selection, marquee drag, context menu & custom folders state
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set())
  const [lastAnchorId, setLastAnchorId] = useState<string | null>(null)
  const [marqueeBox, setMarqueeBox] = useState<MarqueeBox | null>(null)
  const [isMarqueeActive, setIsMarqueeActive] = useState(false)
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null)
  const [folderModalTrackIds, setFolderModalTrackIds] = useState<string[] | null>(null)
  const [creatingFolder, setCreatingFolder] = useState(false)
  const [renamingFolderName, setRenamingFolderName] = useState<string | null>(null)
  const [renamingFolderValue, setRenamingFolderValue] = useState('')
  const [savingFolderAction, setSavingFolderAction] = useState(false)
  const [batchBusy, setBatchBusy] = useState(false)
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(() => new Set())

  const handleToggleCollapseGroup = useCallback((groupKey: string) => {
    if (!groupKey) return
    setCollapsedGroups((prev) => {
      const next = new Set(prev)
      if (next.has(groupKey)) next.delete(groupKey)
      else next.add(groupKey)
      return next
    })
  }, [])

  const activeTracks = optimisticTracks ?? project.tracks
  const deferredFilter = useDeferredValue(filter)

  const tracklistRef = useRef<HTMLDivElement | null>(null)
  const floatingCardRef = useRef<HTMLDivElement | null>(null)
  const tracksRef = useRef(activeTracks)
  tracksRef.current = activeTracks
  const editingTrackIdRef = useRef<string | null>(editingTrackId)
  editingTrackIdRef.current = editingTrackId
  const editingNameRef = useRef(editingName)
  editingNameRef.current = editingName
  const selectedIdsRef = useRef(selectedIds)
  selectedIdsRef.current = selectedIds
  const lastAnchorIdRef = useRef(lastAnchorId)
  lastAnchorIdRef.current = lastAnchorId
  const renamingFolderValueRef = useRef(renamingFolderValue)
  renamingFolderValueRef.current = renamingFolderValue

  // FLIP animation & cached drag/folder targets (updated only during explicit reorders or drag)
  const pendingFlipRef = useRef<Map<string, number> | null>(null)
  const flipCleanupTimerRef = useRef<number | null>(null)
  const restingRectsRef = useRef<
    Map<string, { top: number; bottom: number; mid: number; height: number }>
  >(new Map())
  const folderTargetsRef = useRef<
    Array<{ name: string; left: number; right: number; top: number; bottom: number }>
  >([])
  const restingScrollTopRef = useRef(0)

  const dragSessionRef = useRef<{
    active: boolean
    dragging: boolean
    leadTrack: CdTrack
    draggedIds: string[]
    draggedSet: Set<string>
    startX: number
    startY: number
    lastClientX: number
    lastClientY: number
    cardLeft: number
    cardWidth: number
    cardTop: number
    offsetY: number
    initialTracks: CdTrack[]
    hoveredFolder: string | null
  } | null>(null)
  const dragAutoScrollRafRef = useRef<number | null>(null)
  const dragHoverRafRef = useRef<number | null>(null)

  const getScrollContainer = useCallback(() => {
    return (
      scrollContainerRef?.current ??
      (tracklistRef.current?.closest('main') as HTMLElement | null)
    )
  }, [scrollContainerRef])

  const captureDragTargets = useCallback(() => {
    const container = tracklistRef.current
    if (!container) return
    const scrollEl = getScrollContainer()
    restingScrollTopRef.current = scrollEl?.scrollTop ?? 0

    const nextResting = new Map<
      string,
      { top: number; bottom: number; mid: number; height: number }
    >()
    const cards = container.querySelectorAll<HTMLElement>('[data-track-card-id]')
    cards.forEach((card) => {
      const tid = card.dataset.trackCardId
      if (!tid) return
      const rect = card.getBoundingClientRect()
      if (rect.height < 2) return
      nextResting.set(tid, {
        top: rect.top,
        bottom: rect.bottom,
        mid: (rect.top + rect.bottom) / 2,
        height: rect.height,
      })
    })
    restingRectsRef.current = nextResting

    const nextFolders: Array<{
      name: string
      left: number
      right: number
      top: number
      bottom: number
    }> = []
    const folders = container.querySelectorAll<HTMLElement>('[data-folder-drop-target]')
    folders.forEach((el) => {
      const name = el.dataset.folderDropTarget
      if (!name) return
      const r = el.getBoundingClientRect()
      nextFolders.push({
        name,
        left: r.left,
        right: r.right,
        top: r.top,
        bottom: r.bottom,
      })
    })
    folderTargetsRef.current = nextFolders
  }, [getScrollContainer])

  const captureFlipSnapshot = useCallback(() => {
    const container = tracklistRef.current
    if (!container) return
    const map = new Map<string, number>()
    const cards = container.querySelectorAll<HTMLElement>('[data-track-card-id]')
    cards.forEach((card) => {
      const tid = card.dataset.trackCardId
      if (!tid) return
      const rect = card.getBoundingClientRect()
      if (rect.height < 2 || rect.bottom < -220 || rect.top > window.innerHeight + 220) {
        return
      }
      map.set(tid, rect.top)
    })
    pendingFlipRef.current = map
  }, [])

  useLayoutEffect(() => {
    const container = tracklistRef.current
    if (!container) return
    const prevSnapshot = pendingFlipRef.current
    pendingFlipRef.current = null
    const isDragging = Boolean(dragSessionRef.current?.dragging)

    if (!prevSnapshot && !isDragging) return

    if (flipCleanupTimerRef.current !== null) {
      window.clearTimeout(flipCleanupTimerRef.current)
      flipCleanupTimerRef.current = null
    }

    const cards = Array.from(container.querySelectorAll<HTMLElement>('[data-track-card-id]'))
    if (prevSnapshot) {
      cards.forEach((card) => {
        if (card.style.transform || card.style.transition) {
          card.style.transition = 'none'
          card.style.transform = ''
        }
      })
    }

    const animations: Array<{ el: HTMLElement; deltaY: number }> = []
    if (isDragging) {
      const scrollEl = getScrollContainer()
      restingScrollTopRef.current = scrollEl?.scrollTop ?? 0
      const nextResting = new Map<
        string,
        { top: number; bottom: number; mid: number; height: number }
      >()
      cards.forEach((card) => {
        const tid = card.dataset.trackCardId
        if (!tid) return
        const rect = card.getBoundingClientRect()
        if (rect.height < 2) return
        nextResting.set(tid, {
          top: rect.top,
          bottom: rect.bottom,
          mid: (rect.top + rect.bottom) / 2,
          height: rect.height,
        })
        if (prevSnapshot) {
          const prevTop = prevSnapshot.get(tid)
          if (prevTop !== undefined) {
            const deltaY = prevTop - rect.top
            if (Math.abs(deltaY) > 0.5) {
              animations.push({ el: card, deltaY })
            }
          }
        }
      })
      restingRectsRef.current = nextResting

      const nextFolders: Array<{
        name: string
        left: number
        right: number
        top: number
        bottom: number
      }> = []
      container.querySelectorAll<HTMLElement>('[data-folder-drop-target]').forEach((el) => {
        const name = el.dataset.folderDropTarget
        if (!name) return
        const r = el.getBoundingClientRect()
        nextFolders.push({ name, left: r.left, right: r.right, top: r.top, bottom: r.bottom })
      })
      folderTargetsRef.current = nextFolders
    } else if (prevSnapshot) {
      cards.forEach((card) => {
        const tid = card.dataset.trackCardId
        if (!tid) return
        const prevTop = prevSnapshot.get(tid)
        if (prevTop === undefined) return
        const rect = card.getBoundingClientRect()
        if (rect.height < 2) return
        const deltaY = prevTop - rect.top
        if (Math.abs(deltaY) > 0.5) {
          animations.push({ el: card, deltaY })
        }
      })
    }

    if (animations.length === 0) return

    animations.forEach(({ el, deltaY }) => {
      el.style.transition = 'none'
      el.style.transform = `translate3d(0, ${deltaY}px, 0)`
      el.style.willChange = 'transform'
    })

    // Flush initial inverted positions in one synchronous layout pass
    void container.offsetHeight

    animations.forEach(({ el }) => {
      el.style.transition = 'transform 200ms cubic-bezier(0.22, 1, 0.36, 1)'
      el.style.transform = ''
    })

    flipCleanupTimerRef.current = window.setTimeout(() => {
      animations.forEach(({ el }) => {
        el.style.transition = ''
        el.style.willChange = ''
      })
      flipCleanupTimerRef.current = null
    }, 220)
  }, [activeTracks, getScrollContainer])

  useEffect(() => {
    if (!dragSessionRef.current?.dragging) {
      setOptimisticTracks(null)
    }
  }, [project.tracks])

  useEffect(() => {
    setProjectName(settings.cd_project_name || 'Il Mio CD MP3')
  }, [settings.cd_project_name])

  useEffect(() => {
    onModalOpenChange?.(Boolean(folderModalTrackIds))
    return () => {
      onModalOpenChange?.(false)
    }
  }, [folderModalTrackIds, onModalOpenChange])

  // Prune stale IDs from selection when tracks change
  useEffect(() => {
    const validIds = new Set(activeTracks.map((t) => t.id))
    setSelectedIds((prev) => {
      let changed = false
      const next = new Set<string>()
      prev.forEach((id) => {
        if (validIds.has(id)) next.add(id)
        else changed = true
      })
      return changed ? next : prev
    })
    if (lastAnchorIdRef.current && !validIds.has(lastAnchorIdRef.current)) {
      setLastAnchorId(null)
    }
  }, [activeTracks])

  const warnLongNames = settings.cd_warn_long_names ?? true
  const maxFilenameChars = settings.cd_max_filename_chars || 64
  const maxFolderChars = settings.cd_max_folder_chars || 64
  const splitFolders = settings.cd_split_folders ?? true
  const folderSize = settings.cd_folder_size || 25

  const duplicateMap = useMemo(
    () => analyzeCdProjectDuplicates(activeTracks),
    [activeTracks]
  )
  const duplicateCount = duplicateMap.size

  const { projectedNames, longNameSet } = useMemo(() => {
    const names: string[] = new Array(activeTracks.length)
    const longMap = new Map<string, string>()
    for (let idx = 0; idx < activeTracks.length; idx += 1) {
      const track = activeTracks[idx]
      const projected = getProjectedExportFilename(track, idx)
      names[idx] = projected
      if (warnLongNames && projected.length > maxFilenameChars) {
        longMap.set(track.id, projected)
      }
    }
    return { projectedNames: names, longNameSet: longMap }
  }, [activeTracks, warnLongNames, maxFilenameChars])

  const longNameCount = longNameSet.size

  useEffect(() => {
    if (longNameCount === 0 && onlyLongNames) {
      setOnlyLongNames(false)
    }
  }, [longNameCount, onlyLongNames])

  const isFiltered = deferredFilter.trim().length > 0 || onlyLongNames

  const filteredEntries = useMemo(() => {
    const mapped = activeTracks.map((track, idx) => ({ track, originalIndex: idx }))
    if (!onlyLongNames && !deferredFilter.trim()) return mapped
    return mapped.filter(({ track, originalIndex }) => {
      if (onlyLongNames && !longNameSet.has(track.id)) return false
      if (!deferredFilter.trim()) return true
      return matchesTrackSearch(
        deferredFilter,
        [
          track.title,
          track.artist,
          track.album,
          track.genre,
          track.year,
          track.filename,
          track.custom_name,
          track.folder,
          String(originalIndex + 1).padStart(2, '0'),
        ],
        track
      )
    })
  }, [activeTracks, deferredFilter, onlyLongNames, longNameSet])

  const filteredEntriesRef = useRef(filteredEntries)
  filteredEntriesRef.current = filteredEntries

  const { folderSummaries, folderMap, existingFolderNames } = useMemo(() => {
    const summaries = summarizeCdFolders(activeTracks)
    const map = new Map<string, CdFolderSummary>()
    const names: string[] = []
    for (const f of summaries) {
      map.set(f.name, f)
      names.push(f.name)
    }
    return { folderSummaries: summaries, folderMap: map, existingFolderNames: names }
  }, [activeTracks])
  const hasCustomFolders = folderSummaries.length > 0

  const { selectedOrderedIds, hasFolderInSelection, availableTargetFolders } = useMemo(() => {
    if (selectedIds.size === 0) {
      return {
        selectedOrderedIds: [] as string[],
        hasFolderInSelection: false,
        availableTargetFolders: [] as string[],
      }
    }
    const orderedIds: string[] = []
    let anyFolder = false
    const selectedTrackFolders = new Set<string>()
    for (const t of activeTracks) {
      if (!selectedIds.has(t.id)) continue
      orderedIds.push(t.id)
      const f = (t.folder || '').trim()
      if (f) anyFolder = true
      selectedTrackFolders.add(f)
    }
    const targets =
      existingFolderNames.length === 0
        ? []
        : existingFolderNames.filter(
            (fname) => !(selectedTrackFolders.size === 1 && selectedTrackFolders.has(fname))
          )
    return {
      selectedOrderedIds: orderedIds,
      hasFolderInSelection: anyFolder,
      availableTargetFolders: targets,
    }
  }, [activeTracks, selectedIds, existingFolderNames])

  const { canMoveUp, canMoveDown, canMoveTop, canMoveBottom } = useMemo(
    () => getBlockMoveAvailability(activeTracks, selectedIds, isFiltered),
    [isFiltered, activeTracks, selectedIds]
  )

  // Global keyboard shortcuts (Escape to clear selection/menus, Ctrl+A to select visible)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (folderModalTrackIds) return
      const target = e.target as HTMLElement | null
      const inEditable = Boolean(
        target && target.closest('input, textarea, select, [contenteditable="true"]')
      )
      if (e.key === 'Escape') {
        if (contextMenu) {
          setContextMenu(null)
          return
        }
        if (renamingFolderName) {
          setRenamingFolderName(null)
          return
        }
        if (!inEditable && selectedIdsRef.current.size > 0) {
          setSelectedIds(new Set())
          setLastAnchorId(null)
        }
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a' && !inEditable) {
        if (filteredEntriesRef.current.length > 0) {
          e.preventDefault()
          const allVisible = filteredEntriesRef.current.map((x) => x.track.id)
          setSelectedIds(new Set(allVisible))
          setLastAnchorId(allVisible[0] ?? null)
        }
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [contextMenu, folderModalTrackIds, renamingFolderName])

  // Marquee drag selection session (rAF-throttled + cached card rects)
  const marqueeSessionRef = useRef<{
    active: boolean
    dragging: boolean
    startClientX: number
    startClientY: number
    lastClientX: number
    lastClientY: number
    startRelX: number
    startRelY: number
    additive: boolean
    baseSelection: Set<string>
    cachedCards: Array<{ id: string; left: number; top: number; right: number; bottom: number }>
  } | null>(null)
  const autoScrollRafRef = useRef<number | null>(null)
  const marqueeRafRef = useRef<number | null>(null)

  const evaluateMarquee = useCallback(() => {
    const session = marqueeSessionRef.current
    const container = tracklistRef.current
    if (!session || !session.dragging || !container) return

    const rect = container.getBoundingClientRect()
    const currRelX = session.lastClientX - rect.left
    const currRelY = session.lastClientY - rect.top

    const boxLeft = Math.max(0, Math.min(session.startRelX, currRelX))
    const boxTop = Math.max(0, Math.min(session.startRelY, currRelY))
    const boxRight = Math.min(rect.width, Math.max(session.startRelX, currRelX))
    const boxBottom = Math.min(rect.height, Math.max(session.startRelY, currRelY))

    setMarqueeBox({
      left: boxLeft,
      top: boxTop,
      width: Math.max(2, boxRight - boxLeft),
      height: Math.max(2, boxBottom - boxTop),
    })

    const next = new Set<string>(session.additive ? session.baseSelection : [])
    for (const cr of session.cachedCards) {
      if (cr.left <= boxRight && cr.right >= boxLeft && cr.top <= boxBottom && cr.bottom >= boxTop) {
        next.add(cr.id)
      }
    }

    const prevSel = selectedIdsRef.current
    if (next.size !== prevSel.size || Array.from(next).some((id) => !prevSel.has(id))) {
      setSelectedIds(next)
    }
  }, [])

  const scheduleMarqueeEval = useCallback(() => {
    if (marqueeRafRef.current !== null) return
    marqueeRafRef.current = window.requestAnimationFrame(() => {
      marqueeRafRef.current = null
      evaluateMarquee()
    })
  }, [evaluateMarquee])

  const stopAutoScroll = useCallback(() => {
    if (autoScrollRafRef.current !== null) {
      window.cancelAnimationFrame(autoScrollRafRef.current)
      autoScrollRafRef.current = null
    }
    if (marqueeRafRef.current !== null) {
      window.cancelAnimationFrame(marqueeRafRef.current)
      marqueeRafRef.current = null
    }
  }, [])

  const startAutoScrollIfNeeded = useCallback(() => {
    const step = () => {
      const session = marqueeSessionRef.current
      if (!session || !session.active || !session.dragging) {
        autoScrollRafRef.current = null
        return
      }
      const scrollEl =
        scrollContainerRef?.current ??
        (tracklistRef.current?.closest('main') as HTMLElement | null)
      if (!scrollEl) {
        autoScrollRafRef.current = null
        return
      }
      const vpRect = scrollEl.getBoundingClientRect()
      const edgeThreshold = 56
      let deltaY = 0
      if (session.lastClientY < vpRect.top + edgeThreshold) {
        const dist = vpRect.top + edgeThreshold - session.lastClientY
        deltaY = -Math.min(18, Math.max(4, Math.round(dist / 3)))
      } else if (session.lastClientY > vpRect.bottom - edgeThreshold) {
        const dist = session.lastClientY - (vpRect.bottom - edgeThreshold)
        deltaY = Math.min(18, Math.max(4, Math.round(dist / 3)))
      }

      if (deltaY !== 0) {
        if (onScrollBy) {
          onScrollBy(deltaY)
        } else {
          scrollEl.scrollTop += deltaY
        }
        evaluateMarquee()
        autoScrollRafRef.current = window.requestAnimationFrame(step)
      } else {
        autoScrollRafRef.current = null
      }
    }

    if (autoScrollRafRef.current === null) {
      autoScrollRafRef.current = window.requestAnimationFrame(step)
    }
  }, [evaluateMarquee, onScrollBy, scrollContainerRef])

  useEffect(() => {
    return () => {
      stopAutoScroll()
      document.body.classList.remove('select-none')
    }
  }, [stopAutoScroll])

  const handleTracklistPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.button !== 0) return
      const target = e.target as HTMLElement | null
      if (!target || !tracklistRef.current) return
      if (
        target.closest(
          'button, input, textarea, select, a, label, [data-drag-handle="true"], [data-no-marquee="true"]'
        )
      ) {
        return
      }
      if (editingTrackIdRef.current !== null && target.closest('[data-rename-panel="true"]')) {
        return
      }

      const rect = tracklistRef.current.getBoundingClientRect()
      const additive = e.ctrlKey || e.metaKey
      marqueeSessionRef.current = {
        active: true,
        dragging: false,
        startClientX: e.clientX,
        startClientY: e.clientY,
        lastClientX: e.clientX,
        lastClientY: e.clientY,
        startRelX: e.clientX - rect.left,
        startRelY: e.clientY - rect.top,
        additive,
        baseSelection: additive ? new Set(selectedIdsRef.current) : new Set(),
        cachedCards: [],
      }

      const handleMove = (ev: PointerEvent) => {
        const session = marqueeSessionRef.current
        if (!session || !session.active) return
        if ((ev.buttons & 1) === 0) {
          finish(ev, false)
          return
        }
        session.lastClientX = ev.clientX
        session.lastClientY = ev.clientY

        if (!session.dragging) {
          const dist = Math.hypot(
            ev.clientX - session.startClientX,
            ev.clientY - session.startClientY
          )
          if (dist < 6) return
          session.dragging = true
          const container = tracklistRef.current
          if (container) {
            const cRect = container.getBoundingClientRect()
            const cached: Array<{
              id: string
              left: number
              top: number
              right: number
              bottom: number
            }> = []
            container.querySelectorAll<HTMLElement>('[data-track-card-id]').forEach((card) => {
              const tid = card.dataset.trackCardId
              if (!tid) return
              const cr = card.getBoundingClientRect()
              if (cr.height < 2 || cr.width < 2) return
              cached.push({
                id: tid,
                left: cr.left - cRect.left,
                top: cr.top - cRect.top,
                right: cr.right - cRect.left,
                bottom: cr.bottom - cRect.top,
              })
            })
            session.cachedCards = cached
          }
          setContextMenu(null)
          setIsMarqueeActive(true)
          document.body.classList.add('select-none')
        }

        scheduleMarqueeEval()
        startAutoScrollIfNeeded()
      }

      const handleScrollDuringDrag = () => {
        const session = marqueeSessionRef.current
        if (session?.active && session.dragging) {
          scheduleMarqueeEval()
        }
      }
      const scrollEl =
        scrollContainerRef?.current ??
        (tracklistRef.current?.closest('main') as HTMLElement | null)

      const finish = (ev?: PointerEvent, cancelled = false) => {
        window.removeEventListener('pointermove', handleMove)
        window.removeEventListener('pointerup', handleUp)
        window.removeEventListener('pointercancel', handleCancel)
        window.removeEventListener('blur', handleBlur)
        scrollEl?.removeEventListener('scroll', handleScrollDuringDrag)
        stopAutoScroll()
        document.body.classList.remove('select-none')

        const session = marqueeSessionRef.current
        marqueeSessionRef.current = null
        setIsMarqueeActive(false)
        setMarqueeBox(null)

        if (!session || cancelled) return

        if (session.dragging) {
          const selectedNow = selectedIdsRef.current
          if (selectedNow.size > 0) {
            const firstMatch = filteredEntriesRef.current.find((x) =>
              selectedNow.has(x.track.id)
            )
            if (firstMatch) setLastAnchorId(firstMatch.track.id)
          }
          return
        }

        if (!ev) return
        const clickTarget = ev.target as HTMLElement | null
        const card = clickTarget?.closest<HTMLElement>('[data-track-card-id]')
        if (card?.dataset.trackCardId && (ev.shiftKey || ev.ctrlKey || ev.metaKey)) {
          const tid = card.dataset.trackCardId
          if (ev.shiftKey && lastAnchorIdRef.current) {
            const orderedVisibleIds = filteredEntriesRef.current.map((x) => x.track.id)
            const aIdx = orderedVisibleIds.indexOf(lastAnchorIdRef.current)
            const bIdx = orderedVisibleIds.indexOf(tid)
            if (aIdx !== -1 && bIdx !== -1) {
              const [lo, hi] = aIdx <= bIdx ? [aIdx, bIdx] : [bIdx, aIdx]
              const next = ev.ctrlKey || ev.metaKey ? new Set(selectedIdsRef.current) : new Set<string>()
              for (let i = lo; i <= hi; i += 1) {
                next.add(orderedVisibleIds[i])
              }
              setSelectedIds(next)
              return
            }
          }
          if (ev.ctrlKey || ev.metaKey) {
            setSelectedIds((prev) => {
              const next = new Set(prev)
              if (next.has(tid)) next.delete(tid)
              else next.add(tid)
              return next
            })
            setLastAnchorId(tid)
          }
        } else if (selectedIdsRef.current.size > 0) {
          setSelectedIds(new Set())
          setLastAnchorId(null)
        }
      }

      const handleUp = (ev: PointerEvent) => finish(ev, false)
      const handleCancel = () => finish(undefined, true)
      const handleBlur = () => finish(undefined, true)

      window.addEventListener('pointermove', handleMove)
      window.addEventListener('pointerup', handleUp)
      window.addEventListener('pointercancel', handleCancel)
      window.addEventListener('blur', handleBlur)
      scrollEl?.addEventListener('scroll', handleScrollDuringDrag, { passive: true })
    },
    [evaluateMarquee, scheduleMarqueeEval, scrollContainerRef, startAutoScrollIfNeeded, stopAutoScroll]
  )

  const handleTracklistContextMenu = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement | null
    if (target?.closest('input, textarea, select')) return
    e.preventDefault()

    const card = target?.closest<HTMLElement>('[data-track-card-id]')
    if (card?.dataset.trackCardId) {
      const tid = card.dataset.trackCardId
      if (!selectedIdsRef.current.has(tid)) {
        setSelectedIds(new Set([tid]))
        setLastAnchorId(tid)
      }
    }
    setContextMenu({ x: e.clientX, y: e.clientY })
  }, [])

  const handleFolderContextMenu = useCallback((e: React.MouseEvent, folder: CdFolderSummary) => {
    e.preventDefault()
    e.stopPropagation()
    const allIn = folder.trackIds.every((id) => selectedIdsRef.current.has(id))
    if (!allIn) {
      setSelectedIds(new Set(folder.trackIds))
      setLastAnchorId(folder.trackIds[0] ?? null)
    }
    setContextMenu({ x: e.clientX, y: e.clientY })
  }, [])

  const handleToggleTrackCheckbox = useCallback((trackId: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev)
      if (next.has(trackId)) next.delete(trackId)
      else next.add(trackId)
      return next
    })
    setLastAnchorId(trackId)
  }, [])

  const handleToggleSelectFolder = useCallback((folder: CdFolderSummary) => {
    setSelectedIds((prev) => {
      const allSelected = folder.trackIds.every((id) => prev.has(id))
      const next = new Set(prev)
      if (allSelected) {
        folder.trackIds.forEach((id) => next.delete(id))
      } else {
        folder.trackIds.forEach((id) => next.add(id))
      }
      return next
    })
    setLastAnchorId(folder.trackIds[0] ?? null)
  }, [])

  const maxBytes = settings.cd_capacity_mb * 1024 * 1024
  const maxSeconds = settings.cd_max_minutes * 60
  const dataPct = maxBytes > 0 ? (project.total_bytes / maxBytes) * 100 : 0
  const audioPct = maxSeconds > 0 ? (project.total_duration_sec / maxSeconds) * 100 : 0

  const barColor = (pct: number) => {
    if (pct > 100) return 'bg-[var(--sem-error-solid)]'
    if (pct > 85) return 'bg-[var(--sem-warn-solid)]'
    return 'bg-[var(--cta-primary-bg)]'
  }

  const handleToggleSetting = async (
    key: 'cd_warn_long_names' | 'cd_split_folders',
    value: boolean
  ) => {
    try {
      const updated = await api.saveSettings({ [key]: value })
      onSettingsUpdated(updated)
    } catch (err) {
      onNotify(err instanceof Error ? err.message : t('cd.saveSettingError'), 'error')
    }
  }

  const handleSaveProjectName = async () => {
    const trimmed = projectName.trim()
    if (!trimmed || trimmed === settings.cd_project_name) return
    try {
      const updated = await api.saveSettings({ cd_project_name: trimmed })
      onSettingsUpdated(updated)
    } catch {
      // ignore
    }
  }

  const handleImportFiles = async () => {
    try {
      const res = await api.pickDialog('mp3', settings.output_dir)
      if (Array.isArray(res.selection) && res.selection.length > 0) {
        const added = await api.cdAddFiles(res.selection)
        const skipped = added.skipped_count ?? 0
        if (added.added.length === 0 && skipped > 0) {
          onNotify(t('cd.importSkipped', { count: skipped }), 'error')
        } else if (skipped > 0) {
          onNotify(
            `${t('cd.importAdded', { count: added.added.length })} (${t('cd.importSkipped', { count: skipped })})`,
            'success'
          )
        } else {
          onNotify(t('cd.importAdded', { count: added.added.length }), 'success')
        }
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : t('cd.importError'), 'error')
    }
  }

  const handleRemoveDuplicates = async () => {
    if (duplicateCount === 0) return
    setRemovingDupes(true)
    try {
      const res = await api.cdRemoveDuplicates()
      onNotify(
        res.removed_count > 0
          ? t('cd.removedDupesToast', { count: res.removed_count })
          : t('cd.noDupesToast'),
        'success'
      )
    } catch (err) {
      onNotify(err instanceof Error ? err.message : t('cd.removeDupesError'), 'error')
    } finally {
      setRemovingDupes(false)
    }
  }

  const handleToggleRename = useCallback((track: CdTrack) => {
    if (editingTrackIdRef.current === track.id) {
      setEditingTrackId(null)
    } else {
      setEditingTrackId(track.id)
      setEditingName(getTrackBaseName(track))
    }
  }, [])

  const handleCancelRename = useCallback(() => {
    setEditingTrackId(null)
  }, [])

  const handleSaveRename = useCallback(
    async (trackId: string) => {
      const trimmed = editingNameRef.current.trim()
      if (!trimmed) {
        onNotify(t('cd.invalidFilename'), 'error')
        return
      }
      setSavingRename(true)
      try {
        await api.cdRename(trackId, trimmed)
        setEditingTrackId(null)
        setEditingName('')
        onNotify(t('cd.filenameUpdated'), 'success')
      } catch (err) {
        onNotify(err instanceof Error ? err.message : t('cd.renameFileError'), 'error')
      } finally {
        setSavingRename(false)
      }
    },
    [onNotify, t]
  )

  const handleMoveBlock = useCallback(
    async (trackIds: string[], direction: BlockMoveDirection) => {
      if (trackIds.length === 0) return
      captureFlipSnapshot()
      setBatchBusy(true)
      try {
        await api.cdMoveBlock(trackIds, direction)
      } catch (err) {
        pendingFlipRef.current = null
        onNotify(err instanceof Error ? err.message : t('cd.moveTracksError'), 'error')
      } finally {
        setBatchBusy(false)
      }
    },
    [captureFlipSnapshot, onNotify, t]
  )

  const moveTrack = useCallback(
    async (trackId: string, delta: number) => {
      await handleMoveBlock([trackId], delta < 0 ? 'up' : 'down')
    },
    [handleMoveBlock]
  )

  const handleDeleteSelected = useCallback(
    async (trackIds: string[]) => {
      if (trackIds.length === 0) return
      setBatchBusy(true)
      try {
        const res = await api.cdRemoveBatch(trackIds)
        setSelectedIds((prev) => {
          if (prev.size === 0) return prev
          const next = new Set(prev)
          trackIds.forEach((id) => next.delete(id))
          return next
        })
        if (lastAnchorId && trackIds.includes(lastAnchorId)) {
          setLastAnchorId(null)
        }
        onNotify(
          t('cd.removedTracksToast', {
            count: res.removed_count,
            unit: res.removed_count === 1 ? t('cd.removedTrackOneUnit') : t('cd.removedTrackManyUnit'),
          }),
          'success'
        )
      } catch (err) {
        onNotify(err instanceof Error ? err.message : t('cd.removeTracksError'), 'error')
      } finally {
        setBatchBusy(false)
      }
    },
    [lastAnchorId, onNotify, t]
  )

  const handleCreateFolderConfirm = useCallback(
    async (folderName: string) => {
      if (!folderModalTrackIds || folderModalTrackIds.length === 0) return
      setCreatingFolder(true)
      try {
        const res = await api.cdCreateFolder(folderName, folderModalTrackIds)
        setFolderModalTrackIds(null)
        setSelectedIds(new Set())
        setLastAnchorId(null)
        onNotify(
          t('cd.folderCreatedToast', {
            name: res.folder_name,
            count: res.track_count,
            unit: res.track_count === 1 ? t('common.trackSingular') : t('common.trackPlural'),
          }),
          'success'
        )
      } catch (err) {
        onNotify(err instanceof Error ? err.message : t('cd.createFolderError'), 'error')
      } finally {
        setCreatingFolder(false)
      }
    },
    [folderModalTrackIds, onNotify, t]
  )

  const handleAssignFolder = useCallback(
    async (folderName: string, trackIds: string[]) => {
      if (trackIds.length === 0) return
      setSavingFolderAction(true)
      try {
        await api.cdAssignFolder(folderName, trackIds)
        if (folderName) {
          onNotify(
            t('cd.movedToFolderToast', {
              count: trackIds.length,
              unit: trackIds.length === 1 ? t('common.trackSingular') : t('common.trackPlural'),
              name: folderName,
            }),
            'success'
          )
        } else {
          onNotify(
            t('cd.removedFromFolderToast', {
              count: trackIds.length,
              unit: trackIds.length === 1 ? t('common.trackSingular') : t('common.trackPlural'),
            }),
            'success'
          )
        }
      } catch (err) {
        onNotify(err instanceof Error ? err.message : t('cd.updateFolderError'), 'error')
      } finally {
        setSavingFolderAction(false)
      }
    },
    [onNotify, t]
  )

  const handleMoveFolder = useCallback(
    async (folder: CdFolderSummary, direction: 'up' | 'down') => {
      captureFlipSnapshot()
      setSavingFolderAction(true)
      try {
        await api.cdMoveBlock(folder.trackIds, direction)
      } catch (err) {
        pendingFlipRef.current = null
        onNotify(err instanceof Error ? err.message : t('cd.moveFolderError'), 'error')
      } finally {
        setSavingFolderAction(false)
      }
    },
    [captureFlipSnapshot, onNotify, t]
  )

  const handleStartRenameFolder = useCallback((folderName: string) => {
    setRenamingFolderName(folderName)
    setRenamingFolderValue(folderName)
  }, [])

  const handleCancelRenameFolder = useCallback(() => {
    setRenamingFolderName(null)
    setRenamingFolderValue('')
  }, [])

  const handleConfirmRenameFolder = useCallback(
    async (oldName: string) => {
      const nextName = sanitizeFolderNameClient(renamingFolderValueRef.current, maxFolderChars)
      if (!nextName) {
        onNotify(t('cd.invalidFolderName'), 'error')
        return
      }
      if (nextName === oldName) {
        setRenamingFolderName(null)
        return
      }
      setSavingFolderAction(true)
      try {
        const res = await api.cdRenameFolder(oldName, nextName)
        setRenamingFolderName(null)
        setRenamingFolderValue('')
        setCollapsedGroups((prev) => {
          const oldKey = `custom:${oldName}`
          if (!prev.has(oldKey)) return prev
          const next = new Set(prev)
          next.delete(oldKey)
          next.add(`custom:${res.folder_name}`)
          return next
        })
        onNotify(t('cd.folderRenamedToast', { name: res.folder_name }), 'success')
      } catch (err) {
        onNotify(err instanceof Error ? err.message : t('cd.renameFolderError'), 'error')
      } finally {
        setSavingFolderAction(false)
      }
    },
    [maxFolderChars, onNotify, t]
  )

  const handleDissolveFolder = useCallback(
    async (folderName: string) => {
      setSavingFolderAction(true)
      try {
        await api.cdDissolveFolder(folderName)
        setCollapsedGroups((prev) => {
          const key = `custom:${folderName}`
          if (!prev.has(key)) return prev
          const next = new Set(prev)
          next.delete(key)
          return next
        })
        onNotify(t('cd.folderDissolvedToast', { name: folderName }), 'success')
      } catch (err) {
        onNotify(err instanceof Error ? err.message : t('cd.dissolveFolderError'), 'error')
      } finally {
        setSavingFolderAction(false)
      }
    },
    [onNotify, t]
  )

  const stopDragAutoScroll = useCallback(() => {
    if (dragAutoScrollRafRef.current !== null) {
      window.cancelAnimationFrame(dragAutoScrollRafRef.current)
      dragAutoScrollRafRef.current = null
    }
    if (dragHoverRafRef.current !== null) {
      window.cancelAnimationFrame(dragHoverRafRef.current)
      dragHoverRafRef.current = null
    }
  }, [])

  const evaluateDragHover = useCallback(() => {
    const session = dragSessionRef.current
    const container = tracklistRef.current
    if (!session || !session.dragging || !container) return

    const clientX = session.lastClientX
    const clientY = session.lastClientY
    const scrollEl = getScrollContainer()
    const scrollDelta = (scrollEl?.scrollTop ?? 0) - restingScrollTopRef.current

    // Check cached custom folder headers first for folder assignment drops
    let matchedFolder: string | null = null
    for (const f of folderTargetsRef.current) {
      const top = f.top - scrollDelta
      const bottom = f.bottom - scrollDelta
      if (clientX >= f.left && clientX <= f.right && clientY >= top && clientY <= bottom) {
        matchedFolder = f.name
        break
      }
    }

    if (matchedFolder !== session.hoveredFolder) {
      session.hoveredFolder = matchedFolder
      setHoveredFolderTarget(matchedFolder)
    }
    if (matchedFolder) {
      return
    }

    const currentTracks = tracksRef.current
    const restingMap = restingRectsRef.current

    let hoveredId: string | null = null
    let hoveredMid = 0

    for (const track of currentTracks) {
      if (session.draggedSet.has(track.id)) continue
      const r = restingMap.get(track.id)
      if (!r) continue
      const top = r.top - scrollDelta
      const bottom = r.bottom - scrollDelta
      if (clientY >= top && clientY <= bottom) {
        hoveredId = track.id
        hoveredMid = r.mid - scrollDelta
        break
      }
    }

    if (!hoveredId) return
    const targetIdx = currentTracks.findIndex((t) => t.id === hoveredId)
    if (targetIdx === -1) return
    const targetTrack = currentTracks[targetIdx]
    const targetFolder = (targetTrack.folder || '').trim()

    if (session.draggedIds.length === 1) {
      const draggedId = session.draggedIds[0]
      const curIdx = currentTracks.findIndex((t) => t.id === draggedId)
      if (curIdx === -1 || curIdx === targetIdx) return
      const movingDown = targetIdx > curIdx
      if (movingDown && clientY < hoveredMid - 6) return
      if (!movingDown && clientY > hoveredMid + 6) return

      captureFlipSnapshot()
      const next = [...currentTracks]
      const [moved] = next.splice(curIdx, 1)
      next.splice(targetIdx, 0, { ...moved, folder: targetFolder })
      setOptimisticTracks(next)
      return
    }

    // Multi-selected block live reorder
    const firstDraggedIdx = currentTracks.findIndex((t) => session.draggedSet.has(t.id))
    if (firstDraggedIdx === -1) return
    const movingDown = targetIdx > firstDraggedIdx
    if (movingDown && clientY < hoveredMid - 6) return
    if (!movingDown && clientY > hoveredMid + 6) return

    const movedTracks = currentTracks
      .filter((t) => session.draggedSet.has(t.id))
      .map((t) => ({ ...t, folder: targetFolder }))
    const remaining = currentTracks.filter((t) => !session.draggedSet.has(t.id))
    let insertPos = remaining.findIndex((t) => t.id === hoveredId)
    if (insertPos === -1) insertPos = remaining.length
    else if (movingDown) insertPos += 1

    const next = [
      ...remaining.slice(0, insertPos),
      ...movedTracks,
      ...remaining.slice(insertPos),
    ]
    captureFlipSnapshot()
    setOptimisticTracks(next)
  }, [captureFlipSnapshot, getScrollContainer])

  const scheduleDragHover = useCallback(() => {
    if (dragHoverRafRef.current !== null) return
    dragHoverRafRef.current = window.requestAnimationFrame(() => {
      dragHoverRafRef.current = null
      evaluateDragHover()
    })
  }, [evaluateDragHover])

  const startDragAutoScrollIfNeeded = useCallback(() => {
    const step = () => {
      const session = dragSessionRef.current
      if (!session || !session.active || !session.dragging) {
        dragAutoScrollRafRef.current = null
        return
      }
      const scrollEl = getScrollContainer()
      if (!scrollEl) {
        dragAutoScrollRafRef.current = null
        return
      }
      const vpRect = scrollEl.getBoundingClientRect()
      const edgeThreshold = 58
      let delta = 0
      if (session.lastClientY < vpRect.top + edgeThreshold) {
        const ratio = Math.min(1, (vpRect.top + edgeThreshold - session.lastClientY) / edgeThreshold)
        delta = -Math.ceil(4 + ratio * 14)
      } else if (session.lastClientY > vpRect.bottom - edgeThreshold) {
        const ratio = Math.min(1, (session.lastClientY - (vpRect.bottom - edgeThreshold)) / edgeThreshold)
        delta = Math.ceil(4 + ratio * 14)
      }
      if (delta !== 0) {
        onScrollBy?.(delta)
        evaluateDragHover()
        dragAutoScrollRafRef.current = window.requestAnimationFrame(step)
      } else {
        dragAutoScrollRafRef.current = null
      }
    }

    if (dragAutoScrollRafRef.current === null) {
      dragAutoScrollRafRef.current = window.requestAnimationFrame(step)
    }
  }, [evaluateDragHover, getScrollContainer, onScrollBy])

  const handleTrackPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>, trackId: string, cardEl: HTMLElement | null) => {
      if (e.button !== 0 || !cardEl || !tracklistRef.current) return
      e.preventDefault()

      const tracks = tracksRef.current
      const clickedTrack = tracks.find((t) => t.id === trackId)
      if (!clickedTrack) return

      const sel = selectedIdsRef.current
      const draggedIds =
        sel.has(trackId) && sel.size > 1
          ? tracks.filter((t) => sel.has(t.id)).map((t) => t.id)
          : [trackId]
      const cardRect = cardEl.getBoundingClientRect()

      dragSessionRef.current = {
        active: true,
        dragging: false,
        leadTrack: clickedTrack,
        draggedIds,
        draggedSet: new Set(draggedIds),
        startX: e.clientX,
        startY: e.clientY,
        lastClientX: e.clientX,
        lastClientY: e.clientY,
        cardLeft: cardRect.left,
        cardWidth: cardRect.width,
        cardTop: cardRect.top,
        offsetY: e.clientY - cardRect.top,
        initialTracks: tracks,
        hoveredFolder: null,
      }

      const handleMove = (ev: PointerEvent) => {
        const session = dragSessionRef.current
        if (!session || !session.active) return
        if ((ev.buttons & 1) === 0) {
          finish(false)
          return
        }
        session.lastClientX = ev.clientX
        session.lastClientY = ev.clientY

        if (!session.dragging) {
          if (Math.hypot(ev.clientX - session.startX, ev.clientY - session.startY) < 4) {
            return
          }
          session.dragging = true
          captureDragTargets()
          setContextMenu(null)
          document.body.style.cursor = 'grabbing'
          document.body.classList.add('select-none')
          setDragOverlay({
            leadTrack: session.leadTrack,
            count: session.draggedIds.length,
            draggedIds: session.draggedSet,
            left: session.cardLeft,
            width: session.cardWidth,
            initialY: ev.clientY - session.offsetY,
          })
        }

        if (floatingCardRef.current) {
          floatingCardRef.current.style.transform = `translate3d(0, ${ev.clientY - session.offsetY}px, 0)`
        }

        scheduleDragHover()
        startDragAutoScrollIfNeeded()
      }

      const handleScrollDuringDrag = () => {
        const session = dragSessionRef.current
        if (session?.active && session.dragging) {
          scheduleDragHover()
        }
      }

      const scrollEl = getScrollContainer()

      const finish = (cancelled = false) => {
        window.removeEventListener('pointermove', handleMove)
        window.removeEventListener('pointerup', handleUp)
        window.removeEventListener('pointercancel', handleCancel)
        window.removeEventListener('blur', handleBlur)
        scrollEl?.removeEventListener('scroll', handleScrollDuringDrag)
        stopDragAutoScroll()
        document.body.style.cursor = ''
        document.body.classList.remove('select-none')

        const session = dragSessionRef.current
        dragSessionRef.current = null
        setDragOverlay(null)
        setHoveredFolderTarget(null)

        if (!session || !session.dragging) return
        if (cancelled) {
          setOptimisticTracks(null)
          return
        }

        if (session.hoveredFolder) {
          const targetFolder = session.hoveredFolder
          setOptimisticTracks(null)
          void handleAssignFolder(targetFolder, session.draggedIds)
          return
        }

        const finalTracks = tracksRef.current
        const init = session.initialTracks
        const orderChanged =
          finalTracks.length === init.length &&
          finalTracks.some((t, idx) => t.id !== init[idx]?.id)
        const trackFolders: Record<string, string> = {}
        init.forEach((orig) => {
          const updated = finalTracks.find((t) => t.id === orig.id)
          if (updated && (updated.folder || '').trim() !== (orig.folder || '').trim()) {
            trackFolders[orig.id] = (updated.folder || '').trim()
          }
        })
        const foldersChanged = Object.keys(trackFolders).length > 0

        if (!orderChanged && !foldersChanged) {
          setOptimisticTracks(null)
          return
        }

        void api
          .cdReorder(
            finalTracks.map((t) => t.id),
            foldersChanged ? trackFolders : undefined
          )
          .catch((err) => {
            setOptimisticTracks(null)
            onNotify(err instanceof Error ? err.message : t('cd.reorderError'), 'error')
          })
      }

      const handleUp = () => finish(false)
      const handleCancel = () => finish(true)
      const handleBlur = () => finish(true)

      window.addEventListener('pointermove', handleMove)
      window.addEventListener('pointerup', handleUp)
      window.addEventListener('pointercancel', handleCancel)
      window.addEventListener('blur', handleBlur)
      scrollEl?.addEventListener('scroll', handleScrollDuringDrag, { passive: true })
    },
    [
      captureDragTargets,
      getScrollContainer,
      handleAssignFolder,
      onNotify,
      scheduleDragHover,
      startDragAutoScrollIfNeeded,
      stopDragAutoScroll,
    ]
  )

  useEffect(() => {
    return () => {
      stopDragAutoScroll()
      document.body.style.cursor = ''
      if (flipCleanupTimerRef.current !== null) {
        window.clearTimeout(flipCleanupTimerRef.current)
      }
    }
  }, [stopDragAutoScroll])

  const handleRemoveTrack = useCallback((trackId: string) => {
    void api.cdRemove(trackId)
  }, [])

  const handleSyncTags = async () => {
    if (project.tracks.length === 0) return
    setSyncing(true)
    try {
      const res = await api.cdSyncTags(true)
      onNotify(
        t('cd.syncedTagsToast', { count: res.updated }),
        res.errors.length ? 'error' : 'success'
      )
    } catch (err) {
      onNotify(err instanceof Error ? err.message : t('cd.syncTagsError'), 'error')
    } finally {
      setSyncing(false)
    }
  }

  const handleExportCd = async () => {
    if (project.tracks.length === 0) return
    setExporting(true)
    try {
      let chosenDir = settings.output_dir
      const picker = await api.pickDialog('folder', settings.output_dir).catch(() => null)
      if (picker && typeof picker.selection === 'string' && picker.selection) {
        chosenDir = picker.selection
      }
      const res = await api.cdExport(chosenDir, projectName, splitFolders, folderSize)
      const folderNote =
        res.folder_count && res.folder_count > 1
          ? t('cd.exportSplitNote', { count: res.folder_count })
          : res.folders && res.folders.length === 1
            ? t('cd.exportSingleNote', { name: res.folders[0] })
            : ''
      onNotify(
        t('cd.exportSuccessToast', {
          count: res.exported_count,
          note: folderNote,
          dir: res.export_dir,
        }),
        res.errors.length ? 'error' : 'success'
      )
      await api.openFolder(res.export_dir)
    } catch (err) {
      onNotify(err instanceof Error ? err.message : t('cd.exportError'), 'error')
    } finally {
      setExporting(false)
    }
  }

  const folderGroupsCount =
    splitFolders && !hasCustomFolders && activeTracks.length > folderSize
      ? Math.ceil(activeTracks.length / folderSize)
      : hasCustomFolders
        ? folderSummaries.length
        : 1

  const displayGroups = useMemo(() => {
    type GroupItem = { track: CdTrack; originalIndex: number }
    type DisplayGroup =
      | {
          kind: 'custom'
          key: string
          collapseGroupKey: string
          folder: CdFolderSummary
          items: GroupItem[]
        }
      | {
          kind: 'legacy'
          key: string
          collapseGroupKey: string
          folderNum: number
          folderStart: number
          folderEnd: number
          items: GroupItem[]
        }
      | {
          kind: 'root'
          key: string
          showDivider: boolean
          items: GroupItem[]
        }

    const groups: DisplayGroup[] = []
    if (isFiltered) {
      if (filteredEntries.length > 0) {
        groups.push({
          kind: 'root',
          key: 'filtered-flat',
          showDivider: false,
          items: filteredEntries,
        })
      }
      return groups
    }

    if (!hasCustomFolders) {
      if (splitFolders && filteredEntries.length > folderSize) {
        for (let start = 0; start < filteredEntries.length; start += folderSize) {
          const slice = filteredEntries.slice(start, start + folderSize)
          const folderNum = Math.floor(start / folderSize) + 1
          groups.push({
            kind: 'legacy',
            key: `part-${folderNum}`,
            collapseGroupKey: `part:${folderNum}`,
            folderNum,
            folderStart: start + 1,
            folderEnd: Math.min(filteredEntries.length, start + folderSize),
            items: slice,
          })
        }
      } else if (filteredEntries.length > 0) {
        groups.push({
          kind: 'root',
          key: 'flat',
          showDivider: false,
          items: filteredEntries,
        })
      }
      return groups
    }

    for (const entry of filteredEntries) {
      const folderName = (entry.track.folder || '').trim()
      if (folderName) {
        const folderSummary = folderMap.get(folderName)
        const last = groups[groups.length - 1]
        if (last && last.kind === 'custom' && last.folder.name === folderName) {
          last.items.push(entry)
        } else if (folderSummary) {
          groups.push({
            kind: 'custom',
            key: `custom-${folderName}`,
            collapseGroupKey: `custom:${folderName}`,
            folder: folderSummary,
            items: [entry],
          })
        }
      } else {
        const last = groups[groups.length - 1]
        if (last && last.kind === 'root') {
          last.items.push(entry)
        } else {
          groups.push({
            kind: 'root',
            key: `root-${entry.originalIndex}`,
            showDivider: true,
            items: [entry],
          })
        }
      }
    }

    return groups
  }, [filteredEntries, folderMap, folderSize, hasCustomFolders, isFiltered, splitFolders])

  const renderTrackCard = (track: CdTrack, index: number) => {
    const audioSrc = track.filepath ? localAudioUrl(track.filepath) : ''
    const isPlaying = Boolean(audioSrc && activePreview?.src === audioSrc && isPlayingPreview)
    const dupInfo = duplicateMap.get(track.id)
    const projectedName = projectedNames[index] ?? getProjectedExportFilename(track, index)
    const isLongName = warnLongNames && projectedName.length > maxFilenameChars
    const isEditing = editingTrackId === track.id
    const folderName = (track.folder || '').trim()
    const canMoveSingleUp = folderName
      ? index > (folderMap.get(folderName)?.startIndex ?? 0)
      : index > 0
    const canMoveSingleDown = folderName
      ? index < (folderMap.get(folderName)?.endIndex ?? activeTracks.length - 1)
      : index < activeTracks.length - 1

    return (
      <CdTrackRow
        key={track.id}
        track={track}
        index={index}
        t={t}
        isFiltered={isFiltered}
        isSelected={selectedIds.has(track.id)}
        isDragging={Boolean(dragOverlay?.draggedIds.has(track.id))}
        isPlaying={isPlaying}
        canMoveSingleUp={canMoveSingleUp}
        canMoveSingleDown={canMoveSingleDown}
        dupInfo={dupInfo}
        projectedName={projectedName}
        isLongName={isLongName}
        maxFilenameChars={maxFilenameChars}
        isEditing={isEditing}
        editingName={isEditing ? editingName : ''}
        savingRename={isEditing && savingRename}
        onToggleTrackCheckbox={handleToggleTrackCheckbox}
        onHandlePointerDown={handleTrackPointerDown}
        onTogglePreview={onTogglePreview}
        onMoveTrack={moveTrack}
        onToggleRename={handleToggleRename}
        onEditingNameChange={setEditingName}
        onSaveRename={handleSaveRename}
        onCancelRename={handleCancelRename}
        onEditTags={onEditTags}
        onRemoveTrack={handleRemoveTrack}
      />
    )
  }

  return (
    <div className="space-y-8">
      {/* Section 1: CD Studio Header + Dual Capacity Meters */}
      <div className="space-y-5">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 px-1">
          <div className="flex items-center gap-3 min-w-0">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center squircle-md bg-[var(--bg-control)] text-[var(--text-primary)]">
              <Disc3 className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <input
                type="text"
                maxLength={maxFolderChars}
                value={projectName}
                onChange={(e) => setProjectName(e.target.value)}
                onBlur={handleSaveProjectName}
                className="w-full bg-transparent text-lg font-semibold tracking-[-0.02em] text-[var(--text-primary)] focus:outline-none border-b border-transparent focus:border-[var(--border-strong)] transition-colors"
                aria-label={t('cd.projectNameLabel')}
              />
              <p className="text-xs text-[var(--text-secondary)]">
                {t('cd.subtitle')}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {duplicateCount > 0 && (
              <button
                type="button"
                disabled={removingDupes}
                onClick={handleRemoveDuplicates}
                className="badge-dup inline-flex h-9 items-center gap-1.5 squircle-md px-3 text-xs font-semibold hover:opacity-85 disabled:opacity-50 transition-opacity"
                title={t('cd.removeDuplicatesTitle')}
              >
                {removingDupes ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Trash2 className="h-3.5 w-3.5" />
                )}
                <span className="tabular-nums">{t('cd.removeDuplicatesBtn', { count: duplicateCount })}</span>
              </button>
            )}

            <button
              type="button"
              onClick={handleImportFiles}
              className="btn-secondary inline-flex h-9 items-center gap-1.5 squircle-md px-3 text-xs font-medium"
            >
              <Plus className="h-3.5 w-3.5 text-[var(--text-primary)]" />
              <span>{t('cd.importMp3')}</span>
            </button>

            <button
              type="button"
              disabled={syncing || project.tracks.length === 0}
              onClick={handleSyncTags}
              className="btn-secondary inline-flex h-9 items-center gap-1.5 squircle-md px-3 text-xs font-medium disabled:opacity-40"
              title={t('cd.syncTagsTitle')}
            >
              {syncing ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <RefreshCw className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
              )}
              <span className="tabular-nums">
                {t('cd.syncTagsBtn', { count: String(Math.max(1, project.track_count)).padStart(2, '0') })}
              </span>
            </button>

            <button
              type="button"
              disabled={exporting || project.tracks.length === 0}
              onClick={handleExportCd}
              className="btn-primary inline-flex h-9 items-center gap-1.5 squircle-md px-4 text-xs font-semibold disabled:opacity-40"
            >
              {exporting ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <FolderOutput className="h-3.5 w-3.5" />
              )}
              <span>{t('cd.exportCdBtn')}</span>
            </button>
          </div>
        </div>

        {/* Borderless Capacity Bars Container */}
        <div className="squircle-lg bg-[var(--bg-surface)] px-5 py-4 shadow-[var(--shadow-card)] grid grid-cols-1 md:grid-cols-2 gap-6">
          <div className="space-y-2">
            <div className="flex items-center justify-between text-xs gap-2">
              <span className="font-medium text-[var(--text-primary)] tabular-nums">
                {t('cd.dataCdLabel', { mb: settings.cd_capacity_mb })}
              </span>
              <span className="tabular-nums text-[var(--text-secondary)]">
                {formatBytes(project.total_bytes)} / {settings.cd_capacity_mb} MB ({dataPct.toFixed(1)}%)
              </span>
            </div>
            <div className="h-2 w-full overflow-hidden rounded-full bg-[var(--bg-control)]">
              <div
                className={`h-full w-full origin-left rounded-full transition-transform duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] will-change-transform ${barColor(dataPct)}`}
                style={{ transform: `scaleX(${Math.min(100, dataPct) / 100})` }}
              />
            </div>
            <p className="text-[11px] text-[var(--text-secondary)] tabular-nums">
              {dataPct > 100
                ? t('cd.dataCdOverLimit', { mb: settings.cd_capacity_mb })
                : t('cd.dataCdReady', { count: project.track_count })}
            </p>
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between text-xs gap-2">
              <span className="font-medium text-[var(--text-primary)] tabular-nums">
                {t('cd.audioCdLabel', { min: settings.cd_max_minutes })}
              </span>
              <span className="tabular-nums text-[var(--text-secondary)]">
                {formatDuration(project.total_duration_sec)} / {settings.cd_max_minutes}:00
              </span>
            </div>
            <div className="h-2 w-full overflow-hidden rounded-full bg-[var(--bg-control)]">
              <div
                className={`h-full w-full origin-left rounded-full transition-transform duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] will-change-transform ${barColor(audioPct)}`}
                style={{ transform: `scaleX(${Math.min(100, audioPct) / 100})` }}
              />
            </div>
            <p className="text-[11px] text-[var(--text-secondary)]">
              {audioPct > 100
                ? t('cd.audioCdOverLimit', { min: settings.cd_max_minutes })
                : t('cd.audioCdOk')}
            </p>
          </div>
        </div>
      </div>

      {/* Section 2: Quick Filters */}
      <div className="flex flex-wrap items-center gap-x-6 gap-y-2 px-1">
        <label className="inline-flex items-center gap-2 cursor-pointer select-none text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors">
          <AnimatedCheckbox
            checked={warnLongNames}
            onChange={(checked) => handleToggleSetting('cd_warn_long_names', checked)}
            size="sm"
          />
          <span className="tabular-nums">{t('cd.warnLongNamesLabel', { chars: maxFilenameChars })}</span>
          {warnLongNames && longNameCount > 0 && (
            <span className="squircle-xs bg-[var(--sem-warn-bg)] px-1.5 py-0.5 text-[10px] font-semibold tabular-nums text-[var(--sem-warn-fg)]">
              {longNameCount}
            </span>
          )}
        </label>

        <label className="inline-flex items-center gap-2 cursor-pointer select-none text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors">
          <AnimatedCheckbox
            checked={splitFolders}
            onChange={(checked) => handleToggleSetting('cd_split_folders', checked)}
            size="sm"
          />
          <Folder className="h-3.5 w-3.5 text-[var(--text-tertiary)]" />
          <span className="tabular-nums">{t('cd.splitFoldersLabel', { size: folderSize })}</span>
          {(hasCustomFolders || (splitFolders && folderGroupsCount > 1)) && (
            <span className="squircle-xs bg-[var(--bg-control)] px-1.5 py-0.5 text-[10px] font-semibold tabular-nums text-[var(--text-secondary)]">
              {folderGroupsCount} {folderGroupsCount === 1 ? t('common.folderSingular') : t('common.folderPlural')}
            </span>
          )}
        </label>
      </div>

      {/* Section 3: Search bar */}
      {project.tracks.length > 0 && (
        <TrackSearchBar
          value={filter}
          onChange={setFilter}
          placeholder={t('cd.searchPlaceholder')}
          totalCount={project.tracks.length}
          filteredCount={filteredEntries.length}
        />
      )}

      {/* Section 4: Tracklist */}
      {project.tracks.length === 0 ? (
        <div className="card-apple squircle-lg px-6 py-12 text-center">
          <Disc3 className="mx-auto h-8 w-8 text-[var(--text-tertiary)] mb-3" />
          <p className="text-sm font-semibold text-[var(--text-primary)]">
            {t('cd.emptyTitle')}
          </p>
          <p className="text-xs text-[var(--text-secondary)] mt-1">
            {t('cd.emptyDesc')}
          </p>
        </div>
      ) : (
        <div>
          {(duplicateCount > 0 || (warnLongNames && longNameCount > 0)) && (
            <div className="space-y-2.5 mb-3">
              <AnimatePresence>
                {duplicateCount > 0 && (
                  <m.div
                    key="cd-dup-banner"
                    variants={collapseBannerVariants}
                    initial="initial"
                    animate="animate"
                    exit="exit"
                    className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 squircle-lg border border-[var(--sem-dup-border)] bg-[var(--sem-dup-bg)] p-3.5"
                  >
                    <div className="flex items-center gap-2 text-xs text-[var(--sem-dup-fg)]">
                      <AlertTriangle className="h-4 w-4 shrink-0" />
                      <span>
                        {duplicateCount === 1
                          ? t('cd.dupBannerOne', { count: duplicateCount })
                          : t('cd.dupBannerMany', { count: duplicateCount })}
                      </span>
                    </div>
                    <button
                      type="button"
                      disabled={removingDupes}
                      onClick={handleRemoveDuplicates}
                      className="inline-flex h-8 items-center justify-center gap-1.5 squircle-sm border border-[var(--sem-dup-border)] bg-[var(--bg-surface)] px-3.5 text-xs font-semibold text-[var(--sem-dup-fg)] hover:opacity-85 disabled:opacity-50 transition-opacity shrink-0"
                    >
                      {removingDupes ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Trash2 className="h-3.5 w-3.5" />
                      )}
                      <span className="tabular-nums">{t('cd.removeDuplicatesBtn', { count: duplicateCount })}</span>
                    </button>
                  </m.div>
                )}

                {warnLongNames && longNameCount > 0 && (
                  <m.div
                    key="cd-long-names-banner"
                    variants={collapseBannerVariants}
                    initial="initial"
                    animate="animate"
                    exit="exit"
                    className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 squircle-lg border border-[var(--sem-warn-border)] bg-[var(--sem-warn-bg)] p-3.5"
                  >
                    <div className="flex items-center gap-2 text-xs text-[var(--sem-warn-fg)]">
                      <AlertTriangle className="h-4 w-4 shrink-0" />
                      <span className="tabular-nums">
                        {longNameCount === 1
                          ? t('cd.longNamesBannerOne', { count: longNameCount, chars: maxFilenameChars })
                          : t('cd.longNamesBannerMany', { count: longNameCount, chars: maxFilenameChars })}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setOnlyLongNames((v) => !v)}
                      className="inline-flex h-8 items-center justify-center gap-1.5 squircle-sm border border-[var(--sem-warn-border)] bg-[var(--bg-surface)] px-3.5 text-xs font-semibold text-[var(--sem-warn-fg)] hover:opacity-85 transition-opacity shrink-0"
                    >
                      <Pencil className="h-3.5 w-3.5" />
                      <span className="tabular-nums">
                        {onlyLongNames
                          ? t('cd.showAllTracks')
                          : t('cd.showOnlyLong', { chars: maxFilenameChars, count: longNameCount })}
                      </span>
                    </button>
                  </m.div>
                )}
              </AnimatePresence>
            </div>
          )}

          <AnimatePresence initial={false}>
            {selectedOrderedIds.length > 0 && (
              <m.div
                key="cd-selection-bar"
                variants={selectionBarVariants}
                initial="initial"
                animate="animate"
                exit="exit"
                className="sticky top-2 z-20 p-4 -mx-4 -mt-4 -mb-0.5"
              >
                <div className="glass-floating flex flex-wrap items-center justify-between gap-2 squircle-lg border border-[var(--border-hairline)] px-4 py-2.5">
                  <div className="flex items-center gap-2.5 text-xs">
                    <span className="inline-flex h-6 items-center gap-1.5 squircle-xs bg-[var(--cta-primary-bg)] px-2 font-semibold tabular-nums text-[var(--cta-primary-fg)]">
                      <CheckSquare className="h-3.5 w-3.5" />
                      {selectedOrderedIds.length}{' '}
                      {selectedOrderedIds.length === 1 ? t('cd.selectedOne') : t('cd.selectedMany')}
                    </span>
                    <span className="hidden sm:inline text-[11px] text-[var(--text-secondary)]">
                      {t('cd.rightClickHint')}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      disabled={batchBusy}
                      onClick={() => setFolderModalTrackIds(selectedOrderedIds)}
                      className="btn-primary inline-flex h-8 items-center gap-1.5 squircle-sm px-3 text-xs font-semibold disabled:opacity-45"
                    >
                      <FolderPlus className="h-3.5 w-3.5" />
                      <span>{t('cd.newFolderBtn')}</span>
                    </button>
                    <button
                      type="button"
                      disabled={batchBusy || !canMoveUp}
                      onClick={() => handleMoveBlock(selectedOrderedIds, 'up')}
                      className="btn-secondary inline-flex h-8 items-center gap-1 squircle-sm px-2.5 text-xs font-medium disabled:opacity-35"
                      title={t('cd.moveBlockUpTitle')}
                    >
                      <ArrowUp className="h-3.5 w-3.5" />
                      <span>{t('common.up')}</span>
                    </button>
                    <button
                      type="button"
                      disabled={batchBusy || !canMoveDown}
                      onClick={() => handleMoveBlock(selectedOrderedIds, 'down')}
                      className="btn-secondary inline-flex h-8 items-center gap-1 squircle-sm px-2.5 text-xs font-medium disabled:opacity-35"
                      title={t('cd.moveBlockDownTitle')}
                    >
                      <ArrowDown className="h-3.5 w-3.5" />
                      <span>{t('common.down')}</span>
                    </button>
                    <HoldToDeleteButton
                      idleLabel={t('common.delete')}
                      holdingLabel={t('common.hold')}
                      durationMs={2000}
                      disabled={batchBusy}
                      onConfirm={() => handleDeleteSelected(selectedOrderedIds)}
                      className="badge-error squircle-sm hover:opacity-90"
                      innerClassName="h-8 px-2.5 text-xs font-medium justify-center"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedIds(new Set())
                        setLastAnchorId(null)
                      }}
                      className="btn-secondary h-8 w-8 inline-flex items-center justify-center squircle-sm text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                      title={t('cd.deselectEscTitle')}
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              </m.div>
            )}
          </AnimatePresence>

          {filteredEntries.length === 0 ? (
            <div className="card-apple squircle-lg px-6 py-12 text-center space-y-3">
              <Disc3 className="mx-auto h-8 w-8 text-[var(--text-tertiary)]" />
              <div>
                <p className="text-sm font-semibold text-[var(--text-primary)]">
                  {filter.trim()
                    ? t('cd.noMatchSearchTitle', { query: filter.trim() })
                    : t('cd.noMatchFilterTitle')}
                </p>
                <p className="text-xs text-[var(--text-secondary)] mt-1">
                  {t('cd.noMatchDesc')}
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setFilter('')
                  setOnlyLongNames(false)
                }}
                className="btn-secondary inline-flex h-8 items-center gap-1.5 squircle-sm px-3 text-xs font-medium"
              >
                {t('cd.showAllTracks')}
              </button>
            </div>
          ) : (
            <>
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2 px-1">
                <div className="flex items-center gap-2 text-xs text-[var(--text-secondary)]">
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[var(--text-primary)]" />
                  <span className="tabular-nums">
                    {isFiltered
                      ? t('cd.filteredCountNotice', {
                          filtered: filteredEntries.length,
                          total: project.tracks.length,
                        })
                      : t('cd.dragHintNotice')}
                  </span>
                </div>
                <HoldToDeleteButton
                  idleLabel={t('cd.clearListBtn')}
                  holdingLabel={t('common.hold')}
                  durationMs={2000}
                  disabled={batchBusy}
                  onConfirm={async () => {
                    await api.cdClear()
                    setSelectedIds(new Set())
                    setLastAnchorId(null)
                    onNotify(t('cd.listCleared'), 'success')
                  }}
                  className="squircle-sm text-[var(--text-tertiary)] hover:text-[var(--sem-error-fg)] transition-colors"
                  innerClassName="h-7 px-2 text-xs justify-center"
                />
              </div>

              <div
                ref={tracklistRef}
                onPointerDown={handleTracklistPointerDown}
                onContextMenu={handleTracklistContextMenu}
                className={`relative space-y-2 pb-6 pt-0.5 ${isMarqueeActive ? 'select-none' : ''}`}
              >
                {displayGroups.map((group, groupIdx) => {
                  if (group.kind === 'custom') {
                    const { folder, collapseGroupKey, items } = group
                    const isGroupCollapsed = collapsedGroups.has(collapseGroupKey)
                    const allFolderTracksSelected = folder.trackIds.every((id) => selectedIds.has(id))
                    const canMoveFolderUp = folder.startIndex > 0
                    const canMoveFolderDown = folder.endIndex < activeTracks.length - 1
                    const isRenamingThisFolder = renamingFolderName === folder.name

                    return (
                      <div key={group.key} className={groupIdx > 0 ? 'pt-4' : undefined}>
                        <CustomFolderHeader
                          folder={folder}
                          groupKey={collapseGroupKey}
                          t={t}
                          isCollapsed={isGroupCollapsed}
                          isDragDropTarget={hoveredFolderTarget === folder.name}
                          allFolderTracksSelected={allFolderTracksSelected}
                          isFiltered={isFiltered}
                          canMoveUp={canMoveFolderUp}
                          canMoveDown={canMoveFolderDown}
                          isRenaming={isRenamingThisFolder}
                          renamingValue={isRenamingThisFolder ? renamingFolderValue : ''}
                          maxFolderChars={maxFolderChars}
                          warnLongNames={warnLongNames}
                          savingFolderAction={savingFolderAction}
                          onToggleCollapseGroup={handleToggleCollapseGroup}
                          onToggleSelectFolder={handleToggleSelectFolder}
                          onMoveFolder={handleMoveFolder}
                          onStartRenameFolder={handleStartRenameFolder}
                          onRenamingValueChange={setRenamingFolderValue}
                          onConfirmRenameFolder={handleConfirmRenameFolder}
                          onCancelRenameFolder={handleCancelRenameFolder}
                          onDissolveFolder={handleDissolveFolder}
                          onFolderContextMenu={handleFolderContextMenu}
                        />
                        <div
                          className="folder-collapse-grid"
                          data-collapsed={isGroupCollapsed ? 'true' : 'false'}
                          aria-hidden={isGroupCollapsed}
                          inert={isGroupCollapsed}
                        >
                          <div className="folder-collapse-inner">
                            <div className="space-y-2 pt-2">
                              {items.map(({ track, originalIndex }) =>
                                renderTrackCard(track, originalIndex)
                              )}
                            </div>
                          </div>
                        </div>
                      </div>
                    )
                  }

                  if (group.kind === 'legacy') {
                    const { collapseGroupKey, folderNum, folderStart, folderEnd, items } = group
                    const isGroupCollapsed = collapsedGroups.has(collapseGroupKey)

                    return (
                      <div key={group.key} className={groupIdx > 0 ? 'pt-4' : undefined}>
                        <button
                          type="button"
                          data-no-marquee="true"
                          aria-expanded={!isGroupCollapsed}
                          onClick={() => handleToggleCollapseGroup(collapseGroupKey)}
                          title={isGroupCollapsed ? t('cd.expandFolder') : t('cd.collapseFolder')}
                          className="flex w-full items-center justify-between squircle-sm bg-[var(--bg-surface-muted)] hover:bg-[var(--bg-control)] px-3 py-2 text-[11px] tabular-nums text-[var(--text-secondary)] transition-colors"
                        >
                          <span className="flex items-center gap-2 font-medium text-[var(--text-primary)]">
                            <ChevronDown
                              className={`h-3.5 w-3.5 text-[var(--text-secondary)] transition-transform duration-200 ${
                                isGroupCollapsed ? '-rotate-90' : ''
                              }`}
                            />
                            {isGroupCollapsed ? (
                              <Folder className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
                            ) : (
                              <FolderOpen className="h-3.5 w-3.5 text-[var(--text-primary)]" />
                            )}
                            <span>
                              {t('cd.partLabel', {
                                num: String(folderNum).padStart(2, '0'),
                                start: String(folderStart).padStart(2, '0'),
                                end: String(folderEnd).padStart(2, '0'),
                              })}
                            </span>
                          </span>
                          <span className="text-[var(--text-tertiary)]">
                            {items.length} {items.length === 1 ? t('common.trackSingular') : t('common.trackPlural')}
                          </span>
                        </button>
                        <div
                          className="folder-collapse-grid"
                          data-collapsed={isGroupCollapsed ? 'true' : 'false'}
                          aria-hidden={isGroupCollapsed}
                          inert={isGroupCollapsed}
                        >
                          <div className="folder-collapse-inner">
                            <div className="space-y-2 pt-2">
                              {items.map(({ track, originalIndex }) =>
                                renderTrackCard(track, originalIndex)
                              )}
                            </div>
                          </div>
                        </div>
                      </div>
                    )
                  }

                  return (
                    <div
                      key={group.key}
                      className={group.showDivider && groupIdx > 0 ? 'pt-4 space-y-2' : 'space-y-2'}
                    >
                      {group.showDivider && (
                        <div
                          data-no-marquee="true"
                          className="flex items-center justify-between squircle-sm bg-[var(--bg-surface-muted)] px-3 py-1.5 text-[11px] text-[var(--text-secondary)]"
                        >
                          <span className="flex items-center gap-2">
                            <Disc3 className="h-3.5 w-3.5 text-[var(--text-tertiary)]" />
                            <span>{t('cd.rootDivider')}</span>
                          </span>
                        </div>
                      )}
                      {group.items.map(({ track, originalIndex }) =>
                        renderTrackCard(track, originalIndex)
                      )}
                    </div>
                  )
                })}

                {marqueeBox && (
                  <div
                    aria-hidden="true"
                    style={{
                      left: marqueeBox.left,
                      top: marqueeBox.top,
                      width: marqueeBox.width,
                      height: marqueeBox.height,
                    }}
                    className="pointer-events-none absolute z-30 squircle-sm border border-[var(--selection-row-border)] bg-[var(--selection-row-bg)] shadow-[var(--shadow-control)]"
                  />
                )}
              </div>
            </>
          )}
        </div>
      )}

      {contextMenu && (
        <CdContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          selectedCount={selectedOrderedIds.length}
          totalCount={project.tracks.length}
          isFiltered={isFiltered}
          availableTargetFolders={availableTargetFolders}
          hasFolderInSelection={hasFolderInSelection}
          canMoveUp={canMoveUp}
          canMoveDown={canMoveDown}
          canMoveTop={canMoveTop}
          canMoveBottom={canMoveBottom}
          onClose={() => setContextMenu(null)}
          onCreateFolder={() => setFolderModalTrackIds(selectedOrderedIds)}
          onAssignFolder={(folderName) => handleAssignFolder(folderName, selectedOrderedIds)}
          onRemoveFromFolder={() => handleAssignFolder('', selectedOrderedIds)}
          onMoveBlock={(dir) => handleMoveBlock(selectedOrderedIds, dir)}
          onDeleteSelected={() => handleDeleteSelected(selectedOrderedIds)}
          onSelectAll={() => {
            const allVisible = filteredEntries.map((x) => x.track.id)
            setSelectedIds(new Set(allVisible))
            setLastAnchorId(allVisible[0] ?? null)
          }}
          onClearSelection={() => {
            setSelectedIds(new Set())
            setLastAnchorId(null)
          }}
        />
      )}

      {dragOverlay && (
        <div
          ref={floatingCardRef}
          aria-hidden="true"
          style={{
            left: dragOverlay.left,
            width: dragOverlay.width,
            transform: `translate3d(0, ${dragOverlay.initialY}px, 0)`,
          }}
          className="pointer-events-none fixed top-0 z-50 will-change-transform"
        >
          <div className="glass-floating flex items-center justify-between gap-3 squircle-row border border-[var(--selection-row-border)] px-3.5 py-2.5 scale-[1.015]">
            <div className="flex items-center gap-2.5 min-w-0">
              <GripVertical className="h-4 w-4 shrink-0 text-[var(--text-primary)]" />
              <div className="h-10 w-10 shrink-0 overflow-hidden squircle-sm bg-[var(--bg-surface-muted)] flex items-center justify-center border border-[var(--border-hairline)]">
                {resolveCoverSrc(dragOverlay.leadTrack) ? (
                  <img
                    src={resolveCoverSrc(dragOverlay.leadTrack)}
                    alt=""
                    className="h-full w-full object-cover"
                  />
                ) : (
                  <Music2 className="h-4 w-4 text-[var(--text-tertiary)]" />
                )}
              </div>
              <div className="min-w-0">
                <div className="truncate text-[13.5px] font-medium text-[var(--text-primary)]">
                  {dragOverlay.leadTrack.title || dragOverlay.leadTrack.filename}
                </div>
                <div className="truncate text-xs text-[var(--text-secondary)]">
                  {dragOverlay.leadTrack.artist || t('common.unknownArtist')}
                </div>
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {dragOverlay.count > 1 && (
                <span className="squircle-xs bg-[var(--cta-primary-bg)] px-2 py-0.5 text-[10.5px] font-semibold tabular-nums text-[var(--cta-primary-fg)]">
                  {dragOverlay.count} {t('common.trackPlural')}
                </span>
              )}
              <span className="text-[11px] tabular-nums text-[var(--text-tertiary)]">
                {formatDuration(dragOverlay.leadTrack.duration_sec)}
              </span>
            </div>
          </div>
        </div>
      )}

      <AnimatePresence>
        {folderModalTrackIds && (
          <CdFolderModal
            key="cd-folder-modal"
            trackCount={folderModalTrackIds.length}
            existingFolderNames={existingFolderNames}
            maxFolderChars={maxFolderChars}
            creating={creatingFolder}
            onConfirm={handleCreateFolderConfirm}
            onClose={() => {
              if (!creatingFolder) setFolderModalTrackIds(null)
            }}
          />
        )}
      </AnimatePresence>
    </div>
  )
})
