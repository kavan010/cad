import type { TopoDS_Edge, TopoDS_Face, TopoDS_Shape } from 'replicad-opencascadejs';
import { dist3, offsetFrame, type Frame, type V3 } from '../core/math';
import type { BooleanOp, ChamferFeature, CombineFeature, ExtrudeFeature, FilletFeature, PlaneFeature, ProfileRef, SketchFeature } from '../doc/types';
import type { BodyMesh, FeatureStatus as Status } from './protocol';
import { meshShape } from './mesh';
import { matchProfile, unionRegions } from '../sketch/regions';
import {
  bodyBBox,
  bodyEdges,
  bodyFaces,
  fillNames,
  historyList,
  namesForSubShape,
  propagateNames,
  resolveEdgeRef,
  resolveFaceRef,
  type BodyState,
  type NamedInput,
} from './naming';
import { buildProfileFace, evaluateSketch, planeOfFace, resolvePlane, sketchArrangement, type BuiltFace, type ModelState, type SketchEval } from './model';
import { asEdge, asFace, bboxOf, bboxOverlap, explore, oc, Scope, shapeDistance, shapeType, solidsOf, volumeOf } from './occ';

export interface StepOutput {
  state: ModelState;
  status: Status;
  /** Meshes of the tool bodies (live preview of cuts/joins). */
  toolMeshes?: BodyMesh[];
}

export class FeatureError extends Error {}

export const ok = (message?: string): Status => (message ? { state: 'warning', message } : { state: 'ok' });

/** `from`: the body this one replaces (keeps component membership and appearance). */
export function newBody(id: string, name: string, shape: TopoDS_Shape, faceNames: string[], version: string, creator: string, from?: BodyState): BodyState {
  const b: BodyState = { id, name, shape, faceNames, version, creator, refs: 0 };
  if (from) {
    if (from.comp) b.comp = from.comp;
    if (from.xf) b.xf = from.xf;
    if (from.color) b.color = from.color;
    if (from.material) b.material = from.material;
  }
  return b;
}

export const withBodies = (st: ModelState, bodies: BodyState[], bodySeq = st.bodySeq): ModelState => ({ ...st, bodies, bodySeq });

// ---------- sketch ----------

export function evalSketch(f: SketchFeature, st: ModelState): StepOutput {
  const pr = resolvePlane(f.plane, st);
  let status: Status = { state: 'ok' };
  let frame: Frame;
  if ('error' in pr) {
    status = { state: 'error', message: pr.error };
    frame = { o: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0], n: [0, 0, 1] };
  } else frame = pr.frame;
  const se = evaluateSketch(f.id, f.data, frame, st);
  if (status.state === 'ok') {
    if (se.broken.length) status = { state: 'warning', message: `${se.broken.length} projected reference(s) could not be found` };
    else if (!se.solve.ok) status = { state: 'warning', message: 'Sketch has conflicting constraints' };
  }
  const sketches = new Map(st.sketches);
  sketches.set(f.id, se);
  return { state: { ...st, sketches }, status };
}

// ---------- planes ----------

export function evalPlane(f: PlaneFeature, st: ModelState): StepOutput {
  const pr = resolvePlane(f.ref, st);
  if ('error' in pr) throw new FeatureError(pr.error);
  const planes = new Map(st.planes);
  planes.set(f.id, offsetFrame(pr.frame, f.offset));
  return { state: { ...st, planes }, status: ok() };
}

// ---------- booleans ----------

export type BoolKind = 'fuse' | 'cut' | 'common';

export interface BoolResult {
  shape: TopoDS_Shape;
  faces: ReturnType<typeof explore>;
  names: (string | null)[];
}

export function runBoolean(kind: BoolKind, args: NamedInput[], tools: NamedInput[]): BoolResult {
  const O = oc();
  const s = new Scope();
  try {
    const al = s.add(new O.NCollection_List_TopoDS_Shape());
    args.forEach((a) => al.Append(a.shape));
    const tl = s.add(new O.NCollection_List_TopoDS_Shape());
    tools.forEach((t) => tl.Append(t.shape));
    const op = s.add(kind === 'fuse' ? new O.BRepAlgoAPI_Fuse() : kind === 'cut' ? new O.BRepAlgoAPI_Cut() : new O.BRepAlgoAPI_Common());
    op.SetArguments(al);
    op.SetTools(tl);
    op.SetRunParallel(false);
    const pr = s.add(new O.Message_ProgressRange());
    op.Build(pr);
    if (!op.IsDone() || op.HasErrors()) throw new FeatureError('Boolean operation failed');
    op.SimplifyResult(true, true, 1e-7);
    const shape = op.Shape();
    const { faces, names } = propagateNames(op as never, [...args, ...tools], shape);
    return { shape, faces, names };
  } finally {
    s.dispose();
  }
}

