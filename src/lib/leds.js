// Talks to the garage LEDs. The ESP32 (CinemaLed repo) listens on the Realtime broadcast
// channel "leds", so changes arrive without polling. The led_state row only remembers the last
// settings for the ESP32's next boot and for the next visit to /leds.
import { supabase } from '@/lib/supabaseClient'

let channel = null
let connected = false
let onStatus = () => {}

const setConnected = (value) => {
  connected = value
  onStatus(value)
}

// A fixed topic, not createResilientChannel's unique ones: the ESP32 has to know the name.
function connect() {
  if (channel) supabase.removeChannel(channel)
  const mine = supabase.channel('leds')
  channel = mine
  mine.subscribe((status) => {
    if (mine === channel) setConnected(status === 'SUBSCRIBED')
  })
}

// A phone drops the socket while locked: rejoin as soon as the page is looked at again.
document.addEventListener('visibilitychange', () => {
  if (channel && !connected && document.visibilityState === 'visible') connect()
})

/** Joins the channel; `listener` gets true/false as the connection comes and goes. */
export function watchLeds(listener) {
  onStatus = listener
  if (!channel) connect()
  else listener(connected)
  return () => {
    onStatus = () => {}
  }
}

/** Sends only what changed, e.g. { animation: 'rainbow' }. */
export function sendLeds(patch) {
  return channel?.send({ type: 'broadcast', event: 'set', payload: patch })
}

export async function fetchLedState() {
  const { data, error } = await supabase.from('led_state').select('state').eq('id', 1).maybeSingle()
  if (error) throw error
  return data?.state ?? null
}

export async function saveLedState(state) {
  const { error } = await supabase
    .from('led_state')
    .upsert({ id: 1, state, updated_at: new Date().toISOString() })
  if (error) throw error
}
