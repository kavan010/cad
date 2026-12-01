import type { TopoDS_Edge, TopoDS_Shape, TopoDS_Wire } from 'replicad-opencascadejs';
import { add3, cross3, scale3, type V2, type V3 } from '../core/math';
import { axisVec, isIdentity, M_ID, mMul, placementMatrix, type M34 } from '../core/xform';
import type { ComponentFeature, ComponentNode, EmbeddedDesign } from '../doc/types';
import { decodeText } from '../exchange/codec';
import { decodeMeshes, meshStats, type MeshObject } from '../exchange/mesh';
import { flattenInstances, matchSolidsToInstances, readStepStructure } from '../exchange/stepStructure';
import type { Axis, Shape2, Solid } from '../library/types';
import { FeatureError, newBody, ok, withBodies, type StepOutput } from './features';
import { hashObject } from '../core/ids';
import type { CompState, ModelState } from './model';
import type { BodyState } from './naming';
import { explore, oc, safeDelete, Scope, solidsOf, volumeOf } from './occ';
import { readIgesShapes } from './iges';

// ---------------------------------------------------------------------------
// Component features: library parts (generated from recipes), imported files
// (STEP / BREP / meshes, with assembly structure) and embedded designs. Each
// component registers itself (and sub-assembly nodes) in the model's
// component tree; its bodies carry the component id so they move together.
// ---------------------------------------------------------------------------

type OC = ReturnType<typeof oc>;

// ---------- recipe -> B-rep ----------

/** Profile-plane frame for an extrusion / lathe axis: u x v = n. */
function axisFrame(ax: Axis | undefined): { u: V3; v: V3; n: V3 } {
  const n = axisVec(ax);
  switch (ax) {
    case 'x':
      return { u: [0, 1, 0], v: [0, 0, 1], n };
    case '-x':
      return { u: [0, 1, 0], v: [0, 0, -1], n };
    case 'y':
      return { u: [0, 0, 1], v: [1, 0, 0], n };
    case '-y':
      return { u: [0, 0, 1], v: [-1, 0, 0], n };
    case '-z':
      return { u: [1, 0, 0], v: [0, -1, 0], n };
    default:
      return { u: [1, 0, 0], v: [0, 1, 0], n };
  }
}

type Seg = { line: [V2, V2] } | { arc: [V2, V2, V2] } | { circle: { c: V2; r: number } };

function shapeSegments(sh: Shape2): Seg[] {
  switch (sh.k) {
    case 'circle':
      return [{ circle: { c: [sh.x ?? 0, sh.y ?? 0], r: sh.d / 2 } }];
    case 'hex': {
      const R = sh.af / Math.sqrt(3);
      const pts: V2[] = [];
      for (let i = 0; i < 6; i++) {
        const a = (i * Math.PI) / 3 + Math.PI / 6;
        pts.push([(sh.x ?? 0) + R * Math.cos(a), (sh.y ?? 0) + R * Math.sin(a)]);
      }
      return polySegs(pts);
    }
    case 'poly':
      return polySegs(sh.pts);
    case 'rect': {
      const x0 = sh.c ? (sh.x ?? 0) - sh.w / 2 : (sh.x ?? 0);
      const y0 = sh.c ? (sh.y ?? 0) - sh.h / 2 : (sh.y ?? 0);
      const x1 = x0 + sh.w,
        y1 = y0 + sh.h;
      const r = Math.min(sh.r ?? 0, sh.w / 2 - 1e-6, sh.h / 2 - 1e-6);
      if (!(r > 1e-6)) return polySegs([[x0, y0], [x1, y0], [x1, y1], [x0, y1]]);
      const k = r * (1 - Math.SQRT1_2);
      return [
        { line: [[x0 + r, y0], [x1 - r, y0]] },
        { arc: [[x1 - r, y0], [x1 - k, y0 + k], [x1, y0 + r]] },
        { line: [[x1, y0 + r], [x1, y1 - r]] },
        { arc: [[x1, y1 - r], [x1 - k, y1 - k], [x1 - r, y1]] },
        { line: [[x1 - r, y1], [x0 + r, y1]] },
        { arc: [[x0 + r, y1], [x0 + k, y1 - k], [x0, y1 - r]] },
        { line: [[x0, y1 - r], [x0, y0 + r]] },
        { arc: [[x0, y0 + r], [x0 + k, y0 + k], [x0 + r, y0]] },
      ];
    }
  }
}

