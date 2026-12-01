import { castDraft } from 'immer';
import { del, get, set } from 'idb-keyval';
import { hashString, uid } from '../core/ids';
import { IDENTITY_PLACEMENT, matrixPlacement, placementMatrix } from '../core/xform';
import { uniqueComponentName } from '../doc/factory';
import type { BodyOverride, CadDocument, ComponentFeature, Feature, SketchFeature } from '../doc/types';
import { kernel } from '../engine/kernelClient';
import { encodeText } from '../exchange/codec';
import type { ComponentSpec } from '../library/types';
import { newId } from '../sketch/edit';
import { isReference, REFERENCE_IDS, type SketchData } from '../sketch/types';
import { commit, scheduleRegen } from './doc';
import { beginPlacement } from './components';
import { sketchCommit, sketchData } from './sketch';
import { getState, setState, toast, type InsertRequest } from './store';

// ---------------------------------------------------------------------------
// Cross-project copy & paste. A copy captures, as plain JSON:
//   - component instances (with nested sub-assemblies),
//   - bodies with the feature history that builds them (when that history
//     reproduces exactly those bodies) plus an exact B-rep snapshot,
//   - sketches.
// The payload goes to the system clipboard (other tabs / windows) and to an
// app clipboard in IndexedDB (survives switching designs).
// ---------------------------------------------------------------------------

export const CLIP_KIND = 'cadgod-clipboard';
const IDB_KEY = 'cadgod.clipboard';

export interface ClipPayload {
  kind: typeof CLIP_KIND;
  v: 1;
  from: { docId: string; name: string };
  at: number;
  /** Human summary ("2 components", "Body1 with 5 features"). */
  label: string;
  /** Component features (feature-level ids) in timeline order. */
  components: ComponentFeature[];
  /** Body history: features in timeline order and the bodies they build. */
  history: { features: Feature[]; bodies: string[]; exact: boolean } | null;
  /** Exact B-rep of the selected (non-component) bodies. */
  geometry: { brep: string; names: string[]; colors: (string | null)[] } | null;
  /** Appearance / names of copied bodies. */
  overrides: Record<string, BodyOverride>;
  sketch: SketchFeature | null;
}

let appClip: ClipPayload | null = null;

export const isClip = (x: unknown): x is ClipPayload => !!x && typeof x === 'object' && (x as ClipPayload).kind === CLIP_KIND && (x as ClipPayload).v === 1;

// ---------- copy ----------

function selectionParts() {
  const s = getState();
  const doc = s.doc!;
  const comps = new Set<string>();
  const bodies = new Set<string>();
  const sketches = new Set<string>();
  for (const it of s.selection) {
    if (it.kind === 'body' || it.kind === 'face' || it.kind === 'edge' || it.kind === 'vertex') {
      const comp = s.regen?.bodies.find((b) => b.id === it.body)?.comp;
      if (comp) comps.add(comp.split(':')[0]);
      else bodies.add(it.body);
    } else if (it.kind === 'feature') {
      const f = doc.features.find((x) => x.id === it.id);
      if (f?.type === 'component') comps.add(f.id);
      if (f?.type === 'sketch') sketches.add(f.id);
    } else if (it.kind === 'sketch' && !it.entity) sketches.add(it.sketch);
  }
  // nested components come along with their assembly
  let grew = true;
  while (grew) {
    grew = false;
    for (const f of doc.features) if (f.type === 'component' && f.parent && comps.has(f.parent) && !comps.has(f.id)) comps.add(f.id), (grew = true);
  }
  return { comps, bodies, sketches };
}

