// The restaurant TV (tooning.co/tv): upcoming movie nights mixed with the posters chosen on
// /posters. Plain DOM rather than React -- it only ever runs a slideshow on a low-power stick.

import '@fontsource/bebas-neue/400.css'
import './tv.css'

import popcorn from '@/assets/icons/popcorn.svg'
import popcornSpilled from '@/assets/icons/popcorn-spilled.svg'
import tomatoFresh from '@/assets/icons/tomato-fresh.svg'
import tomatoRotten from '@/assets/icons/tomato-rotten.svg'
import { avatarSrc } from '@/data/avatars'
import { formatNightDate, todayISO } from '@/data/dates'
import { countdownLabel, coverUrl, largePoster, monthsAhead, slideSeconds, stillUrls, TV_MONTHS_AHEAD, tvPlaylist, tvSize, upcomingFilms, youtubeId } from '@/data/tv'
import { supabase, supabaseConfigured } from '@/lib/supabaseClient'
import { fetchPreviewConfig, fetchTvConfig, fetchTvStamp } from '@/lib/tvScreen'
import { keepVideos, playVideo } from '@/tv/video'

const REFRESH_MS = 60_000
const PUBLISHED_CHECK_MS = 10_000
const PRELOAD_AFTER_MS = 4000 // a video that is just starting needs the Wi-Fi first
const REVEAL_CHECK_MS = 2_000 // while the cover is on: people are waiting for the reveal
const UPDATE_CHECK_MS = 10 * 60_000
const SAVED = 'party-cinema-tv'
// Opened from /posters on a phone or computer: upright, and leaves nothing behind.
const PREVIEW = new URLSearchParams(location.search).has('preview')

window.tvStarted = true // see tv/index.html

const stage = document.getElementById('stage')
const message = document.getElementById('message')

let data = null // { config, plan }
let index = 0
let shown = null // { key, element, video, stop }
let timer = null
let latest = 0 // so a slow answer can't undo a newer one
let turn = 0 // so a video that ends late can't move on a slide that already changed

async function rows(query) {
  const { data: result, error } = await query
  if (error) throw error
  return result
}

async function fetchPlan() {
  const today = todayISO()
  const nights = await rows(
    supabase.from('nights').select('id, scheduled_for')
      .gte('scheduled_for', today)
      .lte('scheduled_for', monthsAhead(today, TV_MONTHS_AHEAD))
  )
  const ids = nights.map((n) => n.id)
  if (!ids.length) return { nights: [], nightMovies: [], rsvps: [], profiles: [], movies: [] }

  const [nightMovies, rsvps, profiles] = await Promise.all([
    rows(supabase.from('night_movies').select('night_id, movie_id, created_at').in('night_id', ids)),
    rows(supabase.from('night_rsvps').select('night_id, profile_id, going').in('night_id', ids)),
    rows(supabase.from('profiles').select('id, name, avatar')),
  ])
  const movieIds = [...new Set(nightMovies.map((nm) => nm.movie_id))]
  const movies = movieIds.length
    ? await rows(
        supabase.from('movies')
          .select('id, title, year, poster, genres, runtime_minutes, tomatometer')
          .in('id', movieIds)
      )
    : []
  return { nights, nightMovies, rsvps, profiles, movies }
}

const EMPTY_PLAN = { nights: [], nightMovies: [], rsvps: [], profiles: [], movies: [] }

function playlistFor({ config, plan }) {
  return tvPlaylist(config, upcomingFilms(plan, todayISO()))
}

async function refresh() {
  const mine = ++latest
  // The published slides carry pictures, so they are only downloaded again when they changed.
  const unchanged = data && !PREVIEW && (await fetchTvStamp().catch(() => null)) === data.config.updatedAt
  // Fetched separately so a calendar outage doesn't freeze the posters, and vice versa.
  const [config, plan] = await Promise.all([
    (PREVIEW ? fetchPreviewConfig() : unchanged ? Promise.resolve(data.config) : fetchTvConfig()).catch(() => data?.config),
    (supabaseConfigured ? fetchPlan() : Promise.reject(new Error('not configured'))).catch(() => data?.plan),
  ])
  if (config && mine === latest) apply(config, plan ?? EMPTY_PLAN)
  else if (!data) message.textContent = 'Waiting for network…'
  setTimeout(refresh, data ? REFRESH_MS : 5000)
}