function polySegs(pts: V2[]): Seg[] {
  const out: Seg[] = [];
  for (let i = 0; i < pts.length; i++) out.push({ line: [pts[i], pts[(i + 1) % pts.length]] });
  return out;
}

function wireOf(O: OC, s: Scope, segs: Seg[], at: V3, fr: { u: V3; v: V3; n: V3 }): TopoDS_Wire {
  const P = (p: V2): V3 => add3(at, add3(scale3(fr.u, p[0]), scale3(fr.v, p[1])));
  const gp = (p: V2) => {
    const w = P(p);
    return s.add(new O.gp_Pnt(w[0], w[1], w[2]));
  };
  const wb = s.add(new O.BRepBuilderAPI_MakeWire());
  for (const sg of segs) {
    let e: TopoDS_Edge;
    if ('line' in sg) e = s.add(new O.BRepBuilderAPI_MakeEdge(gp(sg.line[0]), gp(sg.line[1]))).Edge();
    else if ('arc' in sg) {
      const arc = s.add(new O.GC_MakeArcOfCircle(gp(sg.arc[0]), gp(sg.arc[1]), gp(sg.arc[2])));
      e = s.add(new O.BRepBuilderAPI_MakeEdge(s.add(arc.Value()) as never)).Edge();
    } else {
      const c = P(sg.circle.c);
      const ax = s.add(new O.gp_Ax2(s.add(new O.gp_Pnt(c[0], c[1], c[2])), s.add(new O.gp_Dir(fr.n[0], fr.n[1], fr.n[2])), s.add(new O.gp_Dir(fr.u[0], fr.u[1], fr.u[2]))));
      e = s.add(new O.BRepBuilderAPI_MakeEdge(s.add(new O.gp_Circ(ax, sg.circle.r)))).Edge();
    }
    s.add(e);
    wb.Add(e);
  }
  if (!wb.IsDone()) throw new FeatureError('Component profile is not a closed loop');
  return s.add(wb.Wire());
}

function prismOf(O: OC, s: Scope, sh: Shape2, at: V3, fr: { u: V3; v: V3; n: V3 }, h: number): TopoDS_Shape {
  const w = wireOf(O, s, shapeSegments(sh), at, fr);
  const fm = s.add(new O.BRepBuilderAPI_MakeFace(w, true));
  if (!fm.IsDone()) throw new FeatureError('Component profile could not be filled');
  const face = s.add(fm.Face());
  const pr = s.add(new O.BRepPrimAPI_MakePrism(face, s.add(new O.gp_Vec(fr.n[0] * h, fr.n[1] * h, fr.n[2] * h)), true, true));
  return pr.Shape();
}

function boolOp(O: OC, kind: 'fuse' | 'cut' | 'common', args: TopoDS_Shape[], tools: TopoDS_Shape[]): TopoDS_Shape {
  const s = new Scope();
  try {
    const al = s.add(new O.NCollection_List_TopoDS_Shape());
    args.forEach((a) => al.Append(a));
    const tl = s.add(new O.NCollection_List_TopoDS_Shape());
    tools.forEach((t) => tl.Append(t));
    const op = s.add(kind === 'fuse' ? new O.BRepAlgoAPI_Fuse() : kind === 'cut' ? new O.BRepAlgoAPI_Cut() : new O.BRepAlgoAPI_Common());
    op.SetArguments(al);
    op.SetTools(tl);
    op.SetRunParallel(false);
    op.Build(s.add(new O.Message_ProgressRange()));
    if (!op.IsDone() || op.HasErrors()) throw new FeatureError('Component geometry: boolean operation failed');
    op.SimplifyResult(true, true, 1e-7);
    return op.Shape();
  } finally {
    s.dispose();
  }
}

