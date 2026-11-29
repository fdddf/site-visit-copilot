#!/bin/sh
# Renders without sound: ./render.sh [composition id …], by default both films. Single scenes: ./render.sh 5min-08-risk
# Needs the recordings in public/footage (not in the repository). Output: out/video/film-<cut>-silent.mp4
set -e
cd "$(dirname "$0")"
node prepare.mjs
OUT=../../out/video/animations
mkdir -p "$OUT/bundle" "$OUT/5min" "$OUT/2min"
npx remotion bundle src/index.tsx --out-dir "$OUT/bundle" --log=error
[ $# -gt 0 ] || set -- film-2min film-5min
for id in "$@"; do
  case "$id" in film-*) target="../../out/video/$id-silent.mp4" ;; *) target="$OUT/${id%%-*}/${id#*-}.mp4" ;; esac
  npx remotion render "$OUT/bundle" "$id" "$target" --muted --crf=17 --concurrency=6 --log=error ${BROWSER:+--browser-executable "$BROWSER"}
  echo "$id"
done
