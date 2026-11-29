import { add2, cross2, dot2, len2, norm2, perp2, reflect2, rotAbout2, scale2, sub2, wrap2Pi, type V2 } from '../core/math';
import { closestOnCarrier, closestPointOnCurve, curveFromEntity, curvePoint, intersectCurves, isClosedCurve, type Curve2 } from './geom';
import { addArc, addCircle, addConstraint, addDimension, addLine, addPoint, addSpline, coincidentGroup, newId, pointPos, setPointPos } from './edit';
import { AXIS_X_ID, AXIS_Y_ID, curvePointIds, type ExtRef, type SketchData, type SkConstraint } from './types';
import type { ProjectedCurve } from './project';

// Sketch modify operations. All functions mutate `sk` (plain object or draft)
// and keep the constraint graph consistent.

/** Curves usable as cutting/boundary geometry (axes become long lines). */
function cutterCurves(sk: SketchData, exclude: string, extent: number): Curve2[] {
  const out: Curve2[] = [];
  for (const e of Object.values(sk.entities)) {
    if (e.type === 'point' || e.id === exclude) continue;
    if (e.id === AXIS_X_ID) {
      out.push({ kind: 'line', id: e.id, a: [-extent, 0], b: [extent, 0] });
      continue;
    }
    if (e.id === AXIS_Y_ID) {
      out.push({ kind: 'line', id: e.id, a: [0, -extent], b: [0, extent] });
      continue;
    }
    const c = curveFromEntity(sk, e.id);
    if (c) out.push(c);
  }
  return out;
}

function sketchExtent(sk: SketchData) {
  let m = 100;
  for (const e of Object.values(sk.entities)) if (e.type === 'point') m = Math.max(m, Math.abs(e.x), Math.abs(e.y));
  for (const e of Object.values(sk.entities)) if (e.type === 'circle' || e.type === 'arc') m = Math.max(m, e.r * 2);
  return m * 4;
}

interface Cut {
  t: number;
  by: string;
}

/** Sorted intersection parameters of a curve with all other geometry. */
export function cutsOf(sk: SketchData, curveId: string): Cut[] {
  const c = curveFromEntity(sk, curveId);
  if (!c) return [];
  const out: Cut[] = [];
  for (const o of cutterCurves(sk, curveId, sketchExtent(sk))) {
    for (const h of intersectCurves(c, o)) out.push({ t: h.t1, by: o.id });
  }
  out.sort((a, b) => a.t - b.t);
  // dedupe
  const d: Cut[] = [];
  for (const x of out) if (!d.length || Math.abs(d[d.length - 1].t - x.t) > 1e-7) d.push(x);
  return d;
}

export interface TrimSpan {
  curve: string;
  t0: number;
  t1: number;
  by0: string | null;
  by1: string | null;
  whole: boolean;
}

/** The portion of a curve that a trim at cursor parameter t would remove. */
export function trimSpan(sk: SketchData, curveId: string, t: number): TrimSpan | null {
  const c = curveFromEntity(sk, curveId);
  if (!c) return null;
  const closed = isClosedCurve(c);
  const cuts = cutsOf(sk, curveId).filter((x) => closed || (x.t > 1e-7 && x.t < 1 - 1e-7));
  if (closed) {
    if (cuts.length < 2) return { curve: curveId, t0: 0, t1: 1, by0: null, by1: null, whole: true };
    let i = cuts.findIndex((x) => x.t > t);
    if (i < 0) i = 0;
    const hi = cuts[i];
    const lo = cuts[(i - 1 + cuts.length) % cuts.length];
    return { curve: curveId, t0: lo.t, t1: hi.t, by0: lo.by, by1: hi.by, whole: false };
  }
  let lo: Cut | null = null,
    hi: Cut | null = null;
  for (const x of cuts) {
    if (x.t <= t) lo = x;
    else if (!hi) hi = x;
  }
  if (!lo && !hi) return { curve: curveId, t0: 0, t1: 1, by0: null, by1: null, whole: true };
  return { curve: curveId, t0: lo?.t ?? 0, t1: hi?.t ?? 1, by0: lo?.by ?? null, by1: hi?.by ?? null, whole: false };
}

/** Remove every constraint referencing a point (it moved somewhere new). */
function detachPoint(sk: SketchData, pid: string) {
  for (const c of Object.values(sk.constraints)) if (c.refs.includes(pid)) delete sk.constraints[c.id];
}

