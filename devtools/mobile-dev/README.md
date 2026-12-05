# Local servers for the mobile app

Two OpenPost servers on this machine with test data, for developing the app (`/prj/openpost-app`) and
for testing several connections in it. Local only: nothing here talks to openpost.m42.cx or any other
server, and the regular `data/` folder and its database are never touched.

```bash
devtools/mobile-dev/run.sh          # (re)create both databases, start both servers, seed them (~1.5 min)
devtools/mobile-dev/run.sh status
devtools/mobile-dev/run.sh stop
```

Re-running `run.sh` stops both servers, deletes `.dev-mobile/main` and `.dev-mobile/second` and seeds
them again. Generated media in `.dev-mobile/assets` is kept (delete it to regenerate). `.dev-mobile/` is
git-ignored.

## Servers and accounts

| Server | Address | Login captcha | Accounts | Projects |
|---|---|---|---|---|
| основной | http://localhost:17280 | on (PoW, ~1 s) | `anna@example.com` / `anna-dev-2026` | RestoApp, Доставка |
| | | | `bob@example.com` / `bob-dev-2026` | Кофейня Бориса (Анна её не видит) |
| второй | http://localhost:17281 | off | `anna@example.com` / `anna-second-2026` | Агентство: Пекарня, Агентство: Фитнес |
| | | | `carol@example.com` / `carol-dev-2026` | Студия Кэрол |

On both servers `admin@openpost.io` / `password` is the administrator of the regular demo seed
(`devtools/seedDatabase.ts`, runs on every non-production boot): it sees every project. `viewer@openpost.io`
/ `viewer` has its own «Viewer Sandbox».

The same e-mail on both servers (Анна) is deliberate: the app must keep them as two connections.

From an Android emulator the host is `http://10.0.2.2:17280`; from a phone on the same network use
the machine's LAN address. The web's «Подключить приложение» QR carries the address the browser used.

## Getting a device token

- QR: sign in on the web → avatar menu → «Подключить приложение» (`/profile/app`).
- Shell: `devtools/mobile-dev/login.sh http://127.0.0.1:17280 anna@example.com anna-dev-2026` prints an
  `opm_…` token (solves the captcha if the server asks). Then e.g.

```bash
T=$(devtools/mobile-dev/login.sh http://127.0.0.1:17280 anna@example.com anna-dev-2026)
curl -s localhost:17280/graphql -H "Authorization: Bearer $T" -H 'content-type: application/json' \
  -d '{"query":"{ projects { id name counters { pendingReview tasksOpen needsHelp } } }"}'
```

API reference: `layers/app-openpost-mobile-api/README.md`.

## What is seeded (основной)

Everything except the users goes through the real APIs (GraphQL v2 as the person, `/api/media/upload`,
`/mcp` with worker keys), so the data is what the web shows.

**RestoApp** (Анна):
- audiences «Рестораторы» (ru) and «Restaurant owners» (en); 8 accounts — Telegram, ВКонтакте, Дзен,
  YouTube, Instagram, TikTok, 2ГИС (agent publishes) and Hacker News (only a person publishes);
- topics «Новости продукта», «Кейсы клиентов», «Советы рестораторам»; post types «Новость», «Короткое видео»;
- chunks: text signature, demo link, logo picture, 4-second intro video, brand voice prompt (with format bindings);
- content plans: an active weekly one (Mon, Thu 10:00) and a paused monthly one;
- worker keys «Claude Code — ноутбук Анны» and «Видео-агент»;
- media library: 5 videos (vertical 9:16 clips of 4–15 s and a 30 s 16:9 one; test pattern, running
  timecode, sine tone; H.264/AAC, faststart) and 4 pictures (JPG/PNG);
- publications with variants in **every status**: `draft`, `generating` (Дзен: the agent holds a revise
  task), `pending_review`, `changes_requested`, `approved`, `rejected`, `publishing` (the agent holds the
  publish task, with stages and progress), `scheduled` (platform's delayed posting), `published` (by the
  agent with a screenshot; Hacker News marked published by hand), `failed` (needs a human), `cancelled`;
- revisions: Дзен «Зимнее меню» has 3 (two rounds of changes); YouTube Shorts has 2;
- video notes on «Shorts: кухня изнутри» (YouTube): comment at a moment, text overlay over a segment,
  an area, a chunk, a picture insert — `open`, `done` (with the agent's reply and a shifted moment),
  `declined` (with a reason), an agent question in a thread, and a new open note on revision 2;
- picture marks on «Баннер: акция −20 %» (ВКонтакте): an area, a text mark, a point;
- tasks: `done`, `claimed` with plan + progress + an **open agent question**, `failed` after an
  **answered** question, `cancelled`, a `manual` one for Hacker News, a `pending` generate task with a
  prototype platform, pending revise / publish / verify tasks;
- notifications: `submitted`, `published`, `manual_published`, `publish_failed`, `task_question`,
  `task_failed`, `task_error`.

**Доставка** (Анна): 2 accounts, a picture and a clip, one post published, one waiting for review.
**Кофейня Бориса** (Борис): 2 posts waiting for review, a task with an open question.

**Второй сервер**: three small projects, each with posts waiting for review and media; two of them have
an agent question.

## Environment of the servers

`run.sh` starts each server with `env -i` (nothing inherited) and only:

| Variable | Value |
|---|---|
| `PORT` | 17280 / 17281 |
| `DB_DIALECT`, `DB_STORAGE` | sqlite, `.dev-mobile/<name>/openpost.sqlite` |
| `MEDIA_ROOT` | `.dev-mobile/<name>/media` |
| `VITE_ENV` | `dev` (web pages from sources, no build; HMR runs on the server's own port) |
| `PUBLISHER`, `NOTIFIER`, `PLAN_SCHEDULER` | `off` |
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_PROXY` | empty |
| `TELEGRAM_API_BASE` | `http://127.0.0.1:9` (nothing listens) |
| `HTTP(S)_PROXY` | empty |
| `MCP_ENABLED` | `true` (no `MCP_ADMIN_KEY`; agents use the seeded worker keys) |
| `OPENPOST_SERVER_NAME` | «OpenPost Dev — основной» / «OpenPost Dev — второй» |
| `MOBILE_LOGIN_CAPTCHA` | `on` / `off` |
| `CAPTCHA_POW_DIFFICULTY` | `1000` (ms; `MOBILE_DEV_CAPTCHA_MS` overrides; the production default 3000 takes ~20 s here) |

`NODE_ENV` is unset, so the public development secrets of `devtools/environments.ts` are used. No `.env`
is read (there is none) and no real key is involved.

What was checked so that nothing reaches out:
- the only outbound HTTP in the server code is the Telegram Bot API (`services/publisher/telegram.ts`,
  `services/notify/TelegramNotifier.ts`): the publisher and the notifier are off, no account uses
  `publishMode: openpost`, the bot token is empty and the API base points at a closed local port — so
  even the GraphQL checks (`checkSender`, `publishReadiness`) fail locally;
- background timers: plan scheduler (off), publisher (off), notifier (off), the video sweep (local ffmpeg only),
  the live stream ping (local);
- `adapt` and every other agent-facing feature only create tasks — there is no LLM call in the server;
- adminizer's AI assistant is not configured (`config/adminizer.ts`);
- the seed script refuses any host but localhost and any database outside `.dev-mobile/`.
