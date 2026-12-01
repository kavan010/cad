import type { TopoDS_Shape } from 'replicad-opencascadejs';
import { dist3, type V3 } from '../core/math';
import type { BodyMesh, EdgeInfo, FaceInfo, SurfaceKind, VertexInfo } from './protocol';
import { bodyBBox, bodyEdges, bodyFaces, edgeMid, type BodyState } from './naming';
import { edgeCurveInfo, planeOfFace } from './model';
import { asEdge, asFace, bboxOf, explore, oc, shapeHash, type ShapeIndex } from './occ';

// Tessellation of B-rep bodies into render/pick buffers with per-face and
// per-edge ranges, persistent names and analytic metadata.

const SURF: Record<string, SurfaceKind> = {
  GeomAbs_Plane: 'plane',
  GeomAbs_Cylinder: 'cylinder',
  GeomAbs_Cone: 'cone',
  GeomAbs_Sphere: 'sphere',
  GeomAbs_Torus: 'torus',
  GeomAbs_BSplineSurface: 'bspline',
  GeomAbs_BezierSurface: 'bspline',
};

function heap() {
  const buf = (oc() as unknown as { wasmMemory: WebAssembly.Memory }).wasmMemory.buffer;
  return { f32: new Float32Array(buf), u32: new Uint32Array(buf), i32: new Int32Array(buf) };
}

export function meshTolerance(bb: [V3, V3]) {
  const diag = Math.max(dist3(bb[0], bb[1]), 1e-3);
  return { lin: Math.min(0.25, Math.max(0.002, diag * 0.0012)), ang: 0.2 };
}

interface RawMesh {
  positions: Float32Array;
  normals: Float32Array;
  indices: Uint32Array;
  groups: { start: number; count: number; hash: number }[];
  lines: Float32Array;
  lineGroups: { start: number; count: number; hash: number }[];
}

export function extractRaw(shape: TopoDS_Shape, lin: number, ang: number): RawMesh {
  const O = oc();
  const raw = O.ReplicadMeshExtractor.extract(shape, lin, ang, false);
  let h = heap();
  const take = (arr: Float32Array | Uint32Array | Int32Array, ptr: number, size: number) => arr.slice(ptr >>> 2, (ptr >>> 2) + size);
  const positions = take(h.f32, raw.getVerticesPtr(), raw.getVerticesSize()) as Float32Array;
  const normals = take(h.f32, raw.getNormalsPtr(), raw.getNormalsSize()) as Float32Array;
  const indices = take(h.u32, raw.getTrianglesPtr(), raw.getTrianglesSize()) as Uint32Array;
  const g = take(h.i32, raw.getFaceGroupsPtr(), raw.getFaceGroupsSize()) as Int32Array;
  raw.delete();
  const groups: RawMesh['groups'] = [];
  for (let i = 0; i < g.length; i += 3) groups.push({ start: g[i], count: g[i + 1], hash: g[i + 2] });
  const er = O.ReplicadEdgeMeshExtractor.extract(shape, lin, ang);
  h = heap();
  const lines = take(h.f32, er.getLinesPtr(), er.getLinesSize()) as Float32Array;
  const eg = take(h.i32, er.getEdgeGroupsPtr(), er.getEdgeGroupsSize()) as Int32Array;
  er.delete();
  const lineGroups: RawMesh['lineGroups'] = [];
  for (let i = 0; i < eg.length; i += 3) lineGroups.push({ start: eg[i], count: eg[i + 1], hash: eg[i + 2] });
  return { positions, normals, indices, groups, lines, lineGroups };
}

/** Assign raw groups to sub-shapes: explorer order first, hash lookup as fallback. */
function matchGroups<G extends { hash: number }>(groups: G[], index: ShapeIndex): (G | null)[] {
  const out: (G | null)[] = index.items.map(() => null);
  const hashes = index.items.map((s) => shapeHash(s));
  const used = new Set<number>();
  groups.forEach((g, k) => {
    if (k < hashes.length && hashes[k] === g.hash && !out[k]) {
      out[k] = g;
      used.add(k);
      return;
    }
    const i = hashes.findIndex((h, j) => h === g.hash && !out[j]);
    if (i >= 0) out[i] = g;
  });
  return out;
}