export async function copySelection(): Promise<boolean> {
  const s = getState();
  if (!s.doc) return false;
  if (s.sketch) {
    toast('Finish the sketch to copy it (select the sketch in the browser)', 'info');
    return false;
  }
  const { comps, bodies, sketches } = selectionParts();
  if (!comps.size && !bodies.size && !sketches.size) {
    toast('Select bodies, components or a sketch to copy', 'info');
    return false;
  }
  const doc = s.doc;
  const payload: ClipPayload = { kind: CLIP_KIND, v: 1, from: { docId: doc.id, name: doc.name }, at: Date.now(), label: '', components: [], history: null, geometry: null, overrides: {}, sketch: null };
  payload.components = doc.features.filter((f): f is ComponentFeature => f.type === 'component' && comps.has(f.id));
  const sk = [...sketches][0];
  if (sk && !comps.size && !bodies.size) payload.sketch = (doc.features.find((f) => f.id === sk) as SketchFeature) ?? null;
  if (bodies.size) {
    const ids = [...bodies];
    try {
      const [lin, brep] = await Promise.all([kernel().lineage({ doc, bodies: ids }), kernel().export({ doc, format: 'brep', bodies: ids })]);
      payload.history = { features: doc.features.filter((f) => lin.features.includes(f.id)), bodies: ids, exact: lin.exact };
      const views = ids.map((id) => s.regen?.bodies.find((b) => b.id === id));
      payload.geometry = { brep: encodeText(new TextDecoder().decode(brep.data)), names: views.map((v) => v?.name ?? 'Body'), colors: views.map((v) => v?.color ?? null) };
    } catch (e) {
      toast(`Copy failed: ${e instanceof Error ? e.message : e}`, 'error', 5000);
      return false;
    }
  }
  // body overrides (names, colours, materials) of everything copied
  const copiedBodies = new Set<string>([...bodies, ...(s.regen?.bodies ?? []).filter((b) => b.comp && comps.has(b.comp.split(':')[0])).map((b) => b.id)]);
  for (const [id, o] of Object.entries(doc.bodies)) if (copiedBodies.has(id)) payload.overrides[id] = o;
  const parts = [comps.size && `${comps.size} component${comps.size > 1 ? 's' : ''}`, bodies.size && `${bodies.size} bod${bodies.size > 1 ? 'ies' : 'y'}`, payload.sketch && payload.sketch.name].filter(Boolean);
  payload.label = parts.join(' + ');
  appClip = payload;
  const json = JSON.stringify(payload);
  set(IDB_KEY, payload).catch(() => {});
  try {
    await navigator.clipboard?.writeText(json);
  } catch {
    /* the app clipboard still works inside CADGOD */
  }
  toast(`Copied ${payload.label}${payload.history && !payload.history.exact ? ' (as geometry)' : ''}`, 'success', 2000);
  return true;
}

export async function appClipboard(): Promise<ClipPayload | null> {
  if (appClip) return appClip;
  try {
    const v = await get<ClipPayload>(IDB_KEY);
    if (isClip(v)) appClip = v;
  } catch {
    /* none */
  }
  return appClip;
}

export async function clearClipboard() {
  appClip = null;
  await del(IDB_KEY).catch(() => {});
}

// ---------- paste ----------

/** Give every feature id in the payload a fresh id (references follow). */
export function remapIds<T>(value: T, ids: string[]): { value: T; map: Map<string, string> } {
  const map = new Map(ids.map((id) => [id, 'f' + uid(7)]));
  if (!ids.length) return { value, map };
  const re = new RegExp(`\\b(${[...map.keys()].map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})\\b`, 'g');
  const text = JSON.stringify(value).replace(re, (m) => map.get(m) ?? m);
  return { value: JSON.parse(text) as T, map };
}

const uniqueFeatureName = (names: Set<string>, n: string) => {
  if (!names.has(n)) return n;
  let k = 2;
  while (names.has(`${n} (${k})`)) k++;
  return `${n} (${k})`;
};

