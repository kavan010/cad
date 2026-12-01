import type { TopoDS_Edge, TopoDS_Face, TopoDS_Shape, TopoDS_Wire } from 'replicad-opencascadejs';
import { parseIges, type IgesEntity, type IgesFile } from '../exchange/iges';
import { knotsWithMults } from '../sketch/spline';
import { FeatureError } from './features';
import { explore, oc, occError, safeDelete, Scope, volumeOf } from './occ';

// ---------------------------------------------------------------------------
// IGES -> B-rep. Supports the entities produced by mainstream CAD "IGES
// surfaces" exports: trimmed surfaces (144) on B-spline (128), plane (108),
// surface-of-revolution (120) and tabulated-cylinder (122) surfaces, bounded
// by curves-on-surface (142) made of lines (110), arcs (100), B-spline curves
// (126) and composite curves (102), with transformation matrices (124).
// Faces are sewn; closed shells become solids.
// ---------------------------------------------------------------------------

type OCI = ReturnType<typeof oc>;
type M = number[];

const ID: M = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];

function mul(a: M, b: M): M {
  const o = new Array(12).fill(0);
  for (let r = 0; r < 3; r++)
    for (let c = 0; c < 4; c++) {
      let v = c === 3 ? a[r * 4 + 3] : 0;
      for (let k = 0; k < 3; k++) v += a[r * 4 + k] * b[k * 4 + c];
      o[r * 4 + c] = v;
    }
  return o;
}

