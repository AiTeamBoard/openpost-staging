#!/usr/bin/env bash
# Two LOCAL OpenPost servers with test data for the mobile app (README.md next to this file).
#
#   devtools/mobile-dev/run.sh [start]   reset both dev databases, start both servers, seed them
#   devtools/mobile-dev/run.sh stop      stop both servers
#   devtools/mobile-dev/run.sh status    show what runs
#
# Everything lives in .dev-mobile/ (git-ignored); data/ and its database are never touched.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
DEV="$ROOT/.dev-mobile"
TSX="$ROOT/node_modules/.bin/tsx"
NAMES=(main second)
declare -A PORT=([main]=17280 [second]=17281)
declare -A TITLE=([main]="OpenPost Dev — основной" [second]="OpenPost Dev — второй")
declare -A CAPTCHA=([main]=on [second]=off)

pid_of() { local f="$DEV/$1/server.pid"; [ -f "$f" ] && cat "$f" || true; }
alive() { local pid; pid="$(pid_of "$1")"; [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; }

stop_one() {
  local name="$1" pid
  pid="$(pid_of "$name")"
  if [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; then
    # The server was started with setsid: its process group id is its pid.
    kill -TERM -- "-$pid" 2>/dev/null || kill -TERM "$pid" 2>/dev/null || true
    for _ in $(seq 1 30); do kill -0 "$pid" 2>/dev/null || break; sleep 0.2; done
    kill -KILL -- "-$pid" 2>/dev/null || true
    echo "stopped $name (pid $pid)"
  fi
  rm -f "$DEV/$name/server.pid"
}

start_one() {
  local name="$1" port="${PORT[$1]}" dir="$DEV/$1"
  if curl -s -m 1 "http://127.0.0.1:$port/health" >/dev/null 2>&1; then
    echo "port $port is busy (another server?) — stop it first" >&2
    exit 1
  fi
  mkdir -p "$dir/media"
  # A clean environment: only what the server needs, nothing inherited that could point at real services.
  (
    cd "$ROOT"
    exec env -i \
      HOME="$HOME" PATH="$PATH" LANG="${LANG:-C.UTF-8}" TERM=dumb \
      PORT="$port" \
      VITE_ENV=dev \
      DB_DIALECT=sqlite DB_STORAGE="$dir/openpost.sqlite" DB_LOGGING=false \
      MEDIA_ROOT="$dir/media" \
      PUBLISHER=off NOTIFIER=off PLAN_SCHEDULER=off \
      TELEGRAM_BOT_TOKEN= TELEGRAM_API_BASE=http://127.0.0.1:9 TELEGRAM_PROXY= \
      HTTP_PROXY= HTTPS_PROXY= http_proxy= https_proxy= \
      MCP_ENABLED=true \
      OPENPOST_SERVER_NAME="${TITLE[$name]}" \
      MOBILE_LOGIN_CAPTCHA="${CAPTCHA[$name]}" CAPTCHA_POW_DIFFICULTY="${MOBILE_DEV_CAPTCHA_MS:-1000}" \
      setsid "$TSX" --tsconfig tsconfig.runtime.json index.ts >"$dir/server.log" 2>&1 < /dev/null &
    echo $! >"$dir/server.pid"
  )
  for _ in $(seq 1 120); do
    if curl -s -m 1 "http://127.0.0.1:$port/health" >/dev/null 2>&1; then return 0; fi
    if ! alive "$name"; then echo "$name failed to start; see $dir/server.log" >&2; tail -30 "$dir/server.log" >&2; exit 1; fi
    sleep 0.5
  done
  echo "$name did not answer /health in 60 s; see $dir/server.log" >&2
  exit 1
}

status() {
  for name in "${NAMES[@]}"; do
    if alive "$name"; then echo "$name: running, pid $(pid_of "$name"), http://127.0.0.1:${PORT[$name]}"; else echo "$name: stopped"; fi
  done
}

case "${1:-start}" in
  stop)
    for name in "${NAMES[@]}"; do stop_one "$name"; done
    ;;
  status)
    status
    ;;
  start)
    for name in "${NAMES[@]}"; do stop_one "$name"; done
    "$ROOT/devtools/mobile-dev/assets.sh" "$DEV/assets"
    for name in "${NAMES[@]}"; do
      # Only the dev servers' own folders are reset.
      rm -rf -- "${DEV:?}/$name"
      echo "starting $name on :${PORT[$name]} …"
      start_one "$name"
      (cd "$ROOT" && AP_PASSWORD_SALT=FIXTURE "$TSX" --tsconfig tsconfig.runtime.json devtools/mobile-dev/seed.ts \
        --base "http://127.0.0.1:${PORT[$name]}" --db "$DEV/$name/openpost.sqlite" --profile "$name" --assets "$DEV/assets")
    done
    cat <<EOF

OpenPost dev servers are running (local only, test data):

  основной  http://localhost:17280        about: http://localhost:17280/api/mobile/about   (captcha on)
            anna@example.com / anna-dev-2026   — RestoApp, Доставка
            bob@example.com  / bob-dev-2026    — Кофейня Бориса
  второй    http://localhost:17281        about: http://localhost:17281/api/mobile/about   (captcha off)
            anna@example.com / anna-second-2026 — Агентство: Пекарня, Агентство: Фитнес
            carol@example.com / carol-dev-2026  — Студия Кэрол
  both: admin@openpost.io / password (administrator, sees every project)

  QR for the app: sign in on the web → avatar menu → «Подключить приложение» (/profile/app)
  device token from the shell: devtools/mobile-dev/login.sh http://127.0.0.1:17280 anna@example.com anna-dev-2026

  logs:  $DEV/main/server.log  $DEV/second/server.log
  stop:  devtools/mobile-dev/run.sh stop      (re-run start to reset and reseed)
EOF
    ;;
  *)
    echo "usage: $0 [start|stop|status]" >&2
    exit 2
    ;;
esac
