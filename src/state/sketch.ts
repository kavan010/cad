import { castDraft, produce } from 'immer';
import { frameOnPlane, ORIGIN_FRAMES, type Frame, type V2 } from '../core/math';
import { makeSketch } from '../doc/factory';
import { activeCount, type PlaneRef, type SketchFeature } from '../doc/types';
import { addConstraint, captureSigns, deleteConstraints, deleteEntities, newId } from '../sketch/edit';
import { applySolution, measureDimension, sketchAccess, solveSketch, testConstraint } from '../sketch/solver';
import { isCurve, isDimension, REFERENCE_IDS, type ConstraintType, type SketchData, type SkConstraint } from '../sketch/types';
import { commit, onHistoryJump, requestFitOnNextRegen, scheduleRegen } from './doc';
import { getState, setState, toast, type SketchToolId } from './store';

// ---------------------------------------------------------------------------
// Sketch editing session.
// ---------------------------------------------------------------------------

export function sketchFeature(): SketchFeature | null {
  const s = getState();
  if (!s.sketch || !s.doc) return null;
  const f = s.doc.features.find((x) => x.id === s.sketch!.id);
  return f && f.type === 'sketch' ? f : null;
}

/** Current sketch data (live drag state if any). */
export function sketchData(): SketchData | null {
  const s = getState();
  return s.sketch?.live ?? sketchFeature()?.data ?? null;
}

/** Plane frame of a sketch (from the last regeneration, or computed locally). */
export function sketchFrame(id: string): Frame | null {
  const s = getState();
  const r = s.regen?.sketches[id];
  if (r) return r.frame;
  const f = s.doc?.features.find((x) => x.id === id);
  if (!f || f.type !== 'sketch') return null;
  return frameForPlaneRef(f.plane);
}

export function frameForPlaneRef(p: PlaneRef): Frame | null {
  const s = getState();
  if (p.kind === 'origin') return ORIGIN_FRAMES[p.plane];
  if (p.kind === 'plane') return s.regen?.planes[p.id] ?? null;
  for (const b of s.regen?.bodies ?? []) {
    const fi = b.mesh.faces.find((f) => f.name === p.face.name && f.type === 'plane');
    if (fi?.normal && fi.origin) return frameOnPlane(fi.origin, fi.normal);
  }
  return null;
}

function analyze(data: SketchData) {
  return solveSketch(data, { analyze: true });
}

export function enterSketch(id: string) {
  const s = getState();
  const f = s.doc?.features.find((x) => x.id === id);
  if (!f || f.type !== 'sketch') return;
  setState({
    mode: { kind: 'sketch' },
    feature: null,
    planePick: null,
    selection: [],
    hover: null,
    sketch: { id, tool: 'select', selection: [], hover: null, analysis: analyze(f.data), live: null },
  });
  scheduleRegen();
}

export function finishSketch() {
  const s = getState();
  if (!s.sketch) return;
  const id = s.sketch.id;
  setState({ mode: { kind: 'model' }, sketch: null, selection: [], hover: null, hint: '', lastSketch: id });
  scheduleRegen();
}

/** Create a sketch on a plane at the timeline marker and enter it. */
export function createSketch(plane: PlaneRef) {
  const s = getState();
  if (!s.doc) return;
  const f = makeSketch(s.doc, plane);
  const index = activeCount(s.doc);
  commit(`Create ${f.name}`, (d) => {
    d.features.splice(index, 0, castDraft(f));
    if (d.marker !== null) d.marker = index + 1;
  });
  enterSketch(f.id);
}

export function setSketchTool(tool: SketchToolId) {
  const s = getState();
  if (!s.sketch) return;
  setState({ sketch: { ...s.sketch, tool, live: null }, hint: '' });
}

function writeSketch(label: string, data: SketchData, merge?: string) {
  const s = getState();
  if (!s.sketch || !s.doc) return;
  const id = s.sketch.id;
  commit(
    label,
    (d) => {
      const f = d.features.find((x) => x.id === id);
      if (f && f.type === 'sketch') f.data = castDraft(data);
    },
    { merge },
  );
}

export interface SketchCommitOptions {
  merge?: string;
  select?: string[];
}