function compound(O: OC, shapes: TopoDS_Shape[]): TopoDS_Shape {
  const b = new O.TopoDS_Builder();
  const c = new O.TopoDS_Compound();
  b.MakeCompound(c);
  for (const sh of shapes) (b as unknown as { Add(a: TopoDS_Shape, x: TopoDS_Shape): void }).Add(c, sh);
  b.delete();
  return c;
}

function transformShape(O: OC, shape: TopoDS_Shape, m: M34): TopoDS_Shape {
  const s = new Scope();
  try {
    const t = s.add(new O.gp_Trsf());
    t.SetValues(m[0], m[1], m[2], m[3], m[4], m[5], m[6], m[7], m[8], m[9], m[10], m[11]);
    const tr = s.add(new O.BRepBuilderAPI_Transform(shape, t, true, false));
    if (!tr.IsDone()) throw new FeatureError('Transform failed');
    return tr.Shape();
  } finally {
    s.dispose();
  }
}

/** Independent copy of a shape (the caller owns it). */
export function copyShape(shape: TopoDS_Shape): TopoDS_Shape {
  return transformShape(oc(), shape, M_ID);
}

/** Build a recipe solid. The caller owns the returned shape. */
export function buildSolid(sol: Solid): TopoDS_Shape {
  const O = oc();
  const s = new Scope();
  try {
    switch (sol.k) {
      case 'box': {
        const at = sol.at ?? [0, 0, 0];
        if (sol.s.some((v) => !(v > 0))) throw new FeatureError('Component box has a zero size');
        return new O.BRepPrimAPI_MakeBox(s.add(new O.gp_Pnt(at[0], at[1], at[2])), sol.s[0], sol.s[1], sol.s[2]).Solid();
      }
      case 'cyl': {
        const at = sol.at ?? [0, 0, 0];
        const n = axisVec(sol.ax);
        const ax = s.add(new O.gp_Ax2(s.add(new O.gp_Pnt(at[0], at[1], at[2])), s.add(new O.gp_Dir(n[0], n[1], n[2]))));
        return s.add(new O.BRepPrimAPI_MakeCylinder(ax, sol.d / 2, sol.h)).Solid();
      }
      case 'sphere': {
        const at = sol.at ?? [0, 0, 0];
        return s.add(new O.BRepPrimAPI_MakeSphere(s.add(new O.gp_Pnt(at[0], at[1], at[2])), sol.d / 2)).Solid();
      }
      case 'cone':
        return buildSolid({ k: 'lathe', pts: [[0, 0], [sol.d1 / 2, 0], [sol.d2 / 2, sol.h], [0, sol.h]], at: sol.at, ax: sol.ax });
      case 'ext': {
        const at = sol.at ?? [0, 0, 0];
        const fr = axisFrame(sol.ax);
        const body = prismOf(O, s, sol.p, at, fr, sol.h);
        if (!sol.holes?.length) return body;
        // holes: cut slightly longer prisms (robust against coplanar faces)
        const e = Math.max(0.01, sol.h * 0.01);
        const tools = sol.holes.map((hs) => prismOf(O, s, hs, add3(at, scale3(fr.n, -e)), fr, sol.h + 2 * e));
        const out = boolOp(O, 'cut', [body], tools);
        body.delete();
        tools.forEach((t) => t.delete());
        return out;
      }
      case 'lathe': {
        const at = sol.at ?? [0, 0, 0];
        const fr = axisFrame(sol.ax);
        // profile plane spanned by the radial direction (u) and the axis (n)
        const plane = { u: fr.u, v: fr.n, n: scale3(cross3(fr.u, fr.n), 1) };
        const w = wireOf(O, s, polySegs(sol.pts), at, plane);
        const face = s.add(s.add(new O.BRepBuilderAPI_MakeFace(w, true)).Face());
        const axis = s.add(new O.gp_Ax1(s.add(new O.gp_Pnt(at[0], at[1], at[2])), s.add(new O.gp_Dir(fr.n[0], fr.n[1], fr.n[2]))));
        const rv = s.add(new O.BRepPrimAPI_MakeRevol(face, axis, 2 * Math.PI, true));
        let shape = rv.Shape();
        if (volumeOf(shape) < 0) {
          const r = shape.Reversed();
          shape.delete();
          shape = r;
        }
        return shape;
      }
      case 'union':
      case 'common': {
        const parts = sol.of.map(buildSolid);
        if (parts.length === 1) return parts[0];
        const out = boolOp(O, sol.k === 'union' ? 'fuse' : 'common', [parts[0]], parts.slice(1));
        parts.forEach((p) => p.delete());
        return out;
      }
      case 'cut': {
        const base = buildSolid(sol.from);
        if (!sol.of.length) return base;
        const tools = sol.of.map(buildSolid);
        const out = boolOp(O, 'cut', [base], tools);
        base.delete();
        tools.forEach((t) => t.delete());
        return out;
      }
      case 'copies': {
        const base = buildSolid(sol.s);
        const copies = sol.at.map((t) => transformShape(O, base, [1, 0, 0, t[0], 0, 1, 0, t[1], 0, 0, 1, t[2]]));
        base.delete();
        return copies.length === 1 ? copies[0] : compound(O, copies);
      }
      case 'move': {
        const base = buildSolid(sol.s);
        let m: M34 = M_ID;
        if (sol.rot) {
          const a = (sol.rot.deg * Math.PI) / 180;
          const d = axisVec(sol.rot.ax);
          const c = Math.cos(a),
            sn = Math.sin(a),
            t = 1 - c;
          const [x, y, z] = d;
          m = [t * x * x + c, t * x * y - sn * z, t * x * z + sn * y, 0, t * x * y + sn * z, t * y * y + c, t * y * z - sn * x, 0, t * x * z - sn * y, t * y * z + sn * x, t * z * z + c, 0];
        }
        if (sol.t) m = mMul([1, 0, 0, sol.t[0], 0, 1, 0, sol.t[1], 0, 0, 1, sol.t[2]], m);
        const out = transformShape(O, base, m);
        base.delete();
        return out;
      }
    }
  } finally {
    s.dispose();
  }
}

