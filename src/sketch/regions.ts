import earcut from 'earcut';
import { pointInPolygon2, polygonArea2, type V2 } from '../core/math';
import {
  curveDeriv,
  curveLength,
  curvePoint,
  intersectCurves,
  isClosedCurve,
  pointAlong,
  sampleCurve,
  PT_TOL,
  type Curve2,
} from './geom';

// ---------------------------------------------------------------------------
// Profile detection: planar arrangement of sketch curves.
// Every bounded face of the arrangement is a selectable region (profile).
// ---------------------------------------------------------------------------

export interface LoopPiece {
  curve: string;
  t0: number;
  t1: number;
}

export interface Loop {
  pieces: LoopPiece[];
  poly: V2[];
  area: number;
}

export interface Region {
  index: number;
  outer: Loop;
  holes: Loop[];
  area: number;
  /** Interior sample point (used for persistent matching). */
  pt: V2;
  /** Sorted unique curve ids on the outer boundary / holes. */
  curves: string[];
  holeCurves: string[];
  /** Triangulation for display: flat xy coordinates + indices. */
  triVerts: number[];
  triIndices: number[];
}

interface HalfEdge {
  id: number;
  curve: Curve2;
  t0: number; // start param (this half-edge's direction)
  t1: number;
  from: number;
  to: number;
  twin: number;
  angle: number;
  face: number;
}

interface NodeRec {
  p: V2;
  out: number[];
}

export interface Arrangement {
  regions: Region[];
  nodes: NodeRec[];
  halfEdges: HalfEdge[];
  curves: Map<string, Curve2>;
}

const samplesOf = (h: { curve: Curve2; t0: number; t1: number }) => sampleCurve(h.curve, h.t0, h.t1, 0.02);

function cyclePolygon(hes: HalfEdge[], cycle: number[]): V2[] {
  const poly: V2[] = [];
  for (const hid of cycle) {
    const s = samplesOf(hes[hid]);
    for (let i = 0; i < s.length - 1; i++) poly.push(s[i]);
  }
  return poly;
}

/** Exact signed area contribution  1/2 * integral(x dy - y dx)  of a curve piece. */
export function pieceArea(c: Curve2, t0: number, t1: number): number {
  if (c.kind === 'line') {
    const p = curvePoint(c, t0),
      q = curvePoint(c, t1);
    return (p[0] * q[1] - q[0] * p[1]) / 2;
  }
  if (c.kind === 'arc') {
    const th0 = c.a0 + t0 * c.sweep,
      th1 = c.a0 + t1 * c.sweep;
    const r = c.r,
      cx = c.c[0],
      cy = c.c[1];
    return (r * cx * (Math.sin(th1) - Math.sin(th0)) - r * cy * (Math.cos(th1) - Math.cos(th0)) + r * r * (th1 - th0)) / 2;
  }
  // spline: composite Gauss-Legendre (5 points) over 32 sub-intervals
  const gx = [-0.9061798459386640, -0.5384693101056831, 0, 0.5384693101056831, 0.9061798459386640];
  const gw = [0.2369268850561891, 0.4786286704993665, 0.5688888888888889, 0.4786286704993665, 0.2369268850561891];
  const n = 32;
  let sum = 0;
  for (let k = 0; k < n; k++) {
    const a = t0 + ((t1 - t0) * k) / n,
      b = t0 + ((t1 - t0) * (k + 1)) / n;
    const h = (b - a) / 2,
      m = (a + b) / 2;
    for (let g = 0; g < 5; g++) {
      const t = m + h * gx[g];
      const p = curvePoint(c, t),
        d = curveDeriv(c, t);
      sum += gw[g] * h * (p[0] * d[1] - p[1] * d[0]);
    }
  }
  return sum / 2;
}

function splitBridges(cycle: number[], hes: HalfEdge[], bridges: number[]): number[][] {
  for (let i = 0; i < cycle.length; i++) {
    const tw = hes[cycle[i]].twin;
    const j = cycle.indexOf(tw, i + 1);
    if (j > i) {
      bridges.push(cycle[i], tw);
      const inner = cycle.slice(i + 1, j);
      const outer = cycle.slice(0, i).concat(cycle.slice(j + 1));
      return [...(outer.length ? splitBridges(outer, hes, bridges) : []), ...(inner.length ? splitBridges(inner, hes, bridges) : [])];
    }
  }
  return [cycle];
}

