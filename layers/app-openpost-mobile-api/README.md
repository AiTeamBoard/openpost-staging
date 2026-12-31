# app-openpost-mobile-api — подключение приложения OpenPost

Слой, через который мобильное / wasm-приложение OpenPost подключается к серверу. Он отвечает только за
**подключение**: вход, токен устройства, QR, устройства, подписанные ссылки на медиа, CORS. **Данные — через
существующий GraphQL v2** (`/graphql`, `/graphql/live`), тот же, что у веба: токен устройства принимается там
наравне с веб-сессией (одна правка в ядре — `AuthService.registerTokenResolver`).

Токен устройства равен человеку: он видит проекты человека и **может согласовывать**. Поэтому для токенов и
кодов подключения **нет MCP-инструментов** (сознательное исключение из правила «всё доступно агенту»), а
коды и список устройств в вебе работают только с веб-сессией (cookie).

Включение: `app-openpost-mobile-api` в `INIT_APPS_TO_ENABLE` (по умолчанию в `index.ts`). Миграция:
`app-openpost-mobile-api:mobile_devices` (таблицы `mobile_devices`, `mobile_pairing_codes`, id — UUIDv7).

## Протокол

Версия протокола — **1**. Префикс — `/api/mobile`. Каждый ответ:

```json
{ "result": { … } }
{ "error": { "code": "invalid_credentials", "message": "Неверный логин или пароль", "retryable": false } }
```

Заголовки ответа: `X-Mobile-Protocol: 1`, `Cache-Control: no-store`; у `rate_limited` — `Retry-After` (секунды).
`message` можно показывать человеку как есть; язык — `?lang=en` или `Accept-Language` (по умолчанию русский).

| `code` | HTTP | когда |
|---|---|---|
| `unauthorized` | 401 | нет токена, токен неизвестен, отозван (выход, «Отключить», смена пароля) |
| `invalid_credentials` | 401 | неверный логин или пароль |
| `invalid` | 400 | не хватает полей |
| `captcha_invalid` | 400 | капча не решена / устарела (`retryable: true`: взять новую) |
| `invalid_code` | 400 | код подключения неверный, использован или истёк |
| `forbidden`, `https_required` | 403 | в проде вход только по https (`MOBILE_API_ALLOW_HTTP=true` отключает) |
| `not_found` | 404 | нет метода / файла (или файл чужого проекта) |
| `rate_limited` | 429 | слишком много попыток (вход: 10 неудач на адрес+логин за 15 мин; код: 20 на адрес) |
| `internal` | 500 | |

### Маршруты

| Маршрут | Токен | Что делает |
|---|---|---|
| `GET /about` | нет | `{name, product: "openpost", version, protocolVersion, url, captcha, graphql, live, assistant, push, postWorkflow}` — `assistant`: на сервере включён ассистент, `push`: у сервера есть ключ FCM (аддитивные поля, версия протокола прежняя) |
| `GET /auth/challenge` | нет | `{task: number[] \| null}` — PoW-капча adminizer (`crypto-puzzle`); `null`, если выключена |
| `POST /auth/login` | нет | `{login, password, captchaSolution?, device}` → ответ входа |
| `POST /auth/pair` | нет | `{code, device}` → ответ входа (код из QR или введённый руками) |
| `POST /auth/logout` | да | удаляет устройство → `{ok: true}` |
| `PUT /devices/me/push` | да | `{token}` — FCM-токен этой установки → `{ok, enabled}` (`enabled: false` — на сервере нет ключа FCM; токен всё равно сохраняется) |
| `DELETE /devices/me/push` | да | перестать присылать уведомления на это устройство (вход остаётся) → `{ok: true}` |
| `GET /me` | да | `{user, rights, device, projects, server}` |
| `GET /media/:id/url?variant=original\|preview\|storyboard\|play` | да | подписанная ссылка для плеера: `{url, path, expiresAt, variant, mimeType, kind}`; `play` — лёгкая копия, если она готова, иначе оригинал; `variant` в ответе — что подписано на самом деле |
| `GET /live/url` | да | подписанная ссылка на `/graphql/live` для `EventSource` браузера |
| `POST /assistant/session` | да | первый вопрос ассистенту — можно ли этому человеку и где маршруты: `{transport: "mobile-proxy", model, title, base}` (см. «Ассистент») |
| `GET/POST/DELETE /assistant/agent/<маршрут>` | да | маршруты агента для чата (статус, история, диалоги, запуск, SSE) от имени человека; ответы агента как есть (см. «Ассистент») |

