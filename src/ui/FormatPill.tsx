import { useEffect, useRef, useState } from 'react';
import { ChevronDown, KeyRound, RotateCw } from 'lucide-react';
import type { Project } from '../domain/types';
import { ASPECT_PRESETS, aspectLabel } from '../domain/defaults';
import { useEditorStore } from '../state/editorStore';
import { evaluateScene } from '../domain';
import { useT } from '../i18n';

const SWATCHES = [
  '#f2efe8',
  '#111112',
  '#ff7a59',
  '#d6ff4f',
  '#b9c7ff',
  '#ffd4df',
  '#1e3a2f',
  '#ffffff',
];

function AspectGlyph({ aspect }: { aspect: number }) {
  const maxW = 26;
  const maxH = 18;
  let w = maxW;
  let h = w / (aspect || 1);
  if (h > maxH) {
    h = maxH;
    w = h * (aspect || 1);
  }
  return (
    <span className="aspect-glyph" aria-hidden="true">
      <span style={{ width: w, height: h }} />
    </span>
  );
}

function AspectGrid({
  value,
  onPick,
}: {
  value: number;
  onPick: (aspect: number) => void;
}) {
  const { t } = useT();
  return (
    <div className="aspect-grid">
      {ASPECT_PRESETS.map((p) => {
        const aspect = p.w / p.h;
        const active = Math.abs(value - aspect) < 0.02;
        return (
          <button
            key={p.id}
            type="button"
            className={`aspect-option${active ? ' is-active' : ''}`}
            onClick={() => onPick(aspect)}
          >
            <AspectGlyph aspect={aspect} />
            <span className="aspect-option-text">
              <strong>
                {p.w}:{p.h}
              </strong>
              <small>{t(p.labelKey as Parameters<typeof t>[0])}</small>
            </span>
          </button>
        );
      })}
    </div>
  );
}

