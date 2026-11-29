import { analyzeRank, choleskySolve } from '../core/linalg';
import { wrapPi, type V2 } from '../core/math';
import { evalBSpline, derivBSpline, interpolateSpline } from './spline';
import {
  isDimension,
  isReference,
  type SketchData,
  type SkConstraint,
  type SkEntity,
  type SkCurve,
} from './types';

// ---------------------------------------------------------------------------
// Geometric constraint solver.
//
//  * Unknowns: point coordinates, circle/arc radii, point-on-spline params.
//  * Coincident / concentric constraints are applied by substitution (shared
//    variables, union-find). Fixed and reference geometry become constants.
//  * The remaining constraints become scalar residual equations F(x) = 0.
//  * Independent clusters are solved separately with a damped minimum-norm
//    Gauss-Newton step  dx = -W^-1 J^T (J W^-1 J^T + lambda I)^-1 F, which
//    moves unconstrained geometry as little as possible (stable editing) and
//    supports weighted drag targets.
//  * Degree-of-freedom analysis uses QR with column pivoting on the Jacobian:
//    a variable is "determined" when it has no null-space component.
// ---------------------------------------------------------------------------

export interface SolveOptions {
  dragPoints?: { id: string; to: V2 }[];
  dragRadii?: { id: string; to: number }[];
  analyze?: boolean;
  maxIter?: number;
  /** Constraint ids to ignore. */
  exclude?: ReadonlySet<string>;
  /** Extra constraints to include (candidate testing). */
  extra?: SkConstraint[];
}

export type EntityStatus = 'free' | 'full' | 'conflict';

export interface SolveResult {
  ok: boolean;
  points: Record<string, V2>;
  radii: Record<string, number>;
  splineT: Record<string, number>;
  /** Constraints whose equations are not satisfied. */
  failed: string[];
  /** Remaining degrees of freedom (-1 when not analysed). */
  dof: number;
  entityStatus: Record<string, EntityStatus>;
  iterations: number;
}

const TOL = 1e-9;
const FAIL_TOL = 1e-6;

interface Eq {
  cid: string;
  vars: number[]; // param indices (variables only)
  f: () => number;
}

/** Accessor used by both the solver and the display-time measurement code. */
export interface GeoAccess {
  pt(id: string): V2;
  r(id: string): number;
  ent(id: string): SkEntity | undefined;
}

// ---------- shared geometric measurement functions ----------

const lineDir = (A: GeoAccess, id: string): V2 => {
  const e = A.ent(id) as { p1: string; p2: string };
  const a = A.pt(e.p1),
    b = A.pt(e.p2);
  return [b[0] - a[0], b[1] - a[1]];
};

const signedDistToLine = (A: GeoAccess, p: V2, lineId: string) => {
  const e = A.ent(lineId) as { p1: string; p2: string };
  const a = A.pt(e.p1),
    b = A.pt(e.p2);
  const dx = b[0] - a[0],
    dy = b[1] - a[1];
  const l = Math.max(Math.hypot(dx, dy), 1e-12);
  return (dx * (p[1] - a[1]) - dy * (p[0] - a[0])) / l;
};

const centerOf = (A: GeoAccess, id: string): V2 => {
  const e = A.ent(id) as { c: string };
  return A.pt(e.c);
};

const splineOf = (A: GeoAccess, id: string) => {
  const e = A.ent(id) as { pts: string[] };
  return interpolateSpline(e.pts.map((p) => A.pt(p)));
};

/** Unit tangent direction of a curve at one of its ends (0 = start, 1 = end). */
function endTangent(A: GeoAccess, id: string, end: number): V2 {
  const e = A.ent(id) as SkCurve;
  if (e.type === 'line') return lineDir(A, id);
  if (e.type === 'arc') {
    const c = A.pt(e.c);
    const p = A.pt(end === 0 ? e.p1 : e.p2);
    return [-(p[1] - c[1]), p[0] - c[0]]; // CCW tangent
  }
  if (e.type === 'spline') {
    const s = splineOf(A, id);
    return derivBSpline(s, end === 0 ? 0 : 1);
  }
  return [1, 0];
}

const angleBetween = (u: V2, w: V2) => Math.atan2(u[0] * w[1] - u[1] * w[0], u[0] * w[0] + u[1] * w[1]);

/**
 * Current value of a dimension (in its own sign convention). For driving
 * dimensions the solver drives  measure - value  to zero.
 */