function dropLengthConstraints(sk: SketchData, curveId: string, pts: string[]) {
  for (const c of Object.values(sk.constraints)) {
    if (c.type === 'distance' || c.type === 'hdistance' || c.type === 'vdistance') {
      if (pts.includes(c.refs[0]) && pts.includes(c.refs[1])) delete sk.constraints[c.id];
    }
    if (c.type === 'midpoint' && c.refs[1] === curveId) delete sk.constraints[c.id];
    if (c.type === 'equal' && c.refs.includes(curveId) && sk.entities[curveId]?.type === 'line') delete sk.constraints[c.id];
  }
}

/** Trim the span of a curve under the cursor. Returns false if not possible. */
export function trimCurve(sk: SketchData, span: TrimSpan): { ok: boolean; message?: string } {
  const e = sk.entities[span.curve];
  if (!e || e.type === 'point') return { ok: false };
  if (e.ref) return { ok: false, message: 'Projected geometry cannot be trimmed' };
  if (span.whole) {
    const ids = [e.id, ...curvePointIds(e)];
    for (const id of ids) delete sk.entities[id];
    for (const c of Object.values(sk.constraints)) if (c.refs.some((r) => ids.includes(r))) delete sk.constraints[c.id];
    return { ok: true };
  }
  const c = curveFromEntity(sk, e.id)!;
  const onCut = (pid: string, by: string | null) => {
    if (by && sk.entities[by]) addConstraint(sk, 'pointOnCurve', [pid, by]);
  };
  if (e.type === 'line' || e.type === 'arc') {
    const startPiece = span.t0 <= 1e-7;
    const endPiece = span.t1 >= 1 - 1e-7;
    if (startPiece) {
      dropLengthConstraints(sk, e.id, [e.p1, e.p2]);
      detachPoint(sk, e.p1);
      setPointPos(sk, e.p1, curvePoint(c, span.t1));
      onCut(e.p1, span.by1);
      return { ok: true };
    }
    if (endPiece) {
      dropLengthConstraints(sk, e.id, [e.p1, e.p2]);
      detachPoint(sk, e.p2);
      setPointPos(sk, e.p2, curvePoint(c, span.t0));
      onCut(e.p2, span.by0);
      return { ok: true };
    }
    // middle: split into two pieces, the far end moves to a new curve
    dropLengthConstraints(sk, e.id, [e.p1, e.p2]);
    const P0 = curvePoint(c, span.t0),
      P1 = curvePoint(c, span.t1);
    const oldP2 = e.p2;
    if (e.type === 'line') {
      const nid = newId(sk, 'l');
      const np1 = addPoint(sk, P1, { owner: nid });
      sk.entities[nid] = { id: nid, type: 'line', p1: np1, p2: oldP2, ...(e.construction ? { construction: true } : {}) };
      (sk.entities[oldP2] as { owner?: string }).owner = nid;
      const np2 = addPoint(sk, P0, { owner: e.id });
      (sk.entities[e.id] as { p2: string }).p2 = np2;
      addConstraint(sk, 'collinear', [e.id, nid]);
      onCut(np2, span.by0);
      onCut(np1, span.by1);
    } else {
      const ctr = pointPos(sk, e.c);
      const nid = newId(sk, 'a');
      const nc = addPoint(sk, ctr, { owner: nid });
      const np1 = addPoint(sk, P1, { owner: nid });
      sk.entities[nid] = { id: nid, type: 'arc', c: nc, p1: np1, p2: oldP2, r: e.r, ...(e.construction ? { construction: true } : {}) };
      (sk.entities[oldP2] as { owner?: string }).owner = nid;
      const np2 = addPoint(sk, P0, { owner: e.id });
      (sk.entities[e.id] as { p2: string }).p2 = np2;
      addConstraint(sk, 'concentric', [e.id, nid]);
      addConstraint(sk, 'equal', [e.id, nid]);
      onCut(np2, span.by0);
      onCut(np1, span.by1);
    }
    return { ok: true };
  }
  if (e.type === 'circle') {
    // keep the complement: arc from t1 to t0 (CCW)
    const P0 = curvePoint(c, span.t0),
      P1 = curvePoint(c, span.t1);
    const p1 = addPoint(sk, P1, { owner: e.id });
    const p2 = addPoint(sk, P0, { owner: e.id });
    sk.entities[e.id] = { id: e.id, type: 'arc', c: e.c, p1, p2, r: e.r, ...(e.construction ? { construction: true } : {}) };
    onCut(p1, span.by1);
    onCut(p2, span.by0);
    return { ok: true };
  }
  return { ok: false, message: 'Trimming splines is not supported yet — delete the spline or split it with fit points' };
}

