import { castDraft, produce, type Draft } from 'immer';
import {
  makeChamfer,
  makeCombine,
  makeExtrude,
  makeFillet,
  makeHole,
  makeJoint,
  makeMove,
  makeLoft,
  makeMirror,
  makePattern,
  makePlane,
  makePressPull,
  makeRevolve,
  makeShell,
  makeSweep,
} from '../doc/factory';
import { activeCount, FEATURE_LABELS, type AxisRef, type BooleanOp, type ExtrudeFeature, type FaceRef, type Feature, type JointSnap, type PlaneRef, type ProfileRef } from '../doc/types';
import type { EdgeRef } from '../sketch/types';
import { commit, scheduleRegen } from './doc';
import { arrangementOf, profileRefOf } from './regions';
import { createSketch, enterSketch, finishSketch } from './sketch';
import { getState, setState, toast, type FeatureSession, type SelItem } from './store';

// ---------------------------------------------------------------------------
// Feature creation / editing sessions with live preview.
// ---------------------------------------------------------------------------

export type CreatableFeature = Exclude<Feature['type'], 'sketch' | 'import' | 'component'>;

export const DEFAULT_INPUT: Record<Feature['type'], string | null> = {
  sketch: null,
  extrude: 'profiles',
  fillet: 'edges',
  chamfer: 'edges',
  combine: 'target',
  plane: 'ref',
  revolve: 'profiles',
  hole: 'sketch',
  shell: 'faces',
  pressPull: 'face',
  mirror: 'bodies',
  pattern: 'bodies',
  loft: 'profiles',
  sweep: 'profiles',
  import: null,
  move: 'bodies',
  joint: 'moving',
  component: null,
};

export type PickWant = 'profile' | 'sketch' | 'line' | 'edge' | 'axisEdge' | 'face' | 'planarFace' | 'plane' | 'body';

/** What the active feature input accepts from the viewport. */
export function featureWants(fs: FeatureSession): Set<PickWant> {
  const d = fs.draft;
  const inp = fs.input;
  const w = (...k: PickWant[]) => new Set<PickWant>(k);
  switch (d.type) {
    case 'sketch':
    case 'import':
    case 'component':
      return w();
    case 'extrude':
      return inp === 'targets' ? w('body') : w('profile', 'planarFace');
    case 'loft':
      return inp === 'targets' ? w('body') : w('profile');
    case 'revolve':
      return inp === 'axis' ? w('line', 'axisEdge') : inp === 'targets' ? w('body') : w('profile');
    case 'sweep':
      return inp === 'path' ? w('sketch') : inp === 'targets' ? w('body') : w('profile');
    case 'fillet':
    case 'chamfer':
      return w('edge', 'face');
    case 'combine':
      return w('body');
    case 'plane':
      return w('plane', 'planarFace');
    case 'hole':
      return w('sketch');
    case 'shell':
      return inp === 'body' ? w('body') : w('face');
    case 'pressPull':
      return w('planarFace');
    case 'mirror':
      return inp === 'plane' ? w('plane', 'planarFace') : w('body');
    case 'pattern':
      return inp === 'axis' || inp === 'axis2' ? w('line', 'axisEdge') : w('body');
    case 'move':
      return inp === 'axis' ? w('line', 'axisEdge') : w('body');
    case 'joint':
      return w('face', 'axisEdge');
  }
}

/** Sketches whose standalone points can place holes (newest first). */
export function pointSketches(): { id: string; name: string; count: number }[] {
  const doc = getState().doc;
  if (!doc) return [];
  const out: { id: string; name: string; count: number }[] = [];
  for (const f of doc.features) {
    if (f.type !== 'sketch') continue;
    const count = Object.values(f.data.entities).filter((e) => e.type === 'point' && !e.owner && !e.ref && !e.hidden && !e.construction).length;
    if (count) out.push({ id: f.id, name: f.name, count });
  }
  return out.reverse();
}

export function faceRefOf(item: Extract<SelItem, { kind: 'face' }>): FaceRef | null {
  const b = getState().regen?.bodies.find((x) => x.id === item.body);
  const fi = b?.mesh.faces[item.index];
  if (!fi) return null;
  return { name: fi.name, pt: item.point, ...(fi.normal ? { n: fi.normal } : {}) };
}

export function axisRefFromSel(item: SelItem): AxisRef | null {
  if (item.kind === 'sketch' && item.entity) return { kind: 'sketchLine', sketch: item.sketch, line: item.entity };
  if (item.kind === 'edge') {
    const r = edgeRefOf(item);
    return r ? { kind: 'edge', edge: r } : null;
  }
  return null;
}