export const namedOf = (b: BodyState): NamedInput => ({ shape: b.shape, faceNames: b.faceNames, faces: bodyFaces(b) });

/** Split a boolean result into bodies (largest solid keeps the id). */
export function resultBodies(res: BoolResult, base: BodyState, fid: string, version: string): BodyState[] {
  const all = solidsOf(res.shape);
  const solids: TopoDS_Shape[] = [];
  for (const so of all) {
    if (volumeOf(so) > 1e-9) solids.push(so);
    else if (so !== res.shape) so.delete();
  }
  // the compound wrapper is not owned by any body
  if (!solids.includes(res.shape)) res.shape.delete();
  if (!solids.length) return [];
  const vols = solids.map((so) => volumeOf(so));
  const order = solids.map((_, i) => i).sort((a, b) => vols[b] - vols[a]);
  return order.map((si, k) => {
    const so = solids[si];
    const names = namesForSubShape(so, res.faces, res.names, `${fid}/x`);
    const id = k === 0 ? base.id : `${base.id}~${fid}.${k}`;
    const name = k === 0 ? base.name : `${base.name} (${k + 1})`;
    return newBody(id, name, so, names, `${version}:${id}`, base.creator, k === 0 ? base : undefined);
  });
}

// ---------- profiles -> tool solids ----------

/**
 * Build OCCT faces for the referenced sketch regions (regions of one sketch
 * that touch are merged). Calls `each` per face and disposes it afterwards.
 * Returns the number of profiles that could not be found.
 */
export function forEachProfileFace(
  profiles: ProfileRef[],
  st: ModelState,
  offset: number,
  each: (built: BuiltFace, se: SketchEval, faceNo: number) => void,
): number {
  const bySketch = new Map<string, ProfileRef[]>();
  for (const p of profiles) {
    if (!bySketch.has(p.sketch)) bySketch.set(p.sketch, []);
    bySketch.get(p.sketch)!.push(p);
  }
  let lost = 0;
  let faceNo = 0;
  for (const [sid, refs] of bySketch) {
    const se = st.sketches.get(sid);
    if (!se) {
      lost += refs.length;
      continue;
    }
    const arr = sketchArrangement(se);
    const idx = new Set<number>();
    for (const r of refs) {
      const m = matchProfile(arr.regions, r);
      if (m) idx.add(m.index);
      else lost++;
    }
    if (!idx.size) continue;
    for (const mf of unionRegions(arr, [...idx])) {
      const built = buildProfileFace(arr, mf, se.frame, offset, new Map());
      try {
        each(built, se, faceNo);
      } finally {
        built.face.delete();
        built.edges.forEach((e) => e.edge.delete());
      }
      faceNo++;
    }
  }
  return lost;
}

interface SweepHistory {
  Generated(s: TopoDS_Shape): unknown;
  IsDeleted(s: TopoDS_Shape): boolean;
  Modified(s: TopoDS_Shape): unknown;
  FirstShape(): TopoDS_Shape;
  LastShape(): TopoDS_Shape;
}

/** Name the faces of a swept profile (prism / revolve / pipe) and orient the solid. */
export function sweptTool(op: SweepHistory, solid: TopoDS_Shape, built: BuiltFace, fid: string, faceNo: number): ToolSolid {
  const faces = explore(solid, 'TopAbs_FACE');
  const names: (string | null)[] = faces.items.map(() => null);
  const suffix = faceNo ? `.${faceNo}` : '';
  for (const { edge, key } of built.edges) {
    for (const g of historyList(op as never, 'Generated', edge)) {
      const gi = faces.indexOf(g);
      if (gi >= 0 && names[gi] === null) names[gi] = `${fid}/s:${key}`;
      g.delete();
    }
  }
  for (const [shape, nm] of [
    [op.FirstShape(), `${fid}/start${suffix}`],
    [op.LastShape(), `${fid}/end${suffix}`],
  ] as const) {
    if (shapeType(shape) === 'TopAbs_FACE') {
      const i = faces.indexOf(shape);
      if (i >= 0 && names[i] === null) names[i] = nm;
    }
    shape.delete();
  }
  faces.dispose();
  // a reversed-orientation profile face yields an inside-out solid
  if (volumeOf(solid) < 0) {
    const rev = solid.Reversed();
    solid.delete();
    return { shape: rev, names: fillNames(names, `${fid}/n`) };
  }
  return { shape: solid, names: fillNames(names, `${fid}/n`) };
}

