import { useCallback, useEffect, useRef, useState } from 'react';
import { getState, setState, useApp } from '../state/store';
import { Viewport } from '../viewport/Viewport';
import { Browser } from './Browser';
import { handleGlobalKey, runCommand } from './commands';
import { Home } from './Home';
import { Icon } from './icons';
import { sketchMenu, viewportMenu } from './menus';
import { CommandPalette, ContextMenu, MiniToolbar, SectionCard, Toasts, ViewButtons, ViewportBadge } from './Overlays';
import { Properties } from './Properties';
import { Ribbon } from './Ribbon';
import { Timeline } from './Timeline';
import { TopBar } from './TopBar';
import { setViewport } from './viewportRef';
import { LibraryPanel } from './Library';
import { ImportDialog, UrlImportPrompt } from './ImportDialog';
import { BomDialog } from './Bom';
import { SubmitDialog } from './CommunitySubmit';
import { importFiles, importFromText } from '../state/importer';
import { CLIP_KIND, isClip, pastePayload, appClipboard } from '../state/clipboard';
import { componentApi } from '../state/components';
import { AgentDiffBadge, AgentPanel } from './agent/AgentPanel';
import { useAgent } from '../agent/state';
import { agentDebug } from '../agent/debug';

function ViewportHost() {
  const ref = useRef<HTMLDivElement>(null);
  const kernelState = useApp((s) => s.kernelState);
  const kernelMessage = useApp((s) => s.kernelMessage);
  const busy = useApp((s) => s.regenBusy);
  useEffect(() => {
    if (!ref.current) return;
    const vp = new Viewport(ref.current);
    vp.onContext = (x, y, target) => {
      const s = getState();
      const items = s.sketch ? sketchMenu() : viewportMenu(target);
      setState({ contextMenu: { x, y, items } });
    };
    setViewport(vp);
    (window as unknown as { __cadgod: unknown }).__cadgod = { vp, getState, setState, components: componentApi, run: runCommand, agent: agentDebug };
    return () => {
      setViewport(null);
      vp.dispose();
    };
  }, []);
  return (
    <div className="viewport" ref={ref}>
      {busy && <div className="busy-bar" />}
      <ViewportBadge />
      <PlacementBadge />
      <ViewButtons />
      <AgentDiffBadge />
      <MiniToolbar />
      <SectionCard />
      {kernelState !== 'ready' && (
        <div className="vp-loading">
          <div className="box" style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 12 }}>
            {kernelState === 'loading' ? <div className="spinner" /> : <Icon name="error" size={28} />}
            <div>{kernelMessage}</div>
          </div>
        </div>
      )}
    </div>
  );
}

function StatusBar() {
  const hint = useApp((s) => s.hint);
  const sel = useApp((s) => s.selection);
  const units = useApp((s) => s.doc?.units ?? 'mm');
  const ms = useApp((s) => s.regen?.ms);
  const kernel = useApp((s) => s.kernelState);
  const mode = useApp((s) => s.mode.kind);
  const sketchSel = useApp((s) => s.sketch?.selection.length ?? 0);
  const count = mode === 'sketch' ? sketchSel : sel.length;
  const defaultHint =
    mode === 'model'
      ? 'Click to select · double-click a face to select its body · right-drag to orbit · middle-drag to pan · wheel to zoom'
      : mode === 'feature'
        ? 'Select in the viewport to add inputs · Enter to confirm · Esc to cancel'
        : '';
  return (
    <div className="statusbar">
      <span className="hint">{hint || defaultHint}</span>
      {count > 0 && (
        <>
          <span>{count} selected</span>
          <span className="sep" />
        </>
      )}
      {ms !== undefined && <span>Rebuild {ms.toFixed(0)} ms</span>}
      <span className="sep" />
      <span>Kernel: {kernel === 'ready' ? 'OpenCascade B-rep' : kernel}</span>
      <span className="sep" />
      <span>Units: {units}</span>
    </div>
  );
}

/** Placement status pill (component placement mode). */
function PlacementBadge() {
  const p = useApp((s) => s.placing);
  if (!p) return null;
  return (
    <div className="vp-badge place">
      <div className="vp-pill">
        <Icon name="place" size={15} />
        <b>{p.label}</b>
        <span style={{ color: 'var(--text-3)' }}>{!p.parts ? 'Building preview…' : p.xf ? (p.onFace ? 'on face' : 'on ground') : 'move over the model or the ground'}</span>
        {p.count > 0 && <span className="count">{p.count} placed</span>}
        <span className="kbd-hints">
          <kbd>R</kbd> rotate <kbd>Tab</kbd> base <kbd>[ ]</kbd> 15° <kbd>Shift</kbd>+click repeat
        </span>
        <button className="btn small" onClick={() => setState({ placing: null, mode: { kind: 'model' }, hint: '' })}>
          {p.count ? 'Done' : 'Cancel'}
        </button>
      </div>
    </div>
  );
}

