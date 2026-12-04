import { useCallback, useEffect, useState } from 'react'

export type ThemeMode = 'light' | 'dark'

export const THEME_STORAGE_KEY = 'discforge-theme'

export function getInitialTheme(): ThemeMode {
  try {
    const saved = localStorage.getItem(THEME_STORAGE_KEY)
    if (saved === 'light' || saved === 'dark') {
      return saved
    }
    if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches) {
      return 'dark'
    }
    return 'light'
  } catch {
    return 'dark'
  }
}

export function applyTheme(theme: ThemeMode, persist = true): void {
  const root = document.documentElement
  root.dataset.theme = theme
  root.classList.toggle('dark', theme === 'dark')
  root.style.colorScheme = theme
  root.style.backgroundColor = theme === 'dark' ? '#141416' : '#F5F5F7'
  if (persist) {
    try {
      localStorage.setItem(THEME_STORAGE_KEY, theme)
    } catch {
      // ignore storage quota / private mode
    }
  }
}

export function useTheme() {
  const [theme, setThemeState] = useState<ThemeMode>(() => {
    const attr = typeof document !== 'undefined' ? document.documentElement.dataset.theme : undefined
    if (attr === 'light' || attr === 'dark') return attr
    return getInitialTheme()
  })

  const setTheme = useCallback((next: ThemeMode) => {
    setThemeState(next)
    applyTheme(next, true)
  }, [])

  const resetTheme = useCallback(() => {
    try {
      localStorage.removeItem(THEME_STORAGE_KEY)
    } catch {
      // ignore storage failures
    }
    const nextDefault = getInitialTheme()
    setThemeState(nextDefault)
    applyTheme(nextDefault, false)
  }, [])

  useEffect(() => {
    applyTheme(theme, false)
  }, [theme])

  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === THEME_STORAGE_KEY && (e.newValue === 'light' || e.newValue === 'dark')) {
        setThemeState(e.newValue)
        applyTheme(e.newValue, false)
      }
    }
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, [])

  return { theme, setTheme, resetTheme }
}

