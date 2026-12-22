const TIMEOUT_MS = 20_000

const once = (target, name) =>
  new Promise((resolve, reject) => {
    target.addEventListener(name, resolve, { once: true })
    target.addEventListener('error', () => reject(new Error('Could not read the video')), { once: true })
  })

async function take(video, from) {
  // Asking to play makes phones load the picture; if one refuses, seeking may still work.
  await video.play().catch(() => {})
  video.pause()
  if (!video.videoWidth) await once(video, 'loadeddata')
  const seeked = once(video, 'seeked')
  video.currentTime = from
  await seeked
  const canvas = document.createElement('canvas')
  canvas.width = 854
  canvas.height = Math.round((854 * video.videoHeight) / video.videoWidth)
  canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height)
  return canvas.toDataURL('image/jpeg', 0.65)
}

/** The very first picture of a video (or at its start time), as a small image. Rejects if it can't be read. */
export async function takeStill(url, from = 0) {
  const video = document.createElement('video')
  video.crossOrigin = 'anonymous'
  video.muted = true
  video.playsInline = true
  video.preload = 'auto'
  video.src = url
  let timer
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('The video took too long')), TIMEOUT_MS)
  })
  try {
    return await Promise.race([take(video, from), late])
  } finally {
    clearTimeout(timer)
    video.removeAttribute('src')
    video.load()
  }
}
