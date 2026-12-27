# Сборка Flatpak для «Коллагена»

Манифест: `ru.kollagen.app.yml` (runtime `org.gnome.Platform//50`, SDK extensions `rust-stable` и `node22` ветки 25.08).
Зависимости фронтенда и Rust заранее сгенерированы в `node-sources.json` и `cargo-sources.json`, поэтому сборка идёт офлайн.

## Локальная сборка

```bash
flatpak install --user -y flathub org.flatpak.Builder \
  org.gnome.Sdk//50 org.gnome.Platform//50 \
  org.freedesktop.Sdk.Extension.rust-stable//25.08 \
  org.freedesktop.Sdk.Extension.node22//25.08

REPO="$(pwd)"
flatpak run --user --command=sh org.flatpak.Builder -c "
  export XDG_DATA_HOME=\$HOME/.local/share
  flatpak-builder --user \
    --state-dir=\$HOME/.cache/kollagen-flatpak-state \
    --force-clean --disable-rofiles-fuse \
    --repo=\$HOME/.cache/kollagen-flatpak-repo \
    \$HOME/.cache/kollagen-flatpak-build \
    $REPO/packaging/flatpak/ru.kollagen.app.yml
"
```

Готовый бандл:

```bash
flatpak build-bundle --runtime-repo=https://flathub.org/repo/flathub.flatpakrepo \
  ~/.cache/kollagen-flatpak-repo \
  packaging/flatpak/ru.kollagen.app-0.3.0-x86_64.flatpak \
  ru.kollagen.app
```

Проверка:

```bash
flatpak install --user -y ./packaging/flatpak/ru.kollagen.app-0.3.0-x86_64.flatpak
flatpak run ru.kollagen.app
```

FFmpeg берётся из runtime `org.gnome.Platform` (`/usr/bin/ffmpeg`, с кодеками libx264/libvpx/gif), отдельно в бандл его класть не нужно.

## Обновление зависимостей

```bash
flatpak-node-generator npm package-lock.json -o packaging/flatpak/node-sources.json
python3 flatpak-cargo-generator.py src-tauri/Cargo.lock -o packaging/flatpak/cargo-sources.json
```

Скрипты генераторов: <https://github.com/flatpak/flatpak-builder-tools> (`npm`/`node` и `cargo`).

## Для Flathub

1. Опубликуйте исходный репозиторий (например, `https://github.com/ManHuman504/Collagen`) и создайте тег релиза.
2. В `sources` замените `type: dir` на git-источник с URL, тегом и commit SHA. Остальные источники (`cargo-config.toml`, `node-sources.json`, `cargo-sources.json`) оставьте как есть.
3. **App ID.** Flathub проверяет владение доменом для `ru.kollagen.app` (обратная запись домена `kollagen.ru`). Если домен не принадлежит автору, для публикации потребуется сменить app id на `io.github.ManHuman504.Collagen` (или другой подтверждённый ID) — это также меняет `identifier` в `src-tauri/tauri.conf.json`, имя `.desktop`/metainfo и каталог профиля WebKit (`~/.local/share/ru.kollagen.app`).
4. Приложите скриншоты в репозитории Flathub (например, 1248×702 и 624×351), лицензия и метаданные уже в `packaging/ru.kollagen.app.*`.