/** Paste a payload into the open design. `geometryOnly` pastes bodies as exact B-rep. */
export function pastePayload(p: ClipPayload, opts: { geometryOnly?: boolean } = {}): boolean {
  const s = getState();
  if (!s.doc) return false;
  // sketches go into the open sketch when there is one
  if (p.sketch && s.sketch) return pasteSketchInto(p.sketch.data);
  const sameDoc = p.from.docId === s.doc.id;
  // one component into the same design: place the copy interactively
  if (sameDoc && p.components.length === 1 && !p.history && !p.sketch && p.components[0].geometry.kind !== 'group') {
    const c = p.components[0];
    beginPlacement({ spec: c.spec, geometry: c.geometry, origin: c.origin, parent: c.parent });
    return true;
  }
  const useHistory = !!p.history && p.history.exact && !opts.geometryOnly;
  const historyIds = useHistory ? p.history!.features.map((f) => f.id) : [];
  const ids = [...p.components.map((c) => c.id), ...historyIds, ...(p.sketch ? [p.sketch.id] : [])];
  const payloadFeatures: Feature[] = [...(useHistory ? p.history!.features : []), ...p.components, ...(p.sketch ? [p.sketch] : [])];
  const { value, map } = remapIds({ features: payloadFeatures, overrides: p.overrides }, ids);
  const copiedComp = new Set(p.components.map((c) => map.get(c.id)!));
  const target = selectedAssembly();
  let added = 0;
  const newBodies: string[] = [];
  commit(`Paste ${p.label}`, (d) => {
    const names = new Set(d.features.map((f) => f.name));
    const at = d.marker === null ? d.features.length : d.marker;
    const out: Feature[] = [];
    for (const f of value.features) {
      const g = { ...f } as Feature;
      if (g.type === 'component') {
        // parents outside the copy: attach to the selected assembly (or top level)
        if (!g.parent || !copiedComp.has(g.parent)) g.parent = target;
        g.name = uniqueComponentName(d as CadDocument, g.name);
        if (sameDoc) g.placement = matrixPlacement(offsetMatrix(placementMatrix(g.placement)));
      } else g.name = uniqueFeatureName(names, g.name);
      if (g.type === 'sketch' && g.plane.kind !== 'origin' && !historyIds.length) {
        // a face / plane it was drawn on does not exist here
        g.plane = { kind: 'origin', plane: 'XY' };
      }
      names.add(g.name);
      out.push(g);
    }
    d.features.splice(at, 0, ...castDraft(out));
    if (d.marker !== null) d.marker = at + out.length;
    for (const [id, o] of Object.entries(value.overrides)) d.bodies[id] = castDraft(o);
    added = out.length;
    if (useHistory) newBodies.push(...p.history!.bodies.map((b) => b.replace(/f[0-9a-z]{7}/g, (m) => map.get(m) ?? m)));
  });
  // bodies without usable history: exact geometry as one component
  if (p.geometry && !useHistory) {
    const spec: ComponentSpec = {
      ref: `clipboard:${hashString(p.geometry.brep)}`,
      version: 1,
      name: p.geometry.names.length === 1 ? p.geometry.names[0] : `Pasted bodies (${p.geometry.names.length})`,
      category: 'Pasted',
      manufacturer: '',
      mpn: '',
      description: `Copied from “${p.from.name}”`,
      verification: 'imported',
      fidelity: 'exact',
      dims: [],
      links: {},
      sources: [{ id: 'clip', title: `Copied from design “${p.from.name}”`, kind: 'derived' }],
      license: { id: 'none', name: 'Your design', redistributable: true },
      notes: ['Pasted as exact B-rep geometry: the original feature history also built other bodies.'],
      parts: [],
      interfaces: {},
    };
    const req: InsertRequest = { spec, geometry: { kind: 'file', format: 'brep', data: p.geometry.brep, hash: hashString(p.geometry.brep) }, origin: { kind: 'clipboard', fromDoc: p.from.docId, fromName: p.from.name }, parent: target };
    if (sameDoc) beginPlacement(req);
    else {
      commit('Paste geometry', (d) => {
        const at = d.marker === null ? d.features.length : d.marker;
        d.features.splice(at, 0, castDraft({ id: 'f' + uid(7), type: 'component', name: uniqueComponentName(d as CadDocument, spec.name), origin: req.origin, spec, geometry: req.geometry, placement: { pos: [...IDENTITY_PLACEMENT.pos], rot: [...IDENTITY_PLACEMENT.rot] }, parent: target } as ComponentFeature));
        if (d.marker !== null) d.marker = at + 1;
      });
      added++;
    }
  }
  scheduleRegen();
  if (added) {
    const how = useHistory ? ' with history' : p.geometry ? ' (exact geometry)' : '';
    toast(`Pasted ${p.label}${how}${p.from.docId !== s.doc.id ? ` from “${p.from.name}”` : ''}`, 'success', 3000);
    if (newBodies.length) setState({ selection: newBodies.map((body) => ({ kind: 'body' as const, body })) });
  }
  return true;
}