const isId = (m: M) => m.every((v, i) => Math.abs(v - ID[i]) < 1e-12);
const norm = (v: number[]) => {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
};
const cross = (a: number[], b: number[]) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const perp = (a: number[]) => cross(a, Math.abs(a[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]);

class IgesBuilder {
  warnings = new Set<string>();
  private O: OCI;
  private s = new Scope();
  private xfCache = new Map<number, M>();
  /** Bounded faces for surfaces built by sweeping (natural bounds of 120 / 122). */
  private naturalFace = new Map<number, TopoDS_Face>();
  constructor(private file: IgesFile) {
    this.O = oc();
  }

  dispose() {
    this.s.dispose();
  }

  ent(de: number | null | undefined): IgesEntity | undefined {
    return typeof de === 'number' ? this.file.entities.get(de) : undefined;
  }

  num(e: IgesEntity, i: number, d = 0): number {
    const v = e.params[i];
    return typeof v === 'number' ? v : d;
  }

  /** Composed transformation matrix of an entity (124 chains). */
  xf(e: IgesEntity | undefined, depth = 0): M {
    if (!e || !e.transform || depth > 16) return ID;
    const hit = this.xfCache.get(e.de);
    if (hit) return hit;
    const t = this.ent(e.transform);
    let m = ID;
    if (t && t.type === 124) {
      const p = (i: number) => this.num(t, i);
      m = mul(this.xf(t, depth + 1), [p(0), p(1), p(2), p(3), p(4), p(5), p(6), p(7), p(8), p(9), p(10), p(11)]);
    }
    this.xfCache.set(e.de, m);
    return m;
  }

  private trsf(m: M) {
    const t = this.s.add(new this.O.gp_Trsf());
    t.SetValues(m[0], m[1], m[2], m[3], m[4], m[5], m[6], m[7], m[8], m[9], m[10], m[11]);
    return t;
  }

  private moveShape<T extends TopoDS_Shape>(sh: T, m: M): T {
    if (isId(m)) return sh;
    const tr = this.s.add(new this.O.BRepBuilderAPI_Transform(sh, this.trsf(m), true, false));
    const out = this.s.add(tr.Shape());
    // keep the concrete type: overloaded builders dispatch on it
    const t = out.ShapeType() as unknown as string;
    if (t === 'TopAbs_EDGE') return this.s.add(this.O.TopoDS.Edge(out)) as unknown as T;
    if (t === 'TopAbs_FACE') return this.s.add(this.O.TopoDS.Face(out)) as unknown as T;
    return out as T;
  }

  private pnt(x: number, y: number, z: number) {
    return this.s.add(new this.O.gp_Pnt(x, y, z));
  }

  // ---------- curves -> edges ----------

  edges(de: number, depth = 0): TopoDS_Edge[] {
    const e = this.ent(de);
    if (!e || depth > 32) return [];
    const O = this.O;
    const m = this.xf(e);
    switch (e.type) {
      case 110: {
        const p = (i: number) => this.num(e, i);
        const a = this.pnt(p(0), p(1), p(2)),
          b = this.pnt(p(3), p(4), p(5));
        if (a.Distance(b) < 1e-9) return [];
        return [this.moveShape(this.s.add(new O.BRepBuilderAPI_MakeEdge(a, b)).Edge(), m)];
      }
      case 100: {
        const zt = this.num(e, 0);
        const cx = this.num(e, 1),
          cy = this.num(e, 2),
          sx = this.num(e, 3),
          sy = this.num(e, 4),
          ex = this.num(e, 5),
          ey = this.num(e, 6);
        const r = Math.hypot(sx - cx, sy - cy);
        if (r < 1e-9) return [];
        let a1 = Math.atan2(sy - cy, sx - cx),
          a2 = Math.atan2(ey - cy, ex - cx);
        if (a2 <= a1 + 1e-12) a2 += 2 * Math.PI;
        const ax = this.s.add(new O.gp_Ax2(this.pnt(cx, cy, zt), this.s.add(new O.gp_Dir(0, 0, 1)), this.s.add(new O.gp_Dir(1, 0, 0))));
        const circ = this.s.add(new O.gp_Circ(ax, r));
        return [this.moveShape(this.s.add(new O.BRepBuilderAPI_MakeEdge(circ, a1, a2)).Edge(), m)];
      }
      case 126: {
        const c = this.bspline(e);
        if (!c) return [];
        const range = this.bsplineRange(e);
        const edge = range ? this.s.add(new O.BRepBuilderAPI_MakeEdge(c as never, range[0], range[1])).Edge() : this.s.add(new O.BRepBuilderAPI_MakeEdge(c as never)).Edge();
        return [this.moveShape(edge, m)];
      }
      case 102: {
        const n = this.num(e, 0);
        const out: TopoDS_Edge[] = [];
        for (let i = 1; i <= n; i++) out.push(...this.edges(this.num(e, i), depth + 1));
        return isId(m) ? out : out.map((x) => this.moveShape(x, m));
      }
      case 142: {
        // prefer the model-space curve
        const cptr = this.num(e, 3);
        if (cptr) return this.edges(cptr, depth + 1);
        this.warnings.add('Some boundaries exist only in parameter space and were skipped');
        return [];
      }
      default:
        this.warnings.add(`Curve type ${e.type} is not supported`);
        return [];
    }
  }

  private bsplineRange(e: IgesEntity): [number, number] | null {
    const K = this.num(e, 0),
      M = this.num(e, 1);
    const N = 1 + K - M,
      A = N + 2 * M;
    const base = 6 + (A + 1) + (K + 1) + 3 * (K + 1);
    const v0 = this.num(e, base, NaN),
      v1 = this.num(e, base + 1, NaN);
    return Number.isFinite(v0) && Number.isFinite(v1) && v1 > v0 ? [v0, v1] : null;
  }

  /** Geom_BSplineCurve for entity 126. */
  bspline(e: IgesEntity) {
    const O = this.O;
    const K = this.num(e, 0),
      M = this.num(e, 1);
    const poly = this.num(e, 4) === 1;
    const N = 1 + K - M,
      A = N + 2 * M;
    let i = 6;
    const knots: number[] = [];
    for (let k = 0; k <= A; k++) knots.push(this.num(e, i++));
    const w: number[] = [];
    for (let k = 0; k <= K; k++) w.push(this.num(e, i++, 1));
    const pts: number[][] = [];
    for (let k = 0; k <= K; k++) pts.push([this.num(e, i++), this.num(e, i++), this.num(e, i++)]);
    if (M < 1 || K < M) return null;
    const { knots: kv, mults } = knotsWithMults(knots);
    const poles = this.s.add(new O.NCollection_Array1_gp_Pnt(1, pts.length));
    pts.forEach((p, k) => poles.SetValue(k + 1, this.pnt(p[0], p[1], p[2])));
    const kn = this.s.add(new O.NCollection_Array1_double(1, kv.length));
    kv.forEach((v, k) => kn.SetValue(k + 1, v));
    const ml = this.s.add(new O.NCollection_Array1_int(1, mults.length));
    mults.forEach((v, k) => ml.SetValue(k + 1, v));
    try {
      if (poly || w.every((x) => Math.abs(x - w[0]) < 1e-12)) return this.s.add(new O.Geom_BSplineCurve(poles, kn, ml, M, false));
      const wt = this.s.add(new O.NCollection_Array1_double(1, w.length));
      w.forEach((v, k) => wt.SetValue(k + 1, v));
      return this.s.add(new O.Geom_BSplineCurve(poles, wt, kn, ml, M, false, true));
    } catch {
      this.warnings.add('An invalid B-spline curve was skipped');
      return null;
    }
  }

  // ---------- surfaces ----------

  surface(de: number) {
    const e = this.ent(de);
    if (!e) return null;
    const O = this.O;
    const m = this.xf(e);
    const fromFace = (f: TopoDS_Face) => {
      const moved = this.moveShape(f, m);
      return this.s.add(O.BRep_Tool.Surface(O.TopoDS.Face(moved)));
    };
    switch (e.type) {
      case 128: {
        const K1 = this.num(e, 0),
          K2 = this.num(e, 1),
          M1 = this.num(e, 2),
          M2 = this.num(e, 3);
        const poly = this.num(e, 6) === 1;
        const N1 = 1 + K1 - M1,
          N2 = 1 + K2 - M2;
        const A = N1 + 2 * M1,
          B = N2 + 2 * M2;
        let i = 9;
        const su: number[] = [],
          sv: number[] = [];
        for (let k = 0; k <= A; k++) su.push(this.num(e, i++));
        for (let k = 0; k <= B; k++) sv.push(this.num(e, i++));
        const w: number[] = [];
        for (let k = 0; k < (K1 + 1) * (K2 + 1); k++) w.push(this.num(e, i++, 1));
        const pts: number[][] = [];
        for (let k = 0; k < (K1 + 1) * (K2 + 1); k++) pts.push([this.num(e, i++), this.num(e, i++), this.num(e, i++)]);
        const ku = knotsWithMults(su),
          kv = knotsWithMults(sv);
        const poles = this.s.add(new O.NCollection_Array2_gp_Pnt(1, K1 + 1, 1, K2 + 1));
        const wts = this.s.add(new O.NCollection_Array2_double(1, K1 + 1, 1, K2 + 1));
        // IGES orders control points with the first (u) index varying fastest
        for (let j = 0; j <= K2; j++)
          for (let k = 0; k <= K1; k++) {
            const p = pts[j * (K1 + 1) + k];
            poles.SetValue(k + 1, j + 1, this.pnt(p[0], p[1], p[2]));
            wts.SetValue(k + 1, j + 1, w[j * (K1 + 1) + k]);
          }
        const arr = (v: number[]) => {
          const a = this.s.add(new O.NCollection_Array1_double(1, v.length));
          v.forEach((x, k) => a.SetValue(k + 1, x));
          return a;
        };
        const iarr = (v: number[]) => {
          const a = this.s.add(new O.NCollection_Array1_int(1, v.length));
          v.forEach((x, k) => a.SetValue(k + 1, x));
          return a;
        };
        try {
          const rational = !poly && !w.every((x) => Math.abs(x - w[0]) < 1e-12);
          const srf = rational
            ? this.s.add(new O.Geom_BSplineSurface(poles, wts, arr(ku.knots), arr(kv.knots), iarr(ku.mults), iarr(kv.mults), M1, M2, false, false))
            : this.s.add(new O.Geom_BSplineSurface(poles, arr(ku.knots), arr(kv.knots), iarr(ku.mults), iarr(kv.mults), M1, M2, false, false));
          if (!isId(m)) srf.Transform(this.trsf(m));
          return srf;
        } catch {
          this.warnings.add('An invalid B-spline surface was skipped');
          return null;
        }
      }
      case 108: {
        const a = this.num(e, 0),
          b = this.num(e, 1),
          c = this.num(e, 2),
          d = this.num(e, 3);
        const n = Math.hypot(a, b, c);
        if (n < 1e-12) return null;
        const pln = this.s.add(new O.gp_Pln(a / n, b / n, c / n, -d / n));
        return fromFace(this.s.add(new O.BRepBuilderAPI_MakeFace(pln)).Face());
      }
      case 120: {
        // generatrix revolved about an axis line
        const axis = this.ent(this.num(e, 0));
        const gen = this.edges(this.num(e, 1));
        if (!axis || axis.type !== 110 || gen.length !== 1) {
          this.warnings.add('A surface of revolution with an unsupported axis or generatrix was skipped');
          return null;
        }
        const am = this.xf(axis);
        const P = (i: number) => this.num(axis, i);
        const p0 = this.applyPt(am, [P(0), P(1), P(2)]),
          p1 = this.applyPt(am, [P(3), P(4), P(5)]);
        const ax1 = this.s.add(new O.gp_Ax1(this.pnt(p0[0], p0[1], p0[2]), this.s.add(new O.gp_Dir(p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]))));
        const sa = this.num(e, 2, 0),
          ta = this.num(e, 3, 2 * Math.PI);
        let g0: TopoDS_Shape = gen[0];
        if (Math.abs(sa) > 1e-12) {
          const t = this.s.add(new O.gp_Trsf());
          t.SetRotation(ax1, sa);
          g0 = this.s.add(this.s.add(new O.BRepBuilderAPI_Transform(g0, t, true, false)).Shape());
        }
        const ang = Math.min(2 * Math.PI, Math.max(1e-6, ta - sa));
        const rv = this.s.add(new O.BRepPrimAPI_MakeRevol(g0, ax1, ang, true));
        const f = explore(rv.Shape(), 'TopAbs_FACE').items[0];
        if (!f) return null;
        const face = this.moveShape(O.TopoDS.Face(f), m);
        this.naturalFace.set(de, face);
        return this.s.add(O.BRep_Tool.Surface(face));
      }
      case 122: {
        const dir = this.edges(this.num(e, 0));
        if (dir.length !== 1) return null;
        const c = this.O.BRep_Tool.Curve(dir[0], 0, 1);
        const p0 = this.s.add(c.returnValue.Value(c.First));
        const L: [number, number, number] = [this.num(e, 1) - p0.X(), this.num(e, 2) - p0.Y(), this.num(e, 3) - p0.Z()];
        const pr = this.s.add(new O.BRepPrimAPI_MakePrism(dir[0], this.s.add(new O.gp_Vec(L[0], L[1], L[2])), true, true));
        const f = explore(pr.Shape(), 'TopAbs_FACE').items[0];
        if (!f) return null;
        const face = this.moveShape(O.TopoDS.Face(f), m);
        this.naturalFace.set(de, face);
        return this.s.add(O.BRep_Tool.Surface(face));
      }
      case 190: {
        const P = this.point(this.num(e, 0)),
          N = this.dir(this.num(e, 1));
        if (!P || !N) return null;
        const pln = this.s.add(new O.gp_Pln(this.pnt(P[0], P[1], P[2]), this.s.add(new O.gp_Dir(N[0], N[1], N[2]))));
        return fromFace(this.s.add(new O.BRepBuilderAPI_MakeFace(pln)).Face());
      }
      case 192: {
        const P = this.point(this.num(e, 0)),
          A = this.dir(this.num(e, 1));
        const R = this.num(e, 2);
        if (!P || !A || !(R > 0)) return null;
        const ax3 = this.s.add(new O.gp_Ax3(this.pnt(P[0], P[1], P[2]), this.s.add(new O.gp_Dir(A[0], A[1], A[2]))));
        const cyl = this.s.add(new O.gp_Cylinder(ax3, R));
        return fromFace(this.s.add(new O.BRepBuilderAPI_MakeFace(cyl)).Face());
      }
      case 196: {
        const C = this.point(this.num(e, 0));
        const R = this.num(e, 1);
        const A = this.dir(this.num(e, 2)) ?? [0, 0, 1];
        if (!C || !(R > 0)) return null;
        const ax3 = this.s.add(new O.gp_Ax3(this.pnt(C[0], C[1], C[2]), this.s.add(new O.gp_Dir(A[0], A[1], A[2]))));
        return fromFace(this.s.add(new O.BRepBuilderAPI_MakeFace(this.s.add(new O.gp_Sphere(ax3, R)))).Face());
      }
      case 194:
      case 198: {
        // cones and tori as surfaces of revolution (no gp_Cone / gp_Torus binding)
        const P = this.point(this.num(e, 0)),
          A = this.dir(this.num(e, 1));
        if (!P || !A) return null;
        const a = norm(A);
        const u = norm(perp(a));
        const ax1 = this.s.add(new O.gp_Ax1(this.pnt(P[0], P[1], P[2]), this.s.add(new O.gp_Dir(a[0], a[1], a[2]))));
        let gen: TopoDS_Shape;
        if (e.type === 194) {
          const R = this.num(e, 2),
            ang = (this.num(e, 3) * Math.PI) / 180;
          const L = this.span;
          const d = [a[0] + Math.tan(ang) * u[0], a[1] + Math.tan(ang) * u[1], a[2] + Math.tan(ang) * u[2]];
          const b = [P[0] + R * u[0], P[1] + R * u[1], P[2] + R * u[2]];
          // stop at the apex so the generatrix never crosses the axis
          const tApex = Math.abs(Math.tan(ang)) > 1e-12 ? -R / Math.tan(ang) : -L;
          const t0 = Math.max(-L, tApex < 0 ? tApex * 0.999 : -L),
            t1 = tApex > 0 ? Math.min(L, tApex * 0.999) : L;
          gen = this.s.add(new O.BRepBuilderAPI_MakeEdge(this.pnt(b[0] + t0 * d[0], b[1] + t0 * d[1], b[2] + t0 * d[2]), this.pnt(b[0] + t1 * d[0], b[1] + t1 * d[1], b[2] + t1 * d[2]))).Edge();
        } else {
          // a true toroidal surface from the torus primitive
          const R = this.num(e, 2),
            r = this.num(e, 3);
          const ax2 = this.s.add(new O.gp_Ax2(this.pnt(P[0], P[1], P[2]), this.s.add(new O.gp_Dir(a[0], a[1], a[2])), this.s.add(new O.gp_Dir(u[0], u[1], u[2]))));
          const tor = this.s.add(new O.BRepPrimAPI_MakeTorus(ax2, R, r));
          const tf = explore(tor.Shape(), 'TopAbs_FACE').items[0];
          return tf ? fromFace(O.TopoDS.Face(tf)) : null;
        }
        const rv = this.s.add(new O.BRepPrimAPI_MakeRevol(gen, ax1, 2 * Math.PI, true));
        const f = explore(rv.Shape(), 'TopAbs_FACE').items[0];
        return f ? fromFace(O.TopoDS.Face(f)) : null;
      }
      default:
        this.warnings.add(`Surface type ${e.type} is not supported`);
        return null;
    }
  }

  /** Model extent: generatrix length for unbounded swept surfaces. */
  span = 1e4;

  point(de: number): number[] | null {
    const e = this.ent(de);
    if (!e || e.type !== 116) return null;
    return this.applyPt(this.xf(e), [this.num(e, 0), this.num(e, 1), this.num(e, 2)]);
  }

  dir(de: number): number[] | null {
    const e = this.ent(de);
    if (!e || e.type !== 123) return null;
    const m = this.xf(e);
    const v = [this.num(e, 0), this.num(e, 1), this.num(e, 2)];
    return [0, 1, 2].map((r) => m[r * 4] * v[0] + m[r * 4 + 1] * v[1] + m[r * 4 + 2] * v[2]);
  }

  // ---------- manifold solid B-rep (186) ----------

  private edgeCache = new Map<string, TopoDS_Edge | null>();

  private listEdge(listDe: number, ndx: number): TopoDS_Edge | null {
    const key = `${listDe}:${ndx}`;
    if (this.edgeCache.has(key)) return this.edgeCache.get(key)!;
    const l = this.ent(listDe);
    let edge: TopoDS_Edge | null = null;
    if (l && l.type === 504) {
      const base = 1 + (ndx - 1) * 5;
      const es = this.edges(this.num(l, base));
      edge = es.length === 1 ? es[0] : null;
      if (es.length > 1) this.warnings.add('Composite curves inside a solid edge were simplified');
    }
    this.edgeCache.set(key, edge);
    return edge;
  }

  private loopWire(de: number): TopoDS_Wire | null {
    const l = this.ent(de);
    if (!l || l.type !== 508) return null;
    const n = this.num(l, 0);
    const edges: TopoDS_Edge[] = [];
    let i = 1;
    for (let k = 0; k < n; k++) {
      const type = this.num(l, i),
        list = this.num(l, i + 1),
        ndx = this.num(l, i + 2),
        of = this.num(l, i + 3),
        kk = this.num(l, i + 4);
      i += 5 + 2 * kk;
      if (type !== 0) continue; // vertex loops (degenerate)
      const e = this.listEdge(list, ndx);
      if (e) edges.push(of === 1 ? e : this.s.add(this.O.TopoDS.Edge(this.s.add(e.Reversed()))));
    }
    return this.wire(edges);
  }

  solidFaces(e: IgesEntity): TopoDS_Face[] {
    const O = this.O;
    const shells = [this.num(e, 0)];
    const nv = this.num(e, 2);
    for (let k = 0; k < nv; k++) shells.push(this.num(e, 3 + 2 * k));
    const out: TopoDS_Face[] = [];
    for (const sde of shells) {
      const sh = this.ent(sde);
      if (!sh || sh.type !== 514) continue;
      const n = this.num(sh, 0);
      for (let k = 0; k < n; k++) {
        const f = this.ent(this.num(sh, 1 + 2 * k));
        if (!f || f.type !== 510) continue;
        try {
          const srf = this.surface(this.num(f, 0));
          if (!srf) continue;
          const nl = this.num(f, 1);
          const wires = Array.from({ length: nl }, (_x, j) => this.loopWire(this.num(f, 3 + j))).filter((w): w is TopoDS_Wire => !!w);
          let face: TopoDS_Face;
          if (!wires.length) {
            const natural = this.naturalFace.get(this.num(f, 0));
            if (!natural) continue;
            face = natural;
          } else {
            const mf = this.s.add(new O.BRepBuilderAPI_MakeFace(srf as never, wires[0], true));
            if (!mf.IsDone()) {
              this.warnings.add('A solid face could not be built');
              continue;
            }
            for (const w of wires.slice(1)) mf.Add(w);
            face = this.s.add(mf.Face());
          }
          const fix = this.s.add(new O.ShapeFix_Face(face));
          fix.Perform();
          out.push(this.moveShape(this.s.add(fix.Face()), this.xf(f)));
        } catch (err) {
          this.warnings.add(`A solid face could not be converted (face ${f.de}, surface type ${this.ent(this.num(f, 0))?.type}: ${occError(err)})`);
        }
      }
    }
    return out.map((x) => this.moveShape(x, this.xf(e)));
  }

  private applyPt(m: M, p: number[]): number[] {
    return [0, 1, 2].map((r) => m[r * 4] * p[0] + m[r * 4 + 1] * p[1] + m[r * 4 + 2] * p[2] + m[r * 4 + 3]);
  }

  private wire(edges: TopoDS_Edge[]): TopoDS_Wire | null {
    if (!edges.length) return null;
    const wb = this.s.add(new this.O.BRepBuilderAPI_MakeWire());
    for (const e of edges) wb.Add(e);
    if (!wb.IsDone()) {
      this.warnings.add('A boundary loop is not connected; it was skipped');
      return null;
    }
    return this.s.add(wb.Wire());
  }

  // ---------- faces ----------

  trimmedFace(e: IgesEntity): TopoDS_Face | null {
    const O = this.O;
    const srf = this.surface(this.num(e, 0));
    if (!srf) return null;
    const n1 = this.num(e, 1),
      n2 = this.num(e, 2);
    const tol = 1e-6;
    let face: TopoDS_Face;
    const natural = this.naturalFace.get(this.num(e, 0));
    if (n1 === 0 && natural) face = natural;
    else if (n1 === 0) {
      if (this.ent(this.num(e, 0))?.type === 108) {
        this.warnings.add('An unbounded plane without a boundary was skipped');
        return null;
      }
      face = this.s.add(this.s.add(new O.BRepBuilderAPI_MakeFace(srf as never, tol)).Face());
    }
    else {
      const outer = this.wire(this.edges(this.num(e, 3)));
      if (!outer) return null;
      const mf = this.s.add(new O.BRepBuilderAPI_MakeFace(srf as never, outer, true));
      if (!mf.IsDone()) {
        this.warnings.add('A trimmed face could not be built');
        return null;
      }
      for (let k = 0; k < n2; k++) {
        const w = this.wire(this.edges(this.num(e, 4 + k)));
        if (w) mf.Add(w);
      }
      face = this.s.add(mf.Face());
    }
    // compute pcurves, fix wire orientation / closure
    const fix = this.s.add(new O.ShapeFix_Face(face));
    fix.Perform();
    face = this.s.add(fix.Face());
    return this.moveShape(face, this.xf(e));
  }

  /** All faces of the file. */
  faces(): TopoDS_Face[] {
    const out: TopoDS_Face[] = [];
    const used = new Set<number>();
    for (const e of this.file.entities.values()) if (e.type === 144) used.add(this.num(e, 0));
    for (const e of this.file.entities.values()) {
      try {
        if (e.type === 144) {
          const f = this.trimmedFace(e);
          if (f) out.push(f);
        } else if (e.type === 128 && !used.has(e.de) && e.status.slice(2, 4) === '00') {
          // stand-alone B-spline surface: natural bounds
          const srf = this.surface(e.de);
          if (srf) out.push(this.s.add(this.s.add(new this.O.BRepBuilderAPI_MakeFace(srf as never, 1e-6)).Face()));
        } else if (e.type === 186) out.push(...this.solidFaces(e));
      } catch {
        this.warnings.add(`Entity ${e.type} at DE ${e.de} could not be converted`);
      }
    }
    return out;
  }
}

