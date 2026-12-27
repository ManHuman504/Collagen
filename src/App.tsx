import { useEffect } from 'react';
import { evaluateScene, findKeyAt } from './domain';
import { translateNow } from './i18n';
import { resolveLanguage, resolveTheme, usePreferencesStore } from './state/preferencesStore';
import { useEditorStore } from './state/editorStore';
import { useSaveStatus, saveProject } from './state/persistence';
import { useContentModals } from './state/contentStore';
import { useAnalyticsStore } from './state/analyticsStore';
import { initAnalytics, trackEvent } from './lib/analytics';
import { eventToCombo, resolveKeybindings } from './lib/keybindings';
import { KEY_EPS } from './state/projectOps';
import { importAndPlaceFiles } from './lib/importFlow';
import { TopBar } from './ui/TopBar';
import { LeftPanel } from './ui/LeftPanel';
import { CanvasStage } from './ui/CanvasStage';
import { Inspector } from './ui/Inspector';
import { Timeline } from './ui/Timeline';
import { ExportDrawer } from './ui/ExportDrawer';
import { ExportQueueBadge } from './ui/ExportQueueBadge';
import { ImportOverlay } from './ui/ImportOverlay';
import { useImportStatusStore } from './state/importStatusStore';
import { PreferencesModal } from './ui/PreferencesModal';
import { WelcomeModal } from './ui/WelcomeModal';
import { ReleaseNotesModal } from './ui/ReleaseNotesModal';
import { PrivacyModal } from './ui/PrivacyModal';
import { RatingPrompt } from './ui/RatingPrompt';
import { WindowResizeHandles } from './ui/WindowFrame';
import { ToastViewport } from './ui/Toast';

function useThemeSync() {
  const theme = usePreferencesStore((s) => s.theme);
  const language = usePreferencesStore((s) => s.language);
  const projectName = useEditorStore((s) => s.project.name);

  useEffect(() => {
    const apply = () => {
      const resolved = resolveTheme(theme);
      document.documentElement.dataset.theme = resolved;
      document.documentElement.style.colorScheme = resolved;
    };
    apply();
    if (theme === 'system' && window.matchMedia) {
      const mq = window.matchMedia('(prefers-color-scheme: light)');
      mq.addEventListener('change', apply);
      return () => mq.removeEventListener('change', apply);
    }
  }, [theme]);

  useEffect(() => {
    document.documentElement.lang = resolveLanguage(language);
    const brand = translateNow('app.title');
    document.title = projectName.trim() ? `${projectName.trim()} — ${brand}` : brand;
  }, [language, projectName]);
}

