#!/bin/bash
# npm start: runs Resume Studio in the background, in Docker. Nothing opens on your screen except the page.
set -e
cd "$(dirname "$0")"
fail() { echo "$1"; exit 1; }
# a value from .env, without its quotes; one already set in the shell wins, as in Docker Compose
val() { if [ -n "${!1}" ]; then echo "${!1}"; else sed -n "s/^$1=//p" .env | tail -1 | sed -E "s/[[:space:]]+#.*$//; s/^[\"'](.*)[\"']$/\1/"; fi; }
command -v docker >/dev/null || fail "Install Docker Desktop first: https://www.docker.com/products/docker-desktop"
docker info >/dev/null 2>&1 || { echo "Starting Docker..."; docker desktop start; }
[ -f .env ] || fail "Copy studio/.env.example to studio/.env and fill it in first. README.md explains each step."
[ "$1" = stop ] && { docker compose stop; exit; }
[ -f ../resume_db.json ] || fail "Copy examples/resume_db.json to resume_db.json and put your own facts in it first."
[ -n "$(val GOOGLE_SHEET_ID)" ] || fail "Set GOOGLE_SHEET_ID in studio/.env first."
{ [ -n "$(val GOOGLE_CLIENT_EMAIL)" ] && [ -n "$(val GOOGLE_PRIVATE_KEY)" ]; } || [ -f data/google-service-account.json ] || fail "Set GOOGLE_CLIENT_EMAIL and GOOGLE_PRIVATE_KEY in studio/.env first."

export PORT="$(val PORT)"; PORT="${PORT:-4848}"; url="http://127.0.0.1:$PORT"
save="$(val RESUME_SAVE_DIR)"; save="${save:-../tailored}"; save="${save/#\~/$HOME}"
mkdir -p "$save" data/fonts; export HOST_SAVE_DIR="$(cd "$save" && pwd)" HOST_REPO="$(cd .. && pwd)"
if [ "$PORT" != 4848 ]; then echo "globalThis.STUDIO_PORT = $PORT;" > extension/port.js; else rm -f extension/port.js; fi
# On a Mac, use its own fonts so resumes look the same everywhere. Elsewhere the image's matching free fonts are used.
for f in "Times New Roman" Arial; do for s in "" " Bold" " Italic" " Bold Italic"; do cp -n "/System/Library/Fonts/Supplemental/$f$s.ttf" data/fonts/ 2>/dev/null || true; done; done
tz="$(readlink /etc/localtime | sed 's|.*/zoneinfo/||' || true)"; [ -z "$tz" ] || export TZ="$tz"
docker compose up -d --build --quiet-pull
for _ in $(seq 60); do curl -fs -o /dev/null "$url" && break; sleep 0.5; done
curl -fs -o /dev/null "$url" || { docker compose logs --tail 20; exit 1; }
echo "Resume Studio is ready at $url. You can close this window."
[ "$1" = --no-open ] || { command -v open >/dev/null && open "$url"; } || xdg-open "$url" 2>/dev/null || true
