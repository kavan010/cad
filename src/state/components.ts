import type { Draft } from 'immer';
import { castDraft } from 'immer';
import { hashString, stableStringify } from '../core/ids';
import type { V3 } from '../core/math';
import { matrixPlacement, mInv, mMul, mRot, placementMatrix, type M34, type Placement } from '../core/xform';
import { makeAssembly, makeComponent } from '../doc/factory';
import type { CadDocument, ComponentFeature, EmbeddedDesign } from '../doc/types';
import { kernel } from '../engine/kernelClient';
import { worldInterfaces } from '../library/geometry';
import { cleanVariant, entry, geometryFor, specFor, type LibEntry } from '../library/registry';
import type { ComponentInterfaces, ComponentSpec } from '../library/types';
import { addRecent } from '../library/userState';
import { commit, onRegen, requestFitOnNextRegen, scheduleRegen } from './doc';
import { cancelFeature } from './feature';
import { finishSketch } from './sketch';
import { getState, setState, toast, type InsertRequest, type PlacingState } from './store';

// ---------------------------------------------------------------------------
// Component instances: insertion (with interactive placement), editing,
// assembly membership and the public interface API used by analysis tools.
// ---------------------------------------------------------------------------

export function requestFromEntry(e: LibEntry, variant?: Record<string, string | number>, parent: string | null = null): InsertRequest {
  const v = cleanVariant(e.family, variant);
  return {
    spec: specFor(e, v),
    geometry: geometryFor(e, v),
    origin: { kind: 'library', provider: e.provider.id, family: e.family.id, ...(Object.keys(v).length ? { variant: v } : {}) },
    parent,
    key: e.key,
  };
}

/** Insert at the timeline marker; returns the new feature id. */
export function insertComponent(req: InsertRequest, placement: Placement, name?: string): string | null {
  const s = getState();
  if (!s.doc) return null;
  let id: string | null = null;
  commit(`Insert ${req.spec.name}`, (d) => {
    const f = makeComponent(d as CadDocument, { spec: req.spec, geometry: req.geometry, origin: req.origin, placement, parent: req.parent && d.features.some((x) => x.id === req.parent) ? req.parent : null, ...(name ? { name } : {}) });
    id = f.id;
    const at = d.marker === null ? d.features.length : d.marker;
    d.features.splice(at, 0, castDraft(f));
    if (d.marker !== null) d.marker = at + 1;
  });
  if (req.key) addRecent(req.key, req.origin.kind === 'library' ? req.origin.variant : undefined);
  scheduleRegen();
  return id;
}

// ---------- placement session ----------

const meshCache = new Map<string, Promise<{ parts: NonNullable<PlacingState['parts']>; bbox: [V3, V3] }>>();

/** Preview meshes of a spec + geometry in the local frame (cached). */
export function previewMeshes(req: Pick<InsertRequest, 'spec' | 'geometry' | 'origin'>): Promise<{ parts: NonNullable<PlacingState['parts']>; bbox: [V3, V3] }> {
  const key = JSON.stringify([req.spec.ref, req.spec.version, req.spec.variant ?? null, req.geometry.kind === 'file' ? req.geometry.hash : req.geometry.kind === 'design' ? req.geometry.hash : req.geometry.kind, req.spec.parts.length]);
  let p = meshCache.get(key);
  if (!p) {
    const feature = { ...makeComponent({ features: [] } as unknown as CadDocument, { spec: req.spec, geometry: req.geometry, origin: req.origin }), id: 'fpreview' };
    p = kernel()
      .componentMesh({ feature })
      .then((r) => {
        if (r.status.state === 'error') throw new Error(r.status.message ?? 'The component could not be built');
        return { parts: r.parts.map((x) => ({ mesh: x.mesh, color: x.color })), bbox: r.bbox };
      });
    p.catch(() => meshCache.delete(key));
    meshCache.set(key, p);
    while (meshCache.size > 80) meshCache.delete(meshCache.keys().next().value!);
  }
  return p;
}

