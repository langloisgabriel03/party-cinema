import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'

import AppHeader from '@/components/AppHeader'
import { fetchLedState, saveLedState, sendLeds, watchLeds } from '@/lib/leds'

// Names and values match the firmware (garage_led.ino in the CinemaLed repo).
const ANIMATIONS = [
  ['colorWipe', 'Color Wipe'],
  ['showAllPosterLoop', 'Only Posters'],
  ['singlePoster', 'Single + Poster'],
  ['twoColor', 'Two Color'],
  ['cane', 'Cane'],
  ['multiZone', 'Multi-Zone'],
  ['colorWave', 'Color Wave'],
  ['rainbow', 'Rainbow'],
  ['rainbowChase', 'Rainbow Chase'],
  ['rainbowWipe', 'Rainbow Wipe'],
  ['segmentEqualizer', 'Segment EQ'],
  ['zoneWipe', 'Zone Wipe'],
  ['plain', 'Plain'],
  ['stop', 'Stop'],
]
const STRIP2_EFFECTS = [
  ['solid', 'Solid'],
  ['breathe', 'Breathe'],
  ['chase', 'Chase'],
  ['rainbow', 'Rainbow'],
  ['off', 'Off'],
]
const COLOR_LABELS = ['Primary', 'Color 1', 'Color 2', 'Color 3', 'Color 4']

const DEFAULTS = {
  animation: 'rainbowChase',
  colors: ['#0000ff', '#009696', '#008000', '#0000ff', '#ff0000'],
  brightness: 255,
  strip2: { color: '#008000', effect: 'solid' },
}

// Dragging a color or the slider fires dozens of changes a second; Realtime allows about ten.
const SEND_EVERY_MS = 120

function Choices({ options, value, onPick }) {
  return (
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
      {options.map(([id, label]) => (
        <button
          key={id}
          type="button"
          onClick={() => onPick(id)}
          aria-pressed={value === id}
          className={`cursor-pointer rounded border px-3 py-3 font-semibold ${
            value === id ? 'border-brand bg-brand text-white' : 'border-neutral-700 hover:border-neutral-400'
          }`}
        >
          {label}
        </button>
      ))}
    </div>
  )
}

function Swatch({ label, value, onChange }) {
  return (
    <label className="flex flex-col items-center gap-1 text-xs text-neutral-400">
      <input type="color" value={value} onChange={(e) => onChange(e.target.value)} className="size-12 cursor-pointer bg-transparent" />
      {label}
    </label>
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

  return (
    <div className="flex min-h-dvh flex-col bg-ink text-white">
      <AppHeader>
        <Link to="/dashboard" className="text-sm text-neutral-400 hover:text-white">
          ← Dashboard
        </Link>
      </AppHeader>

      <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-4 px-4 pb-8">
        <div className="flex items-center justify-between gap-3">
          <h1 className="text-2xl font-semibold">Garage LEDs 💡</h1>
          <span className="text-sm text-neutral-400">{connected ? 'Connected' : 'Connecting…'}</span>
        </div>
        {error && <p className="text-sm text-red-400">{error}</p>}

        {!state ? (
          <p className="text-neutral-500">Loading…</p>
        ) : (
          <>
            <section className="flex flex-col gap-4 rounded-lg bg-ink-soft p-4">
              <h2 className="font-semibold">Room</h2>
              <Choices options={ANIMATIONS} value={state.animation} onPick={(animation) => change({ animation })} />
              <div className="flex flex-wrap justify-between gap-3">
                {COLOR_LABELS.map((label, i) => (
                  <Swatch
                    key={label}
                    label={label}
                    value={state.colors[i]}
                    onChange={(color) => change({ colors: (latest.current ?? state).colors.map((c, j) => (i === j ? color : c)) })}
                  />
                ))}
              </div>
              <label className="flex items-center gap-3 text-sm text-neutral-400">
                Brightness
                <input
                  type="range"
                  min="125"
                  max="255"
                  value={state.brightness}
                  onChange={(e) => change({ brightness: Number(e.target.value) })}
                  className="flex-1 accent-brand"
                />
                {state.brightness}
              </label>
            </section>

            <section className="flex flex-col gap-4 rounded-lg bg-ink-soft p-4">
              <h2 className="font-semibold">Zigzag strip</h2>
              <Choices
                options={STRIP2_EFFECTS}
                value={state.strip2.effect}
                onPick={(effect) => change({ strip2: { ...(latest.current ?? state).strip2, effect } })}
              />
              <Swatch
                label="Color"
                value={state.strip2.color}
                onChange={(color) => change({ strip2: { ...(latest.current ?? state).strip2, color } })}
              />
            </section>
          </>
        )}
      </main>
    </div>
  )
}
