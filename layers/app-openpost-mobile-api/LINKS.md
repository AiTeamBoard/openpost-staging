# Universal Links и App Links: синхронные ссылки между сайтом и приложением

Единый канонический формат ссылки OpenPost — обычный HTTPS URL веб-версии (`https://openpost.m42.cx/project/...`):
- в браузере (или на устройстве без приложения) ссылка открывает нужный экран сайта (после `/login?next=...`, если нет сессии);
- на iPhone и Android с установленным приложением ОС перехватывает её и открывает тот же экран внутри OpenPost;
- веб-only страницы (`/project/:pid/notes`, `/project/:pid/consult`, `/project/:pid/publication/new`, старые числовые `/project/12/...`, `/admin`, `/login`, `/api/*` и т. д.) всегда уходят в браузер.

Сервер автоматически отдаёт файлы верификации (без авторизации и редиректов, `Content-Type: application/json`):
- `GET /.well-known/apple-app-site-association` (и алиас `GET /apple-app-site-association`)
- `GET /.well-known/assetlinks.json`

Код: `layers/app-openpost-mobile-api/http/wellKnown.ts`.

## 1. Переменные окружения сервера

| переменная | значение по умолчанию | назначение |
|---|---|---|
| `APP_LINKS_IOS_APP_IDS` | `ZK66E83UL5.cx.m42.openpost` | Список `<TeamID>.<BundleID>` через запятую для iOS AASA. `off` отключает (отдаёт `details: []`). |
| `APP_LINKS_ANDROID_PACKAGE` | `app.openpost` | `applicationId` Android-приложения для `assetlinks.json`. |
| `APP_LINKS_ANDROID_SHA256` | *(пусто)* | Список SHA-256 отпечатков сертификатов подписи APK через запятую. Принимаются как `AA:BB:...` (из `keytool`/`apksigner`), так и 64-hex без двоеточий (поле `"signer"` из `update.json`). |

## 2. Настройка iOS (Apple Developer Portal)

Команда Apple у OpenPost — `ZK66E83UL5`, bundle id — `cx.m42.openpost`.

1. https://developer.apple.com/account → **Certificates, Identifiers & Profiles → Identifiers** → `cx.m42.openpost`.
2. Включить capability **Associated Domains** → Save.
3. Перевыпустить App Store provisioning profile для `cx.m42.openpost` с тем же distribution-сертификатом.
4. Закодировать новый профиль и обновить GitHub secret `IOS_PROFILE_BASE64` в репозитории `openpost-app`:
   ```bash
   base64 -w0 OpenPost_AppStore.mobileprovision
   ```
   Скрипт `scripts/ios-ci-signing.py` в CI проверяет наличие `com.apple.developer.associated-domains` в профиле перед сборкой TestFlight.

Entitlements в приложении (`iosApp.entitlements`, `iosAppDebug.entitlements`) уже содержат `applinks:openpost.m42.cx`.

## 3. Настройка Android (SHA-256 подписи APK)

Получить отпечаток можно любым из способов:

1. Из логов CI GitHub Actions (`.github/workflows/android.yml`, шаг **Verify the APK and write update.json** печатает строку `SHA-256 (for APP_LINKS_ANDROID_SHA256): AA:BB:...`).
2. Из `update.json` опубликованного релиза (поле `"signer"` — 64-hex без двоеточий; сервер сам нормализует его к `AA:BB:...`).
3. Локально из APK или keystore:
   ```bash
   apksigner verify --print-certs openpost-1001.apk
   # или
   keytool -list -v -keystore upload.jks -alias <alias> | grep SHA256
   ```

Если используются несколько сборок (GitHub Releases, Google Play App Signing, debug), укажите все их отпечатки через запятую в `APP_LINKS_ANDROID_SHA256`.

> Формат поля `"signer"` в `update.json` **менять нельзя** — Superizer проверяет его как 64-hex в нижнем регистре при самообновлении.

## 4. Проверка reverse proxy (Coolify / Caddy / nginx)

Оба адреса обязаны отвечать **HTTP 200** напрямую (без `301`/`302`, без basic auth и без trailing slash):

```bash
curl -i https://openpost.m42.cx/.well-known/apple-app-site-association
curl -i https://openpost.m42.cx/.well-known/assetlinks.json
```

Ожидается:
- `HTTP/2 200` (или `HTTP/1.1 200`)
- `content-type: application/json; charset=utf-8`
- валидный JSON (`details` не пуст для iOS, `sha256_cert_fingerprints` содержит отпечаток для Android).

## 5. Проверка на устройствах

### Android
```bash
# Заставить систему перепроверить домен (если меняли assetlinks.json):
adb shell pm verify-app-links --re-verify app.openpost

# Статус верификации (ожидается `verified` для openpost.m42.cx):
adb shell pm get-app-links app.openpost

# Имитация клика по ссылке:
adb shell am start -W -a android.intent.action.VIEW -d "https://openpost.m42.cx/project/<uuid>/review"
```

### iOS (TestFlight)
1. После установки новой сборки iOS сама запрашивает AASA (через CDN Apple; обновление кеша Apple может занять несколько часов).
2. Проверить, что тап по `https://openpost.m42.cx/project/<uuid>/review` из Telegram или Заметок открывает экран очереди в приложении (холодный и тёплый старт).
3. Проверить, что веб-only ссылка `https://openpost.m42.cx/project/<uuid>/notes` открывается в Safari.
4. Проверить, что кнопка «Поделиться» открывает системный Share Sheet (в т. ч. на iPad без падения popover).
5. На ПК и телефоне без приложения та же ссылка открывает соответствующий экран сайта (с возвратом после `/login`).