/** Apply an edit to the active sketch, solve it and commit one undo step. */
export function sketchCommit(label: string, recipe: (sk: SketchData) => void, opts: SketchCommitOptions = {}) {
  const f = sketchFeature();
  const s = getState();
  if (!f || !s.sketch) return null;
  let data = produce(f.data, (d) => {
    recipe(d as SketchData);
  });
  const res = analyze(data);
  data = applySolution(data, res);
  writeSketch(label, data, opts.merge);
  const cur = getState().sketch!;
  const exists = (id: string) => !!data.entities[id] || !!data.constraints[id];
  setState({
    sketch: { ...cur, analysis: res, live: null, selection: (opts.select ?? cur.selection).filter(exists), hover: cur.hover && exists(cur.hover) ? cur.hover : null },
  });
  return data;
}

// ---------- dragging ----------

let dragBase: SketchData | null = null;

export function sketchDragBegin() {
  dragBase = sketchData();
}

export function sketchDragTo(points: { id: string; to: V2 }[], radii: { id: string; to: number }[] = []) {
  const s = getState();
  if (!s.sketch || !dragBase) return;
  const start = s.sketch.live ?? dragBase;
  const res = solveSketch(start, { dragPoints: points, dragRadii: radii, maxIter: 40 });
  if (!res.ok && s.sketch.analysis?.ok) return; // refuse moves that break the sketch
  setState({ sketch: { ...s.sketch, live: applySolution(start, res) } });
}

export function sketchDragEnd(label = 'Move') {
  const s = getState();
  dragBase = null;
  if (!s.sketch?.live) return;
  const live = s.sketch.live;
  const res = analyze(live);
  writeSketch(label, applySolution(live, res));
  setState({ sketch: { ...getState().sketch!, live: null, analysis: res } });
}

export function sketchDragCancel() {
  dragBase = null;
  const s = getState();
  if (s.sketch) setState({ sketch: { ...s.sketch, live: null } });
}

// ---------- selection ----------

export function setSketchSelection(ids: string[]) {
  const s = getState();
  if (!s.sketch) return;
  setState({ sketch: { ...s.sketch, selection: [...new Set(ids)] } });
}

export function toggleSketchSelection(id: string, additive: boolean) {
  const s = getState();
  if (!s.sketch) return;
  const sel = s.sketch.selection;
  if (!additive) setSketchSelection([id]);
  else setSketchSelection(sel.includes(id) ? sel.filter((x) => x !== id) : [...sel, id]);
}

export function setSketchHover(id: string | null) {
  const s = getState();
  if (!s.sketch || s.sketch.hover === id) return;
  setState({ sketch: { ...s.sketch, hover: id } });
}

// ---------- constraints & dimensions ----------

const CONSTRAINT_NAMES: Record<string, string> = {
  coincident: 'Coincident',
  pointOnCurve: 'Coincident',
  horizontal: 'Horizontal',
  vertical: 'Vertical',
  parallel: 'Parallel',
  perpendicular: 'Perpendicular',
  tangent: 'Tangent',
  equal: 'Equal',
  concentric: 'Concentric',
  midpoint: 'Midpoint',
  symmetric: 'Symmetric',
  fix: 'Fix',
  collinear: 'Collinear',
};

export function constraintName(t: string) {
  return CONSTRAINT_NAMES[t] ?? t;
}

/** Add a geometric constraint if it is consistent and not redundant. */
export function tryAddConstraint(type: ConstraintType, refs: string[], extra: Partial<SkConstraint> = {}, quiet = false): boolean {
  const data = sketchData();
  if (!data) return false;
  const cand: SkConstraint = { id: '__cand', type, refs, ...extra };
  const t = testConstraint(data, cand);
  if (t.conflict) {
    if (!quiet) toast(`${constraintName(type)} conflicts with existing constraints`, 'warn');
    return false;
  }
  if (t.redundant) {
    if (!quiet) toast(`${constraintName(type)} is already implied by other constraints`, 'info');
    return false;
  }
  sketchCommit(`${constraintName(type)} constraint`, (sk) => {
    addConstraint(sk, type, refs, extra);
  });
  return true;
}

/**
 * Add a dimension with its current value. If it would over-constrain the
 * sketch it is added as a driven (reference) dimension instead.
 */
export function tryAddDimension(type: ConstraintType, refs: string[], extra: Partial<SkConstraint> = {}): string | null {
  const data = sketchData();
  if (!data) return null;
  const cand: SkConstraint = { id: '__cand', type, refs, driving: true, ...extra };
  captureSigns(data, cand);
  if (cand.value === undefined) cand.value = measureDimension(sketchAccess(data), cand);
  const t = testConstraint(data, cand);
  const driving = !(t.redundant || t.conflict);
  if (!driving) toast('This dimension would over-constrain the sketch, so it was added as a driven (reference) dimension', 'info', 4200);
  let id: string | null = null;
  sketchCommit('Dimension', (sk) => {
    id = newId(sk, 'd');
    sk.constraints[id] = { ...cand, id, driving };
  });
  if (id) setSketchSelection([]);
  return id;
}

