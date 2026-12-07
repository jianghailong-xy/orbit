#!/usr/bin/env bash
# Unpack only on the build host. Docker receives the three verified SDK packages.
set -euo pipefail
# This child extracts only public SDK files. The Pod UID must traverse their
# directories even when the publisher uses mode 0700 for its key storage.
umask 022
cache=${ORBIT_ANDROID_DOWNLOAD_CACHE:-${XDG_CACHE_HOME:-$HOME/.cache}/orbit-android}
dest=${1:?usage: fetch-sdk.sh EMPTY_SDK_DIRECTORY}
lock=$(dirname "$0")/sdk.lock
mkdir -p "$cache" "$dest/system-images/android-36/google_apis_playstore"
while read -r digest path; do
  [[ "$digest" != "#" && -n "$digest" ]] || continue
  archive="$cache/${path##*/}"
  if [[ ! -f "$archive" ]]; then
    tmp=$(mktemp "$cache/.download.XXXXXX")
    trap 'rm -f "$tmp"' EXIT
    curl -fsSL --retry 3 "https://dl.google.com/android/repository/$path" -o "$tmp"
    echo "$digest  $tmp" | sha256sum --check --status
    mv "$tmp" "$archive"
    trap - EXIT
  fi
  echo "$digest  $archive" | sha256sum --check --status
  case "$path" in
    sys-img/*) unzip -q "$archive" -d "$dest/system-images/android-36/google_apis_playstore" ;;
    *) unzip -q "$archive" -d "$dest" ;;
  esac
done < "$lock"
grep -qx 'Pkg.Revision=37.2.12' "$dest/emulator/source.properties"
grep -qx 'Pkg.Revision=37.0.1' "$dest/platform-tools/source.properties"
props="$dest/system-images/android-36/google_apis_playstore/x86_64/source.properties"
grep -qx 'Pkg.Revision=7' "$props"
grep -qx 'SystemImage.TagId=google_apis_playstore' "$props"
