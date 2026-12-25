import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Aperture,
  ArrowUpFromLine,
  Check,
  CircleAlert,
  Clock3,
  Film,
  Image as ImageIcon,
  Info,
  X,
} from 'lucide-react';
import type { ExportPhase, ExportProgress, ExportResult } from '../domain/types';
import { useEditorStore } from '../state/editorStore';
import { useAnalyticsStore } from '../state/analyticsStore';
import { useT } from '../i18n';
import type { TranslationKey } from '../i18n';
import { ExportCancelledError, exportStill, exportVideo, isTauriRuntime } from '../export';
import { exportLive } from '../export/live';
import type { LiveVariant } from '../export/live';
import { trackEvent } from '../lib/analytics';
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

  const [status, setStatus] = useState<'idle' | 'working' | 'done' | 'error' | 'cancelled'>('idle');
  const [progress, setProgress] = useState<ExportProgress | null>(null);
  const [result, setResult] = useState<ExportResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const working = status === 'working';

  const close = () => {
    if (working) return;
    setExportOpen(false);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !working) setExportOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
    };
  }, [working, setExportOpen]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const resetResult = () => {
    if (working) return;
    setStatus('idle');
    setProgress(null);
    setResult(null);
    setError(null);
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

  const runStill = async () => {
    if (working) return;
    setStatus('working');
    setError(null);
    setResult(null);
    setProgress({ phase: 'preparing', ratio: 0, message: '' });
    try {
      const res = await exportStill(
        project,
        mode === 'motion' ? playhead : 0,
        {
          format: stillFormat,
          width: stillWidth,
          quality: stillQuality,
          dpi,
          fileName: fileName.trim() || defaultName,
        },
        (p) => setProgress(p),
      );
      trackEvent('export_success', { format: stillFormat, width: stillWidth, height: sDims.height });
      useAnalyticsStore.getState().noteExportDone();
      setResult(res);
      setStatus('done');
      setProgress({ phase: 'done', ratio: 1 });
    } catch (err) {
      if (err instanceof ExportCancelledError) {
        setStatus('cancelled');
        setProgress({ phase: 'cancelled', ratio: 0 });
      } else {
        setStatus('error');
        setError(errorMessage(err));
      }
    }
  };

  const runVideo = async () => {
    if (working) return;
    setStatus('working');
    setError(null);
    setResult(null);
    setProgress({ phase: 'preparing', ratio: 0 });
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    try {
      const res = await exportVideo(
        project,
        {
          format: videoFormat,
          width: videoWidth,
          fps,
          quality: videoQuality,
          fileName: fileName.trim() || defaultName,
        },
        (p) => setProgress(p),
        ctrl.signal,
      );
      trackEvent('export_success', { format: videoFormat, width: vDims.width, height: vDims.height });
      useAnalyticsStore.getState().noteExportDone();
      setResult(res);
      setStatus('done');
      setProgress({ phase: 'done', ratio: 1 });
    } catch (err) {
      if (err instanceof ExportCancelledError || ctrl.signal.aborted) {
        setStatus('cancelled');
        setProgress({ phase: 'cancelled', ratio: 0 });
      } else {
        setStatus('error');
        setError(errorMessage(err));
      }
    } finally {
      abortRef.current = null;
    }
  };

  const runLive = async () => {
    if (working) return;
    setStatus('working');
    setError(null);
    setResult(null);
    setProgress({ phase: 'preparing', ratio: 0 });
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    try {
      const res = await exportLive(
        project,
        {
          variant: liveVariant,
          width: liveWidth,
          fps: liveFps,
          quality: liveQuality,
          fileName: fileName.trim() || defaultName,
        },
        (p) => setProgress(p),
        ctrl.signal,
      );
      trackEvent('export_success', { format: 'live', width: liveDims.width, height: liveDims.height });
      useAnalyticsStore.getState().noteExportDone();
      setResult(res);
      setStatus('done');
      setProgress({ phase: 'done', ratio: 1 });
    } catch (err) {
      if (err instanceof ExportCancelledError || ctrl.signal.aborted) {
        setStatus('cancelled');
        setProgress({ phase: 'cancelled', ratio: 0 });
      } else {
        setStatus('error');
        setError(errorMessage(err));
      }
    } finally {
      abortRef.current = null;
    }
  };

  const cancelExport = () => {
    abortRef.current?.abort();
  };

  const onExport = () => {
    if (effectiveTab === 'video') void runVideo();
    else if (effectiveTab === 'live') void runLive();
    else void runStill();
  };

  const videoDisabledInBrowser = !tauri && videoFormat !== 'webm';
  const liveDisabledInBrowser = !tauri;
  const canExport =
    !working &&
    !(effectiveTab === 'video' && videoDisabledInBrowser) &&
    !(effectiveTab === 'live' && liveDisabledInBrowser);

  const switchTab = (next: ExportTab) => {
    if (working || next === tab) return;
    setTab(next);
    resetResult();
  };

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
            disabled={working}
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
                      disabled={working}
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
                      disabled={working}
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
                        disabled={working}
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
                    disabled={working || videoFormat === 'gif'}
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
                      disabled={working}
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
                      disabled={working}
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
                        disabled={working}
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
                    disabled={working}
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
                      disabled={working}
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
                      disabled={working}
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
                        disabled={working}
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
                    disabled={working}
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
                disabled={working}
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

        <footer className="export-foot">
          {(status === 'working' || status === 'done' || status === 'error' || status === 'cancelled') && (
            <div className={`export-status is-${status}`}>
              {status === 'working' && (
                <>
                  <div className="export-progress-head">
                    <span>{phaseText(progress)}</span>
                    <span className="export-progress-num">
                      {progress?.phase === 'rendering' && progress.frame != null
                        ? `${progress.frame} / ${progress.totalFrames ?? totalFrames}`
                        : `${Math.round((progress?.ratio ?? 0) * 100)}%`}
                    </span>
                  </div>
                  <div className="export-progress-track">
                    <div
                      className="export-progress-fill"
                      style={{ width: `${Math.max(3, Math.min(100, (progress?.ratio ?? 0) * 100))}%` }}
                    />
                  </div>
                  <p className="export-note">{t('export.exportingNote')}</p>
                </>
              )}
              {status === 'done' && (
                <div className="export-result-line">
                  <span className="export-result-icon is-ok">
                    <Check size={15} />
                  </span>
                  <div>
                    <strong>{t('export.done')}</strong>
                    <p>
                      {result?.path
                        ? t('export.savedTo', { path: result.path })
                        : t('export.savedDownloads')}
                    </p>
                  </div>
                </div>
              )}
              {status === 'error' && (
                <div className="export-result-line">
                  <span className="export-result-icon is-error">
                    <CircleAlert size={15} />
                  </span>
                  <div>
                    <strong>{t('export.error')}</strong>
                    <p>{error}</p>
                  </div>
                </div>
              )}
              {status === 'cancelled' && (
                <div className="export-result-line">
                  <span className="export-result-icon">
                    <X size={15} />
                  </span>
                  <div>
                    <strong>{t('export.cancelled')}</strong>
                  </div>
                </div>
              )}
            </div>
          )}

          <div className="export-actions">
            {working && (effectiveTab === 'video' || effectiveTab === 'live') && (
              <button type="button" className="btn-soft btn-danger-soft" onClick={cancelExport}>
                {t('export.cancel')}
              </button>
            )}
            <button
              type="button"
              className="btn-primary export-submit"
              disabled={!canExport}
              onClick={onExport}
            >
              <ArrowUpFromLine size={15} />
              <span>{working ? phaseText(progress) : t('export.export')}</span>
            </button>
          </div>
        </footer>
      </aside>
    </div>
  );
}
