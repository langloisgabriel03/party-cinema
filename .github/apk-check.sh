# Used by apk-check.yml, with an emulator running: `screenshots`, `restart` (timings) or
# `transitions` (films the changes between slides) or `posters-*` (does the page load after a restart; the API 30 WebView is too old to run it). kiosk.apk is the released app, built on another
# machine; installing today's build over it fails unless both carry the same signing key.
set -u
APP=io.github.movieposter
mkdir -p shots
top() { adb shell dumpsys activity activities | grep -m1 -E "topResumedActivity|mResumedActivity"; }

update() {
  echo "== update keeps the permission"
  adb install -r kiosk.apk
  adb shell appops set $APP SYSTEM_ALERT_WINDOW allow
  adb install -r android/app/build/outputs/apk/debug/app-debug.apk
  adb shell appops get $APP SYSTEM_ALERT_WINDOW
}

adb shell wm size 1920x1080
adb shell wm density 320
if [ "$1" = screenshots ]; then
update
echo "== screenshots"
adb logcat -c
adb shell am start -W -n $APP/.MainActivity
for i in $(seq -w 1 22); do
  sleep 4
  timeout 20 adb exec-out screencap -p > "shots/$i.png"
done
adb logcat -d | grep -iE "chromium|MediaPlayer|AndroidRuntime|movieposter" | tail -300 > shots/log.txt
adb shell dumpsys webviewupdate | grep -i "current webview" >> shots/log.txt

elif [[ "$1" == transitions* ]]; then
# transitions-<commit>: the app as published in that commit, with today's page
if [ "$1" = transitions ]; then update; else
  curl -sSfL -o old.apk "https://raw.githubusercontent.com/$GITHUB_REPOSITORY/${1#transitions-}/public/kiosk.apk"
  adb install old.apk
fi
adb root; sleep 3
adb shell screenrecord --size 1280x720 --bit-rate 12000000 --time-limit 40 /sdcard/first.mp4 &
adb shell am start -W -n $APP/.MainActivity
wait
adb pull /sdcard/first.mp4 shots/first.mp4 # nothing saved yet: straight from the internet
adb forward tcp:9222 localabstract:webview_devtools_remote_$(adb shell pidof $APP | tr -d '\r')
node .github/short-slides.mjs reload # like after a deploy: the videos must still play
sleep 12
node .github/short-slides.mjs
[ "$1" = transitions ] && for i in $(seq 1 24); do # the videos are saved on the device in the background
  sleep 5
  [ "$(adb shell ls /data/data/$APP/cache/videos 2>/dev/null | grep -vc part)" -ge 3 ] && break
done
adb shell ls -la /data/data/$APP/cache/videos
adb shell screenrecord --size 1280x720 --bit-rate 12000000 --time-limit 75 /sdcard/t.mp4
adb pull /sdcard/t.mp4 shots/transitions.mp4
adb logcat -d | grep -iE "AndroidRuntime.*(FATAL|movieposter)|MediaPlayer(Native)?: .*(rror|info)|chromium.*CONSOLE" | tail -40 > shots/log.txt
cat shots/log.txt

else

# Seconds since power-on, twice for each app: when the menu and the posters were drawn.
boots() {
  adb shell am start -W -n $APP/.MainActivity | grep -E "Status|Error"
  sleep 12
  for n in 1 2; do
    adb shell appops set $APP SYSTEM_ALERT_WINDOW $2
    sleep 12 # the setting is saved to disk a moment later
    adb reboot
    sleep 10
    adb wait-for-device
    for s in 1 2 3 4 5 6 7; do # early ones fail until the screen is up
      sleep 10
      timeout 20 adb exec-out screencap -p > "shots/$1-$2-$n-$s.png"
    done
    echo "== $1, permission $2, restart $n"
    adb logcat -d -v uptime | grep -E "ActivityTaskManager: (START|Displayed)|ActivityManager: (Start proc.*$APP|Finished processing BOOT)|BootReceiver|FATAL|AndroidRuntime.*movieposter|movieposter.*(crash|ANR)" | cut -c1-210 | head -24
    echo "in front now:$(top)"
    adb logcat -d | grep -E "chromium.*(CONSOLE|ERROR)" | cut -c1-260 | sort -u -k7 | head -6
  done
}
adb shell dumpsys webviewupdate | grep -i "current webview"
if [ "$1" = restart ]; then
  adb install kiosk.apk
  boots released allow
fi
update
boots new allow
if [ "$1" = restart ]; then boots new deny; fi
fi
