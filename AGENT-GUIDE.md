# Подключение внешнего агента к OpenPost

Как подключить внешнего агента (Claude Code, свой скрипт, любую LLM с HTTP-инструментом) к OpenPost:
забирать задания, готовить посты, отдавать их на проверку человеку и публиковать одобренное.

ChatGPT подключается иначе, через OAuth: [CHATGPT.md](CHATGPT.md).

Короткая версия того же гайда для самого агента отдаёт сервер: инструмент `openpost.help.workflow`.

---

Все id (проекты, задания, посты, площадки, медиа и т. д.) — строки UUID, например `"0192f3a1-7c2e-7a41-9b0d-5e6f1a2b3c4d"`; берите их из ответов инструментов и не придумывайте. Номера, записанные до перехода на UUID, инструменты не принимают (исключение — `ownerId`, это пользователь, он остаётся числом).

## 1. Что нужно

| | |
|---|---|
| Адрес OpenPost | например `https://openpost.example.com` (дальше `$OP`) |
| Ключ агента | `opw_…`, выдаётся в интерфейсе (раздел ниже) |
| На сервере | `MCP_ENABLED=true` (см. `.env.example`) |

API агента — это HTTP + JSON по адресу `$OP/mcp`:

| Запрос | Что делает |
|---|---|
| `GET /mcp` | каталог групп инструментов |
| `GET /mcp/group/<группа>` | полные схемы инструментов группы, например `/mcp/group/openpost.tasks` |
| `GET /mcp/search?q=<текст>` | поиск инструмента |
| `POST /mcp/call/<инструмент>` | вызов, тело — JSON с параметрами |

Ответ на вызов: `{"tool": "...", "result": ...}`. Ошибка: HTTP-статус и `{"error": "КОД: текст"}`.

## 2. Получить ключ

1. Войдите в OpenPost → **Агенты** (`/agents`) → **Выдать ключ**.
2. Укажите имя (`agent-01`, «Ноутбук SMM») и проекты: все или только выбранные.
3. Скопируйте ключ, заголовок и адрес MCP. **Ключ показывается один раз**, потом его можно только перевыпустить.

На той же странице агента можно поставить на паузу, отозвать ключ или перевыпустить его. Колонка
«Последний контакт» показывает, когда агент обращался к серверу.

Агент с ключом может выдать ключ помощнику (`openpost.workers.issueKey`) только на свои проекты.

## 3. Авторизация: ключ только в заголовке

```
Authorization: Bearer opw_xxxxxxxx
```

`X-Mcp-Key: opw_…` тоже работает. Ключ **в адресе** (`?mcp_key=`, `?key=`, `?token=`) отклоняется
с 401 даже при правильном ключе. Такой ключ считается утёкшим, его нужно перевыпустить.

Проверка подключения:

```bash
export OP=https://openpost.example.com
export KEY=opw_xxxxxxxx

curl -s -X POST -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{}' $OP/mcp/call/openpost.workers.me
```

В ответе есть ваш воркер и список доступных проектов. 401 означает, что ключ неверный, отозван или
передан в адресе. Ключ на паузе тоже не работает.

## 4. Главное правило: одобряет только человек

- Через MCP нет инструментов approve, reject или revoke ни для одного ключа, включая админский.
- Всё остальное агент может делать сам: заводить проекты и аккаунты, подключать Telegram-бота
  (`openpost.accounts.sender.*`, `publishMode`), запускать адаптацию и реформат
  (`openpost.content.variants.adapt`), отменять и переназначать задания, отменять и переносить варианты,
  повторять неудачную публикацию (`openpost.publish.retry`), отмечать уже одобренный пост (`approved`, `failed`,
  `scheduled`) опубликованным вручную (`openpost.publish.manual`). Только человеку: одобрить, отклонить, вернуть на
  доработку, отозвать одобрение, ответить на вопрос агента, поставить или
  переоткрыть метку проверки, отменить задания `unschedule` и `manual`, повторить публикацию с `needsHuman`,
  приостановить, отозвать или перевыпустить ключ.
- Каждую платформу (вариант поста) человек одобряет отдельно.
- **Любая новая ревизия сбрасывает одобрение.** Публиковать можно только `currentRevision` из
  задания `publish`, потому что именно её одобрил человек.

