import type { CdTrack } from '../types'

const WINDOWS_RESERVED = new Set([
  'CON', 'PRN', 'AUX', 'NUL',
  'COM1', 'COM2', 'COM3', 'COM4', 'COM5', 'COM6', 'COM7', 'COM8', 'COM9',
  'LPT1', 'LPT2', 'LPT3', 'LPT4', 'LPT5', 'LPT6', 'LPT7', 'LPT8', 'LPT9',
])

export type BlockMoveDirection = 'up' | 'down' | 'top' | 'bottom'

export interface CdFolderSummary {
  name: string
  trackIds: string[]
  trackCount: number
  totalBytes: number
  totalDurationSec: number
  startIndex: number
  endIndex: number
}

/**
 * Sanitize a user-entered CD folder name cleanly matching backend rules.
 * Returns empty string if no valid characters remain.
 */
export function sanitizeFolderNameClient(name: string, maxLen = 64): string {
  const raw = (name || '')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '')
    .replace(/\s+/g, ' ')
    .replace(/^[ .]+|[ .]+$/g, '')
  if (!raw) return ''
  let cleaned = raw
  const stem = cleaned.split('.')[0].toUpperCase()
  if (WINDOWS_RESERVED.has(stem)) cleaned = `_${cleaned}`
  if (cleaned.length > maxLen) {
    cleaned = cleaned.slice(0, maxLen).replace(/[ .]+$/g, '')
  }
  return cleaned
}

/**
 * Group contiguous custom folders in playlist order for headers, dropdowns, and stats.
 */
export function summarizeCdFolders(tracks: CdTrack[]): CdFolderSummary[] {
  const map = new Map<string, CdFolderSummary>()
  tracks.forEach((track, idx) => {
    const folder = (track.folder || '').trim()
    if (!folder) return
    const existing = map.get(folder)
    if (existing) {
      existing.trackIds.push(track.id)
      existing.trackCount += 1
      existing.totalBytes += track.size_bytes || 0
      existing.totalDurationSec += track.duration_sec || 0
      existing.endIndex = idx
    } else {
      map.set(folder, {
        name: folder,
        trackIds: [track.id],
        trackCount: 1,
        totalBytes: track.size_bytes || 0,
        totalDurationSec: track.duration_sec || 0,
        startIndex: idx,
        endIndex: idx,
      })
    }
  })
  return Array.from(map.values())
}

interface UnitBucket {
  minIdx: number
  maxIdx: number
  items: CdTrack[]
}

function moveAgainstUnits(
  tracks: CdTrack[],
  selectedIds: Set<string>,
  direction: BlockMoveDirection,
  groupUnselectedFolders: boolean
): boolean {
  const selected: CdTrack[] = []
  const selectedIndices: number[] = []
  const units: UnitBucket[] = []

  let curFolder: string | null = null
  let curItems: CdTrack[] = []
  let curMin = 0
  let curMax = 0

  const flush = () => {
    if (curItems.length > 0) {
      units.push({ minIdx: curMin, maxIdx: curMax, items: curItems })
      curItems = []
      curFolder = null
    }
  }

  tracks.forEach((tr, idx) => {
    if (selectedIds.has(tr.id)) {
      selected.push(tr)
      selectedIndices.push(idx)
      return
    }
    const folder = groupUnselectedFolders ? (tr.folder || '').trim() : ''
    if (folder) {
      if (curFolder === folder && curItems.length > 0) {
        curItems.push(tr)
        curMax = idx
      } else {
        flush()
        curFolder = folder
        curItems = [tr]
        curMin = idx
        curMax = idx
      }
    } else {
      flush()
      units.push({ minIdx: idx, maxIdx: idx, items: [tr] })
    }
  })
  flush()

  if (units.length === 0 || selected.length === 0) return false

  const firstSel = selectedIndices[0]
  const lastSel = selectedIndices[selectedIndices.length - 1]
  let insertPos = 0

  if (direction === 'top') {
    insertPos = 0
  } else if (direction === 'bottom') {
    insertPos = units.length
  } else if (direction === 'up') {
    const beforeFirst = units.filter((u) => u.maxIdx < firstSel).length
    insertPos = Math.max(0, beforeFirst - 1)
  } else {
    const beforeLast = units.filter((u) => u.minIdx < lastSel).length
    insertPos = Math.min(units.length, beforeLast + 1)
  }

  const rebuilt: CdTrack[] = []
  units.forEach((u, uIdx) => {
    if (uIdx === insertPos) rebuilt.push(...selected)
    rebuilt.push(...u.items)
  })
  if (insertPos >= units.length) {
    rebuilt.push(...selected)
  }

  for (let i = 0; i < tracks.length; i += 1) {
    if (rebuilt[i].id !== tracks[i].id) return true
    if ((rebuilt[i].folder || '') !== (tracks[i].folder || '')) return true
  }
  return false
}

