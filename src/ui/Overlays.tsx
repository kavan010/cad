import { useEffect, useMemo, useRef, useState } from 'react';
import { startFeature, beginCreateSketch } from '../state/feature';
import { setState, useApp } from '../state/store';
import { finishSketch } from '../state/sketch';
import { COMMANDS, runCommand } from './commands';
import { Icon } from './icons';
import { closeSection, updateSection } from '../state/analysis';
import { formatLength } from '../core/units';
import { searchComponents, type SearchHit } from '../library/search';
import { boosts } from '../library/userState';
import { beginPlacement, requestFromEntry, repositionComponent, rotateComponent, startTransform, endTransform } from '../state/components';
import { selectedComponent } from './ComponentPanel';
import { cachedThumb, thumbnail } from '../library/thumbs';
import { previewMeshes } from '../state/components';

// Command palette, context menu, toasts and in-viewport UI.

function score(q: string, text: string): number {
  if (!q) return 1;
  const t = text.toLowerCase();
  const i = t.indexOf(q);
  if (i === 0) return 100 - t.length * 0.1;
  if (i > 0) return 60 - i;
  // subsequence match
  let k = 0;
  for (const ch of t) if (ch === q[k]) k++;
  return k === q.length ? 20 : 0;
}

type PaletteItem = { kind: 'cmd'; id: string } | { kind: 'part'; hit: SearchHit } | { kind: 'library' };

function PaletteThumb({ hit }: { hit: SearchHit }) {
  const key = `${hit.entry.key}|${JSON.stringify(hit.variant)}|${hit.spec.version}`;
  const [url, setUrl] = useState(() => cachedThumb(key));
  useEffect(() => {
    let alive = true;
    if (!cachedThumb(key)) thumbnail(key, () => previewMeshes(requestFromEntry(hit.entry, hit.variant))).then((u) => alive && u && setUrl(u));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return <div className="pthumb">{url ? <img src={url} alt="" /> : null}</div>;
}

export function CommandPalette() {
  const open = useApp((s) => s.paletteOpen);
  const state = useApp((s) => s);
  const [q, setQ] = useState('');
  const [idx, setIdx] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (open) {
      setQ('');
      setIdx(0);
    }
  }, [open]);
  const { cmds, parts } = useMemo(() => {
    const query = q.trim().toLowerCase();
    const cmds = COMMANDS.filter((c) => !c.when || c.when(state))
      .map((c) => ({ c, s: Math.max(score(query, c.label), score(query, c.keywords ?? '') * 0.7, score(query, c.group) * 0.3) }))
      .filter((x) => x.s > 0)
      .sort((a, b) => b.s - a.s)
      .slice(0, query ? 12 : 40)
      .map((x) => x.c);
    const parts = state.doc && state.mode.kind !== 'sketch' && query.length >= 2 ? searchComponents(query, {}, { limit: 6, boost: boosts() }) : [];
    return { cmds, parts };
  }, [q, state]);
  // parts first when they clearly match better than any command
  const partsFirst = parts.length > 0 && (cmds.length === 0 || parts[0].score > 30);
  const items: PaletteItem[] = [
    ...(partsFirst ? parts.map((hit): PaletteItem => ({ kind: 'part', hit })) : []),
    ...cmds.map((c): PaletteItem => ({ kind: 'cmd', id: c.id })),
    ...(!partsFirst ? parts.map((hit): PaletteItem => ({ kind: 'part', hit })) : []),
    ...(state.doc && q.trim().length >= 2 ? [{ kind: 'library' } as PaletteItem] : []),
  ];
  useEffect(() => {
    listRef.current?.querySelector('.pitem.on')?.scrollIntoView({ block: 'nearest' });
  }, [idx]);
  if (!open) return null;
  const run = (it: PaletteItem | undefined) => {
    if (!it) return;
    setState({ paletteOpen: false });
    if (it.kind === 'cmd') runCommand(it.id);
    else if (it.kind === 'part') beginPlacement(requestFromEntry(it.hit.entry, it.hit.variant));
    else setState({ libraryOpen: true, libraryQuery: q.trim() });
  };
  let lastKind = '';
  return (
    <div className="modal-back" onMouseDown={() => setState({ paletteOpen: false })}>
      <div className="palette" onMouseDown={(e) => e.stopPropagation()}>
        <div className="pinput">
          <Icon name="search" />
          <input
            autoFocus
            placeholder="Type a command or a part — extrude, fillet, Arduino, m3x12, 608 bearing…"
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              setIdx(0);
            }}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                setIdx(Math.min(items.length - 1, idx + 1));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setIdx(Math.max(0, idx - 1));
              } else if (e.key === 'Enter') run(items[idx]);
              else if (e.key === 'Escape') setState({ paletteOpen: false });
            }}
          />
          <kbd>Esc</kbd>
        </div>
        <div className="plist" ref={listRef}>
          {items.map((it, i) => {
            const head = it.kind !== lastKind && it.kind === 'part' ? <div key={`h${i}`} className="psec">Components</div> : it.kind !== lastKind && it.kind === 'cmd' && partsFirst ? <div key={`h${i}`} className="psec">Commands</div> : null;
            lastKind = it.kind;
            if (it.kind === 'cmd') {
              const c = COMMANDS.find((x) => x.id === it.id)!;
              return [
                head,
                <div key={c.id} className={`pitem${i === idx ? ' on' : ''}`} onMouseEnter={() => setIdx(i)} onClick={() => run(it)}>
                  <Icon name={c.icon ?? 'info'} size={16} />
                  {c.label}
                  <span className="pgroup">{c.group}</span>
                  {c.shortcut && <kbd>{c.shortcut}</kbd>}
                </div>,
              ];
            }
            if (it.kind === 'part') {
              const h = it.hit;
              return [
                head,
                <div key={'p' + h.entry.key} className={`pitem part${i === idx ? ' on' : ''}`} onMouseEnter={() => setIdx(i)} onClick={() => run(it)}>
                  <PaletteThumb hit={h} />
                  <div className="pmain">
                    <div>{h.spec.name}</div>
                    <div className="psub">
                      {h.entry.family.manufacturer}
                      {h.spec.mpn ? ` · ${h.spec.mpn}` : ''}
                    </div>
                  </div>
                  <span className="pgroup">{h.match || h.entry.family.category.split('/').pop()}</span>
                  <kbd>Place</kbd>
                </div>,
              ];
            }
            return (
              <div key="lib" className={`pitem${i === idx ? ' on' : ''}`} onMouseEnter={() => setIdx(i)} onClick={() => run(it)}>
                <Icon name="library" size={16} />
                Search all components for “{q.trim()}”
                <kbd>Shift+I</kbd>
              </div>
            );
          })}
          {!items.length && <div className="pempty">No matching commands or parts</div>}
        </div>
      </div>
    </div>
  );
}

