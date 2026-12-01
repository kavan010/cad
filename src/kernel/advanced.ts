import type { TopoDS_Edge, TopoDS_Shape, TopoDS_Wire } from 'replicad-opencascadejs';
import { add3, cross3, dist3, dot3, frameToWorld, len3, norm3, scale3, sub3, type Frame, type V3 } from '../core/math';
import type { AxisRef, HoleFeature, ImportFeature, JointFeature, JointSnap, MoveFeature, LoftFeature, MirrorFeature, PatternFeature, PressPullFeature, RevolveFeature, ShellFeature, SweepFeature } from '../doc/types';
import { curvesFromSketch, curvePoint, type Curve2 } from '../sketch/geom';
import { knotsWithMults } from '../sketch/spline';
import {
  applyTools,
  FeatureError,
  forEachProfileFace,
  namedOf,
  newBody,
  ok,
  resultBodies,
  runBoolean,
  sweptTool,
  withBodies,
  type StepOutput,
  type ToolSolid,
} from './features';
import { meshShape } from './mesh';
import { edgeCurveInfo, planeOfFace, resolvePlane, type BuiltFace, type ModelState, type SketchEval } from './model';
import { bodyBBox, bodyFaces, fillNames, historyList, resolveEdgeRef, resolveFaceRef, type BodyState, type NamedInput } from './naming';
import { asFace, centerOfMass, explore, isValidShape, oc, pnt, Scope, shapeType, solidsOf, volumeOf } from './occ';
import { M_ID, mAlign, mApply, mMul, mRot, mTrans, type M34 } from '../core/xform';

// ---------------------------------------------------------------------------
// Phase 2 features: revolve, hole, shell, press-pull, mirror, pattern, loft
// and sweep. Every feature produces named B-rep faces so later references
// (sketches on faces, fillets on edges) survive upstream edits.
// ---------------------------------------------------------------------------

export interface Axis {
  o: V3;
  d: V3;
}

const WORLD: Record<'X' | 'Y' | 'Z', V3> = { X: [1, 0, 0], Y: [0, 1, 0], Z: [0, 0, 1] };

/** Resolve an axis reference against the model. */
export function resolveAxis(ref: AxisRef | null, st: ModelState): Axis {
  if (!ref) throw new FeatureError('Select an axis');
  if (ref.kind === 'world') return { o: [0, 0, 0], d: WORLD[ref.axis] };
  if (ref.kind === 'sketchLine') {
    const se = st.sketches.get(ref.sketch);
    const e = se?.data.entities[ref.line];
    if (!se || !e || e.type !== 'line') throw new FeatureError('The axis line no longer exists');
    const p = (id: string): V3 => {
      const q = se.data.entities[id] as { x: number; y: number };
      return frameToWorld(se.frame, [q.x, q.y]);
    };
    const a = p(e.p1),
      b = p(e.p2);
    if (dist3(a, b) < 1e-9) throw new FeatureError('The axis line has zero length');
    return { o: a, d: norm3(sub3(b, a)) };
  }
  const r = resolveEdgeRef(st.bodies, ref.edge);
  if (!r) throw new FeatureError('The axis edge no longer exists');
  const c = edgeCurveInfo(r.edge);
  if (c.type === 'line') return { o: c.a, d: norm3(sub3(c.b, c.a)) };
  if (c.type === 'circle') return { o: c.c, d: norm3(c.n) };
  throw new FeatureError('The axis edge must be straight or circular');
}

const ax1 = (s: Scope, a: Axis) => s.add(new (oc().gp_Ax1)(pnt(s, a.o), s.add(new (oc().gp_Dir)(a.d[0], a.d[1], a.d[2]))));

function requireValid(shape: TopoDS_Shape, message: string) {
  if (!isValidShape(shape) || Math.abs(volumeOf(shape)) < 1e-9) {
    shape.delete();
    throw new FeatureError(message);
  }
}

// ---------- revolve ----------

export function evalRevolve(f: RevolveFeature, st: ModelState, version: string, wantTools: boolean): StepOutput {
  const O = oc();
  if (!f.profiles.length) throw new FeatureError('Select at least one profile to revolve');
  const axis = resolveAxis(f.axis, st);
  const ang = Math.max(-2 * Math.PI, Math.min(2 * Math.PI, f.angle));
  if (!Number.isFinite(ang) || Math.abs(ang) < 1e-6) throw new FeatureError('Angle must not be zero');
  const warnings: string[] = [];
  const tools: ToolSolid[] = [];
  const lost = forEachProfileFace(f.profiles, st, 0, (built, se, faceNo) => {
    // the axis must lie in the sketch plane (or parallel to it)
    if (Math.abs(dot3(axis.d, se.frame.n)) > 1e-6) throw new FeatureError('The axis must lie in the plane of the profile');
    const s = new Scope();
    try {
      const full = Math.abs(Math.abs(ang) - 2 * Math.PI) < 1e-9;
      const rev = s.add(full ? new O.BRepPrimAPI_MakeRevol(built.face, ax1(s, axis), false) : new O.BRepPrimAPI_MakeRevol(built.face, ax1(s, axis), ang, false));
      if (!rev.IsDone()) throw new FeatureError('Revolve failed');
      const t = sweptTool(rev as never, rev.Shape(), built, f.id, faceNo);
      if (!isValidShape(t.shape) || Math.abs(volumeOf(t.shape)) < 1e-9) {
        t.shape.delete();
        throw new FeatureError('The profile must not cross the axis');
      }
      tools.push(t);
    } finally {
      s.dispose();
    }
  });
  if (!tools.length) throw new FeatureError(lost ? 'The selected profile no longer exists in the sketch' : 'Nothing to revolve');
  if (lost) warnings.push(`${lost} profile(s) could not be found`);
  const toolMeshes = wantTools ? tools.map((t) => meshShape(t.shape)) : undefined;
  const state = applyTools(f.op, f.targets, tools, st, f.id, version, warnings);
  return { state, status: ok(warnings.join('; ') || undefined), toolMeshes };
}

