import { exportSketchDxf } from '../state/exchange';
import { beginCreateSketch, editFeature, startFeature } from '../state/feature';
import { deleteFeature, isolateBody, select, setBodyColor, setBodyHidden, setMarker, setPlaneVisible, setSketchVisible, showAllBodies, suppressFeature } from '../state/model';
import { createSketch, finishSketch, setSketchTool, sketchData, toggleConstruction, toggleDimensionDriving, deleteSketchSelection } from '../state/sketch';
import { getState, selKey, setState, type ContextMenuItem, type SelItem } from '../state/store';
import { isDimension } from '../sketch/types';
import { applyConstraint, runCommand } from './commands';
import { componentOfBody, repositionComponent, rotateComponent, startTransform } from '../state/components';
import { viewport } from './viewportRef';

const sep: ContextMenuItem = { label: '', separator: true };

export const BODY_COLORS: { name: string; color: string | null }[] = [
  { name: 'Default', color: null },
  { name: 'Aluminium', color: '#c9ced6' },
  { name: 'Graphite', color: '#4a4f57' },
  { name: 'Steel blue', color: '#6f8fb3' },
  { name: 'Signal red', color: '#c8463d' },
  { name: 'Orange', color: '#e48a32' },
  { name: 'Lime', color: '#8bb24a' },
  { name: 'Teal', color: '#3aa39a' },
  { name: 'Brass', color: '#c7a64e' },
  { name: 'White', color: '#eceef1' },
];

export function bodyMenu(id: string): ContextMenuItem[] {
  const b = getState().regen?.bodies.find((x) => x.id === id);
  if (!b) return [];
  return [
    { label: b.hidden ? 'Show body' : 'Hide body', icon: b.hidden ? 'eye' : 'eyeOff', run: () => setBodyHidden(id, !b.hidden) },
    { label: 'Isolate', icon: 'body', run: () => isolateBody(id) },
    { label: 'Show all bodies', icon: 'eye', run: showAllBodies },
    sep,
    { label: 'Rename…', icon: 'edit', run: () => setState({ renaming: `body:${id}` }) },
    { label: 'Edit creating feature', icon: 'history', run: () => editFeature(b.creator) },
    { label: 'Combine with…', icon: 'combine', run: () => {
        select({ kind: 'body', body: id }, 'replace');
        startFeature('combine');
      } },
    sep,
    ...BODY_COLORS.map((c) => ({ label: `Colour: ${c.name}`, icon: 'palette', run: () => setBodyColor(id, c.color) })),
  ];
}

export function featureMenu(id: string): ContextMenuItem[] {
  const s = getState();
  const idx = s.doc?.features.findIndex((f) => f.id === id) ?? -1;
  const f = s.doc?.features[idx];
  if (!f) return [];
  const items: ContextMenuItem[] = [
    { label: f.type === 'sketch' ? 'Edit sketch' : 'Edit feature', icon: 'edit', run: () => editFeature(id) },
    { label: 'Rename…', icon: 'edit', run: () => setState({ renaming: `feature:${id}` }) },
  ];
  if (f.type === 'sketch') items.push({ label: f.visible ? 'Hide sketch' : 'Show sketch', icon: f.visible ? 'eyeOff' : 'eye', run: () => setSketchVisible(id, !f.visible) });
  if (f.type === 'sketch') items.push({ label: 'Export as DXF', icon: 'download', run: () => exportSketchDxf(id) });
  if (f.type === 'plane') items.push({ label: f.visible ? 'Hide plane' : 'Show plane', icon: f.visible ? 'eyeOff' : 'eye', run: () => setPlaneVisible(id, !f.visible) });
  if (f.type === 'sketch')
    items.push({ label: 'Extrude profiles', icon: 'extrude', run: () => {
        select({ kind: 'sketch', sketch: id }, 'replace');
        startFeature('extrude');
      } });
  items.push(
    sep,
    { label: f.suppressed ? 'Unsuppress' : 'Suppress', icon: 'suppress', run: () => suppressFeature(id, !f.suppressed) },
    { label: 'Roll timeline to here', icon: 'marker', run: () => setMarker(idx + 1) },
    sep,
    { label: 'Delete', icon: 'trash', danger: true, run: () => deleteFeature(id) },
  );
  return items;
}

export function planeMenu(plane: string): ContextMenuItem[] {
  const ref = plane === 'XY' || plane === 'XZ' || plane === 'YZ' ? ({ kind: 'origin', plane } as const) : ({ kind: 'plane', id: plane } as const);
  return [
    { label: 'Create sketch on plane', icon: 'sketch', run: () => createSketch(ref) },
    { label: 'Offset plane from here', icon: 'offsetPlane', run: () => {
        select({ kind: 'plane', plane }, 'replace');
        startFeature('plane');
      } },
  ];
}

function creatorOf(name: string) {
  const i = name.indexOf('/');
  return i > 0 ? name.slice(0, i) : null;
}