// ---------- files -> shapes ----------

/** Read a STEP file: solids (or closed shells made solid) with their locations. */
export function readStepShapes(text: string, id: string): { shapes: TopoDS_Shape[]; xfs: M34[] } {
  const O = oc();
  const FS = (O as unknown as { FS: { writeFile(p: string, d: string): void; unlink(p: string): void } }).FS;
  const path = `/import_${id}.step`;
  FS.writeFile(path, text);
  const reader = new O.STEPControl_Reader();
  try {
    const st0 = reader.ReadFile(path) as unknown as string;
    if (st0 !== 'IFSelect_RetDone') throw new FeatureError('The STEP file could not be read');
    reader.TransferRoots(new O.Message_ProgressRange());
    const shape = reader.OneShape();
    const solids = explore(shape, 'TopAbs_SOLID');
    let shapes = solids.items.slice();
    if (!shapes.length) {
      // surface models: closed shells become solids when possible
      const shells = explore(shape, 'TopAbs_SHELL');
      shapes = shells.items.map((sh) => {
        const fix = new O.ShapeFix_Solid();
        const so = fix.SolidFromShell(O.TopoDS.Shell(sh));
        fix.delete();
        return so as TopoDS_Shape;
      });
    }
    const xfs = shapes.map((sh) => {
      const loc = sh.Location();
      const t = loc.Transformation();
      const m: M34 = [];
      for (let r = 1; r <= 3; r++) for (let c = 1; c <= 4; c++) m.push(t.Value(r, c));
      t.delete();
      loc.delete();
      return m;
    });
    shape.delete();
    if (!shapes.length) throw new FeatureError('The STEP file contains no solid bodies');
    return { shapes, xfs };
  } finally {
    reader.delete();
    try {
      FS.unlink(path);
    } catch {
      /* already gone */
    }
  }
}

export function readBrepShapes(text: string): TopoDS_Shape[] {
  const O = oc();
  const shape = O.BRepToolsWrapper.Read(text);
  if (!shape || shape.IsNull()) throw new FeatureError('The BREP data could not be read');
  const solids = solidsOf(shape);
  if (!solids.length) {
    const shells = explore(shape, 'TopAbs_SHELL').items;
    if (shells.length) return shells;
    throw new FeatureError('The BREP data contains no solids');
  }
  return solids;
}