export function beginPlacement(req: InsertRequest, opts: { multi?: boolean } = {}) {
  const s = getState();
  if (!s.doc) return;
  if (s.feature) cancelFeature();
  if (s.sketch) finishSketch();
  if (s.kernelState !== 'ready') {
    toast('The geometry kernel is still loading', 'info');
    return;
  }
  const placing: PlacingState = { req, label: req.spec.name, parts: null, bbox: null, base: 0, spin: 0, angle: 0, multi: !!opts.multi, xf: null, onFace: false, count: 0 };
  setState({ placing, mode: { kind: 'place' }, selection: [], hover: null, contextMenu: null, hint: placementHint(placing) });
  previewMeshes(req)
    .then((m) => {
      const cur = getState().placing;
      if (cur?.req === req) setState({ placing: { ...cur, parts: m.parts, bbox: m.bbox } });
    })
    .catch((e: Error) => {
      const cur = getState().placing;
      if (cur?.req === req) setState({ placing: { ...cur, error: e.message } });
      toast(`Cannot place ${req.spec.name}: ${e.message}`, 'error', 6000);
      cancelPlacement();
    });
}

export function placementHint(p: PlacingState) {
  return `Placing ${p.label}: click a face or the ground · R rotate 90° · Tab change base side · Shift+click place and continue · Enter place at origin · Esc ${p.count ? 'done' : 'cancel'}`;
}

export function updatePlacing(patch: Partial<PlacingState>) {
  const cur = getState().placing;
  if (!cur) return;
  const next = { ...cur, ...patch };
  setState({ placing: next, hint: placementHint(next) });
}

export function cancelPlacement() {
  if (!getState().placing) return;
  setState({ placing: null, mode: { kind: 'model' }, hint: '' });
}

/** Commit the current candidate. `keepGoing` places another copy afterwards. */
export function commitPlacement(xf: M34, keepGoing: boolean) {
  const p = getState().placing;
  if (!p) return;
  const placement = matrixPlacement(xf);
  if (p.req.feature) {
    const fid = p.req.feature;
    commit('Reposition component', (d) => {
      const f = d.features.find((x) => x.id === fid);
      if (f?.type === 'component') f.placement = placement;
    });
    scheduleRegen();
    cancelPlacement();
    selectComponentAfterRegen(fid);
    return;
  }
  const id = insertComponent(p.req, placement);
  const count = p.count + 1;
  if (keepGoing || p.multi) {
    updatePlacing({ count });
    toast(`Placed ${p.label} (${count})`, 'success', 1400);
    return;
  }
  cancelPlacement();
  if (id) {
    selectComponentAfterRegen(id);
    toast(`Inserted ${p.label}`, 'success', 2200);
  }
}

/** Select the new component's bodies once the kernel has produced them. */
function selectComponentAfterRegen(fid: string) {
  const off = onRegenOnce((v) => {
    const ids = v.bodies.filter((b) => b.comp === fid || b.comp?.startsWith(fid + ':')).map((b) => b.id);
    if (ids.length) setState({ selection: ids.map((body) => ({ kind: 'body' as const, body })) });
  });
  setTimeout(off, 10000);
}

const onceListeners = new Set<(v: NonNullable<ReturnType<typeof getState>['regen']>) => void>();
onRegen((v) => {
  const ls = [...onceListeners];
  onceListeners.clear();
  ls.forEach((l) => l(v));
});
function onRegenOnce(fn: (v: NonNullable<ReturnType<typeof getState>['regen']>) => void) {
  onceListeners.add(fn);
  return () => onceListeners.delete(fn);
}

/** Lay components out side by side along +X (gap in mm) once their geometry exists. */
export function arrangeAfterRegen(ids: string[], gap = 10) {
  if (ids.length < 2) return;
  const off = onRegenOnce((v) => {
    const boxes = ids.map((id) => {
      const bs = v.bodies.filter((b) => b.comp?.split(':')[0] === id);
      if (!bs.length) return null;
      const lo = [0, 1, 2].map((k) => Math.min(...bs.map((b) => b.bbox[0][k])));
      const hi = [0, 1, 2].map((k) => Math.max(...bs.map((b) => b.bbox[1][k])));
      return { id, lo, hi };
    });
    let cursor: number | null = null;
    const moves: { id: string; dx: number; dy: number }[] = [];
    for (const b of boxes) {
      if (!b) continue;
      if (cursor === null) cursor = b.lo[0];
      moves.push({ id: b.id, dx: cursor - b.lo[0], dy: -b.lo[1] });
      cursor += b.hi[0] - b.lo[0] + gap;
    }
    if (!moves.some((m) => Math.abs(m.dx) > 1e-9 || Math.abs(m.dy) > 1e-9)) return;
    commit('Arrange imported parts', (d) => {
      for (const m of moves) {
        const f = d.features.find((x) => x.id === m.id);
        if (f?.type === 'component') f.placement.pos = [f.placement.pos[0] + m.dx, f.placement.pos[1] + m.dy, f.placement.pos[2]];
      }
    });
    requestFitOnNextRegen();
    scheduleRegen();
  });
  setTimeout(off, 30000);
}

