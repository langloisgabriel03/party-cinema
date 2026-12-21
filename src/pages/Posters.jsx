import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'

import AppHeader from '@/components/AppHeader'
import { formatNightDate, todayISO } from '@/data/dates'
import { referencedMovieIds } from '@/data/plan'
import { upcomingFilms } from '@/data/tv'
import { fetchTvConfig, publishTvConfig } from '@/lib/tvScreen'
import { useAppStore } from '@/store/useAppStore'
import { useMovieCatalogStore } from '@/store/useMovieCatalogStore'
import { usePlanStore } from '@/store/usePlanStore'

const CODE_KEY = 'party-cinema-tv-code'
const FIELD = 'rounded border border-neutral-700 bg-ink-raised px-3 py-2 text-white outline-none focus:border-neutral-400'
const SMALL = 'cursor-pointer rounded border border-neutral-700 px-3 py-2 hover:border-neutral-400'

/** What the restaurant TV shows: which posters, how long, and the upcoming movie nights. */
export default function Posters() {
  const [config, setConfig] = useState(null)
  const [links, setLinks] = useState('')
  const [code, setCode] = useState(() => localStorage.getItem(CODE_KEY) ?? '')
  const [dirty, setDirty] = useState(false)
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState('')

  const profiles = useAppStore((state) => state.profiles)
  const nights = usePlanStore((state) => state.nights)
  const nightMovies = usePlanStore((state) => state.nightMovies)
  const rsvps = usePlanStore((state) => state.rsvps)
  const initPlan = usePlanStore((state) => state.initPlan)
  const moviesById = useMovieCatalogStore((state) => state.moviesById)
  const ensureMovies = useMovieCatalogStore((state) => state.ensureMovies)

  useEffect(() => {
    initPlan()
    fetchTvConfig().then(setConfig, (error) => setStatus(`Could not load: ${error.message}`))
  }, [initPlan])

  useEffect(() => {
    const ids = referencedMovieIds([], nightMovies)
    if (ids.length) ensureMovies(ids)
  }, [nightMovies, ensureMovies])

  // Leaving with unpublished changes would silently drop them.
  useEffect(() => {
    if (!dirty) return
    const warn = (event) => event.preventDefault()
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [dirty])

  const films = useMemo(
    () => upcomingFilms({ nights, nightMovies, rsvps, profiles, movies: [...moviesById.values()] }, todayISO()),
    [nights, nightMovies, rsvps, profiles, moviesById]
  )

  const change = (next) => {
    setConfig(next)
    setDirty(true)
    setStatus('Unpublished changes')
  }
  const setSetting = (key, value) => change({ ...config, settings: { ...config.settings, [key]: value } })
  const setPosters = (posters) => change({ ...config, posters })
  const updatePoster = (i, patch) =>
    setPosters(config.posters.map((poster, j) => (i === j ? { ...poster, ...patch } : poster)))
  const move = (i, by) => {
    const posters = [...config.posters]
    const [poster] = posters.splice(i, 1)
    posters.splice(i + by, 0, poster)
    setPosters(posters)
  }

  const add = () => {
    const added = []
    const rejected = []
    for (const link of links.split('\n').map((line) => line.trim()).filter(Boolean)) {
      if (!/^https:\/\/\S+$/i.test(link)) {
        rejected.push(link)
        continue
      }
      const file = link.split('?')[0].split('/').pop()
      added.push({ url: link, enabled: true, title: file.replace(/\.\w+$/, '').replace(/[_-]+/g, ' ') })
    }
    if (added.length) setPosters([...config.posters, ...added])
    setLinks(rejected.join('\n'))
    if (rejected.length) setStatus('Links must start with https://')
  }

  const publish = async () => {
    if (!code) return setStatus('Enter the publish code.')
    setBusy(true)
    setStatus('Publishing…')
    try {
      await publishTvConfig(code, config)
      localStorage.setItem(CODE_KEY, code)
      setDirty(false)
      setStatus('Published ✔ The TV updates within a minute.')
    } catch (error) {
      setStatus(error.message)
    }
    setBusy(false)
  }

  return (
    <div className="flex min-h-dvh flex-col bg-ink text-white">
      <AppHeader>
        <Link
          to="/dashboard"
          onClick={(event) => {
            if (dirty && !window.confirm('Leave without publishing?')) event.preventDefault()
          }}
          className="text-sm text-neutral-400 hover:text-white"
        >
          ← Dashboard
        </Link>
      </AppHeader>

      <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-4 px-4 pb-4">
        <div className="flex items-center justify-between gap-3">
          <h1 className="text-2xl font-semibold">TV posters 📺</h1>
          <a href="/tv/" target="_blank" rel="noopener" className="text-sm text-neutral-400 underline hover:text-white">
            Open the TV screen
          </a>
        </div>

        {!config ? (
          <p className="text-neutral-500">{status || 'Loading…'}</p>
        ) : (
          <>
            <section className="rounded-lg bg-ink-soft p-4">
              <label className="flex items-center gap-2 font-semibold">
                <input
                  type="checkbox"
                  className="size-5 accent-brand"
                  checked={config.settings.showNights}
                  onChange={(e) => setSetting('showNights', e.target.checked)}
                />
                Show upcoming movie nights
              </label>
              <p className="mt-1 text-sm text-neutral-500">
                Up to 3 films in the next 2 months, with who’s coming. These update by themselves.
              </p>
              <ul className="mt-2 text-sm text-neutral-300">
                {films.map((film) => (
                  <li key={`${film.nightId}-${film.movie.id}`}>
                    {formatNightDate(film.date)} — {film.movie.title} ({film.going.length} going)
                  </li>
                ))}
                {!films.length && <li className="text-neutral-500">No film booked in the next 2 months.</li>}
              </ul>
            </section>

            <section className="rounded-lg bg-ink-soft p-4">
              <h2 className="font-semibold">Posters</h2>
              <p className="mb-2 text-sm text-neutral-500">
                Upload in Shopify → Content → Files, copy the link, paste it here. One link per line.
              </p>
              <textarea
                rows={2}
                value={links}
                onChange={(e) => setLinks(e.target.value)}
                placeholder="https://cdn.shopify.com/…/poster.jpg"
                className={`${FIELD} w-full`}
              />
              <button type="button" onClick={add} className={SMALL}>Add</button>

              <ul className="mt-3 divide-y divide-neutral-800">
                {config.posters.map((poster, i) => (
                  // eslint-disable-next-line react/no-array-index-key
                  <li key={`${i}-${poster.url}`} className="flex items-center gap-2 py-2">
                    <input
                      type="checkbox"
                      aria-label="Show on TV"
                      className="size-6 shrink-0 accent-brand"
                      checked={Boolean(poster.enabled)}
                      onChange={(e) => updatePoster(i, { enabled: e.target.checked })}
                    />
                    <img src={poster.url} alt="" className="aspect-2/3 w-12 shrink-0 rounded bg-black object-cover" />
                    <input
                      type="text"
                      aria-label="Title"
                      value={poster.title ?? ''}
                      onChange={(e) => updatePoster(i, { title: e.target.value })}
                      className={`${FIELD} min-w-0 flex-1`}
                    />
                    <button type="button" aria-label="Move up" disabled={i === 0} onClick={() => move(i, -1)} className={`${SMALL} disabled:opacity-30`}>↑</button>
                    <button type="button" aria-label="Move down" disabled={i === config.posters.length - 1} onClick={() => move(i, 1)} className={`${SMALL} disabled:opacity-30`}>↓</button>
                    <button
                      type="button"
                      aria-label="Remove"
                      onClick={() => {
                        if (window.confirm(`Remove “${poster.title || 'this poster'}”?`)) {
                          setPosters(config.posters.filter((_, j) => j !== i))
                        }
                      }}
                      className={SMALL}
                    >
                      ✕
                    </button>
                  </li>
                ))}
              </ul>
            </section>

            <section className="flex flex-wrap gap-4 rounded-lg bg-ink-soft p-4">
              {[['seconds', 'Seconds per poster'], ['nightSeconds', 'Seconds per movie night']].map(([key, label]) => (
                <label key={key} className="flex flex-col gap-1 text-sm text-neutral-400">
                  {label}
                  <input
                    type="number"
                    min={3}
                    max={600}
                    value={config.settings[key]}
                    onChange={(e) => setSetting(key, Number(e.target.value))}
                    className={`${FIELD} w-40`}
                  />
                </label>
              ))}
              <label className="flex flex-col gap-1 text-sm text-neutral-400">
                Poster fit
                <select value={config.settings.fit} onChange={(e) => setSetting('fit', e.target.value)} className={FIELD}>
                  <option value="contain">Whole poster</option>
                  <option value="cover">Fill screen (crops)</option>
                </select>
              </label>
              <label className="flex flex-col gap-1 text-sm text-neutral-400">
                TV rotation
                <select value={config.settings.rotate} onChange={(e) => setSetting('rotate', Number(e.target.value))} className={FIELD}>
                  <option value={0}>Landscape</option>
                  <option value={90}>Portrait (90°)</option>
                  <option value={270}>Portrait (270°)</option>
                </select>
              </label>
            </section>

            <div className="sticky bottom-0 bg-ink py-3">
              <p className="min-h-5 text-sm text-amber-300">{status}</p>
              <div className="mt-1 flex gap-2">
                <input
                  type="password"
                  autoComplete="off"
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  placeholder="Publish code"
                  aria-label="Publish code"
                  className={`${FIELD} w-40`}
                />
                <button
                  type="button"
                  onClick={publish}
                  disabled={busy}
                  className="flex-1 cursor-pointer rounded bg-brand py-2.5 font-semibold hover:bg-brand-hover disabled:opacity-40"
                >
                  Publish to TV
                </button>
              </div>
            </div>
          </>
        )}
      </main>
    </div>
  )
}
