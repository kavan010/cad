import { castDraft, produce, type Draft } from 'immer';
import { makeChamfer, makeCombine, makeExtrude, makeFillet, makePlane } from '../doc/factory';
import { activeCount, FEATURE_LABELS, type ExtrudeFeature, type Feature, type PlaneRef, type ProfileRef } from '../doc/types';
import type { EdgeRef } from '../sketch/types';
import { commit, scheduleRegen } from './doc';
import { arrangementOf, profileRefOf } from './regions';
import { createSketch, enterSketch, finishSketch } from './sketch';
import { getState, setState, toast, type SelItem } from './store';

// ---------------------------------------------------------------------------
// Feature creation / editing sessions with live preview.
// ---------------------------------------------------------------------------

export type CreatableFeature = 'extrude' | 'fillet' | 'chamfer' | 'combine' | 'plane';

export const DEFAULT_INPUT: Record<Feature['type'], string | null> = {
  sketch: null,
  extrude: 'profiles',
  fillet: 'edges',
  chamfer: 'edges',
  combine: 'target',
  plane: 'ref',
};

export function edgeRefOf(item: Extract<SelItem, { kind: 'edge' }>): EdgeRef | null {
  const b = getState().regen?.bodies.find((x) => x.id === item.body);
  const e = b?.mesh.edges[item.index];
  if (!e) return null;
  return { faces: e.name.split('|'), mid: e.mid };
}

/** Edges bounding a face (for "fillet all edges of this face"). */
export function faceEdgeRefs(item: Extract<SelItem, { kind: 'face' }>): EdgeRef[] {
  const b = getState().regen?.bodies.find((x) => x.id === item.body);
  if (!b) return [];
  return b.mesh.edges
    .filter((e) => e.faces.includes(item.index) && e.faces.length === 2)
    .map((e) => ({ faces: e.name.split('|'), mid: e.mid }));
}

export function profileRefFromSel(item: Extract<SelItem, { kind: 'profile' }>): ProfileRef | null {
  const f = getState().doc?.features.find((x) => x.id === item.sketch);
  if (!f || f.type !== 'sketch') return null;
  const r = arrangementOf(f.data).regions[item.region];
  return r ? profileRefOf(item.sketch, r) : null;
}

export function planeRefFromSel(item: SelItem): PlaneRef | null {
  if (item.kind === 'plane') {
    if (item.plane === 'XY' || item.plane === 'XZ' || item.plane === 'YZ') return { kind: 'origin', plane: item.plane };
    return { kind: 'plane', id: item.plane };
  }
  if (item.kind === 'face') {
    const b = getState().regen?.bodies.find((x) => x.id === item.body);
    const fi = b?.mesh.faces[item.index];
    if (!fi || fi.type !== 'plane') return null;
    return { kind: 'face', face: { name: fi.name, pt: item.point, n: fi.normal } };
  }
  return null;
}

const sameEdge = (a: EdgeRef, b: EdgeRef) =>
  a.faces.slice().sort().join('|') === b.faces.slice().sort().join('|') && Math.hypot(a.mid[0] - b.mid[0], a.mid[1] - b.mid[1], a.mid[2] - b.mid[2]) < 1e-4;
const sameProfile = (a: ProfileRef, b: ProfileRef) => a.sketch === b.sketch && a.curves.join() === b.curves.join() && (a.holes ?? []).join() === (b.holes ?? []).join();

function singleProfileOf(sketchId: string): ProfileRef[] {
  const f = getState().doc?.features.find((x) => x.id === sketchId);
  if (!f || f.type !== 'sketch') return [];
  const regions = arrangementOf(f.data).regions;
  return regions.length === 1 ? [profileRefOf(sketchId, regions[0])] : [];
}

