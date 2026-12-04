#!/usr/bin/env bash
#
# Installs the APKs on a running Android emulator and meets the app the way a
# person would. Run by .github/workflows/android.yml inside an emulator; also
# usable against a tablet on a cable (`adb devices` shows one device).
#
#   emulator-test.sh <dir containing etude-*-debug.apk and etude-*.apk>
#
# Two builds, two jobs. The *debug* build can be attached to from outside (its
# WebView is inspectable), so it carries the real assertions: it is driven with
# the same suite the desktop uses, then force-stopped and relaunched to prove its
# data survives. The *release* build is the file people actually download and is
# deliberately not inspectable, so it gets what can be checked from outside: it
# installs, it reaches the foreground, it does not crash, and a screenshot of what
# it drew is kept.

set -uo pipefail

dist="${1:?usage: emulator-test.sh <apk dir>}"
app=app.etude.practice
activity="$app/.MainActivity"
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
web="$here/../../web"
shots="$web/e2e-artifacts/native"
mkdir -p "$shots"

debug_apk="$(ls "$dist"/*-debug.apk | head -1)"
release_apk="$(ls "$dist"/*.apk | grep -v -- '-debug\.apk$' | head -1)"
failed=0
step() { printf '\n######## %s\n' "$*"; }
fail() { echo "  FAIL  $*"; failed=1; }
launch() { adb shell am start -W -n "$activity" | grep -E "Status|Activity|TotalTime|Error"; }

# The whole log, from the start, for anyone who needs to read what led up to a
# failure. Kept as an artifact: on a failure the useful line is rarely the last.
adb logcat -c
adb logcat -v threadtime -b all > "$shots/logcat.txt" 2>&1 &
logcat_pid=$!
trap 'kill "$logcat_pid" 2>/dev/null || true' EXIT

# What the device was doing when something went wrong. A CI emulator is slow and
# shared, and the failures that matter on it ("the page is 0x0", "the target
# closed") look the same whether the app is at fault or the emulator is, until
# the foreground window, the activity state and the app's own log lines are read
# beside them. Kept as an artifact, and the useful lines echoed into the log.
diagnose() {
  local label="$1" out="$shots/diagnostics-$1.txt"
  {
    echo "## foreground"
    adb shell dumpsys window | grep -E "mCurrentFocus|mFocusedApp|mInputMethodTarget|isKeyguardShowing|mScreenOn|screenState" | head -8
    echo "## activities"
    adb shell dumpsys activity activities | grep -E "ResumedActivity|mFocusedApp|topResumedActivity|state=" | head -12
    echo "## process"
    adb shell pidof "$app" || echo "(no process)"
    # Why the OS says the app's last process ended: CRASH, CRASH_NATIVE, LOW_MEMORY,
    # USER_REQUESTED (force-stop), SIGNALED, ... This is the line that turns "the
    # process is gone" into a cause.
    echo "## how the last processes ended (ApplicationExitInfo)"
    adb shell dumpsys activity exit-info "$app" 2>/dev/null | grep -E "reason=|description=|timestamp=|pid=|status=" | head -24
    # Who ended it, from the activity manager's own event log. A process that
    # vanishes with nothing in the crash buffer was killed, and this names the killer
    # ("stop <app> due to from pid", "depends on provider <p> in dying proc <q>",
    # "low memory"). It is where the last mystery of this kind was solved.
    echo "## what the activity manager says about the app"
    adb logcat -b events -d 2>/dev/null | grep -E "am_kill|am_proc_died|am_crash|am_anr|am_low_memory" | grep -E "$app|low_memory" | tail -12
    # The crash ring buffer holds Java crashes and native ones ("Fatal signal 11")
    # alike. A plain `logcat -d` tail on a chatty emulator has usually scrolled past.
    # Who is connected to Play services' fonts provider. If the app is a client the
    # connection is listed here, and so is the reason a death of Play services would
    # take the app with it.
    echo "## clients of the fonts provider"
    adb shell dumpsys activity providers 2>/dev/null | grep -A14 "FontsProvider" | grep -E "FontsProvider|client=|proc=|stable|unstable" | head -12
    echo "## crash buffer"
    adb logcat -b crash -d 2>/dev/null | tail -60
    echo "## memory"
    adb shell dumpsys meminfo "$app" 2>/dev/null | grep -E "TOTAL|Native Heap|Dalvik Heap" | head -4
    adb shell cat /proc/meminfo | grep -E "MemAvailable|MemTotal"
    echo "## log (this app, the WebView, the activity manager)"
    adb logcat -d -t 600 | grep -E "etude|chromium|AndroidRuntime|ActivityManager|ANR|lowmemorykiller|WindowManager" | tail -60
  } > "$out" 2>&1
  adb exec-out screencap -p > "$shots/screen-$label.png" 2>/dev/null
  echo "  info  diagnostics kept: $(basename "$out"), screen-$label.png"
  grep -E "^## |mCurrentFocus|ResumedActivity|no process|ANR|lowmemorykiller|FATAL" "$out" | head -20
}