/** Above this, building one B-rep face per triangle gets too slow for interactive use. */
export const MESH_TRIANGLE_LIMIT = 150_000;

/** Closed meshes become solids (coplanar triangles merged); open ones stay shells. */
export function meshToShape(m: MeshObject): TopoDS_Shape {
  const O = oc();
  const tris = m.indices.length / 3;
  if (tris > MESH_TRIANGLE_LIMIT) throw new FeatureError(`${m.name} has ${tris.toLocaleString()} triangles; the limit is ${MESH_TRIANGLE_LIMIT.toLocaleString()}. Reduce it in a mesh tool first.`);
  const st = meshStats(m);
  const s = new Scope();
  const pos = m.positions;
  const verts = new Array(pos.length / 3);
  for (let i = 0; i < verts.length; i++) verts[i] = s.add(s.add(new O.BRepBuilderAPI_MakeVertex(s.add(new O.gp_Pnt(pos[3 * i], pos[3 * i + 1], pos[3 * i + 2])))).Vertex());
  const edges = new Map<number, TopoDS_Edge>();
  const nv = verts.length;
  const edge = (a: number, b: number) => {
    const lo = Math.min(a, b),
      hi = Math.max(a, b);
    const k = lo * nv + hi;
    let e = edges.get(k);
    if (!e) {
      e = s.add(s.add(new O.BRepBuilderAPI_MakeEdge(verts[lo], verts[hi])).Edge());
      edges.set(k, e);
    }
    return e;
  };
  const B = new O.TopoDS_Builder();
  const shell = new O.TopoDS_Shell();
  B.MakeShell(shell);
  const idx = m.indices;
  try {
    for (let t = 0; t < idx.length; t += 3) {
      const a = idx[t],
        b = idx[t + 1],
        c = idx[t + 2];
      const pa = [pos[3 * a], pos[3 * a + 1], pos[3 * a + 2]],
        pb = [pos[3 * b], pos[3 * b + 1], pos[3 * b + 2]],
        pc = [pos[3 * c], pos[3 * c + 1], pos[3 * c + 2]];
      const u = [pb[0] - pa[0], pb[1] - pa[1], pb[2] - pa[2]],
        v = [pc[0] - pa[0], pc[1] - pa[1], pc[2] - pa[2]];
      const tn: V3 = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
      if (Math.hypot(tn[0], tn[1], tn[2]) < 1e-12) continue; // sliver
      const ts = new Scope();
      try {
        const mw = ts.add(new O.BRepBuilderAPI_MakeWire(edge(a, b), edge(b, c), edge(c, a)));
        if (!mw.IsDone()) continue;
        const mf = ts.add(new O.BRepBuilderAPI_MakeFace(ts.add(mw.Wire()), true));
        if (!mf.IsDone()) continue;
        const f = ts.add(mf.Face());
        // orient the face like the triangle (outward when the mesh is)
        const sa = ts.add(new O.BRepAdaptor_Surface(f, true));
        const pl = ts.add(sa.Plane());
        const ax = ts.add(pl.Axis());
        const d = ts.add(ax.Direction());
        let dn = d.X() * tn[0] + d.Y() * tn[1] + d.Z() * tn[2];
        if ((f.Orientation() as unknown as string) === 'TopAbs_REVERSED') dn = -dn;
        (B as unknown as { Add(a: TopoDS_Shape, b: TopoDS_Shape): void }).Add(shell, dn < 0 ? ts.add(f.Reversed()) : f);
      } finally {
        ts.dispose();
      }
    }
  } finally {
    B.delete();
    s.dispose();
  }
  if (!st.closed) return shell;
  const ms = new O.BRepBuilderAPI_MakeSolid(shell);
  let solid: TopoDS_Shape = ms.Solid();
  ms.delete();
  shell.delete();
  if (volumeOf(solid) < 0) {
    const r = solid.Reversed();
    solid.delete();
    solid = r;
  }
  if (tris <= 20000) {
    // merge coplanar triangles into proper faces (sketchable, selectable)
    const u = new O.ShapeUpgrade_UnifySameDomain(solid, true, true, false);
    u.Build();
    const merged = u.Shape();
    u.delete();
    if (merged && !merged.IsNull()) {
      solid.delete();
      solid = merged;
    }
  }
  return solid;
}

