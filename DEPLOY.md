# Развёртывание OpenPost с PostgreSQL

Один сервер, Docker Compose: приложение и PostgreSQL 15. HTTPS завершается на reverse proxy.

## Что понадобится

- Linux-сервер с Docker и плагином `docker compose`.
- Домен и reverse proxy с TLS. В production cookie входа выставляется с флагом `Secure`, поэтому по
  обычному HTTP с внешнего адреса вход в приложение не работает.
- Образ OpenPost. Реестр `ghcr.io/aiteamboard/openpost` приватный: нужен токен GitHub с правом
  `read:packages`.

```bash
echo "$GITHUB_TOKEN" | docker login ghcr.io -u <github-логин> --password-stdin
```

CI (`.github/workflows/container.yml`) публикует образ при push в `main`/`master` и по тегам `v*`.
Теги образа: имя ветки или git-тега, `sha-<коммит>`, `latest` (для ветки по умолчанию).

Собрать образ самому (токен нужен для пакетов `@nodeknit/*`):

```bash
docker build --secret id=github_npm_token,env=GITHUB_TOKEN -t openpost:local .
```

Такая сборка берёт `@nodeknit/*` по dist-tag `commit`, а не по коммитам сабмодулей, как CI.

## 1. Файлы на сервере

```bash
mkdir -p /opt/openpost && cd /opt/openpost
```

`compose.yml`:

```yaml
name: openpost

services:
  db:
    image: postgres:15
    restart: unless-stopped
    environment:
      POSTGRES_USER: openpost
      POSTGRES_DB: openpost
      POSTGRES_PASSWORD: ${DB_PASS:?set DB_PASS in .env}
    volumes:
      - pgdata:/var/lib/postgresql/data
    healthcheck:
      # -h 127.0.0.1: временный сервер первичной инициализации по TCP не отвечает
      test: ["CMD", "pg_isready", "-h", "127.0.0.1", "-U", "openpost", "-d", "openpost"]
      interval: 5s
      timeout: 5s
      retries: 20

  app:
    image: ${OPENPOST_IMAGE:?set OPENPOST_IMAGE in .env}
    restart: unless-stopped
    depends_on:
      db:
        condition: service_healthy
    env_file: .env
    environment:
      NODE_ENV: production
      DB_DIALECT: postgres
      DB_HOST: db
      DB_PORT: "5432"
      DB_USER: openpost
      DB_NAME: openpost
    ports:
      # только localhost: наружу приложение отдаёт reverse proxy
      - "127.0.0.1:17280:17280"
    volumes:
      - media:/app/data
    healthcheck:
      test: ["CMD", "wget", "-qO-", "http://127.0.0.1:17280/health"]
      interval: 10s
      timeout: 5s
      retries: 12
      start_period: 30s

volumes:
  pgdata:
  media:
```

## 2. Секреты и настройки

Создайте `.env` (команда подставит случайные значения):

```bash
umask 077
cat > .env <<EOF
OPENPOST_IMAGE=ghcr.io/aiteamboard/openpost:latest
DB_PASS=$(openssl rand -hex 24)
SECRET=$(openssl rand -hex 32)
JWT_SECRET=$(openssl rand -hex 32)
AP_PASSWORD_SALT=$(openssl rand -hex 32)
MCP_ADMIN_KEY=$(openssl rand -hex 32)
PUBLIC_URL=https://openpost.example.com
TELEGRAM_BOT_TOKEN=
EOF
```

Замените `OPENPOST_IMAGE` на нужный тег (лучше конкретный, а не `latest`) и `PUBLIC_URL` на свой адрес.

| Переменная | Назначение | Что будет при смене |
|---|---|---|
| `DB_PASS` | пароль Postgres | применяется только при создании тома `pgdata`; дальше меняйте через `ALTER USER` и в `.env` |
| `SECRET` | секрет app-manager | обязателен |
| `JWT_SECRET` | подпись токенов входа | все пользователи разлогинятся |
| `AP_PASSWORD_SALT` | соль паролей | **все пароли перестанут подходить** — сохраните копию `.env` |
| `MCP_ADMIN_KEY` | полный доступ к `/mcp` | не нужен админ-ключ — оставьте пустым |
| `PUBLIC_URL` | ссылки в уведомлениях | — |
| `TELEGRAM_BOT_TOKEN` | уведомления и вход из Mini App | необязателен |
| `FCM_SERVICE_ACCOUNT` | push-уведомления в приложение: JSON сервисного аккаунта Firebase или путь к файлу | необязателен; без него push выключен (см. `layers/app-openpost-mobile-api/PUSH.md`) |

Остальные переменные (лимиты медиа, интервалы планировщика) — в `.env.example`.

## 3. Запуск

```bash
docker compose up -d --wait
docker compose logs app | grep -E "Connected to database|Migrations applied"
```

Ожидается `Connected to database (postgres)` и миграции `system:system_init`, `app-adminizer:*`,
`app-openpost:*`. Схема создаётся сама, вручную ничего накатывать не нужно.

## 4. Первый администратор

> **Сделайте это до открытия доступа снаружи.** Пока администратора нет, его может создать любой, кто
> откроет `/admin/init_user`.