// ---------- extend ----------

export interface ExtendPlan {
  curve: string;
  end: 'p1' | 'p2';
  to: V2;
  by: string;
}

export function planExtend(sk: SketchData, curveId: string, near: V2): ExtendPlan | null {
  const e = sk.entities[curveId];
  if (!e || (e.type !== 'line' && e.type !== 'arc') || e.ref) return null;
  const c = curveFromEntity(sk, curveId)!;
  const A = pointPos(sk, e.p1),
    B = pointPos(sk, e.p2);
  const end: 'p1' | 'p2' = Math.hypot(near[0] - A[0], near[1] - A[1]) < Math.hypot(near[0] - B[0], near[1] - B[1]) ? 'p1' : 'p2';
  const ext = sketchExtent(sk);
  let probe: Curve2;
  if (c.kind === 'line') {
    const d = norm2(sub2(B, A));
    probe = end === 'p2' ? { kind: 'line', id: '#', a: B, b: add2(B, scale2(d, ext)) } : { kind: 'line', id: '#', a: A, b: sub2(A, scale2(d, ext)) };
  } else if (c.kind === 'arc') {
    const rest = 2 * Math.PI - c.sweep;
    // continue CCW past p2, or clockwise before p1
    probe = { kind: 'arc', id: '#', c: c.c, r: c.r, a0: end === 'p2' ? c.a0 + c.sweep : c.a0 - rest, sweep: rest, closed: false };
  } else return null;
  let best: { t: number; p: V2; by: string } | null = null;
  for (const o of cutterCurves(sk, curveId, ext)) {
    for (const h of intersectCurves(probe, o)) {
      // distance along the probe from the end being extended
      let t = h.t1;
      if (probe.kind === 'arc' && end === 'p1') t = 1 - t;
      if (t < 1e-7) continue;
      if (!best || t < best.t) best = { t, p: h.p, by: o.id };
    }
  }
  if (!best) return null;
  return { curve: curveId, end, to: best.p, by: best.by };
}

export function applyExtend(sk: SketchData, plan: ExtendPlan) {
  const e = sk.entities[plan.curve] as { p1: string; p2: string; id: string };
  const pid = e[plan.end];
  dropLengthConstraints(sk, e.id, [e.p1, e.p2]);
  detachPoint(sk, pid);
  setPointPos(sk, pid, plan.to);
  if (sk.entities[plan.by]) addConstraint(sk, 'pointOnCurve', [pid, plan.by]);
}

// ---------- corner fillet / chamfer ----------

export interface Corner {
  l1: string;
  l2: string;
  e1: string; // endpoint of l1 at the corner
  e2: string;
  o1: string; // far endpoint of l1
  o2: string;
  v: V2;
}

/** Find a corner formed by two lines at (or near) a point. */
export function findCorner(sk: SketchData, p: V2, tol: number): Corner | null {
  let best: Corner | null = null,
    bd = tol;
  for (const e of Object.values(sk.entities)) {
    if (e.type !== 'point' || !e.owner) continue;
    const d = Math.hypot(e.x - p[0], e.y - p[1]);
    if (d > bd) continue;
    const group = coincidentGroup(sk, e.id);
    const lines = group
      .map((pid) => ({ pid, l: (sk.entities[pid] as { owner?: string }).owner }))
      .filter((x) => x.l && sk.entities[x.l]?.type === 'line' && !sk.entities[x.l]!.ref) as { pid: string; l: string }[];
    if (lines.length !== 2) continue;
    const [a, b] = lines;
    const la = sk.entities[a.l] as { p1: string; p2: string },
      lb = sk.entities[b.l] as { p1: string; p2: string };
    bd = d;
    best = { l1: a.l, l2: b.l, e1: a.pid, e2: b.pid, o1: la.p1 === a.pid ? la.p2 : la.p1, o2: lb.p1 === b.pid ? lb.p2 : lb.p1, v: [e.x, e.y] };
  }
  return best;
}

function clearCorner(sk: SketchData, cn: Corner) {
  // the sharp corner disappears: every constraint on the corner points goes
  for (const c of Object.values(sk.constraints)) {
    if (c.refs.includes(cn.e1) || c.refs.includes(cn.e2)) delete sk.constraints[c.id];
  }
  dropLengthConstraints(sk, cn.l1, [cn.e1, cn.o1]);
  dropLengthConstraints(sk, cn.l2, [cn.e2, cn.o2]);
}