export function ContextMenu() {
  const cm = useApp((s) => s.contextMenu);
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ x: 0, y: 0 });
  useEffect(() => {
    if (!cm) return;
    setPos({ x: cm.x, y: cm.y });
    const close = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setState({ contextMenu: null });
    };
    const t = setTimeout(() => window.addEventListener('mousedown', close), 0);
    return () => {
      clearTimeout(t);
      window.removeEventListener('mousedown', close);
    };
  }, [cm]);
  useEffect(() => {
    if (!cm || !ref.current) return;
    const r = ref.current.getBoundingClientRect();
    const x = Math.min(cm.x, window.innerWidth - r.width - 6);
    const y = Math.min(cm.y, window.innerHeight - r.height - 6);
    if (x !== pos.x || y !== pos.y) setPos({ x, y });
  }, [cm, pos.x, pos.y]);
  if (!cm || !cm.items.length) return null;
  return (
    <div className="dropdown" ref={ref} style={{ left: pos.x, top: pos.y }} onContextMenu={(e) => e.preventDefault()}>
      {cm.items.map((it, i) =>
        it.separator ? (
          <div key={i} className="sepline" />
        ) : (
          <div
            key={i}
            className={`item${it.disabled ? ' disabled' : ''}${it.danger ? ' danger' : ''}`}
            onClick={() => {
              if (it.disabled) return;
              setState({ contextMenu: null });
              it.run?.();
            }}
          >
            {it.icon ? <Icon name={it.icon} size={15} /> : <span style={{ width: 15 }} />}
            {it.label}
            {it.shortcut && <kbd>{it.shortcut}</kbd>}
          </div>
        ),
      )}
    </div>
  );
}

export function Toasts() {
  const toasts = useApp((s) => s.toasts);
  return (
    <div className="toasts">
      {toasts.map((t) => (
        <div key={t.id} className={`toast ${t.kind}`}>
          <Icon name={t.kind === 'error' ? 'error' : t.kind === 'warn' ? 'warning' : t.kind === 'success' ? 'check' : 'info'} size={16} />
          {t.text}
        </div>
      ))}
    </div>
  );
}

