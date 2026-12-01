import { useEffect, useRef, useState } from 'react';
import { getState, setState, useApp } from '../state/store';
import { Viewport } from '../viewport/Viewport';
import { Browser } from './Browser';
import { handleGlobalKey } from './commands';
import { Home } from './Home';
import { Icon } from './icons';
import { sketchMenu, viewportMenu } from './menus';
import { CommandPalette, ContextMenu, MiniToolbar, SectionCard, Toasts, ViewButtons, ViewportBadge } from './Overlays';
import { Properties } from './Properties';
import { Ribbon } from './Ribbon';
import { Timeline } from './Timeline';
import { TopBar } from './TopBar';
import { setViewport } from './viewportRef';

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
    (window as unknown as { __cadgod: unknown }).__cadgod = { vp, getState, setState };
    return () => {
      setViewport(null);
      vp.dispose();
    };
  }, []);
  return (
    <div className="viewport" ref={ref}>
      {busy && <div className="busy-bar" />}
      <ViewportBadge />
      <ViewButtons />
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

function Workspace() {
  const [left, setLeft] = useState(true);
  const [right, setRight] = useState(true);
  return (
    <div className={`app${left ? '' : ' no-left'}${right ? '' : ' no-right'}`}>
      <TopBar />
      <Ribbon />
      <div className="left" style={{ visibility: left ? 'visible' : 'hidden' }}>
        <Browser />
      </div>
      <ViewportHost />
      <div className="right" style={{ visibility: right ? 'visible' : 'hidden' }}>
        <Properties />
      </div>
      <Timeline />
      <StatusBar />
      <button className="icon-btn" style={{ position: 'fixed', left: left ? 'calc(var(--left-w) - 30px)' : 4, top: 'calc(var(--topbar-h) + var(--ribbon-h) + 3px)', zIndex: 20 }} title={left ? 'Hide browser' : 'Show browser'} onClick={() => setLeft(!left)}>
        <Icon name={left ? 'chevronLeft' : 'chevronRight'} size={14} />
      </button>
      <button className="icon-btn" style={{ position: 'fixed', right: right ? 'calc(var(--right-w) - 30px)' : 4, top: 'calc(var(--topbar-h) + var(--ribbon-h) + 3px)', zIndex: 20 }} title={right ? 'Hide properties' : 'Show properties'} onClick={() => setRight(!right)}>
        <Icon name={right ? 'chevronRight' : 'chevronLeft'} size={14} />
      </button>
    </div>
  );
}

export function App() {
  const theme = useApp((s) => s.prefs.theme);
  const showHome = useApp((s) => s.showHome || !s.doc);
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (getState().showHome) return;
      handleGlobalKey(e);
    };
    window.addEventListener('keydown', onKey);
    const beforeUnload = (e: BeforeUnloadEvent) => {
      if (getState().saveState === 'dirty' || getState().saveState === 'saving') {
        e.preventDefault();
      }
    };
    window.addEventListener('beforeunload', beforeUnload);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('beforeunload', beforeUnload);
    };
  }, []);
  return (
    <>
      {showHome ? <Home /> : <Workspace />}
      <CommandPalette />
      <ContextMenu />
      <Toasts />
    </>
  );
}
