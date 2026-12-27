import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Clapperboard,
  Film,
  Image as ImageIcon,
  ImagePlus,
  Images,
  Minus,
  Plus,
  RotateCcw,
  Save,
  SlidersHorizontal,
  Trash2,
  X,
} from 'lucide-react';
import type { CellLayout, MediaAsset, PresetId, ShapeSpec } from '../domain/types';
import { PRESETS, evaluateScene, findKeyAt, generateLayout } from '../domain';
import type { TranslationKey } from '../i18n';
import { useT } from '../i18n';
import { useEditorStore } from '../state/editorStore';
import { useCustomPresetsStore } from '../state/customPresetsStore';
import type { CustomPreset, CustomPresetCell } from '../state/customPresetsStore';
import { KEY_EPS } from '../state/projectOps';
import { importAndPlaceFiles } from '../lib/importFlow';
import { formatDuration } from '../lib/media';
import { trackEvent } from '../lib/analytics';

function usePreviewBox() {
  const boxRef = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState({ w: 104, h: 50 });
  useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const update = () => {
      const cs = getComputedStyle(el);
      const w = el.clientWidth - parseFloat(cs.paddingLeft || '0') - parseFloat(cs.paddingRight || '0');
      const h = el.clientHeight - parseFloat(cs.paddingTop || '0') - parseFloat(cs.paddingBottom || '0');
      const nw = Math.max(8, w);
      const nh = Math.max(8, h);
      setBox((prev) => (Math.abs(prev.w - nw) < 0.5 && Math.abs(prev.h - nh) < 0.5 ? prev : { w: nw, h: nh }));
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return { boxRef, box };
}

function shapeRadiusCss(
  cell: { shape: ShapeSpec },
  w: number,
  h: number,
  minDim: number,
): string | number {
  const kind = cell.shape?.kind ?? 'round';
  if (kind === 'ellipse') return '50%';
  if (kind === 'pill') return '999px';
  if (kind === 'round') return Math.max(2, Math.min(w, h) * (cell.shape.radius ?? 0.055) * 0.9);
  if (kind === 'rect') return 2;
  return Math.min(8, Math.max(3, minDim * 0.14));
}

function PreviewCells({
  cells,
  fitW,
  fitH,
  active,
  boxRef,
}: {
  cells: CustomPresetCell[];
  fitW: number;
  fitH: number;
  active: boolean;
  boxRef: React.RefObject<HTMLDivElement | null>;
}) {
  return (
    <div className={`preset-preview${active ? ' is-active' : ''}`} ref={boxRef}>
      <div className="preset-preview-inner" style={{ width: fitW, height: fitH }}>
        {cells.map((c, i) => (
          <span
            key={i}
            className="preset-preview-cell"
            style={{
              left: `${c.x * 100}%`,
              top: `${c.y * 100}%`,
              width: `${c.w * 100}%`,
              height: `${c.h * 100}%`,
              borderRadius: shapeRadiusCss(c, c.w * fitW, c.h * fitH, Math.min(fitW, fitH)),
              transform: c.rotation ? `rotate(${c.rotation}deg)` : undefined,
            }}
          />
        ))}
      </div>
    </div>
  );
}

const PresetPreview = memo(function PresetPreview({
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
  const { boxRef, box } = usePreviewBox();
  const cells = useMemo(() => {
    const a = Math.max(0.2, aspect || 1);
    const fitW = Math.max(4, Math.min(box.w, box.h * a));
    const fitH = Math.max(4, fitW / a);
    const generated = generateLayout(presetId, Math.max(1, Math.min(24, count)), a);
    return { fitW, fitH, generated };
  }, [presetId, count, aspect, box.w, box.h]);

  return (
    <PreviewCells
      cells={cells.generated}
      fitW={cells.fitW}
      fitH={cells.fitH}
      active={active}
      boxRef={boxRef}
    />
  );
});

const CustomPresetPreview = memo(function CustomPresetPreview({
  cells,
  aspect,
  active,
}: {
  cells: CustomPresetCell[];
  aspect: number;
  active: boolean;
}) {
  const { boxRef, box } = usePreviewBox();
  const dims = useMemo(() => {
    const a = Math.max(0.2, aspect || 1);
    const fitW = Math.max(4, Math.min(box.w, box.h * a));
    const fitH = Math.max(4, fitW / a);
    return { fitW, fitH };
  }, [aspect, box.w, box.h]);
  return <PreviewCells cells={cells} fitW={dims.fitW} fitH={dims.fitH} active={active} boxRef={boxRef} />;
});

function insertMediaAsset(assetId: string) {
  const st = useEditorStore.getState();
  const tNow = st.mode === 'motion' ? st.playhead : 0;
  const scene = evaluateScene(st.project, tNow);
  const selected = st.selectedCellIds.find((id) => scene.cells.some((c) => c.cellId === id));
  if (selected) {
    st.replaceCellMedia(selected, assetId);
    return;
  }
  const empty = scene.cells.find((c) => !st.project.cells[c.cellId]?.mediaId);
  if (empty) {
    st.replaceCellMedia(empty.cellId, assetId);
    st.selectCell(empty.cellId);
    return;
  }
  st.addCellWithMedia(assetId, null);
}

function MediaTile({
  asset,
  onInsert,
  onContextMenu,
}: {
  asset: MediaAsset;
  onInsert: () => void;
  onContextMenu: (e: React.MouseEvent) => void;
}) {
  const { t } = useT();
  const [hover, setHover] = useState(false);
  const insert = onInsert;

  return (
    <div
      className={`media-tile${hover ? ' is-hover' : ''}`}
      role="button"
      tabIndex={0}
      draggable
      title={`${asset.name} · ${t('media.hint')}`}
      onPointerEnter={() => setHover(true)}
      onPointerLeave={() => setHover(false)}
      onContextMenu={onContextMenu}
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
          <>
            <img src={asset.url} alt={asset.name} draggable={false} />
            {asset.live && (
              <span className="media-badge media-badge-live">
                <span className="live-dot" />
                LIVE
                {asset.live.duration ? ` · ${formatDuration(asset.live.duration)}` : ''}
              </span>
            )}
          </>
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
  const [ctxMenu, setCtxMenu] = useState<{ assetId: string; x: number; y: number } | null>(null);
  const ctxRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const reset = () => setDragOver(false);
    const start = () => setDragOver(true);
    window.addEventListener('collagen:external-drag-start', start);
    window.addEventListener('collagen:external-drag-end', reset);
    return () => {
      window.removeEventListener('collagen:external-drag-start', start);
      window.removeEventListener('collagen:external-drag-end', reset);
    };
  }, []);

  useEffect(() => {
    if (!ctxMenu) return;
    const onDown = (e: PointerEvent) => {
      if (!ctxRef.current?.contains(e.target as Node)) setCtxMenu(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setCtxMenu(null);
    };
    window.addEventListener('pointerdown', onDown, true);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('keydown', onKey);
    };
  }, [ctxMenu]);

  const onFiles = (files: File[]) => {
    if (files.length === 0) return;
    void importAndPlaceFiles(files).catch(() => {
      /* ошибка импорта уже обработана */
    });
  };

  const insertAsset = (assetId: string) => {
    setCtxMenu(null);
    insertMediaAsset(assetId);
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
              <MediaTile
                key={asset.id}
                asset={asset}
                onInsert={() => insertMediaAsset(asset.id)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  setCtxMenu({
                    assetId: asset.id,
                    x: Math.max(8, Math.min(e.clientX, window.innerWidth - 232)),
                    y: Math.max(8, Math.min(e.clientY, window.innerHeight - 96)),
                  });
                }}
              />
            ))}
          </div>
          <p className="panel-footnote">{t('media.hint')}</p>
        </>
      )}

      {ctxMenu &&
        createPortal(
          <div
            ref={ctxRef}
            className="context-menu"
            role="menu"
            style={{ left: ctxMenu.x, top: ctxMenu.y }}
            onPointerDown={(e) => e.stopPropagation()}
            onContextMenu={(e) => e.preventDefault()}
          >
            <button
              type="button"
              className="ctx-item"
              role="menuitem"
              onClick={() => insertAsset(ctxMenu.assetId)}
            >
              <ImagePlus size={15} />
              <span>{t('ctx.insert')}</span>
            </button>
            <div className="ctx-divider" />
            <button
              type="button"
              className="ctx-item is-danger"
              role="menuitem"
              onClick={() => {
                const id = ctxMenu.assetId;
                setCtxMenu(null);
                useEditorStore.getState().removeMediaAsset(id);
              }}
            >
              <Trash2 size={15} />
              <span>{t('media.remove')}</span>
            </button>
          </div>,
          document.body,
        )}
    </div>
  );
}