/** Floating actions next to the current selection. */
export function MiniToolbar() {
  const anchor = useApp((s) => s.selAnchor);
  const sel = useApp((s) => s.selection);
  const mode = useApp((s) => s.mode.kind);
  const faceType = useApp((s) => {
    const last = s.selection[s.selection.length - 1];
    if (last?.kind !== 'face') return null;
    return s.regen?.bodies.find((b) => b.id === last.body)?.mesh.faces[last.index]?.type ?? null;
  });
  const transforming = useApp((s) => s.transforming);
  const faceNormal = useApp((s) => {
    const last = s.selection[s.selection.length - 1];
    if (last?.kind !== 'face') return null;
    return s.regen?.bodies.find((b) => b.id === last.body)?.mesh.faces[last.index]?.normal ?? null;
  });
  if (!anchor || !sel.length || mode !== 'model') return null;
  const kinds = new Set(sel.map((x) => x.kind));
  const actions: { label: string; icon: string; run: () => void; title?: string; on?: boolean }[] = [];
  // a placed component: move / rotate it, whichever face was clicked
  const comp = selectedComponent(sel);
  if (comp) {
    actions.push(
      { label: 'Move / Rotate', icon: 'move', title: 'Drag arrows, squares and rings on the part (T)', on: transforming === comp, run: () => (transforming === comp ? endTransform() : startTransform(comp)) },
      {
        label: 'Turn 90°',
        icon: 'redo',
        title: faceNormal ? 'Turn 90° about the clicked face’s normal' : 'Turn 90° about Z',
        run: () => rotateComponent(comp, faceNormal ?? 'z', 90),
      },
      { label: 'Reposition', icon: 'place', title: 'Pick it up and place it again', run: () => repositionComponent(comp) },
      { label: 'Joint', icon: 'joint', title: 'Mate it to another part', run: () => startFeature('joint') },
    );
    return (
      <div className="mini-toolbar" style={{ left: anchor.x, top: anchor.y }} onPointerDown={(e) => e.stopPropagation()}>
        {actions.map((a) => (
          <button key={a.label} className={`tool${a.on ? ' active' : ''}`} onClick={a.run} title={a.title ?? a.label}>
            <Icon name={a.icon} size={18} />
            <span>{a.label}</span>
          </button>
        ))}
      </div>
    );
  }
  if (kinds.size === 1 && kinds.has('profile'))
    actions.push({ label: 'Extrude', icon: 'extrude', run: () => startFeature('extrude') }, { label: 'Revolve', icon: 'revolve', run: () => startFeature('revolve') });
  if (kinds.has('edge') || kinds.has('face')) {
    if (sel.length === 1 && faceType === 'plane')
      actions.push(
        { label: 'Extrude', icon: 'extrude', run: () => startFeature('extrude') },
        { label: 'Sketch', icon: 'sketch', run: () => beginCreateSketch() },
        { label: 'Press Pull', icon: 'pressPull', run: () => startFeature('pressPull') },
      );
    actions.push({ label: 'Fillet', icon: 'fillet', run: () => startFeature('fillet') }, { label: 'Chamfer', icon: 'chamfer', run: () => startFeature('chamfer') });
    if (kinds.size === 1 && kinds.has('face')) actions.push({ label: 'Shell', icon: 'shell', run: () => startFeature('shell') });
  }
  if (kinds.size === 1 && kinds.has('body'))
    actions.push(
      { label: 'Combine', icon: 'combine', run: () => startFeature('combine') },
      { label: 'Mirror', icon: 'mirrorBody', run: () => startFeature('mirror') },
      { label: 'Pattern', icon: 'patternCirc', run: () => startFeature('pattern') },
    );
  if (kinds.size === 1 && kinds.has('plane')) actions.push({ label: 'Sketch', icon: 'sketch', run: () => beginCreateSketch() }, { label: 'Offset', icon: 'offsetPlane', run: () => startFeature('plane') });
  if (kinds.size === 1 && kinds.has('sketch'))
    actions.push({ label: 'Extrude', icon: 'extrude', run: () => startFeature('extrude') }, { label: 'Revolve', icon: 'revolve', run: () => startFeature('revolve') }, { label: 'Hole', icon: 'hole', run: () => startFeature('hole') });
  if (!actions.length) return null;
  return (
    <div className="mini-toolbar" style={{ left: anchor.x, top: anchor.y }} onPointerDown={(e) => e.stopPropagation()}>
      {actions.map((a) => (
        <button key={a.label} className="tool" onClick={a.run} title={a.label}>
          <Icon name={a.icon} size={18} />
          <span>{a.label}</span>
        </button>
      ))}
    </div>
  );
}

