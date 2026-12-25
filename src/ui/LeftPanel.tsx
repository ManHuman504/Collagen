import { useMemo, useRef, useState } from 'react';
import {
  Clapperboard,
  Film,
  Image as ImageIcon,
  Images,
  Minus,
  Plus,
  RotateCcw,
  SlidersHorizontal,
  Trash2,
  X,
} from 'lucide-react';
import type { CellLayout, MediaAsset, PresetId } from '../domain/types';
import { PRESETS, evaluateScene, findKeyAt, generateLayout } from '../domain';
import type { TranslationKey } from '../i18n';
import { useT } from '../i18n';
import { useEditorStore } from '../state/editorStore';
import { KEY_EPS } from '../state/projectOps';
import { importAndPlaceFiles } from '../lib/importFlow';
import { formatDuration } from '../lib/media';

const PREVIEW_W = 128;
const PREVIEW_H = 60;

function shapeRadiusCss(cell: CellLayout, w: number, h: number, minDim: number): string | number {
  const kind = cell.shape?.kind ?? 'round';
  if (kind === 'ellipse') return '50%';
  if (kind === 'pill') return '999px';
  if (kind === 'round') return Math.max(2, Math.min(w, h) * (cell.shape.radius ?? 0.055) * 0.9);
  if (kind === 'rect') return 2;
  return Math.min(8, Math.max(3, minDim * 0.14));
}

function PresetPreview({
  presetId,
  count,
  aspect,
  active,
}: {
  presetId: PresetId;
  count: number;
  aspect: number;
  active: boolean;
}) {
  const cells = useMemo(() => {
    const fitW = Math.min(PREVIEW_W, PREVIEW_H * aspect);
    const fitH = fitW / aspect;
    const generated = generateLayout(presetId, Math.max(1, Math.min(24, count)), aspect);
    return { fitW, fitH, generated };
  }, [presetId, count, aspect]);

  const { fitW, fitH, generated } = cells;
  return (
    <div className={`preset-preview${active ? ' is-active' : ''}`}>
      <div className="preset-preview-inner" style={{ width: fitW, height: fitH }}>
        {generated.map((c, i) => (
          <span
            key={i}
            className="preset-preview-cell"
            style={{
              left: `${c.x * 100}%`,
              top: `${c.y * 100}%`,
              width: `${c.w * 100}%`,
              height: `${c.h * 100}%`,
              borderRadius: shapeRadiusCss(c, c.w * fitW, c.h * fitH, Math.min(fitW, fitH)),
            }}
          />
        ))}
      </div>
    </div>
  );
}

function MediaTile({ asset }: { asset: MediaAsset }) {
  const { t } = useT();
  const [hover, setHover] = useState(false);

  const insert = () => {
    const st = useEditorStore.getState();
    const tNow = st.mode === 'motion' ? st.playhead : 0;
    const scene = evaluateScene(st.project, tNow);
    const selected = st.selectedCellIds.find((id) => scene.cells.some((c) => c.cellId === id));
    if (selected) {
      st.replaceCellMedia(selected, asset.id);
      return;
    }
    const empty = scene.cells.find((c) => !st.project.cells[c.cellId]?.mediaId);
    if (empty) {
      st.replaceCellMedia(empty.cellId, asset.id);
      st.selectCell(empty.cellId);
      return;
    }
    st.addCellWithMedia(asset.id, null);
  };

  return (
    <div
      className={`media-tile${hover ? ' is-hover' : ''}`}
      role="button"
      tabIndex={0}
      draggable
      title={`${asset.name} · ${t('media.hint')}`}
      onPointerEnter={() => setHover(true)}
      onPointerLeave={() => setHover(false)}
      onDragStart={(e) => {
        e.dataTransfer.setData('application/x-collagen-media', asset.id);
        e.dataTransfer.effectAllowed = 'copy';
        const ghost = e.currentTarget.querySelector('.media-tile-thumb') as HTMLElement | null;
        if (ghost) e.dataTransfer.setDragImage(ghost, 40, 40);
      }}
      onDoubleClick={insert}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          insert();
        }
      }}
    >
      <div className="media-tile-thumb">
        {asset.kind === 'image' ? (
          <img src={asset.url} alt={asset.name} draggable={false} />
        ) : (
          <>
            <video src={asset.url} muted playsInline preload="metadata" />
            <span className="media-badge">
              <Film size={11} />
              {asset.duration ? formatDuration(asset.duration) : null}
            </span>
          </>
        )}
        <button
          type="button"
          className="media-tile-remove"
          title={t('media.remove')}
          aria-label={t('media.remove')}
          onClick={(e) => {
            e.stopPropagation();
            useEditorStore.getState().removeMediaAsset(asset.id);
          }}
          onDoubleClick={(e) => e.stopPropagation()}
        >
          <X size={12} />
        </button>
      </div>
      <span className="media-tile-name">{asset.name}</span>
    </div>
  );
}

