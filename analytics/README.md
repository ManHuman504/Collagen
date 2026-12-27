# Collagen Command Center — аналитика «Коллагена»

Независимый от приложения аналитический бэкенд и веб-панель для просмотра анонимной статистики.
Работает на чистом Node.js 22+ (встроенные `node:http`, `node:fs`, `node:crypto`, `node:test`), без npm-зависимостей,
сборки и внешних сервисов. Все данные лежат локально в `analytics/data/` (папка создаётся автоматически и добавлена в `.gitignore`).

```
analytics/
├── lib.mjs            # валидация, хранилище, агрегаты, retention, overview
├── server.mjs         # HTTP-сервер: приём событий/оценок, API, статика Command Center
├── seed.mjs           # генератор демо-данных (запускается только вручную)
├── server.test.mjs    # тесты (node:test)
├── public/            # Command Center: index.html, app.js, styles.css, favicon.svg, fonts/
└── data/              # создаётся при запуске (в .gitignore)
```

## Запуск

```bash
ANALYTICS_PORT=8788 node analytics/server.mjs
```

Откройте панель: **http://127.0.0.1:8788/**

Переменные окружения:

| Переменная | По умолчанию | Назначение |
| --- | --- | --- |
| `ANALYTICS_PORT` | `8788` | порт HTTP-сервера |
| `ANALYTICS_HOST` | `127.0.0.1` | адрес прослушивания (сервер локальный; `0.0.0.0` — только осознанно) |
| `ANALYTICS_DATA_DIR` | `analytics/data` | папка для `events.jsonl`, `ratings.jsonl`, `installs.json`, `aggregates.json`, `meta.json` (создаётся с правами `0700`, файлы `0600`) |
| `ANALYTICS_ADMIN_USER` | `admin` | логин Basic Auth для панели и `/api/*` (если задан пароль) |
| `ANALYTICS_ADMIN_PASSWORD` | пусто | если задан — панель, статика и `/api/*` требуют Basic Auth; `/health` и `/v1/*` остаются публичными |

При старте сервер поднимает данные из `data/`, применяет retention и далее раз в час повторяет очистку.
Остановка — `Ctrl+C` (SIGINT/SIGTERM): сервер дожидается очереди записи и завершается.

## Эндпоинты

| Метод | Путь | Ответ |
| --- | --- | --- |
| `GET` | `/health` | `200 {"ok":true}` |
| `POST` | `/v1/events` | `200 {"ok":true,"accepted":N,"duplicates":M}`; `400` при ошибке валидации; `413` при теле > 256 КБ |
| `POST` | `/v1/ratings` | `204 No Content`; `400` при ошибке валидации |
| `GET` | `/api/overview?period=...` | `200` JSON (см. ниже); `period` по умолчанию `30d`; неизвестный период → `400` |
| `OPTIONS` | `/v1/*` | `204` (CORS preflight только для публичного приёма) |
| `GET` | `/` и `/assets/...` | статика Command Center (HTML, JS, CSS, шрифты, favicon) |

CORS (`Access-Control-Allow-Origin: *`, `Access-Control-Allow-Methods: POST, GET, OPTIONS`,
`Access-Control-Allow-Headers: Content-Type`) отдаётся **только для `/v1/*`** — чтобы Tauri webview мог отправлять события и оценки.
Панель, статика и `/api/overview` CORS-заголовков не имеют: браузерная страница с другого origin не прочитает статистику и отзывы.
Cookie не выставляются. Ответы API отдаются с `Cache-Control: no-store`.

Идентификаторы `__proto__`, `constructor`, `prototype` отклоняются (`400`), а реестр установок и агрегаты хранятся в
объектах без прототипа — prototype pollution через `installationId` невозможна.

Периоды: `24h`, `7d`, `30d`, `90d`, `6m` (183 дня), `1y` (365 дней), `all` (всё время в пределах хранения).

## Приём событий

`POST /v1/events` — батч из 1–50 событий:

```json
{
  "installationId": "0f4c2a9e-7b1d-4c3e-9a55-2d6b8e1f0a11",
  "events": [
    {
      "name": "app_open",
      "ts": 1782403200000,
      "sessionId": "s-2026-06-15-1",
      "props": { "version": "0.3.0", "platform": "linux", "arch": "x64", "tz": "Europe/Moscow" }
    }
  ]
}
```