/** Mode badge in the viewport corner (sketch status / plane picking). */
export function ViewportBadge() {
  const mode = useApp((s) => s.mode.kind);
  const an = useApp((s) => s.sketch?.analysis);
  const name = useApp((s) => (s.sketch ? s.doc?.features.find((f) => f.id === s.sketch!.id)?.name : null));
  const feature = useApp((s) => s.feature);
  if (mode === 'pickPlane')
    return (
      <div className="vp-badge">
        <div className="vp-pill">
          <Icon name="plane" size={15} /> Select a plane or planar face to sketch on
          <button className="btn small" onClick={() => runCommand('edit.escape')}>
            Cancel
          </button>
        </div>
      </div>
    );
  if (mode === 'sketch') {
    const st = !an ? 'free' : !an.ok ? 'err' : an.dof === 0 ? 'ok' : 'free';
    return (
      <div className="vp-badge">
        <div className={`vp-pill ${st}`}>
          <span className="dotc" />
          <b>{name}</b>
          <span style={{ color: 'var(--text-3)' }}>{st === 'ok' ? 'Fully constrained' : st === 'err' ? 'Conflicting constraints' : `${an?.dof ?? '?'} DOF`}</span>
          <button className="btn small primary" onClick={finishSketch}>
            <Icon name="finish" size={13} /> Finish Sketch
          </button>
        </div>
      </div>
    );
  }
  if (feature)
    return (
      <div className="vp-badge">
        <div className="vp-pill">
          <Icon name="edit" size={15} /> {feature.mode === 'edit' ? `Editing ${feature.draft.name}` : `New ${feature.draft.name}`}
          <span style={{ color: 'var(--text-3)' }}>Enter to confirm · Esc to cancel</span>
        </div>
      </div>
    );
  return null;
}

export function ViewButtons() {
  const projection = useApp((s) => s.prefs.projection);
  return (
    <div className="vp-buttons">
      <button className="icon-btn" title="Home view (0)" onClick={() => runCommand('view.home')}>
        <Icon name="home" size={16} />
      </button>
      <button className="icon-btn" title="Fit to screen (F6)" onClick={() => runCommand('view.fit')}>
        <Icon name="fit" size={16} />
      </button>
      <button className="icon-btn" title="Perspective / Orthographic (Shift+O)" onClick={() => runCommand('view.projection')}>
        <Icon name={projection === 'perspective' ? 'perspective' : 'ortho'} size={16} />
      </button>
      <button className="icon-btn" title="Grid (G)" onClick={() => runCommand('view.grid')}>
        <Icon name="grid" size={16} />
      </button>
    </div>
  );
}

/** Floating controls for the section view. */
export function SectionCard() {
  const sec = useApp((s) => s.section);
  const box = useApp((s) => {
    const bs = s.regen?.bodies ?? [];
    if (!bs.length) return 100;
    let d = 0;
    for (const b of bs) d = Math.max(d, Math.hypot(b.bbox[1][0] - b.bbox[0][0], b.bbox[1][1] - b.bbox[0][1], b.bbox[1][2] - b.bbox[0][2]));
    return Math.max(10, d);
  });
  const units = useApp((s) => s.doc?.units ?? 'mm');
  if (!sec) return null;
  const label = sec.plane.kind === 'origin' ? `${sec.plane.plane} plane` : sec.plane.kind === 'face' ? 'Planar face' : 'Construction plane';
  return (
    <div className="section-card" onPointerDown={(e) => e.stopPropagation()}>
      <div className="row">
        <Icon name="sectionCut" size={15} />
        <b>Section</b>
        <span className="muted">{label}</span>
        <span style={{ flex: 1 }} />
        <button className="icon-btn" title="Flip side" onClick={() => updateSection({ flip: !sec.flip })}>
          <Icon name="redo" size={14} />
        </button>
        <button className="icon-btn" title="Close section" onClick={closeSection}>
          <Icon name="close" size={14} />
        </button>
      </div>
      <div className="row">
        <input type="range" min={-box} max={box} step={box / 400} value={sec.offset} onChange={(e) => updateSection({ offset: Number(e.target.value) })} />
        <span className="val">{formatLength(sec.offset, units)}</span>
      </div>
    </div>
  );
}
