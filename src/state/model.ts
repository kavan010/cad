import { featureDependencies } from '../doc/factory';
import { activeCount, type Feature } from '../doc/types';
import type { LengthUnit } from '../core/units';
import { kernel } from '../engine/kernelClient';
import type { ExportFormat } from '../kernel/protocol';
import { commit, refreshBodyOverrides } from './doc';
import { downloadBlob, safeFileName } from './persist';
import { getState, selKey, setState, toast, type SelItem } from './store';

// Model-level actions: selection, timeline, feature management, bodies.

export function select(item: SelItem, mode: 'replace' | 'toggle' | 'add' = 'replace') {
  const s = getState();
  const k = selKey(item);
  if (mode === 'replace') setState({ selection: [item] });
  else if (mode === 'add') {
    if (!s.selection.some((x) => selKey(x) === k)) setState({ selection: [...s.selection, item] });
  } else {
    setState({ selection: s.selection.some((x) => selKey(x) === k) ? s.selection.filter((x) => selKey(x) !== k) : [...s.selection, item] });
  }
}

export function clearSelection() {
  if (getState().selection.length) setState({ selection: [] });
}

export function setHover(item: SelItem | null) {
  const cur = getState().hover;
  if ((cur ? selKey(cur) : null) === (item ? selKey(item) : null)) return;
  setState({ hover: item });
}

export function isSelected(item: SelItem) {
  const k = selKey(item);
  return getState().selection.some((x) => selKey(x) === k);
}

// ---------- timeline ----------

export function setMarker(n: number | null) {
  const s = getState();
  if (!s.doc) return;
  const total = s.doc.features.length;
  const v = n === null || n >= total ? null : Math.max(0, n);
  if (v === s.doc.marker) return;
  commit('Move timeline marker', (d) => {
    d.marker = v;
  });
}

export function dependentsOf(id: string): Feature[] {
  const doc = getState().doc;
  if (!doc) return [];
  const out = new Set<string>([id]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const f of doc.features) {
      if (out.has(f.id)) continue;
      if (featureDependencies(f).some((d) => out.has(d))) {
        out.add(f.id);
        grew = true;
      }
    }
  }
  out.delete(id);
  return doc.features.filter((f) => out.has(f.id));
}

export function deleteFeature(id: string) {
  const s = getState();
  if (!s.doc) return;
  const idx = s.doc.features.findIndex((f) => f.id === id);
  if (idx < 0) return;
  const f = s.doc.features[idx];
  const deps = dependentsOf(id);
  if (s.sketch?.id === id) setState({ sketch: null, mode: { kind: 'model' } });
  commit(`Delete ${f.name}`, (d) => {
    d.features.splice(idx, 1);
    if (d.marker !== null && d.marker > idx) d.marker--;
  });
  setState({ selection: [] });
  if (deps.length) toast(`${deps.length} dependent feature${deps.length > 1 ? 's' : ''} may now fail: ${deps.map((x) => x.name).join(', ')}`, 'warn', 5000);
}

export function suppressFeature(id: string, on: boolean) {
  const f = getState().doc?.features.find((x) => x.id === id);
  if (!f) return;
  commit(`${on ? 'Suppress' : 'Unsuppress'} ${f.name}`, (d) => {
    const x = d.features.find((y) => y.id === id)!;
    if (on) x.suppressed = true;
    else delete x.suppressed;
  });
}

export function renameFeature(id: string, name: string) {
  const n = name.trim();
  if (!n) return;
  commit('Rename', (d) => {
    const x = d.features.find((y) => y.id === id);
    if (x) x.name = n;
  });
}

/** Move a feature in the history (dependency order is validated). */
export function moveFeature(id: string, toIndex: number): boolean {
  const s = getState();
  if (!s.doc) return false;
  const from = s.doc.features.findIndex((f) => f.id === id);
  if (from < 0 || from === toIndex) return false;
  const list = [...s.doc.features];
  const [f] = list.splice(from, 1);
  list.splice(toIndex > from ? toIndex - 1 : toIndex, 0, f);
  // every feature must come after its dependencies
  const pos = new Map(list.map((x, i) => [x.id, i] as const));
  for (const x of list) {
    for (const dep of featureDependencies(x)) {
      const p = pos.get(dep);
      if (p !== undefined && p > pos.get(x.id)!) {
        toast(`Cannot move: ${x.name} depends on ${list[p].name}`, 'warn');
        return false;
      }
    }
  }
  commit(`Reorder ${f.name}`, (d) => {
    const [g] = d.features.splice(from, 1);
    d.features.splice(toIndex > from ? toIndex - 1 : toIndex, 0, g);
  });
  return true;
}

