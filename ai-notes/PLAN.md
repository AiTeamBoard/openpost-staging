# OpenPost — План реализации

## Концепция системы

Система планирования публикаций в социальных сетях.

Пользователь создаёт **публикацию** → она падает в **очередь заданий** → **Worker** забирает задание через **JobController**, выполняет публикацию и **отчитывается о результате**. Если Worker не отчитался вовремя — **Locker** обнаруживает зависшее задание и возвращает его в очередь.

---

## Стек

- **Backend:** Node.js + Apollo Server + TypeScript
- **API:** GraphQL (единственная точка входа `/graphql`)
- **Frontend:** React + TypeScript + Apollo Client
- **DB:** PostgreSQL
- **Queue:** таблица `jobs` в PostgreSQL (простая очередь через polling/SELECT FOR UPDATE SKIP LOCKED)

> Никаких внешних очередей (Redis, RabbitMQ) на этом этапе — только БД.
> REST остаётся только для загрузки файлов (`POST /upload`) — GraphQL не подходит для multipart.

---

## GraphQL Schema

Вся схема объявляется в SDL. Файл: `/src/schema/index.graphql` (или разбита по доменам в `/src/schema/*.graphql`).

### Скалярные типы

```graphql
scalar DateTime   # ISO 8601 строка, например "2025-06-03T15:00:00Z"
scalar JSON       # произвольный JSON-объект (для payload)
```

### Энумы

```graphql
enum SocialNetwork {
  telegram
  vk
  twitter
  facebook
  webhook
}

enum PublicationStatus {
  draft
  scheduled
  waiting
  published
  error
  deleted
}

enum JobStatus {
  pending
  running
  succeeded
  failed
}
```

### Типы

```graphql
type User {
  id: ID!
  email: String!
  name: String!
  timezone: String!
  language: String!
  createdAt: DateTime!
}

type Project {
  id: ID!
  name: String!
  timezone: String!
  createdAt: DateTime!
  # вложенные данные — резолвятся отдельно
  accounts: [Account!]!
  rubrics: [Rubric!]!
}

type Account {
  id: ID!
  projectId: ID!
  socialNetwork: SocialNetwork!
  name: String!
  isActive: Boolean!
  createdAt: DateTime!
  # credentials намеренно не отдаются клиенту
}

type Rubric {
  id: ID!
  projectId: ID!
  name: String!
  color: String
}

type Publication {
  id: ID!
  projectId: ID!
  name: String!
  scheduledAt: DateTime
  status: PublicationStatus!
  createdAt: DateTime!
  updatedAt: DateTime!
  variants: [PostVariant!]!
  accounts: [Account!]!
}

type PostVariant {
  id: ID!
  publicicationId: ID!
  account: Account        # null = общий вариант для всех каналов
  content: String!        # HTML
  comment: String
  mediaUrls: [String!]!
  createdAt: DateTime!
}

# Агрегация для ячейки календаря
type CalendarDay {
  date: String!           # "YYYY-MM-DD"
  counts: StatusCounts!
}

type StatusCounts {
  draft: Int!
  scheduled: Int!
  waiting: Int!
  published: Int!
  error: Int!
}

type AuthPayload {
  token: String!
  user: User!
}
```

### Queries

```graphql
type Query {
  # Auth
  me: User!

  # Projects
  projects: [Project!]!
  project(id: ID!): Project!

  # Accounts
  accounts(projectId: ID!): [Account!]!

  # Rubrics
  rubrics(projectId: ID!): [Rubric!]!

  # Publications
  publications(
    projectId: ID!
    date: String           # фильтр по одному дню "YYYY-MM-DD"
    dateFrom: String
    dateTo: String
    status: PublicationStatus
    page: Int
    perPage: Int
  ): PublicationList!

  publication(id: ID!): Publication!

  # Календарь: точки-индикаторы по дням месяца
  publicationsCalendar(projectId: ID!, month: String!): [CalendarDay!]!

  # Счётчики по статусам для боковой панели
  publicationCounters(projectId: ID!, date: String!): StatusCounts!

  # Каталоги
  socialNetworks: [SocialNetworkInfo!]!
  timezones: [String!]!
}

type PublicationList {
  items: [Publication!]!
  total: Int!
  page: Int!
  perPage: Int!
}

type SocialNetworkInfo {
  id: SocialNetwork!
  label: String!
}
```

