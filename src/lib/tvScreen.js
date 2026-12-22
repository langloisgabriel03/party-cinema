import { normalizeConfig } from '@/data/tv'
import { supabase } from '@/lib/supabaseClient'

const MISSING_TABLE = ['42P01', 'PGRST205']
const PREVIEW = 'party-cinema-tv-preview'

/** Hands an unpublished config to /tv/?preview, in a frame of this same tab only. */
export function savePreview(config) {
  sessionStorage.setItem(PREVIEW, JSON.stringify(config))
}

/** The draft being previewed, or whatever is published when there is none. */
export async function fetchPreviewConfig() {
  const draft = sessionStorage.getItem(PREVIEW)
  return draft ? normalizeConfig(JSON.parse(draft)) : fetchTvConfig()
}

export async function fetchTvConfig() {
  const { data, error } = await supabase.from('tv_screen').select('config, updated_at').eq('id', 1).maybeSingle()
  // Any other error is a real outage: throw, so the TV keeps what it has instead of blanking.
  if (error && !MISSING_TABLE.includes(error.code)) throw error
  // Nothing published yet: the defaults, with no posters (movie nights still show).
  return { ...normalizeConfig(data?.config), updatedAt: data?.updated_at }
}

/** When the TV was last published to: tiny, so the TV can ask often. */
export async function fetchTvStamp() {
  const { data, error } = await supabase.from('tv_screen').select('updated_at').eq('id', 1).maybeSingle()
  if (error) throw error
  return data?.updated_at
}

/**
 * Shows only `slide` on the TV, or the slideshow again when it is null. Changes nothing else of
 * what is published, so edits still being made on /posters stay unpublished.
 */
export async function publishReveal(slide) {
  await publishTvConfig({ ...(await fetchTvConfig()), reveal: slide })
}

export async function publishTvConfig(config) {
  const { error } = await supabase
    .from('tv_screen')
    .upsert({ id: 1, config: normalizeConfig(config), updated_at: new Date().toISOString() })
  if (!error) return
  // Table missing, or still locked by the earlier publish-code version of the script.
  if ([...MISSING_TABLE, '42501'].includes(error.code)) {
    throw new Error('Not set up yet: run supabase/tv_schema.sql in the Supabase SQL editor.')
  }
  throw new Error(error.message)
}
