import { wrap2Pi, type V2 } from '../core/math';
import { derivBSpline, evalBSpline, interpolateSpline, type BSpline2 } from './spline';
import type { SketchData } from './types';

// Evaluated 2D curves (solved sketch geometry) with a uniform t in [0, 1].

export type Curve2 =
  | { kind: 'line'; id: string; a: V2; b: V2 }
  | { kind: 'arc'; id: string; c: V2; r: number; a0: number; sweep: number; closed: boolean }
  | { kind: 'spline'; id: string; s: BSpline2 };

export const PT_TOL = 1e-6;

export interface CurveFilter {
  includeConstruction?: boolean;
  includeReferenceAxes?: boolean;
}

/** Build evaluated curves from sketch data (uses stored, solved coordinates). */
export function curvesFromSketch(sk: SketchData, filter: CurveFilter = {}): Curve2[] {
  const out: Curve2[] = [];
  const P = (id: string): V2 => {
    const e = sk.entities[id] as { x: number; y: number };
    return [e.x, e.y];
  };
  for (const e of Object.values(sk.entities)) {
    if (e.type === 'point') continue;
    if (e.construction && !filter.includeConstruction) continue;
    if (e.ref?.kind === 'axis' && !filter.includeReferenceAxes) continue;
    const c = curveFromEntity(sk, e.id, P);
    if (c) out.push(c);
  }
  return out;
}

export function curveFromEntity(sk: SketchData, id: string, P?: (id: string) => V2): Curve2 | null {
  const e = sk.entities[id];
  if (!e || e.type === 'point') return null;
  const pt =
    P ??
    ((pid: string): V2 => {
      const q = sk.entities[pid] as { x: number; y: number };
      return [q.x, q.y];
    });
  switch (e.type) {
    case 'line': {
      const a = pt(e.p1),
        b = pt(e.p2);
      return { kind: 'line', id: e.id, a, b };
    }
    case 'circle':
      return { kind: 'arc', id: e.id, c: pt(e.c), r: e.r, a0: 0, sweep: 2 * Math.PI, closed: true };
    case 'arc': {
      const c = pt(e.c);
      const p1 = pt(e.p1),
        p2 = pt(e.p2);
      const a0 = Math.atan2(p1[1] - c[1], p1[0] - c[0]);
      let sweep = wrap2Pi(Math.atan2(p2[1] - c[1], p2[0] - c[0]) - a0);
      if (sweep < 1e-9) sweep = 2 * Math.PI;
      return { kind: 'arc', id: e.id, c, r: e.r, a0, sweep, closed: false };
    }
    case 'spline': {
      if (e.pts.length < 2) return null;
      return { kind: 'spline', id: e.id, s: interpolateSpline(e.pts.map(pt)) };
    }
  }
}

export function curvePoint(c: Curve2, t: number): V2 {
  switch (c.kind) {
    case 'line':
      return [c.a[0] + (c.b[0] - c.a[0]) * t, c.a[1] + (c.b[1] - c.a[1]) * t];
    case 'arc': {
      const ang = c.a0 + t * c.sweep;
      return [c.c[0] + c.r * Math.cos(ang), c.c[1] + c.r * Math.sin(ang)];
    }
    case 'spline':
      return evalBSpline(c.s, t);
  }
}

/** dP/dt */
export function curveDeriv(c: Curve2, t: number): V2 {
  switch (c.kind) {
    case 'line':
      return [c.b[0] - c.a[0], c.b[1] - c.a[1]];
    case 'arc': {
      const ang = c.a0 + t * c.sweep;
      return [-c.r * c.sweep * Math.sin(ang), c.r * c.sweep * Math.cos(ang)];
    }
    case 'spline':
      return derivBSpline(c.s, t);
  }
}

export const isClosedCurve = (c: Curve2) => c.kind === 'arc' && c.closed;

