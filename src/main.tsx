import { createRoot } from 'react-dom/client';
import '@fontsource-variable/manrope';
import '@fontsource-variable/unbounded';
import './styles.css';
import App from './App';
import { resolveTheme, usePreferencesStore } from './state/preferencesStore';
import { loadProject, markLoadFailed } from './state/persistence';
import { translateNow } from './i18n';
import { useEditorStore } from './state/editorStore';

// Needed before React mounts: without this WebKit may navigate to a dropped file and show it full-screen.
if (typeof window !== 'undefined') {
  const isInternalDrag = (e: DragEvent) =>
    Array.from(e.dataTransfer?.types || []).includes('application/x-collagen-media');
  const isFileDrag = (e: DragEvent) => {
    const dt = e.dataTransfer;
    if (!dt) return false;
    const types = Array.from(dt.types || []);
    return types.includes('Files') || types.includes('text/uri-list') || (dt.files?.length ?? 0) > 0;
  };
  window.addEventListener('dragover', (e) => {
    if (!isInternalDrag(e) && isFileDrag(e)) e.preventDefault();
  }, true);
  window.addEventListener('drop', (e) => {
    if (!isInternalDrag(e) && isFileDrag(e)) e.preventDefault();
  }, true);
  try {
    if ('__TAURI_INTERNALS__' in window) {
      document.documentElement.classList.add('is-tauri');
      // Флаг ставит Rust-бэкенд, когда окно создано прозрачным (нативный Wayland):
      // только тогда включаем скруглённые углы и прозрачный фон.
      if ((window as unknown as { __COLLAGEN_TRANSPARENT__?: boolean }).__COLLAGEN_TRANSPARENT__ === true) {
        document.documentElement.classList.add('is-transparent');
      }
    }
  } catch {
    /* ignore */
  }
}

async function boot() {
  // Apply the theme before the first paint to avoid a flash.
  const prefs = usePreferencesStore.getState();
  const initialTheme = resolveTheme(prefs.theme);
  document.documentElement.dataset.theme = initialTheme;
  document.documentElement.style.colorScheme = initialTheme;
  document.documentElement.lang =
    prefs.language === 'ru' ? 'ru' : prefs.language === 'en' ? 'en' : document.documentElement.lang;

  try {
    const saved = await loadProject();
    if (saved) useEditorStore.getState().hydrateProject(saved);
  } catch {
    // Не начинаем молча с чистого листа: предупреждаем и не даём autosave
    // перезаписать прежний проект без резервной копии.
    markLoadFailed();
    useEditorStore.getState().showToast(translateNow('status.loadError'), 'error');
  }

  createRoot(document.getElementById('root')!).render(<App />);
}

void boot();
