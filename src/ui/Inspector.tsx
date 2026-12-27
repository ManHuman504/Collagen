import { useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowDown,
  ArrowDownToLine,
  ArrowUp,
  ArrowUpToLine,
  Crop,
  Film,
  PenTool,
  RotateCcw,
  RotateCw,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type { FillMode, ShapeSpec } from '../domain/types';
import {
  SHAPE_OPTIONS,
  evaluateCrop,
  evaluateScene,
  parseSvgMask,
} from '../domain';
import type { TranslationKey } from '../i18n';
import { useT } from '../i18n';
import { useEditorStore } from '../state/editorStore';
import { importAndPlaceFiles } from '../lib/importFlow';
import { ShapeGlyph } from './ShapeGlyph';
import { ShapeEditorModal } from './ShapeEditorModal';

const FILL_MODES: { id: FillMode; labelKey: TranslationKey }[] = [
  { id: 'cover', labelKey: 'fill.cover' },
  { id: 'contain', labelKey: 'fill.contain' },
  { id: 'stretch', labelKey: 'fill.stretch' },
];

function sameShapeKind(shape: ShapeSpec, candidate: ShapeSpec): boolean {
  return shape.kind === candidate.kind;
}

export function Inspector() {
  const { t } = useT();
  const project = useEditorStore((s) => s.project);
  const mode = useEditorStore((s) => s.mode);
  const playhead = useEditorStore((s) => (s.playing ? 0 : s.playhead));
  const selectedCellIds = useEditorStore((s) => s.selectedCellIds);
  const cropCellId = useEditorStore((s) => s.cropCellId);
  const setCropMode = useEditorStore((s) => s.setCropMode);
  const replaceCellMedia = useEditorStore((s) => s.replaceCellMedia);
  const removeMediaFromCell = useEditorStore((s) => s.removeMediaFromCell);
  const updateCropLive = useEditorStore((s) => s.updateCropLive);
  const setCellFillMode = useEditorStore((s) => s.setCellFillMode);
  const resetCrop = useEditorStore((s) => s.resetCrop);
  const updateCellShape = useEditorStore((s) => s.updateCellShape);
  const updateCellShapeLive = useEditorStore((s) => s.updateCellShapeLive);
  const updateCellRotationLive = useEditorStore((s) => s.updateCellRotationLive);
  const applyShapeToAll = useEditorStore((s) => s.applyShapeToAll);
  const bringForward = useEditorStore((s) => s.bringForward);
  const deleteCell = useEditorStore((s) => s.deleteCell);
  const beginTransaction = useEditorStore((s) => s.beginTransaction);
  const endTransaction = useEditorStore((s) => s.endTransaction);
  const clearSelection = useEditorStore((s) => s.clearSelection);
  const showToast = useEditorStore((s) => s.showToast);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const svgInputRef = useRef<HTMLInputElement>(null);
  const [shapeEditorOpen, setShapeEditorOpen] = useState(false);

  const time = mode === 'motion' ? playhead : 0;
  const scene = useMemo(() => evaluateScene(project, time), [project, time]);

  const cellId = selectedCellIds.find((id) => scene.cells.some((c) => c.cellId === id)) ?? null;
  const cell = cellId ? scene.cells.find((c) => c.cellId === cellId) ?? null : null;
  const meta = cellId ? project.cells[cellId] : null;
  const media = meta?.mediaId ? project.media.find((m) => m.id === meta.mediaId) ?? null : null;

  if (!cellId || !cell || !meta) return null;

  const crop = evaluateCrop(project, cellId, time);
  const shape = cell.shape;
  const isCropping = cropCellId === cellId && !!media;
  const isRound = shape.kind === 'round';

  const onPickMedia = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    if (files.length === 0) return;
    try {
      await importAndPlaceFiles(files, cellId, null);
      useEditorStore.getState().selectCell(cellId);
    } catch {
      /* ошибка импорта уже обработана */
    }
  };

  const onPickSvg = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const custom = parseSvgMask(text);
      updateCellShape(cellId, custom);
      showToast(t('inspector.shape.uploaded'), 'success');
    } catch {
      showToast(t('inspector.shape.uploadError'), 'error');
    }
  };

  const setCropField = (patch: Partial<typeof crop>) => {
    const st = useEditorStore.getState();
    const tNow = st.mode === 'motion' ? st.playhead : 0;
    const cur = evaluateCrop(st.project, cellId, tNow);
    updateCropLive(cellId, { ...cur, ...patch });
  };

  const setRadius = (radius: number) => {
    updateCellShapeLive(cellId, { ...shape, kind: 'round', radius });
  };

  return (
    <aside className="inspector">
      <div className="inspector-head">
        <div className="inspector-title">{t('inspector.title')}</div>
        <button
          type="button"
          className="icon-btn icon-btn-small"
          title={t('action.close')}
          aria-label={t('action.close')}
          onClick={clearSelection}
        >
          <X size={15} />
        </button>
      </div>

      <input
        ref={fileInputRef}
        type="file"
        className="visually-hidden"
        accept="image/*,video/*"
        onChange={(e) => void onPickMedia(e)}
      />
      <input
        ref={svgInputRef}
        type="file"
        className="visually-hidden"
        accept=".svg,image/svg+xml"
        onChange={(e) => void onPickSvg(e)}
      />

      <div className="inspector-scroll">
        {/* Media + crop toggle */}
        <section className="inspector-section">
          <div className="section-label">{t('inspector.media')}</div>
          {media ? (
            <div className="inspector-media-card">
              <div className="inspector-thumb">
                {media.kind === 'image' ? (
                  <img src={media.url} alt="" />
                ) : (
                  <>
                    <video src={media.url} muted playsInline preload="metadata" />
                    <span className="inspector-thumb-video">
                      <Film size={13} />
                    </span>
                  </>
                )}
              </div>
              <div className="inspector-media-info">
                <span className="inspector-media-name" title={media.name}>
                  {media.name}
                </span>
                <span className="inspector-media-kind">
                  {media.live
                    ? t('inspector.live')
                    : media.kind === 'video'
                      ? t('inspector.video')
                      : `${media.width} × ${media.height}`}
                </span>
              </div>
              <button
                type="button"
                className="icon-btn icon-btn-small"
                title={t('inspector.clearMedia')}
                aria-label={t('inspector.clearMedia')}
                onClick={() => removeMediaFromCell(cellId)}
              >
                <X size={14} />
              </button>
            </div>
          ) : (
            <div className="inspector-media-card is-empty">
              <div className="inspector-thumb is-empty">
                <Film size={16} />
              </div>
              <div className="inspector-media-info">
                <span className="inspector-media-name">{t('inspector.noMedia')}</span>
              </div>
            </div>
          )}

          <div className="inspector-btn-row">
            <button type="button" className="btn-soft btn-small" onClick={() => fileInputRef.current?.click()}>
              <Upload size={13} />
              <span>{t('action.replace')}</span>
            </button>
            <button
              type="button"
              className={`btn-soft btn-small${isCropping ? ' is-active' : ''}`}
              disabled={!media}
              onClick={() => setCropMode(isCropping ? null : cellId)}
            >
              <Crop size={13} />
              <span>{isCropping ? t('inspector.cropActive') : t('inspector.crop')}</span>
            </button>
          </div>

          {media && (
            <div className="fill-control">
              <span className="fill-control-label">{t('inspector.fill')}</span>
              <div className="segmented compact fill-segmented">
                {FILL_MODES.map((m) => {
                  const currentMode = crop.mode ?? 'cover';
                  return (
                    <button
                      key={m.id}
                      type="button"
                      className={currentMode === m.id ? 'is-active' : ''}
                      onClick={() => setCellFillMode(cellId, m.id)}
                    >
                      {t(m.labelKey)}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </section>

        {isCropping && (
          <section className="inspector-section crop-section">
            <div className="section-label-row">
              <span className="section-label">{t('inspector.crop')}</span>
              <button type="button" className="link-btn" onClick={() => resetCrop(cellId)}>
                <RotateCcw size={12} />
                {t('inspector.crop.reset')}
              </button>
            </div>
            <label className="slider-row">
              <span>{t('inspector.crop.zoom')}</span>
              <span className="slider-value">{crop.zoom.toFixed(2)}×</span>
              <input
                type="range"
                min={0.2}
                max={4}
                step={0.01}
                value={Math.min(4, Math.max(0.2, crop.zoom))}
                onPointerDown={beginTransaction}
                onPointerUp={endTransaction}
                onKeyDown={(e) => {
                  if (e.key.startsWith('Arrow') || e.key === 'Home' || e.key === 'End') beginTransaction();
                }}
                onKeyUp={endTransaction}
                onBlur={endTransaction}
                onChange={(e) => setCropField({ zoom: Number(e.target.value) })}
              />
            </label>
            <label className="slider-row">
              <span>{t('inspector.crop.x')}</span>
              <span className="slider-value">{crop.offsetX >= 0 ? '+' : ''}{crop.offsetX.toFixed(2)}</span>
              <input
                type="range"
                min={-1}
                max={1}
                step={0.005}
                value={Math.min(1, Math.max(-1, crop.offsetX))}
                onPointerDown={beginTransaction}
                onPointerUp={endTransaction}
                onKeyDown={(e) => {
                  if (e.key.startsWith('Arrow') || e.key === 'Home' || e.key === 'End') beginTransaction();
                }}
                onKeyUp={endTransaction}
                onBlur={endTransaction}
                onChange={(e) => setCropField({ offsetX: Number(e.target.value) })}
              />
            </label>
            <label className="slider-row">
              <span>{t('inspector.crop.y')}</span>
              <span className="slider-value">{crop.offsetY >= 0 ? '+' : ''}{crop.offsetY.toFixed(2)}</span>
              <input
                type="range"
                min={-1}
                max={1}
                step={0.005}
                value={Math.min(1, Math.max(-1, crop.offsetY))}
                onPointerDown={beginTransaction}
                onPointerUp={endTransaction}
                onKeyDown={(e) => {
                  if (e.key.startsWith('Arrow') || e.key === 'Home' || e.key === 'End') beginTransaction();
                }}
                onKeyUp={endTransaction}
                onBlur={endTransaction}
                onChange={(e) => setCropField({ offsetY: Number(e.target.value) })}
              />
            </label>
            {mode === 'motion' && <p className="section-hint">{t('inspector.crop.hintKey')}</p>}
          </section>
        )}

        {/* Shape */}
        <section className="inspector-section">
          <div className="section-label-row">
            <span className="section-label">{t('inspector.shape')}</span>
            {scene.cells.length > 1 && (
              <button
                type="button"
                className="link-btn"
                title={t('inspector.shape.applyAll')}
                onClick={() => applyShapeToAll(shape)}
              >
                {t('inspector.shape.applyAll')}
              </button>
            )}
          </div>
          <div className="shape-grid">
            {SHAPE_OPTIONS.map((opt) => {
              const active = sameShapeKind(shape, opt.shape);
              return (
                <button
                  key={opt.id}
                  type="button"
                  className={`shape-btn${active ? ' is-active' : ''}`}
                  title={t(opt.labelKey as TranslationKey)}
                  aria-label={t(opt.labelKey as TranslationKey)}
                  onClick={() => updateCellShape(cellId, { ...opt.shape })}
                >
                  <ShapeGlyph shape={opt.shape} size={21} />
                </button>
              );
            })}
            <button
              type="button"
              className={`shape-btn shape-btn-custom${shape.kind === 'custom' ? ' is-active' : ''}`}
              title={t('inspector.shape.upload')}
              aria-label={t('inspector.shape.upload')}
              onClick={() => svgInputRef.current?.click()}
            >
              {shape.kind === 'custom' && shape.path ? (
                <ShapeGlyph shape={shape} size={21} />
              ) : (
                <span className="shape-custom-label">SVG</span>
              )}
            </button>
          </div>
          <button
            type="button"
            className="btn-soft btn-small shape-draw-btn"
            onClick={() => setShapeEditorOpen(true)}
          >
            <PenTool size={13} />
            <span>{t('inspector.shape.draw')}</span>
          </button>
          {isRound && (
            <label className="slider-row slider-row-inline">
              <span>{t('inspector.shape.radius')}</span>
              <span className="slider-value">{Math.round((shape.radius ?? 0.055) * 100)}%</span>
              <input
                type="range"
                min={0}
                max={0.5}
                step={0.005}
                value={shape.radius ?? 0.055}
                onPointerDown={beginTransaction}
                onPointerUp={endTransaction}
                onKeyDown={(e) => {
                  if (e.key.startsWith('Arrow') || e.key === 'Home' || e.key === 'End') beginTransaction();
                }}
                onKeyUp={endTransaction}
                onBlur={endTransaction}
                onChange={(e) => setRadius(Number(e.target.value))}
              />
            </label>
          )}
        </section>

        {/* Rotation */}
        <section className="inspector-section">
          <div className="section-label-row">
            <span className="section-label">
              <RotateCw size={12} className="section-label-icon" />
              {t('inspector.rotate')}
            </span>
            <button
              type="button"
              className="link-btn"
              disabled={Math.abs(cell.rotation ?? 0) < 0.05}
              onClick={() => {
                beginTransaction();
                updateCellRotationLive(cellId, 0);
                endTransaction();
              }}
            >
              <RotateCcw size={12} />
              {t('inspector.rotateReset')}
            </button>
          </div>
          <label className="slider-row">
            <span>{t('inspector.rotate')}</span>
            <span className="slider-value">
              {Math.round(cell.rotation ?? 0) > 0 ? '+' : ''}
              {Math.round(cell.rotation ?? 0)}°
            </span>
            <input
              type="range"
              min={-180}
              max={180}
              step={1}
              value={Math.round(cell.rotation ?? 0)}
              onPointerDown={beginTransaction}
              onPointerUp={endTransaction}
              onKeyDown={(e) => {
                if (e.key.startsWith('Arrow') || e.key === 'Home' || e.key === 'End') beginTransaction();
              }}
              onKeyUp={endTransaction}
              onBlur={endTransaction}
              onChange={(e) => updateCellRotationLive(cellId, Number(e.target.value))}
            />
          </label>
        </section>

        {/* Layer */}
        <section className="inspector-section">
          <div className="section-label">{t('inspector.layer')}</div>
          <div className="layer-row">
            <button
              type="button"
              className="btn-soft btn-small layer-btn"
              title={t('inspector.layer.front')}
              aria-label={t('inspector.layer.front')}
              onClick={() => bringForward(cellId, 'front')}
            >
              <ArrowUpToLine size={14} />
            </button>
            <button
              type="button"
              className="btn-soft btn-small layer-btn"
              title={t('inspector.layer.forward')}
              aria-label={t('inspector.layer.forward')}
              onClick={() => bringForward(cellId, 'forward')}
            >
              <ArrowUp size={14} />
            </button>
            <button
              type="button"
              className="btn-soft btn-small layer-btn"
              title={t('inspector.layer.backward')}
              aria-label={t('inspector.layer.backward')}
              onClick={() => bringForward(cellId, 'backward')}
            >
              <ArrowDown size={14} />
            </button>
            <button
              type="button"
              className="btn-soft btn-small layer-btn"
              title={t('inspector.layer.back')}
              aria-label={t('inspector.layer.back')}
              onClick={() => bringForward(cellId, 'back')}
            >
              <ArrowDownToLine size={14} />
            </button>
          </div>
        </section>

        <button
          type="button"
          className="btn-danger-ghost"
          onClick={() => deleteCell(cellId)}
        >
          <Trash2 size={14} />
          <span>{t('inspector.delete')}</span>
        </button>
      </div>
      {shapeEditorOpen &&
        createPortal(
          <ShapeEditorModal cellId={cellId} onClose={() => setShapeEditorOpen(false)} />,
          document.body,
        )}
    </aside>
  );
}