`device = {name: "Pixel 8", platform: "android" | "ios" | "web" | "desktop", appVersion?: "0.1.0"}`.
`login` — e-mail или логин adminizer. `captchaSolution` — строка, которую вернул `Puzzle.solve(Uint8Array.from(task))`;
задание привязано к адресу клиента. `MOBILE_LOGIN_CAPTCHA=off` выключает капчу (тогда `task: null`), сложность —
`CAPTCHA_POW_DIFFICULTY` (мс, по умолчанию 3000).

Ответ входа (`/auth/login`, `/auth/pair`) — токен показывается **один раз**:

```json
{ "result": {
  "token": "opm_…", "deviceId": "0193…", "protocolVersion": 1,
  "server": { "name": "OpenPost", "url": "https://post.example.com", "version": "…" },
  "user": { "id": 7, "login": "anna", "email": "anna@example.com", "name": "Анна", "timezone": "Europe/Moscow", "language": "ru", "isAdministrator": false },
  "projects": [ { "id": "0193…", "name": "RestoApp", "timezone": "Europe/Moscow", "own": true } ]
} }
```

Экран «Подтверждение подключения» берёт аккаунт и проекты из этого ответа; если человек отказался —
`POST /auth/logout` с полученным токеном.

`GET /me`: `rights = {approve: true, allProjects, administrator}` (администратор видит все проекты сервера),
`device = {id, name, platform, appVersion, connectedVia: "password" | "pairing", connectedAt, lastSeenAt}`.

### Согласование и адаптация

Проверяйте `GET /api/mobile/about` отдельно для каждого сервера. При `postWorkflow >= 1` доступны проверка адресата в `publishReadiness.targetReview`, сохранение с `expectedRevisionId` и `expectedTargetVersion`, а также адаптация по версии предпросмотра. Версия протокола остаётся равной 1. Признак не даёт дополнительных прав на проект.

Перед утверждением сверьте текущий вариант, его формат, адресата, время и открытые замечания. Если сервер вернул `targetReview`, покажите `label` редактору. После явного подтверждения сохраните правку с `expectedTargetVersion` из `targetReview.version`. Согласование новой версии выполняется отдельно.

Для адаптации верните в `adaptVariant` те же публикацию, аккаунт и формат, `variantId` из `adaptPlan.source.variantId` и `expectedPlanVersion` из `adaptPlan.version`. При конфликте перечитайте данные. Отсутствие признака на старом сервере или ошибка чтения не разрешают повторить запись без проверок.

## Токен устройства

- Формат: `opm_` + 43 символа base64url (32 случайных байта). На сервере хранится только sha256.
- Передаётся только в заголовке: `Authorization: Bearer opm_…`. Работает для `/graphql`, `/graphql/live`,
  `/media/…`, `POST /api/media/upload` и `/api/mobile/*`. Для `/mcp` **не работает** (там только ключи агентов).
- Отзывается: `POST /auth/logout`; «Отключить» в вебе; **смена пароля** (устройство помнит отпечаток хэша
  пароля и при расхождении удаляется). Срока жизни нет; `lastSeenAt` обновляется не чаще раза в минуту.
- Мёртвый токен: `/api/mobile/*`, `/media`, `/graphql/live` → 401; `/graphql` → **401** с телом
  `{"errors":[{"message":"Authentication required","extensions":{"code":"UNAUTHENTICATED"}}]}` (запрос без
  токена, как и раньше, получает 200 с `UNAUTHENTICATED` в `errors`). На 401 приложение показывает «Нужен вход».

## Подключение по QR

Веб: меню аватара → «Подключить приложение», адрес **`/profile/app`**. Там QR, адрес сервера, короткий код,
«действует 5 минут · одноразовый», «Новый код» и «Подключённые устройства» с «Отключить».

Полезная нагрузка QR — URL:

```
openpost://connect?v=1&server=https%3A%2F%2Fpost.example.com&code=K7QM-3XPA&name=OpenPost
```

| параметр | |
|---|---|
| `v` | версия протокола (`1`) |
| `server` | базовый адрес сервера: `PUBLIC_URL`, иначе адрес, по которому открыт веб |
| `code` | одноразовый код, `XXXX-XXXX` из алфавита `23456789ABCDEFGHJKLMNPQRSTUVWXYZ` |
| `name` | имя сервера (`OPENPOST_SERVER_NAME`, по умолчанию «OpenPost») — подсказка для названия подключения |

