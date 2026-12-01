import type { V3 } from '../core/math';
import type { BodyMesh } from '../kernel/protocol';

// ---------------------------------------------------------------------------
// Design-for-manufacturing analysis on the kernel's tessellation of the real
// B-rep: wall thickness by inward ray casting (BVH accelerated), overhangs,
// internal corners, undercuts, hole aspect ratios and draft. Results are
// grouped by B-rep face so they can be located and fixed.
// ---------------------------------------------------------------------------

export type Process = 'fdm' | 'sla' | 'cnc' | 'injection';

export const DEFAULT_MIN_WALL: Record<Process, number> = { fdm: 1.2, sla: 0.8, cnc: 1.0, injection: 1.0 };

const r2 = (v: number) => Math.round(v * 100) / 100;
const rv = (v: readonly number[]) => v.map(r2);

// ---------- BVH over triangles ----------

interface Node {
  min: V3;
  max: V3;
  left: number;
  right: number;
  start: number;
  count: number;
}

class Bvh {
  nodes: Node[] = [];
  order: Uint32Array;
  constructor(
    private P: Float32Array,
    private I: Uint32Array,
  ) {
    const n = I.length / 3;
    this.order = new Uint32Array(n);
    const cen = new Float32Array(n * 3);
    for (let t = 0; t < n; t++) {
      this.order[t] = t;
      for (let k = 0; k < 3; k++) cen[t * 3 + k] = (P[I[t * 3] * 3 + k] + P[I[t * 3 + 1] * 3 + k] + P[I[t * 3 + 2] * 3 + k]) / 3;
    }
    this.build(0, n, cen);
  }
  private build(start: number, count: number, cen: Float32Array): number {
    const min: V3 = [Infinity, Infinity, Infinity],
      max: V3 = [-Infinity, -Infinity, -Infinity];
    for (let i = start; i < start + count; i++) {
      const t = this.order[i];
      for (let v = 0; v < 3; v++) {
        const p = this.I[t * 3 + v] * 3;
        for (let k = 0; k < 3; k++) {
          const x = this.P[p + k];
          if (x < min[k]) min[k] = x;
          if (x > max[k]) max[k] = x;
        }
      }
    }
    const id = this.nodes.length;
    this.nodes.push({ min, max, left: -1, right: -1, start, count });
    if (count <= 6) return id;
    const ext = [max[0] - min[0], max[1] - min[1], max[2] - min[2]];
    const ax = ext[0] > ext[1] ? (ext[0] > ext[2] ? 0 : 2) : ext[1] > ext[2] ? 1 : 2;
    const slice = Array.from(this.order.subarray(start, start + count)).sort((a, b) => cen[a * 3 + ax] - cen[b * 3 + ax]);
    this.order.set(slice, start);
    const half = count >> 1;
    const l = this.build(start, half, cen);
    const r = this.build(start + half, count - half, cen);
    this.nodes[id].left = l;
    this.nodes[id].right = r;
    this.nodes[id].count = 0;
    return id;
  }
  /** Nearest hit along o + t d (t > tmin) whose triangle faces along d (ray exits the solid). */
  ray(o: V3, d: V3, tmin: number, skip: number): { t: number; tri: number } | null {
    let best = Infinity,
      bestTri = -1;
    const inv = [1 / d[0], 1 / d[1], 1 / d[2]];
    const stack = [0];
    const P = this.P,
      I = this.I;
    while (stack.length) {
      const nd = this.nodes[stack.pop()!];
      // slab test
      let t0 = tmin,
        t1 = best;
      let miss = false;
      for (let k = 0; k < 3; k++) {
        let a = (nd.min[k] - o[k]) * inv[k],
          b = (nd.max[k] - o[k]) * inv[k];
        if (a > b) [a, b] = [b, a];
        if (a > t0) t0 = a;
        if (b < t1) t1 = b;
        if (t0 > t1) {
          miss = true;
          break;
        }
      }
      if (miss) continue;
      if (nd.left >= 0) {
        stack.push(nd.left, nd.right);
        continue;
      }
      for (let i = nd.start; i < nd.start + nd.count; i++) {
        const t = this.order[i];
        if (t === skip) continue;
        const a = I[t * 3] * 3,
          b = I[t * 3 + 1] * 3,
          c = I[t * 3 + 2] * 3;
        const e1 = [P[b] - P[a], P[b + 1] - P[a + 1], P[b + 2] - P[a + 2]];
        const e2 = [P[c] - P[a], P[c + 1] - P[a + 1], P[c + 2] - P[a + 2]];
        const pv = [d[1] * e2[2] - d[2] * e2[1], d[2] * e2[0] - d[0] * e2[2], d[0] * e2[1] - d[1] * e2[0]];
        const det = e1[0] * pv[0] + e1[1] * pv[1] + e1[2] * pv[2];
        if (Math.abs(det) < 1e-12) continue;
        // exiting surface: triangle normal (e1 x e2) points along the ray, i.e. det < 0 for CCW outward triangles
        if (det > 0) continue;
        const id = 1 / det;
        const tv = [o[0] - P[a], o[1] - P[a + 1], o[2] - P[a + 2]];
        const u = (tv[0] * pv[0] + tv[1] * pv[1] + tv[2] * pv[2]) * id;
        if (u < 0 || u > 1) continue;
        const q = [tv[1] * e1[2] - tv[2] * e1[1], tv[2] * e1[0] - tv[0] * e1[2], tv[0] * e1[1] - tv[1] * e1[0]];
        const v = (d[0] * q[0] + d[1] * q[1] + d[2] * q[2]) * id;
        if (v < 0 || u + v > 1) continue;
        const tt = (e2[0] * q[0] + e2[1] * q[1] + e2[2] * q[2]) * id;
        if (tt > tmin && tt < best) {
          best = tt;
          bestTri = t;
        }
      }
    }
    return bestTri >= 0 ? { t: best, tri: bestTri } : null;
  }
}

