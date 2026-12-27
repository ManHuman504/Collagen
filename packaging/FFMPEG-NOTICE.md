# FFmpeg в AppImage

AppImage-сборка «Коллагена» включает статический бинарник FFmpeg 7.0.2 (GPLv3),
полученный из https://johnvansickle.com/ffmpeg/ (ffmpeg-release-amd64-static).
Исходный код FFmpeg доступен на https://ffmpeg.org/download.html и в репозитории
https://git.ffmpeg.org/ffmpeg.git (тег n7.0.2). Скрипты сборки статических
бинарников — https://johnvansickle.com/ffmpeg/.

FFmpeg распространяется под GPLv3; «Коллаген» также распространяется под
GPL-3.0-or-later, поэтому лицензии совместимы. В `.deb` и Flatpak FFmpeg не
входит в состав приложения: `.deb` зависит от системного пакета `ffmpeg`, а
Flatpak использует FFmpeg из runtime `org.gnome.Platform`.