export function measureDimension(A: GeoAccess, c: SkConstraint): number {
  const s = c.sign ?? 1;
  switch (c.type) {
    case 'distance': {
      const a = A.pt(c.refs[0]),
        b = A.pt(c.refs[1]);
      return Math.hypot(b[0] - a[0], b[1] - a[1]);
    }
    case 'hdistance':
      return s * (A.pt(c.refs[1])[0] - A.pt(c.refs[0])[0]);
    case 'vdistance':
      return s * (A.pt(c.refs[1])[1] - A.pt(c.refs[0])[1]);
    case 'pointLine':
      return s * signedDistToLine(A, A.pt(c.refs[0]), c.refs[1]);
    case 'lineLine': {
      const l2 = A.ent(c.refs[1]) as { p1: string; p2: string };
      const a = A.pt(l2.p1),
        b = A.pt(l2.p2);
      return s * signedDistToLine(A, [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], c.refs[0]);
    }
    case 'radius':
      return A.r(c.refs[0]);
    case 'diameter':
      return 2 * A.r(c.refs[0]);
    case 'angle': {
      const d1 = lineDir(A, c.refs[0]),
        d2 = lineDir(A, c.refs[1]);
      const s1 = c.s1 ?? 1,
        s2 = c.s2 ?? 1;
      return s * angleBetween([d1[0] * s1, d1[1] * s1], [d2[0] * s2, d2[1] * s2]);
    }
    case 'offset': {
      return offsetPairMeasure(A, c, 0);
    }
    default:
      return 0;
  }
}

function offsetPairMeasure(A: GeoAccess, c: SkConstraint, pair: number): number {
  const src = A.ent(c.refs[pair * 2]) as SkCurve;
  const off = A.ent(c.refs[pair * 2 + 1]) as SkCurve;
  const sg = c.signs?.[pair] ?? 1;
  if (src.type === 'line' && off.type === 'line') {
    const a = A.pt(off.p1);
    return sg * signedDistToLine(A, a, src.id);
  }
  if ((src.type === 'arc' || src.type === 'circle') && (off.type === 'arc' || off.type === 'circle')) {
    return sg * (A.r(off.id) - A.r(src.id));
  }
  return 0;
}

// ---------- system construction ----------

class UnionFind {
  parent = new Map<string, string>();
  find(a: string): string {
    let p = this.parent.get(a);
    if (p === undefined) {
      this.parent.set(a, a);
      return a;
    }
    if (p === a) return a;
    p = this.find(p);
    this.parent.set(a, p);
    return p;
  }
  union(a: string, b: string) {
    const ra = this.find(a),
      rb = this.find(b);
    if (ra !== rb) this.parent.set(rb, ra);
  }
}

interface Sys {
  P: Float64Array;
  isVar: Uint8Array;
  winv: Float64Array;
  pointSlot: Map<string, number>; // point id -> x param index (y = +1)
  radiusSlot: Map<string, number>;
  tSlot: Map<string, number>;
  eqs: Eq[];
  failedPre: Set<string>;
  access: GeoAccess;
}

function curveParamIdx(sys: Sys, sk: SketchData, id: string, out: number[]) {
  const e = sk.entities[id];
  if (!e) return;
  const addPt = (pid: string) => {
    const s = sys.pointSlot.get(pid);
    if (s !== undefined) out.push(s, s + 1);
  };
  switch (e.type) {
    case 'point':
      addPt(e.id);
      break;
    case 'line':
      addPt(e.p1);
      addPt(e.p2);
      break;
    case 'circle': {
      addPt(e.c);
      const r = sys.radiusSlot.get(e.id);
      if (r !== undefined) out.push(r);
      break;
    }
    case 'arc': {
      addPt(e.c);
      addPt(e.p1);
      addPt(e.p2);
      const r = sys.radiusSlot.get(e.id);
      if (r !== undefined) out.push(r);
      break;
    }
    case 'spline':
      e.pts.forEach(addPt);
      break;
  }
}