## 5. Рабочий цикл

```
claim ─► прочитать контекст ─► plan (этапы) ─► работа: progress на каждом этапе ─► на проверку / отчёт ─► complete
  ▲                                                     │                                              │
  └──── null: заданий нет, ждём ◄───────────────────────┴── progress (или heartbeat) раз в несколько минут ◄┘
```

Отчёт о ходе работы **обязателен** (раздел 5.8): человек видит этапы, процент и лог задания в
реальном времени. Задание без плана и без отчётов в интерфейсе помечается «агент молчит».

### 5.1. Взять задание

```bash
curl -s -X POST -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"types": ["generate", "revise", "publish", "verify"]}' \
  $OP/mcp/call/openpost.tasks.claim
```

- `result: null`: заданий нет, повторите позже (раз в 1–5 минут).
- Иначе приходит контекст задания:
  - `task`: `id`, `type`, `instructions`, `accountIds`, `payload`, `lockedUntil`;
  - `project.agentPrompt`: общие указания проекта, **их нужно выполнять**;
  - `topic`: `prompt`, `expectedOutput`, `formats`;
  - `postType`: вид поста (`name`, `description`), если площадки выбраны типом поста;
  - `accounts[]`: платформа, `url`, `postingDescription`, `audience` (для кого пишем: `name`, `description`),
    `language`, `timezone`, `postTime`, `publishMode`;
  - для revise и publish: `variant`, `currentRevision`, `lastFeedback` (комментарий проверяющего);
  - `reporting`: как отчитываться (`howTo`), инструменты и `suggestedStages` — заготовка этапов для этого
    типа задания (для видео: сценарий, озвучка, видеоряд, монтаж, рендер, загрузка, отправка).
- Параметры: `types` берёт только задания этих типов (например, `["publish"]` для отдельного
  публикующего агента), `projectId` — только задания одного проекта.

**Аренда.** Взятое задание закреплено за агентом на `TASK_LEASE_SECONDS` (по умолчанию 15 минут).
Пока работаете, продлевайте её до `lockedUntil`. Каждый `openpost.tasks.progress` и `plan` продлевает
аренду сам; отдельный heartbeat нужен, только если долго нечего сообщить:

```bash
curl -s -X POST -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"taskId": "<taskId-17>"}' $OP/mcp/call/openpost.tasks.heartbeat
```

При ошибке `LEASE_LOST` прекратите работу над заданием. Если истекла аренда задания `publish`, OpenPost
отметит ошибку. Перед повтором человек проверит, вышел ли пост или оказался в отложке площадки.

### 5.2. Что делать по типу задания

| Тип | Что сделать | Чем закрыть |
|---|---|---|
| `generate` | Написать пост для каждого аккаунта из задания: `openpost.content.publications.create` (отправка на проверку по умолчанию) | `openpost.tasks.complete` |
| `revise` | Прочитать `lastFeedback`, написать новую ревизию: `openpost.content.variants.upsert` с `taskId` и `submit: true` | закрывается этой же отправкой |
| `publish` | Опубликовать `currentRevision` на платформе (`accounts[].url`), сделать скриншот | `openpost.publish.done` / `scheduled` / `failed` |
| `verify` | Проверить, что пост, поставленный в отложку платформы, вышел | `openpost.publish.done` / `failed` |
| `unschedule` | Человек отменил пост: убрать его из отложки платформы | `openpost.tasks.complete` |
| `update_listing` | Обновить карточку организации, затем как в `revise` | отправка на проверку |
| `check_feedback` | Прочитать новые комментарии и отзывы с `payload.since`. **Не отвечать** | `openpost.tasks.complete` с отчётом |

Задания `manual` предназначены человеку и агенту не выдаются. Аккаунты с `publishMode`:
- `agent`: агент пишет и публикует;
- `openpost`: публикует сам OpenPost (Telegram-бот), задания `publish` и `verify` для них не приходят;
- `human`: пишет и публикует только человек, пост для такого аккаунта отклоняется с ошибкой `VALIDATION`.

Каждый пост пишется для аудитории аккаунта (`audience`) и на её языке (`language`): у «Англоговорящих
рестораторов» и у «Интеграторов» язык может быть один, а текст — разный. Аудитории проекта —
`openpost.audiences.*`; аккаунт привязывается к аудитории через `openpost.accounts.update { audienceId }`,
язык аккаунту напрямую не задаётся. `scheduledAt` ставится на `postTime` аккаунта в его `timezone`.

