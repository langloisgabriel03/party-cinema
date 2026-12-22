// Phone side of the games played on the garage LEDs. The ESP32 runs them (led_games.h in the
// CinemaLed repo); a phone only sends its presses and shows the state that comes back.
//
// "led-game" is shared: phones ask to join there and the ESP32 answers with the state. Presses go
// to "led-game-<slot>", which only this phone and the ESP32 are on. On one shared channel every
// press would also be delivered to every other phone, and Supabase's free plan stops at 100
// messages a second, deliveries included.
import { supabase } from '@/lib/supabaseClient'

/** One per slot, same order as GAME_COLORS in led_games.h. */
export const COLORS = ['#ff0000', '#2f6bff', '#00e000', '#ffaa00', '#ff00c8', '#00dcdc']

const JOIN_EVERY_MS = 4000
const REPORT_EVERY_MS = 5000 // the ESP32 drops a player after 20 s of silence
const TAPS_EVERY_MS = 250

// removeChannel() is async and a topic cannot be joined again before it is done.
let closing = Promise.resolve()

/**
 * Joins the game and keeps the place until leave(). `onState` gets
 * { phase, game, left, winner, players: [{ id, name, score } | null, ...], slot }, slot -1 when
 * this phone is not in.
 */
export function joinLedGame({ game, name, onState }) {
  const id = crypto.randomUUID().slice(-12)
  let shared = null
  let own = null
  let slot = -1
  let wasIn = false
  let stopped = false
  let taps = 0
  let sentTaps = 0
  let tapTimer = null
  let boost = false

  const askToJoin = () =>
    shared?.send({ type: 'broadcast', event: 'join', payload: { id, name: name.slice(0, 16), game } })
  const send = (input = {}) =>
    own?.channel.send({ type: 'broadcast', event: 'in', payload: { id, boost, ...input } })

  const openOwn = async () => {
    if (own?.slot === slot) return
    const old = own
    const mine = { slot, channel: null }
    own = null
    if (old) await supabase.removeChannel(old.channel)
    if (stopped || slot !== mine.slot || own) return
    mine.channel = supabase.channel(`led-game-${slot + 1}`)
    own = mine
    mine.channel.subscribe()
  }

  const receive = ({ payload: state }) => {
    slot = state.players.findIndex((player) => player?.id === id)
    if (slot >= 0) {
      wasIn = true
      openOwn()
    }
    onState({ ...state, slot })
    // Everybody left, or somebody picked an animation: do not start it all over on our own
    if (state.phase === 'off' && wasIn) leave()
  }

  const joining = setInterval(() => slot < 0 && askToJoin(), JOIN_EVERY_MS)
  const reporting = setInterval(() => slot >= 0 && send(), REPORT_EVERY_MS)

  closing.then(() => {
    if (stopped) return
    shared = supabase.channel('led-game').on('broadcast', { event: 'state' }, receive)
    shared.subscribe((status) => status === 'SUBSCRIBED' && slot < 0 && askToJoin())
  })

  const sendTaps = () => {
    tapTimer = null
    if (sentTaps === taps) return
    sentTaps = taps
    send({ taps })
    tapTimer = setTimeout(sendTaps, TAPS_EVERY_MS)
  }

  function leave() {
    if (stopped) return
    send({ leave: true })
    stopped = true
    clearInterval(joining)
    clearInterval(reporting)
    clearTimeout(tapTimer)
    window.removeEventListener('pagehide', leave)
    const open = [shared, own?.channel].filter(Boolean)
    closing = Promise.all(open.map((channel) => supabase.removeChannel(channel)))
  }
  window.addEventListener('pagehide', leave)

  return {
    leave,
    start: () => send({ start: true }),
    /** Counts up instead of sending "one tap", so a lost message costs nothing. */
    tap: () => {
      taps += 1
      if (!tapTimer) sendTaps()
    },
    turn: (dir) => send({ dir }),
    boost: (on) => {
      boost = on
      send()
    },
  }
}
