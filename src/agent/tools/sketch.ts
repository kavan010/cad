import { castDraft, produce } from 'immer';
import { worldToFrame, type V2 } from '../../core/math';
import { makePlane, makeSketch } from '../../doc/factory';
import { addArc, addCircle, addConstraint, addDimension, addLine, addPoint, addSpline, deleteConstraints, deleteEntities, setPointPos } from '../../sketch/edit';
import { cornerFillet, findCorner, tangentSign } from '../../sketch/ops';
import { applySolution, solveSketch } from '../../sketch/solver';
import { AXIS_X_ID, AXIS_Y_ID, DIMENSION_TYPES, isDimension, ORIGIN_ID, type ConstraintType, type SketchData } from '../../sketch/types';
import { arrangementOf } from '../../state/regions';
import { getState } from '../../state/store';
import { change, DEG, doc, faceBoundsIn, insertFeatures, r3, resolveFace, resolvePlane, resolveSketch, rv, ToolError, uniqueName, num } from '../cad';
import { regionDepths } from './inspect';
import type { ToolFn } from './types';

const GEO_TYPES = new Set(['coincident', 'pointOnCurve', 'horizontal', 'vertical', 'parallel', 'perpendicular', 'tangent', 'equal', 'concentric', 'midpoint', 'symmetric', 'fix', 'collinear']);

export const createSketch: ToolFn = async (input) => {
  const d = doc();
  const plane = resolvePlane(input.plane);
  const offset = input.offset === undefined ? 0 : num(input.offset, 'offset');
  const feats: ReturnType<typeof makePlane>[] = [];
  let ref = plane.ref;
  if (Math.abs(offset) > 1e-9) {
    const pl = makePlane(d, ref, offset);
    pl.name = uniqueName(d, `${plane.label.replace(/ plane$/, '')} +${r3(offset)}`);
    pl.visible = false;
    feats.push(pl);
    ref = { kind: 'plane', id: pl.id };
  }
  const sk = makeSketch(d, ref);
  if (typeof input.name === 'string' && input.name.trim()) sk.name = uniqueName(d, input.name.trim());
  const out = await change(`Create ${sk.name}`, (x) => insertFeatures(x, [...feats, sk]), [...feats.map((f) => f.id), sk.id]);
  const fr = out.after.sketches[sk.id]?.frame;
  if (!fr) throw new ToolError('The sketch plane could not be resolved');
  const res: Record<string, unknown> = {
    sketch: sk.id,
    name: sk.name,
    plane: plane.label + (offset ? ` offset ${r3(offset)} mm` : ''),
    frame: { origin: rv(fr.o), u: rv(fr.x), v: rv(fr.y), normal: rv(fr.n) },
    note: 'World point p maps to u = (p - origin)·u, v = (p - origin)·v. Positive extrude distance goes along normal.',
  };
  // a face sketch: tell the model where the face is in sketch coordinates
  if (typeof input.plane === 'object' && input.plane && 'face' in input.plane) {
    const f = resolveFace((input.plane as { face: unknown }).face);
    res.face_bounds_uv = faceBoundsIn(f.body, f.index, fr);
  }
  return { result: res, summary: `${sk.name} on ${res.plane}` };
};

export type Item = {
  type: string;
  from?: V2;
  to?: V2;
  points?: V2[];
  closed?: boolean;
  corner?: V2;
  corners?: V2[];
  center?: V2;
  width?: number;
  height?: number;
  corner_radius?: number;
  diameter?: number;
  radius?: number;
  start_angle?: number;
  end_angle?: number;
  at?: V2;
  sides?: number;
  start?: V2;
  end?: V2;
  construction?: boolean;
};

const v2 = (v: unknown, name: string): V2 => {
  if (!Array.isArray(v) || v.length !== 2 || !v.every((x) => typeof x === 'number' && Number.isFinite(x))) throw new ToolError(`${name} must be [u, v]`);
  return [v[0], v[1]];
};

