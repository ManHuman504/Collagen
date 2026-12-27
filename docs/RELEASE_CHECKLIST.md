# Чек-лист релиза «Коллагена» 0.3.0

## Переменные сборки

| Переменная | Обязательно | Что это |
| --- | --- | --- |
| `VITE_ANALYTICS_ENDPOINT` | да, для аналитики | базовый URL развёрнутого сервера `analytics/server.mjs` (без `/v1/...`). Если пусто, приложение не отправляет аналитику (события не копятся). |
| `VITE_DONATE_URL` | когда появится ссылка | ссылка на страницу донатов. Пока пусто — кнопки поддержки в приложении скрыты. |
| `VITE_PRIVACY_EMAIL` | рекомендуется | контакт для запросов по приватности; если пусто — в политике используется формулировка «контакты, опубликованные на странице проекта». |

Пример `.env` для сборки:

```bash
VITE_ANALYTICS_ENDPOINT=https://analytics.130.61.214.30.sslip.io
VITE_DONATE_URL=https://example.org/donate
VITE_PRIVACY_EMAIL=privacy@example.org
npm run build:app
```

## Что готово в репозитории

- [x] Иконки и логотип (`src-tauri/icons/*`, `src/assets/logo*.png`, `public/favicon.png`, `analytics/public/logo.png`); пересборка: `python3 scripts/gen_icons.py`.
- [x] Лицензия GPL-3.0-or-later (`LICENSE`), метаданные в `package.json`, `src-tauri/Cargo.toml`, `src-tauri/tauri.conf.json`, `packaging/io.github.ManHuman504.Collagen.metainfo.xml`.
- [x] AppStream metainfo (en/ru, категории Graphics + Photography, developer, release notes) и `.desktop`; валидируются `appstreamcli` и `desktop-file-validate`.
- [x] Политика конфиденциальности: `docs/PRIVACY.md` и её копия в приложении (`Настройки → О приложении → Политика конфиденциальности`); честно описаны сроки хранения сырых событий и агрегатов.
- [x] Список изменений: `docs/RELEASE_NOTES.md` и экран «Что нового» (0.3.0 + история 0.2.0).
- [x] Окно первого запуска: приветствие, «Что нового», согласие на аналитику (по умолчанию выключена); кнопка поддержки показывается только при заданном `VITE_DONATE_URL`.
- [x] Раздел «Аналитика» в настройках: включение/выключение, список собираемых данных, сервер, ID установки и его сброс.
- [x] Оценка приложения (звёзды + отзыв) — показывается только при включённой аналитике и после реального использования; отзыв уходит только по явному нажатию «Отправить».
- [x] Сервер аналитики и Command Center: `analytics/` (`node analytics/server.mjs`), CORS только для `/v1/*`, Basic Auth для панели и `/api/*`, защита от prototype pollution, права `0700/0600`.
- [x] Reverse-proxy: `/v1/*` и админ-локация ограничены по частоте (`limit_req`), access-log отключён для HTTPS и HTTP-редиректа, Basic Auth на панели и `/api/*`.
- [x] Retention: сырые события — 90 дней, реестр установок/агрегаты/оценки — 24 месяца.
- [x] Единая версия 0.3.0 в `package.json`, `package-lock.json`, `src-tauri/Cargo.toml`, `src-tauri/Cargo.lock`, `src-tauri/tauri.conf.json`, `src/config.ts`, `packaging/io.github.ManHuman504.Collagen.metainfo.xml`, документации.
- [x] CSP в production-сборке (`tauri.conf.json`), ограничение размера/расширений сохраняемых файлов, приватные временные папки, лимиты импорта.
- [x] Минимальные capability-разрешения (`dialog:allow-save`, `opener:allow-open-url` + `allow-default-urls`, события и управление окном).
- [x] AppImage-сборка со статическим FFmpeg (`src-tauri/target/release/bundle/appimage/Collagen_0.3.0_amd64.AppImage`), `.deb` (`src-tauri/target/release/bundle/deb/`) и Flatpak-бандл (`packaging/flatpak/io.github.ManHuman504.Collagen-0.3.0-x86_64.flatpak`).

## Что осталось сделать перед публикацией

- [x] **App ID:** сменён на `io.github.ManHuman504.Collagen` (без привязки к домену); профиль перенесён в каталог нового app id.
- [ ] Донат сейчас не добавляем: `VITE_DONATE_URL` пуст, кнопки поддержки скрыты; добавить позже при необходимости.
- [ ] `VITE_PRIVACY_EMAIL` не задан: в политике используется GitHub-профиль разработчика (`https://github.com/ManHuman504`); при желании указать публичный email для запросов приватности — добавить и пересобрать.
- [x] Исходный код опубликован на GitHub: `https://github.com/ManHuman504/Collagen` (public, ветка `main`, тег `v0.3.0`).
- [x] Flatpak-манифест для Flathub (git-источник на тег `v0.3.0`, runtime `org.gnome.Platform//51`) собран и проверен локально; PR открывался: `https://github.com/flathub/flathub/pull/11802`.
- [ ] **Flathub PR #11802 автоматически закрыт ботом:** нужна публичная история разработки не менее ~2 месяцев (не переписывать историю!) и полный чек-лист PR (описание, демо-видео в Flatpak на Linux, раскрытие ИИ-материалов, роль в проекте). Также политика Flathub по генеративному ИИ запрещает ИИ-агентам открывать/автоматизировать PR, писать commit messages/описания/комментарии и требует, чтобы Flathub-манифест был написан человеком без ИИ; ИИ-материалы в приложении нужно раскрыть. Повторную отправку должен делать автор вручную.
- [ ] Проверить импорт Live Photo с реальных iPhone/Android и экспорт Motion Photo в целевых галереях (Google Photos / Samsung Gallery); Apple-пара JPG+MOV сохраняется с общим идентификатором, но её распознавание в «Фото» на iOS зависит от версии ОС и требует проверки на устройстве.
- [ ] Проверка на чистой системе/чистом профиле: установка `.deb`, AppImage, Flatpak; запуск и экспорт MP4/WebM/GIF/Live Photo с `ffmpeg`.
- [x] Скриншоты для Flathub (5 шт., 1248×702, EN): `packaging/screenshots/editor-1248x702-*.png`; главный — `editor-1248x702-2.png` (type="default"); добавлены в metainfo ссылками на raw GitHub по тегу `v0.3.0`. Команда: `bash scripts/screenshot.sh <имя.png> [--size 1248x702]`.
- [ ] Подписывать релизные артефакты и настроить автообновление (на будущее).