// ---------- hole ----------

/** Standalone sketch points (not curve endpoints / centres / references). */
export function holePoints(se: SketchEval): { id: string; p: V3 }[] {
  const out: { id: string; p: V3 }[] = [];
  for (const e of Object.values(se.data.entities)) {
    if (e.type !== 'point' || e.owner || e.ref || e.hidden || e.construction) continue;
    out.push({ id: e.id, p: frameToWorld(se.frame, [e.x, e.y]) });
  }
  return out;
}

/** Closed polygon face from 3D points (shared vertices). */
function polygonFace(s: Scope, pts: V3[]): { face: TopoDS_Shape; edges: TopoDS_Edge[] } {
  const O = oc();
  const verts = pts.map((p) => s.add(new O.BRepBuilderAPI_MakeVertex(pnt(s, p)).Vertex()));
  const wb = s.add(new O.BRepBuilderAPI_MakeWire());
  const edges: TopoDS_Edge[] = [];
  for (let i = 0; i < pts.length; i++) {
    const e = s.add(new O.BRepBuilderAPI_MakeEdge(verts[i], verts[(i + 1) % pts.length]).Edge());
    edges.push(e);
    wb.Add(e);
  }
  if (!wb.IsDone()) throw new FeatureError('Could not build the hole profile');
  const fm = s.add(new O.BRepBuilderAPI_MakeFace(s.add(wb.Wire()), true));
  if (!fm.IsDone()) throw new FeatureError('Could not build the hole profile');
  return { face: s.add(fm.Face()), edges };
}

/** Hole cross-section in (radius, depth) coordinates, first point on the axis at the top. */
export function holeSection(f: HoleFeature, depth: number): [number, number][] {
  const R = f.diameter / 2;
  const pts: [number, number][] = [[0, 0]];
  let tipZ = depth;
  if (f.kind === 'counterbore') {
    const Rc = f.cbDiameter / 2;
    if (!(Rc > R)) throw new FeatureError('Counterbore diameter must be larger than the hole diameter');
    if (!(f.cbDepth > 0 && f.cbDepth < depth)) throw new FeatureError('Counterbore depth must be between 0 and the hole depth');
    pts.push([Rc, 0], [Rc, f.cbDepth], [R, f.cbDepth]);
  } else if (f.kind === 'countersink') {
    const Rs = f.csDiameter / 2;
    if (!(Rs > R)) throw new FeatureError('Countersink diameter must be larger than the hole diameter');
    if (!(f.csAngle > 0.05 && f.csAngle < Math.PI - 0.05)) throw new FeatureError('Countersink angle must be between 3° and 177°');
    const h = (Rs - R) / Math.tan(f.csAngle / 2);
    if (h >= depth) throw new FeatureError('The countersink is deeper than the hole');
    pts.push([Rs, 0], [R, h]);
  } else pts.push([R, 0]);
  pts.push([R, depth]);
  if (f.extent === 'distance' && f.tipAngle > 0.05 && f.tipAngle < Math.PI - 0.05) tipZ = depth + R / Math.tan(f.tipAngle / 2);
  pts.push([0, tipZ]);
  return pts;
}

export function evalHole(f: HoleFeature, st: ModelState, version: string, wantTools: boolean): StepOutput {
  const O = oc();
  if (!f.sketch) throw new FeatureError('Select a sketch with points to place the holes');
  const se = st.sketches.get(f.sketch);
  if (!se) throw new FeatureError('The placement sketch no longer exists');
  const pts = holePoints(se);
  if (!pts.length) throw new FeatureError('The sketch has no points: add sketch points where the holes go');
  if (!(f.diameter > 0)) throw new FeatureError('Diameter must be greater than zero');
  let big = 100;
  for (const b of st.bodies) {
    const bb = bodyBBox(b);
    big = Math.max(big, dist3(bb[0], bb[1]) * 2 + Math.max(...bb[0].map(Math.abs), ...bb[1].map(Math.abs)) * 2);
  }
  const depth = f.extent === 'all' ? big : f.depth;
  if (!(depth > 0)) throw new FeatureError('Depth must be greater than zero');
  const section = holeSection(f, depth);
  const d = scale3(se.frame.n, f.flip ? 1 : -1);
  const u = se.frame.x;
  const tools: ToolSolid[] = [];
  for (const hp of pts) {
    const s = new Scope();
    try {
      const world = section.map(([r, z]) => add3(add3(hp.p, scale3(d, z)), scale3(u, r)));
      const pf = polygonFace(s, world);
      const rev = s.add(new O.BRepPrimAPI_MakeRevol(pf.face, ax1(s, { o: hp.p, d }), false));
      if (!rev.IsDone()) throw new FeatureError('Hole failed');
      const solid = rev.Shape();
      const faces = explore(solid, 'TopAbs_FACE');
      const names: (string | null)[] = faces.items.map(() => null);
      pf.edges.forEach((e, k) => {
        for (const g of historyList(rev as never, 'Generated', e)) {
          const gi = faces.indexOf(g);
          if (gi >= 0 && names[gi] === null) names[gi] = `${f.id}/h:${hp.id}:${k}`;
          g.delete();
        }
      });
      faces.dispose();
      let shape = solid;
      if (volumeOf(solid) < 0) {
        shape = solid.Reversed();
        solid.delete();
      }
      tools.push({ shape, names: fillNames(names, `${f.id}/h:${hp.id}:n`) });
    } finally {
      s.dispose();
    }
  }
  const toolMeshes = wantTools ? tools.map((t) => meshShape(t.shape)) : undefined;
  const warnings: string[] = [];
  const state = applyTools('cut', null, tools, st, f.id, version, warnings);
  return { state, status: ok(warnings.length ? 'The holes do not intersect any body' : undefined), toolMeshes };
}

