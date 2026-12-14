#!/bin/sh
# install-debs KIND: install what image.lock's "fact packages" (KIND deb) or "fact baker-packages" (KIND baker-deb)
# names, from its dated Debian snapshot. It fails unless apt fetches exactly the files the lock's KIND lines pin, each
# with its SHA-256, and installs only those files.
set -eu
kind=$1
lock=/opt/orbit/image.lock
case "$kind" in
  deb) fact=packages ;;
  baker-deb) fact=baker-packages ;;
  *) echo "Expected deb or baker-deb." >&2; exit 2 ;;
esac
snapshot=$(awk '$1 == "fact" && $2 == "debian-snapshot" { print $3 }' "$lock")
packages=$(awk -v f="$fact" '$1 == "fact" && $2 == f { for (i = 3; i <= NF; i++) print $i }' "$lock")
[ -n "$snapshot" ] && [ -n "$packages" ]
sed -i -e "s|http://deb.debian.org/debian-security|http://snapshot.debian.org/archive/debian-security/$snapshot|g" \
  -e "s|http://deb.debian.org/debian\$|http://snapshot.debian.org/archive/debian/$snapshot|g" /etc/apt/sources.list.d/debian.sources
apt-get -o Acquire::Check-Valid-Until=false update
# shellcheck disable=SC2086 # one package a word
apt-get install -y --no-install-recommends --download-only $packages
cd /var/cache/apt/archives
awk -v k="$kind" '$1 == k { print $3 "  " $2 }' "$lock" > ../want.sha256
ls -- *.deb | sort > ../got.names
awk '{ print $2 }' ../want.sha256 | sort > ../want.names
if ! cmp -s ../got.names ../want.names; then
  echo "apt fetched other files than image.lock pins:" >&2
  diff ../want.names ../got.names >&2 || true
  exit 1
fi
sha256sum --check --strict --quiet ../want.sha256
# shellcheck disable=SC2086
apt-get install -y --no-install-recommends --no-download $packages
rm -rf /var/lib/apt/lists/* /var/cache/apt/archives/*.deb ../want.sha256 ../got.names ../want.names