export function cornerFillet(sk: SketchData, cn: Corner, r: number): { ok: boolean; message?: string; arc?: string } {
  const V = cn.v;
  const u1 = norm2(sub2(pointPos(sk, cn.o1), V)),
    u2 = norm2(sub2(pointPos(sk, cn.o2), V));
  const cosT = Math.max(-1, Math.min(1, dot2(u1, u2)));
  const theta = Math.acos(cosT);
  if (theta < 1e-3 || Math.PI - theta < 1e-3) return { ok: false, message: 'The lines are parallel' };
  const t = r / Math.tan(theta / 2);
  const L1 = len2(sub2(pointPos(sk, cn.o1), V)),
    L2 = len2(sub2(pointPos(sk, cn.o2), V));
  if (t >= L1 - 1e-6 || t >= L2 - 1e-6) return { ok: false, message: 'Fillet radius is too large for these lines' };
  const T1 = add2(V, scale2(u1, t)),
    T2 = add2(V, scale2(u2, t));
  const bis = norm2(add2(u1, u2));
  const C = add2(V, scale2(bis, r / Math.sin(theta / 2)));
  clearCorner(sk, cn);
  setPointPos(sk, cn.e1, T1);
  setPointPos(sk, cn.e2, T2);
  const ccw = cross2(sub2(T1, C), sub2(T2, C)) > 0;
  const a = ccw ? addArc(sk, C, T1, T2) : addArc(sk, C, T2, T1);
  addConstraint(sk, 'coincident', [ccw ? a.p1 : a.p2, cn.e1]);
  addConstraint(sk, 'coincident', [ccw ? a.p2 : a.p1, cn.e2]);
  const sgn = (lineId: string) => {
    const l = sk.entities[lineId] as { p1: string; p2: string };
    const A = pointPos(sk, l.p1),
      B = pointPos(sk, l.p2);
    return cross2(sub2(B, A), sub2(C, A)) >= 0 ? 1 : -1;
  };
  addConstraint(sk, 'tangent', [cn.l1, a.id], { sign: sgn(cn.l1) });
  addConstraint(sk, 'tangent', [cn.l2, a.id], { sign: sgn(cn.l2) });
  addDimension(sk, 'radius', [a.id], { value: r, label: [r * 0.8, r * 0.8] });
  return { ok: true, arc: a.id };
}

export function cornerChamfer(sk: SketchData, cn: Corner, d1: number, d2 = d1): { ok: boolean; message?: string } {
  const V = cn.v;
  const u1 = norm2(sub2(pointPos(sk, cn.o1), V)),
    u2 = norm2(sub2(pointPos(sk, cn.o2), V));
  const L1 = len2(sub2(pointPos(sk, cn.o1), V)),
    L2 = len2(sub2(pointPos(sk, cn.o2), V));
  if (d1 >= L1 - 1e-6 || d2 >= L2 - 1e-6) return { ok: false, message: 'Chamfer distance is too large for these lines' };
  if (Math.abs(cross2(u1, u2)) < 1e-6) return { ok: false, message: 'The lines are parallel' };
  const T1 = add2(V, scale2(u1, d1)),
    T2 = add2(V, scale2(u2, d2));
  clearCorner(sk, cn);
  setPointPos(sk, cn.e1, T1);
  setPointPos(sk, cn.e2, T2);
  const ch = addLine(sk, T1, T2);
  addConstraint(sk, 'coincident', [ch.p1, cn.e1]);
  addConstraint(sk, 'coincident', [ch.p2, cn.e2]);
  // virtual sharp: construction point at the original corner
  const vp = addPoint(sk, V, { construction: true });
  addConstraint(sk, 'pointOnCurve', [vp, cn.l1]);
  addConstraint(sk, 'pointOnCurve', [vp, cn.l2]);
  addDimension(sk, 'distance', [vp, cn.e1], { value: d1 });
  addDimension(sk, 'distance', [vp, cn.e2], { value: d2 });
  return { ok: true };
}

// ---------- mirror ----------