// ---------- shell ----------

export function evalShell(f: ShellFeature, st: ModelState, version: string): StepOutput {
  const O = oc();
  if (!(f.thickness > 0)) throw new FeatureError('Thickness must be greater than zero');
  let body: BodyState | undefined;
  const faceIdx: number[] = [];
  let lost = 0;
  for (const r of f.faces) {
    const res = resolveFaceRef(st.bodies, r);
    if (!res) {
      lost++;
      continue;
    }
    if (body && res.body !== body) continue;
    body = res.body;
    faceIdx.push(res.index);
  }
  if (!body && f.body) body = st.bodies.find((b) => b.id === f.body);
  if (!body) throw new FeatureError(f.faces.length ? 'The selected faces no longer exist' : 'Select faces to remove or a body to hollow');
  const off = f.direction === 'inside' ? -f.thickness : f.thickness;
  const s = new Scope();
  try {
    const faces = bodyFaces(body);
    const list = s.add(new O.NCollection_List_TopoDS_Shape());
    faceIdx.forEach((i) => list.Append(faces.items[i]));
    let shape: TopoDS_Shape;
    let names: string[];
    if (faceIdx.length) {
      const mk = s.add(new O.BRepOffsetAPI_MakeThickSolid());
      try {
        mk.MakeThickSolidByJoin(body.shape, list, off, 1e-4, O.BRepOffset_Mode.BRepOffset_Skin as never, false, false, O.GeomAbs_JoinType.GeomAbs_Arc as never, false, s.add(new O.Message_ProgressRange()));
      } catch {
        /* reported below */
      }
      if (!mk.IsDone()) throw new FeatureError('Shell failed: the thickness is probably too large for this body');
      shape = mk.Shape();
      names = shellNames(mk as never, body, shape, f.id);
    } else {
      // closed hollow body: cut an inward offset of the solid
      const mk = s.add(new O.BRepOffsetAPI_MakeOffsetShape());
      try {
        mk.PerformByJoin(body.shape, off, 1e-4, O.BRepOffset_Mode.BRepOffset_Skin as never, false, false, O.GeomAbs_JoinType.GeomAbs_Arc as never, false, s.add(new O.Message_ProgressRange()));
      } catch {
        /* reported below */
      }
      if (!mk.IsDone()) throw new FeatureError('Shell failed: the thickness is probably too large for this body');
      const offShape = mk.Shape();
      const inner = closedSolid(offShape);
      offShape.delete();
      if (!inner) throw new FeatureError('Shell failed: could not build the inner offset');
      const innerNames = explore(inner, 'TopAbs_FACE').items.map((_x, i) => `${f.id}/i:${i}`);
      const [a, b] = off < 0 ? [namedOf(body), { shape: inner, faceNames: innerNames }] : [{ shape: inner, faceNames: innerNames }, namedOf(body)];
      const res = runBoolean('cut', [a as NamedInput], [b as NamedInput]);
      inner.delete();
      shape = res.shape;
      names = fillNames(res.names, `${f.id}/i`);
      res.faces.dispose();
    }
    const solids = solidsOf(shape);
    if (!solids.length || !isValidShape(shape) || volumeOf(shape) < 1e-9) {
      shape.delete();
      throw new FeatureError('Shell failed: the result is not a valid solid');
    }
    let finalShape = shape;
    let finalNames = names;
    if (solids.length === 1 && shapeType(shape) !== 'TopAbs_SOLID') {
      const fx = explore(shape, 'TopAbs_FACE');
      const sf = explore(solids[0], 'TopAbs_FACE');
      finalNames = sf.items.map((x, i) => names[fx.indexOf(x)] ?? `${f.id}/b:${i}`);
      sf.dispose();
      fx.dispose();
      finalShape = solids[0];
      shape.delete();
    }
    const nb = newBody(body.id, body.name, finalShape, finalNames, `${version}:${body.id}`, body.creator, body);
    const bodies = st.bodies.map((b) => (b.id === body!.id ? nb : b));
    return { state: withBodies(st, bodies), status: ok(lost ? `${lost} face(s) could not be found` : undefined) };
  } finally {
    s.dispose();
  }
}

/** Face names after an offset op: originals keep their names, offsets become "<fid>/i:<name>". */
function shellNames(mk: { Modified(s: TopoDS_Shape): unknown; Generated(s: TopoDS_Shape): unknown; IsDeleted(s: TopoDS_Shape): boolean }, body: BodyState, shape: TopoDS_Shape, fid: string): string[] {
  const faces = explore(shape, 'TopAbs_FACE');
  const names: (string | null)[] = faces.items.map(() => null);
  const inFaces = bodyFaces(body);
  // untouched original faces
  inFaces.items.forEach((fc, i) => {
    const ri = faces.indexOf(fc);
    if (ri >= 0) names[ri] = body.faceNames[i];
  });
  // offset images of the original faces
  inFaces.items.forEach((fc, i) => {
    for (const kind of ['Modified', 'Generated'] as const) {
      for (const m of historyList(mk as never, kind, fc)) {
        const ri = faces.indexOf(m);
        if (ri >= 0 && names[ri] === null) names[ri] = `${fid}/i:${body.faceNames[i]}`;
        m.delete();
      }
    }
  });
  faces.dispose();
  return fillNames(names, `${fid}/w`);
}

/** Turn a closed shell / solid result into a single positive solid (a new handle, or null). */
function closedSolid(sh: TopoDS_Shape): TopoDS_Shape | null {
  const O = oc();
  let so: TopoDS_Shape | null = null;
  if (shapeType(sh) === 'TopAbs_SOLID') so = sh.Oriented(sh.Orientation());
  else {
    const sx = explore(sh, 'TopAbs_SOLID');
    if (sx.items.length) so = sx.items[0].Oriented(sx.items[0].Orientation());
    sx.dispose();
  }
  if (!so) {
    const shells = explore(sh, 'TopAbs_SHELL');
    if (shells.items.length) {
      const fix = new O.ShapeFix_Solid();
      so = fix.SolidFromShell(O.TopoDS.Shell(shells.items[0]));
      fix.delete();
    }
    shells.dispose();
  }
  if (so && volumeOf(so) < 0) {
    const r = so.Reversed();
    so.delete();
    so = r;
  }
  return so;
}

