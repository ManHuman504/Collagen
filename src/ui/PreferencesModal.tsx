import { useEffect } from 'react';
import {
  Info,
  Languages,
  Monitor,
  Moon,
  Palette,
  Settings2,
  Sun,
  X,
} from 'lucide-react';
import type { LanguagePref, PrefsSection, ThemePref } from '../state/preferencesStore';
import { usePreferencesStore } from '../state/preferencesStore';
import { useEditorStore } from '../state/editorStore';
import { useT } from '../i18n';
import { LogoMark } from './Logo';

export function PreferencesModal() {
  const open = useEditorStore((s) => s.preferencesOpen);
  if (!open) return null;
  return <PreferencesInner />;
}

function PreferencesInner() {
  const { t } = useT();
  const setPreferencesOpen = useEditorStore((s) => s.setPreferencesOpen);
  const language = usePreferencesStore((s) => s.language);
  const theme = usePreferencesStore((s) => s.theme);
  const section = usePreferencesStore((s) => s.section);
  const setLanguage = usePreferencesStore((s) => s.setLanguage);
  const setTheme = usePreferencesStore((s) => s.setTheme);
  const openSection = usePreferencesStore((s) => s.openSection);

  const close = () => setPreferencesOpen(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPreferencesOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [setPreferencesOpen]);

  const navItems: { id: PrefsSection; label: string; icon: React.ReactNode }[] = [
    { id: 'general', label: t('prefs.general'), icon: <Settings2 size={16} /> },
    { id: 'about', label: t('prefs.about'), icon: <Info size={16} /> },
  ];

  const languageOptions: { value: LanguagePref; label: string }[] = [
    { value: 'system', label: t('prefs.lang.system') },
    { value: 'ru', label: t('prefs.lang.ru') },
    { value: 'en', label: t('prefs.lang.en') },
  ];

  const themeOptions: { value: ThemePref; label: string; icon: React.ReactNode }[] = [
    { value: 'system', label: t('prefs.theme.system'), icon: <Monitor size={15} /> },
    { value: 'dark', label: t('prefs.theme.dark'), icon: <Moon size={15} /> },
    { value: 'light', label: t('prefs.theme.light'), icon: <Sun size={15} /> },
  ];

  return (
    <div
      className="modal-backdrop"
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <div className="prefs-modal" role="dialog" aria-modal="true" aria-label={t('prefs.title')}>
        <header className="prefs-head">
          <h2>{t('prefs.title')}</h2>
          <button
            type="button"
            className="icon-btn"
            aria-label={t('action.close')}
            onClick={close}
          >
            <X size={18} />
          </button>
        </header>

        <div className="prefs-layout">
          <nav className="prefs-nav" aria-label={t('prefs.title')}>
            {navItems.map((item) => (
              <button
                key={item.id}
                type="button"
                className={section === item.id ? 'is-active' : ''}
                onClick={() => openSection(item.id)}
              >
                {item.icon}
                <span>{item.label}</span>
              </button>
            ))}
          </nav>

          <div className="prefs-content">
            {section === 'general' ? (
              <>
                <div className="prefs-intro">
                  <h3>{t('prefs.general')}</h3>
                </div>

                <div className="prefs-card">
                  <div className="prefs-row">
                    <div className="prefs-row-text">
                      <div className="prefs-row-title">
                        <Languages size={16} />
                        <span>{t('prefs.language')}</span>
                      </div>
                      <p>{t('prefs.languageHint')}</p>
                    </div>
                    <div className="segmented prefs-segmented">
                      {languageOptions.map((opt) => (
                        <button
                          key={opt.value}
                          type="button"
                          className={language === opt.value ? 'is-active' : ''}
                          onClick={() => setLanguage(opt.value)}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="prefs-divider" />

                  <div className="prefs-row">
                    <div className="prefs-row-text">
                      <div className="prefs-row-title">
                        <Palette size={16} />
                        <span>{t('prefs.theme')}</span>
                      </div>
                      <p>{t('prefs.themeHint')}</p>
                    </div>
                    <div className="segmented prefs-segmented theme-segmented">
                      {themeOptions.map((opt) => (
                        <button
                          key={opt.value}
                          type="button"
                          className={theme === opt.value ? 'is-active' : ''}
                          onClick={() => setTheme(opt.value)}
                        >
                          {opt.icon}
                          <span>{opt.label}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              </>
            ) : (
              <div className="prefs-about">
                <div className="about-brand">
                  <LogoMark size={58} />
                  <div>
                    <div className="about-name">{t('app.name')}</div>
                    <div className="about-tagline">{t('prefs.aboutTagline')}</div>
                  </div>
                </div>
                <p className="about-text">{t('prefs.aboutText')}</p>
                <div className="about-meta">
                  <span className="about-chip">{t('prefs.version')}</span>
                  <span className="about-tech">{t('prefs.tech')}</span>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