function LayoutPanel() {
  const { t } = useT();
  const project = useEditorStore((s) => s.project);
  const mode = useEditorStore((s) => s.mode);
  const playhead = useEditorStore((s) => (s.playing ? 0 : s.playhead));
  const applyPreset = useEditorStore((s) => s.applyPreset);
  const applyCustomPreset = useEditorStore((s) => s.applyCustomPreset);
  const clearActiveCustomPreset = useEditorStore((s) => s.clearActiveCustomPreset);
  const setCellCount = useEditorStore((s) => s.setCellCount);
  const resetLayoutToPreset = useEditorStore((s) => s.resetLayoutToPreset);
  const showToast = useEditorStore((s) => s.showToast);
  const customPresets = useCustomPresetsStore((s) => s.presets);
  const addCustomPreset = useCustomPresetsStore((s) => s.addPreset);
  const removeCustomPreset = useCustomPresetsStore((s) => s.removePreset);

  const [saveOpen, setSaveOpen] = useState(false);
  const [saveName, setSaveName] = useState('');
  const saveInputRef = useRef<HTMLInputElement>(null);

  const time = mode === 'motion' ? playhead : 0;
  const scene = useMemo(() => evaluateScene(project, time), [project, time]);
  const keyAt = findKeyAt(project.layoutKeys, time, KEY_EPS);
  const count = keyAt
    ? keyAt.cells.length
    : scene.cells.filter((c) => c.opacity > 0.02).length;
  const aspect = scene.canvasAspect;
  const previewCount = count > 0 ? count : 4;
  const activeCustomId = project.activeCustomPresetId ?? null;
  const activeCustom = activeCustomId ? customPresets.find((p) => p.id === activeCustomId) ?? null : null;

  const openSaveDialog = () => {
    if (count <= 0) return;
    setSaveName('');
    setSaveOpen(true);
    window.setTimeout(() => {
      saveInputRef.current?.focus();
      saveInputRef.current?.select();
    }, 40);
  };

  const closeSaveDialog = () => setSaveOpen(false);

  useEffect(() => {
    if (!saveOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setSaveOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [saveOpen]);

  const commitSavePreset = () => {
    const current = evaluateScene(project, mode === 'motion' ? playhead : 0);
    if (current.cells.length === 0) return;
    const cells: CustomPresetCell[] = current.cells.map((c) => ({
      x: c.x,
      y: c.y,
      w: c.w,
      h: c.h,
      shape: { ...c.shape },
      opacity: 1,
      ...(c.rotation != null ? { rotation: c.rotation } : {}),
    }));
    const n = customPresets.length + 1;
    const name = saveName.trim() || `${t('layout.custom')} ${n}`;
    addCustomPreset({ name, aspect: current.canvasAspect, cells });
    trackEvent('feature_used', { feature: 'custom_preset' });
    showToast(t('layout.presetSaved'), 'success');
    setSaveOpen(false);
  };

  return (
    <div className="panel-content">
      <div className="layout-card">
        <div className="count-row">
          <div>
            <div className="panel-label">{t('layout.count')}</div>
            <div className="count-hint">
              {activeCustom
                ? t('layout.activeCustom', { name: activeCustom.name })
                : project.layoutManual
                  ? t('layout.manual')
                  : t('layout.presets')}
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
        {(project.layoutManual || activeCustom) && (
          <div className="manual-row">
            <span className="manual-badge">
              <SlidersHorizontal size={12} />
              {activeCustom ? t('layout.activeCustom', { name: activeCustom.name }) : t('layout.manual')}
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
          const active = !activeCustom && project.presetId === preset.id;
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

      <div className="custom-presets-head">
        <span className="panel-label">{t('layout.custom')}</span>
        <button type="button" className="btn-soft btn-small" disabled={count === 0} onClick={openSaveDialog}>
          <Save size={13} />
          <span>{t('layout.savePreset')}</span>
        </button>
      </div>

      {customPresets.length === 0 ? (
        <p className="panel-footnote custom-presets-empty">{t('layout.customEmpty')}</p>
      ) : (
        <div className="preset-grid custom-preset-grid">
          {customPresets.map((preset: CustomPreset) => {
            const active = activeCustomId === preset.id;
            return (
              <div key={preset.id} className="custom-preset-item">
                <button
                  type="button"
                  className={`preset-card${active ? ' is-active' : ''}`}
                  onClick={() => applyCustomPreset(preset)}
                  title={preset.name}
                >
                  <CustomPresetPreview cells={preset.cells} aspect={preset.aspect} active={active} />
                  <span className="preset-name">{preset.name}</span>
                </button>
                <button
                  type="button"
                  className="custom-preset-delete"
                  title={t('layout.deletePreset')}
                  aria-label={t('layout.deletePreset')}
                  onClick={(e) => {
                    e.stopPropagation();
                    removeCustomPreset(preset.id);
                    clearActiveCustomPreset(preset.id);
                  }}
                >
                  <X size={12} />
                </button>
              </div>
            );
          })}
        </div>
      )}

      {saveOpen &&
        createPortal(
          <div
            className="modal-backdrop save-preset-backdrop"
            onPointerDown={(e) => {
              if (e.target === e.currentTarget) closeSaveDialog();
            }}
          >
            <div className="save-preset-dialog" role="dialog" aria-modal="true" aria-label={t('layout.savePresetTitle')}>
              <div className="save-preset-head">
                <span className="save-preset-icon">
                  <Save size={16} />
                </span>
                <h3>{t('layout.savePresetTitle')}</h3>
              </div>
              <label className="field-label" htmlFor="custom-preset-name">
                {t('layout.savePresetName')}
              </label>
              <input
                id="custom-preset-name"
                ref={saveInputRef}
                className="save-preset-input"
                value={saveName}
                maxLength={48}
                placeholder={t('layout.savePresetPlaceholder')}
                onChange={(e) => setSaveName(e.target.value)}
                onKeyDown={(e) => {
                  e.stopPropagation();
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    commitSavePreset();
                  } else if (e.key === 'Escape') {
                    e.preventDefault();
                    closeSaveDialog();
                  }
                }}
              />
              <div className="save-preset-actions">
                <button type="button" className="btn-soft" onClick={closeSaveDialog}>
                  {t('action.cancel')}
                </button>
                <button type="button" className="btn-primary" onClick={commitSavePreset}>
                  <Save size={14} />
                  <span>{t('layout.save')}</span>
                </button>
              </div>
            </div>
          </div>,
          document.body,
        )}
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