Ручной ввод: адрес + тот же код; регистр, пробелы и дефис не важны. Код живёт `MOBILE_PAIRING_TTL_SECONDS`
(300), используется один раз, «Новый код» отменяет прежний. Хранится sha256. Приложение отдаёт код в
`POST {server}/api/mobile/auth/pair`.

Веб-часть (`/api/mobile/web/…`, только cookie веб-сессии, JSON-тело, тот же Origin, без CORS):
`POST /pairing-codes` → `{code, expiresAt, ttlSeconds, server, serverName, qr}`, `GET /devices` →
`{devices: [...]}`, `DELETE /devices/:id`. Ни GraphQL, ни MCP для этого нет.

## Подписанные ссылки на медиа

`<video>` / `<img>` и `EventSource` браузера не умеют слать заголовок, поэтому:

```
GET /api/mobile/media/<id>/url   (Authorization: Bearer opm_…)
→ { "url": "https://post.example.com/media/<id>?d=<deviceId>&exp=<unix>&sig=<base64url>", "expiresAt": "…" }
```

- `sig` = HMAC-SHA256 от `path \n deviceId \n exp` ключом, выведенным из `SECRET`. Подпись покрывает точный путь:
  ссылка открывает **один файл** (или `/preview`, `/storyboard` этого файла, если их и просили), ни токена, ни
  ключа в адресе нет.
- Срок — `MOBILE_SIGNED_URL_TTL_SECONDS` (600 с), для `variant=play` — `MOBILE_PLAY_URL_TTL_SECONDS` (3600 с): просмотр ставят
  на паузу и перематывают, а плеер докачивает по той же ссылке. Устройство проверяется на каждом запросе: выход, «Отключить»
  или смена пароля гасят ссылки сразу. Истёкшая / чужая / изменённая → 401; приложение просто берёт новую.
- `Range` работает как обычно (`206`, `Content-Range`, `Accept-Ranges: bytes`). Файл чужого проекта → 404 уже на
  `/url`. Для нативного плеера можно не подписывать, а слать заголовок `Authorization` прямо на `/media/<id>`.
- `GET /api/mobile/live/url` даёт такую же ссылку на `/graphql/live` (срок проверяется при подключении; после
  обрыва и истечения — взять новую).

## CORS

Для wasm-сборки с другого origin (например, `http://localhost:8080`) на `/graphql`, `/graphql/live`
(и `/graphql/live/status`), `/media/…`, `/api/media/upload`, `/api/mobile/*`:

- preflight `OPTIONS` → 204, `Access-Control-Allow-Origin: *`, методы `GET, HEAD, POST, PUT, DELETE, OPTIONS`,
  заголовки `Authorization, Content-Type, Accept, Accept-Language, Range, If-Range, If-None-Match, Last-Event-ID,
  Cache-Control`, `Max-Age: 600`;
- ответ на запрос **без cookie** получает `Access-Control-Allow-Origin: *` и
  `Access-Control-Expose-Headers: Content-Range, Accept-Ranges, Content-Length, Content-Type, Content-Disposition,
  ETag, Retry-After, X-Mobile-Protocol`;
- запрос с cookie (веб на своём origin) CORS-заголовков не получает; `/api/mobile/web/*`, `/mcp` и остальное — без CORS.

Клиент шлёт запросы с `credentials: "omit"` (по умолчанию для чужого origin cookie и так не уходят).

## Данные: GraphQL v2

- `POST {server}/graphql`, `Content-Type: application/json`, `Authorization: Bearer opm_…`, тело
  `{query, variables, operationName?}`. Ответ — `{data, errors}`; код ошибки в `errors[].extensions.code`:
  `UNAUTHENTICATED`, `NOT_FOUND` (в том числе чужой проект), `FORBIDDEN`, `VALIDATION`, `CONFLICT`,
  `INVALID_TRANSITION`, `INTERNAL_SERVER_ERROR`. Все id — строки UUID; `userId` / `ownerId` — числа.