// ---------- press pull ----------

export function evalPressPull(f: PressPullFeature, st: ModelState, version: string): StepOutput {
  const O = oc();
  if (!f.face) throw new FeatureError('Select a planar face');
  if (!Number.isFinite(f.distance) || Math.abs(f.distance) < 1e-6) throw new FeatureError('Distance must not be zero');
  const r = resolveFaceRef(st.bodies, f.face);
  if (!r) throw new FeatureError('The selected face no longer exists');
  const pl = planeOfFace(r.face);
  if (!pl) throw new FeatureError('Press Pull currently supports planar faces');
  const s = new Scope();
  try {
    const v = scale3(pl.n, f.distance);
    const prism = s.add(new O.BRepPrimAPI_MakePrism(r.face, s.add(new O.gp_Vec(v[0], v[1], v[2])), true, true));
    if (!prism.IsDone()) throw new FeatureError('Press Pull failed');
    let solid = prism.Shape();
    const faces = explore(solid, 'TopAbs_FACE');
    const names: (string | null)[] = faces.items.map(() => null);
    const faceName = f.face.name;
    // side faces from the edges of the face
    const fe = explore(r.face, 'TopAbs_EDGE');
    fe.items.forEach((e, k) => {
      for (const g of historyList(prism as never, 'Generated', e)) {
        const gi = faces.indexOf(g);
        if (gi >= 0 && names[gi] === null) names[gi] = `${f.id}/s:${k}`;
        g.delete();
      }
    });
    fe.dispose();
    // the moved face keeps the original name so references follow it
    const last = prism.LastShape(),
      first = prism.FirstShape();
    const li = faces.indexOf(last),
      fi = faces.indexOf(first);
    // the far cap is where the face ends up, both when pulling (fuse) and pushing (cut)
    if (li >= 0) names[li] = faceName;
    if (fi >= 0) names[fi] = `${f.id}/start`;
    last.delete();
    first.delete();
    faces.dispose();
    if (volumeOf(solid) < 0) {
      const rev = solid.Reversed();
      solid.delete();
      solid = rev;
    }
    const tool: NamedInput = { shape: solid, faceNames: fillNames(names, `${f.id}/n`) };
    const body = r.body;
    // the body's own face is consumed: rename it so the tool's copy wins
    const baseNames = body.faceNames.map((n, i) => (i === r.index ? `${f.id}/old` : n));
    const base: NamedInput = { shape: body.shape, faceNames: baseNames, faces: bodyFaces(body) };
    const res = f.distance > 0 ? runBoolean('fuse', [base], [tool]) : runBoolean('cut', [base], [tool]);
    solid.delete();
    const out = resultBodies(res, body, f.id, version);
    res.faces.dispose();
    const bodies: BodyState[] = [];
    for (const b of st.bodies) {
      if (b.id === body.id) bodies.push(...out);
      else bodies.push(b);
    }
    return { state: withBodies(st, bodies), status: ok(out.length ? undefined : 'The body was removed') };
  } finally {
    s.dispose();
  }
}

// ---------- mirror / pattern (body copies) ----------

interface Placement {
  trsf: (s: Scope) => InstanceType<ReturnType<typeof oc>['gp_Trsf']>;
  tag: string;
}

function copyBody(b: BodyState, p: Placement, fid: string): NamedInput {
  const O = oc();
  const s = new Scope();
  try {
    const tr = s.add(new O.BRepBuilderAPI_Transform(b.shape, p.trsf(s), true, false));
    if (!tr.IsDone()) throw new FeatureError('Transform failed');
    let shape = tr.Shape();
    const faces = explore(shape, 'TopAbs_FACE');
    const names: (string | null)[] = faces.items.map(() => null);
    bodyFaces(b).items.forEach((fc, i) => {
      const m = tr.ModifiedShape(fc);
      const ri = faces.indexOf(m);
      if (ri >= 0) names[ri] = `${fid}/${p.tag}:${b.faceNames[i]}`;
      m.delete();
    });
    faces.dispose();
    if (volumeOf(shape) < 0) {
      const rev = shape.Reversed();
      shape.delete();
      shape = rev;
    }
    return { shape, faceNames: fillNames(names, `${fid}/${p.tag}:n`) };
  } finally {
    s.dispose();
  }
}

/** Add transformed copies of bodies, optionally fused with their source. */
function placeCopies(st: ModelState, bodyIds: string[], placements: Placement[], join: boolean, fid: string, version: string): StepOutput {
  const sources = st.bodies.filter((b) => bodyIds.includes(b.id));
  if (!sources.length) throw new FeatureError(bodyIds.length ? 'The selected bodies no longer exist' : 'Select bodies');
  if (!placements.length) throw new FeatureError('Nothing to copy');
  let bodies = [...st.bodies];
  let bodySeq = st.bodySeq;
  for (const src of sources) {
    const copies = placements.map((p) => copyBody(src, p, fid));
    if (join) {
      const res = runBoolean('fuse', [namedOf(src)], copies);
      copies.forEach((c) => c.shape.delete());
      const out = resultBodies(res, src, fid, version);
      res.faces.dispose();
      const idx = bodies.findIndex((b) => b.id === src.id);
      bodies.splice(idx, 1, ...out);
    } else {
      copies.forEach((c, k) => {
        const id = `${src.id}~${fid}.${k + 1}`;
        bodies.push(newBody(id, `Body${++bodySeq}`, c.shape, c.faceNames, `${version}:${id}`, fid));
      });
    }
  }
  return { state: withBodies(st, bodies, bodySeq), status: ok() };
}