export function curveLength(c: Curve2, t0 = 0, t1 = 1): number {
  switch (c.kind) {
    case 'line':
      return Math.hypot(c.b[0] - c.a[0], c.b[1] - c.a[1]) * Math.abs(t1 - t0);
    case 'arc':
      return Math.abs(c.r * c.sweep * (t1 - t0));
    case 'spline': {
      const n = 64;
      let L = 0;
      let prev = curvePoint(c, t0);
      for (let i = 1; i <= n; i++) {
        const q = curvePoint(c, t0 + ((t1 - t0) * i) / n);
        L += Math.hypot(q[0] - prev[0], q[1] - prev[1]);
        prev = q;
      }
      return L;
    }
  }
}

/** Polyline approximation between t0 and t1 (inclusive of both ends). */
export function sampleCurve(c: Curve2, t0 = 0, t1 = 1, chordTol = 0.01): V2[] {
  if (c.kind === 'line') return [curvePoint(c, t0), curvePoint(c, t1)];
  let n: number;
  if (c.kind === 'arc') {
    const ang = Math.abs(c.sweep * (t1 - t0));
    const maxStep = c.r > chordTol ? 2 * Math.acos(Math.max(-1, 1 - chordTol / c.r)) : Math.PI / 8;
    n = Math.max(2, Math.ceil(ang / Math.min(maxStep, Math.PI / 24)));
  } else {
    n = Math.max(8, Math.ceil(48 * Math.abs(t1 - t0)) * Math.max(1, c.s.poles.length - 1));
  }
  n = Math.min(n, 720);
  const out: V2[] = [];
  for (let i = 0; i <= n; i++) out.push(curvePoint(c, t0 + ((t1 - t0) * i) / n));
  return out;
}

/** Arc parameter (in [0,1], may slightly exceed for near-endpoint) for an angle. */
function arcParamForAngle(c: Extract<Curve2, { kind: 'arc' }>, ang: number, angTol: number): number | null {
  const d = wrap2Pi(ang - c.a0);
  if (c.closed) return d / (2 * Math.PI);
  if (d <= c.sweep + angTol) return Math.min(1, d / c.sweep);
  if (d >= 2 * Math.PI - angTol) return 0;
  return null;
}

export interface ClosestResult {
  t: number;
  p: V2;
  d: number;
}

export function closestPointOnCurve(c: Curve2, p: V2): ClosestResult {
  switch (c.kind) {
    case 'line': {
      const dx = c.b[0] - c.a[0],
        dy = c.b[1] - c.a[1];
      const l2 = dx * dx + dy * dy;
      let t = l2 < 1e-300 ? 0 : ((p[0] - c.a[0]) * dx + (p[1] - c.a[1]) * dy) / l2;
      t = Math.max(0, Math.min(1, t));
      const q = curvePoint(c, t);
      return { t, p: q, d: Math.hypot(q[0] - p[0], q[1] - p[1]) };
    }
    case 'arc': {
      const ang = Math.atan2(p[1] - c.c[1], p[0] - c.c[0]);
      let t = arcParamForAngle(c, ang, 0);
      if (t === null) {
        const s = curvePoint(c, 0),
          e = curvePoint(c, 1);
        t = Math.hypot(s[0] - p[0], s[1] - p[1]) < Math.hypot(e[0] - p[0], e[1] - p[1]) ? 0 : 1;
      }
      const q = curvePoint(c, t);
      return { t, p: q, d: Math.hypot(q[0] - p[0], q[1] - p[1]) };
    }
    case 'spline': {
      const n = 200;
      let best = 0,
        bd = Infinity;
      for (let i = 0; i <= n; i++) {
        const q = curvePoint(c, i / n);
        const d = (q[0] - p[0]) ** 2 + (q[1] - p[1]) ** 2;
        if (d < bd) {
          bd = d;
          best = i / n;
        }
      }
      let lo = Math.max(0, best - 1 / n),
        hi = Math.min(1, best + 1 / n);
      const f = (t: number) => {
        const q = curvePoint(c, t);
        return (q[0] - p[0]) ** 2 + (q[1] - p[1]) ** 2;
      };
      for (let k = 0; k < 40; k++) {
        const m1 = lo + (hi - lo) / 3,
          m2 = hi - (hi - lo) / 3;
        if (f(m1) < f(m2)) hi = m2;
        else lo = m1;
      }
      const t = (lo + hi) / 2;
      const q = curvePoint(c, t);
      return { t, p: q, d: Math.hypot(q[0] - p[0], q[1] - p[1]) };
    }
  }
}

