# OpenPost (NodeKnit + GraphQL + Inertia SSR)

OpenPost — это единое приложение на NodeKnit:

- **backend** на NodeKnit (GraphQL endpoint: `/graphql`, админка adminizer: `/admin`)
- **frontend** — серверно-рендеримый React через Inertia (`@nodeknit/app-inertiajs`),
  отдельный слой `layers/app-openpost-web` (каталог `layers/app-openpost-web/web`).

Каркас как у cloud-panel / unitool-server: app-manager + app-adminizer (5.2) и прикладные слои в `layers/`.

## Подготовка и согласование постов

[План работ](guides/post-plan.md) с очередностью, оценками и критериями приёмки.

[Путь от идеи до публикации](guides/post-workflow.md) описывает текущий процесс и предложения по изменению
превью, типов постов, чанков и сборки видео. [Интерактивный макет](guides/post-demo.html) можно открыть
локально без запуска сервера. [Технический разбор](guides/post-implementation.md) содержит результаты проверок
и сценарии приёмки.

## Устройство

- Приложения находятся автоматически (`layers/` + граф зависимостей в `node_modules`), запускаются те,
  что в `INIT_APPS_TO_ENABLE` (`index.ts`). Порядок монтажа — по `appDependencies`:
  `app-adminizer > app-openpost > app-openpost-web`. `app-graphql` монтируется явно после них:
  схему он строит один раз в `mount()` из того, что слои положили в `customTypes`/`customQueries`/
  `customMutations` и `customResolvers` (GraphQL v2). Автоматического CRUD по моделям нет.
- **Пользователи — системная модель adminizer `UserAP`** (таблица `userap`), своей модели пользователя нет.
  Вход на сайт и в GraphQL — по email или логину с паролем той же учётной записи; хэш — схема adminizer
  `password-hash(login + password + AP_PASSWORD_SALT)`. Связь `Project.owner` → `UserAP` создаётся в
  `mount()` слоя (`ProjectModel.associate`), до регистрации конфигов adminizer.
- **Схема БД — только миграции** (`ORM_ALTER=false`, `USE_MIGRATIONS=true` в `index.ts`) на SQLite и Postgres:
  `layers/app-openpost/migrations/umzug/*.ts`, umzug хранит их как `app-openpost:<name>` — не переименовывать.
  Изменили модель — добавьте миграцию, иначе таблица не изменится.
  `v5_drop_legacy` убирает остатки v1: создаёт ревизию №1 для старых постов, удаляет столбцы
  `post_variants.media_urls` и `publications.statistics`, а таблицы `jobs`, `webhook_subscriptions`,
  `publication_accounts` — только пустые. Непустые остаются (код их не читает, в логе предупреждение);
  удалите их вручную, когда данные не нужны.
- `local_modules/*` — git-сабмодули `github.com/nodeknit/*`. Общие пакеты живут только в корневом
  `node_modules`: `postinstall` удаляет вложенные `local_modules/*/node_modules/@nodeknit`.

Отдельного проекта `./webapp` больше нет — весь веб собирается и рендерится внутри рантайма OpenPost.

## Архитектура фронтенда

- Страницы Inertia (`@inertiajs/react`) рендерятся на сервере (`react-dom/server`) и гидрируются
  на клиенте. Сборка — Vite (client + ssr), отдаётся через `@nodeknit/app-inertiajs`.
- **Данные**: интерфейс получает их только из GraphQL v2 (`/graphql`).
- **Авторизация — httpOnly cookie** `openpost_token` (JWT). Контроллеры и `/graphql`
  читают cookie; вход — форма `POST /auth/login`, выход — `POST /auth/logout`.
- Контроллеры/маршруты страниц: `layers/app-openpost-web/index.ts` (`AppOpenPostFrontend`).

## Требования

- Node.js 20.11+ (используется `import.meta.dirname`)
- npm

## Быстрый старт

> **Внимание.** Быстрый старт — только для локальной разработки. Если `NODE_ENV` не равен
> `production`, при старте создаются пользователи с известными паролями (`admin` / `password`), а при
> пустом `NODE_ENV` секреты берутся из публичных dev-значений. `npm run start` сам `NODE_ENV` не
> выставляет. На доступном из сети сервере задайте `NODE_ENV=production`, свои `SECRET` и
> `AP_PASSWORD_SALT` — без них приложение не запустится. Seed в production не выполняется; если база
> уже запускалась в dev-режиме, начните с пустой или смените пароли тестовых пользователей.

1. Установить зависимости (включая git-сабмодули в `local_modules/`):