### Mutations

```graphql
type Mutation {
  # Auth
  login(email: String!, password: String!): AuthPayload!
  logout: Boolean!

  # Projects
  createProject(input: CreateProjectInput!): Project!
  updateProject(id: ID!, input: UpdateProjectInput!): Project!
  deleteProject(id: ID!): Boolean!

  # Accounts
  createAccount(projectId: ID!, input: CreateAccountInput!): Account!
  updateAccount(id: ID!, input: UpdateAccountInput!): Account!
  deleteAccount(id: ID!): Boolean!

  # Rubrics
  createRubric(projectId: ID!, input: CreateRubricInput!): Rubric!
  updateRubric(id: ID!, input: UpdateRubricInput!): Rubric!
  deleteRubric(id: ID!): Boolean!

  # Publications
  createPublication(input: CreatePublicationInput!): Publication!
  updatePublication(id: ID!, input: UpdatePublicationInput!): Publication!
  deletePublication(id: ID!): Boolean!
}
```

### Input-типы

```graphql
input CreateProjectInput {
  name: String!
  timezone: String!
}

input UpdateProjectInput {
  name: String
  timezone: String
}

input CreateAccountInput {
  socialNetwork: SocialNetwork!
  name: String!
  credentials: String!    # JSON-строка с токенами, шифруется на сервере
}

input UpdateAccountInput {
  name: String
  credentials: String
  isActive: Boolean
}

input CreateRubricInput {
  name: String!
  color: String
}

input UpdateRubricInput {
  name: String
  color: String
}

input PostVariantInput {
  accountId: ID           # null = общий вариант
  content: String!
  comment: String
  mediaUrls: [String!]
}

input CreatePublicationInput {
  projectId: ID!
  name: String!
  accountIds: [ID!]!
  scheduledAt: DateTime
  status: PublicationStatus!  # draft | scheduled
  variants: [PostVariantInput!]!
}

input UpdatePublicationInput {
  name: String
  accountIds: [ID!]
  scheduledAt: DateTime
  status: PublicationStatus
  variants: [PostVariantInput!]
}
```

---

## Структура сервера

```
/src
  /schema          — SDL-файлы схемы GraphQL (*.graphql)
  /resolvers       — резолверы (по доменам)
    auth.resolver.ts
    user.resolver.ts
    project.resolver.ts
    account.resolver.ts
    rubric.resolver.ts
    publication.resolver.ts
    catalog.resolver.ts
  /services        — бизнес-логика (независима от GraphQL)
    auth.service.ts
    project.service.ts
    account.service.ts
    publication.service.ts
    queue.service.ts
  /db              — запросы к БД (репозитории)
    users.repo.ts
    projects.repo.ts
    accounts.repo.ts
    publications.repo.ts
    jobs.repo.ts
  /models          — TypeScript-интерфейсы доменных объектов
  /middleware      — auth-контекст, error formatting
  /queue           — постановка заданий в очередь
  /worker          — Worker, JobController, Locker
  /senders         — реализации отправщиков
  server.ts        — Apollo Server + Express (для /upload)
```

---

## Фазы реализации

### Фаза 1 — Сервер: структура, модели, Auth
**Зависит от:** ничего
**Блокирует:** Фазы 2, 3, 4

Задача: поднять Apollo Server с базовой авторизацией. Auth намеренно простой — email/password + JWT-токен.

#### Модели (TypeScript-интерфейсы + таблицы БД)

**User**
```ts
interface User {
  id: number
  email: string
  password_hash: string
  name: string
  timezone: string       // IANA, например 'Europe/Moscow'
  language: string       // 'ru' | 'en'
  created_at: Date
}
```

**Project**
```ts
interface Project {
  id: number
  user_id: number
  name: string
  timezone: string
  created_at: Date
}
```

**Account** (подключённый канал)
```ts
interface Account {
  id: number
  project_id: number
  social_network: 'telegram' | 'vk' | 'twitter' | 'facebook' | 'webhook'
  name: string
  credentials: string   // зашифрованный JSON с токенами
  is_active: boolean
  created_at: Date
}
```