// ---------- per-triangle data ----------

interface TriData {
  n: number;
  area: Float32Array;
  normal: Float32Array;
  centroid: Float32Array;
  face: Int32Array;
}

/** Triangle normals oriented outward (agreeing with the kernel's vertex normals). */
function triangles(m: BodyMesh): TriData {
  const P = m.positions,
    N = m.normals,
    I = m.indices;
  const n = I.length / 3;
  const area = new Float32Array(n),
    normal = new Float32Array(n * 3),
    centroid = new Float32Array(n * 3),
    face = new Int32Array(n).fill(-1);
  m.faces.forEach((f, fi) => {
    for (let k = f.start / 3; k < (f.start + f.count) / 3; k++) face[k] = fi;
  });
  for (let t = 0; t < n; t++) {
    const a = I[t * 3] * 3,
      b = I[t * 3 + 1] * 3,
      c = I[t * 3 + 2] * 3;
    const e1 = [P[b] - P[a], P[b + 1] - P[a + 1], P[b + 2] - P[a + 2]];
    const e2 = [P[c] - P[a], P[c + 1] - P[a + 1], P[c + 2] - P[a + 2]];
    let cx = e1[1] * e2[2] - e1[2] * e2[1],
      cy = e1[2] * e2[0] - e1[0] * e2[2],
      cz = e1[0] * e2[1] - e1[1] * e2[0];
    const L = Math.hypot(cx, cy, cz);
    area[t] = L / 2;
    if (L > 0) {
      cx /= L;
      cy /= L;
      cz /= L;
    }
    const vn = [N[a] + N[b] + N[c], N[a + 1] + N[b + 1] + N[c + 1], N[a + 2] + N[b + 2] + N[c + 2]];
    if (cx * vn[0] + cy * vn[1] + cz * vn[2] < 0) {
      cx = -cx;
      cy = -cy;
      cz = -cz;
    }
    normal.set([cx, cy, cz], t * 3);
    centroid.set([(P[a] + P[b] + P[c]) / 3, (P[a + 1] + P[b + 1] + P[c + 1]) / 3, (P[a + 2] + P[b + 2] + P[c + 2]) / 3], t * 3);
  }
  return { n, area, normal, centroid, face };
}