/** Closest point on the *unbounded* carrier (infinite line / full circle). */
export function closestOnCarrier(c: Curve2, p: V2): { t: number; p: V2 } {
  if (c.kind === 'line') {
    const dx = c.b[0] - c.a[0],
      dy = c.b[1] - c.a[1];
    const l2 = dx * dx + dy * dy;
    const t = l2 < 1e-300 ? 0 : ((p[0] - c.a[0]) * dx + (p[1] - c.a[1]) * dy) / l2;
    return { t, p: curvePoint(c, t) };
  }
  if (c.kind === 'arc') {
    const ang = Math.atan2(p[1] - c.c[1], p[0] - c.c[0]);
    return { t: wrap2Pi(ang - c.a0) / c.sweep, p: [c.c[0] + c.r * Math.cos(ang), c.c[1] + c.r * Math.sin(ang)] };
  }
  const r = closestPointOnCurve(c, p);
  return { t: r.t, p: r.p };
}

export interface Hit {
  t1: number;
  t2: number;
  p: V2;
}

function lineLine(a1: V2, b1: V2, a2: V2, b2: V2, tol: number): Hit[] {
  const d1: V2 = [b1[0] - a1[0], b1[1] - a1[1]];
  const d2: V2 = [b2[0] - a2[0], b2[1] - a2[1]];
  const L1 = Math.hypot(d1[0], d1[1]),
    L2 = Math.hypot(d2[0], d2[1]);
  if (L1 < tol || L2 < tol) return [];
  const den = d1[0] * d2[1] - d1[1] * d2[0];
  const w: V2 = [a2[0] - a1[0], a2[1] - a1[1]];
  if (Math.abs(den) < 1e-12 * L1 * L2) return []; // parallel: endpoints handled separately
  const t1 = (w[0] * d2[1] - w[1] * d2[0]) / den;
  const t2 = (w[0] * d1[1] - w[1] * d1[0]) / den;
  const e1 = tol / L1,
    e2 = tol / L2;
  if (t1 < -e1 || t1 > 1 + e1 || t2 < -e2 || t2 > 1 + e2) return [];
  const c1 = Math.max(0, Math.min(1, t1)),
    c2 = Math.max(0, Math.min(1, t2));
  return [{ t1: c1, t2: c2, p: [a1[0] + d1[0] * c1, a1[1] + d1[1] * c1] }];
}

function lineArc(a: V2, b: V2, arc: Extract<Curve2, { kind: 'arc' }>, tol: number): Hit[] {
  const d: V2 = [b[0] - a[0], b[1] - a[1]];
  const L = Math.hypot(d[0], d[1]);
  if (L < tol) return [];
  const f: V2 = [a[0] - arc.c[0], a[1] - arc.c[1]];
  const A = d[0] * d[0] + d[1] * d[1];
  const B = 2 * (f[0] * d[0] + f[1] * d[1]);
  const C = f[0] * f[0] + f[1] * f[1] - arc.r * arc.r;
  let disc = B * B - 4 * A * C;
  // distance from centre to the carrier line
  const distC = Math.abs(d[0] * f[1] - d[1] * f[0]) / L;
  if (disc < 0) {
    if (Math.abs(distC - arc.r) < tol) disc = 0;
    else return [];
  }
  const sq = Math.sqrt(disc);
  const ts = disc === 0 || sq < 1e-12 ? [-B / (2 * A)] : [(-B - sq) / (2 * A), (-B + sq) / (2 * A)];
  const out: Hit[] = [];
  const e = tol / L;
  const angTol = tol / Math.max(arc.r, 1e-9);
  for (const t of ts) {
    if (t < -e || t > 1 + e) continue;
    const tc = Math.max(0, Math.min(1, t));
    const p: V2 = [a[0] + d[0] * tc, a[1] + d[1] * tc];
    const ta = arcParamForAngle(arc, Math.atan2(p[1] - arc.c[1], p[0] - arc.c[0]), angTol);
    if (ta === null) continue;
    out.push({ t1: tc, t2: ta, p });
  }
  return out;
}

