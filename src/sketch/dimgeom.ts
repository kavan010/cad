import { add2, cross2, dot2, len2, mid2, norm2, perp2, scale2, sub2, type V2 } from '../core/math';
import { measureDimension, sketchAccess } from './solver';
import type { SketchData, SkConstraint } from './types';

// Annotation geometry of a dimension in sketch coordinates.

export interface DimGeom {
  lines: [V2, V2][];
  arrows: { tip: V2; dir: V2 }[];
  arc?: { c: V2; r: number; a0: number; sweep: number };
  label: V2;
  value: number;
  /** Anchor used to store the label offset. */
  anchor: V2;
  /** Local frame for the label offset (u, n). */
  frame: [V2, V2];
}

const P = (sk: SketchData, id: string): V2 => {
  const e = sk.entities[id] as { x: number; y: number } | undefined;
  return e ? [e.x, e.y] : [0, 0];
};
const lineEnds = (sk: SketchData, id: string): [V2, V2] => {
  const l = sk.entities[id] as { p1: string; p2: string };
  return [P(sk, l.p1), P(sk, l.p2)];
};

function projectOnLine(p: V2, a: V2, b: V2): V2 {
  const d = sub2(b, a);
  const l2 = dot2(d, d);
  if (l2 < 1e-300) return a;
  const t = dot2(sub2(p, a), d) / l2;
  return add2(a, scale2(d, t));
}

/** Measured points for linear dimensions: [A, B] and the measurement frame. */
function linearPoints(sk: SketchData, c: SkConstraint): { A: V2; B: V2; mode: 'aligned' | 'h' | 'v' } | null {
  switch (c.type) {
    case 'distance':
      return { A: P(sk, c.refs[0]), B: P(sk, c.refs[1]), mode: 'aligned' };
    case 'hdistance':
      return { A: P(sk, c.refs[0]), B: P(sk, c.refs[1]), mode: 'h' };
    case 'vdistance':
      return { A: P(sk, c.refs[0]), B: P(sk, c.refs[1]), mode: 'v' };
    case 'pointLine': {
      const p = P(sk, c.refs[0]);
      const [a, b] = lineEnds(sk, c.refs[1]);
      return { A: projectOnLine(p, a, b), B: p, mode: 'aligned' };
    }
    case 'lineLine': {
      const [a2, b2] = lineEnds(sk, c.refs[1]);
      const m = mid2(a2, b2);
      const [a, b] = lineEnds(sk, c.refs[0]);
      return { A: projectOnLine(m, a, b), B: m, mode: 'aligned' };
    }
    case 'offset': {
      const src = sk.entities[c.refs[0]],
        off = sk.entities[c.refs[1]];
      if (src?.type === 'line' && off?.type === 'line') {
        const [a, b] = lineEnds(sk, src.id);
        const [oa, ob] = lineEnds(sk, off.id);
        const m = mid2(oa, ob);
        return { A: projectOnLine(m, a, b), B: m, mode: 'aligned' };
      }
      if ((src?.type === 'circle' || src?.type === 'arc') && (off?.type === 'circle' || off?.type === 'arc')) {
        const cc = P(sk, (src as { c: string }).c);
        const d: V2 = [Math.SQRT1_2, Math.SQRT1_2];
        return { A: add2(cc, scale2(d, src.r)), B: add2(cc, scale2(d, off.r)), mode: 'aligned' };
      }
      return null;
    }
  }
  return null;
}