- Схема — `layers/app-openpost/graphql/v2/schema.ts` (полный список полей и описаний). Интроспекция включена.
- Живые обновления: `GET {server}/graphql/live` (SSE) с тем же `Authorization` (через `fetch`-стрим) или по
  ссылке из `/api/mobile/live/url` (браузерный `EventSource`):

  ```
  retry: 3000
  event: ready     data: {"version":"<версия сборки сервера>"}
  event: changes   data: {"entities":["variant","task"],"projectIds":["0193…", null]}
  : ping                                   (каждые 25 с)
  ```

  `changes` данных не несёт: перезапросите затронутые запросы (`projectIds` — только видимые проекты; `null` —
  изменение без проекта). `GET /graphql/live/status` → `{version, authenticated}` — проверка после обрыва.
- Медиа: поле `Media.url` = `/media/<id>` (относительно сервера, нужен заголовок или подписанная ссылка);
  `previewUrl` — лёгкая копия видео; кадры `VideoNote.frameUrl`. Загрузка: `POST /api/media/upload?projectId=…&name=…`,
  тело — сам файл, `Content-Type` — его тип, ответ `201` с `Media`; ограничения — `mediaUploadInfo(projectId)`.

### Что понадобится приложению (имена и аргументы как в schema.ts)

**Проекты, сводка, уведомления**
- `projects: [Project!]!` (с `counters { tasksOpen pendingReview needsHelp publishedLast7d }`, `networks`, `nextPlanRunAt`), `project(id: ID!)`
- `updateProject(id: ID!, input: ProjectInput!)` — `{name, description, agentPrompt, timezone, notifyTelegramChatIds}`; `createProject(input)`, `deleteProject(id)`
- `notifications(limit: Int = 30, since: String, projectId: ID, kinds: [String!])` — виды `submitted | publish_failed | published | manual_published | task_failed | task_error | task_question`, ключ `key` уникален

**Согласование**
- `reviewQueue(projectId: ID!, filter: ReviewQueueFilterInput)` → `{groups {publication, variants}, total}`; фильтр `{accountId, topicId, limit, offset}`
- `publication(id: ID!)` → `Publication {variants {…}}`; `variant(id: ID!)` → `Variant` с `currentRevision`, `revisions`, `events`, `videoNotes`, `media`, `account`
- `approveVariant(variantId: ID!, expectedRevisionId: ID!, comment: String)` — `expectedRevisionId` = `currentRevisionId`, который видел человек; иначе `CONFLICT`
- `requestChanges(variantId: ID!, comment: String, chunks: [ChunkRequestInput!])` — комментарий можно опустить, если есть открытые правки/чанки
- `rejectVariant(variantId: ID!, comment: String, redo: Boolean)`, `revokeApproval(variantId: ID!, comment: String)`
- `saveVariantRevision(variantId: ID!, content: String!, title: String, mediaIds: [ID!], note: String, approve: Boolean)` — правка текста человеком («Сохранить и утвердить»)
- `submitVariant(variantId, comment)`, `addVariantComment(variantId, comment)`, `setVariantSchedule(variantId, scheduledAt)`, `setVariantFormat(variantId, format)`, `cancelVariant(variantId, comment)`
- после публикации: `retryPublish(variantId, workerId)`, `markPublishedManually(variantId, externalUrl!, screenshotMediaId, publishedAt)`
- `createPublication(input: CreatePublicationInput!)`, `addVariant(publicationId, accountId, content, title, mediaIds, submit, format)`, `continuePrototype(publicationId, accountIds)`

**Вопросы агентов и задания**
- `taskQuestions(projectId: ID, status: [String!])` (по умолчанию открытые, по всем проектам), `answerTaskQuestion(id: ID!, selected: [String!], text: String)`
- `tasks(filter: TaskFilterInput)` → `{items, total}`; фильтр `{projectId, status, type, workerId, limit, offset}`; `task(id: ID!)` → `TaskContext` (этапы, лог, вопросы, чанки)
- `createTask(input: CreateTaskInput!)` (`prototypeAccountId`, `postTypeId`, `topicId`, `chunkIds`, `chunkNotes`, `publishAt`, `variantFormats`…), `cancelTask(id)`, `reassignTask(id, workerId)`, `completeTask(id, result)`

**Контент**
- `calendar(projectId: ID!, from: String!, to: String!, accountId: ID, status: [String!])` → `[Variant!]!`
- `publications(projectId: ID!, limit: Int, offset: Int)` (доска), `variants(filter: VariantFilterInput)` (реестр «Опубликованное»: `{projectId, status, accountId, needsHuman, limit, offset}`)

