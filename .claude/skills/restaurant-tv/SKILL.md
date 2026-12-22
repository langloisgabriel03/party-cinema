---
name: restaurant-tv
description: Read before changing anything the restaurant TV shows or runs - the /tv page (src/tv, tv/, public/tv), the /posters dashboard, or the Fire TV app (android/, public/kiosk.apk). Holds the setup that is known to play smoothly on the real Fire Stick, what broke it before, and how to test and publish safely.
---

# Restaurant TV

A Fire TV Stick (Fire OS 8) shows `tooning.co/tv` through our small app, on a TV mounted
upright (rotate 270, fit cover). Its power is cut every day. The emulator does not behave like the
stick: only the real one counts as proof.

## Known good (22 December 2026, seen on the real stick: all videos played without freezing)

- Page: commit `30ebc95`. App: 1.7, streaming the videos (the page never calls `keep`).
- To go back to it: `git checkout 30ebc95 -- src/tv src/data/tv.js src/data/tv.test.js src/pages/Posters.jsx src/lib/videoStill.js public/tv tv`

What it does, and why it should stay:

- **First picture in the frame.** `takeStill` (`src/lib/videoStill.js`) takes the video's real first
  frame when Publish is pressed on `/posters`; `stillUrls` finds it. It fills the frame until the
  video plays, and the next video's picture replaces it at a change. Always the real first frame:
  no skipping or hiding of black, the owner trims the videos. Not the poster, inside or behind it.
- **`app.resume()` before `app.play()`** (`appPlayer` in `src/tv/video.js`). Reloading the page fires
  `visibilitychange`, which pauses the app's player, and that outlives the page. Without this, no
  video plays after a deploy until the power is cut.
- **`tvStarted` in `tv/index.html` and `ownFile` in `public/tv/sw.js`.** A saved page can name files
  that a deploy removed; it then takes them from the saved copy, or reloads until it starts.
- **`refresh()` skips the config when its stamp is unchanged**, because it now carries pictures.

## What went wrong

Videos froze for up to 10 seconds, in several videos, while these were live. They were removed
together and the stick was restarted, so which one did it is not known. Bring back one at a time.

- Saving the videos on the stick (`keep`, `VideoCache.java`): it downloads while a video plays. The
  main suspect, though one freeze was seen on app 1.4, which has no saving. If it returns, it should
  only download while no video is on screen (during posters), and continue where it stopped.
- Loading the next poster 4 seconds into a video.
- Several deploys in one evening, each reloading the page on the TV.

Also learned:

- What makes a video heavy is Mbps, not its size: a 43 MB trailer of one minute needs 5.5 Mbps, with
  peaks of 12. Ask for 1080p at about 5 Mbps.
- Fire TV's WebView shows a rotated video black, so the app draws .mp4 files itself (`VideoLayer.java`).
- `public/tv/sw.js` keeps images by link for good. Changing a picture needs a new link (`?v=`).
- Publishing on `/posters` restarts the playing video if that slide was changed.

## Changing it

1. One change at a time, and agree on a moment when someone is next to the TV. Every deploy that
   changes the page's files reloads the TV within about 10 minutes.
2. Before pushing: `npx vitest run`, a build, and a browser test with a stand-in `window.TvPlayer`,
   including `location.reload()` while a video plays (the stand-in's paused state must survive it).
3. For the app: run the *Check the TV app on an emulator* workflow, for example with
   `[{"part":"transitions","api":34}]`. It films the slide changes after a page reload, and publishes
   nothing. `transitions-<commit>` runs the app published in that commit. Watch the film.
4. After a deploy, have the TV's power cut for 10 seconds, and every video watched once.
5. If something breaks, go back to the known good version first, then look for the cause.

## Publishing the app

- Raise `versionCode` and `versionName`, push, wait for *Build Fire TV app*, then copy `kiosk.apk` from
  the `app` release to `public/kiosk.apk`. Try it on the emulator first.
- Installed with Downloader from `tooning.co/kiosk.apk`, over the old app. **Never uninstall**: that
  loses the permission that opens it at power-on. So going back means a new, higher version.
- For a freeze, `adb logcat -d | grep 'warning .70'` should show `(701` when the player ran out of
  video and `(702` when it continued: that is the network. Not tried on the stick yet.

When a new version is confirmed on the real stick, update "Known good" above.
