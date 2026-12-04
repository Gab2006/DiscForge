import type { CdTrack, DownloadJob, SongCandidate } from '../types'

const NOISE_PARENS_RE =
  /\s*[\(\[]\s*(?:(?:feat\.?|ft\.?|featuring|with)\s+[^\)\]]+|official\s*(?:music\s*)?(?:video|audio|lyric\s*video|visualizer)|lyrics?|lyric\s*video|audio(?:\s+ufficiale)?|video\s+ufficiale|visualizer|testo|con\s+testo|hd|4k|hq|explicit|clean|radio\s*(?:edit|version)|album\s*version|single\s*version|bonus\s*track|remaster(?:ed)?(?:\s*\d{4})?|\d{4}\s+remaster(?:ed)?)\s*[\)\]]/gi

const TRAILING_FEAT_RE = /\s+(?:feat\.?|ft\.?|featuring)\s+.+$/i
const TRAILING_NOISE_RE =
  /\s*(?:-|–|—|\|)?\s*(?:official\s*(?:music\s*)?(?:video|audio|lyric\s*video|visualizer)|lyrics?|audio\s+ufficiale|video\s+ufficiale)$/i
const FEAT_IN_TITLE_RE =
  /[\(\[]\s*(?:feat\.?|ft\.?|featuring|with)\s+([^\)\]]+)[\)\]]|\s+(?:feat\.?|ft\.?|featuring)\s+(.+)$/gi
const ARTIST_SPLIT_RE =
  /\s*(?:,(?!\s*the\b)|&|\+|;|\/|\s+(?:feat\.?|ft\.?|featuring|with|vs\.?|x)\s+)\s*/i
const TOPIC_SUFFIX_RE = /\s*-\s*topic\s*$/i
const VERSION_PENALTY_RE =
  /\b(?:remix|live|acoustic|instrumental|karaoke|cover|mashup|sped\s*up|slowed|reverb|8d|nightcore)\b/i

const PLACEHOLDER_ARTISTS = new Set([
  '',
  'artista sconosciuto',
  'unknown',
  'unknown artist',
  'various artists',
])

const ACTIVE_JOB_STATUSES = new Set([
  'queued',
  'resolving',
  'downloading',
  'converting',
  'tagging',
])

const CP1252_REVERSE: Record<number, number> = {
  0x20ac: 0x80,
  0x201a: 0x82,
  0x0192: 0x83,
  0x201e: 0x84,
  0x2026: 0x85,
  0x2020: 0x86,
  0x2021: 0x87,
  0x02c6: 0x88,
  0x2030: 0x89,
  0x0160: 0x8a,
  0x2039: 0x8b,
  0x0152: 0x8c,
  0x017d: 0x8e,
  0x2018: 0x91,
  0x2019: 0x92,
  0x201c: 0x93,
  0x201d: 0x94,
  0x2022: 0x95,
  0x2013: 0x96,
  0x2014: 0x97,
  0x02dc: 0x98,
  0x2122: 0x99,
  0x0161: 0x9a,
  0x203a: 0x9b,
  0x0153: 0x9c,
  0x017e: 0x9e,
  0x0178: 0x9f,
}

export interface SongLike {
  id?: string
  title?: string
  artist?: string
  raw_title?: string
  channel?: string
  source?: string
  filepath?: string
  filename?: string
  youtube_url?: string
  youtube_id?: string
  metadata?: {
    title?: string
    artist?: string
  }
}

export type DuplicateKind = 'in_playlist' | 'in_queue' | 'in_list'

export interface DuplicateMatch {
  kind: DuplicateKind
  label: string
  detail: string
  matchedId: string
  matchedTitle: string
  matchedArtist: string
  matchedTrackNumber?: number
}

const MAX_TEXT_CACHE = 2500
const _mojibakeCache = new Map<string, string>()
const _normTextCache = new Map<string, string>()
const _normTitleCache = new Map<string, string>()
const _searchIndexCache = new WeakMap<
  object,
  { fingerprint: string; rawHaystack: string; normHaystack: string }
>()

function setBounded<K, V>(map: Map<K, V>, key: K, val: V): V {
  if (map.size >= MAX_TEXT_CACHE) {
    map.clear()
  }
  map.set(key, val)
  return val
}