- `installationId` — непустая строка 1–64 символов `[A-Za-z0-9._:-]` (случайный UUID, не привязан к личности).
- `ts` — миллисекунды epoch, не раньше 2020-01-01 и не позже `now + 10 минут` (запас на расхождение часов).
- `sessionId` — необязательная строка 1–64 символов того же алфавита.
- `props` — необязательный плоский объект примитивов (string / number / boolean), не более 64 ключей.
  **Сохраняются только описанные ниже поля**; неизвестные ключи отбрасываются, вложенные объекты и массивы
  отклоняются с `400`. Строковые значения очищаются от управляющих символов и обрезаются до лимита поля.
- Лишние поля верхнего уровня (в батче или событии) отклоняются с `400`; битый JSON, пустое тело → `400`.
- Тело запроса — не больше 256 КБ (`413` при превышении, в том числе для chunked).
- **Дедупликация:** точные повторы события (совпадают `installationId`, `name`, `ts`, `sessionId` и очищенные `props`)
  игнорируются — повторная отправка батча после сетевой ошибки безопасна. Отпечатки последних 5000 событий
  восстанавливаются при старте, в памяти хранится до 50 000.

### События и разрешённые `props`

| Событие | `props` (что сохраняется) |
| --- | --- |
| `app_open` | `version` (≤32), `platform` (slug, ≤32), `arch` (slug, ≤32), `tz` (≤64) |
| `session_heartbeat` | `activeSeconds` (0…86 400) — прирост активного времени с прошлого хартбета; если его нет, берётся `durationSec` (0…2 678 400) как прирост |
| `session_end` | `durationSec` (0…2 678 400) — хранится в событии; `lastChunkSeconds` (0…86 400, необязательно) — последний неучтённый прирост активного времени (клиент шлёт его при закрытии) |
| `project_created` | `source`: `new` \| `import` \| `preset` |
| `preset_applied` | `preset` (slug, ≤48: `auto`, `grid`, `bento`, `hero`, `mosaic`, `stairs`, `cinema`, `strip`, `organic`, `columns`, `tiles`, `fan`, `spotlight`, `custom`), `count` (целое 1…1000, по умолчанию 1) |
| `shape_used` | `shape` (slug, ≤32: `rect`, `round`, `ellipse`, `pill`, `arch`, `heart`, `star`, `blob`, `diamond`, `hexagon`, `triangle`, `leaf`, `flower`, `custom`) |
| `crop_used` | `fill` (slug, ≤32: `cover`, `contain`, `stretch`) |
| `motion_enabled` | — |
| `export_success` | `format`: `png` \| `jpeg` \| `pdf` \| `mp4` \| `webm` \| `gif` \| `live`; `width`, `height` (целые 1…100 000) |
| `live_imported` | `source`: `ios` \| `android` |
| `rating_shown` | — |
| `rating_dismissed` | — |
| `feature_used` | `feature` (≤48, например `rotate`, `custom_preset`, `shape_draw`, `keyframe`) |
| `app_close` | `durationSec`, `lastChunkSeconds` — необязательное событие, аналог `session_end` |

Нормализация значений: `platform`, `arch`, `format`, `source`, `preset`, `shape`, `fill`, `feature` приводятся к нижнему регистру;
строки чистятся от C0/C1, zero-width и bidi-символов. Неизвестное имя события или неверный тип `props` → `400`.
Если у `export_success` формат не передан/не распознан, экспорт всё равно считается в `exportsTotal` (бакет `unknown`).

### Сессии

Сессия установки начинается, когда:

1. это первое событие установки; или
2. с предыдущего события прошло больше 30 минут; или
3. предыдущее событие было `session_end` / `app_close`; или
4. событие пришло с другим `sessionId`, чем у текущей сессии.

Счётчик `sessions` хранится в реестре установок; моменты старта сессий для точных периодов и часового графика
пересчитываются по сырым событиям тем же правилом (`computeSessionStarts`).

## Оценки и отзывы

`POST /v1/ratings` — только по явному действию пользователя (отправка оценки/отзыва):

```json
{
  "installationId": "0f4c2a9e-7b1d-4c3e-9a55-2d6b8e1f0a11",
  "rating": 5,
  "review": "Спасибо за пресет «Плёнка»!",
  "version": "0.3.0",
  "platform": "linux",
  "tz": "Europe/Moscow",
  "ts": 1782403200000
}
```

