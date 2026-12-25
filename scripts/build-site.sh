#!/bin/sh
# Copies only what the site needs into dist/, which Cloudflare Pages publishes (docs/HOSTING-SETUP.md).
# The server code, the setup guides and the rest of the repository stay private.
# A new file that the site loads must be added here (and to ASSETS in sw.js, to work offline).
set -eu
cd "$(dirname "$0")/.."
rm -rf dist
mkdir -p dist/accounts dist/projects dist/protocols dist/docs
cp index.html ./*.js manifest.webmanifest favicon.ico users-auth.json dist/
cp accounts/consultant-accounts.json dist/accounts/
cp projects/drive-projects.json dist/projects/
cp protocols/drive-protocols.json dist/protocols/
cp docs/logo.png docs/letterhead.jpg docs/blank-template.docx dist/docs/
cp -R icons vendor dist/
# Without a 404.html, Pages answers every missing file with index.html and status 200.
printf '<!DOCTYPE html><html lang="he" dir="rtl"><meta charset="utf-8"><title>404</title><p>הדף לא נמצא. <a href="/">לכניסה לפורטל</a></p></html>\n' > dist/404.html
# Search engines should not list the portal.
printf '/*\n  X-Robots-Tag: noindex\n' > dist/_headers
# Every file the service worker keeps for offline use must be there: one missing file stops its installation.
sed -n "/^const ASSETS/,/^];/s/^ *'\.\/\(.*\)',\$/\1/p" sw.js | while read -r f; do
  [ -z "$f" ] || [ -f "dist/$f" ] || { echo "missing in dist: $f" >&2; exit 1; }
done
echo "dist/ is ready: $(find dist -type f | wc -l) files"