**Publication**
```ts
interface Publication {
  id: number
  project_id: number
  user_id: number
  name: string
  scheduled_at: Date | null
  status: 'draft' | 'scheduled' | 'waiting' | 'published' | 'error' | 'deleted'
  created_at: Date
  updated_at: Date
}
```

**PostVariant** (контент для конкретного канала или общий)
```ts
interface PostVariant {
  id: number
  publication_id: number
  account_id: number | null   // null = общий вариант для всех
  content: string             // HTML
  comment: string | null      // первый комментарий
  media_urls: string[]        // URL файлов (из /upload)
  created_at: Date
}
```

**Job** (задание в очереди)
```ts
interface Job {
  id: number
  type: 'publish'
  publication_id: number
  account_id: number
  run_at: Date
  status: 'pending' | 'running' | 'succeeded' | 'failed'
  attempt: number
  max_attempts: number       // default 3
  locked_until: Date | null  // Worker выставляет при старте
  last_error: string | null
  payload: object            // снимок варианта на момент постановки
  created_at: Date
  updated_at: Date
}
```

#### Auth resolvers

```ts
// Mutation.login
async login(_, { email, password }, ctx) {
  const user = await AuthService.login(email, password)  // выбрасывает если неверные данные
  const token = jwt.sign({ userId: user.id }, JWT_SECRET, { expiresIn: '30d' })
  return { token, user }
}

// Mutation.logout
async logout(_, __, ctx) {
  requireAuth(ctx)
  // опционально: blacklist токена
  return true
}

// Query.me
async me(_, __, ctx) {
  requireAuth(ctx)
  return ctx.user
}
```

**Контекст Apollo (`context`):**
```ts
interface AppContext {
  user: User | null
}

// context-функция для Apollo Server:
async function buildContext({ req }): Promise<AppContext> {
  const token = req.headers.authorization?.replace('Bearer ', '')
  if (!token) return { user: null }
  try {
    const payload = jwt.verify(token, JWT_SECRET) as { userId: number }
    const user = await UsersRepo.findById(payload.userId)
    return { user }
  } catch {
    return { user: null }
  }
}
```

**Хелпер авторизации:**
```ts
function requireAuth(ctx: AppContext): asserts ctx is { user: User } {
  if (!ctx.user) throw new GraphQLError('Unauthorized', { extensions: { code: 'UNAUTHENTICATED' } })
}
```

**Результат фазы:** сервер запускается, можно вызвать `mutation { login(...) { token } }`

---

### Фаза 2 — Сервер: резолверы проектов и аккаунтов
**Зависит от:** Фаза 1
**Блокирует:** Фазы 3, 4

#### ProjectResolver

```ts
// Query.projects
async projects(_, __, ctx) {
  requireAuth(ctx)
  return ProjectsRepo.findByUserId(ctx.user.id)
}

// Query.project
async project(_, { id }, ctx) {
  requireAuth(ctx)
  const project = await ProjectsRepo.findById(id)
  if (project.user_id !== ctx.user.id) throw new GraphQLError('Forbidden', { extensions: { code: 'FORBIDDEN' } })
  return project
}

// Project.accounts  (field resolver)
async accounts(project, _, ctx) {
  return AccountsRepo.findByProjectId(project.id)
}

// Project.rubrics  (field resolver)
async rubrics(project, _, ctx) {
  return RubricsRepo.findByProjectId(project.id)
}

// Mutation.createProject
async createProject(_, { input }, ctx) {
  requireAuth(ctx)
  return ProjectsRepo.create({ ...input, user_id: ctx.user.id })
}

// Mutation.updateProject
async updateProject(_, { id, input }, ctx) {
  requireAuth(ctx)
  await assertProjectOwner(id, ctx.user.id)
  return ProjectsRepo.update(id, input)
}

// Mutation.deleteProject
async deleteProject(_, { id }, ctx) {
  requireAuth(ctx)
  await assertProjectOwner(id, ctx.user.id)
  await ProjectsRepo.delete(id)
  return true
}
```

#### AccountResolver