export function evalMirror(f: MirrorFeature, st: ModelState, version: string): StepOutput {
  const O = oc();
  if (!f.plane) throw new FeatureError('Select a mirror plane');
  const pr = resolvePlane(f.plane, st);
  if ('error' in pr) throw new FeatureError(pr.error);
  const fr = pr.frame;
  const placement: Placement = {
    tag: 'm',
    trsf: (s) => {
      const t = s.add(new O.gp_Trsf());
      t.SetMirror(s.add(new O.gp_Ax2(pnt(s, fr.o), s.add(new O.gp_Dir(fr.n[0], fr.n[1], fr.n[2])))));
      return t;
    },
  };
  return placeCopies(st, f.bodies, [placement], f.join, f.id, version);
}

export function patternPlacements(f: PatternFeature, st: ModelState): Placement[] {
  const O = oc();
  const n = Math.floor(f.count);
  if (!(n >= 1) || n > 500) throw new FeatureError('Count must be between 1 and 500');
  const out: Placement[] = [];
  if (f.kind === 'circ') {
    const axis = resolveAxis(f.axis, st);
    if (!Number.isFinite(f.spacing) || Math.abs(f.spacing) < 1e-6) throw new FeatureError('Angle must not be zero');
    const full = Math.abs(Math.abs(f.spacing) - 2 * Math.PI) < 1e-6;
    const step = full ? f.spacing / n : f.spacing / Math.max(1, n - 1);
    for (let k = 1; k < n; k++) {
      out.push({
        tag: `p${k}`,
        trsf: (s) => {
          const t = s.add(new O.gp_Trsf());
          t.SetRotation(ax1(s, axis), step * k);
          return t;
        },
      });
    }
    return out;
  }
  const d1 = resolveAxis(f.axis, st).d;
  const n2 = f.dir2 ? Math.floor(f.count2) : 1;
  if (!(n2 >= 1) || n * n2 > 1000) throw new FeatureError('Too many instances');
  const d2 = f.dir2 ? resolveAxis(f.dir2, st).d : ([0, 0, 0] as V3);
  if (f.dir2 && len3(cross3(d1, d2)) < 1e-6) throw new FeatureError('The two directions must not be parallel');
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n2; j++) {
      if (!i && !j) continue;
      const v = add3(scale3(d1, f.spacing * i), scale3(d2, f.spacing2 * j));
      out.push({
        tag: `p${i}_${j}`,
        trsf: (s) => {
          const t = s.add(new O.gp_Trsf());
          t.SetTranslation(s.add(new O.gp_Vec(v[0], v[1], v[2])));
          return t;
        },
      });
    }
  }
  return out;
}

export function evalPattern(f: PatternFeature, st: ModelState, version: string): StepOutput {
  return placeCopies(st, f.bodies, patternPlacements(f, st), f.join, f.id, version);
}

// ---------- loft ----------

/** Outer boundary wire of a profile face. */
function outerWire(face: TopoDS_Shape): TopoDS_Wire {
  const O = oc();
  return O.BRepTools.OuterWire(asFace(face));
}

export function evalLoft(f: LoftFeature, st: ModelState, version: string, wantTools: boolean): StepOutput {
  const O = oc();
  if (f.profiles.length < 2) throw new FeatureError('Select at least two profiles (one per sketch) in order');
  const warnings: string[] = [];
  const s = new Scope();
  try {
    const mk = s.add(new O.BRepOffsetAPI_ThruSections(true, f.ruled, 1e-6));
    mk.CheckCompatibility(true);
    const sections: { edges: { edge: TopoDS_Shape; key: string }[]; wire: TopoDS_Wire }[] = [];
    let lost = 0;
    let holes = false;
    for (const p of f.profiles) {
      lost += forEachProfileFace([p], st, 0, (built) => {
        const w = outerWire(built.face);
        const wx = explore(built.face, 'TopAbs_WIRE');
        if (wx.items.length > 1) holes = true;
        wx.dispose();
        // own handles to the edges (the built ones are released after this call)
        const edges = built.edges.map((e) => ({ edge: e.edge.Oriented(e.edge.Orientation()), key: e.key }));
        sections.push({ edges, wire: w });
        mk.AddWire(w);
      });
    }
    if (lost) warnings.push(`${lost} profile(s) could not be found`);
    if (holes) warnings.push('Inner loops of loft profiles are ignored');
    if (sections.length < 2) throw new FeatureError('A loft needs at least two valid profiles');
    try {
      mk.Build(s.add(new O.Message_ProgressRange()));
    } catch {
      /* reported below */
    }
    if (!mk.IsDone()) throw new FeatureError('Loft failed: check that the profiles are ordered and do not intersect');
    const solid = mk.Shape();
    const faces = explore(solid, 'TopAbs_FACE');
    const names: (string | null)[] = faces.items.map(() => null);
    sections[0].edges.forEach(({ edge, key }) => {
      try {
        const g = mk.GeneratedFace(edge);
        if (!g.IsNull()) {
          const gi = faces.indexOf(g);
          if (gi >= 0 && names[gi] === null) names[gi] = `${f.id}/s:${key}`;
        }
        g.delete();
      } catch {
        /* edge was re-parametrised by compatibility checks */
      }
    });
    for (const [sh, nm] of [
      [mk.FirstShape(), `${f.id}/start`],
      [mk.LastShape(), `${f.id}/end`],
    ] as const) {
      const i = faces.indexOf(sh);
      if (i >= 0 && names[i] === null) names[i] = nm;
      sh.delete();
    }
    faces.dispose();
    sections.forEach((x) => {
      x.edges.forEach((e) => e.edge.delete());
      x.wire.delete();
    });
    let shape = solid;
    if (volumeOf(solid) < 0) {
      shape = solid.Reversed();
      solid.delete();
    }
    requireValid(shape, 'Loft failed: the result is not a valid solid');
    const tools = [{ shape, names: fillNames(names, `${f.id}/n`) }];
    const toolMeshes = wantTools ? tools.map((t) => meshShape(t.shape)) : undefined;
    const state = applyTools(f.op, f.targets, tools, st, f.id, version, warnings);
    return { state, status: ok(warnings.join('; ') || undefined), toolMeshes };
  } finally {
    s.dispose();
  }
}

