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

# На Wayland запускаем окно нативно (без XWayland): только так работают
# прозрачность и скруглённые углы, которые рисует композитор (KWin).
# ВАЖНО: не отключать DMA-BUF/композитинг WebKit — с прозрачным окном это даёт
# невидимое окно на WebKitGTK 2.54. Совместимость с NVIDIA обеспечивает
# __NV_DISABLE_EXPLICIT_SYNC=1 (выставляется в самом приложении).
#
# Если нативная отрисовка на конкретной системе всё же проблемная, можно
# принудительно запустить через XWayland:
#   KOLLAGEN_FORCE_X11=1 npm run app
if [ "${KOLLAGEN_FORCE_X11:-0}" = "1" ]; then
  export GDK_BACKEND="${GDK_BACKEND:-x11}"
  export WEBKIT_DISABLE_DMABUF_RENDERER="${WEBKIT_DISABLE_DMABUF_RENDERER:-1}"
  export WEBKIT_DISABLE_COMPOSITING_MODE="${WEBKIT_DISABLE_COMPOSITING_MODE:-1}"
  export LIBGL_ALWAYS_SOFTWARE="${LIBGL_ALWAYS_SOFTWARE:-1}"
elif [ -n "${WAYLAND_DISPLAY:-}" ]; then
  export GDK_BACKEND="${GDK_BACKEND:-wayland}"
fi

exec "$BIN" "$@"