function apply(config, plan) {
  const before = data?.config
  data = { config, plan }
  if (!PREVIEW) localStorage.setItem(SAVED, JSON.stringify(data))
  layout()
  if (!PREVIEW) keepVideos(config.posters)
  if (coverUrl(before) !== coverUrl(config)) {
    index = 0 // at once, and the slideshow starts from the top
    show(0)
  } else if (!before || !shown) show(0)
  // A long video shouldn't have to finish before being muted, edited or removed takes effect.
  else if (shown.video && !playlistFor(data).some((s) => JSON.stringify(s.poster) === shown.video)) show(0)
  if (coverUrl(config)) preload(playlistFor({ config: { ...config, cover: null }, plan })[0])
}

/** Has a slide's poster loaded before its turn, or behind the cover before the reveal. */
function preload(slide) {
  const url = slide?.type === 'night' ? slide.film.movie.poster : slide?.poster.url
  if (url) loadImage(slide.type === 'poster' ? posterUrls(url) : [...posterUrls(largePoster(url)), url]).catch(() => {})
}

/** Notices a publish within seconds, without downloading everything each time. */
async function watchPublished() {
  if (data) {
    try {
      if ((await fetchTvStamp()) !== data.config.updatedAt) {
        const mine = ++latest
        const config = await fetchTvConfig()
        if (mine === latest) apply(config, data.plan)
      }
    } catch {
      // Offline: keep what is on screen.
    }
  }
  setTimeout(watchPublished, coverUrl(data?.config) ? REVEAL_CHECK_MS : PUBLISHED_CHECK_MS)
}

function layout() {
  const { rotate, fit } = data?.config.settings ?? {}
  stage.className = [rotate && !PREVIEW ? `r${rotate}` : '', fit === 'cover' ? 'cover' : ''].join(' ')
  const width = stage.clientWidth
  const height = stage.clientHeight
  const portrait = height > width
  stage.classList.toggle('portrait', portrait)
  stage.style.fontSize = `${Math.min(width / (portrait ? 56.25 : 100), height / (portrait ? 100 : 56.25))}px`
}

function el(tag, className, text) {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text != null) node.textContent = text
  return node
}

const posterUrls = (url) => [...new Set([tvSize(url), url])]

/** Resolves with the first of `urls` that loads, so a slide never appears half-drawn. */
function loadImage(urls) {
  const [url, ...others] = urls
  return new Promise((resolve, reject) => {
    const image = new Image()
    // Decoded too, or a big poster would hold up the start of the fade.
    image.onload = () => image.decode().catch(() => {}).then(() => resolve(url))
    image.onerror = () => (others.length ? loadImage(others).then(resolve, reject) : reject(new Error(url)))
    image.src = url
  })
}

function image(src, className) {
  const node = el('img', className)
  node.src = src
  node.alt = ''
  return node
}

async function nightSlide({ film, index: position, total }, today) {
  const { movie, date, going } = film
  const poster = movie.poster
    ? await loadImage([...new Set([largePoster(movie.poster), movie.poster])]).catch(() => null)
    : null

  const slide = el('div', 'slide')
  if (poster) slide.append(image(poster, 'backdrop'))
  slide.append(el('div', 'shade'))

  const night = el('div', 'night')
  night.append(poster ? image(poster, 'art') : el('div', 'art'))

  const info = el('div', 'info')
  const badge = position === 0 ? 'Next movie night' : `Coming up · ${position + 1} of ${total}`
  info.append(
    el('div', 'badge', badge),
    el('h1', movie.title.length > 24 ? 'title long' : 'title', movie.title),
    el('div', 'meta', [
      movie.year,
      movie.runtime_minutes && `${movie.runtime_minutes} min`,
      movie.genres?.slice(0, 2).join(' / '),
      movie.tomatometer != null && `🍅 ${movie.tomatometer}%`,
    ].filter(Boolean).join('  ·  ')),
    el('div', 'date', formatNightDate(date)),
    el('div', 'countdown', countdownLabel(date, today))
  )

  const who = el('div', 'who')
  if (going.length) {
    const people = el('div', 'people')
    for (const profile of going) {
      const person = el('div', 'person')
      person.append(image(avatarSrc(profile.avatar)), el('span', null, profile.name))
      people.append(person)
    }
    who.append(el('div', 'who-label', 'Who’s coming'), people)
  } else {
    who.append(el('div', 'who-label', 'Who’s coming'), el('div', 'nobody', 'Waiting for replies…'))
  }
  info.append(who)
  night.append(info)
  slide.append(night)
  return slide
}

