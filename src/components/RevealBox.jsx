import { useState } from 'react'

const isLink = (link) => /^https:\/\/\S+$/i.test(link)

/** One image that hides the whole slideshow while it is on. Switching it off is the reveal. */
export default function RevealBox({ cover, onSave }) {
  const [draft, setDraft] = useState(null) // the link while it is being typed
  const [message, setMessage] = useState('')
  const url = (draft ?? cover.url).trim()
  const on = cover.enabled

  const save = async (next) => {
    setDraft(null)
    setMessage('Saving…')
    try {
      await onSave(next)
      setMessage('')
    } catch (error) {
      setMessage(`Not saved: ${error.message}`)
    }
  }

  // Kept as soon as you leave the field. While it is on, a half-pasted link must not go to the TV.
  const leave = () => {
    if (draft === null || url === cover.url) return setDraft(null)
    if (url && !isLink(url)) return setMessage('The link must start with https://')
    save({ url, enabled: on && Boolean(url) })
  }

  return (
    <section className={`rounded-lg border bg-ink-soft p-4 ${on ? 'border-amber-400' : 'border-transparent'}`}>
      <div className="flex items-center gap-3">
        {isLink(url) && <img src={url} alt="" className="aspect-2/3 w-12 shrink-0 rounded bg-black object-cover" />}
        <div className="min-w-0 flex-1">
          <h2 className="font-semibold">Reveal poster</h2>
          <p className="text-sm text-neutral-400">
            {on ? 'ON: the TV shows only this. Switch off to reveal.' : 'OFF: the TV plays your slides.'}
          </p>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={on}
          aria-label="Reveal poster"
          disabled={!on && !isLink(url)}
          onClick={() => save({ url: isLink(url) ? url : cover.url, enabled: !on })}
          className={`flex h-9 w-16 shrink-0 cursor-pointer items-center rounded-full p-1 transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${on ? 'justify-end bg-amber-400' : 'justify-start bg-neutral-700'}`}
        >
          <span className="size-7 rounded-full bg-white" />
        </button>
      </div>
      <input
        type="text"
        inputMode="url"
        aria-label="Reveal poster image link"
        placeholder="https://cdn.shopify.com/…/poster.jpg"
        value={draft ?? cover.url}
        onChange={(e) => {
          setDraft(e.target.value)
          setMessage('')
        }}
        onBlur={leave}
        className="mt-3 w-full rounded border border-neutral-700 bg-ink-raised px-3 py-2 text-white outline-none focus:border-neutral-400"
      />
      {message && <p className="mt-2 text-sm text-amber-300">{message}</p>}
    </section>
  )
}