function mergePieces(hes: HalfEdge[], cycle: number[]): LoopPiece[] {
  const out: LoopPiece[] = [];
  for (const hid of cycle) {
    const h = hes[hid];
    const last = out[out.length - 1];
    if (last && last.curve === h.curve.id && Math.abs(last.t1 - h.t0) < 1e-9 && Math.sign(last.t1 - last.t0) === Math.sign(h.t1 - h.t0)) {
      last.t1 = h.t1;
    } else out.push({ curve: h.curve.id, t0: h.t0, t1: h.t1 });
  }
  // wrap-around merge
  if (out.length > 1) {
    const a = out[out.length - 1],
      b = out[0];
    if (a.curve === b.curve && Math.abs(a.t1 - b.t0) < 1e-9 && Math.sign(a.t1 - a.t0) === Math.sign(b.t1 - b.t0)) {
      b.t0 = a.t0;
      out.pop();
    }
  }
  // closed curve fully traversed in pieces with param wrap (e.g. circle split at 2 points)
  if (out.length > 1) {
    const a = out[out.length - 1],
      b = out[0];
    if (a.curve === b.curve && Math.abs(Math.abs(a.t1 - b.t0) - 1) < 1e-9) {
      // pieces like (0.5 -> 1) followed by (0 -> 0.5) on a closed curve
      const span = a.t1 - a.t0 + (b.t1 - b.t0);
      b.t0 = a.t0;
      b.t1 = a.t0 + span;
      out.pop();
    }
  }
  return out;
}

function triangulate(outer: V2[], holes: V2[][]): { verts: number[]; idx: number[] } {
  const verts: number[] = [];
  const holeIdx: number[] = [];
  for (const p of outer) verts.push(p[0], p[1]);
  for (const h of holes) {
    holeIdx.push(verts.length / 2);
    for (const p of h) verts.push(p[0], p[1]);
  }
  const idx = earcut(verts, holeIdx.length ? holeIdx : undefined, 2);
  return { verts, idx };
}

function interiorPoint(verts: number[], idx: number[], fallback: V2): V2 {
  let best = -1,
    bestA = 0;
  for (let i = 0; i < idx.length; i += 3) {
    const a = idx[i] * 2,
      b = idx[i + 1] * 2,
      c = idx[i + 2] * 2;
    const A = Math.abs((verts[b] - verts[a]) * (verts[c + 1] - verts[a + 1]) - (verts[c] - verts[a]) * (verts[b + 1] - verts[a + 1])) / 2;
    if (A > bestA) {
      bestA = A;
      best = i;
    }
  }
  if (best < 0) return fallback;
  const a = idx[best] * 2,
    b = idx[best + 1] * 2,
    c = idx[best + 2] * 2;
  return [(verts[a] + verts[b] + verts[c]) / 3, (verts[a + 1] + verts[b + 1] + verts[c + 1]) / 3];
}

function makeLoop(hes: HalfEdge[], cycle: number[]): Loop {
  const poly = cyclePolygon(hes, cycle);
  let area = 0;
  for (const hid of cycle) area += pieceArea(hes[hid].curve, hes[hid].t0, hes[hid].t1);
  if (!Number.isFinite(area)) area = polygonArea2(poly);
  return { pieces: mergePieces(hes, cycle), poly, area };
}

function leftProbe(h: HalfEdge, eps: number): V2 {
  const tm = (h.t0 + h.t1) / 2;
  const p = curvePoint(h.curve, tm);
  const q = curvePoint(h.curve, tm + (h.t1 - h.t0) * 1e-4);
  const dx = q[0] - p[0],
    dy = q[1] - p[1];
  const l = Math.hypot(dx, dy) || 1;
  return [p[0] - (dy / l) * eps, p[1] + (dx / l) * eps];
}

