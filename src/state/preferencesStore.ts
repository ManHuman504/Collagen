import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { Keybindings, ShortcutActionId } from '../lib/keybindings';
import { DEFAULT_KEYBINDINGS, getBinding, resolveKeybindings } from '../lib/keybindings';

export type LanguagePref = 'system' | 'ru' | 'en';
export type ThemePref = 'system' | 'dark' | 'light';
export type PrefsSection = 'general' | 'shortcuts' | 'analytics' | 'about';

interface PreferencesState {
  language: LanguagePref;
  theme: ThemePref;
  section: PrefsSection;
  keybindings: Partial<Keybindings>;
  setLanguage: (language: LanguagePref) => void;
  setTheme: (theme: ThemePref) => void;
  openSection: (section: PrefsSection) => void;
  setKeybinding: (id: ShortcutActionId, binding: string) => void;
  resetKeybinding: (id: ShortcutActionId) => void;
  resetAllKeybindings: () => void;
}

export const usePreferencesStore = create<PreferencesState>()(
  persist(
    (set, get) => ({
      language: 'system',
      theme: 'system',
      section: 'general',
      keybindings: { ...DEFAULT_KEYBINDINGS },
      setLanguage: (language) => set({ language }),
      setTheme: (theme) => set({ theme }),
      openSection: (section) => set({ section }),
      setKeybinding: (id, binding) =>
        set({ keybindings: { ...resolveKeybindings(get().keybindings), [id]: binding } }),
      resetKeybinding: (id) =>
        set({ keybindings: { ...resolveKeybindings(get().keybindings), [id]: DEFAULT_KEYBINDINGS[id] } }),
      resetAllKeybindings: () => set({ keybindings: { ...DEFAULT_KEYBINDINGS } }),
    }),
    {
      name: 'collagen-preferences',
      partialize: (state) => ({
        language: state.language,
        theme: state.theme,
        keybindings: state.keybindings,
      }),
    },
  ),
);

export function resolveLanguage(pref: LanguagePref = usePreferencesStore.getState().language): 'ru' | 'en' {
  if (pref === 'ru' || pref === 'en') return pref;
  if (typeof navigator !== 'undefined') {
    const langs = navigator.languages?.length ? navigator.languages : [navigator.language];
    for (const l of langs) {
      if (!l) continue;
      const lower = l.toLowerCase();
      if (lower.startsWith('ru')) return 'ru';
      if (lower.startsWith('en')) return 'en';
    }
  }
  return 'en';
}

export function resolveTheme(pref: ThemePref = usePreferencesStore.getState().theme): 'dark' | 'light' {
  if (pref === 'dark' || pref === 'light') return pref;
  if (typeof window !== 'undefined' && window.matchMedia) {
    return window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  }
  return 'dark';
}

/** Returns the effective binding for a shortcut (with defaults and persisted overrides merged). */
export function currentBinding(id: ShortcutActionId): string {
  return getBinding(usePreferencesStore.getState().keybindings, id);
}