export function mirrorEntities(sk: SketchData, ids: string[], axis: string): { ok: boolean; message?: string; created: string[] } {
  const ax = sk.entities[axis];
  if (!ax || ax.type !== 'line') return { ok: false, message: 'Pick a line as the mirror axis', created: [] };
  const A = pointPos(sk, ax.p1),
    B = pointPos(sk, ax.p2);
  const map = new Map<string, string>();
  const created: string[] = [];
  const mir = (p: V2) => reflect2(p, A, B);
  const curves = ids.map((id) => sk.entities[id]).filter((e) => e && e.type !== 'point' && e.id !== axis);
  const points = ids.map((id) => sk.entities[id]).filter((e) => e && e.type === 'point' && !e.owner);
  if (!curves.length && !points.length) return { ok: false, message: 'Select geometry to mirror', created: [] };
  for (const e of curves) {
    if (!e) continue;
    if (e.type === 'line') {
      const l = addLine(sk, mir(pointPos(sk, e.p1)), mir(pointPos(sk, e.p2)), !!e.construction);
      map.set(e.p1, l.p1).set(e.p2, l.p2);
      created.push(l.id);
    } else if (e.type === 'circle') {
      const c = addCircle(sk, mir(pointPos(sk, e.c)), e.r, !!e.construction);
      map.set(e.c, c.c);
      created.push(c.id);
      addConstraint(sk, 'equal', [e.id, c.id]);
    } else if (e.type === 'arc') {
      // orientation flips: swap ends
      const a = addArc(sk, mir(pointPos(sk, e.c)), mir(pointPos(sk, e.p2)), mir(pointPos(sk, e.p1)), !!e.construction);
      map.set(e.c, a.c).set(e.p2, a.p1).set(e.p1, a.p2);
      created.push(a.id);
      addConstraint(sk, 'equal', [e.id, a.id]);
    } else if (e.type === 'spline') {
      const s = addSpline(sk, e.pts.map((p) => mir(pointPos(sk, p))), !!e.construction);
      e.pts.forEach((p, i) => map.set(p, s.pts[i]));
      created.push(s.id);
    }
  }
  for (const p of points) {
    if (!p || p.type !== 'point') continue;
    const np = addPoint(sk, mir([p.x, p.y]), { construction: p.construction });
    map.set(p.id, np);
    created.push(np);
  }
  // symmetric constraints drive the copy; internal coincidences are copied
  for (const [src, dst] of map) {
    const se = sk.entities[src] as { owner?: string };
    const owner = se.owner ? sk.entities[se.owner] : undefined;
    // arc/circle centres are handled through the curve symmetry below
    if (owner && (owner.type === 'circle' || owner.type === 'arc') && owner.c === src) continue;
    addConstraint(sk, 'symmetric', [src, dst, axis]);
  }
  for (const e of curves) {
    if (!e || (e.type !== 'circle' && e.type !== 'arc')) continue;
    addConstraint(sk, 'symmetric', [e.c, map.get(e.c)!, axis]);
  }
  for (const c of Object.values(sk.constraints)) {
    if (c.type !== 'coincident') continue;
    const [a, b] = c.refs;
    if (map.has(a) && map.has(b)) addConstraint(sk, 'coincident', [map.get(a)!, map.get(b)!]);
  }
  return { ok: true, created };
}

// ---------- offset ----------

/** Connected chain of lines/arcs containing a curve (via coincident endpoints). */
export function chainOf(sk: SketchData, start: string): string[] {
  const out = [start];
  const seen = new Set(out);
  let grew = true;
  while (grew) {
    grew = false;
    for (const id of [...out]) {
      const e = sk.entities[id];
      if (!e || (e.type !== 'line' && e.type !== 'arc')) continue;
      for (const pid of [e.p1, e.p2]) {
        for (const q of coincidentGroup(sk, pid)) {
          const o = (sk.entities[q] as { owner?: string }).owner;
          if (!o || seen.has(o)) continue;
          const oe = sk.entities[o];
          if (!oe || (oe.type !== 'line' && oe.type !== 'arc') || oe.construction || oe.ref) continue;
          if ((oe as { c?: string }).c === q) continue;
          seen.add(o);
          out.push(o);
          grew = true;
        }
      }
    }
  }
  return out;
}

interface Seg {
  id: string;
  kind: 'line' | 'arc';
  a: V2;
  b: V2;
  c?: V2;
  r?: number;
  /** traversal direction matches entity p1->p2 */
  fwd: boolean;
}

