import { describe, expect, it } from 'vitest'

import {
  buildPlaylist,
  countdownLabel,
  isPlayableVideo,
  largePoster,
  monthsAhead,
  slideSeconds,
  movieSlideFields,
  normalizeConfig,
  upcomingFilms,
  youtubeId,
  tvPlaylist,
} from '@/data/tv'

const movies = [1, 2, 3, 4].map((id) => ({ id, title: `Film ${id}` }))
const profiles = [
  { id: 'n', name: 'nichon' },
  { id: 'g', name: 'gaybes' },
]
const night = (id, scheduled_for) => ({ id, scheduled_for })
const film = (night_id, movie_id) => ({ night_id, movie_id })
const run = (nights, nightMovies, rsvps = []) =>
  upcomingFilms({ nights, nightMovies, rsvps, profiles, movies }, '2026-12-21')

describe('monthsAhead', () => {
  it('crosses the year and clamps to the end of a short month', () => {
    expect(monthsAhead('2026-12-21', 2)).toBe('2027-02-21')
    expect(monthsAhead('2026-12-31', 2)).toBe('2027-02-28')
  })
})

describe('upcomingFilms', () => {
  it('keeps today through two months, soonest first', () => {
    const result = run(
      [night('far', '2027-02-22'), night('edge', '2027-02-21'), night('past', '2026-12-20'), night('today', '2026-12-21')],
      [film('far', 1), film('edge', 2), film('past', 3), film('today', 4)]
    )
    expect(result.map((f) => f.movie.id)).toEqual([4, 2])
  })

  it('stops at three films and skips nights with none', () => {
    const result = run(
      [night('empty', '2026-12-22'), night('a', '2026-12-23'), night('b', '2026-12-30')],
      [film('a', 1), film('a', 2), film('b', 3), film('b', 4)]
    )
    expect(result.map((f) => f.movie.id)).toEqual([1, 2, 3])
  })

  it('lists only the people who said yes', () => {
    const [first] = run(
      [night('a', '2026-12-23')],
      [film('a', 1)],
      [
        { night_id: 'a', profile_id: 'n', going: true },
        { night_id: 'a', profile_id: 'g', going: false },
      ]
    )
    expect(first.going.map((p) => p.name)).toEqual(['nichon'])
  })
})

describe('buildPlaylist', () => {
  const poster = (url, enabled = true) => ({ url, enabled })

  it('alternates nights and ticked posters', () => {
    const list = buildPlaylist([{ id: 1 }], [poster('a'), poster('off', false), poster('b')])
    expect(list.map((s) => s.poster?.url ?? 'night')).toEqual(['night', 'a', 'night', 'b'])
  })

  it('works with only one kind', () => {
    expect(buildPlaylist([], [poster('a')])).toHaveLength(1)
    expect(buildPlaylist([{ id: 1 }], [])).toHaveLength(1)
  })
})

describe('tvPlaylist', () => {
  const config = { settings: { showNights: true }, posters: [{ url: 'a', enabled: true }, { url: 'b', enabled: false }] }

  it('plays only the revealed slide, even one that is switched off in the list', () => {
    const playlist = tvPlaylist({ ...config, reveal: { url: 'b', enabled: false } }, [{ movie: {} }])
    expect(playlist).toEqual([{ type: 'poster', poster: { url: 'b', enabled: true } }])
  })

  it('goes back to the slideshow, and copes with a config saved before reveals existed', () => {
    expect(tvPlaylist(config, []).map((s) => s.poster.url)).toEqual(['a'])
    expect(tvPlaylist({ ...config, settings: { showNights: false } }, [{ movie: {} }])).toHaveLength(1)
    expect(normalizeConfig({ posters: [] }).reveal).toBeNull()
  })
})

describe('labels and images', () => {
  it('counts down in days', () => {
    expect(countdownLabel('2026-12-21', '2026-12-21')).toBe('Tonight')
    expect(countdownLabel('2027-01-01', '2026-12-21')).toBe('In 11 days')
  })

  it('asks the image host for a larger poster', () => {
    expect(largePoster('https://resizing.flixster.com/-/400x600/v2/https://x/y.jpg')).toContain('/1000x1500/v2/')
    expect(largePoster('https://example.com/p.jpg')).toBe('https://example.com/p.jpg')
  })
})

describe('video slides', () => {
  it('reads every common YouTube link', () => {
    for (const link of [
      'https://www.youtube.com/watch?v=abcdefghijk&t=10s',
      'https://youtu.be/abcdefghijk?si=x',
      'https://m.youtube.com/shorts/abcdefghijk',
      'https://www.youtube.com/embed/abcdefghijk',
    ]) expect(youtubeId(link)).toBe('abcdefghijk')
    expect(youtubeId('https://notyoutube.com/watch?v=abcdefghijk')).toBeNull()
    expect(youtubeId('https://www.youtube.com/results?search_query=x')).toBeNull()
  })

  it('accepts video files but not ordinary pages', () => {
    expect(isPlayableVideo('https://cdn.shopify.com/videos/c/o/v/a.mp4?v=1')).toBe(true)
    expect(isPlayableVideo('http://example.com/a.mp4')).toBe(false)
    expect(isPlayableVideo('https://example.com/trailer')).toBe(false)
  })

  it('keeps a video with no poster image and plays it as a video', () => {
    const { posters } = normalizeConfig({ posters: [{ kind: 'video', video: 'v', enabled: true }, {}] })
    expect(buildPlaylist([], posters).map((s) => s.type)).toEqual(['video'])
  })

  it('fills a slide from a catalog film, leaving gaps where the catalog has none', () => {
    expect(movieSlideFields({ title: 'A', year: 2026, runtime_minutes: 124, genres: ['Mystery', 'Drama'], poster: 'p', tomatometer: 0, audience_score: null }, 'S')).toEqual({
      title: 'A', url: 'p', info: '2026 · 2h 04 · Mystery', details: 'S', tomatometer: 0, audience_score: null,
    })
  })

  it('uses a poster’s own seconds, or the default when unset', () => {
    const settings = { seconds: 10, nightSeconds: 15 }
    expect(slideSeconds({ type: 'poster', poster: { seconds: 25 } }, settings)).toBe(25)
    expect(slideSeconds({ type: 'poster', poster: { seconds: null } }, settings)).toBe(10)
    expect(slideSeconds({ type: 'poster', poster: {} }, settings)).toBe(10)
    expect(slideSeconds({ type: 'poster', poster: { seconds: 1 } }, settings)).toBe(3)
    expect(slideSeconds({ type: 'night' }, settings)).toBe(15)
  })
})