// ---------- sweep ----------

function curveEdge(s: Scope, c: Curve2, fr: Frame): TopoDS_Edge {
  const O = oc();
  const P = (t: number) => pnt(s, frameToWorld(fr, curvePoint(c, t)));
  if (c.kind === 'line') return s.add(new O.BRepBuilderAPI_MakeEdge(P(0), P(1)).Edge());
  if (c.kind === 'arc') {
    if (c.closed) {
      const ctr = frameToWorld(fr, c.c);
      const ax = s.add(new O.gp_Ax2(pnt(s, ctr), s.add(new O.gp_Dir(fr.n[0], fr.n[1], fr.n[2])), s.add(new O.gp_Dir(fr.x[0], fr.x[1], fr.x[2]))));
      return s.add(new O.BRepBuilderAPI_MakeEdge(s.add(new O.gp_Circ(ax, c.r))).Edge());
    }
    const arc = s.add(new O.GC_MakeArcOfCircle(P(0), P(0.5), P(1)));
    return s.add(new O.BRepBuilderAPI_MakeEdge(s.add(arc.Value())).Edge());
  }
  const sp = c.s;
  const { knots, mults } = knotsWithMults(sp.knots);
  const poles = s.add(new O.NCollection_Array1_gp_Pnt(1, sp.poles.length));
  sp.poles.forEach((p, k) => {
    const w = frameToWorld(fr, p);
    const gp = new O.gp_Pnt(w[0], w[1], w[2]);
    poles.SetValue(k + 1, gp);
    gp.delete();
  });
  const kn = s.add(new O.NCollection_Array1_double(1, knots.length));
  knots.forEach((k, i) => kn.SetValue(i + 1, k));
  const ml = s.add(new O.NCollection_Array1_int(1, mults.length));
  mults.forEach((m, i) => ml.SetValue(i + 1, m));
  const bs = s.add(new O.Geom_BSplineCurve(poles, kn, ml, sp.degree, false));
  return s.add(new O.BRepBuilderAPI_MakeEdge(bs as never).Edge());
}

/** Wire through the connected visible curves of a path sketch. */
function pathWire(s: Scope, se: SketchEval): TopoDS_Wire {
  const O = oc();
  const curves = curvesFromSketch(se.data);
  if (!curves.length) throw new FeatureError('The path sketch has no curves');
  const list = s.add(new O.NCollection_List_TopoDS_Shape());
  curves.forEach((c) => list.Append(curveEdge(s, c, se.frame)));
  const wb = s.add(new O.BRepBuilderAPI_MakeWire());
  wb.Add(list);
  if (!wb.IsDone()) throw new FeatureError('The path must be one connected chain of curves');
  const w = s.add(wb.Wire());
  const ne = explore(w, 'TopAbs_EDGE');
  const count = ne.items.length;
  ne.dispose();
  if (count !== curves.length) throw new FeatureError('The path must be one connected chain of curves');
  return w;
}

/** Sweep one closed wire along the spine; sharp path corners are mitred. */
function pipeShell(spine: TopoDS_Wire, wire: TopoDS_Shape): { solid: TopoDS_Shape; op: InstanceType<ReturnType<typeof oc>['BRepOffsetAPI_MakePipeShell']> } {
  const O = oc();
  const ps = new O.BRepOffsetAPI_MakePipeShell(spine);
  ps.SetMode(false);
  ps.SetTransitionMode(O.BRepBuilderAPI_TransitionMode.BRepBuilderAPI_RightCorner);
  ps.Add(wire, false, false);
  const pr = new O.Message_ProgressRange();
  try {
    ps.Build(pr);
  } catch {
    /* reported below */
  }
  pr.delete();
  if (!ps.IsDone() || !ps.MakeSolid()) {
    ps.delete();
    throw new FeatureError('Sweep failed: the path may be too sharp or too tight for the profile');
  }
  return { solid: ps.Shape(), op: ps };
}

/** Sweep a profile face (outer loop minus swept inner loops) and name its faces. */
function sweepFace(spine: TopoDS_Wire, built: BuiltFace, fid: string, faceNo: number): ToolSolid {
  const suffix = faceNo ? `.${faceNo}` : '';
  const wires = explore(built.face, 'TopAbs_WIRE');
  const outer = outerWire(built.face);
  const center = centerOfMass(built.face, 'surface');
  const solids: NamedInput[] = [];
  try {
    const loops = [outer, ...wires.items.filter((w) => !w.IsSame(outer))];
    for (const w of loops) {
      const { solid, op } = pipeShell(spine, w);
      const faces = explore(solid, 'TopAbs_FACE');
      const names: (string | null)[] = faces.items.map(() => null);
      for (const { edge, key } of built.edges) {
        for (const g of historyList(op as never, 'Generated', edge)) {
          const gi = faces.indexOf(g);
          if (gi >= 0 && names[gi] === null) names[gi] = `${fid}/s:${key}`;
          g.delete();
        }
      }
      // caps: the one at the profile is the start, the other the end
      const caps = names.map((n, i) => (n === null ? i : -1)).filter((i) => i >= 0);
      const capD = caps.map((i) => dist3(centerOfMass(faces.items[i], 'surface'), center));
      caps.forEach((ci, k) => {
        const isStart = capD[k] === Math.min(...capD);
        names[ci] = `${fid}/${isStart ? 'start' : 'end'}${suffix}${solids.length ? `#${solids.length}` : ''}`;
      });
      faces.dispose();
      op.delete();
      let shape = solid;
      if (volumeOf(solid) < 0) {
        shape = solid.Reversed();
        solid.delete();
      }
      requireValid(shape, 'Sweep failed: the profile intersects itself along the path');
      solids.push({ shape, faceNames: fillNames(names, `${fid}/n`) });
    }
  } finally {
    wires.dispose();
    outer.delete();
  }
  if (solids.length === 1) return { shape: solids[0].shape, names: solids[0].faceNames };
  const res = runBoolean('cut', [solids[0]], solids.slice(1));
  solids.forEach((x) => x.shape.delete());
  const out = { shape: res.shape, names: fillNames(res.names, `${fid}/n`) };
  res.faces.dispose();
  return out;
}