function buildSystem(sk: SketchData, opts: SolveOptions): Sys {
  const exclude = opts.exclude;
  const constraints: SkConstraint[] = Object.values(sk.constraints).filter((c) => !exclude?.has(c.id));
  if (opts.extra) constraints.push(...opts.extra);
  const ents = sk.entities;
  const valid = (c: SkConstraint) => c.refs.every((r) => !!ents[r]);

  // --- fixed points / radii ---
  const fixedPts = new Set<string>();
  const fixedRad = new Set<string>();
  for (const e of Object.values(ents)) {
    if (e.type === 'point') {
      if (isReference(sk, e.id)) fixedPts.add(e.id);
    } else if (e.ref) {
      fixedRad.add(e.id);
    }
  }
  for (const c of constraints) {
    if (c.type !== 'fix' || !valid(c)) continue;
    const e = ents[c.refs[0]];
    if (e.type === 'point') fixedPts.add(e.id);
    else if (e.type === 'line') {
      fixedPts.add(e.p1);
      fixedPts.add(e.p2);
    } else if (e.type === 'circle') {
      fixedPts.add(e.c);
      fixedRad.add(e.id);
    } else if (e.type === 'arc') {
      fixedPts.add(e.c);
      fixedPts.add(e.p1);
      fixedPts.add(e.p2);
      fixedRad.add(e.id);
    } else if (e.type === 'spline') e.pts.forEach((p) => fixedPts.add(p));
  }

  // --- coincidence classes ---
  const uf = new UnionFind();
  const failedPre = new Set<string>();
  for (const e of Object.values(ents)) if (e.type === 'point') uf.find(e.id);
  for (const c of constraints) {
    if (!valid(c)) continue;
    if (c.type === 'coincident') {
      const a = ents[c.refs[0]],
        b = ents[c.refs[1]];
      if (a.type === 'point' && b.type === 'point') uf.union(a.id, b.id);
    } else if (c.type === 'concentric') {
      const a = ents[c.refs[0]] as { c?: string },
        b = ents[c.refs[1]] as { c?: string };
      if (a.c && b.c) uf.union(a.c, b.c);
    }
  }
  const classes = new Map<string, string[]>();
  for (const e of Object.values(ents)) {
    if (e.type !== 'point') continue;
    const r = uf.find(e.id);
    let arr = classes.get(r);
    if (!arr) classes.set(r, (arr = []));
    arr.push(e.id);
  }

  const dragPt = new Map<string, V2>();
  for (const d of opts.dragPoints ?? []) dragPt.set(d.id, d.to);

  const P: number[] = [];
  const isVar: number[] = [];
  const winv: number[] = [];
  const pointSlot = new Map<string, number>();
  for (const [, members] of classes) {
    const fixedMembers = members.filter((m) => fixedPts.has(m));
    let val: V2;
    let variable = true;
    let dragged = false;
    if (fixedMembers.length) {
      const f0 = ents[fixedMembers[0]] as { x: number; y: number };
      val = [f0.x, f0.y];
      variable = false;
      for (const fm of fixedMembers.slice(1)) {
        const f = ents[fm] as { x: number; y: number };
        if (Math.abs(f.x - val[0]) > FAIL_TOL || Math.abs(f.y - val[1]) > FAIL_TOL) {
          // two different fixed points forced together: flag the coincidences
          for (const c of constraints)
            if ((c.type === 'coincident' || c.type === 'concentric') && c.refs.some((r) => members.includes(r) || members.includes((ents[r] as { c?: string })?.c ?? '')))
              failedPre.add(c.id);
        }
      }
    } else {
      const dm = members.find((m) => dragPt.has(m));
      if (dm) {
        val = dragPt.get(dm)!;
        dragged = true;
      } else {
        const p0 = ents[members[0]] as { x: number; y: number };
        val = [p0.x, p0.y];
      }
    }
    const slot = P.length;
    P.push(val[0], val[1]);
    isVar.push(variable ? 1 : 0, variable ? 1 : 0);
    const w = dragged ? 1e-6 : 1;
    winv.push(w, w);
    for (const m of members) pointSlot.set(m, slot);
  }

  const dragR = new Map<string, number>();
  for (const d of opts.dragRadii ?? []) dragR.set(d.id, d.to);
  const radiusSlot = new Map<string, number>();
  for (const e of Object.values(ents)) {
    if (e.type !== 'circle' && e.type !== 'arc') continue;
    const slot = P.length;
    const fixed = fixedRad.has(e.id);
    const dr = !fixed ? dragR.get(e.id) : undefined;
    P.push(dr ?? e.r);
    isVar.push(fixed ? 0 : 1);
    winv.push(dr !== undefined ? 1e-6 : 1);
    radiusSlot.set(e.id, slot);
  }

  const sys: Sys = {
    P: Float64Array.from(P),
    isVar: Uint8Array.from(isVar),
    winv: Float64Array.from(winv),
    pointSlot,
    radiusSlot,
    tSlot: new Map(),
    eqs: [],
    failedPre,
    access: null as unknown as GeoAccess,
  };
  const Pa = () => sys.P;
  const access: GeoAccess = {
    pt(id) {
      const s = pointSlot.get(id)!;
      const arr = Pa();
      return [arr[s], arr[s + 1]];
    },
    r(id) {
      return Pa()[radiusSlot.get(id)!];
    },
    ent(id) {
      return ents[id];
    },
  };
  sys.access = access;

  // spline params for point-on-spline
  const extraT: number[] = [];
  for (const c of constraints) {
    if (c.type !== 'pointOnCurve' || !valid(c)) continue;
    const curve = ents[c.refs[1]];
    if (curve.type !== 'spline') continue;
    sys.tSlot.set(c.id, sys.P.length + extraT.length);
    extraT.push(c.t ?? 0.5);
  }
  if (extraT.length) {
    const nP = new Float64Array(sys.P.length + extraT.length);
    nP.set(sys.P);
    nP.set(extraT, sys.P.length);
    const nV = new Uint8Array(nP.length);
    nV.set(sys.isVar);
    nV.fill(1, sys.P.length);
    const nW = new Float64Array(nP.length);
    nW.set(sys.winv);
    nW.fill(1, sys.P.length);
    sys.P = nP;
    sys.isVar = nV;
    sys.winv = nW;
  }

  const addEq = (cid: string, refIds: string[], f: () => number, extraIdx: number[] = []) => {
    const idx: number[] = [...extraIdx];
    for (const r of refIds) curveParamIdx(sys, sk, r, idx);
    const vars = [...new Set(idx)].filter((i) => sys.isVar[i]);
    sys.eqs.push({ cid, vars, f });
  };

  // internal arc equations: endpoints lie on the circle
  for (const e of Object.values(ents)) {
    if (e.type !== 'arc') continue;
    const cid = '#arc:' + e.id;
    for (const p of [e.p1, e.p2]) {
      addEq(cid, [e.id], () => {
        const c = access.pt(e.c),
          q = access.pt(p);
        return Math.hypot(q[0] - c[0], q[1] - c[1]) - access.r(e.id);
      });
    }
  }

  const A = access;
  for (const c of constraints) {
    if (!valid(c)) {
      continue;
    }
    if (isDimension(c) && c.driving === false) continue;
    const [r0, r1, r2] = c.refs;
    const e0 = ents[r0],
      e1 = ents[r1];
    switch (c.type) {
      case 'coincident':
      case 'concentric':
      case 'fix':
        break; // substitution
      case 'pointOnCurve': {
        if (e1.type === 'line') addEq(c.id, [r0, r1], () => signedDistToLine(A, A.pt(r0), r1));
        else if (e1.type === 'circle' || e1.type === 'arc')
          addEq(c.id, [r0, r1], () => {
            const p = A.pt(r0),
              cc = centerOf(A, r1);
            return Math.hypot(p[0] - cc[0], p[1] - cc[1]) - A.r(r1);
          });
        else if (e1.type === 'spline') {
          const ts = sys.tSlot.get(c.id)!;
          addEq(c.id, [r0, r1], () => evalBSpline(splineOf(A, r1), sys.P[ts])[0] - A.pt(r0)[0], [ts]);
          addEq(c.id, [r0, r1], () => evalBSpline(splineOf(A, r1), sys.P[ts])[1] - A.pt(r0)[1], [ts]);
        }
        break;
      }
      case 'horizontal':
      case 'vertical': {
        const k = c.type === 'horizontal' ? 1 : 0;
        if (e0.type === 'line') addEq(c.id, [r0], () => A.pt(e0.p2)[k] - A.pt(e0.p1)[k]);
        else if (e0.type === 'point' && e1?.type === 'point') addEq(c.id, [r0, r1], () => A.pt(r1)[k] - A.pt(r0)[k]);
        break;
      }
      case 'parallel':
      case 'perpendicular': {
        const par = c.type === 'parallel';
        addEq(c.id, [r0, r1], () => {
          const u = lineDir(A, r0),
            w = lineDir(A, r1);
          const l = Math.max(Math.hypot(u[0], u[1]) * Math.hypot(w[0], w[1]), 1e-12);
          return (par ? u[0] * w[1] - u[1] * w[0] : u[0] * w[0] + u[1] * w[1]) / l;
        });
        break;
      }
      case 'equal': {
        if (e0.type === 'line' && e1.type === 'line')
          addEq(c.id, [r0, r1], () => {
            const u = lineDir(A, r0),
              w = lineDir(A, r1);
            return Math.hypot(u[0], u[1]) - Math.hypot(w[0], w[1]);
          });
        else addEq(c.id, [r0, r1], () => A.r(r0) - A.r(r1));
        break;
      }
      case 'tangent': {
        const isRound = (t: string) => t === 'circle' || t === 'arc';
        if (c.ends && c.ends.length === 2) {
          // endpoint tangency (used for splines): tangent directions parallel
          addEq(c.id, [r0, r1], () => {
            const u = endTangent(A, r0, c.ends![0]),
              w = endTangent(A, r1, c.ends![1]);
            const l = Math.max(Math.hypot(u[0], u[1]) * Math.hypot(w[0], w[1]), 1e-12);
            return (u[0] * w[1] - u[1] * w[0]) / l;
          });
        } else if (e0.type === 'line' && isRound(e1.type)) {
          const sg = c.sign ?? 1;
          addEq(c.id, [r0, r1], () => signedDistToLine(A, centerOf(A, r1), r0) - sg * A.r(r1));
        } else if (isRound(e0.type) && e1.type === 'line') {
          const sg = c.sign ?? 1;
          addEq(c.id, [r0, r1], () => signedDistToLine(A, centerOf(A, r0), r1) - sg * A.r(r0));
        } else if (isRound(e0.type) && isRound(e1.type)) {
          const sg = c.sign ?? 1; // +1 external, -1 internal
          const s2 = c.s2 ?? 1;
          addEq(c.id, [r0, r1], () => {
            const a = centerOf(A, r0),
              b = centerOf(A, r1);
            const d = Math.hypot(b[0] - a[0], b[1] - a[1]);
            return sg > 0 ? d - (A.r(r0) + A.r(r1)) : d - s2 * (A.r(r0) - A.r(r1));
          });
        }
        break;
      }
      case 'midpoint': {
        const l = e1 as { p1: string; p2: string };
        for (const k of [0, 1])
          addEq(c.id, [r0, r1], () => A.pt(r0)[k] - (A.pt(l.p1)[k] + A.pt(l.p2)[k]) / 2);
        break;
      }
      case 'symmetric': {
        const axis = r2;
        const pairs: [string, string][] = [];
        if (e0.type === 'point' && e1.type === 'point') pairs.push([r0, r1]);
        else if (e0.type === 'line' && e1.type === 'line') {
          if (c.swap) pairs.push([e0.p1, e1.p2], [e0.p2, e1.p1]);
          else pairs.push([e0.p1, e1.p1], [e0.p2, e1.p2]);
        } else if ((e0.type === 'circle' || e0.type === 'arc') && (e1.type === 'circle' || e1.type === 'arc')) {
          pairs.push([e0.c, e1.c]);
          addEq(c.id, [r0, r1], () => A.r(r0) - A.r(r1));
        }
        for (const [a, b] of pairs) {
          addEq(c.id, [a, b, axis], () => {
            const pa = A.pt(a),
              pb = A.pt(b);
            return signedDistToLine(A, [(pa[0] + pb[0]) / 2, (pa[1] + pb[1]) / 2], axis);
          });
          addEq(c.id, [a, b, axis], () => {
            const pa = A.pt(a),
              pb = A.pt(b);
            const d = lineDir(A, axis);
            const l = Math.max(Math.hypot(d[0], d[1]), 1e-12);
            return ((pb[0] - pa[0]) * d[0] + (pb[1] - pa[1]) * d[1]) / l;
          });
        }
        break;
      }
      case 'collinear': {
        const l2 = e1 as { p1: string; p2: string };
        for (const p of [l2.p1, l2.p2]) addEq(c.id, [r0, p], () => signedDistToLine(A, A.pt(p), r0));
        break;
      }
      case 'angle': {
        const v = c.value ?? 0;
        addEq(c.id, [r0, r1], () => wrapPi(measureDimension(A, c) - v));
        break;
      }
      case 'offset': {
        const v = c.value ?? 0;
        const nPairs = Math.floor(c.refs.length / 2);
        for (let i = 0; i < nPairs; i++) {
          const src = ents[c.refs[i * 2]],
            off = ents[c.refs[i * 2 + 1]];
          if (src.type === 'line' && off.type === 'line') {
            // parallel + distance of the first endpoint
            addEq(c.id, [src.id, off.id], () => {
              const u = lineDir(A, src.id),
                w = lineDir(A, off.id);
              const l = Math.max(Math.hypot(u[0], u[1]) * Math.hypot(w[0], w[1]), 1e-12);
              return (u[0] * w[1] - u[1] * w[0]) / l;
            });
          }
          addEq(c.id, [src.id, off.id], () => offsetPairMeasure(A, c, i) - v);
        }
        break;
      }
      default: {
        if (isDimension(c)) {
          const v = c.value ?? 0;
          addEq(c.id, c.refs, () => measureDimension(A, c) - v);
        }
      }
    }
  }
  return sys;
}

