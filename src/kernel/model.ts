import type { TopoDS_Edge, TopoDS_Face, TopoDS_Shape } from 'replicad-opencascadejs';
import { dot3, frameOnPlane, frameToWorld, ORIGIN_FRAMES, scale3, sub3, type Frame, type V3 } from '../core/math';
import { hashObject } from '../core/ids';
import type { PlaneRef } from '../doc/types';
import { curvesFromSketch, curvePoint, type Curve2 } from '../sketch/geom';
import { projectEdge, type EdgeCurveInfo } from '../sketch/project';
import { buildArrangement, type Arrangement, type MergedFace } from '../sketch/regions';
import { applySolution, solveSketch, type SolveResult } from '../sketch/solver';
import { knotsWithMults } from '../sketch/spline';
import type { SketchData, SkEntity } from '../sketch/types';
import { resolveEdgeRef, resolveFaceRef, resolveVertexRef, type BodyState } from './naming';
import { oc, pnt, Scope } from './occ';

export interface SketchEval {
  id: string;
  frame: Frame;
  data: SketchData;
  solve: SolveResult;
  broken: string[];
  sig: string;
  _arr?: Arrangement;
}

/** A component instance in the evaluated model (assembly tree node). */
export interface CompState {
  id: string;
  /** Feature that inserted it. */
  feature: string;
  name: string;
  parent: string | null;
  /** Current transform of the component's local frame (row-major 3x4). */
  xf: number[];
}

export interface ModelState {
  bodies: BodyState[];
  sketches: Map<string, SketchEval>;
  planes: Map<string, Frame>;
  bodySeq: number;
  comps: Map<string, CompState>;
}

export const emptyState = (): ModelState => ({ bodies: [], sketches: new Map(), planes: new Map(), bodySeq: 0, comps: new Map() });

export function sketchArrangement(se: SketchEval): Arrangement {
  if (!se._arr) se._arr = buildArrangement(curvesFromSketch(se.data));
  return se._arr;
}

// ---------- B-rep queries ----------

export function edgeCurveInfo(e: TopoDS_Edge): EdgeCurveInfo {
  const O = oc();
  const ad = new O.BRepAdaptor_Curve(e);
  const f = ad.FirstParameter(),
    l = ad.LastParameter();
  const P = (t: number): V3 => {
    const p = ad.Value(t);
    const r: V3 = [p.X(), p.Y(), p.Z()];
    p.delete();
    return r;
  };
  const type = ad.GetType() as unknown as string;
  let out: EdgeCurveInfo;
  if (type === 'GeomAbs_Line') out = { type: 'line', a: P(f), b: P(l) };
  else if (type === 'GeomAbs_Circle') {
    const c = ad.Circle();
    const loc = c.Location(),
      ax = c.Axis(),
      d = ax.Direction();
    out = {
      type: 'circle',
      c: [loc.X(), loc.Y(), loc.Z()],
      n: [d.X(), d.Y(), d.Z()],
      r: c.Radius(),
      a: P(f),
      b: P(l),
      closed: Math.abs(l - f - 2 * Math.PI) < 1e-7,
    };
    loc.delete();
    d.delete();
    ax.delete();
    c.delete();
  } else {
    const pts: V3[] = [];
    const n = 24;
    for (let i = 0; i <= n; i++) pts.push(P(f + ((l - f) * i) / n));
    out = { type: 'other', pts };
  }
  ad.delete();
  return out;
}

/** Plane of a planar face with outward normal, or null. */
export function planeOfFace(face: TopoDS_Face): { o: V3; n: V3 } | null {
  const O = oc();
  const sa = new O.BRepAdaptor_Surface(face, true);
  try {
    if ((sa.GetType() as unknown as string) !== 'GeomAbs_Plane') return null;
    const pl = sa.Plane();
    const ax = pl.Axis();
    const loc = ax.Location(),
      d = ax.Direction();
    let n: V3 = [d.X(), d.Y(), d.Z()];
    if ((face.Orientation() as unknown as string) === 'TopAbs_REVERSED') n = scale3(n, -1);
    const o: V3 = [loc.X(), loc.Y(), loc.Z()];
    loc.delete();
    d.delete();
    ax.delete();
    pl.delete();
    return { o, n };
  } finally {
    sa.delete();
  }
}


export function resolvePlane(ref: PlaneRef, st: ModelState): { frame: Frame } | { error: string } {
  if (ref.kind === 'origin') return { frame: ORIGIN_FRAMES[ref.plane] };
  if (ref.kind === 'plane') {
    const f = st.planes.get(ref.id);
    return f ? { frame: f } : { error: 'Referenced construction plane is not available' };
  }
  const r = resolveFaceRef(st.bodies, ref.face);
  if (!r) return { error: 'The face this sketch was placed on no longer exists' };
  const pl = planeOfFace(r.face);
  if (!pl) return { error: 'The referenced face is no longer planar' };
  return { frame: frameOnPlane(pl.o, pl.n) };
}

// ---------- sketch evaluation ----------

