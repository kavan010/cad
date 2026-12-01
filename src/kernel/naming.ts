import type { TopoDS_Shape, TopoDS_Edge, TopoDS_Face } from 'replicad-opencascadejs';
import { dist3, type V3 } from '../core/math';
import type { EdgeRef } from '../sketch/types';
import type { FaceRef } from '../doc/types';
import { explore, listToArray, oc, safeDelete, ShapeIndex, asEdge, asFace, bboxOf, shapeDistance } from './occ';

// ---------------------------------------------------------------------------
// Topological naming.
//
// Every face of every body carries a persistent name derived from the feature
// that generated it ("<featureId>/s:<sketchCurve>", "<featureId>/end", ...).
// Names are propagated through modelling operations using OCCT's history
// (Modified / Generated / IsDeleted). Edges are named by the sorted names of
// their adjacent faces; vertices by the names of their edges. References store
// the name plus a geometric hint that disambiguates duplicates after splits.
// ---------------------------------------------------------------------------

export interface BodyState {
  id: string;
  name: string;
  shape: TopoDS_Shape;
  /** Persistent face names, aligned with explore(shape, FACE) order. */
  faceNames: string[];
  /** Unique geometry version (changes whenever the shape changes). */
  version: string;
  creator: string;
  refs: number;
  /** Owning component instance (bodies of one component move together). */
  comp?: string;
  /** Accumulated rigid transform of the component's local frame (row-major 3x4). */
  xf?: number[];
  /** Default appearance from a component recipe (document overrides win). */
  color?: string;
  material?: string;
  _faces?: ShapeIndex;
  _edges?: EdgeTopo;
  _bbox?: [V3, V3];
  _mesh?: unknown;
}

export interface EdgeTopo {
  edges: ShapeIndex;
  names: string[];
  /** Adjacent face indices per edge. */
  adj: number[][];
  verts: ShapeIndex;
  /** Edge indices per vertex. */
  vertEdges: number[][];
  /** Vertex indices per edge [start, end]. */
  edgeVerts: number[][];
}

export function bodyFaces(b: BodyState): ShapeIndex {
  if (!b._faces) b._faces = explore(b.shape, 'TopAbs_FACE');
  return b._faces;
}

export function bodyBBox(b: BodyState): [V3, V3] {
  if (!b._bbox) b._bbox = bboxOf(b.shape);
  return b._bbox;
}

export function bodyEdges(b: BodyState): EdgeTopo {
  if (b._edges) return b._edges;
  const O = oc();
  const faces = bodyFaces(b);
  const edges = explore(b.shape, 'TopAbs_EDGE');
  const adj: number[][] = edges.items.map(() => []);
  faces.items.forEach((f, fi) => {
    const ex = new O.TopExp_Explorer(f, O.TopAbs_ShapeEnum.TopAbs_EDGE, O.TopAbs_ShapeEnum.TopAbs_SHAPE);
    for (; ex.More(); ex.Next()) {
      const e = ex.Current();
      const ei = edges.indexOf(e);
      if (ei >= 0 && !adj[ei].includes(fi)) adj[ei].push(fi);
      e.delete();
    }
    ex.delete();
  });
  const verts = explore(b.shape, 'TopAbs_VERTEX');
  const vertEdges: number[][] = verts.items.map(() => []);
  const edgeVerts: number[][] = edges.items.map(() => []);
  edges.items.forEach((e, ei) => {
    const ex = new O.TopExp_Explorer(e, O.TopAbs_ShapeEnum.TopAbs_VERTEX, O.TopAbs_ShapeEnum.TopAbs_SHAPE);
    for (; ex.More(); ex.Next()) {
      const v = ex.Current();
      const vi = verts.indexOf(v);
      if (vi >= 0) {
        if (!vertEdges[vi].includes(ei)) vertEdges[vi].push(ei);
        edgeVerts[ei].push(vi);
      }
      v.delete();
    }
    ex.delete();
  });
  const names = adj.map((fs) => edgeNameFromFaces(fs.map((fi) => b.faceNames[fi] ?? `?${fi}`)));
  b._edges = { edges, names, adj, verts, vertEdges, edgeVerts };
  return b._edges;
}

export const edgeNameFromFaces = (faceNames: string[]) => [...new Set(faceNames)].sort().join('|');

export function disposeBody(b: BodyState) {
  b._faces?.dispose();
  if (b._edges) {
    b._edges.edges.dispose();
    b._edges.verts.dispose();
  }
  b._faces = undefined;
  b._edges = undefined;
  safeDelete(b.shape);
}

/** Midpoint of an edge (curve parameter midpoint). */
export function edgeMid(e: TopoDS_Edge): V3 {
  const O = oc();
  const ad = new O.BRepAdaptor_Curve(e);
  const p = ad.Value((ad.FirstParameter() + ad.LastParameter()) / 2);
  const out: V3 = [p.X(), p.Y(), p.Z()];
  p.delete();
  ad.delete();
  return out;
}

export interface History {
  Modified(s: TopoDS_Shape): unknown;
  IsDeleted(s: TopoDS_Shape): boolean;
  Generated?(s: TopoDS_Shape): unknown;
}

type ListLike = Parameters<typeof listToArray>[0];

export function historyList(h: History, kind: 'Modified' | 'Generated', s: TopoDS_Shape): TopoDS_Shape[] {
  try {
    const fn = h[kind];
    if (!fn) return [];
    return listToArray(fn.call(h, s) as ListLike);
  } catch {
    return [];
  }
}

export interface NamedInput {
  shape: TopoDS_Shape;
  faceNames: string[];
  faces?: ShapeIndex;
}