function orderChain(sk: SketchData, ids: string[]): { segs: Seg[]; closed: boolean } | null {
  const segs: Seg[] = [];
  const ent = (id: string) => sk.entities[id] as { type: string; p1: string; p2: string; c?: string; r?: number };
  const ends = (id: string) => {
    const e = ent(id);
    return [pointPos(sk, e.p1), pointPos(sk, e.p2)] as [V2, V2];
  };
  const remaining = new Set(ids);
  // start from a free end if any
  const near = (p: V2, q: V2) => Math.hypot(p[0] - q[0], p[1] - q[1]) < 1e-6;
  let startId = ids[0];
  let startFwd = true;
  for (const id of ids) {
    const [a, b] = ends(id);
    const others = ids.filter((x) => x !== id).flatMap((x) => ends(x));
    if (!others.some((o) => near(o, a))) {
      startId = id;
      startFwd = true;
      break;
    }
    if (!others.some((o) => near(o, b))) {
      startId = id;
      startFwd = false;
      break;
    }
  }
  let cur = startId,
    fwd = startFwd;
  while (cur) {
    remaining.delete(cur);
    const e = ent(cur);
    const [a, b] = ends(cur);
    segs.push({ id: cur, kind: e.type === 'arc' ? 'arc' : 'line', a: fwd ? a : b, b: fwd ? b : a, c: e.c ? pointPos(sk, e.c) : undefined, r: e.r, fwd });
    const tip = fwd ? b : a;
    let next: string | null = null;
    for (const id of remaining) {
      const [na, nb] = ends(id);
      if (near(na, tip)) {
        next = id;
        fwd = true;
        break;
      }
      if (near(nb, tip)) {
        next = id;
        fwd = false;
        break;
      }
    }
    cur = next as string;
  }
  if (remaining.size) return null;
  const closed = segs.length > 1 && near(segs[0].a, segs[segs.length - 1].b);
  return { segs, closed };
}

/** Offset curve of a segment: left of travel direction by d. */
function offsetSeg(s: Seg, d: number): Seg | null {
  if (s.kind === 'line') {
    const n = perp2(norm2(sub2(s.b, s.a)));
    return { ...s, a: add2(s.a, scale2(n, d)), b: add2(s.b, scale2(n, d)) };
  }
  // arc: travel CCW when fwd; left of CCW travel is towards the centre
  const sgn = s.fwd ? -1 : 1;
  const r = s.r! + sgn * d;
  if (r <= 1e-6) return null;
  const k = r / s.r!;
  return { ...s, r, a: add2(s.c!, scale2(sub2(s.a, s.c!), k)), b: add2(s.c!, scale2(sub2(s.b, s.c!), k)) };
}

function intersectCarriers(s1: Seg, s2: Seg, near: V2): V2 | null {
  const toCurve = (s: Seg): Curve2 =>
    s.kind === 'line'
      ? { kind: 'line', id: '1', a: add2(s.a, scale2(sub2(s.a, s.b), 1e3)), b: add2(s.b, scale2(sub2(s.b, s.a), 1e3)) }
      : { kind: 'arc', id: '2', c: s.c!, r: s.r!, a0: 0, sweep: 2 * Math.PI, closed: true };
  const hits = intersectCurves(toCurve(s1), toCurve(s2), 1e-7);
  let best: V2 | null = null,
    bd = Infinity;
  for (const h of hits) {
    const d = Math.hypot(h.p[0] - near[0], h.p[1] - near[1]);
    if (d < bd) {
      bd = d;
      best = h.p;
    }
  }
  return best;
}

/** Preview geometry of an offset (no mutation). */
export function offsetPreview(sk: SketchData, ids: string[], d: number): Curve2[] | null {
  if (ids.length === 1 && sk.entities[ids[0]]?.type === 'circle') {
    const e = sk.entities[ids[0]] as { c: string; r: number };
    const r = e.r + d;
    return r > 1e-6 ? [{ kind: 'arc', id: '#', c: pointPos(sk, e.c), r, a0: 0, sweep: 2 * Math.PI, closed: true }] : null;
  }
  const ch = orderChain(sk, ids);
  if (!ch) return null;
  const off = joinOffset(ch.segs, ch.closed, d);
  if (!off) return null;
  return off.map((s) => segCurve(s));
}

function segCurve(s: Seg): Curve2 {
  if (s.kind === 'line') return { kind: 'line', id: '#', a: s.a, b: s.b };
  const start = s.fwd ? s.a : s.b,
    end = s.fwd ? s.b : s.a;
  const a0 = Math.atan2(start[1] - s.c![1], start[0] - s.c![0]);
  let sweep = wrap2Pi(Math.atan2(end[1] - s.c![1], end[0] - s.c![0]) - a0);
  if (sweep < 1e-9) sweep = 2 * Math.PI;
  return { kind: 'arc', id: '#', c: s.c!, r: s.r!, a0, sweep, closed: false };
}

