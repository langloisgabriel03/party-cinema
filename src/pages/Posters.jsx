import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'

import AppHeader from '@/components/AppHeader'
import TvPreviewDialog from '@/components/TvPreviewDialog'
import VideoSlideFields from '@/components/VideoSlideFields'
import { formatNightDate, todayISO } from '@/data/dates'
import { groupWatchlist, referencedMovieIds } from '@/data/plan'
import { isPlayableVideo, upcomingFilms, youtubeId } from '@/data/tv'
import { fetchTvConfig, publishReveal, publishTvConfig } from '@/lib/tvScreen'
import { useAppStore } from '@/store/useAppStore'
import { useMovieCatalogStore } from '@/store/useMovieCatalogStore'
import { usePlanStore } from '@/store/usePlanStore'

const FIELD = 'rounded border border-neutral-700 bg-ink-raised px-3 py-2 text-white outline-none focus:border-neutral-400'
const SMALL = 'cursor-pointer rounded border border-neutral-700 px-3 py-2 hover:border-neutral-400'

/** The poster itself, or YouTube's own still for a video slide without one. */
function thumbnail({ url, video }) {
  const id = youtubeId(video)
  return url || (id && `https://i.ytimg.com/vi/${id}/hqdefault.jpg`)
}

/** What the restaurant TV shows: which posters, how long, and the upcoming movie nights. */
export default function Posters() {
  const [config, setConfig] = useState(null)
  const [links, setLinks] = useState('')
  const [openId, setOpenId] = useState(null) // the video slide being edited
  const [preview, setPreview] = useState(null) // the config playing in the preview
  const [dirty, setDirty] = useState(false)
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState('')

  const profiles = useAppStore((state) => state.profiles)
  const watchlist = usePlanStore((state) => state.watchlist)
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
    const ids = referencedMovieIds(watchlist, nightMovies)
    if (ids.length) ensureMovies(ids)
  }, [watchlist, nightMovies, ensureMovies])

  // Coming back to this page: the reveal may have been started or ended from another phone.
  useEffect(() => {
    const check = () => {
      if (document.hidden) return
      fetchTvConfig().then(
        ({ reveal: current }) => setConfig((now) => now && { ...now, reveal: current }),
        () => {}
      )
    }
    document.addEventListener('visibilitychange', check)
    return () => document.removeEventListener('visibilitychange', check)
  }, [])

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

  const watchlistEntries = useMemo(
    () => groupWatchlist(watchlist, moviesById, profiles),
    [watchlist, moviesById, profiles]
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

  const addVideo = () => {
    const id = crypto.randomUUID()
    setPosters([
      ...config.posters,
      { id, kind: 'video', enabled: true, video: '', url: '', label: 'Now playing', title: '', info: '', details: '', crop: 'fill', sound: false },
    ])
    setOpenId(id)
  }

  /** Straight to the TV, unlike everything else here, and without publishing unfinished edits. */
  const reveal = async (slide) => {
    const name = slide?.title || 'this poster'
    if (slide && !window.confirm(`Show only “${name}” on the TV now, until you end the reveal?`)) return
    setBusy(true)
    setStatus(slide ? 'Starting the reveal…' : 'Ending the reveal…')
    try {
      await publishReveal(slide)
      setConfig((current) => ({ ...current, reveal: slide }))
      setStatus(slide ? '' : `The slideshow is back in a few seconds.${dirty ? ' You still have unpublished changes.' : ''}`)
    } catch (error) {
      setStatus(error.message)
    }
    setBusy(false)
  }

  const revealButton = (slide) => (
    <button
      type="button"
      onClick={() => reveal(slide)}
      disabled={busy || (slide.kind === 'video' && !isPlayableVideo(slide.video))}
      className="cursor-pointer rounded border border-neutral-700 px-3 py-1 text-sm hover:border-neutral-400 disabled:cursor-not-allowed disabled:opacity-40"
    >
      ⭐ Reveal
    </button>
  )

  const publish = async () => {
    const broken = config.posters.find((p) => p.kind === 'video' && p.enabled && !isPlayableVideo(p.video))
    if (broken) {
      setOpenId(broken.id)
      return setStatus(`“${broken.title || 'Video slide'}” needs a YouTube link or a direct .mp4 link.`)
    }
    setBusy(true)
    setStatus('Publishing…')
    try {
      // The reveal may have been started or ended from another phone since this page opened.
      const { reveal: current } = await fetchTvConfig()
      await publishTvConfig({ ...config, reveal: current })
      setConfig((now) => ({ ...now, reveal: current }))
      setDirty(false)
      setStatus(current ? 'Published ✔ It shows once you end the reveal.' : 'Published ✔ The TV updates in a few seconds.')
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
              <div className="flex gap-2">
                <button type="button" onClick={add} className={SMALL}>Add</button>
                <button type="button" onClick={addVideo} className={SMALL}>+ Video slide</button>
              </div>

              <ul className="mt-3 divide-y divide-neutral-800">
                {config.posters.map((poster, i) => (
                  <li key={poster.id ?? `${i}-${poster.url}`} className="flex flex-wrap items-center gap-2 py-2">
                    <input
                      type="checkbox"
                      aria-label="Show on TV"
                      className="size-6 shrink-0 accent-brand"
                      checked={Boolean(poster.enabled)}
                      onChange={(e) => updatePoster(i, { enabled: e.target.checked })}
                    />
                    {thumbnail(poster) ? (
                      <img src={thumbnail(poster)} alt="" className="aspect-2/3 w-12 shrink-0 rounded bg-black object-cover" />
                    ) : (
                      <div className="flex aspect-2/3 w-12 shrink-0 items-center justify-center rounded bg-black">🎬</div>
                    )}
                    <input
                      type="text"
                      aria-label="Title"
                      placeholder={poster.kind === 'video' ? 'Title' : undefined}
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
                    {poster.kind === 'video' ? (
                      <VideoSlideFields
                        slide={poster}
                        watchlistEntries={watchlistEntries}
                        open={openId === poster.id}
                        onToggle={() => setOpenId(openId === poster.id ? null : poster.id)}
                        onChange={(patch) => updatePoster(i, patch)}
                        onPreview={() =>
                          setPreview({
                            settings: { ...config.settings, showNights: false },
                            posters: [{ ...poster, enabled: true }],
                          })
                        }
                      >
                        {revealButton(poster)}
                      </VideoSlideFields>
                    ) : (
                      <div className="flex w-full flex-wrap items-center gap-x-4 gap-y-2">
                        <label className="flex items-center gap-2 text-sm text-neutral-400">
                          Show for
                          <input
                            type="number"
                            min={3}
                            max={600}
                            placeholder={config.settings.seconds}
                            value={poster.seconds ?? ''}
                            onChange={(e) => updatePoster(i, { seconds: Number(e.target.value) || null })}
                            className="w-16 rounded border border-neutral-700 bg-ink-raised px-2 py-1 text-white outline-none placeholder:text-neutral-500 focus:border-neutral-400"
                          />
                          seconds
                        </label>
                        {revealButton(poster)}
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            </section>

            <section className="flex flex-wrap gap-4 rounded-lg bg-ink-soft p-4">
              {[['seconds', 'Default seconds per poster'], ['nightSeconds', 'Seconds per movie night']].map(([key, label]) => (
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
              {config.reveal && (
                <div className="mb-2 flex items-center gap-3 rounded-lg border border-amber-400 bg-ink-soft p-3">
                  <p className="min-w-0 flex-1 text-sm">
                    ⭐ The TV shows only <b>{config.reveal.title || 'one poster'}</b>
                  </p>
                  <button
                    type="button"
                    onClick={() => reveal(null)}
                    disabled={busy}
                    className="cursor-pointer rounded bg-amber-400 px-4 py-2.5 font-semibold text-black hover:bg-amber-300 disabled:opacity-40"
                  >
                    End reveal
                  </button>
                </div>
              )}
              <p className="min-h-5 text-sm text-amber-300">{status}</p>
              <div className="mt-1 flex gap-3">
                <button type="button" onClick={() => setPreview({ ...config, reveal: null })} className={`${SMALL} px-5`}>▶ Preview</button>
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
      {preview && <TvPreviewDialog config={preview} onClose={() => setPreview(null)} />}
    </div>
  )
}
