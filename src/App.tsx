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
        if (!cancelled) setStatus(ok ? 'saved' : 'idle');
      });
    }, 450);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [project, setStatus]);

  useEffect(() => {
    const flush = () => {
      void saveProject(useEditorStore.getState().project);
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

/** Handles OS file drops anywhere in the window and stops WebKit from navigating to the file. */
function useGlobalFileDrop() {
  useEffect(() => {
    const isFileDrag = (e: DragEvent) => Array.from(e.dataTransfer?.types || []).includes('Files');
    const endVisual = () => window.dispatchEvent(new Event('collagen:external-drag-end'));

    const onDragEnter = (e: DragEvent) => {
      if (!isFileDrag(e)) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    };
    const onDragOver = (e: DragEvent) => {
      if (!isFileDrag(e)) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    };
    const onDragLeave = (e: DragEvent) => {
      if (!isFileDrag(e)) return;
      if (!e.relatedTarget) endVisual();
    };
    const onDrop = (e: DragEvent) => {
      const files = Array.from(e.dataTransfer?.files || []);
      if (!isFileDrag(e) && files.length === 0) return;
      e.preventDefault();
      e.stopPropagation();
      endVisual();
      if (files.length === 0) return;
      useEditorStore.getState().setPlaying(false);

      const stack =
        typeof document.elementsFromPoint === 'function'
          ? document.elementsFromPoint(e.clientX, e.clientY)
          : [document.elementFromPoint(e.clientX, e.clientY)];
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
              x: Math.max(0, Math.min(1, (e.clientX - fr.left - cx) / w)),
              y: Math.max(0, Math.min(1, (e.clientY - fr.top - cy) / h)),
            };
          }
        }
        if (!point) point = { x: 0.5, y: 0.5 };
      }

      void importAndPlaceFiles(files, targetCellId, targetCellId ? null : point, { appendIfFull: true });
    };

    window.addEventListener('dragenter', onDragEnter, true);
    window.addEventListener('dragover', onDragOver, true);
    window.addEventListener('dragleave', onDragLeave, true);
    window.addEventListener('drop', onDrop, true);
    return () => {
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