function joinOffset(segs: Seg[], closed: boolean, d: number): Seg[] | null {
  const off: Seg[] = [];
  for (const s of segs) {
    const o = offsetSeg(s, d);
    if (!o) return null;
    off.push(o);
  }
  const n = off.length;
  for (let i = 0; i < n; i++) {
    const j = i + 1;
    if (j >= n && !closed) break;
    const a = off[i],
      b = off[j % n];
    if (Math.hypot(a.b[0] - b.a[0], a.b[1] - b.a[1]) < 1e-7) continue; // tangent join
    const p = intersectCarriers(a, b, segs[i].b);
    if (!p) return null;
    a.b = p;
    b.a = p;
  }
  return off;
}

/** Create an offset of a chain (or a circle), driven by one offset dimension. */
export function offsetEntities(sk: SketchData, ids: string[], d: number): { ok: boolean; message?: string } {
  if (Math.abs(d) < 1e-9) return { ok: false, message: 'Offset distance must not be zero' };
  if (ids.length === 1 && sk.entities[ids[0]]?.type === 'circle') {
    const e = sk.entities[ids[0]] as { id: string; c: string; r: number };
    const r = e.r + d;
    if (r <= 1e-6) return { ok: false, message: 'Offset would collapse the circle' };
    const c = addCircle(sk, pointPos(sk, e.c), r);
    addConstraint(sk, 'concentric', [e.id, c.id]);
    addDimension(sk, 'offset', [e.id, c.id], { value: Math.abs(d), signs: [d > 0 ? 1 : -1] });
    return { ok: true };
  }
  if (ids.some((id) => sk.entities[id]?.type === 'spline')) return { ok: false, message: 'Offsetting splines is not supported yet' };
  const ch = orderChain(sk, ids);
  if (!ch) return { ok: false, message: 'Select a connected chain of lines and arcs' };
  const off = joinOffset(ch.segs, ch.closed, d);
  if (!off) return { ok: false, message: 'The offset is too large for this geometry' };
  const created: { src: string; id: string; p1: string; p2: string; kind: string }[] = [];
  for (let i = 0; i < off.length; i++) {
    const s = off[i];
    if (s.kind === 'line') {
      const a = s.fwd ? s.a : s.b,
        b = s.fwd ? s.b : s.a;
      const l = addLine(sk, a, b);
      created.push({ src: s.id, id: l.id, p1: s.fwd ? l.p1 : l.p2, p2: s.fwd ? l.p2 : l.p1, kind: 'line' });
    } else {
      const start = s.fwd ? s.a : s.b,
        end = s.fwd ? s.b : s.a;
      const ar = addArc(sk, s.c!, start, end);
      created.push({ src: s.id, id: ar.id, p1: s.fwd ? ar.p1 : ar.p2, p2: s.fwd ? ar.p2 : ar.p1, kind: 'arc' });
      addConstraint(sk, 'concentric', [s.id, ar.id]);
    }
  }
  // joints
  for (let i = 0; i < created.length; i++) {
    const j = i + 1;
    if (j >= created.length && !ch.closed) break;
    addConstraint(sk, 'coincident', [created[i].p2, created[j % created.length].p1]);
  }
  const refs: string[] = [];
  for (const c of created) refs.push(c.src, c.id);
  addDimension(sk, 'offset', refs, { value: Math.abs(d) });
  // open chains: pin the free ends to the normals through the source ends
  if (!ch.closed) {
    const pin = (segIdx: number, atEnd: boolean) => {
      const sseg = ch.segs[segIdx];
      const cr = created[segIdx];
      const src = sk.entities[sseg.id] as { p1: string; p2: string; c?: string };
      const srcPt = (sseg.fwd ? atEnd : !atEnd) ? src.p2 : src.p1;
      const offPt = atEnd ? cr.p2 : cr.p1;
      const cl = addLine(sk, pointPos(sk, srcPt), pointPos(sk, offPt), true);
      addConstraint(sk, 'coincident', [cl.p1, srcPt]);
      addConstraint(sk, 'coincident', [cl.p2, offPt]);
      if (sseg.kind === 'line') addConstraint(sk, 'perpendicular', [cl.id, sseg.id]);
      else if (src.c) addConstraint(sk, 'pointOnCurve', [src.c, cl.id]);
    };
    pin(0, false);
    pin(created.length - 1, true);
  }
  return { ok: true };
}

// ---------- pattern ----------

