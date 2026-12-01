import type { TopoDS_Shape } from 'replicad-opencascadejs';
import { cross3, dot3, len3, norm3, sub3, type V3 } from '../core/math';
import { edgeCurveInfo, planeOfFace } from './model';
import { bodyBBox, bodyEdges, bodyFaces, type BodyState } from './naming';
import { areaOf, asEdge, asFace, bboxOverlap, centerOfMass, lengthOf, oc, volumeOf } from './occ';
import { meshShape } from './mesh';
import type { InterferenceRequest, InterferenceResult, MeasureItem, MeasureRequest, MeasureResult } from './protocol';
import type { Regenerator } from './regen';

// Measurement queries on the exact B-rep (not the tessellation).

interface Resolved {
  item: MeasureItem;
  shape: TopoDS_Shape;
  body: BodyState;
  /** Direction of a planar face normal or a straight edge. */
  dir?: { v: V3; kind: 'normal' | 'line' };
  /** Axis of a cylindrical face / circular edge. */
  axis?: { o: V3; d: V3; r: number };
}

function resolve(bodies: BodyState[], it: MeasureItem): Resolved | null {
  const O = oc();
  const body = bodies.find((b) => b.id === it.body);
  if (!body) return null;
  if (it.kind === 'body') return { item: it, shape: body.shape, body };
  if (it.kind === 'face') {
    const f = bodyFaces(body).items[it.index];
    if (!f) return null;
    const face = asFace(f);
    const r: Resolved = { item: it, shape: f, body };
    const pl = planeOfFace(face);
    if (pl) r.dir = { v: norm3(pl.n), kind: 'normal' };
    const sa = new O.BRepAdaptor_Surface(face, true);
    if ((sa.GetType() as unknown as string) === 'GeomAbs_Cylinder') {
      const cy = sa.Cylinder();
      const ax = cy.Axis();
      const l = ax.Location(),
        d = ax.Direction();
      r.axis = { o: [l.X(), l.Y(), l.Z()], d: [d.X(), d.Y(), d.Z()], r: cy.Radius() };
      l.delete();
      d.delete();
      ax.delete();
      cy.delete();
    }
    sa.delete();
    return r;
  }
  const topo = bodyEdges(body);
  if (it.kind === 'edge') {
    const e = topo.edges.items[it.index];
    if (!e) return null;
    const r: Resolved = { item: it, shape: e, body };
    const c = edgeCurveInfo(asEdge(e));
    if (c.type === 'line') r.dir = { v: norm3(sub3(c.b, c.a)), kind: 'line' };
    if (c.type === 'circle') r.axis = { o: c.c, d: norm3(c.n), r: c.r };
    return r;
  }
  const v = topo.verts.items[it.index];
  return v ? { item: it, shape: v, body } : null;
}

function single(r: Resolved): MeasureResult['props'] {
  const O = oc();
  const out: MeasureResult['props'] = [];
  if (r.item.kind === 'body') {
    out.push({ label: 'Volume', value: volumeOf(r.shape), kind: 'volume' });
    out.push({ label: 'Surface area', value: areaOf(r.shape), kind: 'area' });
    const c = centerOfMass(r.shape, 'volume');
    out.push({ label: 'Centre of mass', value: 0, kind: 'point', point: c });
  } else if (r.item.kind === 'face') {
    out.push({ label: 'Area', value: areaOf(r.shape), kind: 'area' });
    if (r.axis) out.push({ label: 'Diameter', value: r.axis.r * 2, kind: 'length' }, { label: 'Radius', value: r.axis.r, kind: 'length' });
    if (r.dir) out.push({ label: 'Normal', value: 0, kind: 'point', point: r.dir.v });
  } else if (r.item.kind === 'edge') {
    out.push({ label: 'Length', value: lengthOf(r.shape), kind: 'length' });
    if (r.axis) out.push({ label: 'Diameter', value: r.axis.r * 2, kind: 'length' }, { label: 'Radius', value: r.axis.r, kind: 'length' });
  } else {
    const p = O.BRep_Tool.Pnt(O.TopoDS.Vertex(r.shape));
    out.push({ label: 'Position', value: 0, kind: 'point', point: [p.X(), p.Y(), p.Z()] });
    p.delete();
  }
  return out;
}

