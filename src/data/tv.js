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
    posters: (raw?.posters ?? []).filter((p) => typeof p?.url === 'string' && p.url),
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
  const images = posters.filter((p) => p.enabled).map((poster) => ({ type: 'poster', poster }))
  if (!nights.length) return images
  if (!images.length) return nights

  const playlist = []
  for (let i = 0; i < Math.max(nights.length, images.length); i++) {
    playlist.push(nights[i % nights.length], images[i % images.length])
  }
  return playlist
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