export function startFeature(type: CreatableFeature) {
  const s0 = getState();
  if (!s0.doc) return;
  let lastSketch: string | null = null;
  if (s0.mode.kind === 'sketch' && s0.sketch) {
    lastSketch = s0.sketch.id;
    finishSketch();
  }
  if (getState().feature) cancelFeature();
  const s = getState();
  const doc = s.doc!;
  const sel = s.selection;
  let draft: Feature;
  switch (type) {
    case 'extrude': {
      let profiles = sel.filter((x) => x.kind === 'profile').map((x) => profileRefFromSel(x as never)).filter(Boolean) as ProfileRef[];
      if (!profiles.length) {
        const selSketch = (sel.find((x) => x.kind === 'sketch') as Extract<SelItem, { kind: 'sketch' }> | undefined)?.sketch;
        const sk = selSketch ?? lastSketch ?? (sel.length ? null : s.lastSketch);
        if (sk && doc.features.some((f) => f.id === sk)) profiles = singleProfileOf(sk);
      }
      // sketches drawn on a face extrude away from it: join by default
      let op: ExtrudeFeature['op'] = s.regen?.bodies.length ? 'join' : 'new';
      const skId = profiles[0]?.sketch;
      const skF = skId ? doc.features.find((x) => x.id === skId) : undefined;
      if (skF?.type === 'sketch' && skF.plane.kind === 'origin' && s.regen?.bodies.length) op = 'new';
      draft = makeExtrude(doc, { profiles, op });
      break;
    }
    case 'fillet':
    case 'chamfer': {
      const edges: EdgeRef[] = [];
      for (const x of sel) {
        if (x.kind === 'edge') {
          const r = edgeRefOf(x);
          if (r) edges.push(r);
        } else if (x.kind === 'face') edges.push(...faceEdgeRefs(x));
      }
      const uniq = edges.filter((e, i) => edges.findIndex((o) => sameEdge(o, e)) === i);
      draft = type === 'fillet' ? makeFillet(doc, { edges: uniq }) : makeChamfer(doc, { edges: uniq });
      break;
    }
    case 'combine': {
      const bodies = sel.filter((x) => x.kind === 'body').map((x) => (x as Extract<SelItem, { kind: 'body' }>).body);
      draft = makeCombine(doc, { target: bodies[0] ?? null, tools: bodies.slice(1) });
      break;
    }
    case 'plane': {
      const ref = sel.map(planeRefFromSel).find(Boolean) ?? null;
      draft = makePlane(doc, ref ?? { kind: 'origin', plane: 'XY' }, 10);
      break;
    }
  }
  let input = DEFAULT_INPUT[draft.type];
  if (draft.type === 'combine' && draft.target) input = 'tools';
  setState({
    mode: { kind: 'feature' },
    feature: { mode: 'create', draft, index: activeCount(doc), input },
    selection: [],
    hover: null,
    planePick: null,
  });
  scheduleRegen();
}

export function editFeature(id: string) {
  const s = getState();
  if (!s.doc) return;
  const index = s.doc.features.findIndex((f) => f.id === id);
  if (index < 0) return;
  const f = s.doc.features[index];
  if (s.mode.kind === 'sketch') finishSketch();
  if (getState().feature) cancelFeature();
  if (f.type === 'sketch') {
    enterSketch(id);
    return;
  }
  setState({
    mode: { kind: 'feature' },
    feature: { mode: 'edit', draft: f, index, input: DEFAULT_INPUT[f.type] },
    selection: [],
    hover: null,
  });
  scheduleRegen();
}

export function updateDraft(recipe: (d: Draft<Feature>) => void) {
  const s = getState();
  if (!s.feature) return;
  const draft = produce(s.feature.draft, recipe);
  if (draft === s.feature.draft) return;
  setState({ feature: { ...s.feature, draft } });
  scheduleRegen();
}

export function setFeatureInput(input: string | null) {
  const s = getState();
  if (s.feature) setState({ feature: { ...s.feature, input } });
}

