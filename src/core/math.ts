// Small, allocation-light vector helpers shared by the sketch solver, the
// kernel worker and the viewport. Tuples keep data JSON-serialisable.

export type V2 = [number, number];
export type V3 = [number, number, number];

export const EPS = 1e-9;

// ---------- 2D ----------
export const v2 = (x = 0, y = 0): V2 => [x, y];
export const add2 = (a: V2, b: V2): V2 => [a[0] + b[0], a[1] + b[1]];
export const sub2 = (a: V2, b: V2): V2 => [a[0] - b[0], a[1] - b[1]];
export const scale2 = (a: V2, s: number): V2 => [a[0] * s, a[1] * s];
export const dot2 = (a: V2, b: V2) => a[0] * b[0] + a[1] * b[1];
export const cross2 = (a: V2, b: V2) => a[0] * b[1] - a[1] * b[0];
export const len2 = (a: V2) => Math.hypot(a[0], a[1]);
export const dist2 = (a: V2, b: V2) => Math.hypot(a[0] - b[0], a[1] - b[1]);
export const lerp2 = (a: V2, b: V2, t: number): V2 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
export const mid2 = (a: V2, b: V2): V2 => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
export const perp2 = (a: V2): V2 => [-a[1], a[0]];
export const norm2 = (a: V2): V2 => {
  const l = Math.hypot(a[0], a[1]);
  return l < 1e-300 ? [0, 0] : [a[0] / l, a[1] / l];
};
export const rot2 = (a: V2, ang: number): V2 => {
  const c = Math.cos(ang), s = Math.sin(ang);
  return [a[0] * c - a[1] * s, a[0] * s + a[1] * c];
};
export const rotAbout2 = (p: V2, c: V2, ang: number): V2 => add2(c, rot2(sub2(p, c), ang));
export const angle2 = (a: V2) => Math.atan2(a[1], a[0]);
export const eq2 = (a: V2, b: V2, tol = 1e-9) => Math.abs(a[0] - b[0]) <= tol && Math.abs(a[1] - b[1]) <= tol;

/** Reflect point p across the infinite line through a,b. */
export const reflect2 = (p: V2, a: V2, b: V2): V2 => {
  const d = norm2(sub2(b, a));
  const ap = sub2(p, a);
  const proj = add2(a, scale2(d, dot2(ap, d)));
  return sub2(scale2(proj, 2), p);
};

/** Signed distance of p from the infinite line a->b (positive on the left). */
export const signedDistToLine2 = (p: V2, a: V2, b: V2) => {
  const d = sub2(b, a);
  const l = len2(d);
  if (l < 1e-300) return dist2(p, a);
  return cross2(d, sub2(p, a)) / l;
};

/** Closest point parameter t on segment a-b (clamped to [0,1] if clamp). */
export const projectToSegment2 = (p: V2, a: V2, b: V2, clamp = true) => {
  const d = sub2(b, a);
  const l2 = dot2(d, d);
  let t = l2 < 1e-300 ? 0 : dot2(sub2(p, a), d) / l2;
  if (clamp) t = Math.max(0, Math.min(1, t));
  return t;
};

export const distToSegment2 = (p: V2, a: V2, b: V2) => dist2(p, lerp2(a, b, projectToSegment2(p, a, b)));

/** Normalise an angle to (-PI, PI]. */
export const wrapPi = (a: number) => {
  a = a % (2 * Math.PI);
  if (a <= -Math.PI) a += 2 * Math.PI;
  else if (a > Math.PI) a -= 2 * Math.PI;
  return a;
};
/** Normalise an angle to [0, 2PI). */
export const wrap2Pi = (a: number) => {
  a = a % (2 * Math.PI);
  if (a < 0) a += 2 * Math.PI;
  return a;
};

/** Polygon signed area (CCW positive). */
export const polygonArea2 = (pts: V2[]) => {
  let a = 0;
  for (let i = 0, n = pts.length; i < n; i++) {
    const p = pts[i], q = pts[(i + 1) % n];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a / 2;
};

export const pointInPolygon2 = (p: V2, poly: V2[]) => {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0], yi = poly[i][1], xj = poly[j][0], yj = poly[j][1];
    if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
};

// ---------- 3D ----------
export const add3 = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const sub3 = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const scale3 = (a: V3, s: number): V3 => [a[0] * s, a[1] * s, a[2] * s];
export const dot3 = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross3 = (a: V3, b: V3): V3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
export const len3 = (a: V3) => Math.hypot(a[0], a[1], a[2]);
export const dist3 = (a: V3, b: V3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
export const norm3 = (a: V3): V3 => {
  const l = Math.hypot(a[0], a[1], a[2]);
  return l < 1e-300 ? [0, 0, 0] : [a[0] / l, a[1] / l, a[2] / l];
};
export const lerp3 = (a: V3, b: V3, t: number): V3 => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
  a[2] + (b[2] - a[2]) * t,
];

/** A right-handed planar frame: origin, x axis, y axis, normal (= x cross y). */
export interface Frame {
  o: V3;
  x: V3;
  y: V3;
  n: V3;
}

export const frameToWorld = (f: Frame, p: V2, z = 0): V3 => [
  f.o[0] + f.x[0] * p[0] + f.y[0] * p[1] + f.n[0] * z,
  f.o[1] + f.x[1] * p[0] + f.y[1] * p[1] + f.n[1] * z,
  f.o[2] + f.x[2] * p[0] + f.y[2] * p[1] + f.n[2] * z,
];

export const worldToFrame = (f: Frame, p: V3): V2 => {
  const d = sub3(p, f.o);
  return [dot3(d, f.x), dot3(d, f.y)];
};

export const frameDirToWorld = (f: Frame, d: V2): V3 => [
  f.x[0] * d[0] + f.y[0] * d[1],
  f.x[1] * d[0] + f.y[1] * d[1],
  f.x[2] * d[0] + f.y[2] * d[1],
];

/**
 * Build a sketch frame on a plane with the given normal. The x axis is chosen
 * deterministically so sketches on parallel faces read the same way:
 * vertical planes keep world Z as "up", horizontal planes keep world X as "right".
 */
export const frameFromNormal = (o: V3, nIn: V3): Frame => {
  const n = norm3(nIn);
  let x: V3;
  if (Math.abs(n[2]) > 0.999999) {
    x = [1, 0, 0];
  } else {
    x = norm3(cross3([0, 0, 1], n));
  }
  const y = norm3(cross3(n, x));
  return { o, x, y, n };
};

/** Sketch frame on a plane through o with normal n; origin = projection of the world origin. */
export const frameOnPlane = (o: V3, nIn: V3): Frame => {
  const n = norm3(nIn);
  const d = dot3(o, n);
  return frameFromNormal(scale3(n, d), n);
};

export const ORIGIN_FRAMES: Record<'XY' | 'XZ' | 'YZ', Frame> = {
  XY: { o: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0], n: [0, 0, 1] },
  XZ: { o: [0, 0, 0], x: [1, 0, 0], y: [0, 0, 1], n: [0, -1, 0] },
  YZ: { o: [0, 0, 0], x: [0, 1, 0], y: [0, 0, 1], n: [1, 0, 0] },
};

export const offsetFrame = (f: Frame, d: number): Frame => ({ ...f, o: add3(f.o, scale3(f.n, d)) });

export const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
export const DEG = Math.PI / 180;