// ---------- numerical core ----------

function jacobianRows(sys: Sys, eqs: Eq[], cols: Map<number, number>, nCols: number): Float64Array {
  const m = eqs.length;
  const J = new Float64Array(m * nCols);
  const P = sys.P;
  for (let i = 0; i < m; i++) {
    const eq = eqs[i];
    for (const j of eq.vars) {
      const col = cols.get(j);
      if (col === undefined) continue;
      const x0 = P[j];
      const h = 1e-7 * Math.max(1, Math.abs(x0));
      P[j] = x0 + h;
      const fp = eq.f();
      P[j] = x0 - h;
      const fm = eq.f();
      P[j] = x0;
      J[i * nCols + col] = (fp - fm) / (2 * h);
    }
  }
  return J;
}

function evalF(eqs: Eq[], out: Float64Array) {
  let mx = 0;
  for (let i = 0; i < eqs.length; i++) {
    let v = eqs[i].f();
    if (!Number.isFinite(v)) v = 1e6;
    out[i] = v;
    mx = Math.max(mx, Math.abs(v));
  }
  return mx;
}

function norm2(a: Float64Array) {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * a[i];
  return s;
}

function solveCluster(sys: Sys, eqs: Eq[], vars: number[], maxIter: number): { converged: boolean; iters: number } {
  const m = eqs.length,
    n = vars.length;
  const cols = new Map<number, number>();
  vars.forEach((v, i) => cols.set(v, i));
  const F = new Float64Array(m);
  const Fn = new Float64Array(m);
  let err = evalF(eqs, F);
  if (err < TOL) return { converged: true, iters: 0 };
  let mu = 1e-9;
  const P = sys.P;
  const x0 = new Float64Array(n);
  let it = 0;
  for (; it < maxIter; it++) {
    const J = jacobianRows(sys, eqs, cols, n);
    // A = J W^-1 J^T
    const Am = new Float64Array(m * m);
    for (let a = 0; a < m; a++) {
      for (let b = a; b < m; b++) {
        let s = 0;
        for (let k = 0; k < n; k++) s += J[a * n + k] * sys.winv[vars[k]] * J[b * n + k];
        Am[a * m + b] = s;
        Am[b * m + a] = s;
      }
    }
    let diagMax = 0;
    for (let a = 0; a < m; a++) diagMax = Math.max(diagMax, Am[a * m + a]);
    if (diagMax === 0) return { converged: false, iters: it };
    for (let k = 0; k < n; k++) x0[k] = P[vars[k]];
    const f0 = norm2(F);
    let accepted = false;
    for (let attempt = 0; attempt < 12; attempt++) {
      const lam = mu * diagMax + 1e-14;
      const Ad = Float64Array.from(Am);
      for (let a = 0; a < m; a++) Ad[a * m + a] += lam;
      const y = choleskySolve(Ad, F, m);
      if (!y) {
        mu *= 100;
        continue;
      }
      for (let k = 0; k < n; k++) {
        let s = 0;
        for (let a = 0; a < m; a++) s += J[a * n + k] * y[a];
        P[vars[k]] = x0[k] - sys.winv[vars[k]] * s;
      }
      const errN = evalF(eqs, Fn);
      if (norm2(Fn) < f0 || errN < TOL) {
        F.set(Fn);
        err = errN;
        mu = Math.max(mu / 10, 1e-12);
        accepted = true;
        break;
      }
      for (let k = 0; k < n; k++) P[vars[k]] = x0[k];
      mu *= 100;
      if (mu > 1e8) break;
    }
    if (!accepted) return { converged: false, iters: it };
    if (err < TOL) return { converged: true, iters: it + 1 };
  }
  return { converged: err < FAIL_TOL, iters: it };
}

