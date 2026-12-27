# Collagen

**A collage that moves.** A minimal desktop live-collage studio for Linux: layouts, rotated cells and custom shapes, keyframes, video, Live Photo and export.

Collagen treats a collage as a **scene**: the same composition can be a still frame, an animation, a video or a Live Photo.

Current version: **0.3.0**. License: GPL-3.0-or-later.

[Русская версия](README.md)

## Features

- Import photos and videos via button or drag-and-drop; HEIC/HEIF is converted to JPEG automatically.
- 13 built-in layouts plus custom presets; 13 cell shapes plus SVG masks and a freehand shape editor.
- Manual editing: move, resize, rotation, snapping, overlap, layer order, cell fill modes (Fill / Fit / Stretch) and crop zoom 20–400%.
- **Motion mode:** timeline with layout, crop and fill keyframes, easing and transitions, quick zoom/format-shift animations.
- **Live Photo:** iPhone pairs (JPEG/HEIC + MOV, paired by name) and Android Motion Photo (embedded MP4 + XMP); HEVC clips are transcoded to H.264 via FFmpeg. Live Photos play in Frame mode and in Motion mode.
- **Export:** PNG, JPEG, PDF; MP4 (H.264), WebM (VP9), GIF with palette/dither quality control; Motion Photo (JPEG with embedded MP4) and Apple-style JPG + MOV pair.
- **Render queue:** multiple jobs, phase progress, cancellation (including FFmpeg encoding), background notifications, and a fast path for static collages.
- **Interface:** light/dark theme, Russian/English UI, configurable keyboard shortcuts, autosave to IndexedDB, undo/redo, frameless window with native Wayland transparency support.

## Privacy

Everything works locally: projects, media and exports stay on your device. Optional anonymous analytics is **off by default** and only runs with explicit consent; ratings are only sent with consent via the Send button. No photos, project contents, file names, paths or IP addresses are stored on the analytics server. See [`docs/PRIVACY.md`](docs/PRIVACY.md) and [`analytics/README.md`](analytics/README.md).

## Build and run

Requirements: Node.js 22+, npm, Rust (edition 2021), Tauri 2 Linux dependencies (`libwebkit2gtk-4.1`, `libgtk-3`), and `ffmpeg` for video/Live Photo export (the AppImage bundles a static FFmpeg; Flatpak uses FFmpeg from the GNOME runtime).

```bash
npm install
npm run dev          # browser preview at http://127.0.0.1:1420
npm run build:app    # Vite build + release binary with embedded frontend
npm run app          # launch via scripts/run.sh (native Wayland)
```

Packages:

```bash
npx tauri build --bundles appimage --config '{"bundle":{"externalBin":["binaries/ffmpeg"]}}'
npx tauri build --bundles deb
# Flatpak manifest: packaging/flatpak/io.github.ManHuman504.Collagen.yml (see packaging/flatpak/README.md)
```

Build-time environment variables: `VITE_ANALYTICS_ENDPOINT` (analytics server base URL; empty disables analytics), `VITE_DONATE_URL` (support button is hidden while empty), `VITE_PRIVACY_EMAIL` (optional privacy contact; otherwise the GitHub profile is shown).

## Tests

```bash
npm test                                   # Vitest: 183 tests
npm run typecheck                          # tsc --noEmit
cargo test --manifest-path src-tauri/Cargo.toml --lib   # Rust: 10 tests
node --test analytics/server.test.mjs      # analytics server: 25 tests
```

## Screenshots

Screenshots of the app window are saved to `packaging/screenshots/` with:

```bash
bash scripts/screenshot.sh editor.png
bash scripts/screenshot.sh editor-1248x702.png --size 1248x702
```

## Repository layout

- `src/` — React/TypeScript frontend (domain engine, Canvas 2D renderer, export pipeline, UI)
- `src-tauri/` — Rust backend (file saving, FFmpeg video/Live export, sandbox and window setup)
- `analytics/` — dependency-free Node.js analytics server and Command Center
- `packaging/` — AppStream metainfo, `.desktop`, Tauri desktop template, Flatpak manifest and screenshots
- `docs/` — UX notes, privacy policy, release notes and checklist
- `scripts/` — launch, icon generation and screenshot helper