/** Build the planar arrangement and its bounded regions. */
export function buildArrangement(curvesIn: Curve2[], tol = PT_TOL): Arrangement {
  const curves = curvesIn.filter((c) => curveLength(c) > tol * 10);
  const curveMap = new Map(curves.map((c) => [c.id, c] as const));
  // 1. split parameters
  const params: number[][] = curves.map((c) => (isClosedCurve(c) ? [] : [0, 1]));
  for (let i = 0; i < curves.length; i++) {
    for (let j = i + 1; j < curves.length; j++) {
      for (const h of intersectCurves(curves[i], curves[j], tol)) {
        params[i].push(h.t1);
        params[j].push(h.t2);
      }
    }
  }
  // 2. pieces
  interface RawPiece {
    curve: Curve2;
    t0: number;
    t1: number;
  }
  const pieces: RawPiece[] = [];
  curves.forEach((c, i) => {
    let ps = [...params[i]].sort((a, b) => a - b);
    // dedupe by position
    const dedup: number[] = [];
    for (const t of ps) {
      if (!dedup.length) {
        dedup.push(t);
        continue;
      }
      const a = curvePoint(c, dedup[dedup.length - 1]),
        b = curvePoint(c, t);
      if (Math.hypot(a[0] - b[0], a[1] - b[1]) > tol * 2) dedup.push(t);
    }
    ps = dedup;
    if (isClosedCurve(c)) {
      if (ps.length > 1) {
        const a = curvePoint(c, ps[0]),
          b = curvePoint(c, ps[ps.length - 1]);
        if (Math.hypot(a[0] - b[0], a[1] - b[1]) < tol * 2) ps.pop();
      }
      if (!ps.length) ps = [0];
      for (let k = 0; k < ps.length; k++) {
        const t0 = ps[k];
        const t1 = k + 1 < ps.length ? ps[k + 1] : ps[0] + 1;
        pieces.push({ curve: c, t0, t1 });
      }
    } else {
      for (let k = 0; k + 1 < ps.length; k++) pieces.push({ curve: c, t0: ps[k], t1: ps[k + 1] });
    }
  });
  // 3. nodes (spatial hash)
  const nodes: NodeRec[] = [];
  const cell = tol * 8;
  const grid = new Map<string, number[]>();
  const key = (x: number, y: number) => `${Math.floor(x / cell)},${Math.floor(y / cell)}`;
  const nodeAt = (p: V2): number => {
    const cx = Math.floor(p[0] / cell),
      cy = Math.floor(p[1] / cell);
    for (let dx = -1; dx <= 1; dx++)
      for (let dy = -1; dy <= 1; dy++) {
        const arr = grid.get(`${cx + dx},${cy + dy}`);
        if (!arr) continue;
        for (const n of arr) if (Math.hypot(nodes[n].p[0] - p[0], nodes[n].p[1] - p[1]) <= tol * 2) return n;
      }
    const id = nodes.length;
    nodes.push({ p, out: [] });
    const k = key(p[0], p[1]);
    const arr = grid.get(k);
    if (arr) arr.push(id);
    else grid.set(k, [id]);
    return id;
  };
  interface GPiece extends RawPiece {
    a: number;
    b: number;
    len: number;
    alive: boolean;
  }
  const gp: GPiece[] = [];
  const seen = new Set<string>();
  for (const p of pieces) {
    const len = curveLength(p.curve, Math.min(p.t0, p.t1), Math.max(p.t0, p.t1));
    if (len < tol * 4) continue;
    const a = nodeAt(curvePoint(p.curve, p.t0));
    const b = nodeAt(curvePoint(p.curve, p.t1));
    const m = curvePoint(p.curve, (p.t0 + p.t1) / 2);
    const k = `${Math.min(a, b)}:${Math.max(a, b)}:${Math.round(m[0] / (tol * 50))}:${Math.round(m[1] / (tol * 50))}`;
    if (seen.has(k)) continue; // overlapping duplicate geometry
    seen.add(k);
    gp.push({ ...p, a, b, len, alive: true });
  }
  // 4. prune dangling edges
  const degree = new Array(nodes.length).fill(0);
  for (const p of gp) {
    degree[p.a]++;
    degree[p.b]++;
  }
  let changed = true;
  while (changed) {
    changed = false;
    for (const p of gp) {
      if (!p.alive || p.a === p.b) continue;
      if (degree[p.a] <= 1 || degree[p.b] <= 1) {
        p.alive = false;
        degree[p.a]--;
        degree[p.b]--;
        changed = true;
      }
    }
  }
  const live = gp.filter((p) => p.alive);
  // 5. half-edges
  const minLenAt = new Array(nodes.length).fill(Infinity);
  for (const p of live) {
    minLenAt[p.a] = Math.min(minLenAt[p.a], p.len);
    minLenAt[p.b] = Math.min(minLenAt[p.b], p.len);
  }
  const hes: HalfEdge[] = [];
  for (const p of live) {
    const i = hes.length;
    hes.push({ id: i, curve: p.curve, t0: p.t0, t1: p.t1, from: p.a, to: p.b, twin: i + 1, angle: 0, face: -1 });
    hes.push({ id: i + 1, curve: p.curve, t0: p.t1, t1: p.t0, from: p.b, to: p.a, twin: i, angle: 0, face: -1 });
  }
  for (const h of hes) {
    const s = 0.2 * minLenAt[h.from];
    const q = pointAlong(h.curve, h.t0, h.t1, s);
    const o = nodes[h.from].p;
    h.angle = Math.atan2(q[1] - o[1], q[0] - o[0]);
    nodes[h.from].out.push(h.id);
  }
  for (const n of nodes) n.out.sort((x, y) => hes[x].angle - hes[y].angle);
  const nextOf = (hid: number) => {
    const h = hes[hid];
    const out = nodes[h.to].out;
    const k = out.indexOf(h.twin);
    return out[(k - 1 + out.length) % out.length];
  };
  // 6. trace cycles
  const visited = new Uint8Array(hes.length);
  const cycles: number[][] = [];
  const bridgeGroups: { bridges: number[]; parts: number[][] }[] = [];
  for (const h of hes) {
    if (visited[h.id]) continue;
    const cyc: number[] = [];
    let cur = h.id;
    let guard = 0;
    while (!visited[cur] && guard++ < hes.length + 5) {
      visited[cur] = 1;
      cyc.push(cur);
      cur = nextOf(cur);
    }
    if (!cyc.length) continue;
    const bridges: number[] = [];
    const parts = splitBridges(cyc, hes, bridges);
    cycles.push(...parts);
    if (bridges.length) bridgeGroups.push({ bridges, parts });
  }
  // 7. classify
  const areaTol = tol * tol * 100;
  const faces: { cycle: number[]; loop: Loop }[] = [];
  const outlines: { cycle: number[]; loop: Loop }[] = [];
  for (const cyc of cycles) {
    const loop = makeLoop(hes, cyc);
    if (loop.area > areaTol) faces.push({ cycle: cyc, loop });
    else if (loop.area < -areaTol) outlines.push({ cycle: cyc, loop });
  }
  faces.forEach((f, fi) => f.cycle.forEach((hid) => (hes[hid].face = fi)));
  const holesOf: Loop[][] = faces.map(() => []);
  const holeCycles: number[][][] = faces.map(() => []);
  for (const o of outlines) {
    const h0 = hes[o.cycle[0]];
    const probe = leftProbe(h0, Math.max(tol * 20, Math.min(1e-3, curveLength(h0.curve) * 1e-3)));
    let best = -1,
      bestA = Infinity;
    faces.forEach((f, fi) => {
      if (f.loop.area < bestA && pointInPolygon2(probe, f.loop.poly)) {
        best = fi;
        bestA = f.loop.area;
      }
    });
    if (best >= 0) {
      holesOf[best].push(o.loop);
      holeCycles[best].push(o.cycle);
      o.cycle.forEach((hid) => (hes[hid].face = best));
    }
  }
  // bridge half-edges (removed from cycles) lie inside the face their cycle bounded
  for (const g of bridgeGroups) {
    let f = -1;
    for (const part of g.parts) for (const hid of part) if (f < 0 && hes[hid].face >= 0) f = hes[hid].face;
    for (const b of g.bridges) hes[b].face = f;
  }
  const regions: Region[] = faces.map((f, fi) => {
    const holes = holesOf[fi];
    const { verts, idx } = triangulate(f.loop.poly, holes.map((h) => h.poly));
    const area = f.loop.area - holes.reduce((s, h) => s + Math.abs(h.area), 0);
    const fallback = f.loop.poly[0];
    return {
      index: fi,
      outer: f.loop,
      holes,
      area,
      pt: interiorPoint(verts, idx, fallback),
      curves: [...new Set(f.loop.pieces.map((p) => p.curve))].sort(),
      holeCurves: [...new Set(holes.flatMap((h) => h.pieces.map((p) => p.curve)))].sort(),
      triVerts: verts,
      triIndices: idx,
    };
  });
  return { regions, nodes, halfEdges: hes, curves: curveMap };
}

