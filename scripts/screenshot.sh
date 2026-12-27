#!/usr/bin/env bash
# Делает скриншот только окна «Коллагена» (KDE Spectacle) и сохраняет его в packaging/screenshots/.
# Использование:
#   bash scripts/screenshot.sh [имя.png] [--size 1248x702]
# Можно указать абсолютный путь в имени файла.
set -euo pipefail
cd "$(dirname "$0")/.."

OUT_DIR="$PWD/packaging/screenshots"
APP_CLASS="${COLLAGEN_WINDOW_CLASS:-io.github.ManHuman504.Collagen}"
NAME="screenshot-$(date +%Y%m%d-%H%M%S).png"
SIZE=""

while [ "$#" -gt 0 ]; do
  case "$1" in
    --size)
      SIZE="${2:-}"
      shift 2
      ;;
    -h|--help)
      echo "Использование: bash scripts/screenshot.sh [имя.png] [--size 1248x702]"
      exit 0
      ;;
    *)
      NAME="$1"
      shift
      ;;
  esac
done

case "$NAME" in
  *.png|*.PNG) ;;
  *) NAME="$NAME.png" ;;
esac
case "$NAME" in
  /*) OUT="$NAME" ;;
  *) OUT="$OUT_DIR/$NAME" ;;
esac
mkdir -p "$(dirname "$OUT")"

# Никогда не перезаписываем существующий файл: добавляем -2, -3, ...
if [ -e "$OUT" ]; then
  stem="$OUT"
  case "$OUT" in
    *.png) stem="${OUT%.png}" ;;
    *.PNG) stem="${OUT%.PNG}" ;;
  esac
  n=2
  while [ -e "${stem}-${n}.png" ]; do
    n=$((n + 1))
  done
  OUT="${stem}-${n}.png"
fi

if command -v kdotool >/dev/null 2>&1; then
  WID="$(kdotool search --class "$APP_CLASS" 2>/dev/null | head -n 1 || true)"
  if [ -z "${WID:-}" ]; then
    echo "Окно «Коллаген» (класс $APP_CLASS) не найдено. Сначала запустите приложение." >&2
    exit 1
  fi
  kdotool windowactivate "$WID" >/dev/null 2>&1 || true
  kdotool windowraise "$WID" >/dev/null 2>&1 || true
  if [ -n "$SIZE" ]; then
    W="${SIZE%x*}"
    H="${SIZE#*x}"
    if [[ "$W" =~ ^[0-9]+$ && "$H" =~ ^[0-9]+$ ]]; then
      kdotool windowsize "$WID" "$W" "$H" >/dev/null 2>&1 || true
    else
      echo "Некорректный размер «$SIZE», ожидается например 1248x702" >&2
      exit 1
    fi
  fi
  sleep 0.6
fi

if command -v spectacle >/dev/null 2>&1; then
  spectacle -a -b -n -o "$OUT"
elif command -v gnome-screenshot >/dev/null 2>&1; then
  gnome-screenshot -w -f "$OUT"
else
  echo "Не найдено средство скриншотов (нужен spectacle из KDE или gnome-screenshot)." >&2
  exit 1
fi

if [ ! -s "$OUT" ]; then
  echo "Скриншот не создан: $OUT" >&2
  exit 1
fi
echo "Скриншот сохранён: $OUT"