/** Start interactive repositioning of an existing component. */
export function repositionComponent(fid: string) {
  const f = getState().doc?.features.find((x) => x.id === fid);
  if (f?.type !== 'component') return;
  if (f.geometry.kind === 'group') {
    toast('An empty assembly has no geometry to place', 'info');
    return;
  }
  beginPlacement({ spec: f.spec, geometry: f.geometry, origin: f.origin, parent: f.parent, feature: fid });
}

// ---------- editing ----------

export function componentFeature(id: string): ComponentFeature | null {
  const f = getState().doc?.features.find((x) => x.id === id);
  return f?.type === 'component' ? f : null;
}

export function updateComponent(id: string, label: string, recipe: (f: Draft<ComponentFeature>) => void, merge?: string) {
  commit(
    label,
    (d) => {
      const f = d.features.find((x) => x.id === id);
      if (f?.type === 'component') recipe(f);
    },
    merge ? { merge } : {},
  );
}

/** A component feature and every component nested below it. */
export function componentFamilyIds(fid: string): string[] {
  const doc = getState().doc;
  const out = new Set<string>([fid]);
  if (!doc) return [fid];
  let grew = true;
  while (grew) {
    grew = false;
    for (const f of doc.features) if (f.type === 'component' && f.parent && out.has(f.parent) && !out.has(f.id)) out.add(f.id), (grew = true);
  }
  return [...out];
}

/** Bodies of a component and its sub-components. */
export function componentBodyIds(fid: string): string[] {
  const fam = new Set(componentFamilyIds(fid));
  return (getState().regen?.bodies ?? []).filter((b) => b.comp && fam.has(b.comp.split(':')[0])).map((b) => b.id);
}

/** Centre of a component's bounding box (world), or its origin when it has no bodies. */
export function componentCenter(fid: string): V3 | null {
  const ids = new Set(componentBodyIds(fid));
  const bs = (getState().regen?.bodies ?? []).filter((b) => ids.has(b.id) && !b.hidden);
  if (!bs.length) {
    const c = getState().regen?.components.find((x) => x.id === fid);
    return c ? [c.xf[3], c.xf[7], c.xf[11]] : null;
  }
  return [0, 1, 2].map((k) => (Math.min(...bs.map((b) => b.bbox[0][k])) + Math.max(...bs.map((b) => b.bbox[1][k]))) / 2) as V3;
}

/** Later Move / Joint features that also position this component. */
export function positionedLater(fid: string): { joints: string[]; moves: string[] } {
  const doc = getState().doc;
  if (!doc) return { joints: [], moves: [] };
  const idx = doc.features.findIndex((f) => f.id === fid);
  const fam = componentFamilyIds(fid);
  const mine = (name: string) => fam.some((id) => name === id || name.startsWith(id + '/') || name.startsWith(id + '.') || name.startsWith(id + ':'));
  const snapMine = (sn: { kind: string; face?: { name: string }; edge?: { faces: string[] } } | null) => !!sn && (sn.kind === 'face' ? mine(sn.face!.name) : (sn.edge?.faces ?? []).some(mine));
  const joints: string[] = [],
    moves: string[] = [];
  for (const f of doc.features.slice(idx + 1)) {
    if (f.suppressed) continue;
    if (f.type === 'joint' && snapMine(f.moving as never)) joints.push(f.name);
    if (f.type === 'move' && !f.copy && f.bodies.some(mine)) moves.push(f.name);
  }
  return { joints, moves };
}

/**
 * Apply a world-space rigid motion to a component (and its sub-components).
 * When later Move features also move it, the motion is carried through them
 * so the part ends up where it was dragged.
 */
export function transformComponent(fid: string, delta: M34, label = 'Move component', merge?: string) {
  const s = getState();
  if (!s.doc) return;
  const fam = componentFamilyIds(fid);
  const world = new Map((s.regen?.components ?? []).map((c) => [c.id, c.xf]));
  commit(
    label,
    (d) => {
      for (const id of fam) {
        const f = d.features.find((x) => x.id === id);
        if (f?.type !== 'component') continue;
        const P = placementMatrix(f.placement as Placement);
        const xf = world.get(id);
        // later = world * P^-1 (motion applied by features after this one)
        const later = xf ? mMul(xf, mInv(P)) : null;
        const local = later ? mMul(mInv(later), mMul(delta, later)) : delta;
        f.placement = castDraft(matrixPlacement(mMul(local, P)));
      }
    },
    merge ? { merge } : {},
  );
  scheduleRegen();
}

