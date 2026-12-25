import { useEffect, useRef, useState } from 'react';
import {
  ArrowUpFromLine,
  Check,
  Image as ImageIcon,
  LoaderCircle,
  Play,
  Plus,
  Redo2,
  Settings2,
  Undo2,
} from 'lucide-react';
import { useEditorStore } from '../state/editorStore';
import { useT } from '../i18n';
import { usePreferencesStore } from '../state/preferencesStore';
import { useSaveStatus, clearMediaStore } from '../state/persistence';
import { LogoMark } from './Logo';
import { FormatPill } from './FormatPill';

export function TopBar() {
  const { t } = useT();
  const project = useEditorStore((s) => s.project);
  const mode = useEditorStore((s) => s.mode);
  const pastLen = useEditorStore((s) => s.past.length);
  const futureLen = useEditorStore((s) => s.future.length);
  const setMode = useEditorStore((s) => s.setMode);
  const undo = useEditorStore((s) => s.undo);
  const redo = useEditorStore((s) => s.redo);
  const setExportOpen = useEditorStore((s) => s.setExportOpen);
  const setPreferencesOpen = useEditorStore((s) => s.setPreferencesOpen);
  const renameProject = useEditorStore((s) => s.renameProject);
  const resetProject = useEditorStore((s) => s.resetProject);
  const openPrefsSection = usePreferencesStore((s) => s.openSection);
  const saveStatus = useSaveStatus((s) => s.status);

  const [menuOpen, setMenuOpen] = useState(false);
  const [editingName, setEditingName] = useState(false);
  const [draft, setDraft] = useState(project.name);
  const menuRef = useRef<HTMLDivElement>(null);
  const nameInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!editingName) setDraft(project.name);
  }, [project.name, editingName]);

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
    if (next !== project.name) renameProject(next);
  };

  const cancelName = () => {
    setDraft(project.name);
    setEditingName(false);
  };

  const handleNew = () => {
    setMenuOpen(false);
    const dirty =
      project.media.length > 0 ||
      project.layoutKeys.length > 1 ||
      project.layoutKeys.some((k) => k.cells.length > 0) ||
      !!project.name;
    if (dirty && !window.confirm(t('newProject.confirm'))) return;
    useEditorStore.getState().resetProject();
    void clearMediaStore();
  };

  const displayName = draft || t('project.untitled');
  const inputCh = Math.min(34, Math.max(10, displayName.length + 1));

  return (
    <header className="topbar">
      <div className="topbar-left">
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
                  openPrefsSection('general');
                  setPreferencesOpen(true);
                }}
              >
                <Settings2 size={16} />
                <span>{t('menu.preferences')}</span>
              </button>
              <div className="menu-divider" />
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

        <span className="topbar-slash">/</span>
        <input
          ref={nameInputRef}
          className="project-name-input"
          style={{ width: `${inputCh}ch` }}
          value={editingName ? draft : project.name}
          placeholder={t('project.untitled')}
          spellCheck={false}
          maxLength={64}
          onFocus={(e) => {
            setEditingName(true);
            setDraft(project.name);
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
            className={`save-status${saveStatus === 'saving' ? ' is-saving' : ''}`}
            title={saveStatus === 'saving' ? t('status.saving') : t('status.saved')}
          >
            {saveStatus === 'saving' ? <LoaderCircle size={12} /> : <Check size={12} />}
            <span>{saveStatus === 'saving' ? t('status.saving') : t('status.saved')}</span>
          </span>
        )}
      </div>

      <div className="topbar-center">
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

      <div className="topbar-right">
        <button
          type="button"
          className="icon-btn"
          title={`${t('action.undo')} · Ctrl+Z`}
          aria-label={t('action.undo')}
          disabled={pastLen === 0}
          onClick={undo}
        >
          <Undo2 size={17} />
        </button>
        <button
          type="button"
          className="icon-btn"
          title={`${t('action.redo')} · Ctrl+Shift+Z`}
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
      </div>
    </header>
  );
}