/** Files dragged over the window. */
function DropOverlay({ active }: { active: boolean }) {
  if (!active) return null;
  return (
    <div className="drop-overlay">
      <div className="drop-box">
        <Icon name="importFile" size={36} />
        <div className="drop-title">Drop to import</div>
        <div className="muted">STEP · IGES · STL · OBJ · 3MF · DXF · BREP · CADGOD — one file or many</div>
      </div>
    </div>
  );
}

function useFileDrop(onFiles: (f: File[]) => void) {
  const [over, setOver] = useState(false);
  useEffect(() => {
    let depth = 0;
    const hasFiles = (e: DragEvent) => !!e.dataTransfer && [...e.dataTransfer.types].includes('Files');
    const enter = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      depth++;
      setOver(true);
    };
    const leave = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      depth = Math.max(0, depth - 1);
      if (!depth) setOver(false);
    };
    const overFn = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    };
    const drop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth = 0;
      setOver(false);
      const files = [...(e.dataTransfer?.files ?? [])];
      if (files.length) onFiles(files);
    };
    window.addEventListener('dragenter', enter);
    window.addEventListener('dragleave', leave);
    window.addEventListener('dragover', overFn);
    window.addEventListener('drop', drop);
    return () => {
      window.removeEventListener('dragenter', enter);
      window.removeEventListener('dragleave', leave);
      window.removeEventListener('dragover', overFn);
      window.removeEventListener('drop', drop);
    };
  }, [onFiles]);
  return over;
}

function Workspace() {
  const [left, setLeft] = useState(true);
  const [right, setRight] = useState(true);
  const aiOpen = useAgent((s) => s.open);
  const aiWidth = useAgent((s) => s.width);
  return (
    <div className={`app${left ? '' : ' no-left'}${right ? '' : ' no-right'}`} style={{ ['--ai-w' as string]: aiOpen ? `${aiWidth}px` : '0px' }}>
      <TopBar />
      <Ribbon />
      <div className="left" style={{ visibility: left ? 'visible' : 'hidden' }}>
        <Browser />
      </div>
      <ViewportHost />
      <LibraryPanel />
      <div className="right" style={{ visibility: right ? 'visible' : 'hidden' }}>
        <Properties />
      </div>
      <AgentPanel />
      <Timeline />
      <StatusBar />
      <button className="icon-btn" style={{ position: 'fixed', left: left ? 'calc(var(--left-w) - 30px)' : 4, top: 'calc(var(--topbar-h) + var(--ribbon-h) + 3px)', zIndex: 20 }} title={left ? 'Hide browser' : 'Show browser'} onClick={() => setLeft(!left)}>
        <Icon name={left ? 'chevronLeft' : 'chevronRight'} size={14} />
      </button>
      <button className="icon-btn" style={{ position: 'fixed', right: right ? 'calc(var(--right-w) + var(--ai-w) - 30px)' : 'calc(var(--ai-w) + 4px)', top: 'calc(var(--topbar-h) + var(--ribbon-h) + 3px)', zIndex: 20 }} title={right ? 'Hide properties' : 'Show properties'} onClick={() => setRight(!right)}>
        <Icon name={right ? 'chevronRight' : 'chevronLeft'} size={14} />
      </button>
    </div>
  );
}

let geometryPaste = false;

export function App() {
  const theme = useApp((s) => s.prefs.theme);
  const showHome = useApp((s) => s.showHome || !s.doc);
  const dialog = useApp((s) => s.dialog);
  const dropping = useFileDrop(useCallback((files: File[]) => void importFiles(files), []));
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Ctrl+Shift+V: the paste event that follows pastes geometry only
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'v') {
        geometryPaste = e.shiftKey;
        return;
      }
      if (getState().showHome) return;
      handleGlobalKey(e);
    };
    window.addEventListener('keydown', onKey);
    const onPaste = async (e: ClipboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
      const dt = e.clipboardData;
      const files = [...(dt?.files ?? [])].filter((f) => !f.type.startsWith('image/'));
      const text = dt?.getData('text/plain') ?? '';
      e.preventDefault();
      if (files.length) return void importFiles(files);
      if (!getState().doc || getState().showHome) return;
      if (text.includes(CLIP_KIND)) {
        try {
          const j = JSON.parse(text);
          if (isClip(j)) return void pastePayload(j, { geometryOnly: geometryPaste });
        } catch {
          /* not ours */
        }
      }
      if (text && (await importFromText(text))) return;
      const clip = await appClipboard();
      if (clip) pastePayload(clip, { geometryOnly: geometryPaste });
    };
    window.addEventListener('paste', onPaste);
    const beforeUnload = (e: BeforeUnloadEvent) => {
      if (getState().saveState === 'dirty' || getState().saveState === 'saving') {
        e.preventDefault();
      }
    };
    window.addEventListener('beforeunload', beforeUnload);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('paste', onPaste);
      window.removeEventListener('beforeunload', beforeUnload);
    };
  }, []);
  return (
    <>
      {showHome ? <Home /> : <Workspace />}
      <CommandPalette />
      <ImportDialog />
      <BomDialog />
      <SubmitDialog />
      {dialog === 'url' && <UrlImportPrompt onClose={() => setState({ dialog: null })} />}
      <DropOverlay active={dropping} />
      <ContextMenu />
      <Toasts />
    </>
  );
}