export function repairMojibake(text: string): string {
  if (!text) return ''
  // Quick check to skip clean ASCII strings
  if (!/[\u0080-\u024f\u2013-\u2122]/.test(text)) return text
  const cached = _mojibakeCache.get(text)
  if (cached !== undefined) return cached
  try {
    const bytes = new Uint8Array(text.length)
    for (let i = 0; i < text.length; i++) {
      const code = text.charCodeAt(i)
      if (code <= 0xff) {
        bytes[i] = code
      } else if (CP1252_REVERSE[code] !== undefined) {
        bytes[i] = CP1252_REVERSE[code]
      } else {
        return setBounded(_mojibakeCache, text, text)
      }
    }
    const decoded = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    return setBounded(_mojibakeCache, text, decoded || text)
  } catch {
    return setBounded(_mojibakeCache, text, text)
  }
}

export function normalizeText(text: string): string {
  const raw = text || ''
  if (!raw) return ''
  const cached = _normTextCache.get(raw)
  if (cached !== undefined) return cached
  const fixed = repairMojibake(raw)
  const out = fixed
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\$/g, 's')
    .replace(/['’`]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return setBounded(_normTextCache, raw, out)
}

export function matchesTrackSearch(
  query: string,
  fields: Array<string | number | undefined | null>,
  cacheKeyObj?: object
): boolean {
  const rawQuery = query.trim().toLowerCase()
  if (!rawQuery) return true

  let rawHaystack: string
  let normHaystack: string

  if (cacheKeyObj) {
    const fingerprint = fields.map((f) => String(f ?? '')).join('\u0000')
    const cached = _searchIndexCache.get(cacheKeyObj)
    if (cached && cached.fingerprint === fingerprint) {
      rawHaystack = cached.rawHaystack
      normHaystack = cached.normHaystack
    } else {
      rawHaystack = fields.map((f) => repairMojibake(String(f ?? '')).toLowerCase()).join(' ')
      normHaystack = fields.map((f) => normalizeText(String(f ?? ''))).join(' ')
      _searchIndexCache.set(cacheKeyObj, { fingerprint, rawHaystack, normHaystack })
    }
  } else {
    rawHaystack = fields.map((f) => repairMojibake(String(f ?? '')).toLowerCase()).join(' ')
    normHaystack = fields.map((f) => normalizeText(String(f ?? ''))).join(' ')
  }

  const normQuery = normalizeText(rawQuery)
  if (normQuery) {
    const tokens = normQuery.split(' ').filter(Boolean)
    return tokens.every((tok) => normHaystack.includes(tok) || rawHaystack.includes(tok))
  }

  return rawHaystack.includes(rawQuery)
}

export function normalizeTitle(title: string): string {
  const raw = title || ''
  if (!raw) return ''
  const cached = _normTitleCache.get(raw)
  if (cached !== undefined) return cached
  let t = repairMojibake(raw).trim()
  while (true) {
    const prev = t
    t = t
      .replace(NOISE_PARENS_RE, '')
      .trim()
      .replace(TRAILING_NOISE_RE, '')
      .trim()
      .replace(TRAILING_FEAT_RE, '')
      .trim()
    if (t === prev) break
  }
  return setBounded(_normTitleCache, raw, normalizeText(t))
}

export function extractFeaturedArtists(title: string): string[] {
  const tokens: string[] = []
  const fixed = repairMojibake(title || '')
  FEAT_IN_TITLE_RE.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = FEAT_IN_TITLE_RE.exec(fixed)) !== null) {
    const chunk = match[1] || match[2] || ''
    for (const part of chunk.split(ARTIST_SPLIT_RE)) {
      const norm = normalizeText(part)
      if (norm && !PLACEHOLDER_ARTISTS.has(norm) && !tokens.includes(norm)) {
        tokens.push(norm)
      }
    }
  }
  return tokens
}

export function extractArtistTokens(artist: string): string[] {
  const fixed = repairMojibake(artist || '')
  const cleaned = fixed.replace(TOPIC_SUFFIX_RE, '').trim()
  const tokens: string[] = []
  for (const part of cleaned.split(ARTIST_SPLIT_RE)) {
    const norm = normalizeText(part)
    if (norm && !PLACEHOLDER_ARTISTS.has(norm) && !tokens.includes(norm)) {
      tokens.push(norm)
    }
  }
  return tokens
}