// ---------- extrude ----------

export interface ToolSolid {
  shape: TopoDS_Shape;
  names: string[];
}

function extrudeTools(f: ExtrudeFeature, st: ModelState, fid: string, warnings: string[]): ToolSolid[] {
  const O = oc();
  if (!f.profiles.length && !f.faces?.length) throw new FeatureError('Select a profile or a planar face to extrude');
  // extent
  let big = 1000;
  for (const b of st.bodies) {
    const bb = bodyBBox(b);
    big = Math.max(big, 2 * (Math.max(...bb[0].map(Math.abs), ...bb[1].map(Math.abs)) * 2 + dist3(bb[0], bb[1])));
  }
  let start: number, L: number;
  if (f.extent === 'all') {
    if (f.side === 'one') {
      start = 0;
      L = (f.distance < 0 ? -1 : 1) * big;
    } else {
      start = -big;
      L = 2 * big;
    }
  } else if (f.side === 'one') {
    start = 0;
    L = f.distance;
  } else if (f.side === 'symmetric') {
    start = -Math.abs(f.distance) / 2;
    L = Math.abs(f.distance);
  } else {
    start = -f.distance2;
    L = f.distance + f.distance2;
  }
  if (!Number.isFinite(L) || Math.abs(L) < 1e-6) throw new FeatureError('Extrude distance must not be zero');

  const tools: ToolSolid[] = [];
  let lost = forEachProfileFace(f.profiles, st, start, (built, se, faceNo) => {
    const s = new Scope();
    try {
      const v = s.add(new O.gp_Vec(se.frame.n[0] * L, se.frame.n[1] * L, se.frame.n[2] * L));
      const prism = s.add(new O.BRepPrimAPI_MakePrism(built.face, v, false, true));
      if (!prism.IsDone()) throw new FeatureError('Extrusion failed');
      tools.push(sweptTool(prism as never, prism.Shape(), built, fid, faceNo));
    } finally {
      s.dispose();
    }
  });
  // planar body faces extrude along their own outward normal
  let faceNo = tools.length;
  for (const ref of f.faces ?? []) {
    const r = resolveFaceRef(st.bodies, ref);
    const pl = r && planeOfFace(r.face);
    if (!r || !pl) {
      lost++;
      continue;
    }
    const topo = bodyEdges(r.body);
    const fe = explore(r.face, 'TopAbs_EDGE');
    const s = new Scope();
    try {
      // name side faces after the neighbouring face across each edge (stable)
      let face: TopoDS_Shape = r.face;
      let edges = fe.items.map((e, i) => {
        const ti = topo.edges.indexOf(e);
        return { edge: e as TopoDS_Edge, key: ti >= 0 ? `${ref.name}>${topo.names[ti]}` : `${ref.name}>e${i}` };
      });
      if (Math.abs(start) > 1e-12) {
        const t = s.add(new O.gp_Trsf());
        t.SetTranslation(s.add(new O.gp_Vec(pl.n[0] * start, pl.n[1] * start, pl.n[2] * start)));
        const tr = s.add(new O.BRepBuilderAPI_Transform(r.face, t, true, false));
        face = s.add(tr.Shape());
        edges = edges.map((x) => ({ edge: s.add(tr.ModifiedShape(x.edge)) as TopoDS_Edge, key: x.key }));
      }
      const v = s.add(new O.gp_Vec(pl.n[0] * L, pl.n[1] * L, pl.n[2] * L));
      const prism = s.add(new O.BRepPrimAPI_MakePrism(face, v, false, true));
      if (!prism.IsDone()) throw new FeatureError('Extrusion failed');
      tools.push(sweptTool(prism as never, prism.Shape(), { face: face as TopoDS_Face, edges }, fid, faceNo++));
    } finally {
      s.dispose();
      fe.dispose();
    }
  }
  if (!tools.length) throw new FeatureError(lost ? 'The selected profile or face no longer exists' : 'Nothing to extrude');
  if (lost) warnings.push(`${lost} profile(s) or face(s) could not be found`);
  return tools;
}

