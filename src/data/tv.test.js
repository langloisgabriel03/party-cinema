import { describe, expect, it } from 'vitest'

import { buildPlaylist, countdownLabel, largePoster, monthsAhead, upcomingFilms } from '@/data/tv'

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
