export type ShortcutActionId =
  | 'playPause'
  | 'addKey'
  | 'undo'
  | 'redo'
  | 'export'
  | 'deleteCell'
  | 'deselect';

export type Keybindings = Record<ShortcutActionId, string>;

export interface ShortcutDef {
  id: ShortcutActionId;
  defaultBinding: string;
  labelKey: string;
  hintKey: string;
}

export const SHORTCUTS: ShortcutDef[] = [
  {
    id: 'playPause',
    defaultBinding: 'Space',
    labelKey: 'shortcut.playPause',
    hintKey: 'shortcut.playPauseHint',
  },
  {
    id: 'addKey',
    defaultBinding: 'KeyK',
    labelKey: 'shortcut.addKey',
    hintKey: 'shortcut.addKeyHint',
  },
  { id: 'undo', defaultBinding: 'Mod+KeyZ', labelKey: 'shortcut.undo', hintKey: 'shortcut.undoHint' },
  {
    id: 'redo',
    defaultBinding: 'Mod+Shift+KeyZ',
    labelKey: 'shortcut.redo',
    hintKey: 'shortcut.redoHint',
  },
  { id: 'export', defaultBinding: 'Mod+KeyE', labelKey: 'shortcut.export', hintKey: 'shortcut.exportHint' },
  {
    id: 'deleteCell',
    defaultBinding: 'Delete',
    labelKey: 'shortcut.deleteCell',
    hintKey: 'shortcut.deleteCellHint',
  },
  {
    id: 'deselect',
    defaultBinding: 'Escape',
    labelKey: 'shortcut.deselect',
    hintKey: 'shortcut.deselectHint',
  },
];

export const DEFAULT_KEYBINDINGS: Keybindings = SHORTCUTS.reduce((acc, s) => {
  acc[s.id] = s.defaultBinding;
  return acc;
}, {} as Keybindings);

export function resolveKeybindings(bindings?: Partial<Keybindings> | null): Keybindings {
  return { ...DEFAULT_KEYBINDINGS, ...(bindings ?? {}) };
}

export function getBinding(bindings: Partial<Keybindings> | null | undefined, id: ShortcutActionId): string {
  return (bindings && bindings[id]) || DEFAULT_KEYBINDINGS[id];
}

const MODIFIER_CODES = new Set([
  'ControlLeft',
  'ControlRight',
  'ShiftLeft',
  'ShiftRight',
  'AltLeft',
  'AltRight',
  'MetaLeft',
  'MetaRight',
  'OSLeft',
  'OSRight',
  'CapsLock',
  'Fn',
  'FnLock',
]);

interface ComboEvent {
  code: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}

/** Canonical combo string, e.g. "Mod+Shift+KeyZ", "Space", "KeyK". */
export function eventToCombo(e: ComboEvent): string | null {
  const code = e.code;
  if (!code || MODIFIER_CODES.has(code)) return null;
  const parts: string[] = [];
  if (e.ctrlKey || e.metaKey) parts.push('Mod');
  if (e.altKey) parts.push('Alt');
  if (e.shiftKey) parts.push('Shift');
  parts.push(code);
  return parts.join('+');
}

export function matchesCombo(e: ComboEvent, binding: string | undefined): boolean {
  if (!binding) return false;
  return eventToCombo(e) === binding;
}

function isMacPlatform(): boolean {
  if (typeof navigator === 'undefined') return false;
  const s = `${navigator.platform || ''} ${navigator.userAgent || ''}`;
  return /Mac|iPhone|iPad|iPod/i.test(s);
}

const CODE_LABELS: Record<string, string> = {
  Space: 'Space',
  Escape: 'Esc',
  Delete: 'Delete',
  Backspace: 'Backspace',
  Enter: 'Enter',
  NumpadEnter: 'Enter',
  Tab: 'Tab',
  ArrowUp: '↑',
  ArrowDown: '↓',
  ArrowLeft: '←',
  ArrowRight: '→',
  Minus: '-',
  Equal: '=',
  BracketLeft: '[',
  BracketRight: ']',
  Backslash: '\\',
  Semicolon: ';',
  Quote: "'",
  Comma: ',',
  Period: '.',
  Slash: '/',
  Backquote: '`',
  Insert: 'Insert',
  Home: 'Home',
  End: 'End',
  PageUp: 'PageUp',
  PageDown: 'PageDown',
};

export function keyCodeLabel(code: string): string {
  if (CODE_LABELS[code]) return CODE_LABELS[code];
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  if (/^Digit[0-9]$/.test(code)) return code.slice(5);
  if (/^Numpad[0-9]$/.test(code)) return `Num ${code.slice(6)}`;
  if (/^F\d{1,2}$/.test(code)) return code;
  return code;
}

export function formatBinding(binding: string | undefined): string {
  if (!binding) return '—';
  const mac = isMacPlatform();
  return binding
    .split('+')
    .map((part) => {
      if (part === 'Mod') return mac ? '⌘' : 'Ctrl';
      if (part === 'Alt') return mac ? '⌥' : 'Alt';
      if (part === 'Shift') return mac ? '⇧' : 'Shift';
      return keyCodeLabel(part);
    })
    .join(mac ? ' ' : ' + ');
}

export function findConflict(
  bindings: Partial<Keybindings> | null | undefined,
  actionId: ShortcutActionId,
  binding: string,
): ShortcutActionId | null {
  const resolved = resolveKeybindings(bindings);
  for (const def of SHORTCUTS) {
    if (def.id !== actionId && resolved[def.id] === binding) return def.id;
  }
  return null;
}
