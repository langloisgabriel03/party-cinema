# Used by apk-check.yml, with an emulator running.
set -u
mkdir -p shots
adb shell wm size 1920x1080
adb shell wm density 320
adb install -r android/app/build/outputs/apk/debug/app-debug.apk
adb logcat -c
adb shell am start -W -n io.github.movieposter/.MainActivity
for i in $(seq -w 1 24); do
  sleep 4
  adb exec-out screencap -p > "shots/$i.png"
done
adb logcat -d | grep -iE "chromium|MediaPlayer|AndroidRuntime|movieposter" | tail -300 > shots/log.txt
adb shell dumpsys webviewupdate | grep -i "current webview" >> shots/log.txt
