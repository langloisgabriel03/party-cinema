import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'

import AppHeader from '@/components/AppHeader'
import { fetchLedState, saveLedState, sendLeds, watchLeds } from '@/lib/leds'

// Names and values match the firmware (garage_led.ino in the CinemaLed repo).
// `uses` lists the color slots the firmware reads; `preview` is only the look of the button.
const bands = (...colors) =>
  `linear-gradient(90deg, ${colors.map((c, i) => `${c} ${(i * 100) / colors.length}% ${((i + 1) * 100) / colors.length}%`).join(', ')})`
const RAINBOW = 'linear-gradient(90deg, #f00, #ff0, #0f0, #0ff, #00f, #f0f, #f00)'

const MOVING = [
  { id: 'relay', label: 'Relay', uses: [1, 2, 3, 4], preview: (c) => bands(c[1], c[2], c[3], c[4], c[1], c[2]) },
  { id: 'zipper', label: 'Zipper', uses: [1, 2, 3, 4], preview: (c) => bands(c[1], c[2], c[2], c[3]) },
  { id: 'bloom', label: 'Bloom', uses: [1, 2, 3, 4], preview: (c) => bands(c[1], c[2], c[3], c[4], c[1]) },
  { id: 'dominoes', label: 'Dominoes', uses: [1, 2, 3, 4], preview: (c) => `repeating-linear-gradient(90deg, ${c[1]} 0 12px, ${c[2]} 12px 24px, ${c[3]} 24px 36px)` },
  { id: 'convoy', label: 'Convoy', uses: [1, 2, 3, 4], preview: (c) => `linear-gradient(90deg, #000, ${c[1]} 30% 48%, #000 48%, ${c[2]} 80%)` },
  { id: 'accordion', label: 'Accordion', uses: [1, 2, 3, 4], preview: (c) => `linear-gradient(90deg, ${c[1]} 0 20%, #000 20% 25%, ${c[2]} 25% 45%, #000 45% 75%, ${c[3]} 75%)` },
  { id: 'crossing', label: 'Crossing', uses: [1, 2, 3, 4], preview: (c) => `linear-gradient(90deg, #000, ${c[1]} 45%, ${c[3]} 55%, #000)` },
  { id: 'stack', label: 'Stack', uses: [1, 2, 3, 4], preview: (c) => bands('#000', '#000', c[1], c[2], c[3], c[4]) },
  { id: 'bounce', label: 'Bounce', uses: [1, 2, 3, 4], preview: (c) => bands('#000', c[1], c[2], '#000', c[3]) },
  { id: 'ripples', label: 'Ripples', uses: [1, 2, 3, 4], preview: (c) => `linear-gradient(90deg, #000, ${c[1]} 15%, #000 40% 60%, ${c[2]} 85%, #000)` },
  { id: 'flow', label: 'Flow', uses: [1, 2, 3, 4], preview: (c) => `linear-gradient(90deg, ${c[1]}, ${c[2]}, ${c[3]}, ${c[4]})` },
]
const CLASSICS = [
  { id: 'colorWipe', label: 'Color Wipe', uses: [1, 2, 3, 4], preview: (c) => bands(c[1], c[2], c[3], c[4]) },
  { id: 'twoColor', label: 'Two Color', uses: [1, 2], preview: (c) => bands(c[1], c[2]) },
  { id: 'cane', label: 'Cane', uses: [1, 2, 3, 4], preview: (c) => `repeating-linear-gradient(90deg, ${c[1]} 0 6px, ${c[2]} 6px 12px)` },
  { id: 'plain', label: 'Plain', uses: [0], preview: (c) => c[0] },
  { id: 'singlePoster', label: 'Single + Poster', uses: [0], preview: (c) => `linear-gradient(90deg, ${c[0]} 0 35%, #fff 35% 65%, ${c[0]} 65%)` },
  { id: 'rainbow', label: 'Rainbow', uses: [], preview: () => RAINBOW },
  { id: 'rainbowChase', label: 'Rainbow Chase', uses: [], preview: () => bands('#f00', '#000', '#ff0', '#000', '#0f0', '#000', '#00f', '#000') },
  { id: 'rainbowWipe', label: 'Rainbow Wipe', uses: [], preview: () => 'linear-gradient(90deg, #000, #00f, #0f0, #ff0, #f00, #000)' },
  { id: 'colorWave', label: 'Color Wave', uses: [], preview: () => 'linear-gradient(90deg, #102, #a0f, #102, #0cf, #021)' },
  { id: 'multiZone', label: 'Multi-Zone', uses: [], preview: () => bands('#f33', '#f90', '#3c6', '#39f', '#c6f') },
  { id: 'segmentEqualizer', label: 'Segment EQ', uses: [], preview: () => bands('#f00', '#f80', '#0f0', '#0ff', '#00f', '#90f') },
  { id: 'zoneWipe', label: 'Zone Wipe', uses: [], preview: () => bands('#e63737', '#1b76d1', '#d07df5', '#00ff95') },
]
const ANIMATIONS = [...MOVING, ...CLASSICS]
// Not animations: they get their own row above the grid.
const MODES = [
  ['showAllPosterLoop', '🖼️ Only Posters'],
  ['stop', '⏻ Off'],
]
const STRIP2_EFFECTS = [
  ['solid', 'Solid'],
  ['breathe', 'Breathe'],
  ['chase', 'Chase'],
  ['rainbow', 'Rainbow'],
  ['off', 'Off'],
]
const COLOR_LABELS = ['Primary', 'Color 1', 'Color 2', 'Color 3', 'Color 4']
const PRESETS = [
  '#ff0000', '#ff4000', '#ff9000', '#ffd000', '#60ff00', '#008000', '#00ff90',
  '#009696', '#0080ff', '#0000ff', '#6000ff', '#c000ff', '#ff0080', '#ffffff',
]
// Moving colors with randomColors on: the ESP32 picks them, these are only for the previews.
const RANDOM_PREVIEW = ['', '#ff0080', '#00d060', '#6000ff', '#ff9000']