function clusters(sys: Sys): { eqs: Eq[]; vars: number[] }[] {
  const parent = new Map<number, number>();
  const find = (x: number): number => {
    if (!parent.has(x)) {
      parent.set(x, x);
      return x;
    }
    let root = x;
    while (parent.get(root) !== root) root = parent.get(root) as number;
    let cur = x;
    while (cur !== root) {
      const nxt = parent.get(cur) as number;
      parent.set(cur, root);
      cur = nxt;
    }
    return root;
  };
  for (const eq of sys.eqs) {
    if (!eq.vars.length) continue;
    const r = find(eq.vars[0]);
    for (const v of eq.vars.slice(1)) {
      const rv = find(v);
      if (rv !== r) parent.set(rv, r);
    }
  }
  const map = new Map<number, { eqs: Eq[]; vars: Set<number> }>();
  const constEqs: Eq[] = [];
  for (const eq of sys.eqs) {
    if (!eq.vars.length) {
      constEqs.push(eq);
      continue;
    }
    const r = find(eq.vars[0]);
    let g = map.get(r);
    if (!g) map.set(r, (g = { eqs: [], vars: new Set() }));
    g.eqs.push(eq);
    eq.vars.forEach((v) => g!.vars.add(v));
  }
  const out = [...map.values()].map((g) => ({ eqs: g.eqs, vars: [...g.vars].sort((a, b) => a - b) }));
  if (constEqs.length) out.push({ eqs: constEqs, vars: [] });
  return out;
}