### 5.3. Отправить на проверку (generate)

```bash
curl -s -X POST -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" -d '{
  "taskId": "<taskId-17>",
  "name": "Новое зимнее меню",
  "variants": [
    { "accountId": "<accountId-3>", "content": "Текст для VK…", "mediaIds": ["<mediaId-42>"], "scheduledAt": "2026-12-05T12:00:00+03:00",
      "note": "Цены взяты из меню 2026" },
    { "accountId": "<accountId-5>", "content": "Текст для Telegram…" }
  ]
}' $OP/mcp/call/openpost.content.publications.create

curl -s -X POST -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"taskId": "<taskId-17>", "result": {"publicationId": "<publicationId-12>", "summary": "2 поста"}}' \
  $OP/mcp/call/openpost.tasks.complete
```

Варианты попадают в очередь проверки (`pending_review`). Дальше человек по каждой платформе:
- **одобряет** (`approved`), и агенту придёт задание `publish`;
- **просит правки** (`changes_requested`), и агенту придёт `revise` с комментарием в `lastFeedback`;
- **отклоняет** (`rejected`), и на этом работа заканчивается.

Если в задании `generate` указан `publicationId`, добавьте посты в эту публикацию через
`openpost.content.variants.add`. Если указан `variantId` (переделка), используйте `openpost.content.variants.upsert`
с `submit: true`.

### 5.4. Правки (revise)

```bash
curl -s -X POST -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" -d '{
  "variantId": "<variantId-31>", "taskId": "<taskId-18>", "content": "Исправленный текст…",
  "submit": true, "note": "Убрал цену, сократил до 600 знаков"
}' $OP/mcp/call/openpost.content.variants.upsert
```

Поля, которые не переданы, копируются из текущей ревизии. `mediaIds: []` убирает медиа. Если правку
выполнить нельзя или нужно что-то спросить, оставьте комментарий без смены статуса:
`openpost.review.feedback` с параметрами `{ variantId, comment }`.

### 5.4a. Чанки — заготовки проекта

Чанк — готовый кусок проекта, который агент обязан (или может) использовать: промпт, постоянный текст, ссылки,
логотип, стикеры, музыка, заставка или перебивка, целый шаблон проекта в zip. Человек заводит их в разделе
«Чанки», агент — через `openpost.chunks.*`.

Как чанк попадает в задание:

- **автоматически** (`auto: true`) — по привязкам `bindings`: темы, типы постов, аудитории, площадки, сети, форматы. Все
  заполненные условия должны совпасть, пустые привязки — во все задания проекта. Темы и типы постов относятся к
  заданию целиком; аудитории, площадки и сети — только к своим площадкам (`forAccountIds`); форматы (`post`, `short` —
  Reels / Shorts / клип, `video`, `story`, `video_note` — кружок) — только к вариантам этих форматов (`forFormats`). Если
  формат площадки ещё не выбран, чанк всё равно приходит: применяй его, только если делаешь вариант такого формата;
- **явно** — контент-план или задание называет его в `chunkIds` (тогда для всех площадок задания).

Чанки получают задания `generate` и `update_listing`. Кроме того, человек может приложить чанк на правках
(«На доработку» → «Добавить чанк») и написать, что с ним сделать: задание `revise` получает только эти чанки, у
каждого `note` — указание («вставь перебивку в конец ролика»). Это часть правки: выполнить и написать в `note`
ревизии, что сделано. Чанк можно поставить и прямо в правках видео / картинки («+ Чанк»): это правка вида
`chunk` с моментом или точкой на кадре, `props.chunkId` и текстом «что сделать»; при отправке правок чанк попадает в
`chunks` задания, а в `note` — время и указание. Ответить на неё — как на любую правку (`video.notes.resolve`). Через MCP то же самое — `tasks.create { chunkIds, chunkNotes: { "<id>": "что сделать" } }`. В момент создания задание закрепляет текущую версию
каждого чанка (`payload.chunks`): правка чанка потом не меняет уже созданные задания. Следующие площадки после
прототипа получают те же версии плюс чанки своих площадок. Остальные задания `revise` авто-чанков не получают — они дорабатывают уже сделанное.