/**
 * Determine whether moving the selected tracks as a block in `direction` changes playlist order.
 * Mirrors backend `_compute_block_move`.
 */
function prepareMoveContext(
  tracks: CdTrack[],
  selectedIds: Set<string>
): { working: CdTrack[]; groupUnselectedFolders: boolean } | null {
  if (selectedIds.size === 0 || selectedIds.size >= tracks.length) return null
  const selected = tracks.filter((t) => selectedIds.has(t.id))
  if (selected.length === 0 || selected.length === tracks.length) return null

  const selFolders = new Set(selected.map((t) => (t.folder || '').trim()))
  if (selFolders.size === 1) {
    const onlyFolder = Array.from(selFolders)[0]
    if (onlyFolder) {
      const folderIndices: number[] = []
      tracks.forEach((t, idx) => {
        if ((t.folder || '').trim() === onlyFolder) folderIndices.push(idx)
      })
      if (selected.length < folderIndices.length) {
        return {
          working: tracks.slice(folderIndices[0], folderIndices[folderIndices.length - 1] + 1),
          groupUnselectedFolders: false,
        }
      }
    }
  }

  const totalPerFolder = new Map<string, number>()
  const selPerFolder = new Map<string, number>()
  for (const t of tracks) {
    const f = (t.folder || '').trim()
    if (!f) continue
    totalPerFolder.set(f, (totalPerFolder.get(f) || 0) + 1)
    if (selectedIds.has(t.id)) {
      selPerFolder.set(f, (selPerFolder.get(f) || 0) + 1)
    }
  }

  const partialFolders = new Set<string>()
  for (const [f, cnt] of selPerFolder.entries()) {
    if (cnt > 0 && cnt < (totalPerFolder.get(f) || 0)) {
      partialFolders.add(f)
    }
  }

  const working =
    partialFolders.size === 0
      ? tracks
      : tracks.map((t) => {
          const f = (t.folder || '').trim()
          if (selectedIds.has(t.id) && partialFolders.has(f)) {
            return { ...t, folder: '' }
          }
          return t
        })

  return { working, groupUnselectedFolders: true }
}

export function canMoveSelectedBlock(
  tracks: CdTrack[],
  selectedIds: Set<string>,
  direction: BlockMoveDirection
): boolean {
  const ctx = prepareMoveContext(tracks, selectedIds)
  if (!ctx) return false
  return moveAgainstUnits(ctx.working, selectedIds, direction, ctx.groupUnselectedFolders)
}

export function getBlockMoveAvailability(
  tracks: CdTrack[],
  selectedIds: Set<string>,
  disabled = false
): {
  canMoveUp: boolean
  canMoveDown: boolean
  canMoveTop: boolean
  canMoveBottom: boolean
} {
  if (disabled || selectedIds.size === 0 || selectedIds.size >= tracks.length) {
    return { canMoveUp: false, canMoveDown: false, canMoveTop: false, canMoveBottom: false }
  }
  const ctx = prepareMoveContext(tracks, selectedIds)
  if (!ctx) {
    return { canMoveUp: false, canMoveDown: false, canMoveTop: false, canMoveBottom: false }
  }
  return {
    canMoveUp: moveAgainstUnits(ctx.working, selectedIds, 'up', ctx.groupUnselectedFolders),
    canMoveDown: moveAgainstUnits(ctx.working, selectedIds, 'down', ctx.groupUnselectedFolders),
    canMoveTop: moveAgainstUnits(ctx.working, selectedIds, 'top', ctx.groupUnselectedFolders),
    canMoveBottom: moveAgainstUnits(ctx.working, selectedIds, 'bottom', ctx.groupUnselectedFolders),
  }
}

