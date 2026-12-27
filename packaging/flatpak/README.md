# Сборка Flatpak для «Коллагена»

Манифест: `io.github.ManHuman504.Collagen.yml` (runtime `org.gnome.Platform//51`, SDK extensions `rust-stable` и `node22` ветки 26.08).
Зависимости фронтенда и Rust заранее сгенерированы в `node-sources.json` и `cargo-sources.json`, поэтому сборка идёт офлайн.

## Локальная сборка

```bash
flatpak install --user -y flathub org.flatpak.Builder \
  org.gnome.Sdk//51 org.gnome.Platform//51 \
  org.freedesktop.Sdk.Extension.rust-stable//26.08 \
  org.freedesktop.Sdk.Extension.node22//26.08

REPO="$(pwd)"
flatpak run --user --command=sh org.flatpak.Builder -c "
  export XDG_DATA_HOME=\$HOME/.local/share
  flatpak-builder --user \
    --state-dir=\$HOME/.cache/collagen-flatpak-state \
    --force-clean --disable-rofiles-fuse \
    --repo=\$HOME/.cache/collagen-flatpak-repo \
    \$HOME/.cache/collagen-flatpak-build \
    $REPO/packaging/flatpak/io.github.ManHuman504.Collagen.yml
"
```

Готовый бандл:

```bash
flatpak build-bundle --runtime-repo=https://flathub.org/repo/flathub.flatpakrepo \
  ~/.cache/collagen-flatpak-repo \
  packaging/flatpak/io.github.ManHuman504.Collagen-0.3.0-x86_64.flatpak \
  io.github.ManHuman504.Collagen
```

Проверка:

```bash
flatpak install --user -y ./packaging/flatpak/io.github.ManHuman504.Collagen-0.3.0-x86_64.flatpak
flatpak run io.github.ManHuman504.Collagen
```

FFmpeg берётся из runtime `org.gnome.Platform` (`/usr/bin/ffmpeg`, с кодеками libx264/libvpx/gif), отдельно в бандл его класть не нужно.

## Обновление зависимостей

```bash
# npm-генератор запускаем на копии lockfile без node_modules рядом
tmp=$(mktemp -d); cp package-lock.json "$tmp/"
flatpak-node-generator npm "$tmp/package-lock.json" -o packaging/flatpak/node-sources.json
rm -rf "$tmp"
python3 flatpak-cargo-generator.py src-tauri/Cargo.lock -o packaging/flatpak/cargo-sources.json
```

Скрипты генераторов: <https://github.com/flatpak/flatpak-builder-tools> (`npm`/`node` и `cargo`).

## Для Flathub

1. Опубликуйте исходный репозиторий (например, `https://github.com/ManHuman504/Collagen`) и создайте тег релиза.
2. В `sources` замените `type: dir` на git-источник с URL, тегом и commit SHA. Остальные источники (`cargo-config.toml`, `node-sources.json`, `cargo-sources.json`) оставьте как есть.
3. **App ID.** Используется `io.github.ManHuman504.Collagen` — ID привязан к GitHub-аккаунту `ManHuman504`, подтверждение домена не требуется. Для публикации в Flathub исходный репозиторий должен быть публично доступен на GitHub (например, `https://github.com/ManHuman504/Collagen`), а манифест — собираться из git-источника.
4. Скриншоты уже добавлены в metainfo (`packaging/screenshots/`, ссылки на raw GitHub по тегу `v0.3.0`), главный — `editor-1248x702-2.png`; лицензия и метаданные — в `packaging/io.github.ManHuman504.Collagen.*`.
