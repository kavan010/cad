import { cloudAvailable } from '../state/cloud';
import { useEffect, useRef, useState } from 'react';
import { closeDocument, redo, undo } from '../state/doc';
import { Mark } from './Home';
import { renameDocument } from '../state/model';
import { setPrefs, setState, useApp, type AppState } from '../state/store';
import { COMMANDS, runCommand, type Command } from './commands';
import { useAgent } from '../agent/state';
import { toggleAgentPanel } from './agent/AgentPanel';
import { Icon } from './icons';

interface MenuDef {
  label: string;
  items: (string | '-' | { head: string })[];
}

const SKETCH_DRAW = ['sketch.line', 'sketch.rect', 'sketch.centerRect', 'sketch.circle', 'sketch.circle3', 'sketch.arc3', 'sketch.arc', 'sketch.polygon', 'sketch.slot', 'sketch.spline', 'sketch.point'];
const SKETCH_MODIFY = ['sketch.trim', 'sketch.extend', 'sketch.offset', 'sketch.mirror', 'sketch.pattern', 'sketch.rpattern', 'sketch.fillet', 'sketch.chamfer'];

const MENUS: MenuDef[] = [
  { label: 'File', items: ['file.new', 'file.home', 'file.import', '-', 'insert.import', 'insert.url', '-', 'file.save', 'file.saveAs', 'file.duplicate', 'file.rename', '-', { head: 'Export' }, 'export.step', 'export.stl', 'export.3mf', 'export.brep', 'export.bom'] },
  { label: 'Edit', items: ['edit.undo', 'edit.redo', '-', 'edit.copy', 'edit.paste', 'edit.pasteGeometry', '-', 'edit.delete', 'edit.selectAll', 'edit.escape', '-', 'edit.palette'] },
  { label: 'Insert', items: ['insert.component', 'insert.import', 'insert.url', '-', 'insert.assembly', 'insert.reposition', 'assemble.joint', '-', 'component.save', 'view.bom', 'view.interfaces'] },
  {
    label: 'View',
    items: ['view.fit', 'view.fitSel', 'view.home', '-', 'view.front', 'view.back', 'view.left', 'view.right', 'view.top', 'view.bottom', '-', 'view.projection', 'view.grid', 'view.edges', 'view.origin', 'view.lookAt', '-', 'view.theme'],
  },
  { label: 'Create', items: ['create.sketch', 'create.extrude', 'create.plane', '-', { head: 'Sketch' }, ...SKETCH_DRAW] },
  { label: 'Modify', items: ['modify.fillet', 'modify.chamfer', 'modify.combine', '-', { head: 'Sketch' }, ...SKETCH_MODIFY] },
  {
    label: 'Sketch',
    items: [
      'sketch.dimension',
      'sketch.project',
      'sketch.construction',
      '-',
      { head: 'Constraints' },
      ...COMMANDS.filter((c) => c.group === 'Constraints').map((c) => c.id),
      '-',
      'sketch.autoConstrain',
      'sketch.snapGrid',
      'sketch.finish',
    ],
  },
];

export function MenuList({ items, state, onClose }: { items: MenuDef['items']; state: AppState; onClose: () => void }) {
  return (
    <>
      {items.map((it, i) => {
        if (it === '-') return <div key={i} className="sepline" />;
        if (typeof it === 'object') return <div key={i} className="head">{it.head}</div>;
        const c = COMMANDS.find((x) => x.id === it) as Command | undefined;
        if (!c) return null;
        const enabled = !c.when || c.when(state);
        return (
          <div
            key={it}
            className={`item${enabled ? '' : ' disabled'}`}
            onClick={() => {
              if (!enabled) return;
              onClose();
              runCommand(c.id);
            }}
          >
            {c.icon ? <Icon name={c.icon} size={15} /> : <span style={{ width: 15 }} />}
            {c.label}
            {c.shortcut && <kbd>{c.shortcut}</kbd>}
          </div>
        );
      })}
    </>
  );
}

function Menus() {
  const [open, setOpen] = useState<number | null>(null);
  const [pos, setPos] = useState({ x: 0, y: 0 });
  const state = useApp((s) => s);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (open === null) return;
    const close = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(null);
    };
    window.addEventListener('mousedown', close);
    return () => window.removeEventListener('mousedown', close);
  }, [open]);
  return (
    <div className="menubar" ref={ref}>
      {MENUS.map((m, i) => (
        <button
          key={m.label}
          className={`menu-btn${open === i ? ' open' : ''}`}
          onMouseDown={(e) => {
            const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
            setPos({ x: r.left, y: r.bottom + 2 });
            setOpen(open === i ? null : i);
          }}
          onMouseEnter={(e) => {
            if (open !== null && open !== i) {
              const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
              setPos({ x: r.left, y: r.bottom + 2 });
              setOpen(i);
            }
          }}
        >
          {m.label}
        </button>
      ))}
      {open !== null && (
        <div className="dropdown" style={{ left: pos.x, top: pos.y }}>
          <MenuList items={MENUS[open].items} state={state} onClose={() => setOpen(null)} />
        </div>
      )}
    </div>
  );
}