- `installationId` и `rating` (целое 1…5) обязательны; остальные поля необязательны, лишние — `400`.
- `review` — строка до 2000 символов после очистки: CRLF → LF, переносы строк и табы сохраняются, остальные
  управляющие и невидимые символы удаляются, пустые строки в конце обрезаются. Длиннее 2000 → `400`.
- Ответ `204`. Запись дописывается в `analytics/data/ratings.jsonl`.

## Хранение и retention

| Файл | Что внутри | Срок хранения |
| --- | --- | --- |
| `events.jsonl` | сырые события: `ts`, `name`, `installationId`, `sessionId`, `props` | **90 дней** |
| `installs.json` | реестр установок: `{ [id]: { firstSeen, lastSeen, version, platform, arch, tz, sessions, activeSeconds } }` | **24 месяца** без активности (`lastSeen`) |
| `aggregates.json` | дневные агрегаты по UTC-дням (`YYYY-MM-DD`): события, открытия, сессии, активные секунды, новые установки, проекты и источники, применения пресетов и пресеты, формы, кадрирование, движение, экспорты по форматам, Live Photo, фичи, показ/скрытие запроса оценки | **24 месяца** (730 дней) |
| `ratings.jsonl` | оценки и отзывы: `ts`, `rating`, `review`, `installationId`, `version`, `platform`, `tz` | **24 месяца** |
| `meta.json` | служебное: `rawStart` (граница гарантированного хранения сырых событий), `lastPruneAt` | — |

- Очистка (`prune`) выполняется при старте и раз в час; сырые события старше 90 дней удаляются компактной перезаписью
  файла, агрегаты/установки/оценки старше 24 месяцев — из своих файлов.
- `rawStart` монотонно сдвигается вперёд и используется, чтобы честно помечать периоды, заходящие за границу сырых событий.
- Все записи сериализованы через очередь промисов; JSON-файлы пишутся атомарно (временный файл + `rename`),
  `events.jsonl` и `ratings.jsonl` дописываются последовательно. При сбое записи состояние батча откатывается.
- Повреждённые JSON-файлы при старте переименовываются в `*.corrupt-<ts>` и не роняют сервер; битые строки JSONL пропускаются.

## Приватность

- **Не сохраняются и не логируются:** IP-адрес, `User-Agent`, заголовки запроса, cookie, имена файлов, пути, содержимое проектов.
  В лог сервера попадают только метод, путь (без query), статус и длительность обработки. На reverse-proxy (nginx) для домена
  аналитики отключён `access_log` и для HTTPS, и для HTTP-редиректа; журнал ошибок — только `crit`.
- Принимаются только описанные поля; неизвестные ключи `props` отбрасываются, лишние поля верхнего уровня отклоняются.
- `installationId` — случайный UUID, генерируемый приложением; он не привязан к личности и не объединяется с другими данными.
- География определяется **только приблизительно по часовому поясу** (`tz`), страна и город не определяются.
- Никаких внешних сервисов, CDN, шрифтов из сети и сторонней телеметрии: Command Center использует локальные
  шрифты Manrope/Unbounded (скопированы в `public/fonts/`), системный стек — fallback.

## API overview

`GET /api/overview?period=24h|7d|30d|90d|6m|1y|all` (по умолчанию `30d`). Дни, часы и месяцы группируются по **UTC**.

```
{
  generatedAt: ISO,
  period: { id, label, from, to },
  active: { now, day, week, month, activeInPeriod, windowMinutes: 5 },
  audience: {
    totalInstalls, newInstalls, returningInstalls, activeInPeriod,
    retention: { approximate: true, note, d1: { rate, retained, cohort }, d7: {...}, d30: {...} }
  },
  usage: {
    approximate, source: 'events' | 'aggregates',
    events, appOpens, sessions, activeSeconds,
    projectsCreated, projectSources: { [source]: n },
    exportsTotal, exportsByFormat: { [format]: n },
    presetApplied, presets: { [preset]: n },
    shapes: { [shape]: n }, cropUsed, cropFills: { [fill]: n },
    motionEnabled, motionInstalls (число установок или null для агрегатов),
    liveImports, liveImportsBySource: { ios, android },
    featureUsage: { [feature]: n }, ratingShown, ratingDismissed
  },
  platforms: { linux: n, ... }, versions: { '0.3.0': n, ... },
  timezones: [ { tz, installs, region } ],
  regions: [ { id, label, installs } ],          // приблизительно по tz
  ratings: {
    average, count, distribution: { '1': n, ..., '5': n },
    recent: [ { rating, review, version, platform, ts } ],   // до 50, новые первыми, без installationId
    allTime: { average, count, distribution }, hasAny
  },
  timeseries: [ { key, label, start, [end], activeInstalls, newInstalls, appOpens, sessions, activeSeconds,
                  projectsCreated, exports, motionEnabled, liveImports } ],
  meta: {
    timezone: 'UTC',
    retention: { eventsDays: 90, aggregatesDays: 730, installsDays: 730, ratingsDays: 730 },
    approximate: { geography: true, retention: true, breakdowns: true, activeInPeriod: false, usage: bool },
    rawEventsStart: ISO, periods: [ { id, label } ], notes: { ... }
  }
}
```

