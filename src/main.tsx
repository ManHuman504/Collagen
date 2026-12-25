import { createRoot } from 'react-dom/client';
import '@fontsource-variable/manrope';
import '@fontsource-variable/unbounded';
import './styles.css';
import App from './App';
import { resolveTheme, usePreferencesStore } from './state/preferencesStore';
import { loadProject } from './state/persistence';
import { useEditorStore } from './state/editorStore';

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
    /* corrupted state or disabled storage: start with a clean project */
  }

  createRoot(document.getElementById('root')!).render(<App />);
}

void boot();