const DEFAULTS = {
  animation: 'rainbowChase',
  colors: ['#0000ff', '#009696', '#008000', '#0000ff', '#ff0000'],
  brightness: 255,
  randomColors: true,
  strip2: { color: '#008000', effect: 'solid' },
}

// Dragging a color or the slider fires dozens of changes a second; Realtime allows about ten.
const SEND_EVERY_MS = 120

const card = 'flex flex-col gap-4 rounded-2xl bg-ink-soft p-4'
const pressed = (on) => (on ? 'border-white bg-ink-raised' : 'border-neutral-800 hover:border-neutral-500')

/** One tap on a preset, or the rainbow circle for any other color. */
function Palette({ value, onChange, white = true }) {
  const presets = white ? PRESETS : PRESETS.filter((color) => color !== '#ffffff')
  const custom = !presets.includes(value.toLowerCase())
  const dot = 'aspect-square w-full cursor-pointer rounded-full border-2 transition-transform active:scale-90'
  return (
    <div className="grid grid-cols-5 gap-3 sm:grid-cols-8">
      {presets.map((color) => (
        <button
          key={color}
          type="button"
          onClick={() => onChange(color)}
          aria-label={color}
          aria-pressed={value.toLowerCase() === color}
          style={{ background: color }}
          className={`${dot} ${value.toLowerCase() === color ? 'scale-110 border-white' : 'border-transparent'}`}
        />
      ))}
      <label
        className={`${dot} relative ${custom ? 'scale-110 border-white' : 'border-transparent'}`}
        style={{ background: custom ? value : `conic-gradient(red, yellow, lime, cyan, blue, magenta, red)` }}
      >
        <span className="absolute inset-0 grid place-items-center text-lg font-bold drop-shadow-[0_0_3px_black]">+</span>
        <input type="color" value={value} onChange={(e) => onChange(e.target.value)} aria-label="Custom color" className="size-full cursor-pointer opacity-0" />
      </label>
    </div>
  )
}

