import { useEffect, useRef, useState } from 'react';
import { Check, Eraser, PenTool, RotateCcw, X } from 'lucide-react';
import { useT } from '../i18n';
import { useEditorStore } from '../state/editorStore';

interface Point {
  x: number;
  y: number;
}

function dist(a: Point, b: Point): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/** Closed Catmull-Rom spline converted to cubic Bezier path data in the 0..100 viewBox. */
function smoothClosedPath(points: Point[]): string {
  const n = points.length;
  if (n < 3) return '';
  const f = (v: number) => Math.round(v * 100) / 100;
  let d = `M ${f(points[0].x)} ${f(points[0].y)}`;
  for (let i = 0; i < n; i += 1) {
    const p0 = points[(i - 1 + n) % n];
    const p1 = points[i];
    const p2 = points[(i + 1) % n];
    const p3 = points[(i + 2) % n];
    const c1x = p1.x + (p2.x - p0.x) / 6;
    const c1y = p1.y + (p2.y - p0.y) / 6;
    const c2x = p2.x - (p3.x - p1.x) / 6;
    const c2y = p2.y - (p3.y - p1.y) / 6;
    d += ` C ${f(c1x)} ${f(c1y)}, ${f(c2x)} ${f(c2y)}, ${f(p2.x)} ${f(p2.y)}`;
  }
  return `${d} Z`;
}

function bounds(points: Point[]) {
  let minX = 100;
  let minY = 100;
  let maxX = 0;
  let maxY = 0;
  for (const p of points) {
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x);
    maxY = Math.max(maxY, p.y);
  }
  return { w: maxX - minX, h: maxY - minY };
}

export function ShapeEditorModal({ cellId, onClose }: { cellId: string; onClose: () => void }) {
  const { t } = useT();
  const [points, setPoints] = useState<Point[]>([]);
  const [drawing, setDrawing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const svgRef = useRef<SVGSVGElement>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);

  const toSvgPoint = (e: React.PointerEvent): Point => {
    const rect = svgRef.current?.getBoundingClientRect();
    if (!rect) return { x: 50, y: 50 };
    const x = ((e.clientX - rect.left) / rect.width) * 100;
    const y = ((e.clientY - rect.top) / rect.height) * 100;
    return { x: Math.max(0, Math.min(100, x)), y: Math.max(0, Math.min(100, y)) };
  };

  const onDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    e.preventDefault();
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
    setError(null);
    setDrawing(true);
    setPoints([toSvgPoint(e)]);
  };

  const onMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!drawing) return;
    const p = toSvgPoint(e);
    setPoints((prev) => {
      const last = prev[prev.length - 1];
      if (last && dist(last, p) < 1.1) return prev;
      return [...prev, p];
    });
  };

  const finish = () => {
    if (drawing) setDrawing(false);
  };

  const path = points.length >= 3 ? smoothClosedPath(points) : '';
  const b = bounds(points);

  const apply = () => {
    if (points.length < 6 || b.w < 12 || b.h < 12) {
      setError(t('shapeEditor.tooShort'));
      return;
    }
    const d = smoothClosedPath(points);
    const st = useEditorStore.getState();
    st.updateCellShape(cellId, { kind: 'custom', path: d, viewBox: [0, 0, 100, 100] });
    st.showToast(t('shapeEditor.applied'), 'success');
    onClose();
  };

  return (
    <div
      className="modal-backdrop info-backdrop"
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="shape-editor-card" role="dialog" aria-modal="true" aria-label={t('shapeEditor.title')}>
        <header className="content-modal-head">
          <div className="content-modal-title">
            <span className="content-modal-icon">
              <PenTool size={18} />
            </span>
            <div>
              <h2>{t('shapeEditor.title')}</h2>
              <p>{t('shapeEditor.hint')}</p>
            </div>
          </div>
          <button type="button" className="icon-btn" aria-label={t('action.close')} onClick={onClose}>
            <X size={18} />
          </button>
        </header>

        <div className="shape-editor-body">
          <div className="shape-editor-stage">
            <svg
              ref={svgRef}
              className="shape-editor-svg"
              viewBox="0 0 100 100"
              preserveAspectRatio="none"
              onPointerDown={onDown}
              onPointerMove={onMove}
              onPointerUp={finish}
              onPointerCancel={finish}
              onPointerLeave={finish}
            >
              <defs>
                <pattern id="se-grid" width="10" height="10" patternUnits="userSpaceOnUse">
                  <path d="M 10 0 L 0 0 0 10" fill="none" stroke="currentColor" strokeOpacity="0.1" strokeWidth="0.35" />
                </pattern>
              </defs>
              <rect x="0" y="0" width="100" height="100" fill="url(#se-grid)" />
              <circle cx="50" cy="50" r="30" fill="none" stroke="currentColor" strokeOpacity="0.09" strokeWidth="0.4" strokeDasharray="2 2" />
              {path && <path d={path} className="shape-editor-fill" />}
              {path && <path d={path} className="shape-editor-outline" />}
              {!path && points.length >= 2 && (
                <polyline
                  points={points.map((p) => `${p.x},${p.y}`).join(' ')}
                  fill="none"
                  className="shape-editor-outline"
                />
              )}
              {points.length > 0 && !drawing && (
                <circle cx={points[0].x} cy={points[0].y} r="1.8" className="shape-editor-start" />
              )}
            </svg>
          </div>
          {error && <div className="shape-editor-error">{error}</div>}
        </div>

        <footer className="content-modal-foot shape-editor-foot">
          <div className="shape-editor-tools">
            <button
              type="button"
              className="btn-soft btn-small"
              disabled={points.length === 0}
              onClick={() => {
                setPoints([]);
                setError(null);
              }}
            >
              <Eraser size={14} />
              <span>{t('shapeEditor.clear')}</span>
            </button>
            <button
              type="button"
              className="btn-soft btn-small"
              disabled={points.length < 2}
              onClick={() => setPoints((prev) => prev.slice(0, -1))}
              title={t('shapeEditor.undoPoint')}
            >
              <RotateCcw size={14} />
            </button>
          </div>
          <div className="shape-editor-actions">
            <button type="button" className="btn-soft" onClick={onClose}>
              {t('shapeEditor.cancel')}
            </button>
            <button type="button" className="btn-primary" onClick={apply} disabled={points.length < 3}>
              <Check size={15} />
              <span>{t('shapeEditor.apply')}</span>
            </button>
          </div>
        </footer>
      </div>
    </div>
  );
}
