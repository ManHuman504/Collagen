import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowUpFromLine,
  Check,
  CircleAlert,
  Copy,
  ExternalLink,
  Heart,
  Image as ImageIcon,
  LoaderCircle,
  Minus,
  Play,
  Plus,
  Redo2,
  Settings2,
  ShieldCheck,
  Sparkles,
  Square,
  Undo2,
  X,
} from 'lucide-react';
import { useEditorStore } from '../state/editorStore';
import { useT } from '../i18n';
import { usePreferencesStore } from '../state/preferencesStore';
import { resolveKeybindings, formatBinding } from '../lib/keybindings';
import { useSaveStatus, clearMediaStore } from '../state/persistence';
import { createEmptyProject } from '../state/projectOps';
import { DEFAULT_FRAME_ASPECT } from '../domain/defaults';
import { useContentModals } from '../state/contentStore';
import { openDonate } from '../lib/support';
import { DONATE_URL } from '../config';
import { LogoMark } from './Logo';
import { FormatPill } from './FormatPill';

function isTauri(): boolean {
  try {
    return typeof window !== 'undefined' && ('__TAURI_INTERNALS__' in window || '__TAURI__' in window);
  } catch {
    return false;
  }
}

async function currentWindow() {
  const { getCurrentWindow } = await import('@tauri-apps/api/window');
  return getCurrentWindow();
}