export function setComponentPlacement(id: string, placement: Placement) {
  const f = componentFeature(id);
  if (!f) return;
  // as a world motion, so sub-components follow
  const delta = mMul(placementMatrix(placement), mInv(placementMatrix(f.placement)));
  const fam = componentFamilyIds(id);
  if (fam.length === 1) updateComponent(id, 'Move component', (x) => void (x.placement = castDraft(placement)), 'place:' + id);
  else transformComponent(id, delta, 'Move component', 'place:' + id);
}

/** Rotate a component by `deg` about an axis through the centre of its bounding box. */
export function rotateComponent(id: string, axis: 'x' | 'y' | 'z' | V3, deg = 90) {
  const c = componentCenter(id);
  if (!c) return;
  const a: V3 = Array.isArray(axis) ? axis : axis === 'x' ? [1, 0, 0] : axis === 'y' ? [0, 1, 0] : [0, 0, 1];
  transformComponent(id, mRot(c, a, (deg * Math.PI) / 180), `Rotate component ${deg}°`);
}

export function startTransform(fid: string) {
  const f = componentFeature(fid);
  if (!f) return;
  const later = positionedLater(fid);
  if (later.joints.length) toast(`${later.joints.join(', ')} also position${later.joints.length > 1 ? '' : 's'} this part: moving it here is overridden by the joint. Edit or suppress the joint to move it freely.`, 'warn', 6000);
  const sel = componentBodyIds(fid).map((body) => ({ kind: 'body' as const, body }));
  setState({ transforming: fid, selection: [{ kind: 'feature', id: fid }, ...sel], hint: 'Drag an arrow to move, a square to slide in a plane, a ring to rotate (15° steps) · Shift for free movement · Esc when done' });
}

export function endTransform() {
  if (getState().transforming) setState({ transforming: null, hint: '' });
}

/** Change the library variant (size / length…) keeping placement and identity. */
export function setComponentVariant(id: string, variant: Record<string, string | number>) {
  const f = componentFeature(id);
  if (!f || f.origin.kind !== 'library') return;
  const e = entry(`${f.origin.provider}:${f.origin.family}`);
  if (!e) {
    toast('This component’s library entry is not available here', 'warn');
    return;
  }
  const v = cleanVariant(e.family, { ...(f.origin.variant ?? {}), ...variant });
  const spec = specFor(e, v);
  updateComponent(id, `Change ${f.name}`, (d) => {
    d.spec = castDraft(spec);
    d.geometry = castDraft(geometryFor(e, v));
    d.origin = { kind: 'library', provider: e.provider.id, family: e.family.id, variant: v };
    if (d.name === f.spec.name || d.name.startsWith(f.spec.name + ' (')) d.name = d.name.replace(f.spec.name, spec.name);
  });
}

export function setComponentParent(id: string, parent: string | null) {
  const doc = getState().doc;
  if (!doc) return;
  // no cycles: the new parent may not be inside this component
  let p = parent;
  while (p) {
    if (p === id) {
      toast('A component cannot be placed inside itself', 'warn');
      return;
    }
    const f = doc.features.find((x) => x.id === p);
    p = f?.type === 'component' ? f.parent : null;
  }
  commit(parent ? 'Move into assembly' : 'Move to top level', (d) => {
    const f = d.features.find((x) => x.id === id);
    if (f?.type === 'component') f.parent = parent;
  });
}

export function newAssembly(name = 'Assembly', parent: string | null = null): string | null {
  const s = getState();
  if (!s.doc) return null;
  let id: string | null = null;
  commit('New assembly', (d) => {
    const a = makeAssembly(d as CadDocument, name, parent);
    id = a.id;
    const at = d.marker === null ? d.features.length : d.marker;
    d.features.splice(at, 0, castDraft(a));
    if (d.marker !== null) d.marker = at + 1;
  });
  return id;
}