В контексте задания:

```json
"chunks": [{ "chunkId": "<chunkId>", "version": 2, "latestVersion": 2, "name": "Логотип", "kind": "logo", "required": true,
             "text": "Логотип RestoApp, PNG", "usage": "Правый верхний угол, 8% ширины",
             "media": [{ "id": "<mediaId-42>", "name": "logo.png", "mimeType": "image/png", "url": "/media/<mediaId-42>" }],
             "forAccountIds": [7], "forFormats": ["short"], "source": "auto" }],
"chunkRules": "…как использовать…"
```

Правила: `required: true` — использовать в каждом варианте, к которому чанк относится; `text`/`link` вставлять
как есть; логотипы и стикеры накладывать, не перерисовывая; `template` — на каждое задание распаковывать свежую
копию архива; в `note` ревизии перечислять использованные чанки. Менять чанк агент может только по просьбе
человека: `openpost.chunks.addVersion` создаёт новую версию, `setCurrentVersion` откатывает.

### 5.4b. Заметки проекта и сводка

`openpost.notes.*` — папка заметок проекта: планы и мысли в файлах `.md` / `.txt`, у каждого версии. ChatGPT пишет в
`chatgpt/`, агент может вести свои (`openpost.notes.write { projectId, path, content, mode: create | replace | append }`).
Заметка — **мнение, а не задание**: по ней ничего не делают, пока человек не поставит задание. Лимиты: 200 КБ на заметку,
100 заметок на проект, 50 последних версий. Человек видит их в разделе «Заметки» (`/project/<id>/notes?path=…`).

`openpost.projects.snapshot { id }` — что происходит в проекте одним вызовом: посты по статусам, что выйдет дальше, что
ждёт проверки, ошибки публикации, открытые и упавшие задания, вопросы агентов человеку, кто из агентов в сети, последние заметки.

### 5.4c. Беседы: ChatGPT спрашивает агента проекта

`openpost.consult.*` — беседы ChatGPT с агентом, который видит папку проекта. Это **не задания**: агент бесед только
читает (файлы проекта и OpenPost) и отвечает текстом. Менять файлы, контент, задания и настройки в беседе нельзя —
изменения делаются через OpenPost или задание, с согласия человека. Правило (`rules`) приходит с каждым вопросом.

- Спрашивает: ChatGPT (`openpost.consult.ask { projectId, message, threadId? }`, `consult.get { threadId, afterSeq }` ждёт
  ответ до 50 с, `consult.list`, `consult.close`). Человек пишет в беседу из раздела «Беседы» (`/project/<id>/consult?thread=<id>`).
- Отвечает: раннер бесед `devtools/consultRunner.ts` с ключом **«только беседы»** (`scope: "consult"`: «Агенты» → «Новый
  агент» → «Только беседы», или `openpost.workers.issueKey { name, scope: "consult" }`). Такой ключ видит только чтение и
  `consult.*`; задания он не берёт. Раннер ходит в стандартный MCP `POST /agent/mcp` (JSON-RPC, ключ в заголовке
  `Authorization`), держит тёплую сессию Claude Code на беседу (`--resume` после перезапуска) и даёт Claude только
  Read / Grep / Glob и чтение OpenPost.
- Цикл раннера: `openpost.consult.next { waitSeconds }` (long poll; пока раннер ждёт, он «на связи» для ChatGPT) → ответ
  → `openpost.consult.reply { threadId, text, upToSeq, sessionId }` (`upToSeq` из `next`: вопрос, пришедший во время
  ответа, останется за агентом); на долгом ответе — `openpost.consult.heartbeat { threadId }` раз в минуту (аренда 5 мин).
- Запуск: `OPENPOST_URL=https://… OPENPOST_KEY=opw_… CONSULT_WORKDIR=/путь/к/проекту npx tsx devtools/consultRunner.ts`.
  Ещё: `CONSULT_PROJECT_ID` (только этот проект), `CONSULT_NOTES_DIR` (копия заметок проекта в папку, только
  OpenPost → папка), `CONSULT_MODEL`, `CONSULT_CONCURRENCY` (2), `CONSULT_IDLE_MINUTES` (10), `CONSULT_TURN_MINUTES` (10).
