import { create } from 'zustand';
import type {
  ExportProgress,
  ExportResult,
  ExportStillOptions,
  ExportVideoOptions,
  Project,
} from '../domain/types';
import { exportStill, exportVideo, ExportCancelledError } from '../export';
import { exportLive, type ExportLiveOptions } from '../export/live';
import { useAnalyticsStore } from './analyticsStore';
import { useEditorStore } from './editorStore';
import { trackEvent } from '../lib/analytics';
import { translateNow } from '../i18n';

export type ExportJobSpec =
  | {
      kind: 'still';
      /** Короткое описание настроек для списка очереди. */
      label: string;
      displayName: string;
      time: number;
      project: Project;
      options: ExportStillOptions;
      analytics?: Record<string, string | number>;
    }
  | {
      kind: 'video';
      label: string;
      displayName: string;
      project: Project;
      options: ExportVideoOptions;
      analytics?: Record<string, string | number>;
    }
  | {
      kind: 'live';
      label: string;
      displayName: string;
      project: Project;
      options: ExportLiveOptions;
      analytics?: Record<string, string | number>;
    };

export type ExportJobStatus = 'queued' | 'running' | 'done' | 'error' | 'cancelled';

export interface ExportJob {
  id: string;
  spec: ExportJobSpec;
  status: ExportJobStatus;
  progress: ExportProgress | null;
  result: ExportResult | null;
  error: string | null;
  createdAt: number;
}

interface ExportQueueState {
  jobs: ExportJob[];
  runningId: string | null;
}

export const useExportQueueStore = create<ExportQueueState>(() => ({
  jobs: [],
  runningId: null,
}));

const controllers = new Map<string, AbortController>();
let pumping = false;

function makeJobId(): string {
  return `exp_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function patchJob(id: string, patch: Partial<ExportJob>): void {
  useExportQueueStore.setState((s) => ({
    jobs: s.jobs.map((j) => (j.id === id ? { ...j, ...patch } : j)),
  }));
}

async function pumpQueue(): Promise<void> {
  if (pumping) return;
  pumping = true;
  try {
    for (;;) {
      const state = useExportQueueStore.getState();
      if (state.runningId) break;
      const next = state.jobs.find((j) => j.status === 'queued');
      if (!next) break;

      const ctrl = new AbortController();
      controllers.set(next.id, ctrl);
      useExportQueueStore.setState((s) => ({ runningId: next.id }));
      patchJob(next.id, {
        status: 'running',
        progress: { phase: 'preparing', ratio: 0 },
        result: null,
        error: null,
      });
      const report = (p: ExportProgress) => patchJob(next.id, { progress: p });

      try {
        let result: ExportResult;
        if (next.spec.kind === 'still') {
          result = await exportStill(
            next.spec.project,
            next.spec.time,
            next.spec.options,
            report,
            ctrl.signal,
          );
        } else if (next.spec.kind === 'video') {
          result = await exportVideo(next.spec.project, next.spec.options, report, ctrl.signal);
        } else {
          result = await exportLive(next.spec.project, next.spec.options, report, ctrl.signal);
        }
        patchJob(next.id, {
          status: 'done',
          result,
          progress: { phase: 'done', ratio: 1 },
        });
        useEditorStore.getState().showToast(
          translateNow('export.toastDone', { name: result.fileName || next.spec.displayName }),
          'success',
        );
        trackEvent('export_success', next.spec.analytics ?? {});
        useAnalyticsStore.getState().noteExportDone();
      } catch (err) {
        if (err instanceof ExportCancelledError || ctrl.signal.aborted) {
          patchJob(next.id, {
            status: 'cancelled',
            progress: { phase: 'cancelled', ratio: 0 },
          });
        } else {
          const message = err instanceof Error ? err.message : String(err);
          patchJob(next.id, {
            status: 'error',
            error: message,
          });
          useEditorStore.getState().showToast(
            translateNow('export.toastFailed', {
              name: next.spec.displayName,
              error: message.length > 160 ? `${message.slice(0, 157)}…` : message,
            }),
            'error',
          );
        }
      } finally {
        controllers.delete(next.id);
        useExportQueueStore.setState({ runningId: null });
      }
    }
  } finally {
    pumping = false;
  }
}

/** Добавляет задание в очередь; если рендер свободен — сразу запускает его. */
export function enqueueExport(spec: ExportJobSpec): string {
  const id = makeJobId();
  const job: ExportJob = {
    id,
    spec,
    status: 'queued',
    progress: null,
    result: null,
    error: null,
    createdAt: Date.now(),
  };
  useExportQueueStore.setState((s) => ({ jobs: [...s.jobs, job] }));
  void pumpQueue();
  return id;
}

/** Отменяет задание: из очереди — сразу, активное — через AbortController. */
export function cancelExportJob(id: string): void {
  const job = useExportQueueStore.getState().jobs.find((j) => j.id === id);
  if (!job) return;
  if (job.status === 'queued') {
    patchJob(id, { status: 'cancelled', progress: { phase: 'cancelled', ratio: 0 } });
  } else if (job.status === 'running') {
    controllers.get(id)?.abort();
  }
}

/** Убирает завершённое/отменённое задание из списка (активное не трогаем). */
export function removeExportJob(id: string): void {
  useExportQueueStore.setState((s) => {
    const job = s.jobs.find((j) => j.id === id);
    if (!job || job.status === 'running') return s;
    return { jobs: s.jobs.filter((j) => j.id !== id) };
  });
}

/** Убирает из списка все завершённые задания (готовые, с ошибкой, отменённые). */
export function clearFinishedExports(): void {
  useExportQueueStore.setState((s) => ({
    jobs: s.jobs.filter((j) => j.status === 'queued' || j.status === 'running'),
  }));
}

// Для тестов/отладки: сброс очереди без запуска.
export function resetExportQueueForTests(): void {
  for (const c of controllers.values()) c.abort();
  controllers.clear();
  useExportQueueStore.setState({ jobs: [], runningId: null });
}