**Медиатека**
- `media(projectId: ID!, kind: String, limit: Int, offset: Int)`, `mediaItem(id: ID!)`, `mediaUploadInfo(projectId: ID!)`, `deleteMedia(id: ID!)`

**Правки по видео и метки на картинках** (одна модель `VideoNote`; у картинки `mediaKind: "image"`, без времени)
- `videoNotes(variantId: ID!)`
- `addVideoNote(variantId: ID!, input: VideoNoteInput!)` — `{kind: comment|text|image|audio|chunk, startSec, endSec (null = момент), text, assetMediaId, mediaId (видео или картинка ревизии), props {x, y, w, h, …, chunkId}, shared}`
- `updateVideoNote(id: ID!, input: VideoNoteInput!)` («Изменить», «Сдвинуть»), `deleteVideoNote(id: ID!)`
- `resolveVideoNote(id: ID!, status: String!, reply: String)` (`done | declined`), `reopenVideoNote(id: ID!, comment: String)`, `replyVideoNote(id: ID!, text: String!)`

**Чанки, планы, справочники**
- `chunks(projectId: ID!, includeInactive: Boolean)`, `chunk(id)`, `chunkPreview(projectId, accountIds, topicId, postTypeId, chunkIds)`, `createChunk(projectId, input)`, `updateChunk(id, input)`, `setChunkVersion(id, version)`, `deleteChunk(id)`
- `contentPlans(projectId)`, `contentPlan(id)`, `previewCron(projectId, cron, schedule, count)`, `createContentPlan(projectId, input)`, `updateContentPlan(id, input)` (вкл/выкл — `isActive`), `deleteContentPlan(id)`, `runPlanNow(id)`
- площадки: `accounts(projectId, category)`, `accountGroups(projectId)`, `account(id)`, `createAccount` / `updateAccount` / `deleteAccount`
- аудитории: `audiences(projectId)`, `createAudience` / `updateAudience` / `deleteAudience` (`{name, description, language}`)
- типы постов: `postTypes(projectId)`, `createPostType` / `updatePostType` / `deletePostType` (`{name, description, accountIds, isDefault}`)
- темы: `topics(projectId)`, `createTopic` / `updateTopic` / `deleteTopic` (`{name, color, prompt, expectedOutput, formats}`)
- агенты: `workers`, `issueWorkerKey(name, allowedProjectIds)`, `rotateWorkerKey(id)`, `setWorkerStatus(id, status)`
- `currentUser` (auth-часть схемы) — кто вошёл

### Чего не хватает для экранов `touch/design/screens.md`

Новых мутаций экранам не нужно: всё, что человек делает руками, уже есть в GraphQL v2. Нет:

- **27 Лента уведомлений:** вида «правка решена» (`VideoNote` → `done`/`declined`) в `notifications` нет;
  «непрочитанные» сервер не хранит — отмечает приложение у себя.
- **28–29 Push и настройки уведомлений:** пушей нет (этап 8, `/prj/push-gateway`); настройки — на стороне приложения.
- **17 Опубликованное:** охвата / статистики площадок нет.
- **01, 35 Сводка:** счётчика открытых вопросов в `ProjectCounters` нет — считать по `taskQuestions` (или `Task.openQuestionCount`).
- **26 Оформление (тема):** только на стороне приложения.
- **32 Подтверждение подключения:** отдельного «посмотреть код, не тратя его» нет — данные берутся из ответа `/auth/pair`.


## Ассистент

Приложение разговаривает с тем же агентом, что и веб-чат (`/assistant`): маршруты ИИ-ассистента adminizer
`<routePrefix>/api/ai-assistant/agent/openpost-assistant/…` (история, диалоги, запуск, SSE). Они читают пользователя
только из cookie `adminizer_jwt`, а браузерная сборка приложения cookie отправить не может. Поэтому сессию adminizer
держит сервер, а приложению хватает токена устройства:

```
POST /api/mobile/assistant/session            (Authorization: Bearer opm_…)   [?lang=ru|en]
→ { "transport": "mobile-proxy", "model": "openpost-assistant", "title": "Ассистент OpenPost",
    "base": "/api/mobile/assistant/agent" }

GET    /api/mobile/assistant/agent/status|meta|history|conversations
POST   /api/mobile/assistant/agent/conversations            (новый диалог)
POST   /api/mobile/assistant/agent/conversations/<id>/select
DELETE /api/mobile/assistant/agent/conversations/<id>
POST   /api/mobile/assistant/agent/runs                      (JSON {"message"} или форма) → 202 {runId, stream}
GET    /api/mobile/assistant/agent/runs/<runId>/stream       (SSE; Last-Event-ID продолжает с места)
```