- Лимиты: вопрос 4000 символов, ответ 20 000, 3 открытые беседы на одно подключение ChatGPT, 200 сообщений в беседе;
  беседа без движения 24 часа закрывается.

### 5.5. Медиа (картинки, видео, скриншоты)

Байты файла не передаются ни в JSON, ни через MCP:

```bash
# 1) слот
curl -s -X POST -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"projectId": "<projectId-1>", "name": "cover.png", "mimeType": "image/png", "size": 183421}' \
  $OP/mcp/call/openpost.content.media.uploadSlot
# → { mediaId: "<mediaId-42>", uploadUrl: "/api/agent/v1/uploads/<mediaId-42>", maxBytes, expiresAt, … }

# 2) сам файл: PUT с тем же ключом
curl -X PUT -H "Authorization: Bearer $KEY" -H "Content-Type: image/png" \
  --data-binary @cover.png $OP/api/agent/v1/uploads/<mediaId-42>
```

После ответа 200 `mediaId` можно указывать в `mediaIds` или в `screenshotMediaId`. На один слот
делается один PUT, слот действует час. Разрешены jpeg, png, webp, gif, mp4, webm, mov, mp3/m4a/aac/wav/ogg, pdf и zip (архивы — с лимитом видео). Готовые
файлы проекта ищите через `openpost.content.media.list`, чтобы не загружать их повторно.

Чтобы человек не ждал ролик:

- Файл уже лежит по публичной https-ссылке (например, у генератора) — не скачивайте его к себе, отдайте ссылку:
  `openpost.content.media.import { projectId, url, name }`. Сервер заберёт файл сам, ваш канал не участвует.
- Видео перед PUT кодируйте в MP4: H.264 + AAC, до 1080×1920, до ~8 Мбит/с, `-movflags +faststart`. Больший битрейт
  на площадках не виден, а загрузка идёт дольше.
- Сразу после загрузки сервер сам делает постер, затем лёгкую копию для просмотра. Отдельно их загружать не нужно.

### 5.5c. Видео: безопасное поле площадки

Часть площадок показывает не весь кадр. Поле лежит в `accounts[].safeFields` задания (по форматам: форма, рамка в % и в пикселях,
краткое описание) и в `openpost.video.probe { mediaId, variantId }` → `safeField` (в пикселях вашего ролика).

- **В Telegram нет Shorts.** Вертикальное видео в канале играет в ленте (автозапуск, без звука) как **центральный квадрат** кадра 9:16
  (для 1080×1920 это y 420–1500) и целиком — только после нажатия. «Кружок» (`video_note`) — круг, вписанный в квадрат.
- Собирайте ролик под **оба вида**. Внутри поля: первый кадр, заголовок и главная картинка каждой сцены — лента должна выглядеть
  законченно сама по себе. Фон заполняет весь кадр (без чёрных полос). Титры, логотип и дополнения могут быть за полем
  (видны, когда видео открыто); всё, что зритель должен прочитать до нажатия, — внутри поля.
- Перед загрузкой проверьте: `openpost.video.frame { mediaId, t, view: "feed", variantId }` отдаёт кадр так, как его показывает лента.
  Посмотрите первый кадр и несколько сцен. Человек видит то же в «Проверке видео» (галочка «Поле», кнопка «Как в ленте»).

### 5.5a. Правки картинок и обложек

Картинку (обложку, картинку поста) человек проверяет на вкладке «Картинки» и ставит на ней метки. Это те же
правки, что и для видео (`openpost.video.notes.*`), только без времени: у них `mediaKind: "image"`, а
`startSec` всегда 0.

| Правка | Что означает |
|---|---|
| `comment` с `props.x/y` | метка в точке: «нарисуй здесь чашку» |
| `comment` с `props.x/y/w/h` | область (центр, ширина × высота в %): «убери людей вот тут» |
| `comment` с `fullFrame: true` | про всю картинку / фон: «фон — тёплый закат» |
| `text` | написать этот текст здесь: позиция, кегль, цвет, плашка, жирность |
| `image` | поставить сюда файл `asset.url` |

Правки приходят в задании `revise` в поле `videoNotes`. В `frameUrl` лежит сама картинка: её можно скачать
своим ключом. Порядок работы:

