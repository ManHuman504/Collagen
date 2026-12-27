import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Layers,
  Pause,
  Play,
  Plus,
  Repeat2,
  SkipBack,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import type { Easing, CellTransition } from '../domain/types';
import { evaluateScene, findKeyAt } from '../domain';
import type { TranslationKey } from '../i18n';
import { useT } from '../i18n';
import { useEditorStore } from '../state/editorStore';
import { KEY_EPS } from '../state/projectOps';
import { clamp, cleanNumber } from '../lib/geometry';
import { formatDuration } from '../lib/media';

const PAD = 22;
const EASINGS: Easing[] = ['smooth', 'linear', 'sharp', 'spring'];
const TRANSITIONS: CellTransition[] = ['morph', 'split', 'pop'];

type PopoverState =
  | { kind: 'layoutSegment'; keyId: string; x: number }
  | { kind: 'mediaKey'; cellId: string; keyId: string; x: number }
  | null;

function pickTickStep(duration: number): number {
  if (duration <= 4) return 0.5;
  if (duration <= 10) return 1;
  if (duration <= 24) return 2;
  if (duration <= 40) return 5;
  return 10;
}

export function Timeline() {
  const { t } = useT();
  const project = useEditorStore((s) => s.project);
  // Во время воспроизведения обновляем таймлайн с шагом 0.1 с: время в подписи
  // показывается с десятыми, а React не перерисовывает таймлайн на каждом rAF.
  const playhead = useEditorStore((s) => (s.playing ? Math.round(s.playhead * 10) / 10 : s.playhead));
  const playing = useEditorStore((s) => s.playing);
  const loop = useEditorStore((s) => s.loop);
  const selectedCellIds = useEditorStore((s) => s.selectedCellIds);
  const togglePlay = useEditorStore((s) => s.togglePlay);
  const setPlaying = useEditorStore((s) => s.setPlaying);
  const setPlayhead = useEditorStore((s) => s.setPlayhead);
  const setLoop = useEditorStore((s) => s.setLoop);
  const addLayoutKey = useEditorStore((s) => s.addLayoutKey);
  const applyMotionTemplate = useEditorStore((s) => s.applyMotionTemplate);
  const removeLayoutKey = useEditorStore((s) => s.removeLayoutKey);
  const setLayoutKeyMeta = useEditorStore((s) => s.setLayoutKeyMeta);
  const setLayoutKeyTimeLive = useEditorStore((s) => s.setLayoutKeyTimeLive);
  const removeMediaKey = useEditorStore((s) => s.removeMediaKey);
  const setMediaKeyTimeLive = useEditorStore((s) => s.setMediaKeyTimeLive);
  const beginTransaction = useEditorStore((s) => s.beginTransaction);
  const endTransaction = useEditorStore((s) => s.endTransaction);
  const setDuration = useEditorStore((s) => s.setDuration);
  const showToast = useEditorStore((s) => s.showToast);

  const tracksRef = useRef<HTMLDivElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const [tracksW, setTracksW] = useState(760);
  const [popover, setPopover] = useState<PopoverState>(null);
  const [durDraft, setDurDraft] = useState(cleanNumber(project.duration, 1));
  const [durFocused, setDurFocused] = useState(false);
  const [animOpen, setAnimOpen] = useState(false);
  const animRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!animOpen) return;
    const onDown = (e: PointerEvent) => {
      if (!animRef.current?.contains(e.target as Node)) setAnimOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setAnimOpen(false);
    };
    window.addEventListener('pointerdown', onDown, true);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('keydown', onKey);
    };
  }, [animOpen]);

  useEffect(() => {
    const el = tracksRef.current;
    if (!el) return;
    const update = () => setTracksW(el.clientWidth || 760);
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    if (!durFocused) setDurDraft(cleanNumber(project.duration, 1));
  }, [project.duration, durFocused]);

  useEffect(() => {
    if (!popover) return;
    const onDown = (e: PointerEvent) => {
      if (popoverRef.current && !popoverRef.current.contains(e.target as Node)) {
        setPopover(null);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPopover(null);
    };
    window.addEventListener('pointerdown', onDown, true);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('keydown', onKey);
    };
  }, [popover != null]);

  const scene = useMemo(() => evaluateScene(project, playhead), [project, playhead]);
  const keys = project.layoutKeys;
  const duration = project.duration;
  const usableW = Math.max(1, tracksW - PAD * 2);

  const timeToX = (time: number) => PAD + (clamp(time, 0, duration) / Math.max(0.001, duration)) * usableW;

  const clientXToTime = (clientX: number): number => {
    const el = tracksRef.current;
    if (!el) return 0;
    const rect = el.getBoundingClientRect();
    const ratio = (clientX - rect.left - PAD) / Math.max(1, rect.width - PAD * 2);
    return clamp(ratio, 0, 1) * duration;
  };

  const hasKeyAtPlayhead = !!findKeyAt(keys, playhead, KEY_EPS);
  const canAddKey = !hasKeyAtPlayhead && scene.cells.length > 0;

  const selectedMediaCellId =
    selectedCellIds.find(
      (id) => !!project.cells[id]?.mediaId && scene.cells.some((c) => c.cellId === id),
    ) ?? null;
  const selectedMedia = selectedMediaCellId
    ? project.media.find((m) => m.id === project.cells[selectedMediaCellId]?.mediaId) ?? null
    : null;
  const mediaKeys = selectedMediaCellId ? project.mediaKeys[selectedMediaCellId] ?? [] : [];

  const ticks = useMemo(() => {
    const step = pickTickStep(duration);
    const arr: number[] = [];
    for (let v = 0; v <= duration + 1e-6; v += step) arr.push(Math.round(v * 100) / 100);
    return arr;
  }, [duration]);

  // -------------------------------------------------------------- scrubbing
  const onRulerDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    setPopover(null);
    const st = useEditorStore.getState();
    st.setPlaying(false);
    const scrub = (ev: PointerEvent | React.PointerEvent) => {
      setPlayhead(clientXToTime(ev.clientX));
    };
    scrub(e);
    const up = () => {
      window.removeEventListener('pointermove', scrub as (ev: PointerEvent) => void);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
    };
    window.addEventListener('pointermove', scrub as (ev: PointerEvent) => void);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  };

  // -------------------------------------------------------------- layout keys
  const onLayoutKeyDown = (e: React.PointerEvent, keyId: string, keyTime: number) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    setPopover(null);
    const st = useEditorStore.getState();
    st.setPlaying(false);
    st.setPlayhead(keyTime);
    if (keyTime <= 0.001) return;
    const startX = e.clientX;
    let dragging = false;
    const onMove = (ev: PointerEvent) => {
      if (!dragging && Math.abs(ev.clientX - startX) < 3) return;
      if (!dragging) {
        dragging = true;
        useEditorStore.getState().beginTransaction();
      }
      const s = useEditorStore.getState();
      s.setLayoutKeyTimeLive(keyId, clientXToTime(ev.clientX));
      const moved = s.project.layoutKeys.find((k) => k.id === keyId);
      if (moved) s.setPlayhead(moved.time);
    };
    const up = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      if (dragging) useEditorStore.getState().endTransaction();
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  };

  const openLayoutSegment = (e: React.MouseEvent, targetKeyId: string, prevTime: number, targetTime: number) => {
    e.stopPropagation();
    const center = (timeToX(prevTime) + timeToX(targetTime)) / 2;
    const x = clamp(center - 148, 8, Math.max(8, tracksW - 304));
    setPopover({ kind: 'layoutSegment', keyId: targetKeyId, x });
  };

  // -------------------------------------------------------------- media keys
  const onMediaKeyDown = (e: React.PointerEvent, cellId: string, keyId: string, keyTime: number) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    const st = useEditorStore.getState();
    st.setPlaying(false);
    st.setPlayhead(keyTime);
    const startX = e.clientX;
    let dragging = false;
    const onMove = (ev: PointerEvent) => {
      if (!dragging && Math.abs(ev.clientX - startX) < 3) return;
      if (!dragging) {
        dragging = true;
        setPopover(null);
        useEditorStore.getState().beginTransaction();
      }
      const s = useEditorStore.getState();
      s.setMediaKeyTimeLive(cellId, keyId, clientXToTime(ev.clientX));
      const moved = (s.project.mediaKeys[cellId] ?? []).find((k) => k.id === keyId);
      if (moved) s.setPlayhead(moved.time);
    };
    const up = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      if (dragging) {
        useEditorStore.getState().endTransaction();
      } else {
        const x = clamp(timeToX(keyTime) - 86, 8, Math.max(8, tracksW - 196));
        setPopover((cur) =>
          cur && cur.kind === 'mediaKey' && cur.keyId === keyId ? null : { kind: 'mediaKey', cellId, keyId, x },
        );
      }
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  };

  const commitDuration = () => {
    const raw = durDraft.trim().replace(',', '.');
    const val = Number(raw);
    if (Number.isFinite(val) && val > 0) setDuration(val);
    setDurFocused(false);
    setDurDraft(cleanNumber(project.duration, 1));
  };

  const onAddKey = () => {
    if (!canAddKey) {
      if (hasKeyAtPlayhead) showToast(t('timeline.keyExists'), 'info');
      return;
    }
    addLayoutKey();
    showToast(t('timeline.keyAdded'), 'success');
  };

  const layoutPopoverKey =
    popover?.kind === 'layoutSegment' ? keys.find((k) => k.id === popover.keyId) ?? null : null;
  const mediaPopoverKey =
    popover?.kind === 'mediaKey'
      ? (project.mediaKeys[popover.cellId] ?? []).find((k) => k.id === popover.keyId) ?? null
      : null;

  return (
    <footer className="timeline">
      <div className="timeline-toolbar">
        <div className="tl-toolbar-left">
          <button
            type="button"
            className="icon-btn icon-btn-dark"
            title={t('timeline.restart')}
            aria-label={t('timeline.restart')}
            onClick={() => {
              setPlaying(false);
              setPlayhead(0);
            }}
          >
            <SkipBack size={16} />
          </button>
          <button
            type="button"
            className="tl-play-btn"
            title={playing ? t('timeline.pause') : t('timeline.play')}
            aria-label={playing ? t('timeline.pause') : t('timeline.play')}
            onClick={togglePlay}
          >
            {playing ? <Pause size={16} fill="currentColor" /> : <Play size={16} fill="currentColor" />}
          </button>
          <div className="tl-timecode" aria-live="off">
            <span className="tl-time-now">{formatDuration(playhead)}</span>
            <span className="tl-time-total">/ {formatDuration(duration)}</span>
          </div>
        </div>

        <div className="tl-toolbar-right">
          <span className="tl-hint">{t('timeline.autoKeyHint')}</span>
          <div className="tl-anim-wrap" ref={animRef}>
            <button
              type="button"
              className="btn-soft btn-small tl-anim-btn"
              title={t('motion.quickTitle')}
              onClick={() => setAnimOpen((v) => !v)}
            >
              <Sparkles size={14} />
              <span>{t('motion.quick')}</span>
            </button>
            {animOpen && (
              <div className="tl-anim-popover" role="menu">
                <div className="tl-anim-title">{t('motion.quickTitle')}</div>
                <button
                  type="button"
                  className="tl-anim-item"
                  disabled={keys.length !== 1 || scene.cells.length === 0}
                  onClick={() => {
                    applyMotionTemplate('pushIn');
                    setAnimOpen(false);
                    showToast(t('motion.applied'), 'success');
                  }}
                >
                  <strong>{t('motion.pushIn')}</strong>
                  <small>{t('motion.pushInHint')}</small>
                </button>
                <button
                  type="button"
                  className="tl-anim-item"
                  disabled={keys.length !== 1 || scene.cells.length === 0 || Math.abs(scene.canvasAspect - 1) < 0.02}
                  onClick={() => {
                    applyMotionTemplate('formatShift');
                    setAnimOpen(false);
                    showToast(t('motion.applied'), 'success');
                  }}
                >
                  <strong>{t('motion.formatShift')}</strong>
                  <small>
                    {keys.length === 1 && Math.abs(scene.canvasAspect - 1) < 0.02
                      ? t('motion.squareHint')
                      : t('motion.formatShiftHint')}
                  </small>
                </button>
                {keys.length !== 1 && <div className="tl-anim-note">{t('motion.templatesNeedBase')}</div>}
              </div>
            )}
          </div>
          <button
            type="button"
            className={`icon-btn icon-btn-dark${loop ? ' is-on' : ''}`}
            title={t('timeline.loop')}
            aria-label={t('timeline.loop')}
            aria-pressed={loop}
            onClick={() => setLoop(!loop)}
          >
            <Repeat2 size={16} />
          </button>
          <button
            type="button"
            className="btn-soft btn-small tl-add-key"
            title={hasKeyAtPlayhead ? t('timeline.keyExists') : t('timeline.addKey')}
            disabled={!canAddKey}
            onClick={onAddKey}
          >
            <Plus size={14} />
            <span>{t('timeline.addKeyButton')}</span>
          </button>
          <label className="tl-duration" title={t('timeline.duration')}>
            <span>{t('timeline.duration')}</span>
            <input
              className="tl-duration-input"
              type="text"
              inputMode="decimal"
              value={durDraft}
              onFocus={(e) => {
                setDurFocused(true);
                requestAnimationFrame(() => e.target.select());
              }}
              onChange={(e) => setDurDraft(e.target.value.replace(/[^\d.,]/g, ''))}
              onBlur={commitDuration}
              onKeyDown={(e) => {
                if (e.key === 'Enter') e.currentTarget.blur();
                if (e.key === 'Escape') {
                  setDurDraft(cleanNumber(project.duration, 1));
                  setDurFocused(false);
                  requestAnimationFrame(() => (e.target as HTMLInputElement).blur());
                }
              }}
            />
            <span className="tl-duration-unit">{t('timeline.sec')}</span>
          </label>
        </div>
      </div>

      <div className="timeline-body">
        <div className="timeline-labels">
          <div className="tl-label-spacer" />
          <div className="tl-label-row">
            <Layers size={14} />
            <span>{t('timeline.layout')}</span>
          </div>
          <div className="tl-label-row tl-label-media">
            <span className="tl-media-dot" />
            <div className="tl-label-media-text">
              <span>{t('timeline.media')}</span>
              {selectedMedia && <small title={selectedMedia.name}>{selectedMedia.name}</small>}
            </div>
          </div>
        </div>

        <div className="timeline-tracks" ref={tracksRef}>
          <div className="tl-ruler" onPointerDown={onRulerDown}>
            {ticks.map((tk) => {
              const x = timeToX(tk);
              const label = pickTickStep(duration) < 1 ? cleanNumber(tk, 1) : String(Math.round(tk));
              return (
                <div key={tk} className="tl-tick" style={{ left: x }}>
                  <span className="tl-tick-line" />
                  <span className="tl-tick-label">
                    {label} {t('timeline.sec')}
                  </span>
                </div>
              );
            })}
          </div>

          <div className="tl-row tl-row-layout">
            <div className="tl-lane-bg" />
            {ticks.map((tk) => (
              <span key={tk} className="tl-grid-line" style={{ left: timeToX(tk) }} />
            ))}
            {keys.map((k, i) => {
              const prev = keys[i - 1];
              const active = Math.abs(playhead - k.time) <= 0.02;
              return (
                <div key={k.id}>
                  {prev && (
                    <button
                      type="button"
                      className={`tl-segment${popover?.kind === 'layoutSegment' && popover.keyId === k.id ? ' is-open' : ''}`}
                      style={{
                        left: timeToX(prev.time) + 4,
                        width: Math.max(8, timeToX(k.time) - timeToX(prev.time) - 8),
                      }}
                      title={`${t('timeline.easing')}: ${t(`easing.${k.easing}` as TranslationKey)} · ${t('timeline.transition')}: ${t(`transition.${k.transition}` as TranslationKey)}`}
                      onClick={(e) => openLayoutSegment(e, k.id, prev.time, k.time)}
                    >
                      <span>
                        {t(`easing.${k.easing}` as TranslationKey)} · {t(`transition.${k.transition}` as TranslationKey)}
                      </span>
                    </button>
                  )}
                </div>
              );
            })}
            {keys.map((k) => {
              const active = Math.abs(playhead - k.time) <= 0.02;
              return (
                <button
                  key={k.id}
                  type="button"
                  className={`tl-key${active ? ' is-active' : ''}${k.time <= 0.001 ? ' is-base' : ''}`}
                  style={{ left: timeToX(k.time) }}
                  title={`${k.time <= 0.001 ? t('timeline.baseKey') : formatDuration(k.time)}`}
                  onPointerDown={(e) => onLayoutKeyDown(e, k.id, k.time)}
                >
                  <span />
                </button>
              );
            })}
          </div>

          <div className="tl-row tl-row-media">
            <div className="tl-lane-bg" />
            {ticks.map((tk) => (
              <span key={tk} className="tl-grid-line" style={{ left: timeToX(tk) }} />
            ))}
            {!selectedMediaCellId && (
              <span className="tl-row-hint">{t('timeline.mediaTrackHint')}</span>
            )}
            {selectedMediaCellId && mediaKeys.length === 0 && (
              <>
                <span className="tl-key is-ghost is-base" style={{ left: timeToX(0) }} aria-hidden="true">
                  <span />
                </span>
                <span className="tl-row-hint tl-row-hint-after-key">{t('timeline.mediaAutoHint')}</span>
              </>
            )}
            {selectedMediaCellId &&
              mediaKeys.map((k) => {
                const active = Math.abs(playhead - k.time) <= 0.02;
                return (
                  <button
                    key={k.id}
                    type="button"
                    className={`tl-key tl-key-media${active ? ' is-active' : ''}`}
                    style={{ left: timeToX(k.time) }}
                    title={`${t('timeline.media')} · ${formatDuration(k.time)}`}
                    onPointerDown={(e) => onMediaKeyDown(e, selectedMediaCellId, k.id, k.time)}
                  >
                    <span />
                  </button>
                );
              })}
          </div>

          <div className="tl-playhead" style={{ left: timeToX(playhead) }} aria-hidden="true">
            <span className="tl-playhead-cap" />
          </div>

          {popover && popover.kind === 'layoutSegment' && layoutPopoverKey && (
            <div
              className="tl-popover"
              ref={popoverRef}
              style={{ left: popover.x }}
              onPointerDown={(e) => e.stopPropagation()}
            >
              <div className="tl-popover-head">
                <span>{formatDuration(layoutPopoverKey.time)}</span>
                <button
                  type="button"
                  className="icon-btn icon-btn-small"
                  aria-label={t('action.close')}
                  onClick={() => setPopover(null)}
                >
                  <X size={14} />
                </button>
              </div>
              <div className="tl-pop-group">
                <span className="tl-pop-label">{t('timeline.easing')}</span>
                <div className="tl-pop-options">
                  {EASINGS.map((e) => (
                    <button
                      key={e}
                      type="button"
                      className={`tl-chip${layoutPopoverKey.easing === e ? ' is-active' : ''}`}
                      onClick={() => setLayoutKeyMeta(layoutPopoverKey.id, { easing: e })}
                    >
                      {t(`easing.${e}` as TranslationKey)}
                    </button>
                  ))}
                </div>
              </div>
              <div className="tl-pop-group">
                <span className="tl-pop-label">{t('timeline.transition')}</span>
                <div className="tl-pop-options">
                  {TRANSITIONS.map((tr) => (
                    <button
                      key={tr}
                      type="button"
                      className={`tl-chip${layoutPopoverKey.transition === tr ? ' is-active' : ''}`}
                      onClick={() => setLayoutKeyMeta(layoutPopoverKey.id, { transition: tr })}
                    >
                      {t(`transition.${tr}` as TranslationKey)}
                    </button>
                  ))}
                </div>
              </div>
              {layoutPopoverKey.time > 0.001 && (
                <button
                  type="button"
                  className="btn-danger-ghost tl-pop-delete"
                  onClick={() => {
                    removeLayoutKey(layoutPopoverKey.id);
                    setPopover(null);
                  }}
                >
                  <Trash2 size={13} />
                  <span>{t('timeline.deleteKey')}</span>
                </button>
              )}
            </div>
          )}

          {popover && popover.kind === 'mediaKey' && mediaPopoverKey && (
            <div
              className="tl-popover tl-popover-media"
              ref={popoverRef}
              style={{ left: popover.x }}
              onPointerDown={(e) => e.stopPropagation()}
            >
              <div className="tl-popover-head">
                <span>
                  {t('timeline.media')} · {formatDuration(mediaPopoverKey.time)}
                </span>
                <button
                  type="button"
                  className="icon-btn icon-btn-small"
                  aria-label={t('action.close')}
                  onClick={() => setPopover(null)}
                >
                  <X size={14} />
                </button>
              </div>
              <button
                type="button"
                className="btn-danger-ghost tl-pop-delete"
                onClick={() => {
                  removeMediaKey(popover.cellId, mediaPopoverKey.id);
                  setPopover(null);
                }}
              >
                <Trash2 size={13} />
                <span>{t('timeline.deleteKey')}</span>
              </button>
            </div>
          )}
        </div>
      </div>
    </footer>
  );
}