Каждый запрос к `agent/…` сервер сам проверяет и выполняет: открывает сессию adminizer для человека за токеном
(`openAssistantSession`, те же правила, что у веб-двери), вызывает настоящий маршрут агента на этом же процессе с
cookie `adminizer_jwt` и отдаёт его ответ как есть. Единственная правка — адрес потока в ответе на `runs`: он указывает
на этот прокси. Cookie adminizer наружу не выходит; CORS — общий для `/api/mobile/*` (Bearer, `Last-Event-ID`), так что
работает и из браузерной сборки. Открыты только перечисленные маршруты: смена модели, админ-страницы adminizer и всё
прочее недоступны (404). Права — группы adminizer: токен ассистента есть у группы «OpenPost users» (в неё попадают
вошедшие через Telegram; остальных добавляет администратор), администратор проходит всегда; права проверяются на
каждом запросе, так что отзыв токена устройства или выход из группы действуют сразу.

`POST /assistant/session` — первый вопрос приложения: ничего секретного в ответе нет, но 403 и 503 приходят со словами
сервера на языке человека. Отказы двери (и этой ручки, и `agent/…`):

| Ответ | Когда |
|---|---|
| 401 `unauthorized` | токен устройства неизвестен или отозван — приложение разлогинивает подключение |
| 403 `forbidden` | человека нет в группе с токеном ассистента, или аккаунт adminizer просрочен |
| 404 `not_found` | маршрута нет среди разрешённых (или сервер старше двери) |
| 503 `unavailable` | на сервере ассистент выключен (нет `OPENPOST_AI_API_KEY` / `OPENPOST_AI_ENABLED=true`) или агент не ответил / не принял сессию |

Отказы самого агента (например, «Create or select another conversation before deleting this one») приходят в его
виде, `{"error": "слова"}`, не в конверте. Это не MCP-инструмент, и веб-cookie тут не годится: только токен устройства.
Сам агент ходит в OpenPost через MCP от имени этого человека и не может согласовывать/отклонять (`via: "assistant"`).
Подробности — `documentation/assistant.md`.

## Push-уведомления

Уведомления — по событиям, каждое в своём канале Android (лишнее выключается в настройках телефона):

| Событие | Канал | Громко | Модуль |
|---|---|---|---|
| вариант ушёл на согласование (`submitted`) | `openpost-approvals` «Согласования» | да | `lib/push/approvals.ts` |
| агент задал вопрос (`agent_task_questions`) | `openpost-questions` | да | `lib/push/events.ts` |
| публикация не удалась (`publish_failed`) | `openpost-errors` | да | `lib/push/events.ts` |
| задание `failed` (ошибка, кончились попытки или аренда) | `openpost-errors` | да | `lib/push/events.ts` |
| опубликовано (`published`) | `openpost-published` | нет | `lib/push/events.ts` |
| задание `done`: `update_listing`, `unschedule` | `openpost-published` | нет | `lib/push/events.ts` |
| `check_feedback` нашёл новое (`newCount > 0`) | `openpost-feedback` | нет | `lib/push/events.ts` |

Не дублируются: `done` у generate/revise — это согласование, у publish/verify — «опубликовано», manual закрывает
сам человек; упавшее publish/verify-задание, уронившее вариант, — это «не опубликовано», один пуш. Повтор
(`retry`) — не событие. Задания слушаются через журнал `agent_task_logs` (строка `kind=status` на каждую смену
статуса): сами задания меняются массовыми `update`, хуки экземпляра на них не срабатывают. Канал, которого
приложение ещё не создало, Android заменяет каналом по умолчанию из манифеста («Согласования»).

Ссылка у событий та же `notice`; у задания без публикации — `…&project=…&task=…` (без `pub`), в `data` — `taskId`,
`questionId`; `type=event`, `kind` — `question` / `publish_failed` / `task_failed` / `published` / `task_done` / `feedback`.

Дальше про «ждёт согласования» подробно; остальные события устроены так же (кому, склейка ~8 с, доставка).

- Приложение получает FCM-токен (Android и iOS — оба через Firebase) и после входа отдаёт его
  `PUT /devices/me/push`. Токен лежит в строке устройства (`mobile_devices.push_token`): выход, «Отключить» и смена
  пароля удаляют устройство — и уведомления с ним. Токен наружу не отдаётся (в `/me` только `device.push: bool`).