1. `tasks.plan`: например, «разобрать правки → перерисовать → загрузить → ответить на правки → отправить».
2. Сделать новую картинку и загрузить её через слот.
3. `content.variants.upsert` с `{ variantId, taskId, mediaIds }`: новая картинка вместо старой, `submit` пока не ставить.
4. `video.notes.resolve` по **каждой** правке.
5. `review.submit`.

Если что-то сделать не получилось, правку нужно закрыть как `declined` с причиной и отправить
`tasks.progress` с `level: "error"`: человек получит уведомление в колокольчике.

### 5.5b. Вопросы человеку — только через OpenPost

Агент **не задаёт вопросы в своём окне** (чат Claude Code, терминал, диалог выбора). Их никто не видит, и
задание висит. Вопрос задаётся так:

```bash
# { "taskId": "<taskId-17>", "header": "Слайд 6", "question": "Как показать, что настроек скидки несколько?",
#   "options": [ {"label": "Чек-лист", "description": "3–4 пункта с галочками"},
#                {"label": "Галочки к карточке"}, {"label": "Сам опишу"} ] }
#   → openpost.tasks.ask → { id: "<questionId>", status: "open", released: true }
```

**Вопрос отпускает задание.** Оно возвращается в очередь, и никто его не берёт, пока человек не ответит. Агент не ждёт:
сохраняет сделанное (план, заметки, черновики), заканчивает ход или берёт другое задание через `openpost.tasks.claim`.

Вопрос сразу появляется у человека: в колокольчике («Агент спрашивает»), вверху главной проекта, в карточке
задания и в редакторе публикации. Человек отвечает кнопками вариантов и/или своим текстом.

Когда человек ответил, задание снова можно взять. Ответ лежит в поле `questions` контекста:
`{ status: "answered", answer: { selected: ["Чек-лист"], text: "зелёные галочки" } }`. Если задание закрыли,
вопрос получает статус `cancelled`.

Только для короткого вопроса, ответ на который нужен прямо сейчас: `release: false` оставляет задание за агентом,
и он ждёт через `openpost.tasks.question { questionId, waitSeconds: 55 }` в цикле, пока `status = "open"`
(аренда при этом продлевается). Для всего, что может занять время, так делать нельзя.

### 5.6. Публикация и отчёт

Задание `publish` приходит только после одобрения человеком. Опубликуйте **ровно** `currentRevision`, затем:

```bash
# пост вышел
curl -s -X POST -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" -d '{
  "variantId": "<variantId-31>", "taskId": "<taskId-25>", "externalUrl": "https://vk.com/wall-1_123", "screenshotMediaId": "<screenshotMediaId-43>"
}' $OP/mcp/call/openpost.publish.done

# пост поставлен в отложку самой платформы
#   { variantId, taskId, scheduledFor: "2026-12-05T12:00:00+03:00", externalUrl?, screenshotMediaId?, note? }
#   → openpost.publish.scheduled; через scheduledFor + VERIFY_GRACE_MINUTES придёт задание verify

# не получилось
#   { variantId, taskId, reason: "Сессия истекла, нужна капча", needsHuman: true }
#   → openpost.publish.failed

# пост уже опубликован вне задания publish (статус approved, failed — включая needsHuman — или scheduled)
#   { variantId, externalUrl: "https://vk.com/wall-1_123", screenshotMediaId?, publishedAt? }
#   → openpost.publish.manual (закрывает/отменяет открытые задания publish/verify; отмену не откатывает)
```

Пост в статусе `scheduled` заморожен: новая ревизия вернёт `CONFLICT`. Если человек отменит такой
пост, придёт задание `unschedule`.

### 5.7. Если задание выполнить нельзя

| Ситуация | Инструмент |
|---|---|
| Сейчас не могу, пусть возьмёт другой (без штрафа) | `openpost.tasks.release` `{ taskId }` |
| Временная ошибка, повторить позже | `openpost.tasks.fail` `{ taskId, error, retry: true }` |
| Задание сломано, нужен человек | `openpost.tasks.fail` `{ taskId, error, retry: false }` |
| Ошибка при публикации | `openpost.publish.failed` (см. выше) |

### 5.8. Ход работы: план и отчёты (обязательно)

