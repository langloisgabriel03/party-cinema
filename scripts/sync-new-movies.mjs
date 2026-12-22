// Daily job (see .github/workflows/daily-movies.yml).
//
// Two jobs in one run:
//   1. KEEP-ALIVE -- every run talks to Supabase (a count query, then inserts), which is what
//      stops a free-tier project being paused for inactivity. If the project is already paused or
//      unreachable this throws, so the workflow run goes red and GitHub emails the owner.
//   2. Add the newest Rotten Tomatoes movies to the catalog. Finds movie links on RT's "in
//      theaters" / "at home" browse pages, skips what's already in `movies` (by RT url, then by
//      title + year) or was deliberately deleted (`deleted_movies` tombstones), scrapes the rest
//      and inserts them with the anon key -- the same trust model as the in-app "add by hand"
//      flow (movies_admin_schema.sql grants anon INSERT, no UPDATE, so existing rows are never
//      touched).
//
// The page parsing below is a plain-JS port of supabase/functions/fetch-rt-movie.ts -- keep the
// two in step if RT's markup changes.
//
// Env: SUPABASE_URL, SUPABASE_ANON_KEY. Optional: DRY_RUN=1 (scrape + log, insert nothing),
// MAX_NEW (default 20), REQUEST_DELAY_MS (default 1500), CHECK="slug another_slug" (print what is
// read from those RT pages and stop -- for when RT changes its markup; touches no database).

import { fileURLToPath } from 'node:url'
import { createClient } from '@supabase/supabase-js'

const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36'
const BROWSE_PAGES = [
  'https://www.rottentomatoes.com/browse/movies_in_theaters/sort:newest',
  'https://www.rottentomatoes.com/browse/movies_at_home/sort:newest',
]
const MAX_NEW = Number(process.env.MAX_NEW ?? 20)
const DELAY_MS = Number(process.env.REQUEST_DELAY_MS ?? 1500)
const DRY_RUN = Boolean(process.env.DRY_RUN) && process.env.DRY_RUN !== '0'

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

export async function getHtml(url) {
  const res = await fetch(url, { headers: { 'User-Agent': USER_AGENT, Accept: 'text/html' } })
  if (!res.ok) throw new Error(`${url} -> HTTP ${res.status}`)
  return res.text()
}

// ---------------------------------------------------------------------------------------------
// Parsing (port of fetch-rt-movie.ts)
// ---------------------------------------------------------------------------------------------

function findJsonScript(html, scriptId) {
  const match = html.match(new RegExp(`id="${scriptId}"[^>]*>\\s*(\\{[\\s\\S]*?\\})\\s*</script>`))
  if (!match) return null
  try {
    return JSON.parse(match[1])
  } catch {
    return null
  }
}

function findLdJson(html) {
  const match = html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)
  if (!match) return {}
  try {
    return JSON.parse(match[1])
  } catch {
    return {}
  }
}

const YEAR_ONLY = /^\d{4}$/
const DURATION_ONLY = /^(?:\d+h)?(?:\d+m)?$/i

function classifyMetadataProps(props) {
  let year = null
  let duration = null
  for (const raw of Array.isArray(props) ? props : []) {
    if (typeof raw !== 'string') continue
    const value = raw.trim()
    if (!value) continue
    if (year === null && YEAR_ONLY.test(value)) year = value
    else if (duration === null && DURATION_ONLY.test(value.replace(/\s+/g, '')) && /\d/.test(value)) {
      duration = value
    }
  }
  return { year, duration }
}

function parseDurationToMinutes(duration) {
  if (!duration) return null
  const match = duration.match(/(?:(\d+)\s*h)?\s*(?:(\d+)\s*m)?/i)
  if (!match || (!match[1] && !match[2])) return null
  return Number(match[1] ?? 0) * 60 + Number(match[2] ?? 0) || null
}

function parseBandedCount(banded) {
  if (typeof banded !== 'string') return null
  const match = banded.trim().match(/^([\d,]+)\+?\s/)
  if (!match) return null
  const n = Number(match[1].replace(/,/g, ''))
  return Number.isFinite(n) ? n : null
}

const WRAPPED_IMAGE = /^https?:\/\/resizing\.flixster\.com\/[^/]+\/\d+x\d+\/v2\/(https?:\/\/.+)$/