- Событие — `review_events.action = "submitted"` (то же, что читают колокольчик и Telegram), хук на модель
  (`lib/push/approvals.ts`, после коммита). Варианты одной публикации, отправленные подряд, собираются за ~8 с
  в **один** пуш на человека: «Новое меню: ждут согласования — VK, Telegram». Согласованное за это время не упоминается.
- Кому: всем, для кого проект виден, — владельцу проекта и администраторам (других участников проекта в OpenPost нет;
  `services/workflow/access.ts`). Не тому, кто сам отправил на согласование.
- Содержимое: `notification` (заголовок — проект, текст — публикация и площадки; язык — язык человека) и `data`:
  конверт Superizer — `schemaVersion=1`, `appId=openpost`, `title`, `body` (без первых двух приложение сообщение
  отбрасывает; `title`/`body` оно рисует, пока открыто) — и `type=approval`, `kind`, `server`, `userId`, `deviceId`, `projectId`, `publicationId`, `variantId` (если один),
  `count`, `link`. `link` — `openpost://app/openpost/notice?server=…&user=…&project=…&pub=…[&variant=…]`: приложение
  по `server`+`user` находит своё подключение (его локальные id серверу неизвестны) и открывает публикацию.
  Android: канал `openpost-approvals`, `collapseKey` на публикацию; iOS: `apns-collapse-id` / `thread-id` там же.
- Доставка «выстрелил и забыл»: сбой пуша не влияет на запись, повторов нет. Токен, который FCM назвал мёртвым
  (`UNREGISTERED`), забывается; сам вход остаётся.
- **Без `FCM_SERVICE_ACCOUNT` push выключен** (в `/about` — `push: false`), всё остальное работает как раньше; токены
  сохраняются, и уведомления заработают, как только ключ появится.

Настройка Firebase (проект, приложения `app.openpost` и `cx.m42.openpost`, ключ APNs, сервисный аккаунт) — `PUSH.md`.

## Переменные окружения

| | по умолчанию | |
|---|---|---|
| `OPENPOST_SERVER_NAME` | `OpenPost` | имя в `/about`, QR и ответе входа |
| `PUBLIC_URL` | — | адрес сервера в QR и ссылках; иначе адрес запроса |
| `MOBILE_LOGIN_CAPTCHA` | `on` | `off` — вход без капчи |
| `CAPTCHA_POW_DIFFICULTY` | `3000` | сложность PoW, мс |
| `MOBILE_PAIRING_TTL_SECONDS` | `300` | срок кода подключения |
| `MOBILE_SIGNED_URL_TTL_SECONDS` | `600` | срок подписанной ссылки |
| `MOBILE_PLAY_URL_TTL_SECONDS` | `3600` | срок ссылки для просмотра (`variant=play`) |
| `MOBILE_API_ALLOW_HTTP` | — | `true` — разрешить вход по http в проде |
| `FCM_SERVICE_ACCOUNT` | — | ключ сервисного аккаунта Firebase (JSON целиком или путь к файлу); без него push выключен |

## Файлы

- `index.ts` — монтаж: резолвер `opm_` в `AuthService`, проверка подписанных ссылок, CORS, маршруты.
- `http/router.ts` — `/api/mobile/*`; `http/web.ts` — веб-часть (cookie); `http/cors.ts`; `http/graphqlGuard.ts` — 401 для мёртвого токена на `/graphql`.
- `lib/devices.ts` — токены и устройства; `lib/pairing.ts` — коды; `lib/signedUrl.ts` — подписи.
- `lib/push/` — push: `FcmPushProvider.ts` (FCM HTTP v1, без зависимостей), `send.ts` (кому, телефоны, конверт, мёртвые
  токены), `approvals.ts` («ждёт согласования»), `events.ts` (вопросы, ошибки, опубликовано, задания, отзывы), тесты.
- `models/`, `migrations/` — `mobile_devices` (+ `push_token`), `mobile_pairing_codes`.
- `mobileApi.test.ts` — тесты против настоящего приложения в дочернем процессе.
- Веб: `layers/app-openpost-web/web/src/pages/v2/ConnectApp.tsx` (`/profile/app`).
- Локальные серверы с данными для разработки приложения: `devtools/mobile-dev/README.md`.