export function dimensionGeometry(sk: SketchData, c: SkConstraint, wpp: number): DimGeom | null {
  if (!c.refs.every((r) => sk.entities[r])) return null;
  const value = measureDimension(sketchAccess(sk), c);
  const gap = 4 * wpp,
    over = 6 * wpp;
  const lin = linearPoints(sk, c);
  if (lin) {
    const { A, B, mode } = lin;
    let u: V2, n: V2;
    if (mode === 'h') {
      u = [1, 0];
      n = [0, 1];
    } else if (mode === 'v') {
      u = [0, 1];
      n = [-1, 0];
    } else {
      const d = sub2(B, A);
      u = len2(d) > 1e-12 ? norm2(d) : [1, 0];
      n = perp2(u);
    }
    const anchor = mid2(A, B);
    const lab = c.label ?? [0, 28 * wpp];
    const label = add2(anchor, add2(scale2(u, lab[0]), scale2(n, lab[1])));
    // dimension line positions
    const off = dot2(sub2(label, anchor), n);
    const pa = dot2(sub2(A, anchor), u),
      pb = dot2(sub2(B, anchor), u);
    const Ad = add2(anchor, add2(scale2(u, pa), scale2(n, off)));
    const Bd = add2(anchor, add2(scale2(u, pb), scale2(n, off)));
    const sg = off >= 0 ? 1 : -1;
    const lines: [V2, V2][] = [];
    const ext = (P0: V2, Pd: V2) => {
      const dd = dot2(sub2(Pd, P0), n);
      if (Math.abs(dd) > gap) lines.push([add2(P0, scale2(n, sg * gap)), add2(Pd, scale2(n, sg * over))]);
    };
    ext(A, Ad);
    ext(B, Bd);
    const along = dot2(sub2(label, anchor), u);
    const lo = Math.min(pa, pb),
      hi = Math.max(pa, pb);
    const s0 = Math.min(lo, along - 6 * wpp),
      s1 = Math.max(hi, along + 6 * wpp);
    const base = add2(anchor, scale2(n, off));
    lines.push([add2(base, scale2(u, s0)), add2(base, scale2(u, s1))]);
    const inward = hi - lo > 26 * wpp;
    const dirA = scale2(u, pa < pb ? (inward ? -1 : 1) : inward ? 1 : -1);
    const dirB = scale2(u, pb > pa ? (inward ? 1 : -1) : inward ? -1 : 1);
    return { lines, arrows: [{ tip: Ad, dir: dirA }, { tip: Bd, dir: dirB }], label, value, anchor, frame: [u, n] };
  }
  if (c.type === 'radius' || c.type === 'diameter') {
    const e = sk.entities[c.refs[0]] as { c: string; r: number };
    const C = P(sk, e.c);
    const r = e.r;
    const lab = c.label ?? [r * 0.7 + 18 * wpp, r * 0.7 + 18 * wpp];
    const label = add2(C, lab);
    let d = sub2(label, C);
    d = len2(d) > 1e-12 ? norm2(d) : [Math.SQRT1_2, Math.SQRT1_2];
    const S1 = add2(C, scale2(d, r));
    const lines: [V2, V2][] = [];
    const arrows: DimGeom['arrows'] = [];
    const dl = len2(sub2(label, C));
    if (c.type === 'radius') {
      lines.push([C, dl > r ? label : S1]);
      arrows.push({ tip: S1, dir: dl > r ? scale2(d, -1) : d });
    } else {
      const S2 = sub2(C, scale2(d, r));
      lines.push([S2, dl > r ? label : S1]);
      arrows.push({ tip: S1, dir: dl > r ? scale2(d, -1) : d }, { tip: S2, dir: scale2(d, -1) });
    }
    return { lines, arrows, label, value, anchor: C, frame: [[1, 0], [0, 1]] };
  }
  if (c.type === 'angle') {
    const [a1, b1] = lineEnds(sk, c.refs[0]);
    const [a2, b2] = lineEnds(sk, c.refs[1]);
    const u = norm2(scale2(sub2(b1, a1), c.s1 ?? 1));
    const w = norm2(scale2(sub2(b2, a2), c.s2 ?? 1));
    // vertex: intersection of carriers
    const den = cross2(sub2(b1, a1), sub2(b2, a2));
    let V: V2;
    if (Math.abs(den) < 1e-12) V = mid2(mid2(a1, b1), mid2(a2, b2));
    else {
      const t = cross2(sub2(a2, a1), sub2(b2, a2)) / den;
      V = add2(a1, scale2(sub2(b1, a1), t));
    }
    const lab = c.label ?? scale2(norm2(add2(u, w)), 40 * wpp);
    const label = add2(V, lab);
    const R = Math.max(len2(lab), 10 * wpp);
    const a0 = Math.atan2(u[1], u[0]);
    let sweep = Math.atan2(cross2(u, w), dot2(u, w));
    if ((c.sign ?? 1) < 0 && sweep > 0) sweep -= 2 * Math.PI;
    if ((c.sign ?? 1) > 0 && sweep < 0) sweep += 2 * Math.PI;
    const e0: V2 = add2(V, scale2(u, R)),
      e1: V2 = add2(V, scale2(w, R));
    const tdir = (ang: number, s: number): V2 => [-Math.sin(ang) * s, Math.cos(ang) * s];
    const lines: [V2, V2][] = [];
    // extension lines from segments to the arc when needed
    const extTo = (a: V2, b: V2, dir: V2, P0: V2) => {
      const ta = dot2(sub2(a, V), dir),
        tb = dot2(sub2(b, V), dir);
      const far = Math.max(ta, tb);
      if (far < R - gap) lines.push([add2(V, scale2(dir, far + gap)), add2(P0, scale2(dir, over))]);
    };
    extTo(a1, b1, u, e0);
    extTo(a2, b2, w, e1);
    const sgn = Math.sign(sweep) || 1;
    return {
      lines,
      arrows: [
        { tip: e0, dir: tdir(a0, -sgn) },
        { tip: e1, dir: tdir(a0 + sweep, sgn) },
      ],
      arc: { c: V, r: R, a0, sweep },
      label,
      value,
      anchor: V,
      frame: [[1, 0], [0, 1]],
    };
  }
  return null;
}

/** Convert a desired label position into the stored local offset. */
export function labelOffsetFor(g: DimGeom, pos: V2): V2 {
  const d = sub2(pos, g.anchor);
  return [dot2(d, g.frame[0]), dot2(d, g.frame[1])];
}