```ts
// Query.accounts
async accounts(_, { projectId }, ctx) {
  requireAuth(ctx)
  await assertProjectOwner(projectId, ctx.user.id)
  return AccountsRepo.findByProjectId(projectId)
}

// Mutation.createAccount
async createAccount(_, { projectId, input }, ctx) {
  requireAuth(ctx)
  await assertProjectOwner(projectId, ctx.user.id)
  const encrypted = encrypt(input.credentials)
  return AccountsRepo.create({ ...input, credentials: encrypted, project_id: projectId })
}

// Mutation.updateAccount / deleteAccount — аналогично
```

**Результат фазы:** можно создавать проекты, подключать аккаунты

---

### Фаза 3 — Сервер: резолверы публикаций
**Зависит от:** Фаза 2
**Блокирует:** Фаза 4

#### PublicationResolver

```ts
// Query.publications
async publications(_, { projectId, date, dateFrom, dateTo, status, page = 1, perPage = 50 }, ctx) {
  requireAuth(ctx)
  await assertProjectOwner(projectId, ctx.user.id)
  return PublicationsRepo.list({ projectId, date, dateFrom, dateTo, status, page, perPage })
}

// Query.publication
async publication(_, { id }, ctx) {
  requireAuth(ctx)
  const pub = await PublicationsRepo.findById(id)
  await assertProjectOwner(pub.project_id, ctx.user.id)
  return pub
}

// Publication.variants  (field resolver)
async variants(publication, _, ctx) {
  return PostVariantsRepo.findByPublicationId(publication.id)
}

// Publication.accounts  (field resolver)
async accounts(publication, _, ctx) {
  return AccountsRepo.findByPublicationId(publication.id)
}

// Query.publicationsCalendar
// Возвращает массив CalendarDay для отображения точек-индикаторов
async publicationsCalendar(_, { projectId, month }, ctx) {
  requireAuth(ctx)
  await assertProjectOwner(projectId, ctx.user.id)
  // month = "2025-06"
  return PublicationsRepo.getCalendarAggregation(projectId, month)
}

// Query.publicationCounters
async publicationCounters(_, { projectId, date }, ctx) {
  requireAuth(ctx)
  await assertProjectOwner(projectId, ctx.user.id)
  return PublicationsRepo.getCounters(projectId, date)
}

// Mutation.createPublication
async createPublication(_, { input }, ctx) {
  requireAuth(ctx)
  await assertProjectOwner(input.projectId, ctx.user.id)
  const publication = await PublicationsService.create(input, ctx.user.id)
  // если status === 'scheduled' → enqueue jobs
  if (input.status === 'scheduled') {
    await QueueService.enqueue(publication, input.accountIds)
  }
  return publication
}

// Mutation.updatePublication
async updatePublication(_, { id, input }, ctx) {
  requireAuth(ctx)
  const pub = await PublicationsRepo.findById(id)
  await assertProjectOwner(pub.project_id, ctx.user.id)
  const updated = await PublicationsService.update(id, input)
  // пересчитать jobs если изменилось время или статус
  await QueueService.reschedule(updated)
  return updated
}

// Mutation.deletePublication  (мягкое удаление)
async deletePublication(_, { id }, ctx) {
  requireAuth(ctx)
  const pub = await PublicationsRepo.findById(id)
  await assertProjectOwner(pub.project_id, ctx.user.id)
  await PublicationsRepo.update(id, { status: 'deleted' })
  return true
}
```

**Результат фазы:** полный CRUD публикаций, данные для календаря

---

### Фаза 4 — Сервер: очередь, Worker, Locker
**Зависит от:** Фаза 3
**Блокирует:** Фаза 5 (реальные отправщики)

Это ядро планировщика. Всё реализовано через таблицу `jobs` в PostgreSQL — никаких внешних брокеров.

#### Постановка задания (`/src/queue/enqueue.ts`)

Вызывается из PublicationResolver при создании/обновлении scheduled-публикации.

```ts
// для каждого account_id из publication.accountIds
await JobsRepo.bulkCreate(
  publication.accountIds.map((accountId) => ({
    type: 'publish',
    publication_id: publication.id,
    account_id: accountId,
    run_at: publication.scheduled_at,
    status: 'pending',
    attempt: 0,
    max_attempts: 3,
    payload: getVariantSnapshot(publication, accountId),
  }))
)
```

