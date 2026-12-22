const STEP = 0.25
const LOOK_FOR = 4 // seconds
const LIT_ENOUGH = 0.2 // a dark first scene still counts; a fade from black doesn't yet
const TIMEOUT_MS = 20_000

const once = (target, name) =>
  new Promise((resolve, reject) => {
    target.addEventListener(name, resolve, { once: true })
    target.addEventListener('error', () => reject(new Error('Could not read the video')), { once: true })
  })

function draw(video, width) {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = Math.round((width * video.videoHeight) / video.videoWidth)
  canvas.getContext('2d', { willReadFrequently: true }).drawImage(video, 0, 0, canvas.width, canvas.height)
  return canvas
}

/** The share of the picture that isn't dark. */
export function litShare(pixels) {
  let lit = 0
  for (let i = 0; i < pixels.length; i += 4) {
    if ((pixels[i] * 3 + pixels[i + 1] * 6 + pixels[i + 2]) / 10 > 35) lit += 1
  }
  return lit / (pixels.length / 4)
}

async function take(video, from) {
  // Asking to play makes phones load the picture; if one refuses, seeking may still work.
  await video.play().catch(() => {})
  video.pause()
  if (!video.videoWidth) await once(video, 'loadeddata')
  let best = null
  for (let time = from; time <= from + LOOK_FOR && !(best?.share > LIT_ENOUGH); time += STEP) {
    const seeked = once(video, 'seeked')
    video.currentTime = Math.max(time, 0.01)
    await seeked
    const small = draw(video, 64)
    const share = litShare(small.getContext('2d').getImageData(0, 0, small.width, small.height).data)
    if (!best || share > best.share) best = { share, src: draw(video, 854).toDataURL('image/jpeg', 0.65) }
  }
  return best.src
}

/** The first picture of a video that isn't black, as a small image. Rejects if it can't be read. */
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