/** Read an IGES file into solids (closed shells) or shells, scaled to mm. */
export function readIgesShapes(text: string): { shapes: TopoDS_Shape[]; warnings: string[] } {
  const O = oc();
  const file = parseIges(text);
  const b = new IgesBuilder(file);
  const s = new Scope();
  try {
    const faces = b.faces();
    if (!faces.length) throw new FeatureError(`No faces could be built from the IGES file${b.warnings.size ? `: ${[...b.warnings][0]}` : ''}`);
    // sewing tolerance relative to the model size (files often state a tiny resolution)
    const bb = new O.Bnd_Box();
    for (const f of faces) O.BRepBndLib.Add(f, bb, false);
    const lo = bb.CornerMin(),
      hi = bb.CornerMax();
    const size = Math.hypot(hi.X() - lo.X(), hi.Y() - lo.Y(), hi.Z() - lo.Z()) || 1;
    lo.delete();
    hi.delete();
    bb.delete();
    const sewWith = (tol: number) => {
      const sew = s.add(new O.BRepBuilderAPI_Sewing(tol, true, true, true, false));
      for (const f of faces) sew.Add(f);
      sew.Perform(s.add(new O.Message_ProgressRange()));
      return { shape: s.add(sew.SewedShape()), free: sew.NbFreeEdges() };
    };
    let best = sewWith(Math.max((file.global.resolution || 1e-6) * 10, size * 1e-6));
    for (const k of [1e-5, 1e-4, 1e-3]) {
      if (best.free === 0) break;
      const next = sewWith(size * k);
      if (next.free < best.free) best = next;
    }
    const sewn = best.shape;
    const shells = explore(sewn, 'TopAbs_SHELL');
    const out: TopoDS_Shape[] = [];
    let open = 0;
    let defects = 0;
    for (const sh of shells.items) {
      const fix = s.add(new O.ShapeFix_Solid());
      let solid = fix.SolidFromShell(O.TopoDS.Shell(sh)) as TopoDS_Shape;
      // orientation / small gaps: let ShapeFix work on the whole solid
      const fix2 = s.add(new O.ShapeFix_Solid(O.TopoDS.Solid(solid)));
      if (fix2.Perform()) solid = fix2.Solid();
      const v = volumeOf(solid);
      const an = new O.BRepCheck_Analyzer(solid, true, false);
      const valid = an.IsValid();
      an.delete();
      const closed = best.free === 0;
      if (Math.abs(v) > 1e-12 && (valid || closed)) {
        if (!valid) defects++;
        out.push(v < 0 ? solid.Reversed() : solid);
      } else {
        safeDelete(solid);
        out.push(sh);
        open++;
      }
    }
    if (defects) b.warnings.add('The solid has minor geometric defects (it displays and exports, but booleans with it may fail)');
    // faces that did not sew into any shell
    if (!out.length)
      for (const f of explore(sewn, 'TopAbs_FACE').items) {
        out.push(f);
        open++;
      }
    if (open) b.warnings.add(`${open} shell${open > 1 ? 's are' : ' is'} not closed: kept as surfaces`);
    // scale to millimetres
    const scale = file.global.unitMm;
    const shapes =
      Math.abs(scale - 1) < 1e-12
        ? out
        : out.map((sh) => {
            const t = s.add(new O.gp_Trsf());
            t.SetScale(s.add(new O.gp_Pnt(0, 0, 0)), scale);
            const tr = s.add(new O.BRepBuilderAPI_Transform(sh, t, true, false));
            return tr.Shape();
          });
    // the caller owns copies independent of our scope
    const copies = shapes.map((x) => {
      const tr = s.add(new O.BRepBuilderAPI_Transform(x, s.add(new O.gp_Trsf()), true, false));
      return tr.Shape();
    });
    return { shapes: copies, warnings: [...b.warnings] };
  } finally {
    b.dispose();
    s.dispose();
  }
}
