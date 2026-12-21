import { normalizeConfig } from '@/data/tv'
import { supabase } from '@/lib/supabaseClient'

// Where the posters lived before this page existed. Read only until the first publish from
// /posters, so the TV never goes blank during the switch.
const LEGACY_URL = 'https://langloisgabriel03.github.io/movie-poster/posters.json'

const MISSING_TABLE = ['42P01', 'PGRST205']

async function fetchLegacyConfig() {
  const response = await fetch(`${LEGACY_URL}?t=${Date.now()}`, { cache: 'no-store' })
  if (!response.ok) throw new Error(`Old poster list: ${response.status}`)
  const config = normalizeConfig(await response.json())
  // The two placeholder posters the old site shipped with are not worth carrying over.
  config.posters = config.posters.filter((p) => !p.url.startsWith('demo/')).map((p) => ({ ...p, url: new URL(p.url, LEGACY_URL).href }))
  return config
}

export async function fetchTvConfig() {
  const { data, error } = await supabase.from('tv_screen').select('config').eq('id', 1).maybeSingle()
  // Any other error is a real outage: throw, so the TV keeps what it has instead of reverting.
  if (error && !MISSING_TABLE.includes(error.code)) throw error
  return data ? normalizeConfig(data.config) : fetchLegacyConfig()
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
