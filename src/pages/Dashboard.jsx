import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'

import AppHeader from '@/components/AppHeader'
import DatePolls from '@/components/DatePolls'
import EditProfileDialog from '@/components/EditProfileDialog'
import MonthCalendar from '@/components/MonthCalendar'
import NightDialog from '@/components/NightDialog'
import PushPrompt from '@/components/PushPrompt'
import UpcomingNights from '@/components/UpcomingNights'
import WatchedMovies from '@/components/WatchedMovies'
import WatchlistCard from '@/components/WatchlistCard'
import { avatarSrc, canManagePosters, isAdmin } from '@/data/avatars'
import { formatNightDate, todayISO } from '@/data/dates'
import {
  groupWatchlist,
  nextUpcomingNight,
  openPolls,
  referencedMovieIds,
  unwatchedEntries,
  upcomingNights,
  watchedEntries,
} from '@/data/plan'
import { syncSubscription } from '@/lib/push'
import { useAppStore, useCurrentProfile, useIsAdmin } from '@/store/useAppStore'
import { useMovieCatalogStore } from '@/store/useMovieCatalogStore'
import { usePlanStore } from '@/store/usePlanStore'

const NIGHTS_PREVIEW_COUNT = 7
const WATCHED_PREVIEW_COUNT = 8

