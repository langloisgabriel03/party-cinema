# Used by apk-check.yml, with an emulator running: `screenshots`, `restart` (timings) or
# `posters-*` (does the page load after a restart; the API 30 WebView is too old to run it). kiosk.apk is the released app, built on another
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