Как считаются метрики:

- **Активны сейчас** (`active.now`) — установки с `lastSeen` за последние 5 минут. `day` / `week` / `month` — за 24 часа / 7 дней / 30 дней.
- **Активные за период** (`active.activeInPeriod`) — установки с `lastSeen` внутри `[from, to]` по реестру установок.
  `lastSeen` — максимальный `ts` события установки, поэтому это совпадает с числом установок, у которых в периоде были события,
  и не зависит от удаления сырых событий (реестр живёт 24 месяца). `activeInPeriod` точен в пределах реестра.
- **Новые** — `firstSeen` в периоде; **возвращающиеся** — активные в периоде с `firstSeen` раньше начала периода.
  `activeInPeriod = newInstalls + returningInstalls`.
- **Удержание** (`retention.d1/d7/d30`) — оценочно: когорта = установки, впервые появившиеся в окне периода, сдвинутом на N дней назад
  (`[from − N дн, to − N дн]`); удержанные = те, у которых `lastSeen ≥ firstSeen + N дней` (вернулись через N дней или позже).
  `rate = null`, если когорта пуста. Это грубая, но осмысленная оценка «вернулись ли через N дней и позже».
- **Использование** (`usage`):
  - если `from ≥ rawStart` (период целиком покрыт сырыми событиями — все периоды до 90 дней включительно, а также «всё время»,
    пока данные моложе 90 дней), всё считается по сырым событиям за `[from, to]`, `approximate: false`, `source: 'events'`,
    `motionInstalls` — число уникальных установок с `motion_enabled`;
  - иначе (6m, 1y, устоявшееся all) — сумма дневных агрегатов за UTC-дни, пересекающие период: `approximate: true`,
    `source: 'aggregates'`, границы округляются до суток, `motionInstalls: null`.
- **Платформы, версии, часовые пояса, регионы** — по установкам, активным за период, по последним известным значениям из `app_open`
  (поэтому «приблизительно»: установка могла обновиться). Регионы: `Europe/Moscow` отдельно, `Europe`, `Asia`, `America`,
  `Africa`, `Oceania` (Australia/Pacific), `Other`.
- **Оценки** — за выбранный период (`ratings.average/count/distribution/recent`), плюс `allTime` по всем хранимым оценкам (24 мес.).
- **Timeseries**:
  - `24h` — 24 часовых бакета ровно на `[from, to]` (по сырым событиям; `start`/`end` в каждом пункте);
  - `7d`, `30d`, `90d`, `6m`, `1y` — дневные бакеты UTC с дня `from` по день `to` (включительно);
  - `all` — месячные бакеты (`YYYY-MM`), пустой ряд при отсутствии данных;
  - `activeInstalls` — уникальные установки за бакет по сырым событиям; `null`, если бакет начинается раньше `rawStart`
    (сырые события удалены — значение не восстановить). Остальные поля берутся из агрегатов и доступны за весь период.
- **«Всё время»** ограничено сроком хранения: агрегаты, установки и оценки — 24 месяца, сырые события — 90 дней.

## Command Center

Статические файлы в `analytics/public/` отдаются сервером: `/` → `index.html`, `/assets/*` → файлы из `public/`
(шрифты — `/assets/fonts/*.woff2`). Сборка не нужна, только ванильный JS и SVG-графики.

Что на экране:

- шапка **Collagen Command Center** с подзаголовком «Анонимная статистика · без содержимого проектов»,
  переключателем периода (`24 часа / 7 дней / 30 дней / 90 дней / 6 месяцев / год / всё время`), кнопкой «Обновить»
  и временем обновления; выбранный период хранится в `#period=...`;
- 10 KPI-карточек: активны сейчас / за 24 ч / 7 дней / 30 дней, всего установок, новые за период, возвращающиеся,
  проектов создано, экспортов, средняя оценка;