step "device"
# Google Play services is not what is under test, and on this emulator it dies at
# random. Android kills every client of a content provider when the process hosting
# it dies, and the app is one: the activity manager's log says "Killing
# app.etude.practice: depends on provider com.google.android.gms/.fonts.provider.
# FontsProvider in dying proc com.google.android.gms.persistent", a few seconds after
# a launch, with nothing in the crash buffer. The app's WebView looks fonts up
# through that provider when Play services is there, which is the case on this image
# and not on a Fire tablet, which has none. So the image's Play services is switched
# off before anything runs, which also makes the emulator closer to the tablet.
if adb shell pm list packages com.google.android.gms | grep -q 'package:com.google.android.gms$'; then
  adb shell pm disable-user --user 0 com.google.android.gms 2>&1 | tail -1
  adb shell am force-stop com.google.android.gms
  sleep 3
  adb shell pm list packages -d | grep -E 'com.google.android.gms$' | sed 's/^/  disabled: /'
fi
# Nothing that can cover the app or turn the screen off during a run: crash and
# ANR dialogs take focus on a slow emulator, and a locked or dark screen makes a
# WebView report a 0x0 viewport.
adb shell settings put global hide_error_dialogs 1 >/dev/null 2>&1 || true
# Android shows "Viewing full screen" the first time an app hides the bars, and
# keeps showing it until it is dismissed. A person taps "Got it"; a test would be
# left with a system window holding focus. Mark it as already seen.
adb shell settings put secure immersive_mode_confirmations confirmed >/dev/null 2>&1 || true
adb shell input keyevent KEYCODE_WAKEUP
adb shell wm dismiss-keyguard >/dev/null 2>&1 || true
# A CI emulator draws in software, and a 2560x1600 surface is four times the
# pixels of the 1280x800 the app is designed around. Shrinking the display to that
# size at mdpi keeps the layout in CSS pixels exactly what a Fire HD 10 gets (1280
# by 800), and makes everything the WebView draws a quarter as expensive.
adb shell wm size 1280x800 >/dev/null
adb shell wm density 160 >/dev/null
# The display change is applied asynchronously; launching into the middle of it is
# how an activity ends up laid out twice.
sleep 4
adb shell input keyevent KEYCODE_HOME
echo "android $(adb shell getprop ro.build.version.release | tr -d '\r') (API $(adb shell getprop ro.build.version.sdk | tr -d '\r')), $(adb shell getprop ro.product.model | tr -d '\r')"
# The engine the app will run on, as the OS reports it.
adb shell dumpsys webviewupdate | grep -E "Current WebView package|WebView packages" | head -3 | tr -d '\r'
adb shell wm size | tr -d '\r'
adb shell wm density | tr -d '\r'

step "debug build: install and launch"
adb uninstall "$app" >/dev/null 2>&1 || true
adb install -r "$debug_apk" || { fail "debug APK did not install"; exit 1; }
adb logcat -c
launch

step "debug build: the same suite the desktop runs, against the real WebView"
( cd "$web" && TARGET=android node e2e/native.mjs ) || { fail "native suite failed"; diagnose suite; }

step "debug build: force-stop, relaunch, is the data still there"
adb shell am force-stop "$app"
# Wait until the process is really gone before starting another: a launch that
# overlaps the old process's last moments is a different test.
for _ in $(seq 1 20); do adb shell pidof "$app" >/dev/null 2>&1 || break; sleep 0.5; done
sleep 2
launch
( cd "$web" && TARGET=android PHASE=read node e2e/native.mjs ) || { fail "data did not survive a restart"; diagnose restart; }

step "debug build: anything the app logged as an error"
# Capacitor logs through the "Capacitor" tag; Chromium's console reaches logcat as
# "chromium". Print the errors rather than fail on them: the suite already fails
# on the ones that matter, and a platform can log a warning of its own.
adb logcat -d -s Capacitor:E chromium:E AndroidRuntime:E | tail -20 || true
if adb logcat -d | grep -E "FATAL EXCEPTION|Process: $app" ; then fail "the debug build crashed"; fi

step "release build: install and launch"
adb uninstall "$app" >/dev/null 2>&1 || true
adb install "$release_apk" || { fail "release APK did not install"; exit 1; }
adb logcat -c
launch
sleep 10

if adb shell dumpsys activity activities | grep -E "ResumedActivity" | grep -q "$app"; then
  echo "  ok    the release build is in the foreground"
else
  fail "the release build is not in the foreground"
  adb shell dumpsys activity activities | grep -E "ResumedActivity" | head -3
fi
if adb shell pidof "$app" >/dev/null; then echo "  ok    its process is alive"; else fail "its process is gone"; fi
if adb logcat -d | grep -E "FATAL EXCEPTION|Process: $app"; then
  fail "the release build crashed"
else
  echo "  ok    no crash in the log"
fi
adb exec-out screencap -p > "$shots/release-launch.png" && echo "  info  screenshot kept: release-launch.png"

step "summary"
if [ "$failed" -ne 0 ]; then echo "emulator checks FAILED"; exit 1; fi
echo "emulator checks passed"
