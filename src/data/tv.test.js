import { describe, expect, it } from 'vitest'

import {
  buildPlaylist,
  countdownLabel,
  isPlayableVideo,
  largePoster,
  monthsAhead,
  movieSlideFields,
  normalizeConfig,
  slideSeconds,
  stillKey,
  stillUrls,
  tvPlaylist,
  tvSize,
  upcomingFilms,
  youtubeId,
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

  it('plays only the cover while it is on', () => {
    const playlist = tvPlaylist({ ...config, cover: { url: 'c', enabled: true } }, [{ movie: {} }])
    expect(playlist).toEqual([{ type: 'poster', poster: { url: 'c', enabled: true } }])
  })

  it('plays the slides when it is off, empty, or from before it existed', () => {
    for (const cover of [undefined, null, { url: 'c', enabled: false }, { url: '', enabled: true }]) {
      expect(tvPlaylist({ ...config, cover }, []).map((s) => s.poster.url)).toEqual(['a'])
    }
    expect(normalizeConfig({ posters: [] }).cover).toEqual({ url: '', enabled: false })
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

describe('pictures for the TV', () => {
  const video = 'https://cdn.shopify.com/videos/c/o/v/0123456789abcdef0123456789abcdef.mp4'

  it('asks Shopify for a poster at the TV size, and leaves other links alone', () => {
    expect(tvSize('https://cdn.shopify.com/s/files/1/2/files/a.png?v=3')).toBe('https://cdn.shopify.com/s/files/1/2/files/a.png?v=3&width=1440')
    expect(tvSize('https://cdn.shopify.com/s/files/1/2/files/a.png?width=500')).toBe('https://cdn.shopify.com/s/files/1/2/files/a.png?width=500')
    expect(tvSize('https://example.com/a.png')).toBe('https://example.com/a.png')
  })

  it("uses a video's saved first picture only for that link and start", () => {
    const still = { of: stillKey({ video }), src: 'data:image/jpeg;base64,x' }
    expect(stillUrls({ video, still })).toEqual([still.src, '/tv/stills/0123456789abcdef0123456789abcdef.jpg?v=2'])
    expect(stillUrls({ video, from: 5, still })).toEqual([])
    expect(stillUrls({ video: 'https://example.com/b.mp4', still })).toEqual([])
    expect(stillUrls({ url: 'https://example.com/a.png' })).toEqual([])
  })
})
