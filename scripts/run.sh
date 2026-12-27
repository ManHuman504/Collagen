#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

BIN="${COLLAGEN_BIN:-src-tauri/target/release/collagen}"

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
#   COLLAGEN_FORCE_X11=1 npm run app
if [ "${COLLAGEN_FORCE_X11:-0}" = "1" ]; then
  export GDK_BACKEND="${GDK_BACKEND:-x11}"
  export WEBKIT_DISABLE_DMABUF_RENDERER="${WEBKIT_DISABLE_DMABUF_RENDERER:-1}"
  export WEBKIT_DISABLE_COMPOSITING_MODE="${WEBKIT_DISABLE_COMPOSITING_MODE:-1}"
  export LIBGL_ALWAYS_SOFTWARE="${LIBGL_ALWAYS_SOFTWARE:-1}"
elif [ -n "${WAYLAND_DISPLAY:-}" ]; then
  export GDK_BACKEND="${GDK_BACKEND:-wayland}"
fi

# На Wayland иконка окна в панели задач берётся не из пикселей окна, а по app-id
# (enableGTKAppId = io.github.ManHuman504.Collagen) из .desktop-файла и темы иконок. Без этого
# KDE показывает вместо логотипа стандартную «W»-заглушку. Устанавливаем
# пользовательский .desktop и иконки приложения (только при изменении).
install_desktop_entry() {
  if [ -z "${XDG_DATA_HOME:-}" ] && [ -z "${HOME:-}" ]; then
    return 0
  fi
  local data="${XDG_DATA_HOME:-$HOME/.local/share}"
  local app_id="io.github.ManHuman504.Collagen"
  local bin_abs
  bin_abs="$(readlink -f "$BIN" 2>/dev/null || echo "$PWD/$BIN")"
  local bin_esc="$bin_abs"
  bin_esc="${bin_esc//\\/\\\\}"
  bin_esc="${bin_esc//\"/\\\"}"
  bin_esc="${bin_esc//\$/\\\$}"
  bin_esc="${bin_esc//\`/\\\`}"
  bin_esc="${bin_esc//%/%%}"
  local icon_src="$PWD/src-tauri/icons"
  local changed=0

  install_icon() {
    local src="$1" size="$2"
    [ -f "$src" ] || return 0
    local dir="$data/icons/hicolor/${size}x${size}/apps"
    local dest="$dir/$app_id.png"
    if ! cmp -s "$src" "$dest" 2>/dev/null; then
      mkdir -p "$dir"
      cp -f "$src" "$dest"
      chmod 644 "$dest"
      changed=1
    fi
  }
  install_icon "$icon_src/32x32.png" 32
  install_icon "$icon_src/128x128.png" 128
  install_icon "$icon_src/128x128@2x.png" 256
  install_icon "$icon_src/icon.png" 512

  local apps_dir="$data/applications"
  local desktop="$apps_dir/$app_id.desktop"
  mkdir -p "$apps_dir"
  local tmp
  tmp="$(mktemp)"
  cat > "$tmp" <<EOF
[Desktop Entry]
Type=Application
Version=1.0
Name=Коллаген
Name[en]=Collagen
Comment=Студия живого коллажа
Comment[en]=Live collage studio
Exec="$bin_esc" %U
Icon=$app_id
Terminal=false
Categories=Graphics;Photography;
StartupNotify=true
StartupWMClass=$app_id
EOF
  if ! cmp -s "$tmp" "$desktop" 2>/dev/null; then
    mv -f "$tmp" "$desktop"
    chmod 644 "$desktop"
    changed=1
  else
    rm -f "$tmp"
  fi

  if [ "$changed" = 1 ]; then
    if command -v update-desktop-database >/dev/null 2>&1; then
      update-desktop-database "$apps_dir" >/dev/null 2>&1 || true
    fi
    if command -v gtk-update-icon-cache >/dev/null 2>&1; then
      gtk-update-icon-cache -f -t "$data/icons/hicolor" >/dev/null 2>&1 || true
    fi
    if command -v kbuildsycoca6 >/dev/null 2>&1; then
      kbuildsycoca6 --noincremental >/dev/null 2>&1 || true
    elif command -v kbuildsycoca5 >/dev/null 2>&1; then
      kbuildsycoca5 --noincremental >/dev/null 2>&1 || true
    fi
  fi
}
install_desktop_entry

exec "$BIN" "$@"