/** Locate a point from the sketch origin with dimensions (or on an axis / at the origin). */
function locate(sk: SketchData, pid: string, p: V2) {
  const onX = Math.abs(p[1]) < 1e-9,
    onY = Math.abs(p[0]) < 1e-9;
  if (onX && onY) return void addConstraint(sk, 'coincident', [pid, ORIGIN_ID]);
  if (onY) addConstraint(sk, 'pointOnCurve', [pid, AXIS_Y_ID]);
  else addDimension(sk, 'hdistance', [ORIGIN_ID, pid], { value: Math.abs(p[0]) });
  if (onX) addConstraint(sk, 'pointOnCurve', [pid, AXIS_X_ID]);
  else addDimension(sk, 'vdistance', [ORIGIN_ID, pid], { value: Math.abs(p[1]) });
}

export function addItem(sk: SketchData, it: Item, dim: 'none' | 'size' | 'full', pt: (v: unknown, name: string) => V2): Record<string, unknown> {
  const cons = !!it.construction;
  const size = dim !== 'none';
  const full = dim === 'full';
  switch (it.type) {
    case 'line': {
      const a = pt(it.from, 'from'),
        b = pt(it.to, 'to');
      if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 1e-6) throw new ToolError('Line has zero length');
      const l = addLine(sk, a, b, cons);
      if (Math.abs(a[1] - b[1]) < 1e-9) addConstraint(sk, 'horizontal', [l.id]);
      else if (Math.abs(a[0] - b[0]) < 1e-9) addConstraint(sk, 'vertical', [l.id]);
      if (size && !cons) addDimension(sk, 'distance', [l.p1, l.p2], { value: Math.hypot(b[0] - a[0], b[1] - a[1]) });
      if (full) locate(sk, l.p1, a);
      return { line: l.id, p1: l.p1, p2: l.p2 };
    }
    case 'polyline': {
      const pts = (it.points ?? []).map((p, i) => pt(p, `points[${i}]`));
      if (pts.length < 2) throw new ToolError('polyline needs at least 2 points');
      const n = it.closed ? pts.length : pts.length - 1;
      const L = [];
      for (let i = 0; i < n; i++) {
        const a = pts[i],
          b = pts[(i + 1) % pts.length];
        const l = addLine(sk, a, b, cons);
        if (Math.abs(a[1] - b[1]) < 1e-9) addConstraint(sk, 'horizontal', [l.id]);
        else if (Math.abs(a[0] - b[0]) < 1e-9) addConstraint(sk, 'vertical', [l.id]);
        L.push(l);
      }
      for (let i = 0; i < L.length - 1; i++) addConstraint(sk, 'coincident', [L[i].p2, L[i + 1].p1]);
      if (it.closed && L.length > 2) addConstraint(sk, 'coincident', [L[L.length - 1].p2, L[0].p1]);
      if (full) locate(sk, L[0].p1, pts[0]);
      return { lines: L.map((l) => l.id), points: [L[0].p1, ...L.map((l) => l.p2)] };
    }
    case 'rect': {
      let w: number, h: number;
      if (it.corners) {
        if (!Array.isArray(it.corners) || it.corners.length !== 2) throw new ToolError('corners must be two opposite corner points');
        const a = pt(it.corners[0], 'corners[0]'),
          b = pt(it.corners[1], 'corners[1]');
        w = Math.abs(b[0] - a[0]);
        h = Math.abs(b[1] - a[1]);
        if (w < 1e-6 || h < 1e-6) throw new ToolError('The rectangle corners must differ in both sketch directions (are both points on the sketch plane, not along its normal?)');
      } else {
        w = num(it.width, 'width', { positive: true });
        h = num(it.height, 'height', { positive: true });
      }
      let c0 = it.center ? pt(it.center, 'center') : null;
      if (!it.center && !it.corner && !it.corners) throw new ToolError('rect needs center, corner or corners');
      let o = c0 ? ([c0[0] - w / 2, c0[1] - h / 2] as V2) : it.corner ? pt(it.corner, 'corner') : ([0, 0] as V2);
      if (it.corners) {
        const a = pt(it.corners[0], 'corners[0]'),
          b = pt(it.corners[1], 'corners[1]');
        o = [Math.min(a[0], b[0]), Math.min(a[1], b[1])];
        c0 = null;
      }
      const P: V2[] = [o, [o[0] + w, o[1]], [o[0] + w, o[1] + h], [o[0], o[1] + h]];
      const L = [0, 1, 2, 3].map((i) => addLine(sk, P[i], P[(i + 1) % 4], cons));
      for (let i = 0; i < 4; i++) addConstraint(sk, 'coincident', [L[i].p2, L[(i + 1) % 4].p1]);
      addConstraint(sk, 'horizontal', [L[0].id]);
      addConstraint(sk, 'horizontal', [L[2].id]);
      addConstraint(sk, 'vertical', [L[1].id]);
      addConstraint(sk, 'vertical', [L[3].id]);
      const arcs: string[] = [];
      if (it.corner_radius) {
        const r = num(it.corner_radius, 'corner_radius', { positive: true });
        if (r * 2 >= Math.min(w, h) - 1e-6) throw new ToolError(`corner_radius ${r} is too large for a ${w} × ${h} rectangle`);
        for (const p of P) {
          const cn = findCorner(sk, p, 1e-6);
          const res = cn ? cornerFillet(sk, cn, r) : { ok: false, message: 'corner not found' };
          if (!res.ok) throw new ToolError(`Could not round a corner: ${res.message}`);
          if (res.arc) arcs.push(res.arc);
        }
      }
      let center: string | undefined;
      if (c0 && (full || !cons)) {
        // centre point tied to the rectangle (construction diagonal midpoint)
        const diag = addLine(sk, P[0], P[2], true);
        if (it.corner_radius) {
          addConstraint(sk, 'pointOnCurve', [diag.p1, L[0].id]);
          addConstraint(sk, 'pointOnCurve', [diag.p1, L[3].id]);
          addConstraint(sk, 'pointOnCurve', [diag.p2, L[1].id]);
          addConstraint(sk, 'pointOnCurve', [diag.p2, L[2].id]);
        } else {
          addConstraint(sk, 'coincident', [diag.p1, L[0].p1]);
          addConstraint(sk, 'coincident', [diag.p2, L[2].p1]);
        }
        center = addPoint(sk, c0, { construction: true });
        addConstraint(sk, 'midpoint', [center, diag.id]);
      }
      if (size) {
        addDimension(sk, 'lineLine', [L[1].id, L[3].id], { value: w });
        addDimension(sk, 'lineLine', [L[0].id, L[2].id], { value: h });
      }
      if (full) {
        if (center && c0) locate(sk, center, c0);
        else if (!it.corner_radius) locate(sk, L[0].p1, o);
      }
      return { lines: L.map((l) => l.id), bottom: L[0].id, right: L[1].id, top: L[2].id, left: L[3].id, corners: [L[0].p1, L[1].p1, L[2].p1, L[3].p1], ...(arcs.length ? { corner_arcs: arcs } : {}), ...(center ? { center_point: center } : {}) };
    }
    case 'circle': {
      const c = pt(it.center, 'center');
      const dia = num(it.diameter, 'diameter', { positive: true });
      const ci = addCircle(sk, c, dia / 2, cons);
      if (size) addDimension(sk, 'diameter', [ci.id], { value: dia });
      if (full) locate(sk, ci.c, c);
      return { circle: ci.id, center_point: ci.c };
    }
    case 'arc': {
      const c = pt(it.center, 'center');
      const r = num(it.radius, 'radius', { positive: true });
      const a0 = num(it.start_angle, 'start_angle') * DEG,
        a1 = num(it.end_angle, 'end_angle') * DEG;
      const a = addArc(sk, c, [c[0] + r * Math.cos(a0), c[1] + r * Math.sin(a0)], [c[0] + r * Math.cos(a1), c[1] + r * Math.sin(a1)], cons);
      if (size) addDimension(sk, 'radius', [a.id], { value: r });
      if (full) locate(sk, a.c, c);
      return { arc: a.id, center_point: a.c, start_point: a.p1, end_point: a.p2 };
    }
    case 'point': {
      const p = pt(it.at, 'at');
      const id = addPoint(sk, p, cons ? { construction: true } : {});
      if (full) locate(sk, id, p);
      return { point: id };
    }
    case 'polygon': {
      const c = pt(it.center, 'center');
      const n = Math.round(num(it.sides, 'sides', { min: 3, max: 64 }));
      const r = num(it.diameter, 'diameter', { positive: true }) / 2;
      const V: V2[] = Array.from({ length: n }, (_, i) => [c[0] + r * Math.cos(Math.PI / 2 + (2 * Math.PI * i) / n), c[1] + r * Math.sin(Math.PI / 2 + (2 * Math.PI * i) / n)] as V2);
      const circ = addCircle(sk, c, r, true);
      const L = V.map((p, i) => addLine(sk, p, V[(i + 1) % n], cons));
      for (let i = 0; i < n; i++) addConstraint(sk, 'coincident', [L[i].p2, L[(i + 1) % n].p1]);
      for (let i = 1; i < n; i++) addConstraint(sk, 'equal', [L[0].id, L[i].id]);
      for (let i = 0; i < n; i++) addConstraint(sk, 'pointOnCurve', [L[i].p1, circ.id]);
      if (size) addDimension(sk, 'diameter', [circ.id], { value: r * 2 });
      if (full) locate(sk, circ.c, c);
      return { lines: L.map((l) => l.id), construction_circle: circ.id, center_point: circ.c };
    }
    case 'slot': {
      const A = pt(it.start, 'start'),
        B = pt(it.end, 'end');
      const w = num(it.width, 'width', { positive: true });
      const r = w / 2;
      const th = Math.atan2(B[1] - A[1], B[0] - A[0]);
      if (Math.hypot(B[0] - A[0], B[1] - A[1]) < 1e-6) throw new ToolError('Slot start and end coincide: use a circle');
      const onCircle = (c: V2, a: number): V2 => [c[0] + r * Math.cos(a), c[1] + r * Math.sin(a)];
      const cl = addLine(sk, A, B, true);
      const arcB = addArc(sk, B, onCircle(B, th - Math.PI / 2), onCircle(B, th + Math.PI / 2), cons);
      const arcA = addArc(sk, A, onCircle(A, th + Math.PI / 2), onCircle(A, th + (3 * Math.PI) / 2), cons);
      const top = addLine(sk, onCircle(B, th + Math.PI / 2), onCircle(A, th + Math.PI / 2), cons);
      const bot = addLine(sk, onCircle(A, th + (3 * Math.PI) / 2), onCircle(B, th - Math.PI / 2), cons);
      addConstraint(sk, 'coincident', [arcA.c, cl.p1]);
      addConstraint(sk, 'coincident', [arcB.c, cl.p2]);
      addConstraint(sk, 'coincident', [top.p1, arcB.p2]);
      addConstraint(sk, 'coincident', [top.p2, arcA.p1]);
      addConstraint(sk, 'coincident', [bot.p1, arcA.p2]);
      addConstraint(sk, 'coincident', [bot.p2, arcB.p1]);
      addConstraint(sk, 'tangent', [top.id, arcA.id], { sign: tangentSign(sk, top.id, arcA.id) });
      addConstraint(sk, 'tangent', [top.id, arcB.id], { sign: tangentSign(sk, top.id, arcB.id) });
      addConstraint(sk, 'tangent', [bot.id, arcA.id], { sign: tangentSign(sk, bot.id, arcA.id) });
      addConstraint(sk, 'tangent', [bot.id, arcB.id], { sign: tangentSign(sk, bot.id, arcB.id) });
      addConstraint(sk, 'equal', [arcA.id, arcB.id]);
      if (Math.abs(Math.sin(th)) < 1e-9) addConstraint(sk, 'horizontal', [cl.id]);
      else if (Math.abs(Math.cos(th)) < 1e-9) addConstraint(sk, 'vertical', [cl.id]);
      if (size) {
        addDimension(sk, 'diameter', [arcA.id], { value: w });
        addDimension(sk, 'distance', [cl.p1, cl.p2], { value: Math.hypot(B[0] - A[0], B[1] - A[1]) });
      }
      if (full) locate(sk, cl.p1, A);
      return { centerline: cl.id, arcs: [arcA.id, arcB.id], sides: [top.id, bot.id] };
    }
    case 'spline': {
      const pts = (it.points ?? []).map((p, i) => pt(p, `points[${i}]`));
      if (pts.length < 2) throw new ToolError('spline needs at least 2 points');
      const s = addSpline(sk, pts, cons);
      return { spline: s.id, points: s.pts };
    }
  }
  throw new ToolError(`Unknown sketch item type "${it.type}"`);
}

