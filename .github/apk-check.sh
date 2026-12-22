# Used by apk-check.yml, with an emulator running: `screenshots` or `restart`. kiosk.apk is the released app, built on another
# machine; installing today's build over it fails unless both carry the same signing key.
set -u
APP=io.github.movieposter
mkdir -p shots
top() { adb shell dumpsys activity activities | grep -m1 -E "topResumedActivity|mResumedActivity"; }

adb shell wm size 1920x1080
adb shell wm density 320
echo "== update keeps the permission"
adb install kiosk.apk
adb shell appops set $APP SYSTEM_ALERT_WINDOW allow
adb install -r android/app/build/outputs/apk/debug/app-debug.apk
adb shell appops get $APP SYSTEM_ALERT_WINDOW

if [ "$1" = screenshots ]; then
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

adb shell am start -W -n $APP/.MainActivity
sleep 15
for mode in allow deny; do
  echo "== restart with permission: $mode"
  adb shell appops set $APP SYSTEM_ALERT_WINDOW $mode
  sleep 15 # the setting is saved to disk a moment later
  adb reboot
  sleep 10
  adb wait-for-device
  opened=no
  for i in $(seq 1 50); do
    if top | grep -q $APP; then opened="yes, after $((i * 3))s"; break; fi
    sleep 3
  done
  echo "opened by itself: $opened"
  adb shell appops get $APP SYSTEM_ALERT_WINDOW
  adb logcat -d | grep -iE "$APP|background activity|BOOT_COMPLETED" | grep -v "PackageManager" | tail -15
done
fi
