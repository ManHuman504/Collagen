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

export default function App() {
  useThemeSync();
  usePlayback();
  useShortcuts();
  const mode = useEditorStore((s) => s.mode);

  useEffect(() => {
    initAnalytics();
  }, []);

  return (
    <div
      className={`app${mode === 'motion' ? ' has-timeline' : ''}`}
      onDragOver={(e) => {
        if (Array.from(e.dataTransfer.types || []).includes('Files')) e.preventDefault();
      }}
      onDrop={(e) => {
        if (!Array.from(e.dataTransfer.types || []).includes('Files')) return;
        e.preventDefault();
        const files = Array.from(e.dataTransfer.files || []);
        if (files.length > 0) void importAndPlaceFiles(files);
      }}
    >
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
