#!/bin/sh
# Starts a built image on an empty SQLite database and checks that it serves requests.
# Usage: sh devtools/smokeImage.sh <image>
set -eu

image="$1"
name="openpost-smoke-$$"
trap 'docker rm -f -v "$name" >/dev/null 2>&1 || true' EXIT

docker run -d --name "$name" -p 127.0.0.1::17280 \
  -e AP_PASSWORD_SALT=smoke -e SECRET=smoke-secret -e JWT_SECRET=smoke-jwt-secret \
  "$image" >/dev/null
url="http://$(docker port "$name" 17280/tcp | head -n 1)"

ok=
for _ in $(seq 1 60); do
  if curl -fsS -o /dev/null "$url/health" 2>/dev/null; then ok=1; break; fi
  sleep 2
done
docker logs "$name" 2>&1 | tail -n 60
[ -n "$ok" ] || { echo "smoke: /health did not answer" >&2; exit 1; }

expect() {
  code=$(curl -s -o /dev/null -w '%{http_code}' "$url$1")
  echo "smoke: GET $1 -> $code"
  [ "$code" = "$2" ] || { echo "smoke: expected $2" >&2; exit 1; }
}

# Server-rendered sign-in page and its client bundle.
page=$(curl -fsS "$url/login")
echo "$page" | grep -q '<form' || { echo "smoke: /login is not server-rendered" >&2; exit 1; }
expect /login 200
expect /openpost-assets/app.js 200
expect / 302
expect /favicon.ico 200
curl -fsS -H 'content-type: application/json' -d '{"query":"{__typename}"}' "$url/graphql" \
  | grep -q __typename || { echo "smoke: /graphql did not answer" >&2; exit 1; }
echo "smoke: ok"
