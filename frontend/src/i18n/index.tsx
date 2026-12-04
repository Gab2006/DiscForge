import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react'
import type { DuplicateMatch } from '../utils/duplicates'
import { de } from './locales/de'
import { en } from './locales/en'
import { es } from './locales/es'
import { fr } from './locales/fr'
import { it, type TranslationDict } from './locales/it'

export type Locale = 'it' | 'en' | 'es' | 'fr' | 'de'

export const SUPPORTED_LOCALES: readonly Locale[] = ['it', 'en', 'es', 'fr', 'de'] as const

export const LOCALE_OPTIONS: Array<{ value: Locale; label: string }> = [
  { value: 'it', label: 'Italiano' },
  { value: 'en', label: 'English' },
  { value: 'es', label: 'Español' },
  { value: 'fr', label: 'Français' },
  { value: 'de', label: 'Deutsch' },
]

export const LANGUAGE_STORAGE_KEY = 'discforge-language'

const DICTIONARIES: Record<Locale, TranslationDict> = {
  it,
  en,
  es,
  fr,
  de,
}

type DotNestedKeys<T, Prefix extends string = ''> = {
  [K in keyof T & string]: T[K] extends string
    ? `${Prefix}${K}`
    : DotNestedKeys<T[K], `${Prefix}${K}.`>
}[keyof T & string]

export type TranslationKey = DotNestedKeys<TranslationDict>

export type TranslateVars = Record<string, string | number>

export type TranslateFn = (key: TranslationKey, vars?: TranslateVars) => string

export function isSupportedLocale(value: unknown): value is Locale {
  return typeof value === 'string' && (SUPPORTED_LOCALES as readonly string[]).includes(value)
}

export function getInitialLocale(): Locale {
  try {
    const saved = localStorage.getItem(LANGUAGE_STORAGE_KEY)
    if (isSupportedLocale(saved)) {
      return saved
    }
    if (typeof navigator !== 'undefined' && typeof navigator.language === 'string') {
      const lang = navigator.language.toLowerCase().split('-')[0]
      if (isSupportedLocale(lang)) {
        return lang
      }
    }
  } catch {
    // ignore storage / navigator errors
  }
  return 'en'
}

export function applyLocale(locale: Locale, persist = true): void {
  if (typeof document !== 'undefined') {
    document.documentElement.lang = locale
  }
  if (persist) {
    try {
      localStorage.setItem(LANGUAGE_STORAGE_KEY, locale)
    } catch {
      // ignore storage failures
    }
  }
}

function resolveKey(dict: TranslationDict, key: string): string | undefined {
  const parts = key.split('.')
  let current: unknown = dict
  for (const part of parts) {
    if (current && typeof current === 'object' && part in current) {
      current = (current as Record<string, unknown>)[part]
    } else {
      return undefined
    }
  }
  return typeof current === 'string' ? current : undefined
}

function interpolate(template: string, vars?: TranslateVars): string {
  if (!vars) return template
  return template.replace(/\{\{(\w+)\}\}/g, (_, k: string) => {
    const val = vars[k]
    return val !== undefined ? String(val) : `{{${k}}}`
  })
}

export function createTranslator(locale: Locale): TranslateFn {
  const primary = DICTIONARIES[locale] ?? it
  return (key: TranslationKey, vars?: TranslateVars) => {
    const raw = resolveKey(primary, key) ?? resolveKey(it, key) ?? key
    return interpolate(raw, vars)
  }
}

export function formatDuplicateMatch(
  dup: DuplicateMatch,
  t: TranslateFn,
  isCdProject = false
): { label: string; detail: string } {
  const song = `${dup.matchedArtist ? `${dup.matchedArtist} - ` : ''}${dup.matchedTitle}`
  const num = dup.matchedTrackNumber !== undefined ? String(dup.matchedTrackNumber).padStart(2, '0') : ''

  if (isCdProject) {
    return {
      label: t('duplicates.cdDupLabel', { num }),
      detail: t('duplicates.cdDupDetail', { num, song }),
    }
  }

  switch (dup.kind) {
    case 'in_playlist':
      return {
        label: t('duplicates.inPlaylistLabel'),
        detail: t('duplicates.inPlaylistDetail', { num, song }),
      }
    case 'in_queue':
      return {
        label: t('duplicates.inQueueLabel'),
        detail: t('duplicates.inQueueDetail', { song }),
      }
    case 'in_list':
      return {
        label: t('duplicates.inListLabel'),
        detail: t('duplicates.inListDetail', { num: dup.matchedTrackNumber ?? '', song }),
      }
  }
}

interface I18nContextValue {
  locale: Locale
  setLocale: (locale: Locale) => void
  resetLocale: () => void
  t: TranslateFn
}

const I18nContext = createContext<I18nContextValue | null>(null)

export function I18nProvider({ children }: { children: ReactNode }) {
  const [locale, setLocaleState] = useState<Locale>(() => getInitialLocale())

  const setLocale = useCallback((next: Locale) => {
    setLocaleState(next)
    applyLocale(next, true)
  }, [])

  const resetLocale = useCallback(() => {
    try {
      localStorage.removeItem(LANGUAGE_STORAGE_KEY)
    } catch {
      // ignore storage failures
    }
    const nextDefault: Locale = 'en'
    setLocaleState(nextDefault)
    applyLocale(nextDefault, false)
  }, [])

  useEffect(() => {
    applyLocale(locale, false)
  }, [locale])

  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === LANGUAGE_STORAGE_KEY && isSupportedLocale(e.newValue)) {
        setLocaleState(e.newValue)
        applyLocale(e.newValue, false)
      }
    }
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, [])

  const t = useMemo(() => createTranslator(locale), [locale])

  const value = useMemo(
    () => ({ locale, setLocale, resetLocale, t }),
    [locale, setLocale, resetLocale, t]
  )

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>
}

export function useI18n(): I18nContextValue {
  const ctx = useContext(I18nContext)
  if (!ctx) {
    throw new Error('useI18n must be used within an I18nProvider')
  }
  return ctx
}

