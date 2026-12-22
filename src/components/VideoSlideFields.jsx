import { useState } from 'react'

import CatalogSearchPicker from '@/components/CatalogSearchPicker'
import { isPlayableVideo, movieSlideFields } from '@/data/tv'
import { fetchSynopsis } from '@/lib/movies'
import { useMovieCatalogStore } from '@/store/useMovieCatalogStore'

const NO_EXCLUDES = []

const FIELD =
  'w-full rounded border border-neutral-700 bg-ink-raised px-3 py-2 text-white outline-none focus:border-neutral-400'

function Field({ label, ...props }) {
  return (
    <label className="flex flex-col gap-1 text-sm text-neutral-400">
      {label}
      <input type="text" className={FIELD} {...props} />
    </label>
  )
}

/** The extra details of a video slide on /posters. The title sits in the row above. */
export default function VideoSlideFields({ slide, watchlistEntries, open, onToggle, onChange, onPreview }) {
  const text = (key) => ({ value: slide[key] ?? '', onChange: (e) => onChange({ [key]: e.target.value }) })
  const number = (key) => ({
    type: 'number',
    min: 0,
    max: 100,
    value: slide[key] ?? '',
    onChange: (e) => onChange({ [key]: e.target.value === '' ? null : Number(e.target.value) }),
  })
  const [picking, setPicking] = useState(!slide.title)

  const pick = async (movieId) => {
    const movie = useMovieCatalogStore.getState().moviesById.get(movieId)
    // The synopsis isn't part of the catalog download, so it is fetched for this one film. The
    // picker stays open until then, so nothing typed meanwhile can be overwritten.
    const synopsis = await fetchSynopsis(movieId).catch(() => null)
    onChange(movieSlideFields(movie, synopsis))
    setPicking(false)
  }

  const badLink = slide.video && !isPlayableVideo(slide.video)

  return (
    <div className="w-full">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
        <button type="button" onClick={onToggle} aria-expanded={open} className="cursor-pointer py-1 text-neutral-300 underline hover:text-white">
          {open ? 'Close details' : 'Edit details'}
        </button>
        <button
          type="button"
          onClick={() => onChange({ sound: !slide.sound })}
          aria-pressed={Boolean(slide.sound)}
          className="cursor-pointer rounded border border-neutral-700 px-3 py-1 hover:border-neutral-400"
        >
          {slide.sound ? '🔊 Sound on' : '🔇 Muted'}
        </button>
        <button
          type="button"
          onClick={onPreview}
          disabled={!isPlayableVideo(slide.video)}
          className="cursor-pointer rounded border border-neutral-700 px-3 py-1 hover:border-neutral-400 disabled:cursor-not-allowed disabled:opacity-40"
        >
          ▶ Preview
        </button>
      </div>

      {open && (
        <div className="mt-2 flex flex-col gap-3 rounded bg-ink p-3">
          {picking ? (
            <div className="flex flex-col gap-2">
              <p className="text-sm text-neutral-400">Pick a movie to fill in everything but the video link:</p>
              <CatalogSearchPicker onPick={pick} excludeIds={NO_EXCLUDES} watchlistEntries={watchlistEntries} />
            </div>
          ) : (
            <button type="button" onClick={() => setPicking(true)} className="cursor-pointer self-start rounded border border-neutral-700 px-3 py-2 text-sm hover:border-neutral-400">
              🎬 Pick from the movie list
            </button>
          )}
          <div>
            <Field label="Video link (YouTube, or a direct .mp4 link)" inputMode="url" placeholder="https://www.youtube.com/watch?v=…" value={slide.video ?? ''} onChange={(e) => onChange({ video: e.target.value.trim() })} />
            {badLink && <p className="mt-1 text-sm text-red-400">This isn’t a YouTube or .mp4 link.</p>}
            {slide.title && !slide.video && (
              <a
                href={`https://www.youtube.com/results?${new URLSearchParams({ search_query: `${slide.title} ${slide.info?.slice(0, 4) ?? ''} official trailer` })}`}
                target="_blank"
                rel="noreferrer"
                className="mt-1 inline-block text-sm text-neutral-300 underline hover:text-white"
              >
                Find the trailer on YouTube
              </a>
            )}
          </div>
          <Field label="Poster image link (optional)" inputMode="url" placeholder="https://cdn.shopify.com/…/poster.jpg" value={slide.url ?? ''} onChange={(e) => onChange({ url: e.target.value.trim() })} />
          <Field label="Heading" placeholder="Now playing" {...text('label')} />
          <Field label="Info line" placeholder="2026 · 2h 10 · Sci-Fi" {...text('info')} />
          <div className="grid grid-cols-2 gap-3">
            <Field label="🍅 Tomatometer %" {...number('tomatometer')} />
            <Field label="🍿 Popcornmeter %" {...number('audience_score')} />
          </div>
          <label className="flex flex-col gap-1 text-sm text-neutral-400">
            Details
            <textarea rows={3} className={FIELD} {...text('details')} />
          </label>
          <label className="flex flex-col gap-1 text-sm text-neutral-400">
            Video size
            <select value={slide.crop ?? 'fill'} onChange={(e) => onChange({ crop: e.target.value })} className={FIELD}>
              <option value="fill">Fill the frame (cuts the sides)</option>
              <option value="bars">Fill and hide black bars (zooms more)</option>
              <option value="whole">Whole video</option>
            </select>
          </label>
          <Field label="Start at (seconds, to skip a black opening)" type="number" min={0} step={0.1} value={slide.from ?? ''} onChange={(e) => onChange({ from: e.target.value === '' ? null : Number(e.target.value) })} />
          <Field label="Stop after (seconds, blank = whole video)" type="number" min={5} value={slide.seconds ?? ''} onChange={(e) => onChange({ seconds: Number(e.target.value) || null })} />
        </div>
      )}
    </div>
  )
}