/** Copies pasted into the same design are offset so they are visible. */
function offsetMatrix(m: number[]): number[] {
  const out = m.slice();
  out[3] += 20;
  out[7] += 20;
  return out;
}

function selectedAssembly(): string | null {
  const s = getState();
  const sel = s.selection.find((x) => x.kind === 'feature');
  const f = sel && s.doc?.features.find((x) => x.id === (sel as { id: string }).id);
  return f?.type === 'component' && f.geometry.kind === 'group' ? f.id : null;
}

/** Merge copied sketch geometry into the open sketch (ids renumbered). */
export function mergeSketch(target: SketchData, src: SketchData): number {
  const skip = (id: string) => REFERENCE_IDS.has(id) || isReference(src, id);
  const ids = [...Object.keys(src.entities).filter((id) => !skip(id)), ...Object.keys(src.constraints)];
  const map = new Map<string, string>();
  for (const id of ids) map.set(id, newId(target, (/^[a-z]+/.exec(id)?.[0] ?? 'e').slice(0, 1)));
  const rename = (v: unknown): unknown => {
    if (typeof v === 'string') return map.get(v) ?? v;
    if (Array.isArray(v)) return v.map(rename);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, k === 'ref' ? x : rename(x)]));
    return v;
  };
  let n = 0;
  for (const [id, e] of Object.entries(src.entities)) {
    if (skip(id)) continue;
    // projected geometry becomes ordinary geometry
    const ne = rename(e) as SketchData['entities'][string];
    target.entities[ne.id] = ne;
    n++;
  }
  for (const [, c] of Object.entries(src.constraints)) {
    // drop constraints that tie to projected / missing geometry
    if (c.refs.some((r) => !(map.has(r) && !skip(r)) && !REFERENCE_IDS.has(r))) continue;
    const nc = rename(c) as SketchData['constraints'][string];
    target.constraints[nc.id] = nc;
  }
  return n;
}

function pasteSketchInto(src: SketchData): boolean {
  let n = 0;
  sketchCommit('Paste sketch geometry', (sk) => {
    n = mergeSketch(sk, src);
  });
  toast(`Pasted ${n} sketch entities`, 'success', 2000);
  void sketchData;
  return true;
}

/** Ctrl+V without a paste event (menu / command): system clipboard, then app clipboard. */
export async function pasteFromClipboard(opts: { geometryOnly?: boolean } = {}) {
  let p: ClipPayload | null = null;
  try {
    const t = await navigator.clipboard?.readText();
    if (t && t.includes(CLIP_KIND)) {
      const j = JSON.parse(t);
      if (isClip(j)) p = j;
    } else if (t) {
      const { importFromText } = await import('./importer');
      if (await importFromText(t)) return;
    }
  } catch {
    /* permission denied: use the app clipboard */
  }
  p = p ?? (await appClipboard());
  if (!p) {
    toast('The clipboard is empty: copy bodies, components or a sketch first (Ctrl+C)', 'info');
    return;
  }
  pastePayload(p, opts);
}