function arcArc(A1: Extract<Curve2, { kind: 'arc' }>, A2: Extract<Curve2, { kind: 'arc' }>, tol: number): Hit[] {
  const dx = A2.c[0] - A1.c[0],
    dy = A2.c[1] - A1.c[1];
  const d = Math.hypot(dx, dy);
  if (d < tol) return []; // concentric
  if (d > A1.r + A2.r + tol || d < Math.abs(A1.r - A2.r) - tol) return [];
  const a = (A1.r * A1.r - A2.r * A2.r + d * d) / (2 * d);
  const h2 = A1.r * A1.r - a * a;
  const h = h2 > 0 ? Math.sqrt(h2) : 0;
  const ux = dx / d,
    uy = dy / d;
  const base: V2 = [A1.c[0] + a * ux, A1.c[1] + a * uy];
  const pts: V2[] = h < tol * 0.5 ? [base] : [
    [base[0] - h * uy, base[1] + h * ux],
    [base[0] + h * uy, base[1] - h * ux],
  ];
  const out: Hit[] = [];
  for (const p of pts) {
    const t1 = arcParamForAngle(A1, Math.atan2(p[1] - A1.c[1], p[0] - A1.c[0]), tol / A1.r);
    const t2 = arcParamForAngle(A2, Math.atan2(p[1] - A2.c[1], p[0] - A2.c[0]), tol / A2.r);
    if (t1 === null || t2 === null) continue;
    out.push({ t1, t2, p });
  }
  return out;
}

/** Newton refinement of C1(t1) = C2(t2). */
function refine(c1: Curve2, c2: Curve2, t1: number, t2: number): { t1: number; t2: number } {
  for (let k = 0; k < 20; k++) {
    const p1 = curvePoint(c1, t1),
      p2 = curvePoint(c2, t2);
    const rx = p1[0] - p2[0],
      ry = p1[1] - p2[1];
    if (Math.hypot(rx, ry) < 1e-12) break;
    const d1 = curveDeriv(c1, t1),
      d2 = curveDeriv(c2, t2);
    // [d1, -d2] [dt1, dt2]^T = -r
    const det = d1[0] * -d2[1] - -d2[0] * d1[1];
    if (Math.abs(det) < 1e-14) break;
    const dt1 = (-rx * -d2[1] - -d2[0] * -ry) / det;
    const dt2 = (d1[0] * -ry - -rx * d1[1]) / det;
    t1 = Math.max(0, Math.min(1, t1 + dt1));
    t2 = Math.max(0, Math.min(1, t2 + dt2));
  }
  return { t1, t2 };
}

function polyIntersect(c1: Curve2, c2: Curve2, tol: number): Hit[] {
  const N1 = c1.kind === 'spline' ? 64 * Math.max(1, c1.s.poles.length - 1) : c1.kind === 'arc' ? 128 : 1;
  const N2 = c2.kind === 'spline' ? 64 * Math.max(1, c2.s.poles.length - 1) : c2.kind === 'arc' ? 128 : 1;
  const s1: V2[] = [],
    s2: V2[] = [];
  for (let i = 0; i <= N1; i++) s1.push(curvePoint(c1, i / N1));
  for (let i = 0; i <= N2; i++) s2.push(curvePoint(c2, i / N2));
  const out: Hit[] = [];
  for (let i = 0; i < N1; i++) {
    for (let j = 0; j < N2; j++) {
      const h = lineLine(s1[i], s1[i + 1], s2[j], s2[j + 1], tol);
      for (const hit of h) {
        const r = refine(c1, c2, (i + hit.t1) / N1, (j + hit.t2) / N2);
        const p = curvePoint(c1, r.t1);
        const q = curvePoint(c2, r.t2);
        if (Math.hypot(p[0] - q[0], p[1] - q[1]) < tol * 10) out.push({ t1: r.t1, t2: r.t2, p });
      }
    }
  }
  return out;
}

