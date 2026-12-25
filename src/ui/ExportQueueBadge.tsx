import { ArrowUpFromLine } from 'lucide-react';
import { useEditorStore } from '../state/editorStore';
import { useExportQueueStore } from '../state/exportQueueStore';
import { useT } from '../i18n';
import type { TranslationKey } from '../i18n';

const PHASE_KEYS: Record<string, TranslationKey> = {
  preparing: 'export.preparing',
  rendering: 'export.rendering',
  encoding: 'export.encoding',
  saving: 'export.saving',
  done: 'export.done',
  cancelled: 'export.cancelled',
};

/** Плавающий индикатор очереди экспорта, когда панель экспорта закрыта. */
export function ExportQueueBadge() {
  const { t } = useT();
  const exportOpen = useEditorStore((s) => s.exportOpen);
  const jobs = useExportQueueStore((s) => s.jobs);
  const running = jobs.find((j) => j.status === 'running');
  const queued = jobs.filter((j) => j.status === 'queued').length;
  if (exportOpen || (!running && queued === 0)) return null;

  const pct = Math.max(0, Math.min(100, Math.round((running?.progress?.ratio ?? 0) * 100)));
  const phase = running
    ? t(PHASE_KEYS[running.progress?.phase ?? 'preparing'] ?? 'export.preparing')
    : '';
  const title = running ? running.spec.displayName : t('export.queue');
  const sub = running
    ? `${phase} · ${pct}%${queued > 0 ? ` · +${queued}` : ''}`
    : `${queued} · ${t('export.queueQueued')}`;

  return (
    <button
      type="button"
      className="export-queue-badge"
      onClick={() => useEditorStore.getState().setExportOpen(true)}
      title={t('export.queue')}
    >
      <span className="export-queue-badge-icon">
        {running ? <span className="export-queue-spinner" /> : <ArrowUpFromLine size={15} />}
      </span>
      <span className="export-queue-badge-text">
        <strong>{title}</strong>
        <small>{sub}</small>
      </span>
      {running && (
        <span className="export-queue-badge-bar" style={{ width: `${Math.max(4, pct)}%` }} />
      )}
    </button>
  );
}
