import { useEffect, useMemo, useState } from 'react';
import {
  Aperture,
  ArrowUpFromLine,
  Check,
  CircleAlert,
  Clock3,
  Film,
  Image as ImageIcon,
  Info,
  LoaderCircle,
  X,
} from 'lucide-react';
import type { ExportPhase, ExportProgress } from '../domain/types';
import { useEditorStore } from '../state/editorStore';
import {
  cancelExportJob,
  clearFinishedExports,
  enqueueExport,
  removeExportJob,
  useExportQueueStore,
  type ExportJob,
} from '../state/exportQueueStore';
import { useT } from '../i18n';
import type { TranslationKey } from '../i18n';
import { isTauriRuntime } from '../export';
import type { LiveVariant } from '../export/live';
import { cleanNumber } from '../lib/geometry';

type StillFormat = 'png' | 'jpeg' | 'pdf';
type VideoFormat = 'mp4' | 'webm' | 'gif';
type ExportTab = 'video' | 'live' | 'frame';

const STILL_WIDTHS = [
  { value: 1024, label: '1K' },
  { value: 2048, label: '2K' },
  { value: 4096, label: '4K' },
];
const VIDEO_WIDTHS = [
  { value: 1920, label: '1080p' },
  { value: 2560, label: '2K' },
  { value: 3840, label: '4K' },
];
const FPS_OPTIONS = [24, 30, 60];

function evenVideoDims(width: number, aspect: number) {
  const w = Math.max(2, Math.round(width / 2) * 2);
  const h = Math.max(2, Math.round(w / Math.max(0.01, aspect) / 2) * 2);
  return { width: w, height: h };
}

function stillDims(width: number, aspect: number) {
  return { width: Math.round(width), height: Math.max(1, Math.round(width / Math.max(0.01, aspect))) };
}

function extFor(format: StillFormat | VideoFormat): string {
  if (format === 'jpeg') return 'jpg';
  return format;
}

function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

export function ExportDrawer() {
  const open = useEditorStore((s) => s.exportOpen);
  if (!open) return null;
  return <ExportDrawerInner />;
}

