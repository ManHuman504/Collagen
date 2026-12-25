import { useState } from 'react';

type ResizeDirection =
  | 'East'
  | 'North'
  | 'NorthEast'
  | 'NorthWest'
  | 'South'
  | 'SouthEast'
  | 'SouthWest'
  | 'West';

const HANDLES: { dir: ResizeDirection; cls: string }[] = [
  { dir: 'North', cls: 'win-edge-n' },
  { dir: 'South', cls: 'win-edge-s' },
  { dir: 'East', cls: 'win-edge-e' },
  { dir: 'West', cls: 'win-edge-w' },
  { dir: 'NorthWest', cls: 'win-edge-nw' },
  { dir: 'NorthEast', cls: 'win-edge-ne' },
  { dir: 'SouthWest', cls: 'win-edge-sw' },
  { dir: 'SouthEast', cls: 'win-edge-se' },
];

function isTauri(): boolean {
  try {
    return typeof window !== 'undefined' && ('__TAURI_INTERNALS__' in window || '__TAURI__' in window);
  } catch {
    return false;
  }
}

/** Invisible resize grips for the frameless Tauri window. */
export function WindowResizeHandles() {
  const [tauri] = useState(isTauri);
  if (!tauri) return null;
  return (
    <div className="window-resize-layer" aria-hidden="true">
      {HANDLES.map((h) => (
        <div
          key={h.dir}
          className={`win-resize ${h.cls}`}
          onPointerDown={(e) => {
            if (e.button !== 0) return;
            e.preventDefault();
            e.stopPropagation();
            void import('@tauri-apps/api/window')
              .then(({ getCurrentWindow }) => getCurrentWindow().startResizeDragging(h.dir))
              .catch(() => undefined);
          }}
        />
      ))}
    </div>
  );
}