```bash
git submodule update --init --recursive
npm install
```

2. Создать `.env` из примера:

```bash
cp .env.example .env
```

3. Сборка фронтенда (client + ssr) и запуск:

```bash
npm run build:frontend
npm run start
```

Сервис поднимется на `http://127.0.0.1:17280`:
- приложение: `/` (требует входа), страница входа: `/login`
- GraphQL: `/graphql`
- админка: `/admin`
- health: `/health`

При старте (кроме `NODE_ENV=production`) выполняется сидинг тестовых данных (`devtools/seedDatabase.ts`).
База по умолчанию — SQLite `./data/openpost.sqlite`, схема создаётся миграциями при первом запуске.

## Режим разработки (SSR + HMR)

```bash
npm run dev
```

`npm run dev` поднимает рантайм с `VITE_ENV=dev`: Vite работает в middleware-режиме с HMR,
фронтенд пересобирать вручную не нужно.

## Тестовый вход

После старта доступны seeded-пользователи (учётные записи adminizer):
- `admin@openpost.io` (логин `admin`) / `password` — администратор, в т.ч. админки `/admin`
- `viewer@openpost.io` (логин `viewer`) / `viewer`

Админка `/admin` требует входа (логин adminizer + PoW-капча).

## Полезные команды

```bash
# рантайм (SSR + бэкенд)
npm run dev            # dev-режим с Vite HMR (VITE_ENV=dev)
npm run start          # прод-режим (использует собранный фронтенд)

# фронтенд
npm run build:frontend         # client + ssr
npm run build:frontend:client
npm run build:frontend:ssr

# модули local_modules/* (запускается и в predev/prestart/prebuild)
npm run build:modules

# типчек бэкенда
npm run build          # tsc --noEmit
```

## Структура

```
index.ts                   # бутстрап: поиск приложений, монтаж, app-graphql, Vite dev
config/                    # adminizer, db
devtools/                  # seedDatabase, dev-переменные окружения
layers/app-openpost/       # домен (appId app-openpost)
  index.ts                 # модели, миграции, GraphQL-типы, adminizer-конфиги
  migrations/              # umzug-миграции слоя
  models/                  # Project, Account, Publication, PostVariant, ...
  services/
    AuthService.ts         # вход по UserAP, JWT, cookie/Bearer
    workflow/              # WorkflowService: статусы вариантов, ревизии, журнал, задания агента
    media/ scheduler/ publisher/ notify/ workerKeys.ts
  graphql/auth.ts          # login, loginWithTelegram, currentUser
  graphql/v2/              # единственный API интерфейса
  mcp/                     # API агента (/mcp, ключ только в заголовке)
layers/app-openpost-web/   # веб (appId app-openpost-web)
  index.ts                 # AppOpenPostFrontend: Inertia-страницы, guard, /auth/login|logout, редиректы со старых адресов
  v2pages/                 # регистрация экранов (g1/g2/g3)
  web/                     # Vite-проект фронтенда
    vite.config.ts
    src/
      app.tsx              # клиентская точка (createInertiaApp + hydrateRoot)
      ssr.tsx              # серверный рендер (renderPage)
      pages/               # Login, NotFound, v2/* — единственный интерфейс
      components/ui/ components/v2/ v2/ lib/
```

## Внешний агент

Как подключить агента (ключ, MCP, цикл «взять задание → отправить на проверку → опубликовать»): [AGENT-GUIDE.md](AGENT-GUIDE.md).

Подключить ChatGPT (плагин через MCP и OAuth): [CHATGPT.md](CHATGPT.md).

## Переменные окружения

См. `.env.example`. Ключевые:
- `PORT` — порт рантайма (по умолчанию `17280`)
- `DB_DIALECT` / `DB_STORAGE` (sqlite) или `DB_*` (postgres)
- `SECRET` — секрет app-manager (в production обязателен)
- `JWT_SECRET`, `JWT_EXPIRES_IN` — подпись токенов входа (без `JWT_SECRET` используется `SECRET`)
- `AP_PASSWORD_SALT` — соль паролей adminizer (в production обязательна)
- `TELEGRAM_BOT_TOKEN` — уведомления и вход из Telegram Mini App (подпись `initData` проверяется)
- `INIT_APPS_TO_ENABLE`, `ORM_ALTER`, `USE_MIGRATIONS` — значения по умолчанию в `index.ts`
- `VITE_ENV=dev` — включает Vite HMR (выставляется автоматически в `npm run dev`)

## Лицензия

[MIT](LICENSE)