#### Worker (`/src/worker/worker.ts`)

Запускается как отдельный процесс (или `setInterval` в dev). Алгоритм:

```ts
// каждые 5 секунд:
const jobs = await db.transaction(async (trx) => {
  return JobsRepo.claimPending({ limit: 10, lockMinutes: 5, trx })
  // SELECT ... FOR UPDATE SKIP LOCKED
  // UPDATE status='running', locked_until=now()+5min
})

for (const job of jobs) {
  JobController.process(job)  // async, не ждём
}
```

#### JobController (`/src/worker/job-controller.ts`)

Принимает job, выбирает нужный Sender по `account.social_network`, вызывает его. После выполнения — отчитывается:

```ts
try {
  const result = await Sender.send(job)
  await JobsRepo.update(job.id, { status: 'succeeded' })

  // если все jobs по этой публикации succeeded — обновить статус публикации
  const pending = await JobsRepo.countNotSucceeded(job.publication_id)
  if (pending === 0) {
    await PublicationsRepo.update(job.publication_id, { status: 'published' })
  }
} catch (error) {
  await JobsRepo.update(job.id, { status: 'failed', last_error: error.message })

  if (job.attempt < job.max_attempts) {
    // retry с экспоненциальным backoff
    await JobsRepo.create({
      ...job,
      id: undefined,
      status: 'pending',
      attempt: job.attempt + 1,
      locked_until: null,
      run_at: new Date(Date.now() + 2 ** job.attempt * 60_000), // 1m, 2m, 4m...
    })
  } else {
    await PublicationsRepo.update(job.publication_id, { status: 'error' })
  }
}
```

> Что делают Sender'ы — описывается в Фазе 5. Здесь только контракт: принял job → вернул `{ success, external_id?, error? }`.

#### Locker (`/src/worker/locker.ts`)

Запускается каждые 60 секунд. Ищет зависшие задания:

```ts
const stuckJobs = await JobsRepo.findStuck()  // status='running' AND locked_until < now()

for (const job of stuckJobs) {
  if (job.attempt < job.max_attempts) {
    await JobsRepo.update(job.id, {
      status: 'pending',
      locked_until: null,
      attempt: job.attempt + 1,
    })
  } else {
    await JobsRepo.update(job.id, { status: 'failed', last_error: 'timeout: worker did not report' })
    await PublicationsRepo.update(job.publication_id, { status: 'error' })
  }
}
```

**Результат фазы:** задания ставятся в очередь, Worker выполняет их, Locker подбирает зависшие

---

### Фаза 5 — Сервер: Sender'ы (реальные отправщики)
**Зависит от:** Фаза 4
**Блокирует:** ничего

Каждый Sender реализует один интерфейс:

```ts
interface Sender {
  send(job: Job, account: Account, variant: PostVariant): Promise<SendResult>
}

interface SendResult {
  success: boolean
  external_id?: string   // id поста в соцсети
  link?: string          // ссылка на пост
  error?: string
}
```

Реализации:
- `TelegramSender` — Bot API: `sendMessage`, `sendPhoto`, `sendMediaGroup`
- `VkSender` — VK API v5: `wall.post`
- `TwitterSender` — Twitter API v2: `POST /tweets`
- `FacebookSender` — Meta Graph API: `/{page-id}/feed`
- `WebhookSender` — POST на URL подписчика с HMAC-SHA256 подписью

**Результат фазы:** реальная отправка в соцсети работает end-to-end

---

### Фаза 6 — Frontend: экраны и взаимодействие с GraphQL API

**Зависит от:** Фаза 3 (API готово)
**Стек:** React + Apollo Client + TypeScript + Vite

Apollo Client отправляет GraphQL-запросы на `/graphql`. JWT передаётся через HTTP-заголовок `Authorization: Bearer <token>` (настраивается в `authLink`).

#### 6a — Экран: Авторизация (`/login`)

```graphql
mutation Login($email: String!, $password: String!) {
  login(email: $email, password: $password) {
    token
    user { id name email }
  }
}
```

