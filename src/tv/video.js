import { youtubeId } from '@/data/tv'

const POLL_MS = 250
const STALLED_MS = 40_000 // long enough to sit through a YouTube ad

let youtubeApi = null

function loadYoutubeApi() {
  youtubeApi ??= new Promise((resolve, reject) => {
    window.onYouTubeIframeAPIReady = () => resolve(window.YT)
    const script = document.createElement('script')
    script.src = 'https://www.youtube.com/iframe_api'
    script.onerror = () => {
      youtubeApi = null // let the next video try again
      reject(new Error('YouTube is unreachable'))
    }
    document.head.append(script)
  })
  return youtubeApi
}

// Both players start with sound when asked, and fall back to muted if the browser refuses:
// a silent trailer beats a black screen. The Fire TV app allows sound; a desktop tab may not.

function filePlayer({ video: url, sound, from }, box, fail) {
  const video = document.createElement('video')
  video.playsInline = true
  video.muted = !sound
  video.onerror = () => fail(new Error('Could not load the video file'))
  video.src = url
  if (from) video.currentTime = Number(from)
  box.append(video)
  const play = () => video.play()
  play().catch((error) => {
    if (error.name !== 'NotAllowedError') return
    video.muted = true
    play().catch(fail)
  })
  return {
    visible: () => video.currentTime > 0,
    time: () => video.currentTime,
    duration: () => video.duration,
    play: () => play().catch(() => {}),
    pause: () => video.pause(),
    destroy: () => {
      video.onerror = null
      video.pause()
      setTimeout(() => {
        video.removeAttribute('src')
        video.load() // frees the decoder, once the slide has faded with its last picture
      }, 1100)
    },
  }
}

/** Has the Fire TV app save the slideshow's videos, so they start at once. */
export function keepVideos(posters) {
  const links = posters.filter((p) => p.enabled && p.kind === 'video' && !youtubeId(p.video)).map((p) => p.video)
  window.TvPlayer?.keep?.(JSON.stringify(links))
}

/** The Fire TV app's own player (VideoLayer.java): its WebView shows a rotated video black. */
function appPlayer(item, box, fail) {
  const app = window.TvPlayer
  const { left, top, width, height } = box.getBoundingClientRect()
  const rotate = Number(document.getElementById('stage').className.match(/\br(90|270)\b/)?.[1] ?? 0)
  // Reloading the page hides it, which paused the player for good: nothing played until a restart.
  if (!document.hidden) app.resume()
  app.startAt?.(Number(item.from) || 0)
  app.play(
    item.video,
    left / innerWidth, top / innerHeight, width / innerWidth, height / innerHeight,
    rotate, item.crop || 'fill', Boolean(item.sound)
  )
  return {
    time: () => {
      if (app.failed()) fail(new Error('The app could not play the video'))
      return app.time()
    },
    visible: () => (app.visible ? app.visible() : app.time() > 0),
    duration: () => app.duration(),
    play: () => app.resume(),
    pause: () => app.pause(),
    destroy: () => app.stop(),
  }
}

async function youtubePlayer(id, box, sound, fail) {
  const YT = await loadYoutubeApi()
  const target = document.createElement('div')
  box.append(target)
  const player = new YT.Player(target, {
    width: '100%',
    height: '100%',
    videoId: id,
    playerVars: {
      autoplay: 1,
      mute: sound ? 0 : 1,
      controls: 0,
      disablekb: 1,
      fs: 0,
      iv_load_policy: 3,
      playsinline: 1,
      rel: 0,
      origin: location.origin,
    },
    events: {
      onReady: () => player.playVideo(),
      onAutoplayBlocked: () => {
        player.mute()
        player.playVideo()
      },
      onError: ({ data }) => fail(new Error(`YouTube error ${data}`)),
    },
  })
  // Methods only exist once the player is ready.
  return {
    visible: () => player.getCurrentTime?.() > 0,
    time: () => player.getCurrentTime?.() ?? 0,
    duration: () => player.getDuration?.() ?? 0,
    play: () => player.playVideo?.(),
    pause: () => player.pauseVideo?.(),
    destroy: () => player.destroy(),
  }
}

/**
 * Plays one video slide in `box`. `finished` resolves when it is over (or has run for
 * `item.seconds`), and rejects if it can't be played. Always call `stop` when leaving.
 */
export function playVideo(item, box) {
  let player = null
  let stopped = false
  let poll = null
  let settle

  const onVisibility = () => (document.hidden ? player?.pause() : player?.play())

  const finished = new Promise((resolve, reject) => {
    settle = { resolve, reject }
  })

  const start = async () => {
    const id = youtubeId(item.video)
    const created = id
      ? await youtubePlayer(id, box, item.sound, settle.reject)
      : window.TvPlayer
        ? appPlayer(item, box, settle.reject)
        : filePlayer(item, box, settle.reject)
    if (stopped) return created.destroy()
    player = created

    // Home button on the remote: don't keep talking in the background.
    document.addEventListener('visibilitychange', onVisibility)

    const from = id ? 0 : Number(item.from) || 0
    let last = 0
    let moved = Date.now()
    poll = setInterval(() => {
      const time = player.time()
      const duration = player.duration()
      // Without a first picture, the frame only appears now.
      if (player.visible()) box.closest('.slide').classList.add('framed')
      if (time !== last || document.hidden) {
        last = time
        moved = Date.now()
      }
      // Leave just before the end, so YouTube's "more videos" screen never shows.
      const end = Math.min(
        duration > 0 ? duration - 0.6 : Infinity,
        item.seconds ? from + Number(item.seconds) : Infinity
      )
      if (time > 0 && time >= end) settle.resolve()
      else if (Date.now() - moved > STALLED_MS) settle.reject(new Error('Video stalled'))
    }, POLL_MS)
  }
  start().catch((error) => settle.reject(error))

  return {
    finished,
    stop() {
      if (stopped) return
      stopped = true
      clearInterval(poll)
      document.removeEventListener('visibilitychange', onVisibility)
      player?.destroy()
      settle.resolve()
    },
  }
}