- график активности (столбики — активные установки по часам/дням/месяцам) и график «Проекты и экспорты» (две линии),
  с тултипами при наведении; пустые/устаревшие бакеты помечаются;
- использование: проекты, экспорты, движение, Live Photo, кадрирование, запрос оценки, топ пресетов, форм, форматов экспорта и фич;
- платформы и версии, удержание D1/D7/D30, география (регионы + часовые пояса) с пометками «приблизительно»/«оценочно»;
- оценки и отзывы: средняя, распределение по звёздам, последние отзывы (до 50) со звёздами, текстом, версией и датой;
- пустые состояния: баннер «Пока нет данных — запустите приложение с включённой аналитикой или отправьте тестовые события»
  и заглушки в блоках;
- адаптивная вёрстка (рассчитана на 1200–1600 px, ниже — складывается в одну колонку), тёмная графитовая палитра
  «Коллагена» (`#0b0b0d`, `#131315`, тёплый текст `#f1efe9`, лаймовый акцент `#d7ff4f`, коралл `#ff7a59`), без внешних CDN.

## Демо-данные

```bash
node analytics/seed.mjs            # если данных ещё нет
node analytics/seed.mjs --reset    # перезаписать данные демо-набором
node analytics/seed.mjs --days 30  # глубина истории 7..89 дней (по умолчанию 60)
```

Скрипт запускается **только вручную** (сервер его не вызывает). Он генерирует детерминированный демо-набор:
19 установок (Linux / Windows / macOS, разные архитектуры, версии 0.1.0 и 0.2.0, часовые пояса), ~4000 событий за 60 дней,
16 оценок с отзывами, несколько установок «онлайн сейчас» (чтобы «Активны сейчас» было ненулевым) и ушедшие пользователи
(чтобы удержание было осмысленным). Данные пишутся через тот же `AnalyticsStore`, что и сервер, поэтому проходят обычную
валидацию и агрегацию. Без `--reset` скрипт откажется перезаписывать непустую папку данных.
Папку можно переопределить переменной `ANALYTICS_DATA_DIR`.

## Развёртывание (reverse-proxy)

Сервер слушает `127.0.0.1:8788` и не должен быть доступен напрямую из интернета. Пример nginx-конфигурации:

```nginx
limit_req_zone $binary_remote_addr zone=collagen_analytics:10m rate=300r/m;
limit_req_zone $binary_remote_addr zone=collagen_admin:10m rate=10r/m;

server {
    listen 443 ssl http2;
    server_name analytics.example.org;
    ssl_certificate     /etc/letsencrypt/live/analytics.example.org/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/analytics.example.org/privkey.pem;
    access_log off;
    error_log /var/log/nginx/collagen-analytics.error.log crit;
    client_max_body_size 300k;

    location /v1/ {
        limit_req zone=collagen_analytics burst=40 nodelay;
        proxy_pass http://127.0.0.1:8788;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
    location / {
        limit_req zone=collagen_admin burst=10 nodelay;
        auth_basic "Collagen Command Center";
        auth_basic_user_file /etc/nginx/.htpasswd-collagen-admin;
        proxy_pass http://127.0.0.1:8788;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
server {
    listen 80;
    server_name analytics.example.org;
    access_log off;
    return 301 https://$host$request_uri;
}
```

- `limit_req` обязателен и для `/v1/`, и для админ-локации (защита от перебора Basic Auth).
- Можно дополнительно задать `ANALYTICS_ADMIN_PASSWORD` — встроенная Basic Auth станет вторым слоем защиты.
- systemd-юнит: `User=collagen-analytics`, `NoNewPrivileges=yes`, `ProtectSystem=strict`, `ProtectHome=yes`,
  `PrivateTmp=yes`, `ReadWritePaths=/var/lib/collagen-analytics/data`, `CapabilityBoundingSet=`, `MemoryMax=256M`, `UMask=0077`.

## Тесты

```bash
node --test analytics/server.test.mjs
```

25 тестов (`node:test`), ~1.5 с:

- валидация батчей, `props`, отзывов, рейтингов, `installationId`, `ts`, лимитов;
- приём батча, дедупликация повторов (в т.ч. после перезапуска), реестр установок, дневные агрегаты, правила сессий и `activeSeconds`;
- overview за `24h`, `7d`, `30d`, `90d`, `6m`, `1y`, `all` на сценарии из 5 установок с разной историей: активность, новые/возвращающиеся,
  удержание, использование по сырым событиям и по агрегатам, платформы/версии/регионы, оценки, временные ряды и `null`-бакеты;