/** Index buffer re-wound so every triangle is counter-clockwise seen from outside. */
function outwardIndices(m: BodyMesh, td: TriData): Uint32Array {
  const P = m.positions;
  const I = new Uint32Array(m.indices);
  for (let t = 0; t < td.n; t++) {
    const a = I[t * 3] * 3,
      b = I[t * 3 + 1] * 3,
      c = I[t * 3 + 2] * 3;
    const e1 = [P[b] - P[a], P[b + 1] - P[a + 1], P[b + 2] - P[a + 2]];
    const e2 = [P[c] - P[a], P[c + 1] - P[a + 1], P[c + 2] - P[a + 2]];
    const cr = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
    if (cr[0] * td.normal[t * 3] + cr[1] * td.normal[t * 3 + 1] + cr[2] * td.normal[t * 3 + 2] < 0) {
      const x = I[t * 3 + 1];
      I[t * 3 + 1] = I[t * 3 + 2];
      I[t * 3 + 2] = x;
    }
  }
  return I;
}

// ---------- analyses ----------

export interface Finding {
  severity: 'error' | 'warning' | 'info';
  check: string;
  message: string;
  faces?: { index: number; at: number[]; value?: number }[];
}

export interface BodyReport {
  body: string;
  name: string;
  volume_mm3: number;
  size: number[];
  wall: { min: number; p5: number; median: number; samples: number } | null;
  findings: Finding[];
}

function wallThickness(m: BodyMesh, td: TriData, maxSamples = 3000) {
  const I = outwardIndices(m, td);
  const bvh = new Bvh(m.positions, I);
  // area-weighted sample of triangles (all of them for small meshes)
  let total = 0;
  for (let t = 0; t < td.n; t++) total += td.area[t];
  const step = td.n > maxSamples ? total / maxSamples : 0;
  const out: { tri: number; t: number }[] = [];
  let acc = 0;
  for (let t = 0; t < td.n; t++) {
    if (td.area[t] < 1e-9) continue;
    if (step) {
      acc += td.area[t];
      if (acc < step) continue;
      acc -= step;
    }
    const n: V3 = [td.normal[t * 3], td.normal[t * 3 + 1], td.normal[t * 3 + 2]];
    const c: V3 = [td.centroid[t * 3], td.centroid[t * 3 + 1], td.centroid[t * 3 + 2]];
    const dir: V3 = [-n[0], -n[1], -n[2]];
    const o: V3 = [c[0] + dir[0] * 1e-4, c[1] + dir[1] * 1e-4, c[2] + dir[2] * 1e-4];
    const hit = bvh.ray(o, dir, 1e-5, t);
    if (hit) out.push({ tri: t, t: hit.t + 1e-4 });
  }
  return out;
}

function groupByFace(td: TriData, tris: { tri: number; v: number }[], better: 'min' | 'max', limit = 8) {
  const byFace = new Map<number, { index: number; at: number[]; value: number }>();
  for (const x of tris) {
    const f = td.face[x.tri];
    const cur = byFace.get(f);
    if (!cur || (better === 'min' ? x.v < cur.value : x.v > cur.value)) byFace.set(f, { index: f, at: rv([td.centroid[x.tri * 3], td.centroid[x.tri * 3 + 1], td.centroid[x.tri * 3 + 2]]), value: r2(x.v) });
  }
  return [...byFace.values()].sort((a, b) => (better === 'min' ? a.value - b.value : b.value - a.value)).slice(0, limit);
}

