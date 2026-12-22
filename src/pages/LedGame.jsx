import { useEffect, useRef, useState } from 'react'
import { Link, Navigate, useParams } from 'react-router-dom'

import AppHeader from '@/components/AppHeader'
import { COLORS, joinLedGame } from '@/lib/ledGame'
import { useCurrentProfile } from '@/store/useAppStore'

const GAMES = {
  race: { title: 'LED Race 🏁', rules: 'Tap as fast as you can. First to finish 3 laps of the room wins.' },
  snake: {
    title: 'Snake Battle 🐍',
    rules:
      'Eat the white dots to grow. Head-on, the longer snake eats the other. From behind, you bite the tail. Boost is faster but costs length. Longest after 90 seconds wins.',
  },
}
// The strip runs to the left for somebody standing in the room and facing it.
const LEFT = 1
const RIGHT = -1

const pad = 'flex cursor-pointer touch-none select-none items-center justify-center rounded-3xl font-black text-white active:brightness-150'

const buzz = () => navigator.vibrate?.(12)

function Players({ state, unit }) {
  return (
    <ul className="flex flex-col gap-2">
      {state.players.map(
        (player, i) =>
          player && (
            <li key={player.id} className="flex items-center gap-3">
              <span className="size-4 shrink-0 rounded-full" style={{ background: COLORS[i] }} />
              <span className={`min-w-0 flex-1 truncate ${i === state.slot ? 'font-bold' : ''}`}>
                {player.name}
                {i === state.slot && ' (you)'}
              </span>
              {unit !== undefined && (
                <span className="tabular-nums text-neutral-300">
                  {player.score}
                  {unit}
                </span>
              )}
            </li>
          )
      )}
    </ul>
  )
}

/** Controller for a game played on the garage LEDs. */
export default function LedGame() {
  const { game: picked } = useParams()
  const profile = useCurrentProfile()
  const name = profile?.name ?? 'Player'
  const controls = useRef(null)
  const [round, setRound] = useState(0) // bumped by "Play again", which joins from scratch
  const [state, setState] = useState(null)
  const [silent, setSilent] = useState(false)
  const [endsAt, setEndsAt] = useState(0)
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    if (!GAMES[picked]) return
    let lastState = Date.now()
    const joined = joinLedGame({
      game: picked,
      name,
      onState: (next) => {
        lastState = Date.now()
        setSilent(false)
        setState(next)
        setEndsAt(lastState + next.left * 1000)
        setNow(lastState)
      },
    })
    controls.current = joined
    const clock = setInterval(() => {
      setNow(Date.now())
      setSilent(Date.now() - lastState > 9000)
    }, 250)
    return () => {
      clearInterval(clock)
      joined.leave()
      setState(null)
    }
  }, [picked, name, round])

  if (!GAMES[picked]) return <Navigate to="/games" replace />

  const game = GAMES[state?.game ?? picked]
  const inGame = state?.slot >= 0
  const color = COLORS[state?.slot]
  const seconds = Math.max(0, Math.ceil((endsAt - now) / 1000))
  const press = (action) => (event) => {
    event.preventDefault()
    buzz()
    action()
  }

  let body
  if (silent || !state) {
    body = (
      <p className="py-10 text-center text-neutral-400">
        {silent ? 'The garage lights are not answering. Are they on?' : 'Joining…'}
      </p>
    )
  } else if (state.phase === 'off') {
    body = (
      <div className="flex flex-col items-center gap-4 py-10">
        <p className="text-neutral-400">The game was stopped.</p>
        <button type="button" onClick={() => setRound((r) => r + 1)} className="cursor-pointer rounded-xl bg-brand px-6 py-3 font-semibold">
          Play again
        </button>
      </div>
    )
  } else if (!inGame) {
    body = (
      <div className="flex flex-col gap-4">
        <p className="text-neutral-400">
          {state.players.every(Boolean)
            ? 'The game is full.'
            : 'A round is running. You are in as soon as it ends.'}
        </p>
        <Players state={state} unit={state.game === 'race' ? '%' : ''} />
      </div>
    )
  } else if (state.phase === 'lobby') {
    body = (
      <>
        <p className="text-sm text-neutral-400">{game.rules}</p>
        <Players state={state} />
        <button
          type="button"
          onClick={() => controls.current.start()}
          className="cursor-pointer rounded-2xl py-5 text-2xl font-black text-white"
          style={{ background: color }}
        >
          START
        </button>
        <p className="text-center text-sm text-neutral-500">Your color is on the wall. Anyone can press start.</p>
      </>
    )
  } else if (state.phase === 'countdown') {
    body = <p className="grid flex-1 place-items-center text-[10rem] font-black tabular-nums">{seconds || 'GO'}</p>
  } else if (state.phase === 'over') {
    const winner = state.players[state.winner]
    body = (
      <>
        <p className="py-6 text-center text-3xl font-black" style={{ color: COLORS[state.winner] }}>
          {state.winner === state.slot ? 'You win! 🏆' : `${winner?.name ?? 'Nobody'} wins!`}
        </p>
        <Players state={state} unit={state.game === 'race' ? '%' : ' LEDs'} />
      </>
    )
  } else if (state.game === 'race') {
    body = (
      <>
        <Players state={state} unit="%" />
        <button
          type="button"
          onPointerDown={press(controls.current.tap)}
          className={`${pad} min-h-64 flex-1 text-6xl`}
          style={{ background: color }}
        >
          TAP!
        </button>
      </>
    )
  } else {
    body = (
      <>
        <p className="text-center text-3xl font-black tabular-nums">{seconds} s</p>
        <Players state={state} unit="" />
        <div className="flex min-h-56 flex-1 gap-3">
          {[
            [LEFT, '◀', 'Left'],
            [RIGHT, '▶', 'Right'],
          ].map(([dir, arrow, label]) => (
            <button
              key={dir}
              type="button"
              aria-label={label}
              onPointerDown={press(() => controls.current.turn(dir))}
              className={`${pad} flex-1 text-6xl`}
              style={{ background: color }}
            >
              {arrow}
            </button>
          ))}
        </div>
        <button
          type="button"
          onPointerDown={press(() => controls.current.boost(true))}
          onPointerUp={() => controls.current.boost(false)}
          onPointerCancel={() => controls.current.boost(false)}
          className={`${pad} bg-ink-raised py-8 text-2xl`}
        >
          HOLD TO BOOST
        </button>
      </>
    )
  }

  return (
    <div className="flex min-h-dvh flex-col bg-ink text-white">
      <AppHeader>
        <Link to="/games" className="text-sm text-neutral-400 hover:text-white">
          ← Games
        </Link>
      </AppHeader>
      <main className="mx-auto flex w-full max-w-md flex-1 flex-col gap-4 px-4 pb-8">
        <h1 className="text-2xl font-semibold">{game.title}</h1>
        {body}
      </main>
    </div>
  )
}