/** Angle between two directions; lines are unsigned (0..90°), normals 0..180°. */
function angleBetween(a: NonNullable<Resolved['dir']>, b: NonNullable<Resolved['dir']>): number {
  let c = dot3(a.v, b.v);
  const s = len3(cross3(a.v, b.v));
  if (a.kind === 'line' || b.kind === 'line') c = Math.abs(c);
  let ang = Math.atan2(s, c);
  // a face normal against an edge: report the angle between edge and face plane
  if (a.kind !== b.kind) ang = Math.abs(Math.PI / 2 - ang);
  return ang;
}

export function measure(regen: Regenerator, req: MeasureRequest): MeasureResult {
  const O = oc();
  const { state } = regen.evaluate({ doc: req.doc });
  const rs = req.items.map((it) => resolve(state.bodies, it));
  if (rs.some((r) => !r)) throw new Error('The selection changed: pick again');
  const res = rs as Resolved[];
  if (res.length === 1) return { props: single(res[0]) };
  const [a, b] = res;
  const props: MeasureResult['props'] = [];
  const d = new O.BRepExtrema_DistShapeShape(a.shape, b.shape);
  let p1: V3 | undefined, p2: V3 | undefined;
  if (d.IsDone() && d.NbSolution() > 0) {
    const q1 = d.PointOnShape1(1),
      q2 = d.PointOnShape2(1);
    p1 = [q1.X(), q1.Y(), q1.Z()];
    p2 = [q2.X(), q2.Y(), q2.Z()];
    q1.delete();
    q2.delete();
    props.push({ label: 'Minimum distance', value: d.Value(), kind: 'length' });
    const dv = sub3(p2, p1);
    props.push({ label: 'ΔX', value: Math.abs(dv[0]), kind: 'length' }, { label: 'ΔY', value: Math.abs(dv[1]), kind: 'length' }, { label: 'ΔZ', value: Math.abs(dv[2]), kind: 'length' });
  }
  d.delete();
  if (a.dir && b.dir) props.push({ label: 'Angle', value: angleBetween(a.dir, b.dir), kind: 'angle' });
  if (a.axis && b.axis) {
    const cd = len3(sub3(a.axis.o, b.axis.o));
    const parallel = len3(cross3(a.axis.d, b.axis.d)) < 1e-6;
    // distance between parallel axes, otherwise between the reference centres
    const v = sub3(b.axis.o, a.axis.o);
    const axDist = parallel ? len3(cross3(v, a.axis.d)) : cd;
    props.push({ label: parallel ? 'Axis to axis' : 'Centre to centre', value: axDist, kind: 'length' });
  }
  return { props, p1, p2 };
}

// ---------- interference ----------

export function interference(regen: Regenerator, req: InterferenceRequest): InterferenceResult {
  const O = oc();
  const { state } = regen.evaluate({ doc: req.doc });
  const hidden = new Set(Object.entries(req.doc.bodies).filter(([, o]) => o.hidden).map(([id]) => id));
  const bodies = state.bodies.filter((b) => !hidden.has(b.id) && (!req.bodies || req.bodies.includes(b.id)));
  const pairs: InterferenceResult['pairs'] = [];
  for (let i = 0; i < bodies.length; i++) {
    for (let j = i + 1; j < bodies.length; j++) {
      const a = bodies[i],
        b = bodies[j];
      if (!bboxOverlap(bodyBBox(a), bodyBBox(b), 1e-9)) continue;
      const op = new O.BRepAlgoAPI_Common(a.shape, b.shape, new O.Message_ProgressRange());
      if (op.IsDone()) {
        const sh = op.Shape();
        const v = volumeOf(sh);
        if (v > 1e-6) pairs.push({ a: a.id, b: b.id, volume: v, mesh: meshShape(sh) });
        sh.delete();
      }
      op.delete();
    }
  }
  return { pairs, checked: bodies.length };
}