function DocTitle() {
  const name = useApp((s) => s.doc?.name ?? '');
  const renaming = useApp((s) => s.renaming === 'doc');
  const [text, setText] = useState(name);
  useEffect(() => setText(name), [name, renaming]);
  const saveState = useApp((s) => s.saveState);
  const cloud = useApp((s) => s.cloudState);
  const label =
    saveState === 'error'
      ? 'Save failed'
      : saveState !== 'saved' || cloud === 'syncing'
        ? 'Saving…'
        : cloud === 'offline' || !cloudAvailable()
          ? 'Saved in this browser'
          : 'Saved to projects';
  return (
    <div className="doc-title">
      {renaming ? (
        <input
          autoFocus
          value={text}
          onChange={(e) => setText(e.target.value)}
          onFocus={(e) => e.currentTarget.select()}
          onBlur={() => {
            renameDocument(text);
            setState({ renaming: null });
          }}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
            if (e.key === 'Escape') {
              setText(name);
              setState({ renaming: null });
            }
          }}
        />
      ) : (
        <span className="name" title="Rename design" onClick={() => setState({ renaming: 'doc' })}>
          {name}
        </span>
      )}
      <span className={`save-state ${saveState === 'saved' && cloud === 'syncing' ? 'saving' : saveState}${cloud === 'offline' || !cloudAvailable() ? ' offline' : ''}`} title={cloudAvailable() ? 'Designs save automatically to the public project gallery' : 'Saved in this browser only (the project gallery is not reachable)'}>
        <span className="dot" />
        {label}
      </span>
    </div>
  );
}

export function TopBar() {
  const canUndo = useApp((s) => s.past.length > 0);
  const canRedo = useApp((s) => s.future.length > 0);
  const theme = useApp((s) => s.prefs.theme);
  const [settings, setSettings] = useState(false);
  const prefs = useApp((s) => s.prefs);
  const undoLabel = useApp((s) => s.past[s.past.length - 1]?.label);
  const redoLabel = useApp((s) => s.future[0]?.label);
  return (
    <div className="topbar">
      <button className="brand brand-btn" title="All projects (saves first)" onClick={() => void closeDocument()}>
        <Icon name="chevronLeft" size={14} />
        <Mark size={16} />
        CADGOD
      </button>
      <Menus />
      <DocTitle />
      <div className="top-actions">
        <button className="icon-btn" disabled={!canUndo} onClick={undo} title={`Undo${undoLabel ? `: ${undoLabel}` : ''} (Ctrl+Z)`}>
          <Icon name="undo" />
        </button>
        <button className="icon-btn" disabled={!canRedo} onClick={redo} title={`Redo${redoLabel ? `: ${redoLabel}` : ''} (Ctrl+Y)`}>
          <Icon name="redo" />
        </button>
        <button className="search-btn" onClick={() => setState({ paletteOpen: true })} title="Search commands">
          <Icon name="search" size={15} />
          Search commands
          <kbd>Ctrl K</kbd>
        </button>
        <button className="icon-btn" title="Toggle theme" onClick={() => setPrefs({ theme: theme === 'dark' ? 'light' : 'dark' })}>
          <Icon name={theme === 'dark' ? 'sun' : 'moon'} />
        </button>
        <AgentToggle />
        <div style={{ position: 'relative' }}>
          <button className={`icon-btn${settings ? ' on' : ''}`} title="Settings" onClick={() => setSettings(!settings)}>
            <Icon name="settings" />
          </button>
          {settings && (
            <div className="dropdown" style={{ right: 8, top: 40, padding: 10, width: 260 }} onMouseLeave={() => setSettings(false)}>
              <div className="head">Navigation</div>
              <div className="section" style={{ padding: '2px 6px 8px' }}>
                <select className="vinput" value={prefs.navigation} onChange={(e) => setPrefs({ navigation: e.target.value as never })}>
                  <option value="default">Default — right-drag orbit, middle-drag pan</option>
                  <option value="fusion">Fusion 360 — middle pan, Shift+middle orbit</option>
                  <option value="solidworks">SolidWorks — middle orbit, Ctrl+middle pan</option>
                </select>
              </div>
              <div className="head">Sketching</div>
              <div className="section" style={{ padding: '2px 6px 8px' }}>
                <label className="toggle">
                  <input type="checkbox" checked={prefs.lookAtSketch} onChange={(e) => setPrefs({ lookAtSketch: e.target.checked })} />
                  Look at sketch plane when sketching
                </label>
                <label className="toggle">
                  <input type="checkbox" checked={prefs.autoConstrain} onChange={(e) => setPrefs({ autoConstrain: e.target.checked })} />
                  Infer constraints while drawing
                </label>
              </div>
              <div className="head">Display</div>
              <div className="section" style={{ padding: '2px 6px' }}>
                <label className="toggle">
                  <input type="checkbox" checked={prefs.projection === 'orthographic'} onChange={(e) => setPrefs({ projection: e.target.checked ? 'orthographic' : 'perspective' })} />
                  Orthographic camera
                </label>
                <label className="toggle">
                  <input type="checkbox" checked={prefs.showEdges} onChange={(e) => setPrefs({ showEdges: e.target.checked })} />
                  Show body edges
                </label>
                <label className="toggle">
                  <input type="checkbox" checked={prefs.showGrid} onChange={(e) => setPrefs({ showGrid: e.target.checked })} />
                  Show grid
                </label>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

/** Opens the AI panel (right-hand side, like Properties). */
function AgentToggle() {
  const open = useAgent((x) => x.open);
  const running = useAgent((x) => x.running);
  return (
    <button className={`ag-toggle${open ? ' on' : ''}${running ? ' running' : ''}`} title="AI agent (Ctrl+L)" onClick={toggleAgentPanel}>
      <Icon name="sparkle" size={15} />
      <span>Agent</span>
    </button>
  );
}
