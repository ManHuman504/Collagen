import { useEffect, useState } from 'react';
import {
  ExternalLink,
  Heart,
  Info,
  Keyboard,
  Languages,
  Monitor,
  Moon,
  Palette,
  RotateCcw,
  Settings2,
  ShieldCheck,
  Sparkles,
  Sun,
  X,
} from 'lucide-react';
import type { LanguagePref, PrefsSection, ThemePref } from '../state/preferencesStore';
import { usePreferencesStore } from '../state/preferencesStore';
import { useEditorStore } from '../state/editorStore';
import { useAnalyticsStore } from '../state/analyticsStore';
import { useContentModals } from '../state/contentStore';
import { useT } from '../i18n';
import type { TranslationKey } from '../i18n';
import { APP_VERSION } from '../config';
import {
  DEFAULT_KEYBINDINGS,
  SHORTCUTS,
  eventToCombo,
  findConflict,
  formatBinding,
  resolveKeybindings,
} from '../lib/keybindings';
import type { ShortcutActionId } from '../lib/keybindings';
import {
  analyticsTargetLabel,
  isAnalyticsConfigured,
  resetAnalyticsIdentity,
} from '../lib/analytics';
import { openDonate } from '../lib/support';
import { DONATE_URL } from '../config';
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

  const keybindings = usePreferencesStore((s) => s.keybindings);
  const setKeybinding = usePreferencesStore((s) => s.setKeybinding);
  const resetKeybinding = usePreferencesStore((s) => s.resetKeybinding);
  const resetAllKeybindings = usePreferencesStore((s) => s.resetAllKeybindings);
  const resolvedBindings = resolveKeybindings(keybindings);

  const consent = useAnalyticsStore((s) => s.consent);
  const installationId = useAnalyticsStore((s) => s.installationId);

  const openReleaseNotes = useContentModals((s) => s.openReleaseNotes);
  const openPrivacy = useContentModals((s) => s.openPrivacy);
  const releaseNotesOpen = useContentModals((s) => s.releaseNotesOpen);
  const privacyOpen = useContentModals((s) => s.privacyOpen);

  const [recording, setRecording] = useState<ShortcutActionId | null>(null);
  const [conflict, setConflict] = useState<{ actionId: ShortcutActionId; message: string } | null>(null);

  const close = () => setPreferencesOpen(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || recording) return;
      // Если поверх настроек открыты «Что нового» или политика — Esc закрывает только их.
      if (releaseNotesOpen || privacyOpen) return;
      setPreferencesOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [setPreferencesOpen, recording, releaseNotesOpen, privacyOpen]);

  useEffect(() => {
    if (!recording) return;
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.code === 'Escape' && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
        setRecording(null);
        setConflict(null);
        return;
      }
      const combo = eventToCombo(e);
      if (!combo) return;
      const conflictId = findConflict(keybindings, recording, combo);
      if (conflictId) {
        const def = SHORTCUTS.find((s) => s.id === conflictId);
        const label = def ? t(def.labelKey as TranslationKey) : conflictId;
        setConflict({ actionId: recording, message: t('shortcut.conflict', { action: label }) });
        setRecording(null);
        return;
      }
      setKeybinding(recording, combo);
      setRecording(null);
      setConflict(null);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [recording, keybindings, setKeybinding, t]);

  const navItems: { id: PrefsSection; label: string; icon: React.ReactNode }[] = [
    { id: 'general', label: t('prefs.general'), icon: <Settings2 size={16} /> },
    { id: 'shortcuts', label: t('prefs.shortcuts'), icon: <Keyboard size={16} /> },
    { id: 'analytics', label: t('prefs.analytics'), icon: <ShieldCheck size={16} /> },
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

  const anyCustom = SHORTCUTS.some((s) => resolvedBindings[s.id] !== DEFAULT_KEYBINDINGS[s.id]);
  const configured = isAnalyticsConfigured();
  const host = analyticsTargetLabel();

  const changeConsent = (next: 'granted' | 'denied') => {
    if (consent === next) return;
    useAnalyticsStore.getState().setConsent(next);
    useEditorStore
      .getState()
      .showToast(t(next === 'granted' ? 'prefs.analyticsEnabledToast' : 'prefs.analyticsDisabledToast'), 'success');
  };

  const onResetId = () => {
    resetAnalyticsIdentity();
    useEditorStore.getState().showToast(t('prefs.analyticsResetDone'), 'success');
  };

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
          <button type="button" className="icon-btn" aria-label={t('action.close')} onClick={close}>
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
                onClick={() => {
                  openSection(item.id);
                  setRecording(null);
                  setConflict(null);
                }}
              >
                {item.icon}
                <span>{item.label}</span>
              </button>
            ))}
            <div className="prefs-nav-spacer" />
            {DONATE_URL && (
              <button type="button" className="prefs-support-btn" onClick={openDonate}>
                <Heart size={15} />
                <span>{t('prefs.support')}</span>
                <ExternalLink size={12} />
              </button>
            )}
          </nav>

          <div className="prefs-content">
            {section === 'general' && (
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
            )}

            {section === 'shortcuts' && (
              <>
                <div className="prefs-intro prefs-intro-row">
                  <h3>{t('prefs.shortcuts')}</h3>
                  <button
                    type="button"
                    className="link-btn"
                    disabled={!anyCustom}
                    onClick={() => {
                      resetAllKeybindings();
                      setConflict(null);
                      setRecording(null);
                    }}
                  >
                    <RotateCcw size={12} />
                    {t('prefs.shortcutsResetAll')}
                  </button>
                </div>
                <p className="prefs-lead">{t('prefs.shortcutsHint')}</p>
                {conflict && <div className="shortcut-conflict">{conflict.message}</div>}
                <div className="prefs-card shortcuts-card">
                  {SHORTCUTS.map((def, idx) => {
                    const current = resolvedBindings[def.id];
                    const modified = current !== def.defaultBinding;
                    const isRecording = recording === def.id;
                    return (
                      <div key={def.id}>
                        {idx > 0 && <div className="prefs-divider" />}
                        <div className="shortcut-row">
                          <div className="shortcut-text">
                            <div className="shortcut-name">{t(def.labelKey as TranslationKey)}</div>
                            <div className="shortcut-hint">{t(def.hintKey as TranslationKey)}</div>
                          </div>
                          <div className="shortcut-controls">
                            <button
                              type="button"
                              className={`binding-btn${isRecording ? ' is-recording' : ''}`}
                              onClick={() => {
                                setConflict(null);
                                setRecording(isRecording ? null : def.id);
                              }}
                              title={t('prefs.shortcutsHint')}
                            >
                              {isRecording ? (
                                <span className="binding-recording">{t('shortcut.press')}</span>
                              ) : (
                                <kbd>{formatBinding(current)}</kbd>
                              )}
                            </button>
                            <button
                              type="button"
                              className="icon-btn icon-btn-small"
                              title={t('shortcut.reset')}
                              aria-label={t('shortcut.reset')}
                              disabled={!modified}
                              onClick={() => {
                                resetKeybinding(def.id);
                                setConflict(null);
                                setRecording(null);
                              }}
                            >
                              <RotateCcw size={13} />
                            </button>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
                <p className="prefs-footnote">{t('prefs.shortcutsFootnote')}</p>
              </>
            )}

            {section === 'analytics' && (
              <>
                <div className="prefs-intro">
                  <h3>{t('prefs.analytics')}</h3>
                </div>
                <div className="prefs-card analytics-card">
                  <div className="analytics-status-row">
                    <div className="analytics-status-text">
                      <div className="prefs-row-title">
                        <ShieldCheck size={16} />
                        <span>{t('prefs.analyticsTitle')}</span>
                      </div>
                      <p>
                        <span
                          className={`analytics-dot${
                            consent === 'granted' ? ' is-on' : consent === 'denied' ? ' is-off' : ''
                          }`}
                        />
                        {consent === 'granted'
                          ? t('prefs.analyticsStatusOn')
                          : consent === 'denied'
                            ? t('prefs.analyticsStatusOff')
                            : t('prefs.analyticsStatusUnknown')}
                      </p>
                    </div>
                    <div className="analytics-toggle">
                      <button
                        type="button"
                        className={`btn-soft btn-small${consent === 'granted' ? ' is-active' : ''}`}
                        onClick={() => changeConsent('granted')}
                      >
                        {t('prefs.analyticsEnable')}
                      </button>
                      <button
                        type="button"
                        className={`btn-soft btn-small${consent === 'denied' ? ' is-active' : ''}`}
                        onClick={() => changeConsent('denied')}
                      >
                        {t('prefs.analyticsDisable')}
                      </button>
                    </div>
                  </div>

                  <div className="prefs-divider" />

                  <div className="analytics-block">
                    <div className="analytics-block-title">{t('prefs.analyticsWhat')}</div>
                    <ul className="analytics-list">
                      <li className="is-yes">{t('welcome.analyticsYes')}</li>
                      <li className="is-yes">{t('welcome.analyticsYes2')}</li>
                      <li className="is-no">{t('welcome.analyticsNo')}</li>
                    </ul>
                    <p className="analytics-note">{t('prefs.analyticsNotCollected')}</p>
                    <p className="analytics-note">
                      {configured ? t('prefs.analyticsEndpoint', { host }) : t('prefs.analyticsEndpointOff')}
                    </p>
                    <p className="analytics-note">{t('prefs.analyticsNote')}</p>
                  </div>

                  <div className="prefs-divider" />

                  <div className="analytics-id-row">
                    <div className="analytics-id-text">
                      <div className="analytics-block-title">{t('prefs.analyticsInstallId')}</div>
                      <code title={installationId}>
                        {installationId.replace(/^inst_/, '').slice(0, 8)}…{installationId.slice(-4)}
                      </code>
                    </div>
                    <button type="button" className="btn-soft btn-small" onClick={onResetId}>
                      <RotateCcw size={13} />
                      {t('prefs.analyticsResetId')}
                    </button>
                  </div>
                </div>
                <button
                  type="button"
                  className="prefs-privacy-link"
                  onClick={() => {
                    openPrivacy();
                  }}
                >
                  <ShieldCheck size={14} />
                  {t('prefs.analyticsPrivacy')}
                </button>
              </>
            )}

            {section === 'about' && (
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
                  <span className="about-chip">{t('prefs.versionValue', { version: APP_VERSION })}</span>
                  <span className="about-tech">{t('prefs.tech')}</span>
                </div>
                <div className="about-links">
                  <button type="button" className="btn-soft about-link" onClick={openReleaseNotes}>
                    <Sparkles size={15} />
                    <span>{t('menu.whatsNew')}</span>
                  </button>
                  {DONATE_URL && (
                    <button
                      type="button"
                      className="btn-soft about-link"
                      onClick={openDonate}
                    >
                      <Heart size={15} />
                      <span>{t('menu.support')}</span>
                      <ExternalLink size={12} />
                    </button>
                  )}
                  <button type="button" className="btn-soft about-link" onClick={openPrivacy}>
                    <ShieldCheck size={15} />
                    <span>{t('menu.privacy')}</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