export function setSketchVisible(id: string, visible: boolean) {
  commit(visible ? 'Show sketch' : 'Hide sketch', (d) => {
    const x = d.features.find((y) => y.id === id);
    if (x && x.type === 'sketch') x.visible = visible;
  });
}

export function setPlaneVisible(id: string, visible: boolean) {
  commit(visible ? 'Show plane' : 'Hide plane', (d) => {
    const x = d.features.find((y) => y.id === id);
    if (x && x.type === 'plane') x.visible = visible;
  });
}

// ---------- bodies ----------

export function setBodyHidden(id: string, hidden: boolean) {
  commit(hidden ? 'Hide body' : 'Show body', (d) => {
    d.bodies[id] = { ...(d.bodies[id] ?? {}), hidden };
  });
  refreshBodyOverrides();
}

export function renameBody(id: string, name: string) {
  const n = name.trim();
  if (!n) return;
  commit('Rename body', (d) => {
    d.bodies[id] = { ...(d.bodies[id] ?? {}), name: n };
  });
  refreshBodyOverrides();
}

export function setBodyMaterial(id: string, material: string | null) {
  commit('Body material', (d) => {
    const o = { ...(d.bodies[id] ?? {}) };
    if (material) o.material = material;
    else delete o.material;
    d.bodies[id] = o;
  });
}

export function setBodyColor(id: string, color: string | null) {
  commit(
    'Body colour',
    (d) => {
      const o = { ...(d.bodies[id] ?? {}) };
      if (color) o.color = color;
      else delete o.color;
      d.bodies[id] = o;
    },
    { merge: 'color:' + id },
  );
  refreshBodyOverrides();
}

export function setBodiesHidden(ids: string[], hidden: boolean) {
  if (!ids.length) return;
  commit(hidden ? 'Hide component' : 'Show component', (d) => {
    for (const id of ids) d.bodies[id] = { ...(d.bodies[id] ?? {}), hidden };
  });
  refreshBodyOverrides();
}

export function isolateBodies(ids: string[]) {
  const bodies = getState().regen?.bodies ?? [];
  const keep = new Set(ids);
  commit('Isolate', (d) => {
    for (const b of bodies) d.bodies[b.id] = { ...(d.bodies[b.id] ?? {}), hidden: !keep.has(b.id) };
  });
  refreshBodyOverrides();
}

export function showAllBodies() {
  commit('Show all bodies', (d) => {
    for (const k of Object.keys(d.bodies)) d.bodies[k] = { ...d.bodies[k], hidden: false };
  });
  refreshBodyOverrides();
}

export function isolateBody(id: string) {
  const bodies = getState().regen?.bodies ?? [];
  commit('Isolate body', (d) => {
    for (const b of bodies) d.bodies[b.id] = { ...(d.bodies[b.id] ?? {}), hidden: b.id !== id };
  });
  refreshBodyOverrides();
}

// ---------- document ----------

export function renameDocument(name: string) {
  const n = name.trim();
  if (!n) return;
  commit('Rename design', (d) => {
    d.name = n;
  });
}

export function setUnits(u: LengthUnit) {
  commit('Change units', (d) => {
    d.units = u;
  });
}

export function setOriginVisible(v: boolean) {
  commit(v ? 'Show origin' : 'Hide origin', (d) => {
    d.originVisible = v;
  });
}

export function rollToEnd() {
  setMarker(null);
}

export function markerIndex() {
  const d = getState().doc;
  return d ? activeCount(d) : 0;
}

export async function exportAs(format: ExportFormat) {
  const s = getState();
  if (!s.doc) return;
  const selBodies = s.selection.filter((x) => x.kind === 'body').map((x) => (x as { body: string }).body);
  try {
    toast(`Exporting ${format.toUpperCase()}…`, 'info', 1500);
    const out = await kernel().export({ doc: s.doc, format, bodies: selBodies.length ? selBodies : null, binary: true });
    downloadBlob(out.data as BlobPart, `${safeFileName(s.doc.name)}.${out.ext}`, out.mime);
    toast(`Exported ${format.toUpperCase()} (${(out.data.length / 1024).toFixed(1)} KB)`, 'success');
  } catch (e) {
    toast(`Export failed: ${e instanceof Error ? e.message : e}`, 'error', 6000);
  }
}