1. **Сразу после claim** — свой план этапов для этого задания (по `reporting.suggestedStages`, но под
   реальную работу; названия на языке пользователя) и `exec` — на чём раннер **на самом деле** выполняет
   задание: харнесс (`claude`, `codex`, `agy`…), модель и уровень (`low` / `medium` / `high` / `xhigh`).
   OpenPost записывает его на задание и на каждую ревизию с этим `taskId`, человек видит «Claude Code · Opus ·
   Глубоко» в истории ревизий и на карточке задания. Если модель сменилась по ходу (упёрлись в лимит), пришлите
   новый `exec` в следующем `tasks.progress`. Словарь — `openpost.workers.catalog`.

```bash
curl -s -X POST -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" -d '{
  "taskId": "<taskId-17>",
  "message": "Ролик 30 с из 4 сцен с озвучкой",
  "stages": [
    {"key": "script",  "title": "Сценарий"},
    {"key": "voice",   "title": "Озвучка"},
    {"key": "footage", "title": "Видеоряд"},
    {"key": "edit",    "title": "Монтаж"},
    {"key": "render",  "title": "Рендер"},
    {"key": "upload",  "title": "Загрузка"},
    {"key": "submit",  "title": "На проверку"}
  ],
  "exec": {"harness": "claude", "model": "opus", "effort": "high"}}' $OP/mcp/call/openpost.tasks.plan
```

2. **В начале каждого этапа** — `openpost.tasks.progress` `{ taskId, stage, message }`. Предыдущий
   активный этап закрывается сам. На долгих этапах (генерация, рендер, загрузка) — повторять раз в
   несколько минут с тем, что происходит, и `percent`:

```bash
# { "taskId": "<taskId-17>", "stage": "voice",  "message": "Озвучиваю сцену 2 из 4" }
# { "taskId": "<taskId-17>", "stage": "render", "message": "Рендер 60%", "percent": 70 }
# { "taskId": "<taskId-17>", "stage": "voice",  "message": "Голос сорвался, перегенерирую", "level": "warn" }
# { "taskId": "<taskId-17>", "stage": "music",  "stageStatus": "skipped", "message": "Музыка не нужна" }
```

3. Проблемы: `level: "warn"` / `"error"`. Каждое `error`, как и проваленное задание, попадает человеку в
   колокольчик («Агент не смог» / «Задание не выполнено»), неудавшийся этап — `stageStatus: "failed"`, ненужный —
   `"skipped"`. Поменялся план — снова `plan`: сделанные этапы сохраняют статус. Этап, которого нет в
   плане, добавляется в конец.
4. Закрывайте задание как обычно (complete / отправка на проверку / publish.*); OpenPost сам пишет в лог
   «взял», «выполнено», «вернулось в очередь», «не выполнено».
5. `openpost.tasks.log` `{ taskId, afterId? }` — весь лог задания, включая прошлые попытки: продолжайте с
   того места, где остановилась предыдущая.

В интерфейсе: карточка задания — «Ход работы» (этапы, процент, текущее сообщение) и «Лог работы»;
список и доска заданий — строка прогресса; фильтр «Зависшие» — агент молчит дольше 10 минут (или не
прислал план) либо задание ждёт агента дольше 15 минут; в редакторе публикации после отправки правок —
плашка «агент работает» со ссылкой на задание.

## 6. Ошибки

Текст ошибки начинается с кода:

| Код | HTTP | Что делать |
|---|---|---|
| `VALIDATION` | 400 | исправить параметры |
| `FORBIDDEN` | 403 | проект недоступен этому ключу |
| `NOT_FOUND` | 404 | проверить id |
| `CONFLICT` | 409 | например, вариант уже есть или пост заморожен в `scheduled` |
| `INVALID_TRANSITION` | 409 | задание уже закрыто или статус не позволяет действие |
| `LEASE_LOST` | 409 | бросить задание |
| — | 401 | ключ неверный, на паузе, отозван или передан в адресе |

## 7. Полезные инструменты

| Инструмент | Зачем |
|---|---|
| `openpost.workers.me` | кто я и какие проекты мне доступны |
| `openpost.help.workflow` | краткий гайд для агента (Markdown) |
| `openpost.tasks.list` `{ mine: true }` | мои задания |
| `openpost.tasks.get` `{ taskId }` | контекст задания без захвата |
| `openpost.tasks.create` | поставить задание себе или другому агенту (например, `generate` по идее) |
| `openpost.content.publications.get` | публикация со всеми вариантами и статусами |
| `openpost.content.variants.history` | ревизии и журнал проверки (комментарии человека) |
| `openpost.overview.variants.list` `{ status: ["pending_review"] }` | что ждёт проверки |