/** Remote control for the garage LEDs. */
export default function Leds() {
  const [state, setState] = useState(null)
  const [connected, setConnected] = useState(false)
  const [error, setError] = useState('')
  const pending = useRef({})
  const latest = useRef(null)
  const timer = useRef(null)
  const [slot, setSlot] = useState(0)

  useEffect(() => watchLeds(setConnected), [])

  useEffect(() => {
    fetchLedState()
      .then((saved) => setState({ ...DEFAULTS, ...saved }))
      .catch((e) => {
        setError(`Could not load the saved settings: ${e.message}`)
        setState(DEFAULTS)
      })
  }, [])

  // Sends what piled up since the last one, then remembers the whole state.
  const flush = () => {
    timer.current = null
    sendLeds(pending.current)
    pending.current = {}
    saveLedState(latest.current)
      .then(() => setError(''))
      .catch((e) => setError(`Could not save: ${e.message}`))
  }

  const change = (patch) => {
    const next = { ...(latest.current ?? state), ...patch }
    latest.current = next
    setState(next)
    Object.assign(pending.current, patch)
    timer.current ??= setTimeout(flush, SEND_EVERY_MS)
  }

  const now = () => latest.current ?? state
  const moving = MOVING.some((a) => a.id === state?.animation)
  const uses = moving && state.randomColors ? [] : (ANIMATIONS.find((a) => a.id === state?.animation)?.uses ?? [])
  const active = uses.includes(slot) ? slot : uses[0]
  const percent = state ? Math.round((state.brightness / 255) * 100) : 0

  return (
    <div className="flex min-h-dvh flex-col bg-ink text-white">
      <AppHeader>
        <Link to="/dashboard" className="text-sm text-neutral-400 hover:text-white">
          ← Dashboard
        </Link>
      </AppHeader>

      <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-4 px-4 pb-8">
        <div className="flex items-center justify-between gap-3">
          <h1 className="text-2xl font-semibold">Garage LED 💡</h1>
          <span className="flex items-center gap-2 text-sm text-neutral-400">
            <span className={`size-2 rounded-full ${connected ? 'bg-green-500' : 'animate-pulse bg-amber-500'}`} />
            {connected ? 'Connected' : 'Connecting…'}
          </span>
        </div>
        {error && <p className="text-sm text-red-400">{error}</p>}

        {!state ? (
          <p className="text-neutral-500">Loading…</p>
        ) : (
          <>
            <section className={card}>
              <h2 className="font-semibold">Room</h2>
              <div className="flex gap-2">
                {MODES.map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => change({ animation: id })}
                    aria-pressed={state.animation === id}
                    className={`flex-1 cursor-pointer rounded-full border-2 py-2 text-sm font-semibold transition active:scale-95 ${pressed(state.animation === id)}`}
                  >
                    {label}
                  </button>
                ))}
              </div>
              {[
                ['Moving colors', MOVING],
                ['Classics', CLASSICS],
              ].map(([title, animations]) => (
                <div key={title} className="flex flex-col gap-2">
                  <h3 className="text-sm text-neutral-400">{title}</h3>
                  <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
                    {animations.map(({ id, label, preview }) => (
                      <button
                        key={id}
                        type="button"
                        onClick={() => change({ animation: id })}
                        aria-pressed={state.animation === id}
                        className={`flex cursor-pointer flex-col gap-1.5 rounded-xl border-2 p-1.5 transition active:scale-95 ${pressed(state.animation === id)}`}
                      >
                        <span className="h-5 w-full rounded-md ring-1 ring-white/10" style={{ background: preview(animations === MOVING && state.randomColors ? RANDOM_PREVIEW : state.colors) }} />
                        <span className="text-xs font-semibold sm:text-sm">{label}</span>
                      </button>
                    ))}
                  </div>
                </div>
              ))}

              {moving && (
                <div className="flex gap-1 rounded-xl bg-ink p-1">
                  {[
                    [true, '🎲 Random colors'],
                    [false, 'My colors'],
                  ].map(([random, label]) => (
                    <button
                      key={label}
                      type="button"
                      onClick={() => change({ randomColors: random })}
                      aria-pressed={state.randomColors === random}
                      className={`flex-1 cursor-pointer rounded-lg py-2 text-sm font-semibold ${
                        state.randomColors === random ? 'bg-brand text-white' : 'text-neutral-400 hover:text-white'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              )}

              {uses.length > 0 && (
                <>
                  {uses.length > 1 && (
                    <div className="flex gap-2">
                      {uses.map((i) => (
                        <button
                          key={i}
                          type="button"
                          onClick={() => setSlot(i)}
                          aria-pressed={active === i}
                          className={`flex flex-1 cursor-pointer flex-col items-center gap-1 rounded-xl border-2 py-2 text-xs ${pressed(active === i)}`}
                        >
                          <span className="size-6 rounded-full ring-1 ring-white/20" style={{ background: state.colors[i] }} />
                          {COLOR_LABELS[i]}
                        </button>
                      ))}
                    </div>
                  )}
                  <Palette
                    value={state.colors[active]}
                    white={!moving}
                    onChange={(color) => change({ colors: now().colors.map((c, j) => (j === active ? color : c)) })}
                  />
                </>
              )}

              <label className="flex items-center gap-3 text-sm text-neutral-400">
                🔆
                <input
                  type="range"
                  min="125"
                  max="255"
                  value={state.brightness}
                  onChange={(e) => change({ brightness: Number(e.target.value) })}
                  aria-label="Brightness"
                  className="h-8 flex-1 accent-brand"
                />
                <span className="w-10 text-right tabular-nums">{percent}%</span>
              </label>
            </section>

            <section className={card}>
              <h2 className="font-semibold">Zigzag strip</h2>
              <div className="flex gap-1 rounded-xl bg-ink p-1">
                {STRIP2_EFFECTS.map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => change({ strip2: { ...now().strip2, effect: id } })}
                    aria-pressed={state.strip2.effect === id}
                    className={`flex-1 cursor-pointer rounded-lg py-2 text-sm font-semibold ${
                      state.strip2.effect === id ? 'bg-brand text-white' : 'text-neutral-400 hover:text-white'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
              {!['rainbow', 'off'].includes(state.strip2.effect) && (
                <Palette value={state.strip2.color} onChange={(color) => change({ strip2: { ...now().strip2, color } })} />
              )}
            </section>
          </>
        )}
      </main>
    </div>
  )
}