/** Route a viewport pick into the active feature input. */
export function featurePick(item: SelItem, additive = true) {
  const s = getState();
  const fs = s.feature;
  if (!fs) return;
  const d = fs.draft;
  if (d.type === 'extrude' && item.kind === 'profile') {
    const ref = profileRefFromSel(item);
    if (!ref) return;
    updateDraft((x) => {
      const e = x as Draft<ExtrudeFeature>;
      const i = e.profiles.findIndex((p) => sameProfile(p as ProfileRef, ref));
      if (i >= 0) e.profiles.splice(i, 1);
      else if (additive) e.profiles.push(castDraft(ref));
      else e.profiles = [castDraft(ref)];
    });
    return;
  }
  if (d.type === 'extrude' && fs.input === 'targets' && item.kind === 'body') {
    updateDraft((x) => {
      const e = x as Draft<ExtrudeFeature>;
      const cur = e.targets ?? [];
      e.targets = cur.includes(item.body) ? cur.filter((b) => b !== item.body) : [...cur, item.body];
      if (!e.targets.length) e.targets = null;
    });
    return;
  }
  if ((d.type === 'fillet' || d.type === 'chamfer') && (item.kind === 'edge' || item.kind === 'face')) {
    const refs = item.kind === 'edge' ? [edgeRefOf(item)].filter(Boolean) as EdgeRef[] : faceEdgeRefs(item);
    updateDraft((x) => {
      const e = x as Draft<{ edges: EdgeRef[] }>;
      for (const r of refs) {
        const i = e.edges.findIndex((o) => sameEdge(o as EdgeRef, r));
        if (i >= 0 && item.kind === 'edge') e.edges.splice(i, 1);
        else if (i < 0) e.edges.push(castDraft(r));
      }
    });
    return;
  }
  if (d.type === 'combine' && item.kind === 'body') {
    updateDraft((x) => {
      const c = x as Draft<Extract<Feature, { type: 'combine' }>>;
      if (fs.input === 'target' || !c.target) {
        c.target = item.body;
        c.tools = c.tools.filter((t) => t !== item.body);
      } else if (item.body !== c.target) {
        c.tools = c.tools.includes(item.body) ? c.tools.filter((t) => t !== item.body) : [...c.tools, item.body];
      }
    });
    if (fs.input === 'target') setFeatureInput('tools');
    return;
  }
  if (d.type === 'plane') {
    const ref = planeRefFromSel(item);
    if (ref)
      updateDraft((x) => {
        (x as Draft<Extract<Feature, { type: 'plane' }>>).ref = castDraft(ref);
      });
  }
}

export function draftStatus() {
  const s = getState();
  if (!s.feature) return null;
  return s.regen?.status[s.feature.draft.id] ?? null;
}

export function okFeature(): boolean {
  const s = getState();
  const fs = s.feature;
  if (!fs || !s.doc) return false;
  const d = fs.draft;
  const missing =
    (d.type === 'extrude' && !d.profiles.length) ||
    ((d.type === 'fillet' || d.type === 'chamfer') && !d.edges.length) ||
    (d.type === 'combine' && (!d.target || !d.tools.length));
  if (missing) {
    toast(d.type === 'extrude' ? 'Select a profile to extrude' : d.type === 'combine' ? 'Select a target and tool bodies' : 'Select edges', 'warn');
    return false;
  }
  const st = draftStatus();
  if (st?.state === 'error') {
    toast(st.message ?? 'The feature cannot be computed with these settings', 'error', 5000);
    return false;
  }
  const label = FEATURE_LABELS[d.type];
  if (fs.mode === 'create') {
    const consumed = d.type === 'extrude' ? new Set(d.profiles.map((p) => p.sketch)) : new Set<string>();
    commit(`Create ${label}`, (doc) => {
      doc.features.splice(fs.index, 0, castDraft(d));
      if (doc.marker !== null) doc.marker = fs.index + 1;
      // like Fusion: a sketch consumed by a new feature is hidden (one undo step)
      for (const f of doc.features) if (f.type === 'sketch' && consumed.has(f.id)) f.visible = false;
    });
  } else {
    commit(`Edit ${d.name}`, (doc) => {
      doc.features[fs.index] = castDraft(d);
    });
  }
  setState({ feature: null, mode: { kind: 'model' }, selection: [], hint: '' });
  scheduleRegen();
  return true;
}

export function cancelFeature() {
  const s = getState();
  if (!s.feature) return;
  setState({ feature: null, mode: { kind: 'model' }, hint: '' });
  scheduleRegen();
}

// ---------- create sketch flow ----------

export function beginCreateSketch() {
  const s = getState();
  if (!s.doc) return;
  if (s.feature) cancelFeature();
  if (s.mode.kind === 'sketch') finishSketch();
  const ref = getState().selection.map(planeRefFromSel).find(Boolean);
  if (ref) {
    createSketch(ref);
    return;
  }
  setState({ mode: { kind: 'pickPlane' }, planePick: 'sketch', selection: [], hint: 'Select a plane or a planar face to sketch on' });
}

export function pickPlaneFor(item: SelItem) {
  const s = getState();
  if (s.planePick !== 'sketch') return;
  const ref = planeRefFromSel(item);
  if (!ref) {
    toast('Pick an origin plane, a construction plane or a planar face', 'info');
    return;
  }
  setState({ planePick: null, mode: { kind: 'model' }, hint: '' });
  createSketch(ref);
}

export function cancelPlanePick() {
  setState({ planePick: null, mode: { kind: 'model' }, hint: '' });
}