export function touching(a: TopoDS_Shape, b: BodyState): boolean {
  if (!bboxOverlap(bboxOf(a), bodyBBox(b), 1e-6)) return false;
  return shapeDistance(a, b.shape) < 1e-6;
}

export function evalExtrude(f: ExtrudeFeature, st: ModelState, version: string, wantTools: boolean): StepOutput {
  const warnings: string[] = [];
  const tools = extrudeTools(f, st, f.id, warnings);
  const toolMeshes = wantTools ? tools.map((t) => meshShape(t.shape)) : undefined;
  const state = applyTools(f.op, f.targets, tools, st, f.id, version, warnings);
  return { state, status: ok(warnings.join('; ') || undefined), toolMeshes };
}

/**
 * Combine feature tool solids with the model: new bodies, or join / cut /
 * intersect with the explicit targets (null = every body the tool touches).
 * Takes ownership of the tool shapes.
 */
export function applyTools(op: BooleanOp, targetIds: string[] | null, tools: ToolSolid[], st: ModelState, fid: string, version: string, warnings: string[]): ModelState {
  let bodies = [...st.bodies];
  let bodySeq = st.bodySeq;
  if (!tools.length) throw new FeatureError('Nothing to build');

  if (op === 'new') {
    tools.forEach((t, k) => {
      const id = k === 0 ? fid : `${fid}.${k}`;
      bodies.push(newBody(id, `Body${++bodySeq}`, t.shape, t.names, `${version}:${id}`, fid));
    });
    return withBodies(st, bodies, bodySeq);
  }

  // single tool solid for the boolean
  let toolShape: TopoDS_Shape;
  let toolNames: string[];
  if (tools.length === 1) {
    toolShape = tools[0].shape;
    toolNames = tools[0].names;
  } else {
    const r = runBoolean('fuse', [{ shape: tools[0].shape, faceNames: tools[0].names }], tools.slice(1).map((t) => ({ shape: t.shape, faceNames: t.names })));
    toolShape = r.shape;
    toolNames = fillNames(r.names, `${fid}/u`);
    r.faces.dispose();
    tools.forEach((t) => t.shape.delete());
  }
  const tool: NamedInput = { shape: toolShape, faceNames: toolNames };
  let toolOwned = false;
  try {
    const explicit = targetIds;
    const candidates = explicit ? bodies.filter((b) => explicit.includes(b.id)) : bodies;
    if (explicit && candidates.length < explicit.length) warnings.push('Some target bodies no longer exist');

    if (op === 'join') {
      const targets = candidates.filter((b) => (explicit ? true : touching(toolShape, b)));
      if (!targets.length) {
        if (explicit) warnings.push('The selected bodies are not touched: created a new body');
        bodies.push(newBody(fid, `Body${++bodySeq}`, toolShape, toolNames, `${version}:${fid}`, fid));
        toolOwned = true;
        return withBodies(st, bodies, bodySeq);
      }
      const res = runBoolean('fuse', targets.map(namedOf), [tool]);
      const out = resultBodies(res, targets[0], fid, version);
      res.faces.dispose();
      const tset = new Set(targets.map((t) => t.id));
      const idx = bodies.findIndex((b) => tset.has(b.id));
      bodies = bodies.filter((b) => !tset.has(b.id));
      bodies.splice(Math.max(0, Math.min(idx, bodies.length)), 0, ...out);
      return withBodies(st, bodies, bodySeq);
    }

    // cut / intersect
    const toolBox = bboxOf(toolShape);
    let affected = 0;
    const next: BodyState[] = [];
    for (const b of bodies) {
      const isCand = candidates.includes(b);
      const overlaps = bboxOverlap(toolBox, bodyBBox(b), 1e-6);
      if (!isCand || !overlaps) {
        if (op === 'intersect' && isCand && explicit) {
          affected++; // an explicit target outside the tool vanishes
          continue;
        }
        next.push(b);
        continue;
      }
      const res = runBoolean(op === 'cut' ? 'cut' : 'common', [namedOf(b)], [tool]);
      const before = volumeOf(b.shape);
      const after = volumeOf(res.shape);
      if (Math.abs(before - after) < 1e-9 * Math.max(1, before)) {
        res.faces.dispose();
        res.shape.delete();
        next.push(b);
        continue;
      }
      affected++;
      next.push(...resultBodies(res, b, fid, version));
      res.faces.dispose();
    }
    if (!affected) warnings.push(op === 'cut' ? 'The cut does not intersect any body' : 'The intersection does not touch any body');
    return withBodies(st, next, bodySeq);
  } finally {
    if (!toolOwned) toolShape.delete();
  }
}