export default function Dashboard() {
  const profile = useCurrentProfile()
  const admin = useIsAdmin()
  const signOut = useAppStore((state) => state.signOut)
  const profiles = useAppStore((state) => state.profiles)

  const watchlist = usePlanStore((state) => state.watchlist)
  const nights = usePlanStore((state) => state.nights)
  const nightMovies = usePlanStore((state) => state.nightMovies)
  const nightMoviesByNight = usePlanStore((state) => state.nightMoviesByNight)
  const rsvpsByNight = usePlanStore((state) => state.rsvpsByNight)
  const datePolls = usePlanStore((state) => state.datePolls)
  const planLoading = usePlanStore((state) => state.planLoading)
  const planRefreshing = usePlanStore((state) => state.planRefreshing)
  const planError = usePlanStore((state) => state.planError)
  const initPlan = usePlanStore((state) => state.initPlan)

  const moviesById = useMovieCatalogStore((state) => state.moviesById)
  const ensureMovies = useMovieCatalogStore((state) => state.ensureMovies)

  const [selectedDate, setSelectedDate] = useState(null)
  const [nightsExpanded, setNightsExpanded] = useState(false)
  const [watchedExpanded, setWatchedExpanded] = useState(false)
  const [editOpen, setEditOpen] = useState(false)
  // Only ever set by the admin's profile switcher; everyone else edits themselves.
  const [editTargetId, setEditTargetId] = useState(null)

  useEffect(() => {
    initPlan()
  }, [initPlan])

  // Repairs a browser-rotated push endpoint and, on a shared device, re-stamps the subscription
  // to whichever profile is now active -- both silent-rot cases push.js's header comment warns
  // about. Cheap and idempotent, safe to run on every profile change.
  useEffect(() => {
    syncSubscription(profile?.id)
  }, [profile?.id])

  // Targeted backfill: only the movies the watchlist/nights actually reference (not the full
  // catalog) -- see useMovieCatalogStore's ensureMovies for why this beats an eager full fetch.
  const ids = useMemo(
    () => referencedMovieIds(watchlist, nightMovies, datePolls),
    [watchlist, nightMovies, datePolls]
  )
  useEffect(() => {
    if (ids.length) ensureMovies(ids)
  }, [ids, ensureMovies])

  const allEntries = useMemo(
    () => groupWatchlist(watchlist, moviesById, profiles),
    [watchlist, moviesById, profiles]
  )
  const watched = useMemo(
    () => watchedEntries({ nights, nightMoviesByNight, moviesById, rsvpsByNight, profiles }),
    [nights, nightMoviesByNight, moviesById, rsvpsByNight, profiles]
  )
  // "Soon to watch" is the to-do list: once a film has had its night it moves down to Watched
  // rather than sitting in both sections. `allEntries` stays whole for anything that needs the
  // real watchlist regardless of history.
  const entries = useMemo(() => unwatchedEntries(allEntries, watched), [allEntries, watched])
  const polls = useMemo(() => openPolls(datePolls, moviesById), [datePolls, moviesById])
  const upcoming = useMemo(() => upcomingNights(nights), [nights])
  const nextNight = useMemo(() => nextUpcomingNight(nights), [nights])
  const nightsByDate = useMemo(() => {
    const map = new Map()
    for (const night of nights) map.set(night.scheduled_for, (map.get(night.scheduled_for) ?? 0) + 1)
    return map
  }, [nights])

  const nightsOnSelectedDate = useMemo(
    () => (selectedDate ? nights.filter((n) => n.scheduled_for === selectedDate) : []),
    [nights, selectedDate]
  )

  const nextNightMovieIds = nextNight ? (nightMoviesByNight.get(nextNight.id) ?? []) : []
  const nextNightMovies = nextNightMovieIds.map((id) => moviesById.get(id)).filter(Boolean)
  const nextNightGoing = nextNight
    ? (rsvpsByNight.get(nextNight.id) ?? []).filter((r) => r.going).length
    : 0

  // The route guard redirects when there's no profile; this covers the render before it runs.
  if (!profile) return null

  return (
    <div className="flex min-h-dvh flex-col bg-ink text-white">
      <AppHeader>
        {/* gaybes needs the admin code entered in this browser too, like every admin control. */}
        {canManagePosters(profile) && (!isAdmin(profile) || admin) && (
          <Link
            to="/leds"
            className="rounded-lg border border-neutral-700 bg-ink-raised px-2.5 py-2 text-sm font-semibold text-white transition-colors hover:border-neutral-400 hover:bg-neutral-700 sm:px-4 sm:text-base"
          >
            LEDs
          </Link>
        )}
        {canManagePosters(profile) && (!isAdmin(profile) || admin) && (
          <Link
            to="/posters"
            className="rounded-lg border border-neutral-700 bg-ink-raised px-2.5 py-2 text-sm font-semibold text-white transition-colors hover:border-neutral-400 hover:bg-neutral-700 sm:px-4 sm:text-base"
          >
            Posters
          </Link>
        )}
        <Link
          to="/movies"
          className="animate-nudge rounded-lg border border-neutral-700 bg-ink-raised px-2.5 py-2 text-sm sm:px-4 sm:text-base font-semibold text-white transition-colors hover:border-neutral-400 hover:bg-neutral-700"
        >
          Movies
        </Link>
        <button
          type="button"
          onClick={signOut}
          aria-label="Switch profile"
          title="Switch profile"
          className="shrink-0 cursor-pointer"
        >
          <img
            src={avatarSrc(profile.avatar)}
            alt=""
            className="size-10 rounded-full object-cover sm:size-12 ring-2 ring-transparent transition-all hover:ring-white"
          />
        </button>
      </AppHeader>

      <main className="mx-auto w-full max-w-6xl flex-1 px-4 pb-16 sm:px-8">
        <div className="flex items-center justify-between gap-3 py-4">
          <h1 className="flex items-center gap-2 text-2xl font-semibold">
            Hello, {profile.name} 👋
            {/* Resuming the app re-fetches over plain REST (see usePlanStore's onResume) -- this
                is that refresh, not a first load, so it's a quiet inline note, not a full loading
                state that would blank out data still on screen and still correct. */}
            {planRefreshing && !planLoading && (
              <span className="text-sm font-normal text-neutral-500">Updating…</span>
            )}
          </h1>
          <Link
            to="/games"
            className="flex shrink-0 items-center gap-1.5 rounded-lg bg-ink-soft px-3 py-2 text-sm font-semibold text-white transition-colors hover:bg-ink-raised"
          >
            🎲 Games
          </Link>
        </div>

        <PushPrompt />

        {planError && (
          <p className="mb-4 rounded-lg bg-ink-soft p-3 text-sm text-red-400">
            Couldn&rsquo;t reach movie night plans: {planError}
          </p>
        )}

        {planLoading ? (
          <p className="text-neutral-500">Loading movie night plans…</p>
        ) : (
          <div className="flex flex-col gap-8 lg:grid lg:grid-cols-[22rem_1fr] lg:items-start lg:gap-10">
            <div className="flex flex-col gap-6 lg:sticky lg:top-6">
              {/* Next night hero */}
              {nextNight ? (
                <button
                  type="button"
                  onClick={() => setSelectedDate(nextNight.scheduled_for)}
                  className="flex cursor-pointer items-center gap-4 rounded-xl bg-ink-soft p-4 text-left hover:bg-ink-raised"
                >
                  {nextNightMovies.length > 0 && (
                    <div className="flex shrink-0 gap-1.5">
                      {nextNightMovies.map((movie) =>
                        movie.poster ? (
                          <img
                            key={movie.id}
                            src={movie.poster}
                            alt=""
                            className="aspect-2/3 w-14 rounded object-cover"
                          />
                        ) : (
                          <div
                            key={movie.id}
                            className="flex aspect-2/3 w-14 items-center justify-center rounded bg-ink-raised px-1 text-center text-[10px] text-neutral-500"
                          >
                            {movie.title}
                          </div>
                        )
                      )}
                    </div>
                  )}
                  <div className="min-w-0">
                    <p className="flex items-center gap-1.5 text-xs tracking-wide text-neutral-400 uppercase">
                      Next movie night
                      {nextNightGoing > 0 && (
                        <span className="rounded-full bg-green-600/20 px-1.5 text-[10px] font-semibold text-green-400 normal-case">
                          {nextNightGoing} going
                        </span>
                      )}
                    </p>
                    <p className="truncate text-lg font-semibold">{formatNightDate(nextNight.scheduled_for)}</p>
                    <p className="truncate text-sm text-neutral-400">
                      {nextNightMovies.length
                        ? nextNightMovies.map((m) => m.title).join(', ')
                        : nextNightMovieIds.length
                          ? '…'
                          : 'Pick a film →'}
                    </p>
                  </div>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => setSelectedDate(todayISO())}
                  className="cursor-pointer rounded-xl bg-ink-soft p-4 text-left hover:bg-ink-raised"
                >
                  <p className="text-lg font-semibold">Plan a night</p>
                  <p className="text-sm text-neutral-400">No movie nights scheduled yet — tap to add one.</p>
                </button>
              )}

              <DatePolls polls={polls} />

              <MonthCalendar nightsByDate={nightsByDate} onSelectDate={setSelectedDate} />

              <section className="flex flex-col gap-3">
                <h2 className="text-sm font-semibold tracking-wide text-neutral-400 uppercase">
                  Upcoming nights
                </h2>
                <UpcomingNights
                  nights={nightsExpanded ? upcoming : upcoming.slice(0, NIGHTS_PREVIEW_COUNT)}
                  moviesById={moviesById}
                  nightMoviesByNight={nightMoviesByNight}
                  onSelect={setSelectedDate}
                />
                {upcoming.length > NIGHTS_PREVIEW_COUNT && (
                  <button
                    type="button"
                    onClick={() => setNightsExpanded((v) => !v)}
                    className="cursor-pointer self-start text-sm text-brand hover:text-brand-hover"
                  >
                    {nightsExpanded ? 'Show less' : `See all (${upcoming.length})`}
                  </button>
                )}
              </section>
            </div>

            {/* Wrapper, not two grid children: the right-hand column is one cell of the lg
                grid, and a bare second <section> would be laid out as a third column instead
                of stacking under "Soon to watch". */}
            <div className="flex flex-col gap-8">
              <section className="flex flex-col gap-3">
                <div className="flex items-center justify-between">
                  <h2 className="text-sm font-semibold tracking-wide text-neutral-400 uppercase">
                    Soon to watch
                  </h2>
                  <Link to="/movies" className="text-sm text-brand hover:text-brand-hover">
                    + Add movies
                  </Link>
                </div>

                {entries.length === 0 ? (
                  <p className="text-sm text-neutral-500">
                    {allEntries.length > 0
                      ? 'Everything on the watchlist has had its night — it’s all down in Watched. Add something new to line up the next one.'
                      : 'Nobody’s added a movie yet — browse the catalog and tap + on anything you want to watch.'}
                  </p>
                ) : (
                  <div className="grid grid-cols-3 gap-2 sm:gap-3 md:grid-cols-4 xl:grid-cols-5">
                    {entries.map((entry) => (
                      <WatchlistCard key={entry.movieId} entry={entry} />
                    ))}
                  </div>
                )}
              </section>

              {/* Only ever rendered once there's history to show -- an empty "Watched" heading on
                  a fresh install is just noise. */}
              {watched.length > 0 && (
                <section className="flex flex-col gap-3">
                  <h2 className="flex items-center gap-2 border-t border-neutral-900 pt-6 text-sm font-semibold tracking-wide text-neutral-400 uppercase">
                    Watched
                    <span className="rounded-full bg-green-600/20 px-2 py-0.5 text-xs font-semibold text-green-400 normal-case">
                      {watched.length}
                    </span>
                  </h2>
                  <WatchedMovies
                    entries={watchedExpanded ? watched : watched.slice(0, WATCHED_PREVIEW_COUNT)}
                    onSelect={setSelectedDate}
                  />
                  {watched.length > WATCHED_PREVIEW_COUNT && (
                    <button
                      type="button"
                      onClick={() => setWatchedExpanded((v) => !v)}
                      className="cursor-pointer self-start text-sm text-brand hover:text-brand-hover"
                    >
                      {watchedExpanded ? 'Show less' : `See all ${watched.length} watched`}
                    </button>
                  )}
                </section>
              )}
            </div>
          </div>
        )}

        <div className="mt-10 flex justify-center border-t border-neutral-900 pt-6">
          <button
            type="button"
            onClick={() => {
              setEditTargetId(null)
              setEditOpen(true)
            }}
            className="flex cursor-pointer items-center gap-2 rounded-lg border border-neutral-800 px-4 py-2.5 text-sm text-neutral-400 transition-colors hover:border-neutral-600 hover:text-white"
          >
            <img src={avatarSrc(profile.avatar)} alt="" className="size-6 rounded-full object-cover" />
            Edit profile picture
          </button>
        </div>
      </main>

      {editOpen && (
        <EditProfileDialog
          open={editOpen}
          onClose={() => {
            setEditOpen(false)
            setEditTargetId(null)
          }}
          // Read from the live list so the ticked tile updates the moment a save lands.
          profile={profiles.find((p) => p.id === (editTargetId ?? profile.id)) ?? profile}
          switchable={admin ? profiles : null}
          onSwitch={(p) => setEditTargetId(p.id)}
        />
      )}

      {selectedDate && (
        <NightDialog
          open={Boolean(selectedDate)}
          onClose={() => setSelectedDate(null)}
          iso={selectedDate}
          dateLabel={formatNightDate(selectedDate)}
          nights={nightsOnSelectedDate}
          moviesById={moviesById}
          nightMoviesByNight={nightMoviesByNight}
          watchlistEntries={entries}
        />
      )}
    </div>
  )
}
