#!/bin/sh
# Renders all scenes without sound: ./render.sh [composition id …]
# Each clip is exactly as long as its part of the voice-over. Output: out/video/animations/<cut>/<scene>.mp4
set -e
cd "$(dirname "$0")"
node prepare.mjs
OUT=../../out/video/animations
mkdir -p "$OUT/bundle" "$OUT/5min" "$OUT/2min"
npx remotion bundle src/index.tsx --out-dir "$OUT/bundle" --log=error
[ $# -gt 0 ] || set -- $(npx remotion compositions "$OUT/bundle" --quiet ${BROWSER:+--browser-executable "$BROWSER"})
[ $# -gt 0 ] || { echo "No compositions found" >&2; exit 1; }
for id in "$@"; do
  npx remotion render "$OUT/bundle" "$id" "$OUT/${id%%-*}/${id#*-}.mp4" --muted --crf=16 --concurrency=4 --log=error ${BROWSER:+--browser-executable "$BROWSER"}
  echo "$id"
done