// ---------- public API ----------

export function solveSketch(sk: SketchData, opts: SolveOptions = {}): SolveResult {
  const sys = buildSystem(sk, opts);
  const groups = clusters(sys);
  let ok = sys.failedPre.size === 0;
  let iterations = 0;
  const maxIter = opts.maxIter ?? 60;
  for (const g of groups) {
    if (!g.vars.length) continue;
    const r = solveCluster(sys, g.eqs, g.vars, maxIter);
    iterations += r.iters;
    if (!r.converged) ok = false;
  }
  // failed constraints
  const failed = new Set<string>(sys.failedPre);
  for (const eq of sys.eqs) {
    const v = eq.f();
    if (!Number.isFinite(v) || Math.abs(v) > FAIL_TOL) {
      failed.add(eq.cid);
      ok = false;
    }
  }
  const points: Record<string, V2> = {};
  for (const [id, s] of sys.pointSlot) points[id] = [sys.P[s], sys.P[s + 1]];
  const radii: Record<string, number> = {};
  for (const [id, s] of sys.radiusSlot) radii[id] = sys.P[s];
  const splineT: Record<string, number> = {};
  for (const [cid, s] of sys.tSlot) splineT[cid] = sys.P[s];

  const entityStatus: Record<string, EntityStatus> = {};
  let dof = -1;
  if (opts.analyze) {
    // determined-ness of every variable, cluster by cluster
    const determined = new Map<number, boolean>();
    dof = 0;
    for (const g of groups) {
      if (!g.vars.length) continue;
      const cols = new Map<number, number>();
      g.vars.forEach((v, i) => cols.set(v, i));
      const J = jacobianRows(sys, g.eqs, cols, g.vars.length);
      const info = analyzeRank(J, g.eqs.length, g.vars.length);
      dof += g.vars.length - info.rank;
      g.vars.forEach((v, i) => determined.set(v, info.determined[i]));
    }
    // variables that appear in no equation are free
    for (let i = 0; i < sys.P.length; i++) {
      if (sys.isVar[i] && !determined.has(i)) {
        determined.set(i, false);
        // t-params never exist without equations; count point/radius vars only
        dof++;
      }
    }
    // A shared (coincident) slot is counted once; above loop counts slots.
    const isDet = (idx: number | undefined) => idx === undefined || !sys.isVar[idx] || determined.get(idx) === true;
    const ptDet = (pid: string) => {
      const s = sys.pointSlot.get(pid);
      return s === undefined || (isDet(s) && isDet(s + 1));
    };
    for (const e of Object.values(sk.entities)) {
      let full: boolean;
      switch (e.type) {
        case 'point':
          full = ptDet(e.id);
          break;
        case 'line':
          full = ptDet(e.p1) && ptDet(e.p2);
          break;
        case 'circle':
          full = ptDet(e.c) && isDet(sys.radiusSlot.get(e.id));
          break;
        case 'arc':
          full = ptDet(e.c) && ptDet(e.p1) && ptDet(e.p2) && isDet(sys.radiusSlot.get(e.id));
          break;
        case 'spline':
          full = e.pts.every(ptDet);
          break;
      }
      entityStatus[e.id] = full ? 'full' : 'free';
    }
  }
  // conflicts override
  if (failed.size) {
    const all = [...Object.values(sk.constraints), ...(opts.extra ?? [])];
    for (const c of all) {
      if (!failed.has(c.id)) continue;
      for (const r of c.refs) {
        entityStatus[r] = 'conflict';
        const e = sk.entities[r];
        if (e?.type === 'point' && e.owner) entityStatus[e.owner] = 'conflict';
      }
    }
    for (const f of failed) {
      if (f.startsWith('#arc:')) entityStatus[f.slice(5)] = 'conflict';
    }
  }
  return { ok, points, radii, splineT, failed: [...failed], dof, entityStatus, iterations };
}