function sizedPosterImage(url) {
  let current = url ?? null
  while (current) {
    const match = current.match(WRAPPED_IMAGE)
    if (!match) break
    current = match[1]
  }
  return current ? `https://resizing.flixster.com/-/400x600/v2/${current}` : null
}

export function scrapeMovie(html, url) {
  const scorecard = findJsonScript(html, 'media-scorecard-json') ?? {}
  const hero = findJsonScript(html, 'media-hero-json') ?? {}
  const ld = findLdJson(html)
  const content = hero.content ?? {}
  const { year: yearStr, duration } = classifyMetadataProps(content.metadataProps)

  let year = yearStr ? Number(yearStr) : null
  if (year === null) {
    const match = (typeof ld.dateCreated === 'string' ? ld.dateCreated : '').match(/^(\d{4})/)
    year = match ? Number(match[1]) : null
  }

  const scoreOf = (key) => {
    // "87%" since late 2026; a bare "87" under `score` before that.
    const raw = scorecard[key]?.scorePercent ?? scorecard[key]?.score
    return /^\d+%?$/.test(raw ?? '') ? parseInt(raw, 10) : null
  }
  const names = (list) =>
    Array.isArray(list) ? list.map((p) => p?.name).filter(Boolean) : []
  const genres = Array.isArray(content.metadataGenres)
    ? content.metadataGenres.filter((g) => typeof g === 'string')
    : Array.isArray(ld.genre)
      ? ld.genre.filter((g) => typeof g === 'string')
      : []

  const banded = parseBandedCount(scorecard.audienceScore?.bandedRatingCount)
  return {
    title: content.title || ld.name || null,
    year,
    genres,
    director: names(ld.director),
    cast: names(ld.actor).slice(0, 8),
    runtime_minutes: parseDurationToMinutes(duration),
    poster: sizedPosterImage(ld.image || content.posterSrc),
    synopsis: typeof scorecard.description === 'string' ? scorecard.description : null,
    tomatometer: scoreOf('criticsScore'),
    audience_score: scoreOf('audienceScore'),
    critic_review_count: scorecard.criticsScore?.reviewCount ?? null,
    audience_rating_count: banded !== null ? banded : (scorecard.audienceScore?.reviewCount ?? null),
    rt_url: url,
    contentType: typeof ld['@type'] === 'string' ? ld['@type'] : null,
  }
}

// ---------------------------------------------------------------------------------------------
// Discovery + dedupe
// ---------------------------------------------------------------------------------------------

/** Distinct `/m/<slug>` movie slugs on a browse page, in page order. */
function extractMovieSlugs(html) {
  const seen = new Set()
  for (const match of html.matchAll(/href="(?:https?:\/\/www\.rottentomatoes\.com)?\/m\/([a-z0-9_]+)\/?"/gi)) {
    seen.add(match[1].toLowerCase())
  }
  return [...seen]
}

async function discoverSlugs() {
  const slugs = new Set()
  for (const page of BROWSE_PAGES) {
    try {
      const found = extractMovieSlugs(await getHtml(page))
      console.log(`${page}: ${found.length} movie links`)
      for (const slug of found) slugs.add(slug)
    } catch (error) {
      console.warn(`Skipping ${page}: ${error.message}`)
    }
    await sleep(DELAY_MS)
  }
  return [...slugs]
}

const rtUrl = (rtSlug) => `https://www.rottentomatoes.com/m/${rtSlug}`
const catalogSlug = (rtSlug) => `rt-${rtSlug.replaceAll('_', '-')}`

/** Runs a Supabase query, trying again after a pause: the free tier has slow moments. */
export async function query(build) {
  for (const wait of [3000, 10_000, null]) {
    const result = await build()
    if (!result.error || result.error.code === '23505') return result
    if (wait === null) throw result.error
    console.warn(`Database: ${result.error.message} -- trying again in ${wait / 1000}s`)
    await sleep(wait)
  }
}

/**
 * The candidates the catalog lacks. Exact matches, all in one go: `rt_url` has no index, so
 * searching for each movie separately scanned the whole table every time and timed out.
 */