// ---------- evaluation ----------

export interface ComponentContext {
  /** Evaluate an embedded design; returns its bodies (caller takes ownership of the shapes). */
  evalDesign(design: EmbeddedDesign, key: string): { shape: TopoDS_Shape; name: string; color?: string; material?: string }[];
}

interface PartShape {
  shape: TopoDS_Shape;
  name: string;
  color?: string;
  material?: string;
  /** Component node the part belongs to ('' = the component itself). */
  node: string;
}

const nodeCompId = (fid: string, path: string) => (path ? `${fid}:${path}` : fid);

// Local-frame part shapes by geometry key: moving a component only re-applies
// its placement instead of rebuilding the B-rep. Entries hand out copies.
interface CachedBuild {
  parts: PartShape[];
  nodes: { path: string; name: string; parent: string }[];
  warnings: string[];
}
const buildCache = new Map<string, CachedBuild>();
const BUILD_CACHE_MAX = 48;

function geometryKey(f: ComponentFeature): string | null {
  const g = f.geometry;
  if (g.kind === 'recipe') return 'r:' + hashObject(f.spec.parts);
  if (g.kind === 'file') return `f:${g.format}:${g.hash}:${g.tree ? hashObject(g.tree) : ''}:${f.name}`;
  if (g.kind === 'design') return `d:${g.hash}:${hashObject(g.design.bodies ?? {})}`;
  return null;
}

function cacheBuild(key: string, b: CachedBuild) {
  buildCache.set(key, b);
  while (buildCache.size > BUILD_CACHE_MAX) {
    const k = buildCache.keys().next().value!;
    buildCache.get(k)!.parts.forEach((p) => safeDelete(p.shape));
    buildCache.delete(k);
  }
}