- prune: удаление сырых событий старше 90 дней, установок/агрегатов/оценок старше 24 месяцев, падение на агрегаты после prune;
- HTTP-интеграция на случайном порту с временной папкой данных: `/health`, CORS только для `/v1/*`, приём событий и рейтингов (204),
  приватность (IP/User-Agent не попадают в файлы и логи), встроенная Basic Auth, зарезервированные ID и права `0700/0600`, битый JSON (400), лимит тела 256 КБ (413 для Content-Length и chunked),
  404/405, `/api/overview` за все периоды, статика, CSP и защита от обхода путей;
- `seed.mjs`: генерация демо-данных, отказ без `--reset`, осмысленность overview после seed.

## Решения и отклонения

- **Только описанные поля.** `props` фильтруются по схеме события; неизвестные ключи отбрасываются (а не сохраняются «на будущее»).
  Верхнеуровневые лишние поля и вложенные объекты в `props` отклоняются с `400` — это защищает от случайной отправки имён файлов и путей.
- **`durationSec` в `session_heartbeat`** трактуется как прирост активного времени (если нет `activeSeconds`); `session_end.durationSec`
  не суммируется в `activeSeconds`, чтобы не задваивать время с хартбетами. Если клиент присылает в `session_end` поле
  `lastChunkSeconds` (так делает приложение при закрытии/уходе в фон), оно прибавляется к `activeSeconds` как последний прирост.
- **Совместимость с клиентом.** Сервер принимает все события и значения, которые шлёт `src/lib/analytics.ts`: `installationId` вида
  `inst_<uuid>`, `sessionId` вида `sess_<uuid>`, `arch` вида `x86_64`/`aarch64`, формы `diamond`/`hexagon`/`triangle`/`leaf`/`flower`,
  пресеты `columns`/`tiles`/`fan`/`spotlight`, фичи `motion_template` и т.д. Неизвестные ключи `props` не ломают приём батча.
- **Дедупликация** реализована как идемпотентность по отпечатку события (без отдельного `eventId` в протоколе): ретрай батча не создаёт дублей.
  Отпечатки живут в памяти (до 50 000) и восстанавливаются по последним 5000 событиям при старте/очистке.
- **Сессии** — эвристика (30 минут разрыва, смена `sessionId`, конец сессии); при перезапуске сервера состояние последних сессий
  восстанавливается по хвосту сырых событий.
- **Удержание** — упрощённое: «вернулись через N дней или позже» по `lastSeen`, а не строгое попадание в день N; когорта — период,
  сдвинутый на N дней назад. Подписано как «оценочно».
- **География** — только по `tz` (регионы и Москва отдельно), без определения страны/города; подписано как «приблизительно».
- **Активные за период** берутся из реестра установок (`lastSeen`/`firstSeen`), поэтому не деградируют после удаления сырых событий;
  дневная/часовая активность в `timeseries` для дней старше 90 суток — `null` (честно показывается на графике).
- **«Всё время»** = доступные 24 месяца хранения; при данных моложе 90 дней совпадает с сырыми событиями.
- **`all` timeseries** — по месяцам; для пустой базы ряд пустой.
- **Шрифты** Manrope Variable и Unbounded Variable скопированы из `node_modules/@fontsource-variable/*` (кириллица и латиница, woff2, ~120 КБ)
  в `analytics/public/fonts/`, чтобы панель была полностью автономной и визуально совпадала с «Коллагеном».
  Корневой `package.json` не изменялся, npm-зависимости не добавлялись.

## Подключение приложения (кратко)

1. При первом запуске сгенерировать `installationId` (UUID v4) и хранить локально.
2. Копить события в батчи до 50 штук и отправлять `POST http://127.0.0.1:8788/v1/events` с `Content-Type: application/json`.
   Ошибки сети/таймауты — повторять тем же батчем (дедупликация на сервере). Аналитика не должна блокировать работу приложения.
3. `app_open` при старте (version/platform/arch/tz), `session_heartbeat` с приростом `activeSeconds` раз в ~30–60 с активности,
   `session_end` с `durationSec` при закрытии/уходе в фон, остальные события — по мере действий пользователя.
4. Оценку и отзыв отправлять `POST /v1/ratings` только по явной кнопке «Отправить».
5. Не отправлять имена файлов, пути, содержимое проектов и любые персональные данные.