/** Endpoints of open curves (t = 0 and t = 1). */
const curveEnds = (c: Curve2): number[] => (isClosedCurve(c) ? [] : [0, 1]);

/** All intersection points of two curves (including touching endpoints). */
export function intersectCurves(c1: Curve2, c2: Curve2, tol = PT_TOL): Hit[] {
  let hits: Hit[] = [];
  if (c1.kind === 'line' && c2.kind === 'line') hits = lineLine(c1.a, c1.b, c2.a, c2.b, tol);
  else if (c1.kind === 'line' && c2.kind === 'arc') hits = lineArc(c1.a, c1.b, c2, tol);
  else if (c1.kind === 'arc' && c2.kind === 'line') hits = lineArc(c2.a, c2.b, c1, tol).map((h) => ({ t1: h.t2, t2: h.t1, p: h.p }));
  else if (c1.kind === 'arc' && c2.kind === 'arc') hits = arcArc(c1, c2, tol);
  else hits = polyIntersect(c1, c2, tol);
  // endpoint touching (T-junctions, shared endpoints)
  for (const t of curveEnds(c1)) {
    const p = curvePoint(c1, t);
    const r = closestPointOnCurve(c2, p);
    if (r.d < tol) hits.push({ t1: t, t2: r.t, p });
  }
  for (const t of curveEnds(c2)) {
    const p = curvePoint(c2, t);
    const r = closestPointOnCurve(c1, p);
    if (r.d < tol) hits.push({ t1: r.t, t2: t, p: r.p });
  }
  // dedupe
  const out: Hit[] = [];
  for (const h of hits) {
    if (!out.some((o) => Math.hypot(o.p[0] - h.p[0], o.p[1] - h.p[1]) < tol * 2)) out.push(h);
  }
  return out;
}

/** Point at a given arc length from parameter t0 towards t1. */
export function pointAlong(c: Curve2, t0: number, t1: number, s: number): V2 {
  const total = curveLength(c, Math.min(t0, t1), Math.max(t0, t1));
  if (total < 1e-12) return curvePoint(c, t1);
  if (c.kind === 'spline') {
    // march along samples
    const n = 200;
    let acc = 0;
    let prev = curvePoint(c, t0);
    for (let i = 1; i <= n; i++) {
      const t = t0 + ((t1 - t0) * i) / n;
      const q = curvePoint(c, t);
      const seg = Math.hypot(q[0] - prev[0], q[1] - prev[1]);
      if (acc + seg >= s) {
        const f = seg > 0 ? (s - acc) / seg : 0;
        return [prev[0] + (q[0] - prev[0]) * f, prev[1] + (q[1] - prev[1]) * f];
      }
      acc += seg;
      prev = q;
    }
    return prev;
  }
  const f = Math.min(1, s / total);
  return curvePoint(c, t0 + (t1 - t0) * f);
}

/** Bounding box of a set of curves. */
export function curvesBounds(curves: Curve2[]): { min: V2; max: V2 } | null {
  let minx = Infinity,
    miny = Infinity,
    maxx = -Infinity,
    maxy = -Infinity;
  for (const c of curves) {
    for (const p of sampleCurve(c, 0, 1, 0.5)) {
      minx = Math.min(minx, p[0]);
      miny = Math.min(miny, p[1]);
      maxx = Math.max(maxx, p[0]);
      maxy = Math.max(maxy, p[1]);
    }
  }
  return Number.isFinite(minx) ? { min: [minx, miny], max: [maxx, maxy] } : null;
}
