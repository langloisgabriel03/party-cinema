// Pure helpers for the restaurant TV screen (tv/) and the /posters page. No React, no network.

import { fromISODate, toISODate } from '@/data/dates'

export const MAX_TV_FILMS = 3
export const TV_MONTHS_AHEAD = 2

export const DEFAULT_SETTINGS = {
  seconds: 10, // per poster
  nightSeconds: 15, // per movie night
  fit: 'contain',
  rotate: 0,
  showNights: true,
}

export function normalizeConfig(raw) {
  return {
    settings: { ...DEFAULT_SETTINGS, ...(raw?.settings ?? {}) },
    posters: (raw?.posters ?? []).filter((p) => p?.url || p?.video),
    cover: { url: '', enabled: false, ...raw?.cover }, // the reveal box: one image over everything
  }
}

/** The same day `months` later, clamped to the month's end (Dec 31 + 2 -> Feb 28, not Mar 3). */
export function monthsAhead(iso, months) {
  const from = fromISODate(iso)
  const lastDay = new Date(from.getFullYear(), from.getMonth() + months + 1, 0).getDate()
  return toISODate(
    new Date(from.getFullYear(), from.getMonth() + months, Math.min(from.getDate(), lastDay))
  )
}

/**
 * The films the TV announces: soonest first, from today up to two months out, three at most.
 * A night with no film picked yet has nothing to show, so it is skipped.
 */
export function upcomingFilms({ nights, nightMovies, rsvps, profiles, movies }, today) {
  const last = monthsAhead(today, TV_MONTHS_AHEAD)
  const movieById = new Map(movies.map((m) => [m.id, m]))
  const profileById = new Map(profiles.map((p) => [p.id, p]))
  const films = []

  const soon = nights
    .filter((n) => n.scheduled_for >= today && n.scheduled_for <= last)
    .sort((a, b) => a.scheduled_for.localeCompare(b.scheduled_for))

  for (const night of soon) {
    const going = rsvps
      .filter((r) => r.night_id === night.id && r.going)
      .map((r) => profileById.get(r.profile_id))
      .filter(Boolean)
      .sort((a, b) => a.name.localeCompare(b.name))
    const attached = nightMovies
      .filter((nm) => nm.night_id === night.id)
      .sort((a, b) => String(a.created_at ?? '').localeCompare(String(b.created_at ?? '')))

    for (const { movie_id } of attached) {
      const movie = movieById.get(movie_id)
      if (!movie) continue
      films.push({ nightId: night.id, date: night.scheduled_for, movie, going })
      if (films.length === MAX_TV_FILMS) return films
    }
  }
  return films
}

/**
 * The order slides play in. With both kinds, they alternate, so a movie night is on screen every
 * other slide; the shorter list repeats until the longer one has been through once.
 */
export function buildPlaylist(films, posters) {
  const nights = films.map((film, index) => ({ type: 'night', film, index, total: films.length }))
  const images = posters.filter((p) => p.enabled).map((poster) => ({
    type: poster.kind === 'video' ? 'video' : 'poster',
    poster,
  }))
  if (!nights.length) return images
  if (!images.length) return nights

  const playlist = []
  for (let i = 0; i < Math.max(nights.length, images.length); i++) {
    playlist.push(nights[i % nights.length], images[i % images.length])
  }
  return playlist
}

/** The image hiding the whole slideshow until a reveal, or null when it is switched off. */
export function coverUrl(config) {
  return (config?.cover?.enabled && config.cover.url) || null
}

/** Everything the TV plays now: only the cover while it is on, otherwise the slideshow. */
export function tvPlaylist(config, films) {
  const url = coverUrl(config)
  if (url) return buildPlaylist([], [{ url, enabled: true }])
  return buildPlaylist(config.settings.showNights ? films : [], config.posters)
}

export function countdownLabel(iso, today) {
  const days = Math.round((fromISODate(iso) - fromISODate(today)) / 86_400_000)
  if (days <= 0) return 'Tonight'
  if (days === 1) return 'Tomorrow'
  return `In ${days} days`
}

/** A sharper rendition of a catalog poster for a big screen. Callers fall back to the original. */
export function largePoster(url) {
  return url
    .replace(/(resizing\.flixster\.com\/[^/]+\/)\d+x\d+(\/v2\/)/, '$11000x1500$2')
    .replace(/-0-\d+-0-\d+-crop/, '-0-1000-0-1500-crop')
}

/** A Shopify-hosted poster at the TV's size: a full-size one takes 60 MB of a Fire Stick's memory. */
export function tvSize(url) {
  if (!/^https:\/\/cdn\.shopify\.com\/s\/files\//.test(url)) return url
  const sized = new URL(url)
  if (!sized.searchParams.has('width')) sized.searchParams.set('width', '1440')
  return sized.href
}

/** What a video's saved first picture belongs to: another link or start needs another picture. */
export const stillKey = (poster) => `${poster.video}@${Number(poster.from) || 0} first`

/** Where a video's first picture may be: taken when it was published, or kept with this site. */
export function stillUrls(poster) {
  const urls = []
  if (poster.still?.of === stillKey(poster)) urls.push(poster.still.src)
  const file = poster.video?.match(/\/([0-9a-f]{32})\.mp4$/)?.[1]
  // The TV keeps every image it has seen: raise v when one of these files changes.
  if (file && !Number(poster.from)) urls.push(`/tv/stills/${file}.jpg?v=3`)
  return urls
}

/** The id in any of YouTube's link shapes, or null when it isn't a YouTube link. */
export function youtubeId(link) {
  let url
  try {
    url = new URL(link)
  } catch {
    return null
  }
  const host = url.hostname.replace(/^(www|m|music)\./, '')
  let id = null
  if (host === 'youtu.be') id = url.pathname.slice(1).split('/')[0]
  else if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
    id = url.searchParams.get('v') ?? url.pathname.match(/^\/(?:embed|shorts|live|v)\/([^/]+)/)?.[1]
  }
  return /^[\w-]{11}$/.test(id ?? '') ? id : null
}

/** What the TV can play: a YouTube link, or a direct https link to a video file. */
export function isPlayableVideo(link) {
  return Boolean(youtubeId(link)) || /^https:\/\/[^\s?#]+\.(mp4|m4v|webm|mov)([?#]\S*)?$/i.test(link ?? '')
}

/** A catalog film as video slide fields: everything except the trailer link, which it lacks. */
export function movieSlideFields(movie, synopsis) {
  const minutes = movie.runtime_minutes
  const runtime = minutes && (minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, '0')}`)
  return {
    title: movie.title,
    url: movie.poster ?? '',
    info: [movie.year, runtime, movie.genres?.[0]].filter(Boolean).join(' · '),
    details: synopsis ?? '',
    tomatometer: movie.tomatometer ?? null,
    audience_score: movie.audience_score ?? null,
  }
}

/** How long a slide stays up: its own seconds if set, otherwise the default for its kind. */
export function slideSeconds(slide, settings) {
  const fallback = slide.type === 'night' ? settings.nightSeconds : settings.seconds
  return Math.max(3, Number(slide.poster?.seconds) || Number(fallback) || DEFAULT_SETTINGS.seconds)
}
