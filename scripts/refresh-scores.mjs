// Daily score refresh (see .github/workflows/daily-movies.yml): re-reads the Rotten Tomatoes page
// of the movies whose scores are oldest and updates those rows. The catalog is covered in
// rotation, about (catalog size / MAX_REFRESH) days per full pass.
//
// Env: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY (anon has no UPDATE).
// Optional: DRY_RUN=1 (log, write nothing), MAX_REFRESH (default 2000), REQUEST_DELAY_MS,
// CONCURRENCY (default 1; raise it to get through the whole catalog by hand).

import { createClient } from '@supabase/supabase-js'
import { getHtml, query, scrapeMovie } from './sync-new-movies.mjs'

const MAX_REFRESH = Number(process.env.MAX_REFRESH ?? 2000)
const DELAY_MS = Number(process.env.REQUEST_DELAY_MS ?? 700)
const DRY_RUN = Boolean(process.env.DRY_RUN) && process.env.DRY_RUN !== '0'
const CONCURRENCY = Number(process.env.CONCURRENCY ?? 1)
const FIELDS = ['tomatometer', 'audience_score', 'critic_review_count', 'audience_rating_count']

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function main() {
  const { SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY } = process.env
  if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
    throw new Error('SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY are not set.')
  }
  const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)

  const movies = []
  while (movies.length < MAX_REFRESH) {
    const { data } = await query(() =>
      supabase
        .from('movies')
        .select(`id, rt_url, ${FIELDS.join(', ')}`)
        .not('rt_url', 'is', null)
        .order('rt_last_refreshed')
        .order('id')
        .range(movies.length, Math.min(movies.length + 1000, MAX_REFRESH) - 1)
    )
    movies.push(...data)
    if (data.length === 0) break
  }

  let changed = 0
  let failed = 0
  let failedInARow = 0
  let done = 0
  let next = 0
  const refresh = async (movie) => {
    await sleep(DELAY_MS)
    const update = {}
    try {
      const fresh = scrapeMovie(await getHtml(movie.rt_url), movie.rt_url)
      // A value RT no longer shows never erases a stored one.
      for (const field of FIELDS) {
        if (fresh[field] !== null && fresh[field] !== movie[field]) update[field] = fresh[field]
      }
      failedInARow = 0
    } catch (error) {
      console.warn(`${movie.rt_url}: ${error.message}`)
      failed++
      // RT blocking or down: stop before the whole batch is stamped as checked.
      if (++failedInARow >= 20) throw new Error('20 failures in a row, giving up.')
    }
    if (Object.keys(update).length) changed++
    if (DRY_RUN) {
      if (Object.keys(update).length) console.log(`[dry run] ${movie.rt_url}`, JSON.stringify(update))
      return
    }
    // Stamped even when the page failed, so a dead link doesn't stay first in line forever.
    const now = new Date().toISOString()
    await query(() =>
      supabase.from('movies').update({ ...update, rt_last_refreshed: now, synced_at: now }).eq('id', movie.id)
    )
  }
  await Promise.all(
    Array.from({ length: CONCURRENCY }, async () => {
      while (next < movies.length) {
        await refresh(movies[next++])
        if (++done % 500 === 0) console.log(`${done}/${movies.length}, ${changed} changed, ${failed} failed`)
      }
    })
  )
  console.log(`Checked ${movies.length}, ${DRY_RUN ? 'would change' : 'changed'} ${changed}, ${failed} failed.`)
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
