import { useEffect, useState } from 'react';
import { Send, Star, X } from 'lucide-react';
import { useT } from '../i18n';
import { APP_VERSION } from '../config';
import { useAnalyticsStore, shouldShowRatingPrompt } from '../state/analyticsStore';
import { useEditorStore } from '../state/editorStore';
import { useContentModals } from '../state/contentStore';
import { sendRating, trackEvent } from '../lib/analytics';

export function RatingPrompt() {
  const { t } = useT();
  const exportOpen = useEditorStore((s) => s.exportOpen);
  const preferencesOpen = useEditorStore((s) => s.preferencesOpen);
  const releaseNotesOpen = useContentModals((s) => s.releaseNotesOpen);
  const privacyOpen = useContentModals((s) => s.privacyOpen);

  const consent = useAnalyticsStore((s) => s.consent);
  const projectsCreated = useAnalyticsStore((s) => s.projectsCreated);
  const exportsDone = useAnalyticsStore((s) => s.exportsDone);
  const sessions = useAnalyticsStore((s) => s.sessions);
  const ratingShownAt = useAnalyticsStore((s) => s.ratingShownAt);
  const ratingSnoozedUntil = useAnalyticsStore((s) => s.ratingSnoozedUntil);
  const ratedAt = useAnalyticsStore((s) => s.ratedAt);

  const [visible, setVisible] = useState(false);
  const [rating, setRating] = useState(0);
  const [hover, setHover] = useState(0);
  const [review, setReview] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const blocked = exportOpen || preferencesOpen || releaseNotesOpen || privacyOpen || consent !== 'granted';

  useEffect(() => {
    if (!visible || consent !== 'granted') return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      useAnalyticsStore.getState().snoozeRating(30);
      trackEvent('rating_dismissed');
      setVisible(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [visible, consent]);

  useEffect(() => {
    if (visible || blocked) return;
    const timer = window.setTimeout(() => {
      const s = useAnalyticsStore.getState();
      if (!shouldShowRatingPrompt(s, Date.now())) return;
      s.noteRatingShown();
      trackEvent('rating_shown');
      setVisible(true);
    }, 3500);
    return () => window.clearTimeout(timer);
  }, [visible, blocked, projectsCreated, exportsDone, sessions, ratingShownAt, ratingSnoozedUntil, ratedAt, consent]);

  if (!visible || consent !== 'granted') return null;

  const dismiss = () => {
    useAnalyticsStore.getState().snoozeRating(30);
    trackEvent('rating_dismissed');
    setVisible(false);
  };

  const submit = async () => {
    if (rating < 1 || sending) return;
    setSending(true);
    setError(null);
    const res = await sendRating({ rating, review });
    setSending(false);
    if (res.ok) {
      useAnalyticsStore.getState().markRated();
      useEditorStore.getState().showToast(t('rating.thanks'), 'success');
      setVisible(false);
    } else if (res.error === 'not_configured') {
      setError(t('rating.notConfigured'));
    } else {
      setError(t('rating.error'));
    }
  };

  const activeStar = hover || rating;

  return (
    <div className="modal-backdrop rating-backdrop">
      <div className="rating-card" role="dialog" aria-modal="true" aria-label={t('rating.title')}>
        <button type="button" className="icon-btn rating-close" aria-label={t('rating.later')} onClick={dismiss}>
          <X size={17} />
        </button>
        <h2>{t('rating.title')}</h2>
        <p className="rating-text">{t('rating.text')}</p>

        <div className="rating-stars" role="radiogroup" aria-label={t('rating.title')} onPointerLeave={() => setHover(0)}>
          {[1, 2, 3, 4, 5].map((n) => (
            <button
              key={n}
              type="button"
              role="radio"
              aria-checked={rating === n}
              aria-label={t('rating.star', { n })}
              className={`rating-star${n <= activeStar ? ' is-on' : ''}`}
              onPointerEnter={() => setHover(n)}
              onFocus={() => setHover(n)}
              onClick={() => setRating(n)}
            >
              <Star size={26} strokeWidth={1.6} fill={n <= activeStar ? 'currentColor' : 'none'} />
            </button>
          ))}
        </div>

        <label className="rating-review-label" htmlFor="rating-review">
          {t('rating.reviewLabel')}
        </label>
        <textarea
          id="rating-review"
          className="rating-review"
          rows={3}
          maxLength={2000}
          placeholder={t('rating.reviewPlaceholder')}
          value={review}
          onChange={(e) => setReview(e.target.value)}
        />

        <p className="rating-disclosure">
          {rating > 0 ? t('rating.disclosure', { rating }) : t('rating.disclosureNoRating')}
        </p>
        <p className="rating-version">v{APP_VERSION}</p>

        {error && <div className="rating-error">{error}</div>}

        <div className="rating-actions">
          <button type="button" className="btn-soft" onClick={dismiss} disabled={sending}>
            {t('rating.later')}
          </button>
          <button
            type="button"
            className="btn-primary"
            onClick={() => void submit()}
            disabled={rating < 1 || sending}
          >
            <Send size={14} />
            <span>{t('rating.submit')}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