export function analyseBody(
  m: BodyMesh,
  info: { id: string; name: string; volume: number; bbox: [V3, V3] },
  process: Process,
  opts: { minWall: number; buildVolume: V3; plateZ: number },
): BodyReport {
  const td = triangles(m);
  const findings: Finding[] = [];
  const size = [0, 1, 2].map((k) => info.bbox[1][k] - info.bbox[0][k]);

  // wall thickness
  const walls = wallThickness(m, td);
  let wall: BodyReport['wall'] = null;
  if (walls.length) {
    const ts = walls.map((w) => w.t).sort((a, b) => a - b);
    wall = { min: r2(ts[0]), p5: r2(ts[Math.floor(ts.length * 0.05)]), median: r2(ts[Math.floor(ts.length / 2)]), samples: ts.length };
    const thin = walls.filter((w) => w.t < opts.minWall).map((w) => ({ tri: w.tri, v: w.t }));
    if (thin.length) {
      const faces = groupByFace(td, thin, 'min');
      findings.push({ severity: thin.length > walls.length * 0.02 ? 'error' : 'warning', check: 'wall_thickness', message: `${thin.length} of ${walls.length} samples are thinner than ${opts.minWall} mm (thinnest ${wall.min} mm)`, faces });
    }
    if (process === 'injection') {
      const p95 = ts[Math.floor(ts.length * 0.95)];
      if (wall.p5 > 0 && p95 / wall.p5 > 2.5) findings.push({ severity: 'warning', check: 'wall_uniformity', message: `Wall thickness varies ${wall.p5}–${r2(p95)} mm (ratio ${r2(p95 / wall.p5)}); keep walls uniform within ~±25% to avoid sink and warp` });
      if (p95 > 4) findings.push({ severity: 'warning', check: 'thick_sections', message: `Sections up to ${r2(p95)} mm thick will sink/void; core them out to ≤ 3–4 mm` });
    }
  }

  const zMin = info.bbox[0][2];
  if (process === 'fdm' || process === 'sla') {
    // overhangs: normal within 45° of straight down, not resting on the plate
    const plate = Math.min(opts.plateZ, zMin) + 0.05;
    const over: { tri: number; v: number }[] = [];
    const bridges: { tri: number; v: number }[] = [];
    let overArea = 0;
    for (let t = 0; t < td.n; t++) {
      const nz = td.normal[t * 3 + 2];
      if (-nz < Math.SQRT1_2) continue;
      const a = m.indices[t * 3] * 3 + 2,
        b = m.indices[t * 3 + 1] * 3 + 2,
        c = m.indices[t * 3 + 2] * 3 + 2;
      if (Math.max(m.positions[a], m.positions[b], m.positions[c]) < plate) continue;
      overArea += td.area[t];
      if (-nz > 0.999) bridges.push({ tri: t, v: td.centroid[t * 3 + 2] });
      else over.push({ tri: t, v: td.centroid[t * 3 + 2] });
    }
    if (overArea > 1) {
      findings.push({
        severity: process === 'fdm' ? 'warning' : 'info',
        check: 'overhangs',
        message: `${r2(overArea)} mm² of downward faces need support when printed in this orientation (Z up)${bridges.length ? `; ${bridges.length} triangles are flat ceilings/bridges` : ''}`,
        faces: groupByFace(td, [...bridges, ...over], 'min'),
      });
    }
    const fits = [size, [size[1], size[0], size[2]], [size[0], size[2], size[1]], [size[2], size[1], size[0]], [size[1], size[2], size[0]], [size[2], size[0], size[1]]].some((s) => s.every((v, k) => v <= opts.buildVolume[k]));
    if (!fits) findings.push({ severity: 'error', check: 'build_volume', message: `${size.map(r2).join(' × ')} mm does not fit a ${opts.buildVolume.join(' × ')} mm build volume in any axis orientation` });
    // small holes
    m.faces.forEach((f, i) => {
      if (f.type === 'cylinder' && f.radius && f.radius * 2 < (process === 'fdm' ? 2 : 0.8) && concaveCylinder(m, i)) findings.push({ severity: 'warning', check: 'small_hole', message: `Hole ⌀${r2(f.radius * 2)} mm is below the reliable ${process.toUpperCase()} minimum; drill it after printing`, faces: [{ index: i, at: rv(f.center) }] });
      if (process === 'fdm' && f.type === 'cylinder' && f.radius && f.radius * 2 > 8 && f.axis && Math.abs(f.axis.d[2]) < 0.2 && concaveCylinder(m, i))
        findings.push({ severity: 'info', check: 'horizontal_hole', message: `Horizontal hole ⌀${r2(f.radius * 2)} mm will sag at the top; a teardrop profile or supports help`, faces: [{ index: i, at: rv(f.center) }] });
    });
  }

  if (process === 'cnc') {
    // internal vertical corners between vertical planar walls
    const corners: { index: number; at: number[]; value: number }[] = [];
    for (const e of m.edges) {
      if (e.curve.type !== 'line' || e.faces.length !== 2) continue;
      const dz = Math.abs(e.curve.b[2] - e.curve.a[2]) / Math.max(e.length, 1e-9);
      if (dz < 0.999) continue;
      const A = m.faces[e.faces[0]],
        B = m.faces[e.faces[1]];
      if (A.type !== 'plane' || B.type !== 'plane' || !A.normal || !B.normal) continue;
      const d = [B.center[0] - e.mid[0], B.center[1] - e.mid[1], B.center[2] - e.mid[2]];
      if (d[0] * A.normal[0] + d[1] * A.normal[1] + d[2] * A.normal[2] > 1e-6) corners.push({ index: e.faces[0], at: rv(e.mid), value: r2(e.length) });
    }
    if (corners.length)
      findings.push({ severity: 'warning', check: 'sharp_internal_corners', message: `${corners.length} sharp internal vertical corner(s): an end mill leaves its radius there — fillet them (≥ 1/3 of the pocket depth, e.g. R3 for a ⌀6 tool)`, faces: corners.slice(0, 10) });
    // faces facing down above the bottom: not reachable from the top
    const under: { tri: number; v: number }[] = [];
    for (let t = 0; t < td.n; t++) if (td.normal[t * 3 + 2] < -0.1 && td.centroid[t * 3 + 2] > zMin + 0.05) under.push({ tri: t, v: td.centroid[t * 3 + 2] });
    if (under.length) findings.push({ severity: 'warning', check: 'undercuts_or_second_setup', message: 'Down-facing faces above the stock bottom cannot be cut from the top: they need a second setup (flip) or are undercuts', faces: groupByFace(td, under, 'max') });
    // deep / small holes
    m.faces.forEach((f, i) => {
      if (f.type !== 'cylinder' || !f.radius || !f.axis || !concaveCylinder(m, i)) return;
      const L = extentAlong(m, i, f.axis.d);
      const D = f.radius * 2;
      if (L / D > 4) findings.push({ severity: L / D > 10 ? 'error' : 'warning', check: 'deep_hole', message: `Hole ⌀${r2(D)} × ${r2(L)} mm deep (${r2(L / D)}×D): beyond ~4×D needs peck drilling, beyond ~10×D gun drilling`, faces: [{ index: i, at: rv(f.center) }] });
      if (D < 1) findings.push({ severity: 'warning', check: 'tiny_hole', message: `Hole ⌀${r2(D)} mm needs micro tooling`, faces: [{ index: i, at: rv(f.center) }] });
    });
  }

  if (process === 'injection') {
    const vertical: { tri: number; v: number }[] = [];
    let vArea = 0;
    for (let t = 0; t < td.n; t++) {
      if (Math.abs(td.normal[t * 3 + 2]) < Math.sin(0.5 * (Math.PI / 180))) {
        vertical.push({ tri: t, v: td.area[t] });
        vArea += td.area[t];
      }
    }
    if (vArea > 1) findings.push({ severity: 'warning', check: 'draft', message: `${r2(vArea)} mm² of faces are parallel to the pull direction (Z) with < 0.5° draft; add 1–2° draft`, faces: groupByFace(td, vertical, 'max') });
  }

  return { body: info.id, name: info.name, volume_mm3: r2(info.volume), size: size.map(r2), wall, findings };
}