function ExportDrawerInner() {
  const { t } = useT();
  const project = useEditorStore((s) => s.project);
  const mode = useEditorStore((s) => s.mode);
  const playhead = useEditorStore((s) => s.playhead);
  const setExportOpen = useEditorStore((s) => s.setExportOpen);

  const tauri = useMemo(() => isTauriRuntime(), []);
  const jobs = useExportQueueStore((s) => s.jobs);
  const [tab, setTab] = useState<ExportTab>(mode === 'motion' ? 'video' : 'frame');

  const [stillFormat, setStillFormat] = useState<StillFormat>('png');
  const [stillWidth, setStillWidth] = useState(2048);
  const [stillQuality, setStillQuality] = useState(0.92);
  const [dpi, setDpi] = useState(300);

  const [videoFormat, setVideoFormat] = useState<VideoFormat>('mp4');
  const [videoWidth, setVideoWidth] = useState(2560);
  const [fps, setFps] = useState(30);
  const [videoQuality, setVideoQuality] = useState(0.85);

  const [liveVariant, setLiveVariant] = useState<LiveVariant>('android');
  const [liveWidth, setLiveWidth] = useState(1920);
  const [liveFps, setLiveFps] = useState(30);
  const [liveQuality, setLiveQuality] = useState(0.85);

  const defaultName = (project.name.trim() || t('app.name')).trim();
  const [fileName, setFileName] = useState(defaultName);

  const close = () => setExportOpen(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setExportOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
    };
  }, [setExportOpen]);

  const resetResult = () => {
    /* настройки можно менять, пока очередь рендерит предыдущие задания */
  };

  const aspect = project.frameAspect > 0 ? project.frameAspect : 1;
  const sDims = stillDims(stillWidth, aspect);
  const vDims = evenVideoDims(videoWidth, aspect);
  const totalFrames = Math.max(1, Math.round(project.duration * fps));
  const liveDims = evenVideoDims(liveWidth, aspect);
  const liveDuration = Math.min(Math.max(0.2, project.duration), 3);
  const liveFrames = Math.max(1, Math.round(liveDuration * liveFps));

  const effectiveTab: ExportTab = mode === 'motion' ? tab : 'frame';
  const ext =
    effectiveTab === 'video'
      ? extFor(videoFormat)
      : effectiveTab === 'live'
        ? liveVariant === 'apple'
          ? 'jpg + .mov'
          : 'jpg'
        : extFor(stillFormat);

  const phaseText = (p: ExportProgress | null): string => {
    if (!p) return t('export.preparing');
    const map: Record<ExportPhase, TranslationKey> = {
      preparing: 'export.preparing',
      rendering: 'export.rendering',
      encoding: 'export.encoding',
      saving: 'export.saving',
      done: 'export.done',
      cancelled: 'export.cancelled',
    };
    return t(map[p.phase]);
  };

  const pickSavePath = async (opts: {
    title: string;
    name: string;
    exts: string[];
    defaultPath: string;
  }): Promise<string | null> => {
    if (!tauri) return null;
    try {
      const { save } = await import('@tauri-apps/plugin-dialog');
      const chosen = await save({
        title: opts.title,
        defaultPath: opts.defaultPath,
        filters: [{ name: opts.name, extensions: opts.exts }],
      });
      if (!chosen || typeof chosen !== 'string' || !chosen.trim()) return null;
      return chosen.trim();
    } catch {
      return null;
    }
  };

  const ensureExt = (path: string, ext: string): string => {
    const lower = path.toLowerCase();
    const allowed = ext === 'jpg' || ext === 'jpeg' ? ['jpg', 'jpeg'] : [ext];
    return allowed.some((e) => lower.endsWith(`.${e}`)) ? path : `${path}.${ext}`;
  };

  const pathName = (path: string): string => path.replace(/^.*[\\/]/, '') || path;

  const onExport = async () => {
    if (effectiveTab === 'video' && videoDisabledInBrowser) return;
    if (effectiveTab === 'live' && liveDisabledInBrowser) return;
    const base = fileName.trim() || defaultName;

    if (effectiveTab === 'video') {
      const ext = videoFormat;
      let savePath: string | undefined;
      if (tauri) {
        const chosen = await pickSavePath({
          title:
            videoFormat === 'mp4'
              ? 'Экспорт видео MP4'
              : videoFormat === 'webm'
                ? 'Экспорт видео WebM'
                : 'Экспорт анимации GIF',
          name: videoFormat === 'mp4' ? 'Видео MP4' : videoFormat === 'webm' ? 'Видео WebM' : 'Анимация GIF',
          exts: [ext],
          defaultPath: `${base}.${ext}`,
        });
        if (!chosen) return;
        savePath = ensureExt(chosen, ext);
      }
      enqueueExport({
        kind: 'video',
        label: `${videoFormat.toUpperCase()} · ${vDims.width}×${vDims.height} · ${fps} fps · ${Math.round(videoQuality * 100)}%`,
        displayName: savePath ? pathName(savePath) : `${base}.${ext}`,
        project,
        options: {
          format: videoFormat,
          width: videoWidth,
          fps,
          quality: videoQuality,
          fileName: base,
          savePath,
        },
        analytics: { format: videoFormat, width: vDims.width, height: vDims.height },
      });
      return;
    }

    if (effectiveTab === 'live') {
      let savePath: string | undefined;
      if (tauri) {
        const chosen = await pickSavePath({
          title: 'Экспорт Live Photo',
          name: 'JPEG',
          exts: ['jpg', 'jpeg'],
          defaultPath: `${base}.jpg`,
        });
        if (!chosen) return;
        savePath = ensureExt(chosen, 'jpg');
      }
      enqueueExport({
        kind: 'live',
        label: `${liveVariant === 'android' ? 'Motion Photo' : 'Live Photo'} · ${liveDims.width}×${liveDims.height} · ${liveFps} fps`,
        displayName: savePath
          ? liveVariant === 'apple'
            ? `${pathName(savePath)} + .mov`
            : pathName(savePath)
          : `${base}.jpg`,
        project,
        options: {
          variant: liveVariant,
          width: liveWidth,
          fps: liveFps,
          quality: liveQuality,
          fileName: base,
          savePath,
        },
        analytics: { format: 'live', width: liveDims.width, height: liveDims.height },
      });
      return;
    }

    const ext = extFor(stillFormat);
    let savePath: string | undefined;
    if (tauri) {
      const chosen = await pickSavePath({
        title: 'Сохранить изображение',
        name: stillFormat === 'png' ? 'PNG' : stillFormat === 'jpeg' ? 'JPEG' : 'PDF',
        exts: stillFormat === 'jpeg' ? ['jpg', 'jpeg'] : [ext],
        defaultPath: `${base}.${ext}`,
      });
      if (!chosen) return;
      savePath = ensureExt(chosen, ext);
    }
    enqueueExport({
      kind: 'still',
      label: `${stillFormat === 'jpeg' ? 'JPG' : stillFormat.toUpperCase()} · ${sDims.width}×${sDims.height}${
        stillFormat !== 'png' ? ` · ${Math.round(stillQuality * 100)}%` : ''
      }`,
      displayName: savePath ? pathName(savePath) : `${base}.${ext}`,
      time: mode === 'motion' ? playhead : 0,
      project,
      options: {
        format: stillFormat,
        width: stillWidth,
        quality: stillQuality,
        dpi,
        fileName: base,
        savePath,
      },
      analytics: { format: stillFormat, width: sDims.width, height: sDims.height },
    });
  };

  const videoDisabledInBrowser = !tauri && videoFormat !== 'webm';
  const liveDisabledInBrowser = !tauri;
  const hasActive = jobs.some((j) => j.status === 'queued' || j.status === 'running');
  const canExport =
    !(effectiveTab === 'video' && videoDisabledInBrowser) &&
    !(effectiveTab === 'live' && liveDisabledInBrowser);

  const switchTab = (next: ExportTab) => {
    if (next === tab) return;
    setTab(next);
    resetResult();
  };

  const jobStatusText = (job: ExportJob): string => {
    if (job.status === 'queued') return t('export.queueQueued');
    if (job.status === 'running') return phaseText(job.progress);
    if (job.status === 'done') return t('export.done');
    if (job.status === 'cancelled') return t('export.cancelled');
    return errorMessage(job.error ?? t('export.error'));
  };
  const finishedCount = jobs.filter(
    (j) => j.status === 'done' || j.status === 'error' || j.status === 'cancelled',
  ).length;

  return (
    <div
      className="drawer-backdrop"
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <aside className="export-drawer" role="dialog" aria-modal="true" aria-label={t('export.title')}>
        <header className="export-head">
          <div>
            <h2>{t('export.title')}</h2>
            <p className="export-sub">
              {effectiveTab === 'video'
                ? t('export.tab.video')
                : effectiveTab === 'live'
                  ? t('export.tab.live')
                  : mode === 'motion'
                    ? `${t('export.frameNote')} · ${t('timeline.sec')} ${cleanNumber(playhead, 1)}`
                    : t('export.stillNote')}
            </p>
          </div>
          <button
            type="button"
            className="icon-btn"
            onClick={close}
            aria-label={t('action.close')}
          >
            <X size={18} />
          </button>
        </header>

        {mode === 'motion' && (
          <div className="export-tabs" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={effectiveTab === 'video'}
              className={effectiveTab === 'video' ? 'is-active' : ''}
              onClick={() => switchTab('video')}
            >
              <Film size={15} />
              {t('export.tab.video')}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={effectiveTab === 'live'}
              className={effectiveTab === 'live' ? 'is-active' : ''}
              onClick={() => switchTab('live')}
            >
              <Aperture size={15} />
              {t('export.tab.live')}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={effectiveTab === 'frame'}
              className={effectiveTab === 'frame' ? 'is-active' : ''}
              onClick={() => switchTab('frame')}
            >
              <ImageIcon size={15} />
              {t('export.tab.frame')}
            </button>
          </div>
        )}

        <div className="export-body">
          {effectiveTab === 'video' ? (
            <>
              <div className="export-field">
                <div className="field-label">{t('export.format')}</div>
                <div className="format-cards three">
                  {(['mp4', 'webm', 'gif'] as VideoFormat[]).map((f) => (
                    <button
                      key={f}
                      type="button"
                      className={`format-card${videoFormat === f ? ' is-active' : ''}`}
                      onClick={() => {
                        setVideoFormat(f);
                        resetResult();
                      }}
                    >
                      <strong>{f.toUpperCase()}</strong>
                      <small>
                        {t((f === 'mp4'
                          ? 'export.mp4Note'
                          : f === 'webm'
                            ? 'export.webmNote'
                            : 'export.gifNote') as TranslationKey)}
                      </small>
                    </button>
                  ))}
                </div>
                {!tauri && videoFormat !== 'webm' && (
                  <div className="export-inline-note">
                    <Info size={13} />
                    <span>{t('export.videoInAppOnly')}</span>
                  </div>
                )}
              </div>

              <div className="export-field">
                <div className="field-label-row">
                  <span className="field-label">{t('export.resolution')}</span>
                  <span className="field-value">
                    {t('export.dimensions', { w: vDims.width, h: vDims.height })}
                  </span>
                </div>
                <div className="segmented">
                  {VIDEO_WIDTHS.map((r) => (
                    <button
                      key={r.value}
                      type="button"
                      className={videoWidth === r.value ? 'is-active' : ''}
                      onClick={() => {
                        setVideoWidth(r.value);
                        resetResult();
                      }}
                    >
                      {r.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="export-grid-two">
                <div className="export-field">
                  <div className="field-label">{t('export.fps')}</div>
                  <div className="segmented compact">
                    {FPS_OPTIONS.map((v) => (
                      <button
                        key={v}
                        type="button"
                        className={fps === v ? 'is-active' : ''}
                        onClick={() => {
                          setFps(v);
                          resetResult();
                        }}
                      >
                        {v}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="export-field">
                  <div className="field-label-row">
                    <span className="field-label">{t('export.quality')}</span>
                    <span className="field-value">{Math.round(videoQuality * 100)}%</span>
                  </div>
                  <input
                    type="range"
                    min={0.4}
                    max={1}
                    step={0.01}
                    value={videoQuality}
                    onChange={(e) => {
                      setVideoQuality(Number(e.target.value));
                      resetResult();
                    }}
                  />
                </div>
              </div>

              <div className="export-summary-row">
                <span className="export-chip">
                  <Clock3 size={13} />
                  {t('export.summary', { frames: totalFrames, duration: cleanNumber(project.duration, 1) })}
                </span>
                <span className="export-chip">{t('export.silent')}</span>
              </div>
            </>
          ) : effectiveTab === 'live' ? (
            <>
              {!tauri && (
                <div className="export-inline-note">
                  <Info size={13} />
                  <span>{t('export.liveInAppOnly')}</span>
                </div>
              )}
              <div className="export-field">
                <div className="field-label">{t('export.format')}</div>
                <div className="format-cards two">
                  {(['android', 'apple'] as LiveVariant[]).map((v) => (
                    <button
                      key={v}
                      type="button"
                      className={`format-card${liveVariant === v ? ' is-active' : ''}`}
                      onClick={() => {
                        setLiveVariant(v);
                        resetResult();
                      }}
                    >
                      <strong>{t(v === 'android' ? 'export.liveAndroidTitle' : 'export.liveAppleTitle')}</strong>
                      <small>{t(v === 'android' ? 'export.liveAndroidNote' : 'export.liveAppleNote')}</small>
                    </button>
                  ))}
                </div>
                <p className="export-detail-note">
                  {t(liveVariant === 'android' ? 'export.liveAndroidDetail' : 'export.liveAppleDetail')}
                </p>
              </div>

              <div className="export-field">
                <div className="field-label-row">
                  <span className="field-label">{t('export.resolution')}</span>
                  <span className="field-value">
                    {t('export.dimensions', { w: liveDims.width, h: liveDims.height })}
                  </span>
                </div>
                <div className="segmented">
                  {VIDEO_WIDTHS.map((r) => (
                    <button
                      key={r.value}
                      type="button"
                      className={liveWidth === r.value ? 'is-active' : ''}
                      onClick={() => {
                        setLiveWidth(r.value);
                        resetResult();
                      }}
                    >
                      {r.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="export-grid-two">
                <div className="export-field">
                  <div className="field-label">{t('export.fps')}</div>
                  <div className="segmented compact">
                    {[24, 30].map((v) => (
                      <button
                        key={v}
                        type="button"
                        className={liveFps === v ? 'is-active' : ''}
                        onClick={() => {
                          setLiveFps(v);
                          resetResult();
                        }}
                      >
                        {v}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="export-field">
                  <div className="field-label-row">
                    <span className="field-label">{t('export.quality')}</span>
                    <span className="field-value">{Math.round(liveQuality * 100)}%</span>
                  </div>
                  <input
                    type="range"
                    min={0.5}
                    max={1}
                    step={0.01}
                    value={liveQuality}
                    onChange={(e) => {
                      setLiveQuality(Number(e.target.value));
                      resetResult();
                    }}
                  />
                </div>
              </div>

              <div className="export-summary-row">
                <span className="export-chip">
                  <Clock3 size={13} />
                  {t('export.summary', { frames: liveFrames, duration: cleanNumber(liveDuration, 1) })}
                </span>
                <span className="export-chip">{t('export.liveMax')}</span>
              </div>
            </>
          ) : (
            <>
              <div className="export-field">
                <div className="field-label">{t('export.format')}</div>
                <div className="format-cards three">
                  {(['png', 'jpeg', 'pdf'] as StillFormat[]).map((f) => (
                    <button
                      key={f}
                      type="button"
                      className={`format-card${stillFormat === f ? ' is-active' : ''}`}
                      onClick={() => {
                        setStillFormat(f);
                        resetResult();
                      }}
                    >
                      <strong>{f === 'jpeg' ? 'JPG' : f.toUpperCase()}</strong>
                      <small>
                        {t((f === 'png'
                          ? 'export.pngNote'
                          : f === 'jpeg'
                            ? 'export.jpegNote'
                            : 'export.pdfNote') as TranslationKey)}
                      </small>
                    </button>
                  ))}
                </div>
              </div>

              <div className="export-field">
                <div className="field-label-row">
                  <span className="field-label">{t('export.resolution')}</span>
                  <span className="field-value">
                    {t('export.dimensions', { w: sDims.width, h: sDims.height })}
                  </span>
                </div>
                <div className="segmented">
                  {STILL_WIDTHS.map((r) => (
                    <button
                      key={r.value}
                      type="button"
                      className={stillWidth === r.value ? 'is-active' : ''}
                      onClick={() => {
                        setStillWidth(r.value);
                        resetResult();
                      }}
                    >
                      {r.label}
                    </button>
                  ))}
                </div>
              </div>

              {stillFormat === 'pdf' && (
                <div className="export-field">
                  <div className="field-label">{t('export.dpi')}</div>
                  <div className="segmented">
                    {[150, 300, 600].map((v) => (
                      <button
                        key={v}
                        type="button"
                        className={dpi === v ? 'is-active' : ''}
                        onClick={() => {
                          setDpi(v);
                          resetResult();
                        }}
                      >
                        {v} DPI
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {stillFormat !== 'png' && (
                <div className="export-field">
                  <div className="field-label-row">
                    <span className="field-label">{t('export.quality')}</span>
                    <span className="field-value">{Math.round(stillQuality * 100)}%</span>
                  </div>
                  <input
                    type="range"
                    min={0.5}
                    max={1}
                    step={0.01}
                    value={stillQuality}
                    onChange={(e) => {
                      setStillQuality(Number(e.target.value));
                      resetResult();
                    }}
                  />
                </div>
              )}
            </>
          )}

          <div className="export-field">
            <label className="field-label" htmlFor="export-filename">
              {t('export.fileName')}
            </label>
            <div className="filename-input-wrap">
              <input
                id="export-filename"
                type="text"
                value={fileName}
                spellCheck={false}
                maxLength={80}
                onChange={(e) => {
                  setFileName(e.target.value);
                  resetResult();
                }}
              />
              <span className="filename-ext">.{ext}</span>
            </div>
          </div>
        </div>

        {jobs.length > 0 && (
          <div className="export-queue" role="region" aria-label={t('export.queue')}>
            <div className="export-queue-head">
              <div className="export-queue-title">
                <span>{t('export.queue')}</span>
                {hasActive && <span className="export-queue-count">{jobs.filter((j) => j.status === 'queued' || j.status === 'running').length}</span>}
              </div>
              {finishedCount > 0 && (
                <button type="button" className="link-btn" onClick={clearFinishedExports}>
                  {t('export.queueClear')}
                </button>
              )}
            </div>
            <div className="export-queue-list">
              {jobs.map((job) => {
                const isRunning = job.status === 'running';
                const isActiveJob = isRunning || job.status === 'queued';
                const pct = Math.max(0, Math.min(100, Math.round((job.progress?.ratio ?? 0) * 100)));
                return (
                  <div key={job.id} className={`export-queue-item is-${job.status}`}>
                    <span className="export-queue-icon">
                      {isRunning ? (
                        <LoaderCircle size={15} />
                      ) : job.status === 'done' ? (
                        <Check size={15} />
                      ) : job.status === 'error' ? (
                        <CircleAlert size={15} />
                      ) : job.status === 'cancelled' ? (
                        <X size={15} />
                      ) : (
                        <Clock3 size={15} />
                      )}
                    </span>
                    <div className="export-queue-main">
                      <div className="export-queue-line">
                        <strong>{job.spec.displayName}</strong>
                        <span className={`export-queue-state is-${job.status}`}>
                          {jobStatusText(job)}
                          {isRunning && job.progress?.phase === 'rendering' && job.progress.frame != null
                            ? ` · ${job.progress.frame}/${job.progress.totalFrames ?? '?'}`
                            : isRunning
                              ? ` · ${pct}%`
                              : ''}
                        </span>
                      </div>
                      <div className="export-queue-sub">{job.spec.label}</div>
                      {isRunning && (
                        <div className="export-progress-track export-queue-track">
                          <div
                            className="export-progress-fill"
                            style={{ width: `${Math.max(3, pct)}%` }}
                          />
                        </div>
                      )}
                      {job.status === 'done' && job.result?.path && (
                        <div className="export-queue-path" title={job.result.path}>
                          {t('export.savedTo', { path: job.result.path })}
                        </div>
                      )}
                      {job.status === 'error' && job.error && (
                        <div className="export-queue-error">{job.error}</div>
                      )}
                    </div>
                    <button
                      type="button"
                      className="export-queue-action"
                      title={isActiveJob ? t('export.cancel') : t('export.queueRemove')}
                      aria-label={isActiveJob ? t('export.cancel') : t('export.queueRemove')}
                      onClick={() =>
                        isActiveJob ? cancelExportJob(job.id) : removeExportJob(job.id)
                      }
                    >
                      <X size={14} />
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        <footer className="export-foot">
          <div className="export-actions">
            <button
              type="button"
              className="btn-primary export-submit"
              disabled={!canExport}
              onClick={() => void onExport()}
            >
              <ArrowUpFromLine size={15} />
              <span>{hasActive ? t('export.addQueue') : t('export.export')}</span>
            </button>
          </div>
        </footer>
      </aside>
    </div>
  );
}