export function evalSweep(f: SweepFeature, st: ModelState, version: string, wantTools: boolean): StepOutput {
  if (!f.profiles.length) throw new FeatureError('Select a profile to sweep');
  if (!f.path) throw new FeatureError('Select a path sketch');
  const pse = st.sketches.get(f.path);
  if (!pse) throw new FeatureError('The path sketch no longer exists');
  const warnings: string[] = [];
  const tools: ToolSolid[] = [];
  const s = new Scope();
  try {
    const spine = pathWire(s, pse);
    const lost = forEachProfileFace(f.profiles, st, 0, (built, _se, faceNo) => {
      tools.push(sweepFace(spine, built, f.id, faceNo));
    });
    if (!tools.length) throw new FeatureError(lost ? 'The selected profile no longer exists in the sketch' : 'Nothing to sweep');
    if (lost) warnings.push(`${lost} profile(s) could not be found`);
  } finally {
    s.dispose();
  }
  const toolMeshes = wantTools ? tools.map((t) => meshShape(t.shape)) : undefined;
  const state = applyTools(f.op, f.targets, tools, st, f.id, version, warnings);
  return { state, status: ok(warnings.join('; ') || undefined), toolMeshes };
}

// ---------- import ----------

/** Solids of a STEP file, one body each. Faces are named by position (the file never changes). */
export function evalImport(f: ImportFeature, st: ModelState, version: string): StepOutput {
  const O = oc();
  const FS = (O as unknown as { FS: { writeFile(p: string, d: string): void; unlink(p: string): void } }).FS;
  const path = `/import_${f.id}.step`;
  FS.writeFile(path, f.data);
  const reader = new O.STEPControl_Reader();
  try {
    const st0 = reader.ReadFile(path) as unknown as string;
    if (st0 !== 'IFSelect_RetDone') throw new FeatureError('The STEP file could not be read');
    reader.TransferRoots(new O.Message_ProgressRange());
    const shape = reader.OneShape();
    let solids = solidsOf(shape).map((x) => x.Oriented(x.Orientation()));
    if (!solids.length) {
      // closed shells (surface models) become solids when possible
      const shells = explore(shape, 'TopAbs_SHELL');
      solids = shells.items.map((sh) => closedSolid(sh)).filter((x): x is TopoDS_Shape => !!x && Math.abs(volumeOf(x)) > 1e-9);
      shells.dispose();
    }
    shape.delete();
    if (!solids.length) throw new FeatureError('The STEP file contains no solid bodies');
    const bodies = [...st.bodies];
    let bodySeq = st.bodySeq;
    solids.forEach((so, k) => {
      let s1 = so;
      if (volumeOf(so) < 0) {
        s1 = so.Reversed();
        so.delete();
      }
      const n = explore(s1, 'TopAbs_FACE');
      const names = n.items.map((_x, i) => `${f.id}/b${k}:${i}`);
      n.dispose();
      const id = k === 0 ? f.id : `${f.id}.${k}`;
      bodies.push(newBody(id, solids.length > 1 ? `${f.name} ${k + 1}` : f.name || `Body${bodySeq + 1}`, s1, names, `${version}:${id}`, f.id));
      bodySeq++;
    });
    return { state: withBodies(st, bodies, bodySeq), status: ok() };
  } finally {
    reader.delete();
    try {
      FS.unlink(path);
    } catch {
      /* already gone */
    }
  }
}

// ---------- move / joint ----------

function placement(m: M34, tag: string): Placement {
  return {
    tag,
    trsf: (s) => {
      const t = s.add(new (oc().gp_Trsf)());
      t.SetValues(m[0], m[1], m[2], m[3], m[4], m[5], m[6], m[7], m[8], m[9], m[10], m[11]);
      return t;
    },
  };
}

/** Transform a body in place: same id and face names, so references keep working. */
export function moveBody(b: BodyState, m: M34, version: string): BodyState {
  const O = oc();
  const s = new Scope();
  try {
    const tr = s.add(new O.BRepBuilderAPI_Transform(b.shape, placement(m, '').trsf(s), true, false));
    if (!tr.IsDone()) throw new FeatureError('Transform failed');
    const shape = tr.Shape();
    const faces = explore(shape, 'TopAbs_FACE');
    const names: (string | null)[] = faces.items.map(() => null);
    bodyFaces(b).items.forEach((fc, i) => {
      const mfc = tr.ModifiedShape(fc);
      const ri = faces.indexOf(mfc);
      if (ri >= 0) names[ri] = b.faceNames[i];
      mfc.delete();
    });
    faces.dispose();
    const nb = newBody(b.id, b.name, shape, fillNames(names, `${b.id}/mv`), `${version}:${b.id}`, b.creator, b);
    if (b.xf) nb.xf = mMul(m, b.xf);
    return nb;
  } finally {
    s.dispose();
  }
}

/** A component and everything nested below it. */
export function compSubtree(st: ModelState, comp: string): Set<string> {
  const out = new Set<string>([comp]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const c of st.comps.values()) {
      if (c.parent && out.has(c.parent) && !out.has(c.id)) {
        out.add(c.id);
        grew = true;
      }
    }
  }
  return out;
}