export function evalComponent(f: ComponentFeature, st: ModelState, version: string, ctx: ComponentContext): StepOutput {
  const O = oc();
  let warnings: string[] = [];
  let parts: PartShape[] = [];
  let nodes: { path: string; name: string; parent: string }[] = [];
  const key = geometryKey(f);
  const hit = key ? buildCache.get(key) : undefined;
  if (hit) {
    // refresh LRU order; hand out copies (bodies own and dispose their shapes)
    buildCache.delete(key!);
    buildCache.set(key!, hit);
    parts = hit.parts.map((p) => ({ ...p, shape: copyShape(p.shape) }));
    nodes = hit.nodes;
    warnings = [...hit.warnings];
  } else try {
    const g = f.geometry;
    if (g.kind === 'recipe') {
      if (!f.spec.parts.length) throw new FeatureError('The component has no geometry');
      for (const p of f.spec.parts) parts.push({ shape: buildSolid(p.solid), name: p.name, color: p.color, material: p.material, node: '' });
    } else if (g.kind === 'file') {
      if (g.format === 'step') {
        const text = decodeText(g.data);
        const { shapes, xfs } = readStepShapes(text, f.id);
        if (!g.tree) {
          shapes.forEach((sh) => parts.push({ shape: sh, name: f.name, node: '' }));
        } else {
          // map solids to assembly nodes by matching their placements; all
          // solids of one product instance form one body (product = part)
          const s = readStepStructure(text);
          const leaves = flattenInstances(s);
          const match = matchSolidsToInstances(xfs, leaves);
          const pathOf = (p: number[]) => (s.roots.length === 1 ? p.slice(1) : p).join('.');
          const walk = (n: ComponentNode, path: string, parent: string) => {
            if (path) nodes.push({ path, name: n.name, parent });
            n.children.forEach((c, i) => walk(c, path ? `${path}.${i}` : String(i), path));
          };
          walk(g.tree, '', '');
          const groups = new Map<number, TopoDS_Shape[]>();
          shapes.forEach((sh, i) => {
            const k = match[i];
            groups.set(k, [...(groups.get(k) ?? []), sh]);
          });
          if (groups.has(-1)) warnings.push('Some solids could not be matched to the assembly structure');
          for (const [k, list] of groups) {
            const leaf = k >= 0 ? leaves[k] : null;
            const shape = list.length === 1 ? list[0] : compound(O, list);
            parts.push({ shape, name: leaf ? leaf.node.name : f.name, node: leaf ? pathOf(leaf.path) : '' });
          }
          // leaf products that are also tree nodes own their body directly
          for (const p of parts) {
            if (!p.node) continue;
            const isLeafNode = nodes.some((n) => n.path === p.node);
            if (!isLeafNode) p.node = '';
          }
        }
      } else if (g.format === 'brep') {
        readBrepShapes(decodeText(g.data)).forEach((sh, i, all) => parts.push({ shape: sh, name: all.length > 1 ? `${f.name} ${i + 1}` : f.name, node: '' }));
      } else if (g.format === 'mesh') {
        const meshes = decodeMeshes(g.data);
        let open = 0;
        for (const m of meshes) {
          const sh = meshToShape(m);
          if ((sh.ShapeType() as unknown as string) !== 'TopAbs_SOLID') open++;
          parts.push({ shape: sh, name: meshes.length > 1 ? m.name : f.name, color: m.color, node: '' });
        }
        if (open) warnings.push(`${open} mesh object${open > 1 ? 's are' : ' is'} not watertight: kept as surface${open > 1 ? 's' : ''} (no volume)`);
      } else if (g.format === 'iges') {
        const r = readIgesShapes(decodeText(g.data));
        r.shapes.forEach((sh, i, all) => parts.push({ shape: sh, name: all.length > 1 ? `${f.name} ${i + 1}` : f.name, node: '' }));
        warnings.push(...r.warnings);
      } else throw new FeatureError(`${String(g.format).toUpperCase()} geometry is not supported here`);
    } else if (g.kind === 'design') {
      for (const b of ctx.evalDesign(g.design, g.hash)) parts.push({ shape: b.shape, name: b.name, color: b.color, material: b.material, node: '' });
      if (!parts.length) warnings.push('The embedded design has no bodies');
    }
    if (key) cacheBuild(key, { parts: parts.map((p) => ({ ...p, shape: copyShape(p.shape) })), nodes, warnings: [...warnings] });
  } catch (e) {
    parts.forEach((p) => safeDelete(p.shape));
    throw e;
  }

  // ---- placement ----
  const m = placementMatrix(f.placement);
  const moved = !isIdentity(m);
  const bodies: BodyState[] = [...st.bodies];
  let bodySeq = st.bodySeq;
  parts.forEach((p, k) => {
    let shape = p.shape;
    if (moved) {
      shape = transformShape(O, p.shape, m);
      p.shape.delete();
    }
    const faces = explore(shape, 'TopAbs_FACE');
    const names = faces.items.map((_x, i) => `${f.id}/p${k}:${i}`);
    faces.dispose();
    const id = k === 0 ? f.id : `${f.id}.${k}`;
    const name = parts.length > 1 ? p.name : f.name;
    const b = newBody(id, name, shape, names, `${version}:${id}`, f.id);
    b.comp = nodeCompId(f.id, p.node);
    b.xf = m;
    if (p.color) b.color = p.color;
    if (p.material) b.material = p.material;
    bodies.push(b);
    bodySeq++;
  });

  // ---- assembly tree ----
  const comps = new Map(st.comps);
  // parents resolve lazily (a parent may come later in the timeline)
  const root: CompState = { id: f.id, feature: f.id, name: f.name, parent: f.parent, xf: m };
  comps.set(f.id, root);
  for (const n of nodes) comps.set(nodeCompId(f.id, n.path), { id: nodeCompId(f.id, n.path), feature: f.id, name: n.name, parent: nodeCompId(f.id, n.parent), xf: m });
  return { state: { ...withBodies(st, bodies, bodySeq), comps }, status: ok(warnings.join('; ') || undefined) };
}