async function posterSlide({ poster }) {
  const url = await loadImage(posterUrls(poster.url))
  const slide = el('div', 'slide')
  slide.append(image(url, 'poster-image'))
  return slide
}

/** The font size (in em) at which the title exactly fills one line, whatever its letters. */
async function titleSize(title) {
  const text = title.toUpperCase()
  // Measured too early, the fallback font's widths would be used instead.
  await document.fonts.load("100px 'Bebas Neue'", text).catch(() => {})
  const context = document.createElement('canvas').getContext('2d')
  context.font = "100px 'Bebas Neue', Impact, sans-serif"
  const width = stage.classList.contains('portrait') ? 49.4 : 36.8
  // Capped, or a title like "Up" would cover the whole poster.
  return Math.min(20, width / (context.measureText(text).width / 100))
}

function score(icon, value) {
  const node = el('span', 'score')
  node.append(image(icon), el('b', null, `${value}%`))
  return node
}

const hasScore = (value) => value != null && value !== ''

/** Resolves to the slide plus `box`, the empty screen the video goes into once visible. */
async function videoSlide({ poster: item }) {
  const id = youtubeId(item.video)
  const thumbnails = id ? ['maxresdefault', 'hqdefault'].map((size) => `https://i.ytimg.com/vi/${id}/${size}.jpg`) : []
  const art = item.url ? [...posterUrls(largePoster(item.url)), item.url, ...thumbnails] : thumbnails
  const hero = art.length ? await loadImage(art).catch(() => null) : null

  const slide = el('div', 'slide')
  if (hero) slide.append(image(hero, 'hero'))
  slide.append(el('div', 'hero-fade'))

  const cinema = el('div', 'cinema')
  const words = el('div', 'words')
  words.append(el('span', 'label', item.label || 'Now playing'))
  if (item.title) {
    const title = el('h1', 'name', item.title)
    title.style.fontSize = `${await titleSize(item.title)}em`
    words.append(title)
  }
  const facts = el('div', 'facts')
  if (hasScore(item.tomatometer)) facts.append(score(item.tomatometer >= 60 ? tomatoFresh : tomatoRotten, item.tomatometer))
  if (hasScore(item.audience_score)) facts.append(score(item.audience_score >= 60 ? popcorn : popcornSpilled, item.audience_score))
  if (item.info) facts.append(el('span', null, item.info))
  if (facts.childNodes.length) words.append(facts)

  const box = el('div', `screen ${item.crop || 'fill'}`)
  // The video's own first picture, so it only has to start moving.
  const stills = stillUrls(item)
  const first = stills.length ? await loadImage(stills).catch(() => null) : null
  if (first) {
    box.append(image(first, 'still'))
    slide.classList.add('framed')
  }
  cinema.append(words, box)
  if (item.details) cinema.append(el('p', 'details', item.details))
  slide.append(cinema)
  return { slide, box }
}

function swap(key, element) {
  const old = shown?.element
  shown?.stop?.()
  shown = element ? { key, element } : null
  if (element) {
    stage.append(element)
    void element.offsetWidth // start the fade from transparent
    element.classList.add('on')
  }
  if (old) {
    // An app that takes its video away at once uncovers this frame: show what comes next there.
    const still = old.querySelector('.still')
    const next = element?.querySelector('.still')
    if (still && next) still.src = next.src
    if (!still) old.classList.remove('framed')
    // Stays underneath while the new slide fades in: fading both at once dips to dark.
    if (!element) old.classList.remove('on')
    setTimeout(() => old.remove(), 1100)
  }
}