/** Solve and summarise a sketch; throws when it does not solve. */
export function solveOrThrow(data: SketchData, what: string): { data: SketchData; dof: number } {
  const res = solveSketch(data, { analyze: true });
  if (!res.ok) {
    const failed = res.failed.map((id) => {
      const c = data.constraints[id];
      return c ? `${id} (${c.type} ${c.refs.join(',')})` : id;
    });
    throw new ToolError(`${what} makes the sketch unsolvable: conflicting constraints ${failed.join('; ') || '(over-constrained)'}. Nothing was changed.`);
  }
  return { data: applySolution(data, res), dof: res.dof };
}

function profileSummary(data: SketchData) {
  const arr = arrangementOf(data);
  const depth = regionDepths(arr.regions);
  return arr.regions.map((r, i) => ({ index: i, area: r3(r.area), holes: r.holes.length, ...(depth[i] % 2 ? { is_hole: true } : {}) }));
}

async function writeSketch(id: string, label: string, data: SketchData) {
  return change(
    label,
    (d) => {
      const f = d.features.find((x) => x.id === id);
      if (f && f.type === 'sketch') f.data = castDraft(data);
    },
    [id],
    { keepOnError: true },
  );
}

export const sketchAdd: ToolFn = async (input) => {
  const sk = resolveSketch(input.sketch);
  const items = (Array.isArray(input.items) ? input.items : []) as Item[];
  if (!items.length) throw new ToolError('items is empty');
  const dim = (input.dimension ?? 'size') as 'none' | 'size' | 'full';
  const world = input.coordinates === 'world';
  const fr = world ? getState().regen?.sketches[sk.id]?.frame : null;
  if (world && !fr) throw new ToolError(`The plane of ${sk.name} is not resolved yet; use sketch coordinates`);
  let maxOff = 0;
  const P = (v: unknown, name: string): V2 => {
    if (!world) {
      if (Array.isArray(v) && v.length === 3) throw new ToolError(`${name} has 3 values: set coordinates:"world" for world points, or give [u,v]`);
      return v2(v, name);
    }
    if (!Array.isArray(v) || v.length !== 3 || !v.every((x) => typeof x === 'number' && Number.isFinite(x))) throw new ToolError(`${name} must be a world point [x,y,z] (coordinates:"world")`);
    const p = v as [number, number, number];
    maxOff = Math.max(maxOff, Math.abs((p[0] - fr!.o[0]) * fr!.n[0] + (p[1] - fr!.o[1]) * fr!.n[1] + (p[2] - fr!.o[2]) * fr!.n[2]));
    return worldToFrame(fr!, p);
  };
  const created: Record<string, unknown>[] = [];
  const next = produce(sk.data, (draft) => {
    for (const it of items) created.push({ type: it.type, ...addItem(draft as SketchData, it, dim, P) });
  });
  const { data, dof } = solveOrThrow(next, 'This geometry');
  const out = await writeSketch(sk.id, `Sketch ${items.map((i) => i.type).join(', ')}`, data);
  const profiles = profileSummary(data);
  return {
    result: { sketch: sk.id, created, degrees_of_freedom: dof, profiles, status: out.after.status[sk.id]?.state, ...(world && maxOff > 0.01 ? { note: `World points were projected onto the sketch plane (up to ${r3(maxOff)} mm off the plane)` } : {}) },
    summary: `${items.length} item${items.length > 1 ? 's' : ''} in ${sk.name} · ${profiles.length} profile${profiles.length === 1 ? '' : 's'}`,
  };
};