/** Write a solve result back into sketch data (returns a new SketchData). */
export function applySolution(sk: SketchData, res: SolveResult): SketchData {
  const entities: SketchData['entities'] = {};
  for (const [id, e] of Object.entries(sk.entities)) {
    if (e.type === 'point') {
      const p = res.points[id];
      if (p && (Math.abs(p[0] - e.x) > 1e-12 || Math.abs(p[1] - e.y) > 1e-12)) entities[id] = { ...e, x: p[0], y: p[1] };
      else entities[id] = e;
    } else if (e.type === 'circle' || e.type === 'arc') {
      const r = res.radii[id];
      entities[id] = r !== undefined && Math.abs(r - e.r) > 1e-12 ? { ...e, r } : e;
    } else entities[id] = e;
  }
  let constraints = sk.constraints;
  const ts = Object.entries(res.splineT);
  if (ts.length) {
    constraints = { ...sk.constraints };
    for (const [cid, t] of ts) if (constraints[cid]) constraints[cid] = { ...constraints[cid], t };
  }
  return { ...sk, entities, constraints };
}

/** Access object reading directly from stored sketch values (display/measurement). */
export function sketchAccess(sk: SketchData): GeoAccess {
  return {
    pt(id) {
      const e = sk.entities[id] as { x: number; y: number } | undefined;
      return e ? [e.x, e.y] : [0, 0];
    },
    r(id) {
      return (sk.entities[id] as { r?: number })?.r ?? 0;
    },
    ent(id) {
      return sk.entities[id];
    },
  };
}