В production тестовые пользователи не создаются. На сервере:

```bash
read -rsp "Пароль администратора: " P; echo
printf '{"login":"admin","password":"%s","confirmPassword":"%s"}' "$P" "$P" |
  curl -s -o /dev/null -w '%{http_code}\n' -H 'content-type: application/json' \
    --data-binary @- http://127.0.0.1:17280/admin/init_user
unset P
```

Ответ `302` — запрос принят. Пароль в этой команде не должен содержать `"` и `\`. Проверка:

```bash
docker compose exec db psql -U openpost -d openpost -c 'select id, login, "isAdministrator" from userap'
```

## 5. Reverse proxy

Caddy (`/etc/caddy/Caddyfile`), сертификат выпускается автоматически:

```caddy
openpost.example.com {
    reverse_proxy 127.0.0.1:17280
}
```

nginx (внутри своего `server` с TLS):

```nginx
client_max_body_size 510m;   # видео до MEDIA_MAX_VIDEO_MB=500

location / {
    proxy_pass http://127.0.0.1:17280;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
}
```

Проверка:

```bash
curl -fsS https://openpost.example.com/health      # {"ok":true}
```

Затем войдите на `https://openpost.example.com/login` под `admin`.

## Бэкап

Нужны три вещи: база, том с медиа и `.env`.

```bash
cd /opt/openpost && mkdir -p backup && chmod 700 backup
ts=$(date +%F-%H%M)
docker compose exec -T db pg_dump -U openpost -d openpost -Fc > backup/db-$ts.dump
docker compose exec -T app tar -C /app/data -czf - . > backup/data-$ts.tar.gz
cp .env backup/env-$ts
```

Копии храните вне этого сервера.

## Восстановление

Команды заменяют текущие данные. `<ts>` — метка нужного бэкапа; `.env` должен быть из того же набора
(как минимум тот же `AP_PASSWORD_SALT`).

```bash
docker compose stop app
docker compose exec -T db dropdb -U openpost openpost
docker compose exec -T db createdb -U openpost openpost
docker compose exec -T db pg_restore -U openpost -d openpost --exit-on-error < backup/db-<ts>.dump
docker compose run --rm -T app tar -C /app/data -xzf - < backup/data-<ts>.tar.gz
docker compose up -d --wait
```

## Обновление и откат

1. Сделайте бэкап.
2. Поменяйте `OPENPOST_IMAGE` в `.env`.
3. `docker compose pull app && docker compose up -d --wait` — новые миграции применятся при старте.

Откат: верните прежний `OPENPOST_IMAGE` и восстановите базу из бэкапа, сделанного до обновления. Одной
смены образа недостаточно, если новая версия меняла схему.

`docker compose down -v` удаляет тома с базой и медиа.

### Обновление на UUID (миграция `v18_uuid_ids`)

Эта миграция заменяет числовые id всех таблиц OpenPost на UUID. Она выполняется при старте в одной
транзакции: при ошибке база остаётся прежней, а приложение не запускается. Обратной миграции нет —
вернуться можно только восстановлением бэкапа.

1. Остановите приложение и сделайте бэкап: `docker compose stop app`, затем `pg_dump` из раздела «Бэкап».
2. Проверьте миграцию на копии: восстановите дамп в отдельную базу и запустите на ней новый образ.
3. Обновите образ, `docker compose up -d --wait`, посмотрите `docker compose logs app | grep -E "v18|Migrations"`.
4. Проверка: `select count(*) from legacy_ids;` больше нуля, `select id from projects;` — UUID.
5. Откат: прежний `OPENPOST_IMAGE` **и** восстановление дампа из шага 1.

Таблицу `legacy_ids` не удаляйте: по ней открываются старые ссылки с номерами.

## Внешний (managed) PostgreSQL

Создайте пользователя и базу, где он владелец:

```sql
CREATE USER openpost WITH PASSWORD '...';
CREATE DATABASE openpost OWNER openpost;
```

В `compose.yml` удалите сервис `db`, `depends_on` и том `pgdata`, задайте `DB_HOST`, `DB_PORT`,
`DB_USER`, `DB_NAME`.

**Ограничение:** `config/db.ts` не настраивает SSL. Если провайдер требует TLS-соединение, без доработки
кода подключиться не получится.

## Ограничения

- Только **один экземпляр** приложения: планировщики работают внутри процесса, сессии админки хранятся
  в памяти (после перезапуска в `/admin` нужно войти заново).
- Готового переноса данных из SQLite в Postgres в репозитории нет: Postgres стартует с пустой базой.

## Если не запускается

| Симптом в `docker compose logs app` | Причина |
|---|---|
| `SECRET is not set`, `AP_PASSWORD_SALT is not set` | переменная пустая в `.env` |
| `password authentication failed` | `DB_PASS` отличается от того, с которым создавался том `pgdata` |
| `ECONNREFUSED`, `ENOTFOUND` | неверный `DB_HOST`/`DB_PORT` или база недоступна |
| вход не держится, снова форма логина | сайт открыт по HTTP, а не HTTPS |