function normalizeHex(color: string): string {
  if (/^#[0-9a-fA-F]{6}$/.test(color)) return color;
  if (/^#[0-9a-fA-F]{3}$/.test(color)) {
    return `#${color[1]}${color[1]}${color[2]}${color[2]}${color[3]}${color[3]}`;
  }
  return '#f2efe8';
}

function BackgroundPicker({ project }: { project: Project }) {
  const { t } = useT();
  const mode = useEditorStore((s) => s.mode);
  const playhead = useEditorStore((s) => (s.playing ? 0 : s.playhead));
  const setBackground = useEditorStore((s) => s.setBackground);
  const scene = evaluateScene(project, mode === 'motion' ? playhead : 0);
  const current = scene.background.toLowerCase();
  const isPreset = SWATCHES.some((s) => s.toLowerCase() === current);
  return (
    <div className="popover-section">
      <div className="popover-label">{t('format.background')}</div>
      <div className="swatch-row">
        {SWATCHES.map((c) => (
          <button
            key={c}
            type="button"
            className={`swatch${current === c.toLowerCase() ? ' is-active' : ''}`}
            style={{ backgroundColor: c }}
            aria-label={c}
            onClick={() => setBackground(c)}
          />
        ))}
        <label
          className={`swatch swatch-custom${!isPreset ? ' is-active' : ''}`}
          title={t('format.background')}
          style={!isPreset ? { backgroundColor: scene.background } : undefined}
        >
          <input
            type="color"
            value={normalizeHex(scene.background)}
            onChange={(e) => setBackground(e.target.value)}
          />
          {isPreset && <span className="swatch-custom-plus">+</span>}
        </label>
      </div>
    </div>
  );
}

/** Full popover content subscribes to the whole project only while open. */
function FormatPopover() {
  const { t } = useT();
  const project = useEditorStore((s) => s.project);
  const mode = useEditorStore((s) => s.mode);
  const playhead = useEditorStore((s) => (s.playing ? 0 : s.playhead));
  const setFrameAspect = useEditorStore((s) => s.setFrameAspect);
  const setCanvasAspect = useEditorStore((s) => s.setCanvasAspect);

  const scene = evaluateScene(project, mode === 'motion' ? playhead : 0);
  const frameAspect = project.frameAspect;
  const canvasAspect = scene.canvasAspect;

  return (
    <div className="popover format-popover" role="dialog" aria-label={t('format.frame')}>
      {mode === 'still' ? (
        <div className="popover-section">
          <div className="popover-label-row">
            <div className="popover-label">{t('format.frame')}</div>
            <button
              type="button"
              className="popover-rotate-btn"
              title={t('format.rotateFrame')}
              onClick={() => setFrameAspect(1 / frameAspect)}
            >
              <RotateCw size={13} />
              <span>{t('format.orientation')}</span>
            </button>
          </div>
          <AspectGrid value={frameAspect} onPick={(a) => setFrameAspect(a)} />
        </div>
      ) : (
        <>
          <div className="popover-section">
            <div className="popover-label-row">
              <div className="popover-label">{t('format.frame')}</div>
              <button
                type="button"
                className="popover-rotate-btn"
                title={t('format.rotateFrame')}
                onClick={() => setFrameAspect(1 / frameAspect)}
              >
                <RotateCw size={13} />
                <span>{t('format.orientation')}</span>
              </button>
            </div>
            <p className="popover-hint">{t('format.frameHint')}</p>
            <AspectGrid value={frameAspect} onPick={(a) => setFrameAspect(a)} />
          </div>
          <div className="popover-section">
            <div className="popover-label-row">
              <div className="popover-label">
                {t('format.canvas')}
                <span className="keyed-badge" title={t('format.canvasHint')}>
                  <KeyRound size={12} />
                </span>
              </div>
              <button
                type="button"
                className="popover-rotate-btn"
                title={t('format.rotateCanvas')}
                onClick={() => setCanvasAspect(1 / canvasAspect)}
              >
                <RotateCw size={13} />
                <span>{t('format.orientation')}</span>
              </button>
            </div>
            <p className="popover-hint">{t('format.canvasHint')}</p>
            <AspectGrid value={canvasAspect} onPick={(a) => setCanvasAspect(a)} />
          </div>
        </>
      )}
      <BackgroundPicker project={project} />
    </div>
  );
}

export function FormatPill() {
  const { t } = useT();
  const mode = useEditorStore((s) => s.mode);
  const frameAspect = useEditorStore((s) => s.project.frameAspect);
  const canvasAspect = useEditorStore((s) =>
    evaluateScene(s.project, s.mode === 'motion' ? (s.playing ? 0 : s.playhead) : 0).canvasAspect,
  );
  const setFrameAspect = useEditorStore((s) => s.setFrameAspect);
  const setCanvasAspect = useEditorStore((s) => s.setCanvasAspect);
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('pointerdown', onDown, true);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const pillText =
    mode === 'motion'
      ? t('format.framePill', { ratio: aspectLabel(frameAspect) })
      : aspectLabel(frameAspect);
  const quickAspect = mode === 'motion' ? canvasAspect : frameAspect;
  const canQuickRotate = Math.abs(quickAspect - 1) > 0.015;

  return (
    <div className="format-pill-wrap" ref={rootRef}>
      <div className="format-pill-group">
        <button
          type="button"
          className={`format-pill${open ? ' is-open' : ''}`}
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
        >
          <AspectGlyph aspect={frameAspect} />
          <span>{pillText}</span>
          <ChevronDown size={14} />
        </button>
        <button
          type="button"
          className="format-orientation-btn"
          title={`${t('format.orientation')} — ${t('format.orientationHint')}`}
          aria-label={t('format.orientation')}
          disabled={!canQuickRotate}
          onClick={() => {
            if (mode === 'motion') setCanvasAspect(1 / canvasAspect);
            else setFrameAspect(1 / frameAspect);
          }}
        >
          <RotateCw size={15} />
        </button>
      </div>

      {open && <FormatPopover />}
    </div>
  );
}
