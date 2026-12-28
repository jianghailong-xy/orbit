#!/bin/sh
# Turns the public homepage on when ORBIT_HOMEPAGE is true (docs/configuration.md); anything else leaves it off.
# The nginx image runs this before nginx starts (/docker-entrypoint.d/). The Dockerfile keeps the prerendered page
# and the robots.txt that invites crawlers out of the web root, so with the setting off nginx has only the SPA shell and
# robots-private.txt to serve.
# On, home.html becomes the root document (nginx.conf `location = /`), and both documents carry the mark that
# public/theme-boot.js and src/lib/publicHome.ts read.
set -e

[ "${ORBIT_HOMEPAGE:-false}" = true ] || exit 0

root=/usr/share/nginx/html
cp /usr/share/orbit/home.html /usr/share/orbit/home-cny.html /usr/share/orbit/robots.txt "$root/"
sed -i 's|<html lang="\([^"]*\)">|<html lang="\1" data-homepage="on">|' "$root/index.html" "$root/home.html" "$root/home-cny.html"
echo "homepage.sh: the public homepage is on"
