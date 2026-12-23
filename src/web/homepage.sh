#!/bin/sh
# Turns the public homepage on when ORBIT_HOMEPAGE is true (docs/configuration.md); anything else leaves it off.
# The nginx image runs this before nginx starts (/docker-entrypoint.d/). The Dockerfile keeps the prerendered page
# out of the web root, so with the setting off there is nothing for nginx to serve but the SPA shell.
# On, home.html becomes the root document (nginx.conf `location = /`), and both documents carry the mark that
# public/theme-boot.js and src/lib/publicHome.ts read.
set -e

[ "${ORBIT_HOMEPAGE:-false}" = true ] || exit 0

root=/usr/share/nginx/html
cp /usr/share/orbit/home.html "$root/home.html"
sed -i 's|<html lang="en">|<html lang="en" data-homepage="on">|' "$root/index.html" "$root/home.html"
echo "homepage.sh: the public homepage is on"
