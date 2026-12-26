import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { LoaderCircle } from 'lucide-react';
import { useT } from '../i18n';
import { useImportStatusStore } from '../state/importStatusStore';

/** Экран загрузки/обработки импортируемых файлов (Live Photo transcoding и т.п.). */
export function ImportOverlay() {
  const { t } = useT();
  const active = useImportStatusStore((s) => s.active);
  const names = useImportStatusStore((s) => s.names);
  const startedAt = useImportStatusStore((s) => s.startedAt);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    if (!active) {
      setVisible(false);
      return;
    }
    // Короткие импорты не мигают оверлеем; долгие (Live Photo/видео) показывают прогресс.
    const timer = window.setTimeout(() => setVisible(true), 140);
    return () => window.clearTimeout(timer);
  }, [active, startedAt]);

  if (!active || !visible) return null;

  const title =
    names.length > 1
      ? `${t('media.importing')} (${names.length})`
      : t('media.importing');
  const label =
    names.length === 0
      ? ''
      : names.length === 1
        ? names[0]
        : `${names.slice(0, 2).join(', ')}${names.length > 2 ? '…' : ''}`;

  return createPortal(
    <div className="import-overlay" role="status" aria-live="polite">
      <div className="import-card">
        <span className="import-spinner">
          <LoaderCircle size={22} />
        </span>
        <div className="import-text">
          <strong>{title}</strong>
          {label && <span title={names.join(', ')}>{label}</span>}
          <small>{t('media.importingHint')}</small>
        </div>
        <div className="import-bar" aria-hidden="true">
          <span />
        </div>
      </div>
    </div>,
    document.body,
  );
}
