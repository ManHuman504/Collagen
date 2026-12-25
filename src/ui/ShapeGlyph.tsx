import type { ShapeSpec } from '../domain/types';
import { BUILTIN_SHAPE_PATHS } from '../domain';

interface ShapeGlyphProps {
  shape: ShapeSpec;
  size?: number;
  className?: string;
}

function ScalePath({ d, viewBox }: { d: string; viewBox: [number, number, number, number] }) {
  const [vx, vy, vw, vh] = viewBox;
  const sx = 100 / (vw || 100);
  const sy = 100 / (vh || 100);
  return (
    <path
      d={d}
      fill="currentColor"
      fillRule="evenodd"
      clipRule="evenodd"
      transform={`translate(${-vx * sx} ${-vy * sy}) scale(${sx} ${sy})`}
    />
  );
}

export function ShapeGlyph({ shape, size = 22, className }: ShapeGlyphProps) {
  const kind = shape.kind;
  const r = Math.max(0, Math.min(0.5, shape.radius ?? 0.055));
  const radius = Math.max(0, Math.min(50, (r / 0.5) * 44));

  let content: React.ReactNode = null;
  if (kind === 'rect') {
    content = <rect x="10" y="10" width="80" height="80" rx="3" fill="currentColor" />;
  } else if (kind === 'round') {
    content = <rect x="10" y="10" width="80" height="80" rx={Math.max(3, radius)} fill="currentColor" />;
  } else if (kind === 'ellipse') {
    content = <circle cx="50" cy="50" r="40" fill="currentColor" />;
  } else if (kind === 'pill') {
    content = <rect x="8" y="22" width="84" height="56" rx="28" fill="currentColor" />;
  } else if (kind === 'custom' && shape.path) {
    const vb: [number, number, number, number] = shape.viewBox ?? [0, 0, 100, 100];
    content = <ScalePath d={shape.path} viewBox={vb} />;
  } else {
    const def = BUILTIN_SHAPE_PATHS[kind as keyof typeof BUILTIN_SHAPE_PATHS];
    if (def) {
      content = <ScalePath d={def.d} viewBox={def.viewBox} />;
    } else {
      content = <rect x="10" y="10" width="80" height="80" rx="8" fill="currentColor" />;
    }
  }

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 100 100"
      className={className}
      aria-hidden="true"
      focusable="false"
    >
      {content}
    </svg>
  );
}