function usePlayback() {
  const playing = useEditorStore((s) => s.playing);
  const mode = useEditorStore((s) => s.mode);

  useEffect(() => {
    if (!playing || mode !== 'motion') return;
    let raf = 0;
    let last = performance.now();
    const tick = (now: number) => {
      const dt = Math.min(0.1, Math.max(0, (now - last) / 1000));
      last = now;
      useEditorStore.getState().advancePlayhead(dt);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, mode]);
}

function useShortcuts() {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isTyping =
        !!target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable);
      const isButtonLike =
        !!target &&
        (target.tagName === 'BUTTON' || target.tagName === 'A' || target.getAttribute('role') === 'button');
      const s = useEditorStore.getState();
      const content = useContentModals.getState();

      if (
        s.exportOpen ||
        s.preferencesOpen ||
        content.releaseNotesOpen ||
        content.privacyOpen ||
        useAnalyticsStore.getState().consent === 'unknown'
      ) {
        return;
      }
      // Любое открытое модальное окно (подтверждение, оценка, редактор формы,
      // сохранение пресета и т.п.) блокирует глобальные горячие клавиши,
      // чтобы Delete/Ctrl+Z не меняли проект «за» диалогом.
      if (document.querySelector('[role="dialog"][aria-modal="true"], [role="alertdialog"][aria-modal="true"]')) {
        return;
      }

      const combo = eventToCombo(e);
      if (!combo) return;
      const bindings = resolveKeybindings(usePreferencesStore.getState().keybindings);

      if (combo === bindings.undo) {
        if (isTyping) return;
        e.preventDefault();
        s.undo();
        return;
      }
      if (combo === bindings.redo) {
        if (isTyping) return;
        e.preventDefault();
        s.redo();
        return;
      }
      if (combo === bindings.export) {
        if (isTyping) return;
        e.preventDefault();
        s.setExportOpen(true);
        return;
      }
      if (combo === bindings.deselect) {
        if (isTyping) return;
        if (s.cropCellId) {
          e.preventDefault();
          s.setCropMode(null);
        } else if (s.selectedCellIds.length > 0) {
          s.clearSelection();
        }
        return;
      }
      if (isTyping || isButtonLike) return;

      if (combo === bindings.playPause) {
        if (s.mode === 'motion') {
          e.preventDefault();
          s.togglePlay();
        }
        return;
      }
      if (combo === bindings.addKey) {
        if (s.mode === 'motion') {
          e.preventDefault();
          if (findKeyAt(s.project.layoutKeys, s.playhead, KEY_EPS)) {
            s.showToast(translateNow('timeline.keyExists'), 'info');
            return;
          }
          const scene = evaluateScene(s.project, s.playhead);
          if (scene.cells.length === 0) return;
          s.addLayoutKey();
          s.showToast(translateNow('timeline.keyAdded'), 'success');
        }
        return;
      }
      if (combo === bindings.deleteCell) {
        if (s.selectedCellIds.length > 0 && !s.cropCellId) {
          e.preventDefault();
          const ids = [...s.selectedCellIds];
          ids.forEach((id) => useEditorStore.getState().deleteCell(id));
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);
}

function AutosaveBridge() {
  const project = useEditorStore((s) => s.project);
  const setStatus = useSaveStatus((s) => s.setStatus);

  useEffect(() => {
    let cancelled = false;
    setStatus('saving');
    const timer = window.setTimeout(() => {
      void saveProject(project).then((ok) => {
        if (!cancelled) setStatus(ok ? 'saved' : 'error');
      });
    }, 450);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [project, setStatus]);

  useEffect(() => {
    const flush = () => {
      void saveProject(useEditorStore.getState().project).then((ok) => {
        if (!ok) setStatus('error');
      });
    };
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') flush();
    };
    window.addEventListener('beforeunload', flush);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('beforeunload', flush);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);

  return null;
}

function isTauriRuntime(): boolean {
  try {
    return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
  } catch {
    return false;
  }
}

const DROP_MIME_BY_EXT: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
  avif: 'image/avif',
  bmp: 'image/bmp',
  svg: 'image/svg+xml',
  heic: 'image/heic',
  heif: 'image/heif',
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime',
  ogv: 'video/ogg',
};

function mimeFromFileName(name: string): string {
  const ext = name.toLowerCase().split('.').pop() || '';
  return DROP_MIME_BY_EXT[ext] || '';
}

async function fileFromBase64(name: string, base64: string): Promise<File> {
  const type = mimeFromFileName(name);
  try {
    const res = await fetch(`data:application/octet-stream;base64,${base64}`);
    const blob = await res.blob();
    return new File([blob], name, { type });
  } catch {
    const bin = atob(base64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
    return new File([bytes], name, { type });
  }
}

/** Determines where a drop at window coordinates should land (cell, canvas point or import only). */
function resolveDropTarget(clientX: number, clientY: number): {
  cellId: string | null;
  point: { x: number; y: number } | null;
} {
  const stack =
    typeof document.elementsFromPoint === 'function'
      ? document.elementsFromPoint(clientX, clientY)
      : [document.elementFromPoint(clientX, clientY)];
  const cellEl = stack
    .map((n) => (n as HTMLElement | null)?.closest?.('[data-cell-id]') as HTMLElement | null)
    .find((el): el is HTMLElement => !!el);
  const targetCellId = cellEl?.getAttribute('data-cell-id') ?? null;
  const el = stack[0] as HTMLElement | null;
  const inStage = !!el?.closest('.stage-body') || !!cellEl;

  let point: { x: number; y: number } | null = null;
  if (inStage && !targetCellId) {
    const frame = document.querySelector('.stage-frame') as HTMLElement | null;
    const overlay = document.querySelector('.stage-overlay') as HTMLElement | null;
    const ds = overlay?.dataset;
    if (frame && ds && ds.canvasW && ds.canvasH) {
      const fr = frame.getBoundingClientRect();
      const cx = parseFloat(ds.canvasX || '0');
      const cy = parseFloat(ds.canvasY || '0');
      const w = parseFloat(ds.canvasW);
      const h = parseFloat(ds.canvasH);
      if (w > 0.5 && h > 0.5) {
        point = {
          x: Math.max(0, Math.min(1, (clientX - fr.left - cx) / w)),
          y: Math.max(0, Math.min(1, (clientY - fr.top - cy) / h)),
        };
      }
    }
    if (!point) point = { x: 0.5, y: 0.5 };
  }
  return { cellId: targetCellId, point: targetCellId ? null : point };
}

/** Places already-created files at the given window point. */
function placeDroppedFiles(files: File[], clientX: number, clientY: number) {
  if (files.length === 0) return;
  useEditorStore.getState().setPlaying(false);
  const { cellId, point } = resolveDropTarget(clientX, clientY);
  void importAndPlaceFiles(files, cellId, point, { appendIfFull: true })
    .then(() => {
      if (cellId) useEditorStore.getState().selectCell(cellId);
    })
    .catch(() => {
      /* ошибка импорта уже обработана */
    });
}

/** Native window position → client (CSS px) coordinates. Linux/GTK already reports logical pixels. */
function nativeDropClientPoint(position: { x: number; y: number }): { x: number; y: number } {
  let x = position.x;
  let y = position.y;
  const w = window.innerWidth || 1;
  const h = window.innerHeight || 1;
  if (x > w || y > h) {
    const scale = window.devicePixelRatio || 1;
    if (scale > 1) {
      x /= scale;
      y /= scale;
    }
  }
  return {
    x: Math.max(0, Math.min(w - 1, x)),
    y: Math.max(0, Math.min(h - 1, y)),
  };
}

function showDropFailure(names: string[]) {
  const list = names.slice(0, 3).join(', ') + (names.length > 3 ? '…' : '');
  useEditorStore.getState().showToast(translateNow('media.importFailed', { names: list }), 'error');
}

function baseName(path: string): string {
  return path.split(/[\\/]/).pop() || path;
}

/**
 * Один и тот же drop может прийти и нативным событием Tauri, и DOM-событием WebKit.
 * Запоминаем только что обработанный набор файлов, чтобы не вставить его дважды.
 */
let recentDropClaim: { key: string; at: number } = { key: '', at: 0 };

function claimDrop(paths: string[]): boolean {
  const key = paths
    .map((p) => baseName(p).normalize('NFC'))
    .sort()
    .join('|');
  if (!key) return false;
  const now = Date.now();
  if (recentDropClaim.key === key && now - recentDropClaim.at < 3000) return false;
  recentDropClaim = { key, at: now };
  return true;
}

function rejectIfImportBusy(): boolean {
  if (!useImportStatusStore.getState().active) return false;
  useEditorStore.getState().showToast(translateNow('media.importBusy'), 'info');
  return true;
}

/** Достаёт пути к локальным файлам из `text/uri-list` (так WebKitGTK отдаёт внешний drop). */
function filePathsFromDrop(dt: DataTransfer | null): string[] {
  if (!dt) return [];
  let raw = '';
  try {
    raw = dt.getData('text/uri-list') || dt.getData('text/plain') || '';
  } catch {
    return [];
  }
  const out: string[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const item = line.trim();
    if (!item || item.startsWith('#') || !/^file:\/\//i.test(item)) continue;
    try {
      const url = new URL(item);
      let p = decodeURIComponent(url.pathname);
      if (/^\/[A-Za-z]:\//.test(p)) p = p.slice(1);
      if (url.hostname && url.hostname !== 'localhost') p = `//${url.hostname}${p}`;
      if (p) out.push(p);
    } catch {
      /* некорректный URI — пропускаем */
    }
  }
  return out;
}

/** Читает перетащенные файлы через Rust-команду и превращает их в File для импорта. */
async function readDroppedFiles(paths: string[]): Promise<File[]> {
  const { invoke } = await import('@tauri-apps/api/core');
  const result = await invoke<{
    files: { name: string; base64: string }[];
    failed: string[];
  }>('read_dropped_files', { paths });
  if (result.failed.length > 0) showDropFailure(result.failed);
  return Promise.all(result.files.map((f) => fileFromBase64(f.name, f.base64)));
}

/**
 * Handles OS file drops anywhere in the window.
 *
 * In Tauri the native drag-drop events are the primary path (WebKitGTK does not expose
 * `DataTransfer.files` for external drops); `text/uri-list` in the DOM drop is a backup.
 * Together with the Rust navigation guard the webview can never navigate to a dropped file.
 */
function useGlobalFileDrop() {
  useEffect(() => {
    const isInternalDrag = (e: DragEvent) =>
      Array.from(e.dataTransfer?.types || []).includes('application/x-collagen-media');
    const isFileDrag = (e: DragEvent) => {
      const dt = e.dataTransfer;
      if (!dt) return false;
      const types = Array.from(dt.types || []);
      if (types.includes('Files') || types.includes('text/uri-list')) return true;
      return (dt.files?.length ?? 0) > 0;
    };
    const endVisual = () => window.dispatchEvent(new Event('collagen:external-drag-end'));

    const onDragEnter = (e: DragEvent) => {
      if (isInternalDrag(e) || !isFileDrag(e)) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
      window.dispatchEvent(new Event('collagen:external-drag-start'));
    };
    const onDragOver = (e: DragEvent) => {
      if (isInternalDrag(e) || !isFileDrag(e)) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    };
    const onDragLeave = (e: DragEvent) => {
      if (isInternalDrag(e)) return;
      if (!e.relatedTarget) endVisual();
    };
    const onDrop = (e: DragEvent) => {
      if (isInternalDrag(e)) return;
      const dt = e.dataTransfer;
      const files = Array.from(dt?.files || []);
      const tauri = isTauriRuntime();
      const uriPaths = files.length === 0 && tauri ? filePathsFromDrop(dt) : [];
      if (!isFileDrag(e) && files.length === 0 && uriPaths.length === 0) return;
      e.preventDefault();
      e.stopPropagation();
      endVisual();
      if (rejectIfImportBusy()) return;
      if (files.length > 0) {
        if (tauri && !claimDrop(files.map((f) => f.name))) return;
        placeDroppedFiles(files, e.clientX, e.clientY);
        return;
      }
      if (uriPaths.length > 0) {
        if (!claimDrop(uriPaths)) return;
        const x = e.clientX;
        const y = e.clientY;
        void (async () => {
          try {
            const parsed = await readDroppedFiles(uriPaths);
            placeDroppedFiles(parsed, x, y);
          } catch {
            showDropFailure(uriPaths.map(baseName));
          }
        })();
      }
    };

    window.addEventListener('dragenter', onDragEnter, true);
    window.addEventListener('dragover', onDragOver, true);
    window.addEventListener('dragleave', onDragLeave, true);
    window.addEventListener('drop', onDrop, true);

    let unlistenNative: (() => void) | null = null;
    let disposed = false;
    if (isTauriRuntime()) {
      void (async () => {
        try {
          const { getCurrentWebview } = await import('@tauri-apps/api/webview');
          const off = await getCurrentWebview().onDragDropEvent((event) => {
            const p = event.payload;
            if (p.type === 'enter' || p.type === 'over') {
              window.dispatchEvent(new Event('collagen:external-drag-start'));
              return;
            }
            if (p.type === 'leave') {
              endVisual();
              return;
            }
            endVisual();
            const paths = p.paths || [];
            if (paths.length === 0) return;
            if (rejectIfImportBusy()) return;
            if (!claimDrop(paths)) return;
            const pt = nativeDropClientPoint(p.position);
            void (async () => {
              try {
                const files = await readDroppedFiles(paths);
                placeDroppedFiles(files, pt.x, pt.y);
              } catch {
                showDropFailure(paths.map(baseName));
              }
            })();
          });
          if (disposed) off();
          else unlistenNative = off;
        } catch {
          /* DOM fallback keeps working if native events are unavailable */
        }
      })();
    }

    return () => {
      disposed = true;
      unlistenNative?.();
      window.removeEventListener('dragenter', onDragEnter, true);
      window.removeEventListener('dragover', onDragOver, true);
      window.removeEventListener('dragleave', onDragLeave, true);
      window.removeEventListener('drop', onDrop, true);
    };
  }, []);
}

export default function App() {
  useThemeSync();
  usePlayback();
  useShortcuts();
  useGlobalFileDrop();
  const mode = useEditorStore((s) => s.mode);

  useEffect(() => {
    initAnalytics();
  }, []);

  return (
    <div className={`app${mode === 'motion' ? ' has-timeline' : ''}`}>
      <AutosaveBridge />
      <TopBar />
      <div className="workspace">
        <LeftPanel />
        <CanvasStage />
        <Inspector />
      </div>
      {mode === 'motion' && <Timeline />}
      <ExportDrawer />
      <ExportQueueBadge />
      <ImportOverlay />
      <PreferencesModal />
      <WelcomeModal />
      <ReleaseNotesModal />
      <PrivacyModal />
      <RatingPrompt />
      <WindowResizeHandles />
      <ToastViewport />
    </div>
  );
}