Полный список: `GET $OP/mcp`, схемы группы: `GET $OP/mcp/group/<группа>`.

## 8. Подключение раннера (Claude Code, Codex или другого LLM-агента)

Ключ выдаётся **раннеру** — проекту или папке, которая крутит цикл заданий и запускает харнесс (Claude Code,
Codex, Antigravity) через ACP. Называйте ключ по раннеру (`smm-content`, «smm-content — ноутбук Анны»), а не
по харнессу: харнесс и модель раннер может сменить, и OpenPost запишет это сам. При старте раннер сообщает о
себе:

```bash
curl -s -X POST -H "Authorization: Bearer $OPENPOST_KEY" -H "Content-Type: application/json" -d '{
  "runner": {"name": "smm-content", "host": "anna-mac", "version": "1.0",
             "defaultExec": {"harness": "claude", "model": "sonnet", "effort": "medium"}},
  "capabilities": [{"harness": "claude", "models": ["opus", "sonnet"], "efforts": ["low", "medium", "high", "xhigh"]}]
}' $OP/mcp/call/openpost.workers.announce
```

Агенту нужен доступ к HTTP: `curl` в shell или свой HTTP-инструмент. Положите ключ в переменную
окружения, а не в промпт или файл в репозитории:

```bash
export OP=https://openpost.example.com
export OPENPOST_KEY=opw_xxxxxxxx
```

Для Claude Code есть готовый скилл: скопируйте `skills/openpost-agent/` в `.claude/skills/` агента
(или в `~/.claude/skills/`). В нём весь цикл, включая обязательный план и отчёты о ходе работы.

Пример системного промпта или `CLAUDE.md` для агента:

```markdown
Ты — агент OpenPost. API: $OP/mcp, вызов: POST $OP/mcp/call/<tool> с JSON-телом и
заголовком `Authorization: Bearer $OPENPOST_KEY` (ключ никогда не клади в URL и не выводи в лог).

1. Один раз: openpost.workers.me, openpost.workers.announce (кто раннер и что умеет) и openpost.help.workflow.
   Выполняй гайд из help.workflow.
2. Цикл: openpost.tasks.claim → result null? подожди 2 минуты и повтори.
3. Выполняй project.agentPrompt, topic.prompt и accounts[].postingDescription; пиши для аудитории аккаунта и на её языке.
4. Вопросы человеку — только через openpost.tasks.ask. Вопрос отпускает задание: не жди ответа в цикле,
   сохрани сделанное и бери другое задание. Ответ придёт в `questions` при следующем claim этого задания.
   Никогда не спрашивай в своём чате или терминале.
5. Сразу после claim — openpost.tasks.plan (свои этапы, см. reporting.suggestedStages, и exec —
   харнесс, модель и уровень, на которых реально работаешь), затем
   openpost.tasks.progress в начале каждого этапа и раз в несколько минут на долгих. Это обязательно:
   человек следит за ходом работы. progress продлевает аренду. LEASE_LOST → брось задание.
6. Ничего не одобряй и не публикуй без задания publish; публикуй только currentRevision.
7. Каждое задание закрывай: complete / variants.upsert(submit) / publish.done|scheduled|failed / fail / release.
```

## 9. Чек-лист перед запуском

- [ ] На сервере `MCP_ENABLED=true`, `GET $OP/mcp` отвечает.
- [ ] Ключ выдан на нужные проекты, `openpost.workers.me` их показывает.
- [ ] В проекте заполнен `agentPrompt`, у аккаунтов заданы `postingDescription`, аудитория (с языком), часовой пояс и `publishMode`.
- [ ] Есть задания: от контент-плана по cron, созданные вручную в интерфейсе или через `openpost.tasks.create`.
- [ ] Агент присылает план (`tasks.plan`, с `exec`) и отчёты (`tasks.progress`) по каждому заданию и закрывает его.
- [ ] Раннер вызвал `openpost.workers.announce`: на странице «Агенты» видны раннер и его харнессы.