/**
 * Bodies that move rigidly with the given ones: a body of a component brings
 * the whole component (and its sub-assemblies) along.
 */
export function rigidSet(st: ModelState, bodyIds: string[]): { bodies: Set<string>; comps: Set<string> } {
  const comps = new Set<string>();
  const bodies = new Set<string>();
  for (const id of bodyIds) {
    const b = st.bodies.find((x) => x.id === id);
    if (!b) continue;
    bodies.add(b.id);
    if (b.comp) for (const c of compSubtree(st, b.comp)) comps.add(c);
  }
  for (const b of st.bodies) if (b.comp && comps.has(b.comp)) bodies.add(b.id);
  return { bodies, comps };
}

/** Apply a rigid motion to a set of bodies and the components they belong to. */
function moveRigid(st: ModelState, set: { bodies: Set<string>; comps: Set<string> }, m: M34, version: string): ModelState {
  const moved = new Map<string, BodyState>();
  for (const b of st.bodies) if (set.bodies.has(b.id)) moved.set(b.id, moveBody(b, m, version));
  let comps = st.comps;
  if (set.comps.size) {
    comps = new Map(st.comps);
    for (const id of set.comps) {
      const c = comps.get(id);
      if (c) comps.set(id, { ...c, xf: mMul(m, c.xf) });
    }
  }
  return { ...withBodies(st, st.bodies.map((b) => moved.get(b.id) ?? b)), comps };
}

export function evalMove(f: MoveFeature, st: ModelState, version: string): StepOutput {
  const targets = st.bodies.filter((b) => f.bodies.includes(b.id));
  if (!targets.length) throw new FeatureError(f.bodies.length ? 'The selected bodies no longer exist' : 'Select bodies to move');
  let m = M_ID;
  if (f.axis && Math.abs(f.angle) > 1e-12) {
    const ax = resolveAxis(f.axis, st);
    m = mRot(ax.o, ax.d, f.angle);
  }
  m = mMul(mTrans(f.translate), m);
  const set = rigidSet(st, f.bodies);
  if (f.copy) return placeCopies(st, [...set.bodies], [placement(m, 'c')], false, f.id, version);
  return { state: moveRigid(st, set, m, version), status: ok() };
}

interface SnapFrame {
  body: BodyState;
  o: V3;
  z: V3;
}

/** Joint origin + direction of a face (plane: centroid / normal; cylinder: axis) or an edge. */
export function resolveSnap(sn: JointSnap | null, st: ModelState, what: string): SnapFrame {
  if (!sn) throw new FeatureError(`Select the ${what} snap: a face or a circular edge`);
  if (sn.kind === 'face') {
    const r = resolveFaceRef(st.bodies, sn.face);
    if (!r) throw new FeatureError(`The ${what} face no longer exists`);
    const pl = planeOfFace(r.face);
    if (pl) return { body: r.body, o: centerOfMass(r.face, 'surface'), z: norm3(pl.n) };
    const O = oc();
    const sa = new O.BRepAdaptor_Surface(r.face, true);
    try {
      if ((sa.GetType() as unknown as string) !== 'GeomAbs_Cylinder') throw new FeatureError(`The ${what} face must be planar or cylindrical`);
      const cy = sa.Cylinder();
      const ax = cy.Axis();
      const l = ax.Location(),
        d = ax.Direction();
      const o: V3 = [l.X(), l.Y(), l.Z()],
        z: V3 = [d.X(), d.Y(), d.Z()];
      [l, d, ax, cy].forEach((x) => x.delete());
      // axis point level with the face centre
      const c = centerOfMass(r.face, 'surface');
      return { body: r.body, o: add3(o, scale3(z, dot3(sub3(c, o), z))), z: norm3(z) };
    } finally {
      sa.delete();
    }
  }
  const r = resolveEdgeRef(st.bodies, sn.edge);
  if (!r) throw new FeatureError(`The ${what} edge no longer exists`);
  const c = edgeCurveInfo(r.edge);
  if (c.type === 'circle') return { body: r.body, o: c.c, z: norm3(c.n) };
  if (c.type === 'line') return { body: r.body, o: scale3(add3(c.a, c.b), 0.5), z: norm3(sub3(c.b, c.a)) };
  throw new FeatureError(`The ${what} edge must be straight or circular`);
}

/** Transform that brings the moving snap onto the fixed one, then applies the joint values. */
export function jointMatrix(mov: { o: V3; z: V3 }, fix: { o: V3; z: V3 }, f: Pick<JointFeature, 'angle' | 'offset' | 'flip'>): M34 {
  const target = f.flip ? fix.z : scale3(fix.z, -1);
  let m = mMul(mTrans(sub3(fix.o, mov.o)), mAlign(mov.o, mov.z, target));
  m = mMul(mRot(fix.o, fix.z, f.angle), m);
  return mMul(mTrans(scale3(fix.z, f.offset)), m);
}

export function evalJoint(f: JointFeature, st: ModelState, version: string): StepOutput {
  const mov = resolveSnap(f.moving, st, 'moving');
  const fix = resolveSnap(f.fixed, st, 'fixed');
  if (mov.body === fix.body) throw new FeatureError('Pick snaps on two different bodies');
  // the whole moving component (with its sub-assemblies) follows the snap
  const set = rigidSet(st, [mov.body.id]);
  if (set.bodies.has(fix.body.id)) throw new FeatureError('Both snaps are on the same component: pick the fixed snap on another part');
  const m = jointMatrix(mov, fix, f);
  // sanity: the snap origin landed on the target
  const landed = mApply(m, mov.o);
  const warn = dist3(landed, add3(fix.o, scale3(fix.z, f.offset))) > 1e-6 ? 'Joint could not be solved exactly' : undefined;
  return { state: moveRigid(st, set, m, version), status: ok(warn) };
}