export function TopBar() {
  const { t } = useT();
  const projectName = useEditorStore((s) => s.project.name);
  const mode = useEditorStore((s) => s.mode);
  const pastLen = useEditorStore((s) => s.past.length);
  const futureLen = useEditorStore((s) => s.future.length);
  const setMode = useEditorStore((s) => s.setMode);
  const undo = useEditorStore((s) => s.undo);
  const redo = useEditorStore((s) => s.redo);
  const setExportOpen = useEditorStore((s) => s.setExportOpen);
  const setPreferencesOpen = useEditorStore((s) => s.setPreferencesOpen);
  const renameProject = useEditorStore((s) => s.renameProject);
  const openPrefsSection = usePreferencesStore((s) => s.openSection);
  const saveStatus = useSaveStatus((s) => s.status);
  const keybindings = usePreferencesStore((s) => s.keybindings);
  const bindings = resolveKeybindings(keybindings);
  const openReleaseNotes = useContentModals((s) => s.openReleaseNotes);
  const openPrivacy = useContentModals((s) => s.openPrivacy);

  const [menuOpen, setMenuOpen] = useState(false);
  const [confirmNewOpen, setConfirmNewOpen] = useState(false);
  const [editingName, setEditingName] = useState(false);
  const [draft, setDraft] = useState(projectName);
  const [tauri] = useState(isTauri);
  const [maximized, setMaximized] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const nameInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!editingName) setDraft(projectName);
  }, [projectName, editingName]);

  useEffect(() => {
    if (!tauri) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    (async () => {
      try {
        const win = await currentWindow();
        const sync = async () => {
          try {
            const m = await win.isMaximized();
            if (!disposed) {
              setMaximized(m);
              document.documentElement.dataset.windowMaximized = m ? 'true' : 'false';
            }
          } catch {
            /* ignore */
          }
        };
        await sync();
        unlisten = await win.onResized(() => {
          void sync();
        });
      } catch {
        /* ignore */
      }
    })();
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [tauri]);

  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (e: PointerEvent) => {
      if (!menuRef.current?.contains(e.target as Node)) setMenuOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenuOpen(false);
    };
    window.addEventListener('pointerdown', onDown, true);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('keydown', onKey);
    };
  }, [menuOpen]);

  const commitName = () => {
    setEditingName(false);
    const next = draft.trim().replace(/\s+/g, ' ');
    if (next !== projectName) renameProject(next);
  };

  const cancelName = () => {
    setDraft(projectName);
    setEditingName(false);
  };

  useEffect(() => {
    if (!confirmNewOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setConfirmNewOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [confirmNewOpen]);

  const startNewProject = async () => {
    setConfirmNewOpen(false);
    useEditorStore.getState().resetProject();
    await clearMediaStore();
  };

  const handleNew = () => {
    setMenuOpen(false);
    const project = useEditorStore.getState().project;
    const blank = createEmptyProject(project.frameAspect);
    const firstKey = project.layoutKeys[0];
    const dirty =
      project.media.length > 0 ||
      project.layoutKeys.length > 1 ||
      project.layoutKeys.some((k) => k.cells.length > 0) ||
      Object.keys(project.cells).length > 0 ||
      Object.keys(project.mediaKeys).length > 0 ||
      project.duration !== blank.duration ||
      project.presetId !== 'auto' ||
      project.layoutManual ||
      !!project.activeCustomPresetId ||
      Math.abs(project.frameAspect - DEFAULT_FRAME_ASPECT) > 1e-6 ||
      !!firstKey?.background && firstKey.background !== blank.layoutKeys[0].background ||
      (!!firstKey && Math.abs(firstKey.canvasAspect - blank.frameAspect) > 1e-6) ||
      !!project.name;
    if (dirty) {
      setConfirmNewOpen(true);
      return;
    }
    void startNewProject();
  };

  const winAction = async (action: 'minimize' | 'toggle' | 'close') => {
    try {
      const win = await currentWindow();
      if (action === 'minimize') await win.minimize();
      else if (action === 'toggle') await win.toggleMaximize();
      else await win.close();
    } catch {
      /* ignore */
    }
  };

  const displayName = draft || t('project.untitled');
  const inputCh = Math.min(34, Math.max(10, displayName.length + 1));

  return (
    <>
    <header
      className="topbar"
      data-tauri-drag-region
      onDoubleClick={(e) => {
        if (!tauri) return;
        const el = e.target as HTMLElement | null;
        if (el?.closest('button, input, a')) return;
        void winAction('toggle');
      }}
    >
      <div className="topbar-left" data-tauri-drag-region>
        <div className="brand-menu-wrap" ref={menuRef}>
          <button
            type="button"
            className={`brand-btn${menuOpen ? ' is-open' : ''}`}
            onClick={() => setMenuOpen((v) => !v)}
            aria-label={t('app.name')}
          >
            <LogoMark size={28} />
            <span className="brand-name">{t('app.name')}</span>
          </button>
          {menuOpen && (
            <div className="popover app-menu" role="menu">
              <button type="button" className="menu-item" role="menuitem" onClick={handleNew}>
                <Plus size={16} />
                <span>{t('menu.new')}</span>
              </button>
              <button
                type="button"
                className="menu-item"
                role="menuitem"
                onClick={() => {
                  setMenuOpen(false);
                  openReleaseNotes();
                }}
              >
                <Sparkles size={16} />
                <span>{t('menu.whatsNew')}</span>
              </button>
              <div className="menu-divider" />
              <button
                type="button"
                className="menu-item"
                role="menuitem"
                onClick={() => {
                  setMenuOpen(false);
                  openPrefsSection('general');
                  setPreferencesOpen(true);
                }}
              >
                <Settings2 size={16} />
                <span>{t('menu.preferences')}</span>
              </button>
              {DONATE_URL && (
                <>
                  <div className="menu-divider" />
                  <button
                    type="button"
                    className="menu-item"
                    role="menuitem"
                    onClick={() => {
                      setMenuOpen(false);
                      openDonate();
                    }}
                  >
                    <Heart size={16} />
                    <span>{t('menu.support')}</span>
                    <ExternalLink size={12} className="menu-item-trailing" />
                  </button>
                </>
              )}
              <button
                type="button"
                className="menu-item"
                role="menuitem"
                onClick={() => {
                  setMenuOpen(false);
                  openPrivacy();
                }}
              >
                <ShieldCheck size={16} />
                <span>{t('menu.privacy')}</span>
              </button>
              <button
                type="button"
                className="menu-item"
                role="menuitem"
                onClick={() => {
                  setMenuOpen(false);
                  openPrefsSection('about');
                  setPreferencesOpen(true);
                }}
              >
                <ImageIcon size={16} />
                <span>{t('menu.about')}</span>
              </button>
            </div>
          )}
        </div>

        <span className="topbar-slash" data-tauri-drag-region>
          /
        </span>
        <input
          ref={nameInputRef}
          className="project-name-input"
          style={{ width: `${inputCh}ch` }}
          value={editingName ? draft : projectName}
          placeholder={t('project.untitled')}
          spellCheck={false}
          maxLength={64}
          onFocus={(e) => {
            setEditingName(true);
            setDraft(projectName);
            requestAnimationFrame(() => e.target.select());
          }}
          onChange={(e) => {
            if (!editingName) setEditingName(true);
            setDraft(e.target.value);
          }}
          onBlur={commitName}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.currentTarget.blur();
            } else if (e.key === 'Escape') {
              cancelName();
              e.currentTarget.blur();
            }
          }}
        />
        {saveStatus !== 'idle' && (
          <span
            className={`save-status${saveStatus === 'saving' ? ' is-saving' : saveStatus === 'error' ? ' is-error' : ''}`}
            title={
              saveStatus === 'saving'
                ? t('status.saving')
                : saveStatus === 'error'
                  ? t('status.error')
                  : t('status.saved')
            }
            role={saveStatus === 'error' ? 'alert' : undefined}
          >
            {saveStatus === 'saving' ? (
              <LoaderCircle size={12} />
            ) : saveStatus === 'error' ? (
              <CircleAlert size={12} />
            ) : (
              <Check size={12} />
            )}
            <span>
              {saveStatus === 'saving'
                ? t('status.saving')
                : saveStatus === 'error'
                  ? t('status.error')
                  : t('status.saved')}
            </span>
          </span>
        )}
      </div>

      <div className="topbar-center" data-tauri-drag-region>
        <div className="mode-switch" role="tablist" aria-label="mode">
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'still'}
            className={mode === 'still' ? 'is-active' : ''}
            onClick={() => setMode('still')}
          >
            <ImageIcon size={15} />
            <span>{t('mode.still')}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'motion'}
            className={mode === 'motion' ? 'is-active' : ''}
            onClick={() => setMode('motion')}
          >
            <Play size={14} fill="currentColor" />
            <span>{t('mode.motion')}</span>
          </button>
        </div>
        <FormatPill />
      </div>

      <div className="topbar-right" data-tauri-drag-region>
        <button
          type="button"
          className="icon-btn"
          title={`${t('action.undo')} · ${formatBinding(bindings.undo)}`}
          aria-label={t('action.undo')}
          disabled={pastLen === 0}
          onClick={undo}
        >
          <Undo2 size={17} />
        </button>
        <button
          type="button"
          className="icon-btn"
          title={`${t('action.redo')} · ${formatBinding(bindings.redo)}`}
          aria-label={t('action.redo')}
          disabled={futureLen === 0}
          onClick={redo}
        >
          <Redo2 size={17} />
        </button>
        <span className="topbar-divider" />
        <button
          type="button"
          className="icon-btn"
          title={t('action.preferences')}
          aria-label={t('action.preferences')}
          onClick={() => {
            openPrefsSection('general');
            setPreferencesOpen(true);
          }}
        >
          <Settings2 size={17} />
        </button>
        <button
          type="button"
          className="btn-primary export-btn"
          onClick={() => setExportOpen(true)}
        >
          <ArrowUpFromLine size={15} />
          <span>{t('action.export')}</span>
        </button>

        {tauri && (
          <div className="window-controls">
            <button
              type="button"
              className="window-btn"
              title={t('window.minimize')}
              aria-label={t('window.minimize')}
              onClick={() => void winAction('minimize')}
            >
              <Minus size={16} />
            </button>
            <button
              type="button"
              className="window-btn"
              title={maximized ? t('window.restore') : t('window.maximize')}
              aria-label={maximized ? t('window.restore') : t('window.maximize')}
              onClick={() => void winAction('toggle')}
            >
              {maximized ? <Copy size={13} /> : <Square size={13} />}
            </button>
            <button
              type="button"
              className="window-btn window-btn-close"
              title={t('window.close')}
              aria-label={t('window.close')}
              onClick={() => void winAction('close')}
            >
              <X size={16} />
            </button>
          </div>
        )}
      </div>
    </header>
    {confirmNewOpen &&
      createPortal(
        <div
          className="modal-backdrop"
          onPointerDown={(e) => {
            if (e.target === e.currentTarget) setConfirmNewOpen(false);
          }}
        >
          <div
            className="confirm-modal"
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="confirm-new-title"
          >
            <div className="confirm-modal-body">
              <span className="confirm-modal-icon">
                <Plus size={18} />
              </span>
              <div>
                <h3 id="confirm-new-title">{t('newProject.title')}</h3>
                <p>{t('newProject.confirm')}</p>
              </div>
            </div>
            <div className="confirm-modal-actions">
              <button
                type="button"
                className="btn-soft"
                onClick={() => setConfirmNewOpen(false)}
              >
                {t('action.cancel')}
              </button>
              <button type="button" className="btn-primary" onClick={() => void startNewProject()}>
                {t('newProject.action')}
              </button>
            </div>
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}
