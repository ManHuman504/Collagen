import { useEffect } from 'react';
import { ShieldCheck, X } from 'lucide-react';
import { useT } from '../i18n';
import { PRIVACY_POLICY } from '../content/privacy';
import { useContentModals } from '../state/contentStore';

function formatDate(iso: string, lang: 'ru' | 'en'): string {
  try {
    return new Date(`${iso}T12:00:00`).toLocaleDateString(lang === 'ru' ? 'ru-RU' : 'en-GB', {
      day: 'numeric',
      month: 'long',
      year: 'numeric',
    });
  } catch {
    return iso;
  }
}

export function PrivacyModal() {
  const open = useContentModals((s) => s.privacyOpen);
  if (!open) return null;
  return <PrivacyInner />;
}

function PrivacyInner() {
  const { t, lang } = useT();
  const close = useContentModals((s) => s.closePrivacy);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [close]);

  return (
    <div
      className="modal-backdrop info-backdrop"
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <div className="content-modal privacy-modal" role="dialog" aria-modal="true" aria-label={t('privacy.title')}>
        <header className="content-modal-head">
          <div className="content-modal-title">
            <span className="content-modal-icon">
              <ShieldCheck size={18} />
            </span>
            <div>
              <h2>{PRIVACY_POLICY.title[lang]}</h2>
              <p>
                {t('privacy.meta', {
                  version: PRIVACY_POLICY.version,
                  date: formatDate(PRIVACY_POLICY.date, lang),
                })}
              </p>
            </div>
          </div>
          <button type="button" className="icon-btn" aria-label={t('action.close')} onClick={close}>
            <X size={18} />
          </button>
        </header>

        <div className="content-modal-body policy-body">
          <p className="policy-intro">{PRIVACY_POLICY.intro[lang]}</p>
          {PRIVACY_POLICY.sections.map((section, i) => (
            <section key={i} className="policy-section">
              <h3>{section.title[lang]}</h3>
              {section.paragraphs.map((p, j) => (
                <p key={j}>{p[lang]}</p>
              ))}
            </section>
          ))}
        </div>

        <footer className="content-modal-foot content-modal-foot-end">
          <button type="button" className="btn-primary" onClick={close}>
            {t('action.close')}
          </button>
        </footer>
      </div>
    </div>
  );
}