function faceMeta(face: ReturnType<typeof asFace>): Omit<FaceInfo, 'name' | 'start' | 'count'> {
  const O = oc();
  const sa = new O.BRepAdaptor_Surface(face, true);
  const type = SURF[sa.GetType() as unknown as string] ?? 'other';
  const g = new O.GProp_GProps();
  O.BRepGProp.SurfaceProperties(face, g, false, false);
  const area = g.Mass();
  const cm = g.CentreOfMass();
  const center: V3 = [cm.X(), cm.Y(), cm.Z()];
  cm.delete();
  g.delete();
  const info: Omit<FaceInfo, 'name' | 'start' | 'count'> = { type, area, center };
  if (type === 'plane') {
    const pl = planeOfFace(face);
    if (pl) {
      info.normal = pl.n;
      info.origin = pl.o;
    }
  } else if (type === 'cylinder') {
    const cy = sa.Cylinder();
    const ax = cy.Axis();
    const l = ax.Location(),
      d = ax.Direction();
    info.radius = cy.Radius();
    info.axis = { o: [l.X(), l.Y(), l.Z()], d: [d.X(), d.Y(), d.Z()] };
    l.delete();
    d.delete();
    ax.delete();
    cy.delete();
  }
  sa.delete();
  return info;
}

function edgeLength(e: TopoDS_Shape): number {
  const O = oc();
  const g = new O.GProp_GProps();
  O.BRepGProp.LinearProperties(e, g, false, false);
  const v = g.Mass();
  g.delete();
  return v;
}

/** Full mesh + metadata for a body (cached on the body state). */
export function meshBody(b: BodyState): BodyMesh {
  if (b._mesh) return b._mesh as BodyMesh;
  const tol = meshTolerance(bodyBBox(b));
  const raw = extractRaw(b.shape, tol.lin, tol.ang);
  const faces = bodyFaces(b);
  const topo = bodyEdges(b);
  const fg = matchGroups(raw.groups, faces);
  const faceInfos: FaceInfo[] = faces.items.map((f, i) => {
    const g = fg[i];
    return { name: b.faceNames[i] ?? `?${i}`, start: g?.start ?? 0, count: g?.count ?? 0, ...faceMeta(asFace(f)) };
  });
  const eg = matchGroups(raw.lineGroups, topo.edges);
  // Seam edges (both sides on the same face: cylinder/sphere seams) are not
  // shown or pickable, like in Fusion / SolidWorks. Rebuild a compact buffer.
  const lineOut: number[] = [];
  const ranges = topo.edges.items.map((_e, i) => {
    const g = eg[i];
    if (!g || topo.adj[i].length < 2) return { start: 0, count: 0 };
    const start = lineOut.length / 3;
    for (let k = g.start * 3; k < (g.start + g.count) * 3; k++) lineOut.push(raw.lines[k]);
    return { start, count: g.count };
  });
  const edges: EdgeInfo[] = topo.edges.items.map((e, i) => {
    const edge = asEdge(e);
    return {
      name: topo.names[i],
      start: ranges[i].start,
      count: ranges[i].count,
      length: edgeLength(edge),
      mid: edgeMid(edge),
      curve: edgeCurveInfo(edge),
      faces: topo.adj[i],
      verts: topo.edgeVerts[i],
    };
  });
  const O = oc();
  const vertices: VertexInfo[] = topo.verts.items.map((v, vi) => {
    const p = O.BRep_Tool.Pnt(O.TopoDS.Vertex(v));
    const pos: V3 = [p.X(), p.Y(), p.Z()];
    p.delete();
    return { pos, edges: topo.vertEdges[vi].map((ei) => topo.names[ei]) };
  });
  const mesh: BodyMesh = {
    positions: raw.positions,
    normals: raw.normals,
    indices: raw.indices,
    faces: faceInfos,
    edgePositions: Float32Array.from(lineOut),
    edges,
    vertices,
  };
  b._mesh = mesh;
  return mesh;
}

/** Lightweight mesh for preview tool bodies (no topology metadata). */
export function meshShape(shape: TopoDS_Shape): BodyMesh {
  const tol = meshTolerance(bboxOf(shape));
  const raw = extractRaw(shape, tol.lin, tol.ang);
  const faces = explore(shape, 'TopAbs_FACE');
  const fg = matchGroups(raw.groups, faces);
  const faceInfos: FaceInfo[] = faces.items.map((_f, i) => ({ name: '', start: fg[i]?.start ?? 0, count: fg[i]?.count ?? 0, type: 'other', area: 0, center: [0, 0, 0] }));
  faces.dispose();
  return { positions: raw.positions, normals: raw.normals, indices: raw.indices, faces: faceInfos, edgePositions: raw.lines, edges: [], vertices: [] };
}

/** Copy a mesh so its buffers can be transferred without invalidating the cache. */
export function cloneMesh(m: BodyMesh): BodyMesh {
  return {
    ...m,
    positions: m.positions.slice(),
    normals: m.normals.slice(),
    indices: m.indices.slice(),
    edgePositions: m.edgePositions.slice(),
  };
}
