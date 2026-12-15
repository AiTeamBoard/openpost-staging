# Push-уведомления OpenPost: от пустого аккаунта до пришедшего уведомления

Что работает: вариант ушёл на согласование → владельцу проекта и администраторам приходит уведомление на телефон;
тап открывает публикацию. Как это устроено на сервере — README, раздел «Push-уведомления».

```
Android ──FCM-токен──▶ OpenPost (PUT /devices/me/push) ──▶ FCM (Google) ──▶ телефон
iOS     ──FCM-токен──▶ OpenPost                         ──▶ FCM ──▶ APNs (Apple) ──▶ телефон
```

Обе платформы идут через Firebase: приложение регистрирует **FCM-токен**, а с Apple разговаривает Google. Ничего
из этого не обязательно — без ключа `FCM_SERVICE_ACCOUNT` push просто выключен, остальное работает.

Нужны два **разных** артефакта, их постоянно путают:

| | куда | кому |
|---|---|---|
| `google-services.json` (Android), `GoogleService-Info.plist` (iOS) | в сборку приложения | приложению — чтобы получить токен |
| JSON сервисного аккаунта | в `FCM_SERVICE_ACCOUNT` сервера | серверу — чтобы отправлять |

Токен привязан к проекту Firebase, в котором зарегистрировано приложение: сервер с ключом другого проекта получит
`SENDER_ID_MISMATCH` (403). Поэтому у OpenPost **свой проект** — не проект Agentiz.

## 1. Проект Firebase и два приложения

1. https://console.firebase.google.com → **Add project** → `openpost` (аналитику можно отключить).
2. **Build → Cloud Messaging**: должен быть включён *Firebase Cloud Messaging API (V1)*. Старый «server key» не нужен.
3. **Project settings → General → Your apps → Add app**:
   - **Android**, package `app.openpost` (`applicationId` в `composeApp/build.gradle.kts` приложения; он один для
     `debug`, `github` и `release`). Nickname и SHA-1 не нужны. Скачать `google-services.json`.
   - **iOS**, bundle id `cx.m42.openpost` (`BUNDLE_ID` в `iosApp/Configuration/Config.xcconfig`). Скачать `GoogleService-Info.plist`.

Оба файла **не коммитятся** (в репозитории приложения они в `.gitignore`) — в CI их кладут из секретов (п. 4).

## 2. Ключ APNs (только iOS)

Команда Apple у OpenPost — `ZK66E83UL5` (не та, что у Agentiz: ключ Agentiz сюда не подходит).

1. https://developer.apple.com/account → **Keys → +** → имя `OpenPost APNs`, галка **Apple Push Notifications service (APNs)**
   → Register → **Download** `AuthKey_XXXXXXXXXX.p8`. **Скачать можно один раз**; `XXXXXXXXXX` — Key ID.
2. Firebase → **Project settings → Cloud Messaging → Apple app configuration** (приложение `cx.m42.openpost`) →
   **APNs Authentication Key → Upload**: `.p8`, Key ID и Team ID `ZK66E83UL5`.
3. **Identifiers →** App ID `cx.m42.openpost` → включить **Push Notifications** → Save.
4. Перевыпустить provisioning profile (App Store) для этого App ID с тем же distribution-сертификатом и обновить секрет
   `IOS_PROFILE_BASE64` в репозитории приложения: CI подписывает профилем вручную, старый профиль без push-права
   не даст получить APNs-токен.

## 3. Сервисный аккаунт — на сервер

1. Firebase → **Project settings → Service accounts → Generate new private key** → скачается JSON
   (`project_id`, `client_email`, `private_key`).
2. В окружение приложения OpenPost положить **весь JSON** (как есть, одной переменной) или путь к файлу:

       FCM_SERVICE_ACCOUNT={"type":"service_account","project_id":"openpost-…", …}

   Прод (coolify9): переменная окружения контейнера, раздел «Environment»; порядок выкатки и откат —
   `/prj/m42cx-network/notes/openpost-coolify9.md`. Файл `.env` с ключом не коммитить.
3. Перезапуск. В логе при старте должно быть `[openpost/mobile-api] push notifications: on (FCM)`;
   `off (no FCM_SERVICE_ACCOUNT)` — переменная не доехала или JSON не разобрался (причина строкой выше).

## 4. Секреты сборки приложения (GitHub: репозиторий приложения → Settings → Secrets → Actions)

| секрет | что |
|---|---|
| `GOOGLE_SERVICES_JSON_BASE64` | `base64 -w0 google-services.json` — Android (`android.yml`) |
| `GOOGLE_SERVICE_INFO_PLIST_BASE64` | `base64 -w0 GoogleService-Info.plist` — iOS (`ios.yml`) |
| `IOS_PROFILE_BASE64` | новый профиль из п. 2.4 |

Без файла сборка проходит, но push в ней не работает (Android) или не запускается (iOS, `FirebaseApp.configure()` падает).

## 5. Проверка

1. `GET /api/mobile/about` → `"push": true`.
2. Войти в приложении, разрешить уведомления. В `mobile_devices` у строки устройства появляется `push_token`
   (`device.push: true` в `GET /api/mobile/me`).
3. Отправить вариант на согласование (агентом или из интерфейса): через ~8 секунд на телефон приходит
   «<проект>: <публикация> · <площадка> ждёт согласования». Не приходит тому, кто отправил сам.
4. Тап открывает публикацию нужного подключения.

Не пришло — в логе сервера строка `[openpost/push] to a … device failed: <причина>`:

| причина | что произошло | что делать |
|---|---|---|
| `invalid-token` | FCM `UNREGISTERED` | ничего: токен забыт, приложение отдаст новый при следующем запуске |
| `rate-limited` | 429 | ничего: повторов нет, пуш в ленте приложения всё равно виден |
| `temporary-error` | 5xx, таймаут, Google недоступен | то же; если постоянно — сеть сервера |
| `unknown` | 401/403 (плохой ключ; **токен другого проекта Firebase**), 400 (кривое сообщение) | проверить, что ключ из того же проекта, что и `google-services.json`; ключ не отозван |

Частное: Android 13+ без разрешения `POST_NOTIFICATIONS` токен не выдаётся — отказ нормален, приложение работает
без уведомлений. iOS на симуляторе push не получает — проверять на телефоне (TestFlight).