- Сохранить `token` в `localStorage`
- При успехе — редирект на `/`
- Если токен уже есть — редирект сразу

---

#### 6b — Экран: Список проектов (`/`)

```graphql
query Projects {
  projects {
    id name timezone createdAt
  }
}

mutation CreateProject($input: CreateProjectInput!) {
  createProject(input: $input) {
    id name timezone
  }
}
```

---

#### 6c — Экран: Календарь (`/projects/:id/calendar`)

```graphql
query CalendarMonth($projectId: ID!, $month: String!) {
  publicationsCalendar(projectId: $projectId, month: $month) {
    date
    counts { draft scheduled waiting published error }
  }
}

query PublicationsForDay($projectId: ID!, $date: String!) {
  publications(projectId: $projectId, date: $date) {
    items {
      id name scheduledAt status
      accounts { id name socialNetwork }
      variants { content }
    }
  }
  publicationCounters(projectId: $projectId, date: $date) {
    draft scheduled waiting published error
  }
}
```

---

#### 6d — Панель: Редактор публикации

```graphql
query ProjectAccounts($projectId: ID!) {
  accounts(projectId: $projectId) {
    id name socialNetwork isActive
  }
}

mutation CreatePublication($input: CreatePublicationInput!) {
  createPublication(input: $input) {
    id name status scheduledAt
  }
}

mutation UpdatePublication($id: ID!, $input: UpdatePublicationInput!) {
  updatePublication(id: $id, input: $input) {
    id name status scheduledAt
    variants { id accountId content comment mediaUrls }
  }
}

mutation DeletePublication($id: ID!) {
  deletePublication(id: $id)
}
```

---

#### 6e — Экран: Настройки проекта (`/projects/:id/settings`)

```graphql
query ProjectSettings($id: ID!) {
  project(id: $id) {
    id name timezone
    accounts { id name socialNetwork isActive }
    rubrics { id name color }
  }
}

mutation UpdateProject($id: ID!, $input: UpdateProjectInput!) {
  updateProject(id: $id, input: $input) { id name timezone }
}

mutation CreateAccount($projectId: ID!, $input: CreateAccountInput!) {
  createAccount(projectId: $projectId, input: $input) { id name socialNetwork }
}

mutation DeleteAccount($id: ID!) {
  deleteAccount(id: $id)
}
```

---

## Полная схема резолверов

```
Query
  me
  projects
  project(id)
  accounts(projectId)
  rubrics(projectId)
  publications(projectId, date?, dateFrom?, dateTo?, status?, page?, perPage?)
  publication(id)
  publicationsCalendar(projectId, month)
  publicationCounters(projectId, date)
  socialNetworks
  timezones

Mutation
  login(email, password)
  logout
  createProject(input)
  updateProject(id, input)
  deleteProject(id)
  createAccount(projectId, input)
  updateAccount(id, input)
  deleteAccount(id)
  createRubric(projectId, input)
  updateRubric(id, input)
  deleteRubric(id)
  createPublication(input)
  updatePublication(id, input)
  deletePublication(id)

Field Resolvers (на типах)
  Project.accounts
  Project.rubrics
  Publication.variants
  Publication.accounts
  PostVariant.account
```

---

## REST endpoint (только для файлов)

```
POST /upload         — загрузить файл, вернуть URL
DELETE /upload/:key  — удалить файл
```

GraphQL не используется для загрузки файлов — только multipart/form-data через Express.

---

## Граф зависимостей фаз

```
Фаза 1 (Auth + модели + структура)
    └── Фаза 2 (Проекты, Аккаунты)
            └── Фаза 3 (Публикации CRUD)
                    ├── Фаза 4 (Очередь + Worker + Locker)
                    │       └── Фаза 5 (Реальные Sender'ы)
                    └── Фаза 6 (Frontend)
```

Фронтенд (Фаза 6) начинается параллельно с Фазой 4 — к тому моменту API (Фазы 1–3) уже готово.

---

## Критический путь

**Фаза 1 → 2 → 3 → 4 → 5**

Даёт полный рабочий цикл: создание публикации → очередь → отправка → отчёт о результате.
Frontend (Фаза 6) строится поверх готового API.