export function viewportMenu(target: SelItem | null): ContextMenuItem[] {
  const s = getState();
  if (target && !s.selection.some((x) => selKey(x) === selKey(target))) select(target, 'replace');
  const items: ContextMenuItem[] = [];
  const comp = target && (target.kind === 'face' || target.kind === 'edge' || target.kind === 'body') ? componentOfBody(target.body) : null;
  if (comp) {
    const n = target?.kind === 'face' ? s.regen?.bodies.find((b) => b.id === target.body)?.mesh.faces[target.index]?.normal : undefined;
    items.push(
      { label: `Move / rotate ${comp.name}`, icon: 'move', shortcut: 'T', run: () => startTransform(comp.id) },
      { label: n ? 'Turn 90° about this face' : 'Turn 90° about Z', icon: 'redo', run: () => rotateComponent(comp.id, n ?? 'z', 90) },
      { label: 'Reposition (place again)', icon: 'place', run: () => repositionComponent(comp.id) },
      sep,
    );
  }
  if (target?.kind === 'face') {
    const b = s.regen?.bodies.find((x) => x.id === target.body);
    const f = b?.mesh.faces[target.index];
    if (f?.type === 'plane') items.push({ label: 'Create sketch on face', icon: 'sketch', run: () => beginCreateSketch() });
    items.push({ label: 'Fillet face edges', icon: 'fillet', run: () => startFeature('fillet') }, { label: 'Chamfer face edges', icon: 'chamfer', run: () => startFeature('chamfer') });
    if (f?.type === 'plane') items.push({ label: 'Offset plane from face', icon: 'offsetPlane', run: () => startFeature('plane') });
    const cr = creatorOf(target.name);
    if (cr) items.push(sep, { label: 'Edit feature that made this face', icon: 'history', run: () => editFeature(cr) });
    items.push(sep, ...bodyMenu(target.body).slice(0, 3));
  } else if (target?.kind === 'edge') {
    items.push({ label: 'Fillet', icon: 'fillet', shortcut: 'F', run: () => startFeature('fillet') }, { label: 'Chamfer', icon: 'chamfer', run: () => startFeature('chamfer') });
    items.push(sep, ...bodyMenu(target.body).slice(0, 3));
  } else if (target?.kind === 'profile') {
    items.push({ label: 'Extrude', icon: 'extrude', shortcut: 'E', run: () => startFeature('extrude') }, { label: 'Edit sketch', icon: 'edit', run: () => editFeature(target.sketch) });
  } else if (target?.kind === 'sketch') {
    items.push(...featureMenu(target.sketch));
  } else if (target?.kind === 'plane') {
    items.push(...planeMenu(target.plane));
  } else {
    items.push(
      { label: 'Create sketch', icon: 'sketch', shortcut: 'S', run: () => beginCreateSketch() },
      sep,
      { label: 'Fit to screen', icon: 'fit', shortcut: 'F6', run: () => viewport()?.fitAll() },
      { label: 'Home view', icon: 'home', shortcut: '0', run: () => viewport()?.setView('iso') },
      { label: 'Toggle perspective', icon: 'perspective', run: () => runCommand('view.projection') },
      sep,
      { label: 'Undo', icon: 'undo', shortcut: 'Ctrl+Z', disabled: !s.past.length, run: () => runCommand('edit.undo') },
      { label: 'Redo', icon: 'redo', shortcut: 'Ctrl+Y', disabled: !s.future.length, run: () => runCommand('edit.redo') },
      sep,
      { label: 'Search commands…', icon: 'search', shortcut: 'Ctrl+K', run: () => setState({ paletteOpen: true }) },
    );
  }
  return items;
}

export function sketchMenu(): ContextMenuItem[] {
  const s = getState();
  const data = sketchData();
  const sel = s.sketch?.selection ?? [];
  if (!data) return [];
  if (sel.length) {
    const items: ContextMenuItem[] = [];
    const dims = sel.filter((id) => data.constraints[id] && isDimension(data.constraints[id]));
    if (dims.length === 1) {
      const c = data.constraints[dims[0]];
      if (c.driving !== false) items.push({ label: 'Edit value', icon: 'edit', run: () => viewport()?.editDimension(dims[0]) });
      items.push({ label: c.driving === false ? 'Make driving' : 'Make driven (reference)', icon: 'dimension', run: () => toggleDimensionDriving(dims[0]) });
    }
    items.push(
      { label: 'Toggle construction', icon: 'construction', shortcut: 'X', run: toggleConstruction },
      { label: 'Fix / Unfix', icon: 'fix', run: () => applyConstraint('fix') },
      sep,
      { label: 'Horizontal', icon: 'horizontal', run: () => applyConstraint('horizontal') },
      { label: 'Vertical', icon: 'vertical', run: () => applyConstraint('vertical') },
      { label: 'Coincident', icon: 'coincident', run: () => applyConstraint('coincident') },
      { label: 'Parallel', icon: 'parallel', run: () => applyConstraint('parallel') },
      { label: 'Perpendicular', icon: 'perpendicular', run: () => applyConstraint('perpendicular') },
      { label: 'Equal', icon: 'equal', run: () => applyConstraint('equal') },
      { label: 'Tangent', icon: 'tangent', run: () => applyConstraint('tangent') },
      sep,
      { label: 'Delete', icon: 'trash', shortcut: 'Del', danger: true, run: deleteSketchSelection },
    );
    return items;
  }
  return [
    { label: 'Finish sketch', icon: 'finish', shortcut: 'Ctrl+Enter', run: finishSketch },
    sep,
    { label: 'Line', icon: 'line', shortcut: 'L', run: () => setSketchTool('line') },
    { label: 'Rectangle', icon: 'rect', shortcut: 'R', run: () => setSketchTool('rect') },
    { label: 'Circle', icon: 'circle', shortcut: 'C', run: () => setSketchTool('circle') },
    { label: 'Dimension', icon: 'dimension', shortcut: 'D', run: () => setSketchTool('dimension') },
    { label: 'Trim', icon: 'trim', shortcut: 'T', run: () => setSketchTool('trim') },
    sep,
    { label: 'Look at', icon: 'sketch', run: () => viewport()?.lookAtSketch() },
    { label: 'Undo', icon: 'undo', shortcut: 'Ctrl+Z', disabled: !s.past.length, run: () => runCommand('edit.undo') },
  ];
}
