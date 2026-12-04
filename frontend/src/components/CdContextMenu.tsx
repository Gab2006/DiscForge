import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  ArrowDown,
  ArrowDownToLine,
  ArrowUp,
  ArrowUpToLine,
  CheckSquare,
  ChevronRight,
  Folder,
  FolderInput,
  FolderMinus,
  FolderPlus,
  X,
} from 'lucide-react'
import { useI18n } from '../i18n'
import type { BlockMoveDirection } from '../utils/cdSelection'
import { HoldToDeleteButton } from './HoldToDeleteButton'

interface CdContextMenuProps {
  x: number
  y: number
  selectedCount: number
  totalCount: number
  isFiltered: boolean
  availableTargetFolders: string[]
  hasFolderInSelection: boolean
  canMoveUp: boolean
  canMoveDown: boolean
  canMoveTop: boolean
  canMoveBottom: boolean
  onClose: () => void
  onCreateFolder: () => void
  onAssignFolder: (folderName: string) => void
  onRemoveFromFolder: () => void
  onMoveBlock: (direction: BlockMoveDirection) => void
  onDeleteSelected: () => void
  onSelectAll: () => void
  onClearSelection: () => void
}

export function CdContextMenu({
  x,
  y,
  selectedCount,
  totalCount,
  isFiltered,
  availableTargetFolders,
  hasFolderInSelection,
  canMoveUp,
  canMoveDown,
  canMoveTop,
  canMoveBottom,
  onClose,
  onCreateFolder,
  onAssignFolder,
  onRemoveFromFolder,
  onMoveBlock,
  onDeleteSelected,
  onSelectAll,
  onClearSelection,
}: CdContextMenuProps) {
  const { t } = useI18n()
  const menuRef = useRef<HTMLDivElement | null>(null)
  const [pos, setPos] = useState({ left: x, top: y })
  const [showFolderPicker, setShowFolderPicker] = useState(false)

  useLayoutEffect(() => {
    const el = menuRef.current
    if (!el) return
    const rect = el.getBoundingClientRect()
    const pad = 8
    let nextLeft = x
    let nextTop = y
    if (x + rect.width + pad > window.innerWidth) {
      nextLeft = Math.max(pad, window.innerWidth - rect.width - pad)
    }
    if (y + rect.height + pad > window.innerHeight) {
      nextTop = Math.max(pad, window.innerHeight - rect.height - pad)
    }
    setPos({ left: nextLeft, top: nextTop })
  }, [x, y, showFolderPicker, selectedCount])

  useEffect(() => {
    const handlePointerDown = (e: PointerEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        onClose()
      }
    }
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    const handleBlurOrResize = () => onClose()
    const handleWheel = (e: WheelEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        onClose()
      }
    }

    window.addEventListener('pointerdown', handlePointerDown, true)
    window.addEventListener('keydown', handleKeyDown)
    window.addEventListener('resize', handleBlurOrResize)
    window.addEventListener('blur', handleBlurOrResize)
    window.addEventListener('wheel', handleWheel, { passive: true })
    return () => {
      window.removeEventListener('pointerdown', handlePointerDown, true)
      window.removeEventListener('keydown', handleKeyDown)
      window.removeEventListener('resize', handleBlurOrResize)
      window.removeEventListener('blur', handleBlurOrResize)
      window.removeEventListener('wheel', handleWheel)
    }
  }, [onClose])

  const itemCls =
    'flex w-full items-center justify-between gap-3 squircle-sm px-2.5 py-1.5 text-left text-xs transition-colors disabled:opacity-35 disabled:pointer-events-none'

  return (
    <div
      ref={menuRef}
      data-no-marquee="true"
      onContextMenu={(e) => e.preventDefault()}
      style={{ left: pos.left, top: pos.top }}
      className="glass-menu fixed z-50 w-64 squircle-lg border border-[var(--border-hairline)] p-1.5"
    >
      {selectedCount === 0 ? (
        <div className="space-y-1">
          <div className="px-2.5 py-1.5 text-[11px] font-medium tabular-nums text-[var(--text-secondary)] border-b border-[var(--border-hairline)]">
            {t('cdMenu.headerCount', { count: totalCount })}
          </div>
          <button
            type="button"
            onClick={() => {
              onSelectAll()
              onClose()
            }}
            className={`${itemCls} text-[var(--text-primary)] hover:bg-[var(--bg-control)]`}
          >
            <span className="flex items-center gap-2">
              <CheckSquare className="h-3.5 w-3.5 text-[var(--text-primary)]" />
              <span>{t('cdMenu.selectAllTracks')}</span>
            </span>
          </button>
          <p className="px-2.5 pb-1 pt-0.5 text-[10px] text-[var(--text-tertiary)]">
            {t('cdMenu.marqueeHint')}
          </p>
        </div>
      ) : (
        <div className="space-y-0.5">
          <div className="flex items-center justify-between px-2.5 py-1.5 border-b border-[var(--border-hairline)] mb-1">
            <span className="text-[11px] font-semibold tabular-nums text-[var(--text-primary)]">
              {selectedCount} {selectedCount === 1 ? t('cdMenu.selectedOne') : t('cdMenu.selectedMany')}
            </span>
            {isFiltered && (
              <span className="text-[10px] font-medium text-[var(--text-tertiary)]">
                {t('cdMenu.filterActive')}
              </span>
            )}
          </div>

          <button
            type="button"
            onClick={() => {
              onClose()
              onCreateFolder()
            }}
            className={`${itemCls} font-medium text-[var(--text-primary)] hover:bg-[var(--bg-control)]`}
          >
            <span className="flex items-center gap-2">
              <FolderPlus className="h-3.5 w-3.5 text-[var(--text-primary)]" />
              <span>{t('cdMenu.createNewFolder')}</span>
            </span>
          </button>

          {availableTargetFolders.length > 0 && (
            <div>
              <button
                type="button"
                onClick={() => setShowFolderPicker((v) => !v)}
                className={`${itemCls} text-[var(--text-primary)] hover:bg-[var(--bg-control)]`}
              >
                <span className="flex items-center gap-2">
                  <FolderInput className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
                  <span>{t('cdMenu.moveToFolder')}</span>
                </span>
                <ChevronRight
                  className={`h-3.5 w-3.5 text-[var(--text-tertiary)] transition-transform ${
                    showFolderPicker ? 'rotate-90' : ''
                  }`}
                />
              </button>
              {showFolderPicker && (
                <div className="ml-3 mr-1 my-1 max-h-36 overflow-y-auto squircle-sm border border-[var(--border-hairline)] bg-[var(--bg-surface-muted)] p-1 space-y-0.5">
                  {availableTargetFolders.map((folderName) => (
                    <button
                      key={folderName}
                      type="button"
                      onClick={() => {
                        onClose()
                        onAssignFolder(folderName)
                      }}
                      className="flex w-full items-center gap-2 squircle-xs px-2 py-1 text-left text-[11px] text-[var(--text-primary)] hover:bg-[var(--bg-control)] transition-colors"
                    >
                      <Folder className="h-3 w-3 shrink-0 text-[var(--text-secondary)]" />
                      <span className="truncate">{folderName}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {hasFolderInSelection && (
            <button
              type="button"
              onClick={() => {
                onClose()
                onRemoveFromFolder()
              }}
              className={`${itemCls} text-[var(--text-primary)] hover:bg-[var(--bg-control)]`}
            >
              <span className="flex items-center gap-2">
                <FolderMinus className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
                <span>{t('cdMenu.removeFromFolder')}</span>
              </span>
            </button>
          )}

          <div className="my-1 border-t border-[var(--border-hairline)]" />

          <button
            type="button"
            disabled={isFiltered || !canMoveUp}
            onClick={() => {
              onClose()
              onMoveBlock('up')
            }}
            className={`${itemCls} text-[var(--text-primary)] hover:bg-[var(--bg-control)]`}
            title={isFiltered ? t('cdMenu.clearSearchToMove') : undefined}
          >
            <span className="flex items-center gap-2">
              <ArrowUp className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
              <span>{t('cdMenu.moveBlockUp')}</span>
            </span>
          </button>

          <button
            type="button"
            disabled={isFiltered || !canMoveDown}
            onClick={() => {
              onClose()
              onMoveBlock('down')
            }}
            className={`${itemCls} text-[var(--text-primary)] hover:bg-[var(--bg-control)]`}
            title={isFiltered ? t('cdMenu.clearSearchToMove') : undefined}
          >
            <span className="flex items-center gap-2">
              <ArrowDown className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
              <span>{t('cdMenu.moveBlockDown')}</span>
            </span>
          </button>

          <button
            type="button"
            disabled={isFiltered || !canMoveTop}
            onClick={() => {
              onClose()
              onMoveBlock('top')
            }}
            className={`${itemCls} text-[var(--text-primary)] hover:bg-[var(--bg-control)]`}
            title={isFiltered ? t('cdMenu.clearSearchToMove') : undefined}
          >
            <span className="flex items-center gap-2">
              <ArrowUpToLine className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
              <span>{t('cdMenu.moveToTop')}</span>
            </span>
          </button>

          <button
            type="button"
            disabled={isFiltered || !canMoveBottom}
            onClick={() => {
              onClose()
              onMoveBlock('bottom')
            }}
            className={`${itemCls} text-[var(--text-primary)] hover:bg-[var(--bg-control)]`}
            title={isFiltered ? t('cdMenu.clearSearchToMove') : undefined}
          >
            <span className="flex items-center gap-2">
              <ArrowDownToLine className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
              <span>{t('cdMenu.moveToBottom')}</span>
            </span>
          </button>

          <div className="my-1 border-t border-[var(--border-hairline)]" />

          <button
            type="button"
            onClick={() => {
              onClose()
              onClearSelection()
            }}
            className={`${itemCls} text-[var(--text-secondary)] hover:bg-[var(--bg-control)] hover:text-[var(--text-primary)]`}
          >
            <span className="flex items-center gap-2">
              <X className="h-3.5 w-3.5" />
              <span>{t('common.deselect')}</span>
            </span>
          </button>

          <HoldToDeleteButton
            idleLabel={t('cdMenu.deleteSelected', { count: selectedCount })}
            holdingLabel={t('common.hold')}
            durationMs={2000}
            onConfirm={() => {
              onClose()
              onDeleteSelected()
            }}
            className="w-full squircle-sm text-[var(--sem-error-fg)] hover:bg-[var(--sem-error-bg)]"
            innerClassName="px-2.5 py-1.5 text-left text-xs font-medium justify-start"
          />
        </div>
      )}
    </div>
  )
}
