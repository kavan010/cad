import { useState } from 'react';
import type { ComponentFeature } from '../doc/types';
import { copySelection } from '../state/clipboard';
import { assemblies, newAssembly, repositionComponent, rotateComponent, setComponentParent, updateComponent } from '../state/components';
import { deleteFeature, isolateBodies, setBodiesHidden } from '../state/model';
import { saveSelectionToMyParts } from '../state/mylib';
import { getState, setState, useApp, type ContextMenuItem, type SelItem } from '../state/store';
import { Icon } from './icons';
import { VERIFICATION_TIPS } from './Library';

// Assembly tree of component instances (library parts, imports, sub-assemblies).

interface Node {
  id: string;
  name: string;
  feature: string;
  isFeature: boolean;
  group: boolean;
  bodies: string[];
  children: Node[];
  f: ComponentFeature | null;
}

const sep: ContextMenuItem = { label: '', separator: true };

function nodeBodies(n: Node): string[] {
  return [...n.bodies, ...n.children.flatMap(nodeBodies)];
}

export function componentMenu(fid: string, bodies: string[]): ContextMenuItem[] {
  const s = getState();
  const f = s.doc?.features.find((x) => x.id === fid);
  if (f?.type !== 'component') return [];
  const hidden = bodies.length > 0 && bodies.every((b) => s.regen?.bodies.find((x) => x.id === b)?.hidden);
  const items: ContextMenuItem[] = [];
  if (f.geometry.kind !== 'group') items.push({ label: 'Reposition in viewport', icon: 'place', run: () => repositionComponent(fid) });
  if (f.geometry.kind !== 'group')
    items.push(
      { label: 'Rotate 90° about X', icon: 'redo', run: () => rotateComponent(fid, 'x') },
      { label: 'Rotate 90° about Y', icon: 'redo', run: () => rotateComponent(fid, 'y') },
      { label: 'Rotate 90° about Z', icon: 'redo', run: () => rotateComponent(fid, 'z') },
    );
  items.push(sep, { label: 'Rename…', icon: 'edit', run: () => setState({ renaming: `comp:${fid}` }) });
  items.push({ label: hidden ? 'Show' : 'Hide', icon: hidden ? 'eye' : 'eyeOff', run: () => setBodiesHidden(bodies, !hidden) });
  if (bodies.length) items.push({ label: 'Isolate', icon: 'body', run: () => isolateBodies(bodies) });
  const asms = assemblies().filter((a) => a.id !== fid);
  if (asms.length) for (const a of asms.slice(0, 8)) if (a.id !== f.parent) items.push({ label: `Move into ${a.name}`, icon: 'assembly', run: () => setComponentParent(fid, a.id) });
  if (f.parent) items.push({ label: 'Move to top level', icon: 'assembly', run: () => setComponentParent(fid, null) });
  if (f.geometry.kind === 'group') items.push({ label: 'New sub-assembly', icon: 'assembly', run: () => void newAssembly('Assembly', fid) });
  items.push(sep, {
    label: 'Copy',
    icon: 'copy',
    shortcut: 'Ctrl+C',
    run: () => {
      setState({ selection: [{ kind: 'feature', id: fid }, ...bodies.map((body) => ({ kind: 'body' as const, body }))] });
      void copySelection();
    },
  });
  if (f.geometry.kind !== 'group')
    items.push({
      label: 'Save to My parts',
      icon: 'star',
      run: () => {
        setState({ selection: [{ kind: 'feature', id: fid }] });
        void saveSelectionToMyParts();
      },
    });
  if (f.spec.links.datasheet) items.push({ label: 'Open datasheet', icon: 'file', run: () => window.open(f.spec.links.datasheet, '_blank', 'noopener') });
  items.push(sep, { label: 'Delete', icon: 'trash', danger: true, run: () => deleteFeature(fid) });
  return items;
}

