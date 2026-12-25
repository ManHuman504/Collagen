import { create } from 'zustand';
import { persist } from 'zustand/middleware';

export type LanguagePref = 'system' | 'ru' | 'en';
export type ThemePref = 'system' | 'dark' | 'light';
export type PrefsSection = 'general' | 'about';

interface PreferencesState {
  language: LanguagePref;
  theme: ThemePref;
  section: PrefsSection;
  setLanguage: (language: LanguagePref) => void;
  setTheme: (theme: ThemePref) => void;
  openSection: (section: PrefsSection) => void;
}

export const usePreferencesStore = create<PreferencesState>()(
  persist(
    (set) => ({
      language: 'system',
      theme: 'system',
      section: 'general',
      setLanguage: (language) => set({ language }),
      setTheme: (theme) => set({ theme }),
      openSection: (section) => set({ section }),
    }),
    {
      name: 'collagen-preferences',
      partialize: (state) => ({ language: state.language, theme: state.theme }),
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