export function patternEntities(
  sk: SketchData,
  ids: string[],
  opts: { kind: 'rect'; nx: number; ny: number; dx: number; dy: number } | { kind: 'circ'; n: number; center: V2; angle: number },
): { ok: boolean; message?: string; created: number } {
  const curves = ids.map((id) => sk.entities[id]).filter((e) => e && e.type !== 'point' && !e.ref);
  const pts = ids.map((id) => sk.entities[id]).filter((e) => e && e.type === 'point' && !e.owner && !e.ref);
  if (!curves.length && !pts.length) return { ok: false, message: 'Select geometry to pattern', created: 0 };
  const transforms: ((p: V2) => V2)[] = [];
  if (opts.kind === 'rect') {
    for (let i = 0; i < Math.max(1, opts.nx); i++)
      for (let j = 0; j < Math.max(1, opts.ny); j++) {
        if (!i && !j) continue;
        const off: V2 = [i * opts.dx, j * opts.dy];
        transforms.push((p) => add2(p, off));
      }
  } else {
    const full = Math.abs(Math.abs(opts.angle) - 2 * Math.PI) < 1e-9;
    const step = full ? opts.angle / opts.n : opts.angle / Math.max(1, opts.n - 1);
    for (let k = 1; k < opts.n; k++) transforms.push((p) => rotAbout2(p, opts.center, step * k));
  }
  let created = 0;
  for (const T of transforms) {
    const map = new Map<string, string>();
    for (const e of curves) {
      if (!e) continue;
      if (e.type === 'line') {
        const l = addLine(sk, T(pointPos(sk, e.p1)), T(pointPos(sk, e.p2)), !!e.construction);
        map.set(e.p1, l.p1).set(e.p2, l.p2);
      } else if (e.type === 'circle') {
        const c = addCircle(sk, T(pointPos(sk, e.c)), e.r, !!e.construction);
        map.set(e.c, c.c);
        addConstraint(sk, 'equal', [e.id, c.id]);
      } else if (e.type === 'arc') {
        const a = addArc(sk, T(pointPos(sk, e.c)), T(pointPos(sk, e.p1)), T(pointPos(sk, e.p2)), !!e.construction);
        map.set(e.c, a.c).set(e.p1, a.p1).set(e.p2, a.p2);
        addConstraint(sk, 'equal', [e.id, a.id]);
      } else if (e.type === 'spline') {
        const s = addSpline(sk, e.pts.map((p) => T(pointPos(sk, p))), !!e.construction);
        e.pts.forEach((p, i) => map.set(p, s.pts[i]));
      }
      created++;
    }
    for (const p of pts) {
      if (!p || p.type !== 'point') continue;
      map.set(p.id, addPoint(sk, T([p.x, p.y]), { construction: p.construction }));
      created++;
    }
    for (const c of Object.values(sk.constraints) as SkConstraint[]) {
      if (c.type !== 'coincident') continue;
      const [a, b] = c.refs;
      if (map.has(a) && map.has(b)) addConstraint(sk, 'coincident', [map.get(a)!, map.get(b)!]);
    }
  }
  return { ok: true, created };
}

// ---------- projected geometry ----------

export function addProjected(sk: SketchData, pc: ProjectedCurve, ref: ExtRef): string | null {
  switch (pc.type) {
    case 'point': {
      const id = addPoint(sk, pc.p);
      (sk.entities[id] as { ref?: ExtRef }).ref = ref;
      return id;
    }
    case 'line': {
      const l = addLine(sk, pc.a, pc.b);
      (sk.entities[l.id] as { ref?: ExtRef }).ref = ref;
      return l.id;
    }
    case 'circle': {
      const c = addCircle(sk, pc.c, pc.r);
      (sk.entities[c.id] as { ref?: ExtRef }).ref = ref;
      return c.id;
    }
    case 'arc': {
      const a = addArc(sk, pc.c, pc.p1, pc.p2);
      (sk.entities[a.id] as { ref?: ExtRef; r: number }).ref = ref;
      (sk.entities[a.id] as { r: number }).r = pc.r;
      return a.id;
    }
    case 'spline': {
      const sp = addSpline(sk, pc.pts);
      (sk.entities[sp.id] as { ref?: ExtRef }).ref = ref;
      return sp.id;
    }
  }
}

// ---------- helpers for tools ----------

export function tangentSign(sk: SketchData, lineId: string, roundId: string): number {
  const l = sk.entities[lineId] as { p1: string; p2: string };
  const r = sk.entities[roundId] as { c: string };
  const A = pointPos(sk, l.p1),
    B = pointPos(sk, l.p2),
    C = pointPos(sk, r.c);
  return cross2(sub2(B, A), sub2(C, A)) >= 0 ? 1 : -1;
}

export function nearestOnCurveParam(sk: SketchData, id: string, p: V2): number {
  const c = curveFromEntity(sk, id);
  if (!c) return 0;
  return isClosedCurve(c) ? closestOnCarrier(c, p).t : closestPointOnCurve(c, p).t;
}