/** Component features that can contain others (for "Insert into"). */
export function assemblies(): { id: string; name: string; depth: number }[] {
  const doc = getState().doc;
  if (!doc) return [];
  const comps = doc.features.filter((f): f is ComponentFeature => f.type === 'component');
  const out: { id: string; name: string; depth: number }[] = [];
  const walk = (parent: string | null, depth: number) => {
    for (const c of comps.filter((x) => x.parent === parent)) {
      if (c.geometry.kind === 'group' || comps.some((x) => x.parent === c.id)) out.push({ id: c.id, name: c.name, depth });
      walk(c.id, depth + 1);
    }
  };
  walk(null, 0);
  return out;
}

// ---------- interface API (consumed by analysis, BOM, AI tooling) ----------

export interface ComponentInstanceInfo {
  id: string;
  feature: string;
  name: string;
  parent: string | null;
  bodies: string[];
  spec: ComponentSpec | null;
  /** Local-to-world transform. */
  xf: number[];
  /** Interfaces in world coordinates (mm). */
  interfaces: ComponentInterfaces;
}

/** Every evaluated component instance with world-space interfaces. */
export function componentInstances(): ComponentInstanceInfo[] {
  const s = getState();
  if (!s.doc || !s.regen) return [];
  const feats = new Map(s.doc.features.filter((f): f is ComponentFeature => f.type === 'component').map((f) => [f.id, f]));
  return s.regen.components.map((c) => {
    const f = feats.get(c.feature);
    const spec = c.id === c.feature ? (f?.spec ?? null) : null;
    return { id: c.id, feature: c.feature, name: c.name, parent: c.parent, bodies: c.bodies, spec, xf: c.xf, interfaces: spec ? worldInterfaces(spec.interfaces, c.xf) : {} };
  });
}

/** The component owning a body (top-most feature-level component). */
export function componentOfBody(bodyId: string): ComponentFeature | null {
  const s = getState();
  const b = s.regen?.bodies.find((x) => x.id === bodyId);
  if (!b?.comp) return null;
  const fid = b.comp.split(':')[0];
  return componentFeature(fid);
}

/** Public, stable API for other features / scripts (also exposed on window.cadgod). */
export const componentApi = {
  instances: componentInstances,
  /** Mounting holes of every component, world coordinates. */
  mountingHoles: () => componentInstances().flatMap((c) => (c.interfaces.holes ?? []).filter((h) => h.kind === 'mounting').map((h) => ({ component: c.name, componentId: c.id, ...h }))),
  connectors: () => componentInstances().flatMap((c) => (c.interfaces.connectors ?? []).map((k) => ({ component: c.name, componentId: c.id, ...k }))),
  clearances: () => componentInstances().flatMap((c) => (c.interfaces.clearances ?? []).map((k) => ({ component: c.name, componentId: c.id, ...k }))),
};

export const placementOf = (f: ComponentFeature): M34 => placementMatrix(f.placement);

// ---------- designs as components (cross-project reuse with history) ----------

/** Insert request for another design, embedded with its full feature history. */
export function designRequest(src: CadDocument, source: 'community' | 'local', parent: string | null = null): InsertRequest {
  const design: EmbeddedDesign = { name: src.name, units: src.units, features: src.features, bodies: src.bodies ?? {} };
  const url = typeof location !== 'undefined' ? `${location.origin}/?p=${src.id}` : undefined;
  const spec: ComponentSpec = {
    ref: `design:${src.id}`,
    version: 1,
    name: src.name,
    category: source === 'community' ? 'Community designs' : 'My designs',
    manufacturer: source === 'community' ? 'Community design' : 'Your design',
    mpn: '',
    description: `${src.features.length} features, embedded with full history`,
    verification: source === 'community' ? 'community' : 'imported',
    fidelity: 'exact',
    dims: [],
    links: url ? { product: url } : {},
    sources: [{ id: 'design', title: `CADGOD ${source === 'community' ? 'public gallery' : 'local'} design “${src.name}”`, kind: source === 'community' ? 'community' : 'derived', ...(url ? { url } : {}) }],
    license:
      source === 'community'
        ? { id: 'unspecified', name: 'Shared in the CADGOD public gallery — no licence stated', attribution: `Design “${src.name}” (${src.id}) by its author`, redistributable: false }
        : { id: 'none', name: 'Your design', redistributable: true },
    notes: ['The original feature history is embedded: open the source design to edit it, then re-insert to update.'],
    parts: [],
    interfaces: {},
  };
  return { spec, geometry: { kind: 'design', design, hash: hashString(stableStringify(src.features)) }, origin: { kind: 'design', docId: src.id, name: src.name, source }, parent };
}