function cloneSketch(sk: SketchData): SketchData {
  return { nextId: sk.nextId, entities: { ...sk.entities }, constraints: sk.constraints };
}

/** Re-evaluate projected geometry against the current bodies. Mutates `sk` (a shallow clone). */
function updateProjections(sk: SketchData, frame: Frame, st: ModelState): string[] {
  const broken: string[] = [];
  const setPt = (id: string, p: [number, number]) => {
    const e = sk.entities[id];
    if (e && e.type === 'point') sk.entities[id] = { ...e, x: p[0], y: p[1] };
  };
  for (const e of Object.values(sk.entities)) {
    if (!e.ref) continue;
    if (e.ref.kind === 'vertex') {
      const pos = resolveVertexRef(st.bodies, e.ref.vertex);
      if (!pos || e.type !== 'point') {
        broken.push(e.id);
        continue;
      }
      setPt(e.id, worldTo2(frame, pos));
      continue;
    }
    if (e.ref.kind !== 'edge') continue;
    const r = resolveEdgeRef(st.bodies, e.ref.edge);
    if (!r) {
      broken.push(e.id);
      sk.entities[e.id] = { ...e, refBroken: true } as SkEntity;
      continue;
    }
    const pc = projectEdge(edgeCurveInfo(r.edge), frame);
    if (!pc) {
      broken.push(e.id);
      continue;
    }
    let ok = true;
    if (e.type === 'line' && pc.type === 'line') {
      const a0 = sk.entities[e.p1] as { x: number; y: number },
        b0 = sk.entities[e.p2] as { x: number; y: number };
      const same = Math.hypot(pc.a[0] - a0.x, pc.a[1] - a0.y) + Math.hypot(pc.b[0] - b0.x, pc.b[1] - b0.y);
      const swap = Math.hypot(pc.b[0] - a0.x, pc.b[1] - a0.y) + Math.hypot(pc.a[0] - b0.x, pc.a[1] - b0.y);
      if (swap < same) {
        setPt(e.p1, pc.b);
        setPt(e.p2, pc.a);
      } else {
        setPt(e.p1, pc.a);
        setPt(e.p2, pc.b);
      }
    } else if (e.type === 'circle' && pc.type === 'circle') {
      setPt(e.c, pc.c);
      sk.entities[e.id] = { ...e, r: pc.r };
    } else if (e.type === 'arc' && pc.type === 'arc') {
      setPt(e.c, pc.c);
      setPt(e.p1, pc.p1);
      setPt(e.p2, pc.p2);
      sk.entities[e.id] = { ...e, r: pc.r };
    } else if (e.type === 'spline' && pc.type === 'spline') {
      const n = e.pts.length;
      for (let i = 0; i < n; i++) {
        const t = n === 1 ? 0 : (i * (pc.pts.length - 1)) / (n - 1);
        const k = Math.floor(t),
          f = t - k;
        const a = pc.pts[k],
          b = pc.pts[Math.min(k + 1, pc.pts.length - 1)];
        setPt(e.pts[i], [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f]);
      }
    } else if (e.type === 'point' && pc.type === 'point') {
      setPt(e.id, pc.p);
    } else ok = false;
    if (!ok) broken.push(e.id);
    else if (sk.entities[e.id]?.refBroken) {
      const { refBroken: _rb, ...rest } = sk.entities[e.id] as SkEntity & { refBroken?: boolean };
      void _rb;
      sk.entities[e.id] = rest as SkEntity;
    }
  }
  return broken;
}

function worldTo2(f: Frame, p: V3): [number, number] {
  const d = sub3(p, f.o);
  return [dot3(d, f.x), dot3(d, f.y)];
}

export function evaluateSketch(id: string, data: SketchData, frame: Frame, st: ModelState): SketchEval {
  const work = cloneSketch(data);
  const broken = updateProjections(work, frame, st);
  const solve = solveSketch(work, { analyze: true });
  const solved = applySolution(work, solve);
  const geom: number[] = [];
  for (const e of Object.values(solved.entities)) {
    if (e.type === 'point') geom.push(e.x, e.y);
    else if (e.type === 'circle' || e.type === 'arc') geom.push(e.r);
  }
  const sig = hashObject({ f: frame, g: geom, c: Object.keys(solved.entities), k: Object.values(solved.entities).map((e) => (e.construction ? 1 : 0)) });
  return { id, frame, data: solved, solve, broken, sig };
}

// ---------- region -> B-rep face ----------

export interface BuiltFace {
  face: TopoDS_Face;
  /** OCCT edge with the sketch curve key it came from. */
  edges: { edge: TopoDS_Edge; key: string }[];
}

function curve3(c: Curve2, f: Frame, t: number, offset: number): V3 {
  return frameToWorld(f, curvePoint(c, t), offset);
}

/**
 * Build a planar OCCT face from merged sketch loops. Consecutive edges share
 * vertices so OCCT keeps our edge objects (history maps side faces to curves).
 */