/** Change a driving dimension. Returns false (and leaves the sketch unchanged) if unsolvable. */
export function setDimensionValue(cid: string, value: number, expr?: string): boolean {
  const data = sketchData();
  if (!data) return false;
  const c = data.constraints[cid];
  if (!c || !isDimension(c)) return false;
  if (c.driving === false) {
    toast('Driven dimensions show a measured value. Make it driving to edit it.', 'info');
    return false;
  }
  if ((c.type === 'radius' || c.type === 'diameter' || c.type === 'distance') && !(value > 0)) {
    toast('Value must be greater than zero', 'warn');
    return false;
  }
  const next = produce(data, (d) => {
    d.constraints[cid].value = value;
    if (expr !== undefined) d.constraints[cid].expr = expr;
  });
  const before = analyze(data);
  const res = analyze(next);
  if (!res.ok && (before.ok || res.failed.length > before.failed.length)) {
    toast('That value cannot be satisfied with the current constraints', 'warn', 4200);
    return false;
  }
  sketchCommit('Edit dimension', (d) => {
    d.constraints[cid].value = value;
    if (expr !== undefined) d.constraints[cid].expr = expr;
  });
  return true;
}

export function toggleDimensionDriving(cid: string) {
  const data = sketchData();
  const c = data?.constraints[cid];
  if (!data || !c || !isDimension(c)) return;
  if (c.driving === false) {
    // make driving with the current measured value
    const cand = { ...c, driving: true, value: measureDimension(sketchAccess(data), { ...c }) };
    const without = { ...data, constraints: { ...data.constraints } };
    delete without.constraints[cid];
    const t = testConstraint(without, cand);
    if (!t.ok) {
      toast('Cannot drive this dimension: the sketch would be over-constrained', 'warn');
      return;
    }
    sketchCommit('Driving dimension', (d) => {
      d.constraints[cid] = cand;
    });
  } else
    sketchCommit('Driven dimension', (d) => {
      d.constraints[cid].driving = false;
    });
}

// ---------- editing commands ----------

export function deleteSketchSelection() {
  const s = getState();
  const data = sketchData();
  if (!s.sketch || !data) return;
  const sel = s.sketch.selection.filter((id) => !REFERENCE_IDS.has(id));
  if (!sel.length) return;
  const ents = sel.filter((id) => data.entities[id]);
  const cons = sel.filter((id) => data.constraints[id]);
  sketchCommit(
    'Delete',
    (sk) => {
      deleteConstraints(sk, cons);
      deleteEntities(sk, ents);
    },
    { select: [] },
  );
}

export function toggleConstruction() {
  const s = getState();
  const data = sketchData();
  if (!s.sketch || !data) return;
  const ids = s.sketch.selection.filter((id) => {
    const e = data.entities[id];
    return e && !e.ref && (isCurve(e) || (e.type === 'point' && !e.owner));
  });
  if (!ids.length) {
    toast('Select sketch curves to toggle construction', 'info');
    return;
  }
  const target = !ids.every((id) => data.entities[id].construction);
  sketchCommit(target ? 'Make construction' : 'Make normal', (sk) => {
    for (const id of ids) sk.entities[id].construction = target || undefined;
  });
}

export function selectAllSketch() {
  const data = sketchData();
  if (!data) return;
  setSketchSelection(Object.values(data.entities).filter((e) => !REFERENCE_IDS.has(e.id) && !(e.type === 'point' && (e.owner || e.hidden))).map((e) => e.id));
}

// keep the session consistent after undo/redo
onHistoryJump(() => {
  const s = getState();
  if (!s.sketch) return;
  const f = s.doc?.features.find((x) => x.id === s.sketch!.id);
  if (!f || f.type !== 'sketch') {
    setState({ sketch: null, mode: { kind: 'model' } });
    return;
  }
  const data = f.data;
  const exists = (id: string) => !!data.entities[id] || !!data.constraints[id];
  setState({ sketch: { ...s.sketch, live: null, analysis: analyze(data), selection: s.sketch.selection.filter(exists), hover: null } });
});

export function lookAtRequested() {
  requestFitOnNextRegen();
}