// ---------- fillet / chamfer ----------

function edgeTangentAt(e: TopoDS_Edge, vtx: TopoDS_Shape): V3 | null {
  const O = oc();
  try {
    const v = O.TopoDS.Vertex(vtx);
    const t = O.BRep_Tool.Parameter(v, e);
    const ad = new O.BRepAdaptor_Curve(e);
    const p = new O.gp_Pnt();
    const d = new O.gp_Vec();
    ad.D1(t, p, d);
    const out: V3 = [d.X(), d.Y(), d.Z()];
    p.delete();
    d.delete();
    ad.delete();
    const l = Math.hypot(out[0], out[1], out[2]);
    return l > 1e-12 ? [out[0] / l, out[1] / l, out[2] / l] : null;
  } catch {
    return null;
  }
}

/** Expand edges along tangent-continuous neighbours. */
function tangentChain(b: BodyState, start: number[]): number[] {
  const t = bodyEdges(b);
  const set = new Set(start);
  const queue = [...start];
  while (queue.length) {
    const e = queue.pop()!;
    for (const vi of t.edgeVerts[e]) {
      const v = t.verts.items[vi];
      const te = edgeTangentAt(asEdge(t.edges.items[e]), v);
      if (!te) continue;
      for (const e2 of t.vertEdges[vi]) {
        if (set.has(e2) || t.adj[e2].length !== 2) continue;
        const t2 = edgeTangentAt(asEdge(t.edges.items[e2]), v);
        if (!t2) continue;
        const cr = Math.hypot(te[1] * t2[2] - te[2] * t2[1], te[2] * t2[0] - te[0] * t2[2], te[0] * t2[1] - te[1] * t2[0]);
        if (cr < Math.sin((1 * Math.PI) / 180)) {
          set.add(e2);
          queue.push(e2);
        }
      }
    }
  }
  return [...set];
}

interface EdgeGroup {
  body: BodyState;
  edges: number[];
}

function groupEdges(st: ModelState, refs: FilletFeature['edges'], chain: boolean, warnings: string[]): EdgeGroup[] {
  if (!refs.length) throw new FeatureError('Select at least one edge');
  const groups = new Map<string, EdgeGroup>();
  let lost = 0;
  for (const r of refs) {
    const res = resolveEdgeRef(st.bodies, r);
    if (!res) {
      lost++;
      continue;
    }
    let g = groups.get(res.body.id);
    if (!g) groups.set(res.body.id, (g = { body: res.body, edges: [] }));
    if (!g.edges.includes(res.index)) g.edges.push(res.index);
  }
  if (!groups.size) throw new FeatureError('The selected edges no longer exist');
  if (lost) warnings.push(`${lost} edge(s) could not be found`);
  const out = [...groups.values()];
  if (chain) for (const g of out) g.edges = tangentChain(g.body, g.edges);
  return out;
}