export function buildProfileFace(arr: Arrangement, merged: MergedFace, frame: Frame, offset: number, keyCount: Map<string, number>): BuiltFace {
  const O = oc();
  const s = new Scope();
  const edgesOut: { edge: TopoDS_Edge; key: string }[] = [];
  try {
    const loops = [merged.outer, ...merged.holes];
    const wires = loops.map((loop) => {
      const n = loop.pieces.length;
      const verts = loop.pieces.map((pc) => {
        const c = arr.curves.get(pc.curve)!;
        return s.add(new O.BRepBuilderAPI_MakeVertex(pnt(s, curve3(c, frame, pc.t0, offset))).Vertex());
      });
      const wb = s.add(new O.BRepBuilderAPI_MakeWire());
      loop.pieces.forEach((pc, i) => {
        const c = arr.curves.get(pc.curve)!;
        const v1 = verts[i],
          v2 = verts[(i + 1) % n];
        let edge: TopoDS_Edge;
        if (c.kind === 'line') {
          edge = s.add(new O.BRepBuilderAPI_MakeEdge(v1, v2)).Edge();
        } else if (c.kind === 'arc') {
          const full = n === 1 && Math.abs(Math.abs(pc.t1 - pc.t0) - 1) < 1e-9;
          if (full) {
            const ctr = frameToWorld(frame, c.c, offset);
            const ax = s.add(new O.gp_Ax2(pnt(s, ctr), s.add(new O.gp_Dir(frame.n[0], frame.n[1], frame.n[2])), s.add(new O.gp_Dir(frame.x[0], frame.x[1], frame.x[2]))));
            const circ = s.add(new O.gp_Circ(ax, c.r));
            edge = s.add(new O.BRepBuilderAPI_MakeEdge(circ)).Edge();
            if (pc.t1 < pc.t0) {
              const revShape = edge.Reversed();
              const rev = O.TopoDS.Edge(revShape);
              revShape.delete();
              edge.delete();
              edge = rev;
            }
          } else {
            const p1 = pnt(s, curve3(c, frame, pc.t0, offset));
            const pm = pnt(s, curve3(c, frame, (pc.t0 + pc.t1) / 2, offset));
            const p2 = pnt(s, curve3(c, frame, pc.t1, offset));
            const arc = s.add(new O.GC_MakeArcOfCircle(p1, pm, p2));
            const curve = s.add(arc.Value());
            edge = s.add(new O.BRepBuilderAPI_MakeEdge(curve, v1, v2)).Edge();
          }
        } else {
          const sp = c.s;
          const { knots, mults } = knotsWithMults(sp.knots);
          const poles = s.add(new O.NCollection_Array1_gp_Pnt(1, sp.poles.length));
          sp.poles.forEach((p, k) => {
            const w = frameToWorld(frame, p, offset);
            const gp = new O.gp_Pnt(w[0], w[1], w[2]);
            poles.SetValue(k + 1, gp);
            gp.delete();
          });
          const kn = s.add(new O.NCollection_Array1_double(1, knots.length));
          knots.forEach((k, i2) => kn.SetValue(i2 + 1, k));
          const ml = s.add(new O.NCollection_Array1_int(1, mults.length));
          mults.forEach((m, i2) => ml.SetValue(i2 + 1, m));
          const bs = s.add(new O.Geom_BSplineCurve(poles, kn, ml, sp.degree, false));
          const lo = Math.min(pc.t0, pc.t1),
            hi = Math.max(pc.t0, pc.t1);
          const fwd = pc.t1 >= pc.t0;
          const vLo = fwd ? v1 : v2,
            vHi = fwd ? v2 : v1;
          edge = s.add(new O.BRepBuilderAPI_MakeEdge(bs as never, vLo, vHi, lo, hi)).Edge();
          if (!fwd) {
            const revShape = edge.Reversed();
              const rev = O.TopoDS.Edge(revShape);
              revShape.delete();
            edge.delete();
            edge = rev;
          }
        }
        wb.Add(edge);
        const cnt = keyCount.get(pc.curve) ?? 0;
        keyCount.set(pc.curve, cnt + 1);
        edgesOut.push({ edge, key: cnt ? `${pc.curve}#${cnt}` : pc.curve });
      });
      if (!wb.IsDone()) throw new Error('Profile boundary is not a closed loop');
      return s.add(wb.Wire());
    });
    const o = frameToWorld(frame, [0, 0], offset);
    const ax3 = s.add(new O.gp_Ax3(pnt(s, o), s.add(new O.gp_Dir(frame.n[0], frame.n[1], frame.n[2])), s.add(new O.gp_Dir(frame.x[0], frame.x[1], frame.x[2]))));
    const pln = s.add(new O.gp_Pln(ax3));
    const fm = s.add(new O.BRepBuilderAPI_MakeFace(pln, wires[0], true));
    for (const w of wires.slice(1)) fm.Add(w);
    if (!fm.IsDone()) throw new Error('Could not build a face from the profile');
    const face = fm.Face();
    return { face, edges: edgesOut };
  } finally {
    s.dispose();
  }
}

export function disposeShape(sh: TopoDS_Shape | null | undefined) {
  if (!sh) return;
  try {
    sh.delete();
  } catch {
    /* ignore */
  }
}
