import { useEffect, useRef } from 'react'

import { savePreview } from '@/lib/tvScreen'

/**
 * The real TV page in an upright TV-shaped frame, playing `config` before it is published.
 * Mount it to open it: the draft has to be saved before the frame loads.
 */
export default function TvPreviewDialog({ config, onClose }) {
  const dialogRef = useRef(null)
  const frameRef = useRef(null)

  useEffect(() => {
    savePreview(config)
    frameRef.current.src = '/tv/?preview'
    if (!dialogRef.current.open) dialogRef.current.showModal()
    // Only what was on screen when the button was pressed; edits can't happen behind a modal.
  }, [config])

  const [width, height] = config.settings.rotate ? [9, 16] : [16, 9]
  const hasSound = config.posters.some((p) => p.enabled && p.kind === 'video' && p.sound)

  return (
    <dialog
      ref={dialogRef}
      onClose={onClose}
      aria-label="TV preview"
      className="m-0 h-dvh max-h-none w-screen max-w-none bg-black p-0 text-white"
    >
      <div className="flex h-full flex-col items-center justify-center gap-3">
        <iframe
          ref={frameRef}
          title="TV preview"
          allow="autoplay; encrypted-media"
          className="rounded-lg border border-neutral-700 bg-black"
          style={{
            width: `min(100vw - 1.5rem, (100dvh - 8rem) * ${width / height})`,
            aspectRatio: `${width} / ${height}`,
          }}
        />
        <div className="flex gap-3">
          <button type="button" onClick={() => dialogRef.current.close()} className="cursor-pointer rounded border border-neutral-600 px-5 py-2 hover:border-neutral-300">
            Close
          </button>
          <button
            type="button"
            onClick={() => frameRef.current.contentWindow.postMessage('next', window.location.origin)}
            className="cursor-pointer rounded border border-neutral-600 px-5 py-2 hover:border-neutral-300"
          >
            Next ›
          </button>
        </div>
        {hasSound && <p className="px-4 text-center text-xs text-neutral-400">Sound is on for the TV. Some phones mute the preview.</p>}
      </div>
    </dialog>
  )
}
