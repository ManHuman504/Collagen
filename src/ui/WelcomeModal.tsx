import { ArrowUpRight, Heart, ShieldCheck, Sparkles } from 'lucide-react';
import { useT } from '../i18n';
import { APP_VERSION, DONATE_URL } from '../config';
import { useAnalyticsStore } from '../state/analyticsStore';
import { useContentModals } from '../state/contentStore';
import { openDonate } from '../lib/support';
import { LogoMark } from './Logo';

export function WelcomeModal() {
  const consent = useAnalyticsStore((s) => s.consent);
  if (consent !== 'unknown') return null;
  return <WelcomeInner />;
}

function WelcomeInner() {
  const { t } = useT();
  const openReleaseNotes = useContentModals((s) => s.openReleaseNotes);
  const openPrivacy = useContentModals((s) => s.openPrivacy);

  const decide = (consent: 'granted' | 'denied') => {
    useAnalyticsStore.getState().setConsent(consent);
  };

  return (
    <div className="modal-backdrop welcome-backdrop">
      <div className="welcome-card" role="dialog" aria-modal="true" aria-label={t('welcome.title')}>
        <div className="welcome-head">
          <LogoMark size={46} className="welcome-logo" />
          <div className="welcome-eyebrow">
            <span className="welcome-version">v{APP_VERSION}</span>
            <span>{t('welcome.eyebrow')}</span>
          </div>
          <h2>{t('welcome.title')}</h2>
          <p>{t('welcome.subtitle')}</p>
        </div>

        <div className="welcome-quick">
          <button type="button" className="btn-soft" onClick={openReleaseNotes}>
            <Sparkles size={15} />
            <span>{t('welcome.whatsNew')}</span>
          </button>
          {DONATE_URL && (
            <button
              type="button"
              className="btn-soft"
              onClick={() => {
                openDonate();
              }}
            >
              <Heart size={15} />
              <span>{t('welcome.support')}</span>
              <ArrowUpRight size={13} />
            </button>
          )}
        </div>

        <section className="welcome-consent" aria-labelledby="welcome-consent-title">
          <div className="welcome-consent-head">
            <span className="welcome-consent-icon">
              <ShieldCheck size={18} />
            </span>
            <h3 id="welcome-consent-title">{t('welcome.analyticsTitle')}</h3>
          </div>
          <p className="welcome-consent-text">{t('welcome.analyticsText')}</p>
          <ul className="welcome-consent-list">
            <li className="is-yes">{t('welcome.analyticsYes')}</li>
            <li className="is-yes">{t('welcome.analyticsYes2')}</li>
            <li className="is-no">{t('welcome.analyticsNo')}</li>
          </ul>
          <button type="button" className="link-btn welcome-privacy-link" onClick={openPrivacy}>
            {t('welcome.privacy')}
          </button>
          <div className="welcome-consent-actions">
            <button type="button" className="btn-primary" onClick={() => decide('granted')}>
              {t('welcome.allow')}
            </button>
            <button type="button" className="btn-soft" onClick={() => decide('denied')}>
              {t('welcome.deny')}
            </button>
          </div>
        </section>

        <p className="welcome-footnote">{t('welcome.footnote')}</p>
      </div>
    </div>
  );
}