/** A cylindrical face whose normals point toward its axis (a hole, not a boss). */
function concaveCylinder(m: BodyMesh, fi: number): boolean {
  const f = m.faces[fi];
  if (!f.axis) return false;
  const k = m.indices[f.start] * 3;
  const p = [m.positions[k], m.positions[k + 1], m.positions[k + 2]];
  const n = [m.normals[k], m.normals[k + 1], m.normals[k + 2]];
  const o = f.axis.o,
    d = f.axis.d;
  const v = [p[0] - o[0], p[1] - o[1], p[2] - o[2]];
  const s = v[0] * d[0] + v[1] * d[1] + v[2] * d[2];
  const radial = [v[0] - d[0] * s, v[1] - d[1] * s, v[2] - d[2] * s];
  return radial[0] * n[0] + radial[1] * n[1] + radial[2] * n[2] < 0;
}

function extentAlong(m: BodyMesh, fi: number, d: V3): number {
  const f = m.faces[fi];
  let lo = Infinity,
    hi = -Infinity;
  for (let k = f.start; k < f.start + f.count; k++) {
    const i = m.indices[k] * 3;
    const s = m.positions[i] * d[0] + m.positions[i + 1] * d[1] + m.positions[i + 2] * d[2];
    lo = Math.min(lo, s);
    hi = Math.max(hi, s);
  }
  return hi - lo;
}
