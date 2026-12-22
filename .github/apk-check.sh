# Used by apk-check.yml, with an emulator running. kiosk.apk is the released app, built on another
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

echo "== screenshots"
adb logcat -c
adb shell am start -W -n $APP/.MainActivity
for i in $(seq -w 1 22); do
  sleep 4
  timeout 20 adb exec-out screencap -p > "shots/$i.png"
done
adb logcat -d | grep -iE "chromium|MediaPlayer|AndroidRuntime|movieposter" | tail -300 > shots/log.txt
adb shell dumpsys webviewupdate | grep -i "current webview" >> shots/log.txt

for mode in allow deny; do
  echo "== restart with permission: $mode"
  adb shell appops set $APP SYSTEM_ALERT_WINDOW $mode
  adb reboot
  adb wait-for-device
  for i in $(seq 1 60); do [ "$(adb shell getprop sys.boot_completed | tr -d '\r')" = 1 ] && break; sleep 2; done
  sleep 40
  top
done
