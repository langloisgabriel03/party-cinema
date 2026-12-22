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
  const { data, error } = await supabase.from('tv_screen').select('config').eq('id', 1).maybeSingle()
  // Any other error is a real outage: throw, so the TV keeps what it has instead of blanking.
  if (error && !MISSING_TABLE.includes(error.code)) throw error
  // Nothing published yet: the defaults, with no posters (movie nights still show).
  return normalizeConfig(data?.config)
}

export async function publishTvConfig(config) {
  const { error } = await supabase
    .from('tv_screen')
    .upsert({ id: 1, config, updated_at: new Date().toISOString() })
  if (!error) return
  // Table missing, or still locked by the earlier publish-code version of the script.
  if ([...MISSING_TABLE, '42501'].includes(error.code)) {
    throw new Error('Not set up yet: run supabase/tv_schema.sql in the Supabase SQL editor.')
  }
  throw new Error(error.message)
}