export interface MergedFace {
  outer: Loop;
  holes: Loop[];
}

/**
 * Union of selected regions: shared edges disappear, contiguous pieces of the
 * same sketch curve are merged. Returns one or more faces ready for B-rep.
 */
export function unionRegions(arr: Arrangement, selected: number[]): MergedFace[] {
  const S = new Set(selected);
  const hes = arr.halfEdges;
  const inBoundary = new Uint8Array(hes.length);
  for (const h of hes) {
    if (h.face >= 0 && S.has(h.face) && !(hes[h.twin].face >= 0 && S.has(hes[h.twin].face))) inBoundary[h.id] = 1;
  }
  const nextOf = (hid: number) => {
    const h = hes[hid];
    const out = arr.nodes[h.to].out;
    let k = out.indexOf(h.twin);
    for (let step = 0; step < out.length; step++) {
      k = (k - 1 + out.length) % out.length;
      if (inBoundary[out[k]]) return out[k];
    }
    return -1;
  };
  const visited = new Uint8Array(hes.length);
  const cycles: number[][] = [];
  for (const h of hes) {
    if (!inBoundary[h.id] || visited[h.id]) continue;
    const cyc: number[] = [];
    let cur = h.id;
    let guard = 0;
    while (cur >= 0 && !visited[cur] && guard++ < hes.length + 5) {
      visited[cur] = 1;
      cyc.push(cur);
      cur = nextOf(cur);
    }
    if (cyc.length) cycles.push(cyc);
  }
  const outers: Loop[] = [];
  const holes: Loop[] = [];
  for (const c of cycles) {
    const loop = makeLoop(hes, c);
    if (loop.area > 0) outers.push(loop);
    else holes.push(loop);
  }
  const faces: MergedFace[] = outers.map((o) => ({ outer: o, holes: [] }));
  for (const h of holes) {
    const probe = h.poly[0];
    let best = -1,
      bestA = Infinity;
    faces.forEach((f, i) => {
      // test a point slightly inside the hole boundary's surroundings
      if (f.outer.area < bestA && pointInPolygon2(probe, f.outer.poly)) {
        best = i;
        bestA = f.outer.area;
      }
    });
    if (best < 0) {
      // fall back: nearest containing by centroid
      faces.forEach((f, i) => {
        const cx = h.poly.reduce((s, p) => s + p[0], 0) / h.poly.length;
        const cy = h.poly.reduce((s, p) => s + p[1], 0) / h.poly.length;
        if (f.outer.area < bestA && pointInPolygon2([cx, cy], f.outer.poly)) {
          best = i;
          bestA = f.outer.area;
        }
      });
    }
    if (best >= 0) faces[best].holes.push(h);
  }
  return faces;
}