/** Joint snap from a picked face or edge. */
export function snapOf(item: SelItem): JointSnap | null {
  if (item.kind === 'face') {
    const r = faceRefOf(item);
    return r ? { kind: 'face', face: r } : null;
  }
  if (item.kind === 'edge') {
    const r = edgeRefOf(item);
    return r ? { kind: 'edge', edge: r } : null;
  }
  return null;
}

/** First construction line of a sketch (the usual revolve axis). */
function constructionLineOf(sketchId: string): string | null {
  const f = getState().doc?.features.find((x) => x.id === sketchId);
  if (!f || f.type !== 'sketch') return null;
  const e = Object.values(f.data.entities).find((x) => x.type === 'line' && x.construction && !x.ref);
  return e?.id ?? null;
}

const bodiesOfSelection = (sel: SelItem[]) => [...new Set(sel.flatMap((x) => (x.kind === 'body' || x.kind === 'face' || x.kind === 'edge' ? [x.body] : [])))];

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

function leaveMeasure() {
  if (getState().measure || getState().mode.kind === 'measure') setState({ measure: null, mode: { kind: 'model' }, hint: '' });
}

export function startFeature(type: CreatableFeature) {
  leaveMeasure();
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
  const pickedProfiles = () => {
    let profiles = sel.filter((x) => x.kind === 'profile').map((x) => profileRefFromSel(x as never)).filter(Boolean) as ProfileRef[];
    if (!profiles.length) {
      const selSketch = (sel.find((x) => x.kind === 'sketch') as Extract<SelItem, { kind: 'sketch' }> | undefined)?.sketch;
      const sk = selSketch ?? lastSketch ?? (sel.length ? null : s.lastSketch);
      if (sk && doc.features.some((f) => f.id === sk)) profiles = singleProfileOf(sk);
    }
    return profiles;
  };
  // Join by default: the kernel merges with every body the tool touches and
  // falls back to a new body when it touches nothing (Fusion behaviour).
  const defaultOp: BooleanOp = s.regen?.bodies.length ? 'join' : 'new';
  let input: string | null = null;
  switch (type) {
    case 'extrude': {
      // selected planar faces extrude directly (Fusion style)
      const faces = sel
        .filter((x) => x.kind === 'face')
        .map((x) => {
          const it = x as Extract<SelItem, { kind: 'face' }>;
          const fi = s.regen?.bodies.find((b) => b.id === it.body)?.mesh.faces[it.index];
          return fi?.type === 'plane' ? faceRefOf(it) : null;
        })
        .filter(Boolean) as FaceRef[];
      const profiles = faces.length && !sel.some((x) => x.kind === 'profile') ? [] : pickedProfiles();
      draft = makeExtrude(doc, { profiles, faces, op: defaultOp });
      break;
    }
    case 'revolve': {
      const profiles = pickedProfiles();
      const axisSel = sel.map(axisRefFromSel).find(Boolean) ?? null;
      const cl = profiles.length ? constructionLineOf(profiles[0].sketch) : null;
      const axis: AxisRef | null = axisSel ?? (cl && profiles.length ? { kind: 'sketchLine', sketch: profiles[0].sketch, line: cl } : null);
      draft = makeRevolve(doc, { profiles, axis, op: defaultOp });
      input = !profiles.length ? 'profiles' : !axis ? 'axis' : 'profiles';
      break;
    }
    case 'loft': {
      draft = makeLoft(doc, { profiles: sel.filter((x) => x.kind === 'profile').map((x) => profileRefFromSel(x as never)).filter(Boolean) as ProfileRef[], op: defaultOp });
      break;
    }
    case 'sweep': {
      const profiles = pickedProfiles();
      draft = makeSweep(doc, { profiles, op: defaultOp });
      input = profiles.length ? 'path' : 'profiles';
      break;
    }
    case 'hole': {
      const selSketch = (sel.find((x) => x.kind === 'sketch') as Extract<SelItem, { kind: 'sketch' }> | undefined)?.sketch;
      const candidates = pointSketches();
      const pick = [selSketch, lastSketch, s.lastSketch].find((id) => id && candidates.some((c) => c.id === id)) ?? candidates[0]?.id ?? null;
      draft = makeHole(doc, { sketch: pick });
      break;
    }
    case 'shell': {
      const faces = sel.filter((x) => x.kind === 'face').map((x) => faceRefOf(x as never)).filter(Boolean) as FaceRef[];
      const bodies = bodiesOfSelection(sel);
      const all = s.regen?.bodies ?? [];
      draft = makeShell(doc, { faces, body: bodies[0] ?? (all.length === 1 ? all[0].id : null) });
      break;
    }
    case 'pressPull': {
      const f = sel.find((x) => x.kind === 'face') as Extract<SelItem, { kind: 'face' }> | undefined;
      draft = makePressPull(doc, { face: f ? faceRefOf(f) : null });
      break;
    }
    case 'mirror': {
      let bodies = bodiesOfSelection(sel.filter((x) => x.kind !== 'face' || !planeRefFromSel(x)));
      if (sel.some((x) => x.kind === 'body')) bodies = bodiesOfSelection(sel.filter((x) => x.kind === 'body'));
      const all = s.regen?.bodies ?? [];
      if (!bodies.length && all.length === 1) bodies = [all[0].id];
      const plane = sel.filter((x) => x.kind === 'plane').map(planeRefFromSel).find(Boolean) ?? null;
      draft = makeMirror(doc, { bodies, plane });
      input = bodies.length ? 'plane' : 'bodies';
      break;
    }
    case 'move': {
      draft = makeMove(doc, { bodies: bodiesOfSelection(sel) });
      break;
    }
    case 'joint': {
      const it = sel.find((x) => x.kind === 'face' || x.kind === 'edge');
      const snap = it ? snapOf(it) : null;
      draft = makeJoint(doc, { moving: snap });
      input = snap ? 'fixed' : 'moving';
      break;
    }
    case 'pattern': {
      let bodies = bodiesOfSelection(sel);
      const all = s.regen?.bodies ?? [];
      if (!bodies.length && all.length === 1) bodies = [all[0].id];
      draft = makePattern(doc, { bodies });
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
  input = input ?? DEFAULT_INPUT[draft.type];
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
  leaveMeasure();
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
  if ((d.type === 'extrude' || d.type === 'revolve' || d.type === 'sweep' || d.type === 'loft') && item.kind === 'profile') {
    const ref = profileRefFromSel(item);
    if (!ref) return;
    updateDraft((x) => {
      const e = x as Draft<{ profiles: ProfileRef[] }>;
      const i = e.profiles.findIndex((p) => sameProfile(p as ProfileRef, ref));
      if (i >= 0) e.profiles.splice(i, 1);
      else if (d.type === 'loft') {
        // one section per sketch, in pick order
        const j = e.profiles.findIndex((p) => p.sketch === ref.sketch);
        if (j >= 0) e.profiles[j] = castDraft(ref);
        else e.profiles.push(castDraft(ref));
      } else if (additive) e.profiles.push(castDraft(ref));
      else e.profiles = [castDraft(ref)];
    });
    const after = getState().feature?.draft;
    if (after?.type === 'revolve' && !after.axis && after.profiles.length) {
      const cl = constructionLineOf(after.profiles[0].sketch);
      if (cl) updateDraft((x) => void ((x as Draft<{ axis: AxisRef | null }>).axis = { kind: 'sketchLine', sketch: after.profiles[0].sketch, line: cl }));
      else setFeatureInput('axis');
    }
    if (after?.type === 'sweep' && !after.path && after.profiles.length) setFeatureInput('path');
    return;
  }
  if (d.type === 'extrude' && fs.input !== 'targets' && item.kind === 'face') {
    const ref = faceRefOf(item);
    if (!ref) return;
    updateDraft((x) => {
      if (x.type !== 'extrude') return;
      const faces = x.faces ?? [];
      const i = faces.findIndex((f) => f.name === ref.name);
      if (i >= 0) faces.splice(i, 1);
      else faces.push(castDraft(ref));
      x.faces = faces;
    });
    return;
  }
  if ((d.type === 'revolve' && fs.input === 'axis') || (d.type === 'pattern' && (fs.input === 'axis' || fs.input === 'axis2'))) {
    const ax = axisRefFromSel(item);
    if (!ax) return;
    updateDraft((x) => {
      if (x.type === 'revolve') x.axis = castDraft(ax);
      else if (x.type === 'pattern') {
        if (fs.input === 'axis2') x.dir2 = castDraft(ax);
        else x.axis = castDraft(ax);
      }
    });
    if (d.type === 'revolve') setFeatureInput('profiles');
    return;
  }
  if ((d.type === 'sweep' && fs.input === 'path') || d.type === 'hole') {
    if (item.kind !== 'sketch') return;
    updateDraft((x) => {
      if (x.type === 'sweep') x.path = item.sketch;
      else if (x.type === 'hole') x.sketch = item.sketch;
    });
    return;
  }
  if (d.type === 'shell' && item.kind === 'face' && fs.input !== 'body') {
    const ref = faceRefOf(item);
    if (!ref) return;
    updateDraft((x) => {
      if (x.type !== 'shell') return;
      const i = x.faces.findIndex((f) => f.name === ref.name && Math.hypot(f.pt[0] - ref.pt[0], f.pt[1] - ref.pt[1], f.pt[2] - ref.pt[2]) < 1e-6);
      const j = x.faces.findIndex((f) => f.name === ref.name);
      if (i >= 0 || j >= 0) x.faces.splice(i >= 0 ? i : j, 1);
      else x.faces.push(castDraft(ref));
      x.body = item.body;
    });
    return;
  }
  if (d.type === 'shell' && item.kind === 'body') {
    updateDraft((x) => void (x.type === 'shell' && ((x.body = item.body), (x.faces = []))));
    setFeatureInput('faces');
    return;
  }
  if (d.type === 'pressPull' && item.kind === 'face') {
    const ref = faceRefOf(item);
    if (ref) updateDraft((x) => void (x.type === 'pressPull' && (x.face = castDraft(ref))));
    return;
  }
  if (d.type === 'move' && fs.input === 'axis') {
    const ax = axisRefFromSel(item);
    if (ax) updateDraft((x) => void (x.type === 'move' && (x.axis = castDraft(ax))));
    return;
  }
  if (d.type === 'joint') {
    const snap = snapOf(item);
    if (!snap) return;
    const which = fs.input === 'fixed' ? 'fixed' : 'moving';
    updateDraft((x) => void (x.type === 'joint' && (x[which] = castDraft(snap))));
    if (which === 'moving') setFeatureInput('fixed');
    return;
  }
  if ((d.type === 'mirror' || d.type === 'pattern' || d.type === 'move') && item.kind === 'body') {
    updateDraft((x) => {
      if (x.type !== 'mirror' && x.type !== 'pattern' && x.type !== 'move') return;
      x.bodies = x.bodies.includes(item.body) ? x.bodies.filter((b) => b !== item.body) : [...x.bodies, item.body];
    });
    return;
  }
  if (d.type === 'mirror' && fs.input === 'plane') {
    const ref = planeRefFromSel(item);
    if (ref) updateDraft((x) => void (x.type === 'mirror' && (x.plane = castDraft(ref))));
    return;
  }
  if ((d.type === 'extrude' || d.type === 'revolve' || d.type === 'sweep' || d.type === 'loft') && fs.input === 'targets' && item.kind === 'body') {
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

/** What the user still has to pick, or null when the feature is complete. */
export function missingInput(d: Feature): string | null {
  switch (d.type) {
    case 'extrude':
      return d.profiles.length || d.faces?.length ? null : 'Select a profile or a planar face to extrude';
    case 'revolve':
      return !d.profiles.length ? 'Select a profile to revolve' : !d.axis ? 'Select an axis: a sketch line, a straight edge or X / Y / Z' : null;
    case 'loft':
      return d.profiles.length < 2 ? 'Select at least two profiles on different sketches' : null;
    case 'sweep':
      return !d.profiles.length ? 'Select a profile to sweep' : !d.path ? 'Select a path sketch' : null;
    case 'fillet':
    case 'chamfer':
      return d.edges.length ? null : 'Select edges';
    case 'combine':
      return !d.target || !d.tools.length ? 'Select a target and tool bodies' : null;
    case 'hole':
      return d.sketch ? null : 'Select a sketch with points';
    case 'shell':
      return d.faces.length || d.body ? null : 'Select faces to remove';
    case 'pressPull':
      return d.face ? null : 'Select a planar face';
    case 'mirror':
      return !d.bodies.length ? 'Select bodies to mirror' : !d.plane ? 'Select a mirror plane' : null;
    case 'pattern':
      return d.bodies.length ? null : 'Select bodies to pattern';
    case 'move':
      return d.bodies.length ? null : 'Select bodies to move';
    case 'joint':
      return !d.moving ? 'Select a face or edge on the part that moves' : !d.fixed ? 'Select a face or edge to attach it to' : null;
    default:
      return null;
  }
}

/** Sketches used up by a new feature (hidden on commit, like Fusion). */
function consumedSketches(d: Feature): Set<string> {
  const out = new Set<string>();
  if (d.type === 'extrude' || d.type === 'revolve' || d.type === 'loft' || d.type === 'sweep') d.profiles.forEach((p) => out.add(p.sketch));
  if (d.type === 'sweep' && d.path) out.add(d.path);
  if (d.type === 'hole' && d.sketch) out.add(d.sketch);
  return out;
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
  const missing = missingInput(d);
  if (missing) {
    toast(missing, 'warn');
    return false;
  }
  const st = draftStatus();
  if (st?.state === 'error') {
    toast(st.message ?? 'The feature cannot be computed with these settings', 'error', 5000);
    return false;
  }
  const label = FEATURE_LABELS[d.type];
  if (fs.mode === 'create') {
    const consumed = consumedSketches(d);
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
  leaveMeasure();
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
  if (s.planePick === 'section') {
    const ref = planeRefFromSel(item);
    if (!ref) {
      toast('Pick an origin plane, a construction plane or a planar face', 'info');
      return;
    }
    setState({ planePick: null, mode: { kind: 'model' }, hint: '', section: { plane: ref, offset: 0, flip: false } });
    return;
  }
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
