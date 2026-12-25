#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

BIN_RELEASE="src-tauri/target/release/collagen"
BIN_DEBUG="src-tauri/target/debug/collagen"

if [ -x "$BIN_RELEASE" ] && [ "${KOLLAGEN_DEBUG:-0}" != "1" ]; then
  BIN="$BIN_RELEASE"
elif [ -x "$BIN_DEBUG" ]; then
  BIN="$BIN_DEBUG"
else
  echo "Сборка «Коллагена» не найдена."
  echo "Соберите приложение:"
  echo "  npm run build"
  echo "  cargo build --release --manifest-path src-tauri/Cargo.toml"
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
