import { useEffect } from 'react';
import { ArrowUpRight, Heart, Sparkles, X } from 'lucide-react';
import { useT } from '../i18n';
import { RELEASES } from '../content/releaseNotes';
import { useContentModals } from '../state/contentStore';
import { openDonate } from '../lib/support';
import { DONATE_URL } from '../config';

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

export function ReleaseNotesModal() {
  const open = useContentModals((s) => s.releaseNotesOpen);
  if (!open) return null;
  return <ReleaseNotesInner />;
}

function ReleaseNotesInner() {
  const { t, lang } = useT();
  const close = useContentModals((s) => s.closeReleaseNotes);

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
      <div className="content-modal notes-modal" role="dialog" aria-modal="true" aria-label={t('whatsNew.title')}>
        <header className="content-modal-head">
          <div className="content-modal-title">
            <span className="content-modal-icon">
              <Sparkles size={18} />
            </span>
            <div>
              <h2>{t('whatsNew.title')}</h2>
              <p>
                {t('app.name')} · {formatDate(RELEASES[0].date, lang)}
              </p>
            </div>
          </div>
          <button type="button" className="icon-btn" aria-label={t('action.close')} onClick={close}>
            <X size={18} />
          </button>
        </header>

        <div className="content-modal-body notes-body">
          {RELEASES.map((rel) => (
            <article key={rel.version} className="release">
              <div className="release-top">
                <span className="release-version">{t('whatsNew.version', { version: rel.version })}</span>
                <span className="release-date">{formatDate(rel.date, lang)}</span>
              </div>
              <h3>{rel.title[lang]}</h3>
              <p className="release-lead">{rel.lead[lang]}</p>
              {rel.sections.map((section, si) => (
                <section key={si} className="release-section">
                  <h4>{section.title[lang]}</h4>
                  <ul>
                    {section.items.map((item, ii) => (
                      <li key={ii}>{item[lang]}</li>
                    ))}
                  </ul>
                </section>
              ))}
            </article>
          ))}
        </div>

        <footer className="content-modal-foot">
          {DONATE_URL && (
            <button
              type="button"
              className="btn-soft"
              onClick={() => {
                openDonate();
              }}
            >
              <Heart size={14} />
              <span>{t('whatsNew.support')}</span>
              <ArrowUpRight size={13} />
            </button>
          )}
          <button type="button" className="btn-primary" onClick={close}>
            {t('action.close')}
          </button>
        </footer>
      </div>
    </div>
  );
}