export function extractYoutubeId(item: SongLike): string {
  const direct = (item.youtube_id || '').trim()
  if (direct) return direct
  const url = (item.youtube_url || '').trim()
  if (!url) return ''
  try {
    const parsed = new URL(url)
    const host = parsed.hostname.toLowerCase()
    if (host.includes('youtu.be')) {
      return parsed.pathname.replace(/^\/+/, '').split('/')[0] || ''
    }
    if (host.includes('youtube.com')) {
      const v = parsed.searchParams.get('v')
      if (v) return v.trim()
      const parts = parsed.pathname.split('/').filter(Boolean)
      if (parts.length >= 2 && ['shorts', 'embed', 'live'].includes(parts[0])) {
        return parts[1].trim()
      }
    }
  } catch {
    // ignore malformed URL
  }
  return ''
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

interface SongFields {
  title: string
  artist: string
  rawTitle: string
  channel: string
  source: string
  filepath: string
  filepathLower: string
  ytId: string
  normTitle: string
  normArtistTitle: string
  primaryArtists: string[]
  primarySet: Set<string>
  allArtists: Set<string>
  isMessyYt: boolean
}

const _songFieldsCache = new WeakMap<object, SongFields>()

function getSongFields(item: SongLike): SongFields {
  const title = item.title || item.metadata?.title || ''
  const artist = item.artist || item.metadata?.artist || ''
  const cached = _songFieldsCache.get(item)
  if (
    cached &&
    cached.title === title &&
    cached.artist === artist &&
    cached.filepath === (item.filepath || '').trim() &&
    cached.ytId === (item.youtube_id || '').trim()
  ) {
    return cached
  }

  const normTitle = normalizeTitle(title)
  const normArtistTitle = normalizeTitle(artist)
  const primaryArtists = extractArtistTokens(artist)
  const allArtistsSet = new Set(primaryArtists)
  for (const feat of extractFeaturedArtists(title)) {
    allArtistsSet.add(feat)
  }
  const filepath = (item.filepath || '').trim()
  const rawTitle = item.raw_title || ''
  const source = item.source || ''

  const fields: SongFields = {
    title,
    artist,
    rawTitle,
    channel: item.channel || '',
    source,
    filepath,
    filepathLower: filepath.toLowerCase(),
    ytId: extractYoutubeId(item),
    normTitle,
    normArtistTitle,
    primaryArtists,
    primarySet: new Set(primaryArtists),
    allArtists: allArtistsSet,
    isMessyYt: source === 'youtube' && Boolean(rawTitle) && !/\s[-–—|]\s/.test(rawTitle),
  }
  _songFieldsCache.set(item, fields)
  return fields
}

function artistsMatch(fa: SongFields, fb: SongFields): boolean {
  const pa = fa.primaryArtists
  const pb = fb.primaryArtists
  const aa = fa.allArtists
  const ab = fb.allArtists

  if (pa.length > 0 && pb.length > 0) {
    return pa.some((t) => ab.has(t)) || pb.some((t) => aa.has(t))
  }

  if (pa.length === 0 && pb.length === 0) {
    return true
  }

  const nonEmpty = pa.length === 0 ? fb : fa
  const empty = pa.length === 0 ? fa : fb
  const haystack = normalizeText(`${empty.rawTitle} ${empty.channel} ${empty.title}`)
  if (!haystack) return false
  return nonEmpty.primaryArtists.some(
    (tok) => tok.length >= 2 && new RegExp(`\\b${escapeRegExp(tok)}\\b`).test(haystack)
  )
}

function areSongFieldsDuplicate(fa: SongFields, fb: SongFields): boolean {
  if (fa.filepathLower && fb.filepathLower && fa.filepathLower === fb.filepathLower) {
    return true
  }

  if (fa.ytId && fb.ytId && fa.ytId === fb.ytId) {
    return true
  }

  const ta = fa.normTitle
  const tb = fb.normTitle
  if (ta && tb && ta === tb && artistsMatch(fa, fb)) {
    return true
  }

  if (ta && tb) {
    const normArtA = fa.normArtistTitle
    const normArtB = fb.normArtistTitle
    if (fa.source === 'youtube' && normArtA && ta === normArtB && normArtA === tb) {
      return true
    }
    if (fb.source === 'youtube' && normArtB && tb === normArtA && normArtB === ta) {
      return true
    }
  }

  for (const [yt, ref] of [
    [fa, fb],
    [fb, fa],
  ] as const) {
    if (
      yt.isMessyYt &&
      ref.normTitle &&
      ref.primaryArtists.length > 0
    ) {
      const rawNorm = normalizeTitle(yt.rawTitle)
      if (VERSION_PENALTY_RE.test(rawNorm) && !VERSION_PENALTY_RE.test(ref.normTitle)) {
        continue
      }
      let remainder = rawNorm
      let matchedArtist = false
      const artistHay = normalizeText(`${yt.rawTitle} ${yt.channel}`)
      for (const tok of ref.primaryArtists) {
        if (tok.length >= 2 && new RegExp(`\\b${escapeRegExp(tok)}\\b`).test(artistHay)) {
          matchedArtist = true
          remainder = remainder.replace(new RegExp(`\\b${escapeRegExp(tok)}\\b`, 'g'), ' ')
        }
      }
      remainder = remainder.replace(/\s+/g, ' ').trim()
      if (matchedArtist && (remainder === ref.normTitle || rawNorm === ref.normTitle)) {
        return true
      }
    }
  }

  return false
}

export function areSongsDuplicate(a: SongLike, b: SongLike): boolean {
  return areSongFieldsDuplicate(getSongFields(a), getSongFields(b))
}

export class SongDuplicateIndex<T extends SongLike> {
  private entries: Array<{ item: T; fields: SongFields; order: number }> = []
  private byFilepath = new Map<string, number[]>()
  private byYtId = new Map<string, number[]>()
  private byNormTitle = new Map<string, number[]>()
  private byRevTitle = new Map<string, number[]>()
  private messyYt: number[] = []

  constructor(items?: T[], getOrder?: (item: T, idx: number) => number) {
    if (items) {
      items.forEach((item, idx) => this.add(item, getOrder ? getOrder(item, idx) : idx + 1))
    }
  }

  private pushBucket(map: Map<string, number[]>, key: string, idx: number) {
    const arr = map.get(key)
    if (arr) {
      arr.push(idx)
    } else {
      map.set(key, [idx])
    }
  }

  add(item: T, order = this.entries.length + 1): void {
    const fields = getSongFields(item)
    const idx = this.entries.length
    this.entries.push({ item, fields, order })

    if (fields.filepathLower) this.pushBucket(this.byFilepath, fields.filepathLower, idx)
    if (fields.ytId) this.pushBucket(this.byYtId, fields.ytId, idx)
    if (fields.normTitle) this.pushBucket(this.byNormTitle, fields.normTitle, idx)
    if (fields.normArtistTitle && fields.normTitle) {
      this.pushBucket(this.byRevTitle, `${fields.normArtistTitle}::${fields.normTitle}`, idx)
    }
    if (fields.isMessyYt) this.messyYt.push(idx)
  }

  findMatch(candidate: SongLike): { item: T; order: number } | null {
    const fa = getSongFields(candidate)
    const checked = new Set<number>()
    const buckets: number[][] = []

    if (fa.filepathLower) {
      const b = this.byFilepath.get(fa.filepathLower)
      if (b) buckets.push(b)
    }
    if (fa.ytId) {
      const b = this.byYtId.get(fa.ytId)
      if (b) buckets.push(b)
    }
    if (fa.normTitle) {
      const b = this.byNormTitle.get(fa.normTitle)
      if (b) buckets.push(b)
    }
    if (fa.normArtistTitle && fa.normTitle) {
      const b = this.byRevTitle.get(`${fa.normTitle}::${fa.normArtistTitle}`)
      if (b) buckets.push(b)
    }
    if (this.messyYt.length > 0) {
      buckets.push(this.messyYt)
    }

    let bestIdx = -1
    for (const bucket of buckets) {
      for (const idx of bucket) {
        if (checked.has(idx) || (bestIdx !== -1 && idx >= bestIdx)) continue
        checked.add(idx)
        if (areSongFieldsDuplicate(fa, this.entries[idx].fields)) {
          bestIdx = idx
        }
      }
    }

    if (fa.isMessyYt) {
      for (let idx = 0; idx < this.entries.length; idx++) {
        if (bestIdx !== -1 && idx >= bestIdx) break
        if (checked.has(idx)) continue
        if (areSongFieldsDuplicate(fa, this.entries[idx].fields)) {
          bestIdx = idx
          break
        }
      }
    }

    if (bestIdx === -1) return null
    const entry = this.entries[bestIdx]
    return { item: entry.item, order: entry.order }
  }
}

export function buildCdDuplicateChecker(cdTracks: CdTrack[]): (item: SongLike) => boolean {
  const index = new SongDuplicateIndex(cdTracks)
  return (item: SongLike) => index.findMatch(item) !== null
}

export function findPlaylistOrQueueDuplicate(
  candidate: SongLike,
  cdTracks: CdTrack[],
  jobs: DownloadJob[]
): DuplicateMatch | null {
  const fa = getSongFields(candidate)
  for (let i = 0; i < cdTracks.length; i++) {
    const tr = cdTracks[i]
    if (areSongFieldsDuplicate(fa, getSongFields(tr))) {
      return {
        kind: 'in_playlist',
        label: 'GIÀ IN PLAYLIST',
        detail: `Già in playlist (#${String(i + 1).padStart(2, '0')}): ${tr.artist ? `${tr.artist} - ` : ''}${tr.title || tr.filename}`,
        matchedId: tr.id,
        matchedTitle: tr.title || tr.filename,
        matchedArtist: tr.artist,
        matchedTrackNumber: i + 1,
      }
    }
  }

  for (const job of jobs) {
    if (!ACTIVE_JOB_STATUSES.has(job.status)) continue
    if (areSongFieldsDuplicate(fa, getSongFields(job))) {
      return {
        kind: 'in_queue',
        label: 'GIÀ IN CODA',
        detail: `Download già in corso o in coda: ${job.metadata.artist ? `${job.metadata.artist} - ` : ''}${job.metadata.title}`,
        matchedId: job.id,
        matchedTitle: job.metadata.title,
        matchedArtist: job.metadata.artist,
      }
    }
  }

  return null
}

export function analyzeSearchDuplicates(
  itunes: SongCandidate[],
  youtube: SongCandidate[],
  cdTracks: CdTrack[],
  jobs: DownloadJob[],
  checkIntraList: boolean
): Map<string, DuplicateMatch> {
  const result = new Map<string, DuplicateMatch>()
  const cdIndex = new SongDuplicateIndex(cdTracks)
  const activeJobs = jobs.filter((j) => ACTIVE_JOB_STATUSES.has(j.status))
  const queueIndex = new SongDuplicateIndex(activeJobs)

  const inspectList = (list: SongCandidate[]) => {
    const keptIndex = checkIntraList ? new SongDuplicateIndex<SongCandidate>() : null
    list.forEach((cand, idx) => {
      const cdHit = cdIndex.findMatch(cand)
      if (cdHit) {
        const tr = cdHit.item
        result.set(cand.id, {
          kind: 'in_playlist',
          label: 'GIÀ IN PLAYLIST',
          detail: `Già in playlist (#${String(cdHit.order).padStart(2, '0')}): ${tr.artist ? `${tr.artist} - ` : ''}${tr.title || tr.filename}`,
          matchedId: tr.id,
          matchedTitle: tr.title || tr.filename,
          matchedArtist: tr.artist,
          matchedTrackNumber: cdHit.order,
        })
        return
      }

      const queueHit = queueIndex.findMatch(cand)
      if (queueHit) {
        const job = queueHit.item
        result.set(cand.id, {
          kind: 'in_queue',
          label: 'GIÀ IN CODA',
          detail: `Download già in corso o in coda: ${job.metadata.artist ? `${job.metadata.artist} - ` : ''}${job.metadata.title}`,
          matchedId: job.id,
          matchedTitle: job.metadata.title,
          matchedArtist: job.metadata.artist,
        })
        return
      }

      if (keptIndex) {
        const earlier = keptIndex.findMatch(cand)
        if (earlier) {
          result.set(cand.id, {
            kind: 'in_list',
            label: 'DOPPIONE IN LISTA',
            detail: `Duplicato del brano #${earlier.order} in questa playlist: ${earlier.item.artist ? `${earlier.item.artist} - ` : ''}${earlier.item.title}`,
            matchedId: earlier.item.id,
            matchedTitle: earlier.item.title,
            matchedArtist: earlier.item.artist,
            matchedTrackNumber: earlier.order,
          })
          return
        }
        keptIndex.add(cand, idx + 1)
      }
    })
  }

  inspectList(itunes)
  inspectList(youtube)
  return result
}

export function analyzeCdProjectDuplicates(tracks: CdTrack[]): Map<string, DuplicateMatch> {
  const result = new Map<string, DuplicateMatch>()
  const keptIndex = new SongDuplicateIndex<CdTrack>()

  tracks.forEach((track, idx) => {
    const earlier = keptIndex.findMatch(track)
    if (earlier) {
      result.set(track.id, {
        kind: 'in_playlist',
        label: `DOPPIONE DI #${String(earlier.order).padStart(2, '0')}`,
        detail: `Duplicato della traccia #${String(earlier.order).padStart(2, '0')}: ${earlier.item.artist ? `${earlier.item.artist} - ` : ''}${earlier.item.title || earlier.item.filename}`,
        matchedId: earlier.item.id,
        matchedTitle: earlier.item.title || earlier.item.filename,
        matchedArtist: earlier.item.artist,
        matchedTrackNumber: earlier.order,
      })
    } else {
      keptIndex.add(track, idx + 1)
    }
  })

  return result
}

