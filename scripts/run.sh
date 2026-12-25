#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

BIN="${KOLLAGEN_BIN:-src-tauri/target/release/collagen}"

if [ ! -x "$BIN" ]; then
  echo "Сборка «Коллагена» не найдена: $BIN"
  echo "Соберите приложение:"
  echo "  npm run build:app"
  echo "затем запустите: npm run app"
  exit 1
fi

# На некоторых Wayland-системах WebKitGTK не может отрисовать окно через DMA-BUF.
# Для надёжности запускаем через XWayland/программный рендер; переопределяется переменными окружения.
if [ -n "${WAYLAND_DISPLAY:-}" ] && [ "${KOLLAGEN_NATIVE_WAYLAND:-0}" != "1" ]; then
  export GDK_BACKEND="${GDK_BACKEND:-x11}"
  export WEBKIT_DISABLE_DMABUF_RENDERER="${WEBKIT_DISABLE_DMABUF_RENDERER:-1}"
  export WEBKIT_DISABLE_COMPOSITING_MODE="${WEBKIT_DISABLE_COMPOSITING_MODE:-1}"
  export LIBGL_ALWAYS_SOFTWARE="${LIBGL_ALWAYS_SOFTWARE:-1}"
fi

exec "$BIN" "$@"