export interface ConstraintTest {
  /** Accepted without over-constraining. */
  ok: boolean;
  /** Adds no new restriction (already implied). */
  redundant: boolean;
  /** Cannot be satisfied together with existing constraints. */
  conflict: boolean;
  /** Solved sketch when ok. */
  solved?: SketchData;
  dofBefore: number;
  dofAfter: number;
}

/** Number of independent scalar equations a constraint contributes when not redundant. */
export function constraintEquationCount(sk: SketchData, c: SkConstraint): number {
  const e0 = sk.entities[c.refs[0]],
    e1 = sk.entities[c.refs[1]];
  switch (c.type) {
    case 'coincident':
    case 'concentric':
    case 'midpoint':
    case 'collinear':
      return 2;
    case 'symmetric':
      if (e0?.type === 'line') return 4;
      if (e0?.type === 'circle' || e0?.type === 'arc') return 3;
      return 2;
    case 'pointOnCurve':
      return e1?.type === 'spline' ? 1 : 1;
    case 'fix': {
      if (!e0) return 0;
      if (e0.type === 'point') return 2;
      if (e0.type === 'line') return 4;
      if (e0.type === 'circle') return 3;
      if (e0.type === 'arc') return 5;
      return 2 * (e0 as { pts: string[] }).pts.length;
    }
    case 'offset':
      return Math.floor(c.refs.length / 2) * 2;
    default:
      return 1;
  }
}

/**
 * Check whether adding a constraint keeps the sketch solvable and actually
 * removes degrees of freedom.
 */
export function testConstraint(sk: SketchData, c: SkConstraint): ConstraintTest {
  const before = solveSketch(sk, { analyze: true });
  const after = solveSketch(sk, { analyze: true, extra: [c] });
  const conflict = !after.ok && after.failed.length > 0 && (before.ok || after.failed.length > before.failed.length);
  const drop = before.dof - after.dof;
  const redundant = !conflict && drop <= 0;
  const ok = !conflict && !redundant;
  const withC = { ...sk, constraints: { ...sk.constraints, [c.id]: c } };
  return {
    ok,
    redundant,
    conflict,
    solved: ok ? applySolution(withC, after) : undefined,
    dofBefore: before.dof,
    dofAfter: after.dof,
  };
}