/**
 * Carry face names from operation inputs to the result. Earlier inputs win
 * when several input faces merge into one result face.
 */
export function propagateNames(h: History, inputs: NamedInput[], result: TopoDS_Shape): { faces: ShapeIndex; names: (string | null)[] } {
  const faces = explore(result, 'TopAbs_FACE');
  const names: (string | null)[] = faces.items.map(() => null);
  for (const inp of inputs) {
    const inFaces = inp.faces ?? explore(inp.shape, 'TopAbs_FACE');
    inFaces.items.forEach((f, i) => {
      const nm = inp.faceNames[i];
      if (!nm) return;
      let deleted = false;
      try {
        deleted = h.IsDeleted(f);
      } catch {
        deleted = false;
      }
      const mods = historyList(h, 'Modified', f);
      if (mods.length) {
        for (const m of mods) {
          const ri = faces.indexOf(m);
          if (ri >= 0 && names[ri] === null) names[ri] = nm;
          m.delete();
        }
      } else if (!deleted) {
        const ri = faces.indexOf(f);
        if (ri >= 0 && names[ri] === null) names[ri] = nm;
      }
    });
    if (!inp.faces) inFaces.dispose();
  }
  return { faces, names };
}

/** Names for the faces of a sub-shape (e.g. one solid of a multi-solid result). */
export function namesForSubShape(sub: TopoDS_Shape, allFaces: ShapeIndex, allNames: (string | null)[], fallback: string): string[] {
  const sf = explore(sub, 'TopAbs_FACE');
  const out = sf.items.map((f, i) => {
    const gi = allFaces.indexOf(f);
    return (gi >= 0 ? allNames[gi] : null) ?? `${fallback}:${i}`;
  });
  sf.dispose();
  return out;
}

export function fillNames(names: (string | null)[], prefix: string): string[] {
  let k = 0;
  return names.map((n) => n ?? `${prefix}${k++}`);
}

// ---------- reference resolution ----------

export interface ResolvedEdge {
  body: BodyState;
  index: number;
  edge: TopoDS_Edge;
  exact: boolean;
}

export function resolveEdgeRef(bodies: BodyState[], ref: EdgeRef): ResolvedEdge | null {
  const want = edgeNameFromFaces(ref.faces);
  let best: ResolvedEdge | null = null;
  let bestD = Infinity;
  for (const b of bodies) {
    const t = bodyEdges(b);
    t.names.forEach((nm, i) => {
      if (nm !== want) return;
      const d = dist3(edgeMid(asEdge(t.edges.items[i])), ref.mid);
      if (d < bestD) {
        bestD = d;
        best = { body: b, index: i, edge: asEdge(t.edges.items[i]), exact: true };
      }
    });
  }
  if (best) return best;
  // relaxed: share at least one face name, nearest to the hint
  for (const b of bodies) {
    const t = bodyEdges(b);
    const bb = bodyBBox(b);
    const diag = dist3(bb[0], bb[1]);
    t.adj.forEach((fs, i) => {
      const nms = fs.map((fi) => b.faceNames[fi]);
      const shared = ref.faces.filter((f) => nms.includes(f)).length;
      if (!shared) return;
      const d = dist3(edgeMid(asEdge(t.edges.items[i])), ref.mid) / shared;
      if (d < bestD && d < Math.max(diag * 0.1, 1)) {
        bestD = d;
        best = { body: b, index: i, edge: asEdge(t.edges.items[i]), exact: false };
      }
    });
  }
  return best;
}

export interface ResolvedFace {
  body: BodyState;
  index: number;
  face: TopoDS_Face;
  exact: boolean;
}

function pointToShapeDistance(p: V3, s: TopoDS_Shape): number {
  const O = oc();
  const gp = new O.gp_Pnt(p[0], p[1], p[2]);
  const v = new O.BRepBuilderAPI_MakeVertex(gp).Vertex();
  const d = shapeDistance(v, s);
  v.delete();
  gp.delete();
  return d;
}

export function resolveFaceRef(bodies: BodyState[], ref: FaceRef): ResolvedFace | null {
  const cands: { b: BodyState; i: number }[] = [];
  for (const b of bodies) b.faceNames.forEach((n, i) => n === ref.name && cands.push({ b, i }));
  if (!cands.length) return null;
  let best = cands[0];
  if (cands.length > 1) {
    let bd = Infinity;
    for (const c of cands) {
      const d = pointToShapeDistance(ref.pt, bodyFaces(c.b).items[c.i]);
      if (d < bd) {
        bd = d;
        best = c;
      }
    }
  }
  return { body: best.b, index: best.i, face: asFace(bodyFaces(best.b).items[best.i]), exact: true };
}

/** Position of the vertex best matching a reference (by incident edge names, then distance). */
export function resolveVertexRef(bodies: BodyState[], ref: { edges: string[]; pos: V3 }): V3 | null {
  const O = oc();
  let best: V3 | null = null;
  let bestScore = 0,
    bestD = Infinity;
  for (const b of bodies) {
    const t = bodyEdges(b);
    t.verts.items.forEach((v, vi) => {
      const names = t.vertEdges[vi].map((ei) => t.names[ei]);
      const shared = ref.edges.filter((n) => names.includes(n)).length;
      if (!shared) return;
      const gp = O.BRep_Tool.Pnt(O.TopoDS.Vertex(v));
      const p: V3 = [gp.X(), gp.Y(), gp.Z()];
      gp.delete();
      const d = dist3(p, ref.pos);
      if (shared > bestScore || (shared === bestScore && d < bestD)) {
        bestScore = shared;
        bestD = d;
        best = p;
      }
    });
  }
  return best;
}