function applyEdgeOp(kind: 'fillet' | 'chamfer', f: FilletFeature | ChamferFeature, st: ModelState, version: string): StepOutput {
  const O = oc();
  const warnings: string[] = [];
  const groups = groupEdges(st, f.edges, f.tangentChain, warnings);
  const replaced = new Map<string, BodyState>();
  for (const g of groups) {
    const s = new Scope();
    try {
      const topo = bodyEdges(g.body);
      const mk =
        kind === 'fillet'
          ? s.add(new O.BRepFilletAPI_MakeFillet(g.body.shape, O.ChFi3d_FilletShape.ChFi3d_Rational))
          : s.add(new O.BRepFilletAPI_MakeChamfer(g.body.shape));
      for (const ei of g.edges) {
        const edge = asEdge(topo.edges.items[ei]);
        if (kind === 'fillet') {
          const ff = f as FilletFeature;
          if (!(ff.radius > 0)) throw new FeatureError('Radius must be greater than zero');
          (mk as InstanceType<typeof O.BRepFilletAPI_MakeFillet>).Add(ff.radius, edge);
        } else {
          const cf = f as ChamferFeature;
          if (!(cf.distance > 0) || (cf.mode === 'two' && !(cf.distance2 > 0))) throw new FeatureError('Distance must be greater than zero');
          const mc = mk as InstanceType<typeof O.BRepFilletAPI_MakeChamfer>;
          if (cf.mode === 'equal') mc.Add(cf.distance, edge);
          else {
            const adj = topo.adj[ei];
            const faceIdx = adj[cf.flip && adj.length > 1 ? 1 : 0];
            const face: TopoDS_Face = asFace(bodyFaces(g.body).items[faceIdx]);
            mc.Add(cf.distance, cf.distance2, edge, face);
          }
        }
      }
      const pr = s.add(new O.Message_ProgressRange());
      try {
        mk.Build(pr);
      } catch {
        /* reported below */
      }
      if (!mk.IsDone()) {
        throw new FeatureError(
          kind === 'fillet'
            ? 'Fillet could not be computed: the radius is probably too large for the selected edges'
            : 'Chamfer could not be computed: the distance is probably too large for the selected edges',
        );
      }
      const shape = mk.Shape();
      const { faces, names } = propagateNames(mk as never, [namedOf(g.body)], shape);
      for (const ei of g.edges) {
        const en = topo.names[ei];
        let k = 0;
        for (const gen of historyList(mk as never, 'Generated', topo.edges.items[ei])) {
          const gi = faces.indexOf(gen);
          if (gi >= 0 && names[gi] === null) names[gi] = `${f.id}/${kind === 'fillet' ? 'f' : 'c'}:${en}${k ? '#' + k : ''}`;
          k++;
          gen.delete();
        }
      }
      faces.dispose();
      const solids = solidsOf(shape);
      const finalShape = solids.length === 1 && shapeType(shape) !== 'TopAbs_SOLID' ? solids[0] : shape;
      if (finalShape !== shape) {
        // re-derive names for the inner solid
        const fx = explore(shape, 'TopAbs_FACE');
        const nm = namesForSubShape(finalShape, fx, names, `${f.id}/b`);
        fx.dispose();
        shape.delete();
        replaced.set(g.body.id, newBody(g.body.id, g.body.name, finalShape, nm, `${version}:${g.body.id}`, g.body.creator, g.body));
      } else {
        replaced.set(g.body.id, newBody(g.body.id, g.body.name, shape, fillNames(names, `${f.id}/b`), `${version}:${g.body.id}`, g.body.creator, g.body));
      }
    } finally {
      s.dispose();
    }
  }
  const bodies = st.bodies.map((b) => replaced.get(b.id) ?? b);
  return { state: withBodies(st, bodies), status: ok(warnings.join('; ') || undefined) };
}

export const evalFillet = (f: FilletFeature, st: ModelState, version: string) => applyEdgeOp('fillet', f, st, version);
export const evalChamfer = (f: ChamferFeature, st: ModelState, version: string) => applyEdgeOp('chamfer', f, st, version);

// ---------- combine ----------

export function evalCombine(f: CombineFeature, st: ModelState, version: string): StepOutput {
  const target = st.bodies.find((b) => b.id === f.target);
  if (!target) throw new FeatureError('Select a target body');
  const tools = st.bodies.filter((b) => f.tools.includes(b.id) && b.id !== target.id);
  if (!tools.length) throw new FeatureError('Select at least one tool body');
  const res = runBoolean(f.op === 'join' ? 'fuse' : f.op === 'cut' ? 'cut' : 'common', [namedOf(target)], tools.map(namedOf));
  const out = resultBodies(res, target, f.id, version);
  res.faces.dispose();
  const toolIds = new Set(tools.map((t) => t.id));
  const bodies: BodyState[] = [];
  for (const b of st.bodies) {
    if (b.id === target.id) bodies.push(...out);
    else if (toolIds.has(b.id) && !f.keepTools) continue;
    else bodies.push(b);
  }
  const msg = out.length === 0 ? 'The result is empty: the target body was removed' : undefined;
  return { state: withBodies(st, bodies), status: ok(msg) };
}