async function notInCatalog(supabase, rtSlugs) {
  const { data: byUrl } = await query(() =>
    supabase.from('movies').select('rt_url').in('rt_url', rtSlugs.map(rtUrl))
  )
  const { data: bySlug } = await query(() =>
    supabase.from('movies').select('slug').in('slug', rtSlugs.map(catalogSlug))
  )
  const urls = new Set(byUrl.map((m) => m.rt_url))
  const slugs = new Set(bySlug.map((m) => m.slug))
  return rtSlugs.filter((rtSlug) => !urls.has(rtUrl(rtSlug)) && !slugs.has(catalogSlug(rtSlug)))
}

// ---------------------------------------------------------------------------------------------

async function check(rtSlugs) {
  for (const rtSlug of rtSlugs) {
    const html = await getHtml(rtUrl(rtSlug))
    const { title, year, tomatometer, audience_score, critic_review_count, audience_rating_count } = scrapeMovie(html, rtUrl(rtSlug))
    console.log('CHECK', JSON.stringify({ rtSlug, title, year, tomatometer, audience_score, critic_review_count, audience_rating_count }))
    if (tomatometer === null || audience_score === null) {
      const { criticsScore, audienceScore } = findJsonScript(html, 'media-scorecard-json') ?? {}
      console.log('  raw', JSON.stringify({ criticsScore, audienceScore }).slice(0, 1500))
    }
    await sleep(DELAY_MS)
  }
}

async function main() {
  const checking = (process.env.CHECK ?? '').split(/[\s,]+/).filter((s) => /^[a-z0-9_-]+$/i.test(s))
  if (checking.length) return check(checking)

  const { SUPABASE_URL, SUPABASE_ANON_KEY } = process.env
  if (!SUPABASE_URL || !SUPABASE_ANON_KEY) throw new Error('SUPABASE_URL / SUPABASE_ANON_KEY are not set.')
  const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY)

  // 1. Keep-alive. A paused project fails here, loudly.
  const { count } = await query(() => supabase.from('movies').select('id', { count: 'exact', head: true }))
    .catch((error) => {
      throw new Error(`Supabase ping failed (paused project?): ${error.message}`)
    })
  console.log(`Supabase reachable. Catalog has ${count} movies.`)

  // 2. Newest RT movies.
  const { data: tombstones } = await query(() => supabase.from('deleted_movies').select('slug'))
  const deleted = new Set(tombstones.map((t) => t.slug))

  const candidates = await discoverSlugs()
  if (candidates.length === 0) {
    // Not a crash (the keep-alive part worked), but worth a warning: RT's markup probably changed.
    console.warn('::warning::No movie links found on any RT browse page -- has the layout changed?')
    return
  }

  let added = 0
  const missing = (await notInCatalog(supabase, candidates)).filter((s) => !deleted.has(catalogSlug(s)))
  console.log(`${missing.length} of ${candidates.length} not in the catalog yet.`)

  for (const rtSlug of missing) {
    if (added >= MAX_NEW) break

    await sleep(DELAY_MS)
    const url = rtUrl(rtSlug)
    let movie
    try {
      movie = scrapeMovie(await getHtml(url), url)
    } catch (error) {
      console.warn(`Couldn't scrape ${url}: ${error.message}`)
      continue
    }
    if (!movie.title || !movie.year) {
      console.warn(`Skipping ${url}: no title/year found`)
      continue
    }

    // Same title + year already there under a Letterboxd-sourced slug and no/other rt_url.
    const { data: dupes } = await query(() =>
      supabase.from('movies').select('id').eq('title', movie.title).eq('year', movie.year).limit(1)
    )
    if (dupes.length > 0) continue

    const { contentType, ...fields } = movie
    const row = {
      ...fields,
      slug: catalogSlug(rtSlug),
      decade: Math.floor(movie.year / 10) * 10,
      data_sources: ['rt-daily'],
      rt_last_refreshed: new Date().toISOString(),
    }
    if (DRY_RUN) {
      console.log(`[dry run] would add: ${movie.title} (${movie.year}) tomato=${movie.tomatometer}`)
      added++
      continue
    }
    const { error } = await query(() => supabase.from('movies').insert(row))
    if (error) continue // slug raced/exists -- fine
    console.log(`Added: ${movie.title} (${movie.year}) tomato=${movie.tomatometer}`)
    added++
  }
  console.log(`Done. ${DRY_RUN ? 'Would add' : 'Added'} ${added} new movie(s).`)
}

// Only when run directly: refresh-scores.mjs imports the helpers above.
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error)
    process.exit(1)
  })
}