export const sketchConstrain: ToolFn = async (input) => {
  const sk = resolveSketch(input.sketch);
  const list = (Array.isArray(input.constraints) ? input.constraints : []) as { type: string; refs: string[]; value?: number }[];
  if (!list.length) throw new ToolError('constraints is empty');
  const ids: string[] = [];
  const next = produce(sk.data, (draft) => {
    const d = draft as SketchData;
    for (const c of list) {
      if (!GEO_TYPES.has(c.type) && !DIMENSION_TYPES.has(c.type)) throw new ToolError(`Unknown constraint type "${c.type}"`);
      for (const r of c.refs ?? []) if (!d.entities[r]) throw new ToolError(`Entity "${r}" does not exist in ${sk.name}`);
      if (DIMENSION_TYPES.has(c.type)) {
        if (c.value === undefined) throw new ToolError(`${c.type} needs a value`);
        const value = c.type === 'angle' ? c.value * DEG : c.value;
        ids.push(addDimension(d, c.type as ConstraintType, c.refs, { value }));
      } else ids.push(addConstraint(d, c.type as ConstraintType, c.refs));
    }
  });
  const { data, dof } = solveOrThrow(next, 'These constraints');
  await writeSketch(sk.id, `Constrain ${sk.name}`, data);
  return { result: { sketch: sk.id, added: ids, degrees_of_freedom: dof, fully_constrained: dof === 0 }, summary: `${ids.length} constraint${ids.length > 1 ? 's' : ''} · ${dof} DOF left` };
};

