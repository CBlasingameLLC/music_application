#!/usr/bin/env bash
#
# The body of a GitHub Release for an APK, printed to stdout.
#
#   release-notes.sh <official|unofficial> <version> <apk sha256> <cert sha256> <commit sha> [run number]
#
# Kept out of the workflow so it can be run, read and tested on its own: a release
# page is the one thing a person reads before installing, and a heredoc buried in
# YAML is where its mistakes would go unseen until somebody installs the app.
#
# The two kinds differ in the one way that matters to the person installing. An
# official release is signed with a key that is kept, so a later release installs
# over it and keeps their data. An unofficial one is signed with a throwaway key:
# nothing can ever update it, and moving to a later release means uninstalling it,
# which deletes everything the app stored.

set -euo pipefail

kind="${1:?official|unofficial}"
version="${2:?version}"
apk_sha="${3:?apk sha256}"
cert_sha="${4:?certificate sha256}"
commit="${5:?commit sha}"
run="${6:-}"
short="${commit:0:7}"
repo_url="https://github.com/CBlasingameLLC/music_application"

case "$kind" in
  official)
    cat <<NOTES
## Install on an Android tablet or phone

1. Download **etude-$version.apk** below, on the device. Tap the .apk under Assets, not "Source code".
2. Open it. Android will ask to allow installs from this source: allow it for the browser or file manager you used. On a Fire tablet this is *Settings → Security & Privacy → Apps from Unknown Sources* (the wording varies slightly between Fire OS versions).
3. Tap **Install**, then **Open**.

Requires Android 7.0 or newer. Étude works with the network off and keeps its data on the device. Updating by installing a newer APK over it keeps your progress; uninstalling removes it, so use *Diagnostics → Export log* first if you want to keep it.

## Verify the download

SHA-256 of the APK:

    $apk_sha

Signing certificate (SHA-256), the same for every release:

    $cert_sha

If a later release shows a different certificate, Android will refuse to install it over this one. That is the check doing its job.

Built from commit $short.
NOTES
    ;;

  unofficial)
    cat <<NOTES
## ⚠ Unofficial trial build: read before installing

This APK is signed with a one-off key that was generated for the build and thrown away. Android only installs an update over an app signed by the **same** key, so:

- **A later release cannot be installed over this one.** To move to it you must uninstall this build first, which **deletes your practice history**. Before uninstalling, export it: **Diagnostics → Export log**.
- Use this build to try the app and to find out whether your device can run it. Don't build up history in it that you'd mind losing.

The permanent, updatable release comes later, signed with a key that is kept.

## Install on a Fire tablet

1. On the tablet, open this page and tap **etude-$version-unofficial.apk** under Assets. (Tap the .apk, not "Source code".)
2. Android asks to allow installs from this source. Allow it for the app you downloaded with. On a Fire tablet: **Settings → Security & Privacy → Apps from Unknown Sources** (wording varies a little between Fire OS versions).
3. Open the downloaded file, tap **Install**, then **Open**.

Requires Android 7.0 or newer. It works with the network off and keeps its data on the device.

## First thing to check

Open **Diagnostics** (link on the Today screen) and read the first rows: *App shell* should say "Étude Android app" and *Engine* should say "new enough".

If the app instead opens to a page titled **"Étude needs a newer web engine"**, the device's WebView is older than Chromium 111, which the app's theme needs. That page prints the version it found; please report it. (One Fire HD 10 on Fire OS 8 reported Chromium 148 under Diagnostics → Engine; this page is for tablets whose engine is older.)

## Verify the download

SHA-256 of the APK:

    $apk_sha

Signing certificate (SHA-256), for this build only:

    $cert_sha

## What it is

Version $version, built by CI from commit $short${run:+ (workflow run $run)}. Before a build like this is published, CI runs the unit tests, the typecheck, the browser smoke and layout suites, and installs the APK on an Android 14 emulator, where the debug build of the same code is driven end to end inside the real WebView: every drill route, reloads and deep links, back navigation, hidden system bars, and data surviving a force-stop. The same APK is also installed on an Android 11 emulator, whose stock WebView is Chromium 83, too old for the theme; there the app is expected to stop at the "needs a newer web engine" page rather than draw a broken screen.

On a Fire tablet, the only reading so far is the engine: one Fire HD 10 on Fire OS 8 reported Chromium 148 under Diagnostics → Engine. The borderless layout, Web MIDI, the microphone prompt and where the share sheet can save the exported log have **not** been confirmed on a tablet yet. That is what this build is for.
NOTES
    ;;

  *)
    echo "kind must be official or unofficial, got '$kind'" >&2
    exit 2
    ;;
esac