export interface ProfileMatchRef {
  curves: string[];
  holes?: string[];
  pt: V2;
}

const jaccard = (a: string[], b: string[]) => {
  if (!a.length && !b.length) return 1;
  const A = new Set(a);
  let inter = 0;
  for (const x of b) if (A.has(x)) inter++;
  return inter / (a.length + b.length - inter);
};

/** Re-identify a stored profile reference among the current regions. */
export function matchProfile(regions: Region[], ref: ProfileMatchRef): Region | null {
  let best: Region | null = null;
  let bestScore = 0;
  for (const r of regions) {
    let score = jaccard(r.curves, ref.curves) * 2 + jaccard(r.holeCurves, ref.holes ?? []) * 0.5;
    const inside = pointInPolygon2(ref.pt, r.outer.poly) && !r.holes.some((h) => pointInPolygon2(ref.pt, h.poly));
    if (inside) score += 1;
    if (score > bestScore + 1e-9) {
      bestScore = score;
      best = r;
    }
  }
  // demand a meaningful match: at least half the boundary curves, or containment
  return bestScore >= 1 ? best : null;
}

/** Region containing a point (smallest by area). */
export function regionAt(regions: Region[], p: V2): Region | null {
  let best: Region | null = null;
  for (const r of regions) {
    if (!pointInPolygon2(p, r.outer.poly)) continue;
    if (r.holes.some((h) => pointInPolygon2(p, h.poly))) continue;
    if (!best || r.area < best.area) best = r;
  }
  return best;
}
