import { cross3, dot3, norm3, sub3, worldToFrame, type Frame, type V2, type V3 } from '../core/math';

// Shared description of B-rep edge geometry (sent from the kernel with every
// body mesh) and its projection onto a sketch plane. Used both when the user
// projects geometry and when the kernel re-evaluates projections on regen.

export type EdgeCurveInfo =
  | { type: 'line'; a: V3; b: V3 }
  /** Circle arc running counter-clockwise about n from a to b. */
  | { type: 'circle'; c: V3; n: V3; r: number; a: V3; b: V3; closed: boolean }
  | { type: 'other'; pts: V3[] };

export type ProjectedCurve =
  | { type: 'point'; p: V2 }
  | { type: 'line'; a: V2; b: V2 }
  | { type: 'circle'; c: V2; r: number }
  | { type: 'arc'; c: V2; r: number; p1: V2; p2: V2 }
  | { type: 'spline'; pts: V2[] };

function circlePoints(info: Extract<EdgeCurveInfo, { type: 'circle' }>, n: number): V3[] {
  const u = norm3(sub3(info.a, info.c));
  const v = norm3(cross3(info.n, u));
  let sweep: number;
  if (info.closed) sweep = 2 * Math.PI;
  else {
    const bb = sub3(info.b, info.c);
    sweep = Math.atan2(dot3(bb, v), dot3(bb, u));
    if (sweep <= 1e-9) sweep += 2 * Math.PI;
  }
  const out: V3[] = [];
  for (let i = 0; i <= n; i++) {
    const t = (sweep * i) / n;
    const c = Math.cos(t) * info.r,
      s = Math.sin(t) * info.r;
    out.push([info.c[0] + u[0] * c + v[0] * s, info.c[1] + u[1] * c + v[1] * s, info.c[2] + u[2] * c + v[2] * s]);
  }
  return out;
}

function subsample<T>(pts: T[], max: number): T[] {
  if (pts.length <= max) return pts;
  const out: T[] = [];
  for (let i = 0; i < max; i++) out.push(pts[Math.round((i * (pts.length - 1)) / (max - 1))]);
  return out;
}

const dedupe2 = (pts: V2[], tol = 1e-6) => {
  const out: V2[] = [];
  for (const p of pts) if (!out.length || Math.hypot(p[0] - out[out.length - 1][0], p[1] - out[out.length - 1][1]) > tol) out.push(p);
  return out;
};

export function projectEdge(info: EdgeCurveInfo, f: Frame): ProjectedCurve | null {
  if (info.type === 'line') {
    const a = worldToFrame(f, info.a),
      b = worldToFrame(f, info.b);
    if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 1e-6) return { type: 'point', p: a };
    return { type: 'line', a, b };
  }
  if (info.type === 'circle') {
    const d = dot3(norm3(info.n), f.n);
    if (Math.abs(d) > 1 - 1e-7) {
      const c = worldToFrame(f, info.c);
      if (info.closed) return { type: 'circle', c, r: info.r };
      const a = worldToFrame(f, info.a),
        b = worldToFrame(f, info.b);
      return d > 0 ? { type: 'arc', c, r: info.r, p1: a, p2: b } : { type: 'arc', c, r: info.r, p1: b, p2: a };
    }
    if (Math.abs(d) < 1e-7) {
      // seen edge-on: projects to a line segment
      const pts = circlePoints(info, 64).map((p) => worldToFrame(f, p));
      let best: [V2, V2] = [pts[0], pts[0]],
        bd = -1;
      for (const p of pts)
        for (const q of pts) {
          const dd = Math.hypot(p[0] - q[0], p[1] - q[1]);
          if (dd > bd) {
            bd = dd;
            best = [p, q];
          }
        }
      return bd > 1e-6 ? { type: 'line', a: best[0], b: best[1] } : null;
    }
    const pts = dedupe2(circlePoints(info, info.closed ? 16 : 10).map((p) => worldToFrame(f, p)));
    return pts.length >= 2 ? { type: 'spline', pts: subsample(pts, 17) } : null;
  }
  const pts = dedupe2(info.pts.map((p) => worldToFrame(f, p)));
  return pts.length >= 2 ? { type: 'spline', pts: subsample(pts, 12) } : null;
}
