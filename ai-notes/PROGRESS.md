# OpenPost — Прогресс реализации

> Обновляй этот файл после каждой завершённой задачи.
> Статусы: `[ ]` не начато | `[~]` в работе | `[x]` готово | `[!]` заблокировано

---

## Сводка по фазам

| Фаза | Название | Статус | Готово задач |
|---|---|---|---|
| 0 | Инфраструктура и окружение | [ ] | 0/5 |
| 1 | Auth и пользователи | [ ] | 0/6 |
| 2 | Проекты и аккаунты | [ ] | 0/8 |
| 3 | Публикации (CRUD) | [ ] | 0/9 |
| 4 | Загрузка медиа | [ ] | 0/7 |
| 5 | Queue и Worker | [ ] | 0/12 |
| 6 | Реальные Sender'ы | [ ] | 0/7 |
| 7 | Вебхуки (исходящие) | [ ] | 0/7 |
| 8 | Frontend SPA | [ ] | 0/15 |

---

## Фаза 0 — Инфраструктура и окружение

- [ ] Репозиторий, monorepo-структура (`/apps/api`, `/apps/web`, `/packages/shared`)
- [ ] Docker Compose: PostgreSQL, Redis, MinIO, API, Worker, Web
- [ ] Базовый CI (lint, typecheck, test)
- [ ] Миграции: схема БД (все таблицы из доменной модели)
- [ ] Env-конфигурация (`.env.example`, валидация через Zod)

**Заметки:**
<!-- Пиши заметки о проблемах, решениях, отклонениях от плана -->

---

## Фаза 1 — Auth и пользователи

- [ ] Resolver `Mutation.login` (email + password → token + user)
- [ ] Resolver `Mutation.logout`
- [ ] Resolver `Query.me`
- [ ] Apollo Server + context-функция (JWT → user)
- [ ] Хелпер `requireAuth(ctx)`
- [ ] Таблицы: `users`, `sessions`

**Заметки:**

---

## Фаза 2 — Проекты и аккаунты

- [ ] Resolvers: `Query.projects`, `Query.project`, `Project.accounts`, `Project.rubrics`
- [ ] Resolvers: `Mutation.createProject`, `updateProject`, `deleteProject`
- [ ] Resolvers: `Query.accounts`, `Mutation.createAccount`, `updateAccount`, `deleteAccount`
- [ ] Resolvers: `Query.rubrics`, `Mutation.createRubric`, `updateRubric`, `deleteRubric`
- [ ] Resolvers: `Query.socialNetworks`, `Query.timezones`
- [ ] Хелпер `assertProjectOwner(projectId, userId)`
- [ ] Таблицы: `projects`, `accounts`, `social_networks`, `timezones`, `rubrics`
- [ ] Seed-данные для `social_networks` и `timezones`

**Заметки:**

---

## Фаза 3 — Публикации (CRUD без отправки)

- [ ] Resolvers: `Query.publications` (фильтры + пагинация → `PublicationList`)
- [ ] Resolver: `Query.publication(id)`
- [ ] Field resolvers: `Publication.variants`, `Publication.accounts`, `PostVariant.account`
- [ ] Resolver: `Query.publicationsCalendar(projectId, month)` → `[CalendarDay]`
- [ ] Resolver: `Query.publicationCounters(projectId, date)` → `StatusCounts`
- [ ] Resolver: `Mutation.createPublication` (+ enqueue если scheduled)
- [ ] Resolver: `Mutation.updatePublication` (+ reschedule jobs)
- [ ] Resolver: `Mutation.deletePublication` (мягкое удаление → status='deleted')
- [ ] Таблицы: `publications`, `post_variants`, `publication_accounts`
- [ ] Enum статусов: `draft`, `scheduled`, `waiting`, `published`, `error`, `deleted`

**Заметки:**

---

## Фаза 4 — Загрузка медиа

- [ ] `POST /upload` — REST endpoint, multipart/form-data → возвращает URL
- [ ] `DELETE /upload/:key` — удалить файл
- [ ] Генерация превью (thumbnail)
- [ ] Таблица `media_files`
- [ ] Привязка URL файлов к `post_variants.media_urls`

**Заметки:**

---

## Фаза 5 — Queue и Worker

### 5a — Постановка задания в очередь
- [ ] Enqueue job при создании scheduled публикации
- [ ] Job payload: снимок variant + credentials
- [ ] Таблица `jobs`

### 5b — Worker и контроллер
- [ ] Worker-процесс (`/apps/worker`)
- [ ] Job Controller (маршрутизация на Sender)
- [ ] Sender-заглушки для всех каналов
- [ ] Обновление `jobs.status` по результату

### 5c — Locker / Heartbeat
- [ ] `jobs.locked_until` при старте job
- [ ] Locker cron-job: поиск зависших заданий
- [ ] Сброс/повторная постановка зависших заданий
- [ ] Retry с экспоненциальным backoff

**Заметки:**

---

## Фаза 6 — Реальные Sender'ы

- [ ] Telegram Sender
- [ ] VK Sender
- [ ] Twitter/X Sender
- [ ] Facebook Sender
- [ ] Webhook Sender (с HMAC подписью)
- [ ] Сохранение `external_id` и `link` в результатах
- [ ] Обновление статусов в `publications.statistics`

**Заметки:**

---

## Фаза 7 — Вебхуки (исходящие)

- [ ] CRUD подписок `/projects/:id/webhooks`
- [ ] Таблица `webhook_subscriptions`
- [ ] Enqueue `dispatch_webhook` после событий публикации
- [ ] Webhook Dispatcher с HMAC-SHA256
- [ ] Retry с экспоненциальным backoff (max 5)
- [ ] Дедупликация по `event_id`
- [ ] Логирование доставок

**Заметки:**

---

## Фаза 8 — Frontend SPA

### 8a — Базовый каркас
- [ ] Vite + React + TypeScript setup
- [ ] Роутинг (React Router)
- [ ] Apollo Client setup (authLink для JWT, errorLink)
- [ ] Auth flow (login, redirect, token в localStorage)
- [ ] codegen типов из GraphQL схемы

### 8b — Календарь / планировщик
- [ ] Компонент выбора проекта
- [ ] Вид «Месяц»
- [ ] Вид «День» / «Неделя»
- [ ] Сводка по статусам
- [ ] Фильтры

### 8c — Редактор публикации
- [ ] Модал/страница создания и редактирования
- [ ] Выбор аккаунтов (мультиселект)
- [ ] Режим «один вариант» vs «по каналам»
- [ ] Rich text + предпросмотр
- [ ] Медиа (drag & drop)
- [ ] Планирование (сейчас/запланировать/черновик)
- [ ] Флаги автоматизации

**Заметки:**

---

## Лог изменений

| Дата | Фаза | Что сделано |
|---|---|---|
| — | — | — |

---

## Известные проблемы / блокеры

<!-- Пиши сюда всё, что замедляет работу -->