function MediaPanel() {
  const { t } = useT();
  const media = useEditorStore((s) => s.project.media);
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragOver, setDragOver] = useState(false);

  const onFiles = (files: File[]) => {
    if (files.length === 0) return;
    void importAndPlaceFiles(files);
  };

  return (
    <div className="panel-content">
      <input
        ref={inputRef}
        type="file"
        className="visually-hidden"
        accept="image/*,video/*"
        multiple
        onChange={(e) => {
          const files = Array.from(e.target.files || []);
          e.target.value = '';
          onFiles(files);
        }}
      />
      <div className="panel-head">
        <button type="button" className="btn-soft" onClick={() => inputRef.current?.click()}>
          <Plus size={15} />
          <span>{t('media.add')}</span>
        </button>
      </div>

      {media.length === 0 ? (
        <div
          className={`panel-empty${dragOver ? ' is-dragover' : ''}`}
          onDragOver={(e) => {
            if (Array.from(e.dataTransfer.types).includes('Files')) {
              e.preventDefault();
              setDragOver(true);
            }
          }}
          onDragLeave={() => setDragOver(false)}
          onDrop={(e) => {
            if (!Array.from(e.dataTransfer.types).includes('Files')) return;
            e.preventDefault();
            e.stopPropagation();
            setDragOver(false);
            onFiles(Array.from(e.dataTransfer.files || []));
          }}
        >
          <span className="panel-empty-icon">
            <Images size={22} strokeWidth={1.5} />
          </span>
          <strong>{t('media.empty.title')}</strong>
          <p>{t('media.empty.hint')}</p>
        </div>
      ) : (
        <>
          <div className="media-grid">
            {media.map((asset) => (
              <MediaTile key={asset.id} asset={asset} />
            ))}
          </div>
          <p className="panel-footnote">{t('media.hint')}</p>
        </>
      )}
    </div>
  );
}

function LayoutPanel() {
  const { t } = useT();
  const project = useEditorStore((s) => s.project);
  const mode = useEditorStore((s) => s.mode);
  const playhead = useEditorStore((s) => s.playhead);
  const applyPreset = useEditorStore((s) => s.applyPreset);
  const setCellCount = useEditorStore((s) => s.setCellCount);
  const resetLayoutToPreset = useEditorStore((s) => s.resetLayoutToPreset);

  const time = mode === 'motion' ? playhead : 0;
  const scene = useMemo(() => evaluateScene(project, time), [project, time]);
  const keyAt = findKeyAt(project.layoutKeys, time, KEY_EPS);
  const count = keyAt
    ? keyAt.cells.length
    : scene.cells.filter((c) => c.opacity > 0.02).length;
  const aspect = scene.canvasAspect;
  const previewCount = count > 0 ? count : 4;

  return (
    <div className="panel-content">
      <div className="layout-card">
        <div className="count-row">
          <div>
            <div className="panel-label">{t('layout.count')}</div>
            <div className="count-hint">
              {project.layoutManual ? t('layout.manual') : t('layout.presets')}
            </div>
          </div>
          <div className="stepper">
            <button
              type="button"
              className="stepper-btn"
              aria-label="-"
              disabled={count <= 0}
              onClick={() => setCellCount(count - 1)}
            >
              <Minus size={14} />
            </button>
            <span className="stepper-value">{count}</span>
            <button
              type="button"
              className="stepper-btn"
              aria-label="+"
              disabled={count >= 24}
              onClick={() => setCellCount(count + 1)}
            >
              <Plus size={14} />
            </button>
          </div>
        </div>
        {project.layoutManual && (
          <div className="manual-row">
            <span className="manual-badge">
              <SlidersHorizontal size={12} />
              {t('layout.manual')}
            </span>
            <button type="button" className="link-btn" onClick={resetLayoutToPreset}>
              <RotateCcw size={12} />
              {t('layout.reset')}
            </button>
          </div>
        )}
      </div>

      {count === 0 && <p className="panel-footnote panel-footnote-top">{t('layout.emptyHint')}</p>}

      <div className="preset-grid">
        {PRESETS.map((preset) => {
          const active = project.presetId === preset.id;
          return (
            <button
              key={preset.id}
              type="button"
              className={`preset-card${active ? ' is-active' : ''}`}
              onClick={() => applyPreset(preset.id)}
              title={t(preset.labelKey as TranslationKey)}
            >
              <PresetPreview
                presetId={preset.id}
                count={previewCount}
                aspect={aspect}
                active={active}
              />
              <span className="preset-name">{t(preset.labelKey as TranslationKey)}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function LeftPanel() {
  const { t } = useT();
  const leftTab = useEditorStore((s) => s.leftTab);
  const setLeftTab = useEditorStore((s) => s.setLeftTab);

  return (
    <aside className="left-panel">
      <div className="panel-tabs" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={leftTab === 'media'}
          className={leftTab === 'media' ? 'is-active' : ''}
          onClick={() => setLeftTab('media')}
        >
          <ImageIcon size={15} />
          <span>{t('tabs.media')}</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={leftTab === 'layout'}
          className={leftTab === 'layout' ? 'is-active' : ''}
          onClick={() => setLeftTab('layout')}
        >
          <Clapperboard size={15} />
          <span>{t('tabs.layout')}</span>
        </button>
      </div>
      {leftTab === 'media' ? <MediaPanel /> : <LayoutPanel />}
    </aside>
  );
}