// failed: how many slides in a row could not load, so a fully broken list doesn't spin.
async function show(failed) {
  clearTimeout(timer)
  const mine = ++turn
  const today = todayISO()
  const { settings } = data.config
  const playlist = playlistFor(data)

  if (!playlist.length) {
    swap(null, null)
    message.textContent = 'Nothing to show yet'
    timer = setTimeout(show, 15_000, 0)
    return
  }

  const slide = playlist[index % playlist.length]
  const key = JSON.stringify([slide, today])
  setTimeout(() => mine === turn && preload(playlist[(index + 1) % playlist.length]), PRELOAD_AFTER_MS)

  if (slide.type === 'video') {
    let played = false
    try {
      const { slide: element, box } = await videoSlide(slide)
      if (mine !== turn) return
      swap(key, element)
      // The fade starts just above the words, however tall they are, so the poster stays bright.
      const words = element.querySelector('.words')
      element.style.setProperty('--words', `${(100 * words.offsetTop) / stage.clientHeight}%`)
      message.textContent = ''
      const video = playVideo(slide.poster, box)
      shown.stop = video.stop
      shown.video = JSON.stringify(slide.poster)
      await video.finished
      played = true
    } catch (error) {
      console.warn('Video skipped:', error)
    }
    if (mine !== turn) return
    index += 1
    const count = played ? 0 : failed + 1
    if (count >= playlist.length) {
      swap(null, null)
      message.textContent = 'Videos could not be played'
      timer = setTimeout(show, 15_000, 0)
    } else show(count)
    return
  }

  if (shown?.key !== key) {
    try {
      const element = await (slide.type === 'night' ? nightSlide(slide, today) : posterSlide(slide))
      if (mine !== turn) return
      swap(key, element)
    } catch {
      if (mine !== turn) return
      index += 1
      const count = failed + 1
      if (count >= playlist.length) message.textContent = 'Posters could not be loaded'
      timer = setTimeout(show, count >= playlist.length ? 15_000 : 0, count)
      return
    }
  }
  message.textContent = ''
  timer = setTimeout(() => {
    index += 1
    show(0)
  }, slideSeconds(slide, settings) * 1000)
}

const assetsOf = (doc) =>
  [...doc.querySelectorAll('script[src], link[rel="stylesheet"], link[rel="modulepreload"]')]
    .map((node) => node.getAttribute('src') || node.getAttribute('href'))

/** The stick never closes this page, so it has to notice a new deploy itself. */
async function checkForUpdate() {
  if (coverUrl(data?.config)) return // reloading blanks the screen for a moment
  try {
    const response = await fetch(location.pathname, { cache: 'no-store' })
    if (!response.ok) return
    const latest = new DOMParser().parseFromString(await response.text(), 'text/html')
    if (assetsOf(latest).join() !== assetsOf(document).join()) location.reload()
  } catch {
    // Offline: try again next time.
  }
}

async function keepOffline() {
  if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return
  await navigator.serviceWorker.register('/tv/sw.js', { scope: '/tv/' })
  const cache = await caches.open('party-cinema-tv-v1')
  await cache.addAll([location.pathname, ...assetsOf(document)])
}

window.addEventListener('resize', layout)
try {
  if (!PREVIEW) data = JSON.parse(localStorage.getItem(SAVED))
} catch {
  data = null
}
if (data) {
  layout()
  show(0)
} else {
  layout()
}
refresh()
if (PREVIEW) {
  window.addEventListener('message', (event) => {
    if (event.origin !== location.origin || event.data !== 'next' || !data) return
    index += 1
    show(0)
  })
} else {
  watchPublished()
  setInterval(checkForUpdate, UPDATE_CHECK_MS)
  keepOffline().catch(() => {})
}