export function ComponentTree({ depth }: { depth: number }) {
  const doc = useApp((s) => s.doc);
  const regen = useApp((s) => s.regen);
  const selection = useApp((s) => s.selection);
  const renaming = useApp((s) => s.renaming);
  const [open, setOpen] = useState<Record<string, boolean>>({ __root: true });
  const [dragging, setDragging] = useState<string | null>(null);
  const [dropOn, setDropOn] = useState<string | null>(null);
  if (!doc) return null;
  const feats = doc.features.filter((f): f is ComponentFeature => f.type === 'component');
  if (!feats.length) return null;
  const comps = regen?.components ?? [];
  const byFeature = new Map(feats.map((f) => [f.id, f]));
  // feature-level nodes, then STEP sub-nodes beneath them
  const nodeOf = (id: string): Node => {
    const c = comps.find((x) => x.id === id);
    const f = byFeature.get(id) ?? null;
    const sub = comps.filter((x) => x.parent === id && x.feature === (f?.id ?? c?.feature) && x.id !== x.feature);
    const childFeats = f ? feats.filter((x) => x.parent === f.id) : [];
    return {
      id,
      name: f?.name ?? c?.name ?? id,
      feature: f?.id ?? c?.feature ?? id,
      isFeature: !!f,
      group: f?.geometry.kind === 'group',
      bodies: c?.bodies ?? [],
      children: [...sub.map((x) => nodeOf(x.id)), ...childFeats.map((x) => nodeOf(x.id))],
      f,
    };
  };
  const roots = feats.filter((f) => !f.parent || !byFeature.has(f.parent)).map((f) => nodeOf(f.id));
  const selKeys = new Set(selection.map((x) => (x.kind === 'feature' ? `f:${x.id}` : x.kind === 'body' ? `b:${x.body}` : '')));
  const status = (fid: string) => regen?.status[fid]?.state;

  const selectNode = (n: Node, e: React.MouseEvent) => {
    const bodies = nodeBodies(n);
    const items: SelItem[] = [...(n.isFeature ? [{ kind: 'feature' as const, id: n.id }] : []), ...bodies.map((body) => ({ kind: 'body' as const, body }))];
    if (e.shiftKey || e.ctrlKey || e.metaKey) setState({ selection: [...getState().selection, ...items] });
    else setState({ selection: items });
  };

  const row = (n: Node, d: number) => {
    const bodies = nodeBodies(n);
    const hidden = bodies.length > 0 && bodies.every((b) => regen?.bodies.find((x) => x.id === b)?.hidden);
    const selected = n.isFeature ? selKeys.has(`f:${n.id}`) : bodies.length > 0 && bodies.every((b) => selKeys.has(`b:${b}`));
    const isOpen = open[n.id] ?? d < 1;
    const st = n.isFeature ? status(n.id) : undefined;
    const spec = n.f?.spec;
    const canDrop = n.isFeature && dragging && dragging !== n.id;
    return (
      <div key={n.id}>
        <div
          className={`trow${selected ? ' sel' : ''}${dropOn === n.id ? ' drop' : ''}`}
          style={{ paddingLeft: 6 + d * 14 }}
          draggable={n.isFeature}
          onDragStart={(e) => {
            if (!n.isFeature) return;
            e.dataTransfer.setData('text/x-cadgod-component', n.id);
            e.dataTransfer.effectAllowed = 'move';
            setDragging(n.id);
          }}
          onDragEnd={() => {
            setDragging(null);
            setDropOn(null);
          }}
          onDragOver={(e) => {
            if (!canDrop) return;
            e.preventDefault();
            setDropOn(n.id);
          }}
          onDragLeave={() => dropOn === n.id && setDropOn(null)}
          onDrop={(e) => {
            const id = e.dataTransfer.getData('text/x-cadgod-component');
            setDropOn(null);
            if (id && id !== n.id) setComponentParent(id, n.id);
          }}
          onClick={(e) => selectNode(n, e)}
          onDoubleClick={() => n.isFeature && setState({ renaming: `comp:${n.id}` })}
          onContextMenu={(e) => {
            e.preventDefault();
            if (n.isFeature) setState({ contextMenu: { x: e.clientX, y: e.clientY, items: componentMenu(n.id, bodies) } });
          }}
          title={spec ? `${spec.manufacturer}${spec.mpn ? ' · ' + spec.mpn : ''}\n${VERIFICATION_TIPS[spec.verification]}` : n.name}
        >
          <span
            className="twist"
            onClick={(e) => {
              e.stopPropagation();
              setOpen({ ...open, [n.id]: !isOpen });
            }}
          >
            {n.children.length || (n.isFeature && bodies.length > 1) ? <Icon name={isOpen ? 'chevronDown' : 'chevronRight'} size={12} /> : null}
          </span>
          <Icon name={n.group || n.children.length ? 'assembly' : 'component'} size={14} style={{ color: st === 'error' ? 'var(--err)' : st === 'warning' ? 'var(--warn)' : undefined }} />
          {renaming === `comp:${n.id}` && n.f ? (
            <input
              className="rename"
              autoFocus
              defaultValue={n.name}
              onFocus={(e) => e.currentTarget.select()}
              onBlur={(e) => {
                const v = e.currentTarget.value.trim();
                if (v && v !== n.name) updateComponent(n.id, 'Rename component', (f) => void (f.name = v));
                setState({ renaming: null });
              }}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                if (e.key === 'Escape') setState({ renaming: null });
              }}
              onClick={(e) => e.stopPropagation()}
            />
          ) : (
            <span className={`tlabel${hidden ? ' dim' : ''}`}>{n.name}</span>
          )}
          {spec && (spec.verification === 'manufacturer' || spec.verification === 'standard') && <Icon name="verified" size={12} style={{ color: 'var(--ok)', flex: 'none' }} />}
          {bodies.length > 0 && (
            <button
              className={`eye${hidden ? ' off' : ''}`}
              title={hidden ? 'Show' : 'Hide'}
              onClick={(e) => {
                e.stopPropagation();
                setBodiesHidden(bodies, !hidden);
              }}
            >
              <Icon name={hidden ? 'eyeOff' : 'eye'} size={14} />
            </button>
          )}
        </div>
        {isOpen && n.children.map((c) => row(c, d + 1))}
        {isOpen &&
          n.isFeature &&
          n.bodies.length > 1 &&
          n.bodies.map((b) => {
            const bv = regen?.bodies.find((x) => x.id === b);
            if (!bv) return null;
            return (
              <div key={b} className={`trow${selKeys.has(`b:${b}`) ? ' sel' : ''}`} style={{ paddingLeft: 6 + (d + 1) * 14 }} onClick={(e) => setState({ selection: e.shiftKey ? [...getState().selection, { kind: 'body', body: b }] : [{ kind: 'body', body: b }] })}>
                <span className="twist" />
                <span className="swatch" style={{ background: bv.color ?? '#a9b0ba' }} />
                <span className={`tlabel${bv.hidden ? ' dim' : ''}`}>{bv.name}</span>
              </div>
            );
          })}
      </div>
    );
  };

  const rootOpen = open.__root ?? true;
  return (
    <>
      <div
        className={`trow${dropOn === '__root' ? ' drop' : ''}`}
        style={{ paddingLeft: 6 + depth * 14 }}
        onDragOver={(e) => {
          if (!dragging) return;
          e.preventDefault();
          setDropOn('__root');
        }}
        onDrop={(e) => {
          const id = e.dataTransfer.getData('text/x-cadgod-component');
          setDropOn(null);
          if (id) setComponentParent(id, null);
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          setState({ contextMenu: { x: e.clientX, y: e.clientY, items: [{ label: 'New assembly', icon: 'assembly', run: () => void newAssembly() }, { label: 'Insert component…', icon: 'library', run: () => setState({ libraryOpen: true }) }] } });
        }}
      >
        <span className="twist" onClick={() => setOpen({ ...open, __root: !rootOpen })}>
          <Icon name={rootOpen ? 'chevronDown' : 'chevronRight'} size={12} />
        </span>
        <Icon name="assembly" size={15} />
        <span className="tlabel">Components</span>
        <span className="count">{feats.filter((f) => f.geometry.kind !== 'group').length}</span>
      </div>
      {rootOpen && roots.map((n) => row(n, depth + 1))}
    </>
  );
}