export const sketchModify: ToolFn = async (input) => {
  const sk = resolveSketch(input.sketch);
  const changes: string[] = [];
  const next = produce(sk.data, (draft) => {
    const d = draft as SketchData;
    for (const s of (input.set_dimensions ?? []) as { id: string; value: number }[]) {
      const c = d.constraints[s.id];
      if (!c || !isDimension(c)) throw new ToolError(`"${s.id}" is not a dimension in ${sk.name}`);
      c.value = c.type === 'angle' ? num(s.value, 'value') * DEG : num(s.value, 'value', { positive: c.type === 'radius' || c.type === 'diameter' || c.type === 'distance' });
      delete c.expr;
      changes.push(`${s.id}=${s.value}`);
    }
    for (const m of (input.move_points ?? []) as { id: string; to: V2 }[]) {
      const e = d.entities[m.id];
      if (!e || e.type !== 'point') throw new ToolError(`"${m.id}" is not a point`);
      setPointPos(d, m.id, v2(m.to, 'to'));
      changes.push(`move ${m.id}`);
    }
    const del = (input.delete ?? []) as string[];
    if (del.length) {
      const cons = del.filter((id) => d.constraints[id]);
      const ents = del.filter((id) => d.entities[id]);
      const missing = del.filter((id) => !d.constraints[id] && !d.entities[id]);
      if (missing.length) throw new ToolError(`Not in ${sk.name}: ${missing.join(', ')}`);
      deleteConstraints(d, cons);
      deleteEntities(d, ents);
      changes.push(`delete ${del.length}`);
    }
    const cn = input.construction as { ids: string[]; on: boolean } | undefined;
    if (cn) {
      for (const id of cn.ids) {
        const e = d.entities[id];
        if (!e) throw new ToolError(`"${id}" does not exist`);
        if (cn.on) e.construction = true;
        else delete e.construction;
      }
      changes.push(`construction ${cn.on ? 'on' : 'off'} ×${cn.ids.length}`);
    }
  });
  if (!changes.length) throw new ToolError('No changes given');
  const { data, dof } = solveOrThrow(next, 'This edit');
  const out = await writeSketch(sk.id, `Edit ${sk.name}`, data);
  // downstream features rebuild: report any that now fail
  const failing = Object.entries(out.after.status)
    .filter(([id, st]) => st.state === 'error' && out.before?.status[id]?.state !== 'error')
    .map(([id, st]) => ({ feature: getState().doc?.features.find((f) => f.id === id)?.name ?? id, message: st.message }));
  return {
    result: { sketch: sk.id, changes, degrees_of_freedom: dof, profiles: profileSummary(data), ...(failing.length ? { downstream_failures: failing } : {}) },
    summary: `${sk.name}: ${changes.join(', ')}${failing.length ? ` · ${failing.length} downstream failure(s)` : ''}`,
  };
};
