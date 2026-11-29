import type { OpenCascadeInstance, TopoDS_Shape, TopoDS_Face, TopoDS_Edge, gp_Pnt, gp_Dir, gp_Vec } from 'replicad-opencascadejs';
import type { V3 } from '../core/math';

// ---------------------------------------------------------------------------
// OpenCascade access + small helpers. All OCCT objects created through a
// Scope are deleted when the scope is disposed (WASM memory is not GC'd).
// ---------------------------------------------------------------------------

let _oc: OpenCascadeInstance | null = null;

export function setOC(oc: OpenCascadeInstance) {
  _oc = oc;
}

export function oc(): OpenCascadeInstance {
  if (!_oc) throw new Error('OpenCascade not initialised');
  return _oc;
}

interface Deletable {
  delete(): void;
  isDeleted?(): boolean;
}

export class Scope {
  private items: Deletable[] = [];
  add<T extends object>(o: T): T {
    if (o && typeof (o as unknown as Deletable).delete === 'function') this.items.push(o as unknown as Deletable);
    return o;
  }
  dispose() {
    for (let i = this.items.length - 1; i >= 0; i--) {
      const it = this.items[i];
      try {
        if (!it.isDeleted || !it.isDeleted()) it.delete();
      } catch {
        /* already deleted */
      }
    }
    this.items = [];
  }
}

export function safeDelete(o: unknown) {
  const d = o as Deletable | null | undefined;
  if (!d || typeof d.delete !== 'function') return;
  try {
    if (!d.isDeleted || !d.isDeleted()) d.delete();
  } catch {
    /* ignore */
  }
}

/** Human readable message for an exception thrown inside OCCT. */
export function occError(e: unknown): string {
  try {
    const m = (oc() as unknown as { getExceptionMessage(e: unknown): [string, string] }).getExceptionMessage(e);
    if (Array.isArray(m)) return `${m[0]}${m[1] ? ': ' + m[1] : ''}`;
  } catch {
    /* not an OCCT exception */
  }
  if (e instanceof Error) return e.message;
  return String(e);
}

export const pnt = (s: Scope, p: V3): gp_Pnt => s.add(new (oc().gp_Pnt)(p[0], p[1], p[2]));
export const dir = (s: Scope, d: V3): gp_Dir => s.add(new (oc().gp_Dir)(d[0], d[1], d[2]));
export const vec = (s: Scope, d: V3): gp_Vec => s.add(new (oc().gp_Vec)(d[0], d[1], d[2]));

export const HASH_MAX = 2147483647;

export function shapeHash(s: TopoDS_Shape): number {
  return oc().ReplicadShapeHasher.HashCode(s, HASH_MAX);
}

/** Indexed set of sub-shapes (replacement for TopTools_IndexedMapOfShape). */
export class ShapeIndex<T extends TopoDS_Shape = TopoDS_Shape> {
  items: T[] = [];
  private buckets = new Map<number, number[]>();
  add(s: T): number {
    const h = shapeHash(s);
    const b = this.buckets.get(h);
    if (b) for (const i of b) if (this.items[i].IsSame(s)) return i;
    const idx = this.items.length;
    this.items.push(s);
    if (b) b.push(idx);
    else this.buckets.set(h, [idx]);
    return idx;
  }
  indexOf(s: TopoDS_Shape): number {
    const b = this.buckets.get(shapeHash(s));
    if (!b) return -1;
    for (const i of b) if (this.items[i].IsSame(s)) return i;
    return -1;
  }
  get size() {
    return this.items.length;
  }
  dispose() {
    for (const s of this.items) safeDelete(s);
    this.items = [];
    this.buckets.clear();
  }
}

type TopType = 'TopAbs_FACE' | 'TopAbs_EDGE' | 'TopAbs_VERTEX' | 'TopAbs_SOLID' | 'TopAbs_SHELL' | 'TopAbs_WIRE';

/** Unique sub-shapes of a type in explorer order (matches the mesh extractors). */
export function explore(shape: TopoDS_Shape, type: TopType): ShapeIndex {
  const O = oc();
  const idx = new ShapeIndex();
  const ex = new O.TopExp_Explorer(shape, O.TopAbs_ShapeEnum[type], O.TopAbs_ShapeEnum.TopAbs_SHAPE);
  for (; ex.More(); ex.Next()) {
    const cur = ex.Current();
    if (idx.add(cur) !== idx.size - 1) cur.delete();
  }
  ex.delete();
  return idx;
}

export function listToArray(lst: { Size(): number; First(): TopoDS_Shape; RemoveFirst(): void; delete(): void }): TopoDS_Shape[] {
  const out: TopoDS_Shape[] = [];
  while (lst.Size() > 0) {
    out.push(lst.First());
    lst.RemoveFirst();
  }
  lst.delete();
  return out;
}

export const asFace = (s: TopoDS_Shape): TopoDS_Face => oc().TopoDS.Face(s);
export const asEdge = (s: TopoDS_Shape): TopoDS_Edge => oc().TopoDS.Edge(s);

export function shapeType(s: TopoDS_Shape): string {
  return s.ShapeType() as unknown as string;
}

export function volumeOf(s: TopoDS_Shape): number {
  const O = oc();
  const g = new O.GProp_GProps();
  O.BRepGProp.VolumeProperties(s, g, false, false, false);
  const v = g.Mass();
  g.delete();
  return v;
}

export function areaOf(s: TopoDS_Shape): number {
  const O = oc();
  const g = new O.GProp_GProps();
  O.BRepGProp.SurfaceProperties(s, g, false, false);
  const v = g.Mass();
  g.delete();
  return v;
}

export function lengthOf(s: TopoDS_Shape): number {
  const O = oc();
  const g = new O.GProp_GProps();
  O.BRepGProp.LinearProperties(s, g, false, false);
  const v = g.Mass();
  g.delete();
  return v;
}

export function centerOfMass(s: TopoDS_Shape, kind: 'volume' | 'surface' | 'linear'): V3 {
  const O = oc();
  const g = new O.GProp_GProps();
  if (kind === 'volume') O.BRepGProp.VolumeProperties(s, g, false, false, false);
  else if (kind === 'surface') O.BRepGProp.SurfaceProperties(s, g, false, false);
  else O.BRepGProp.LinearProperties(s, g, false, false);
  const c = g.CentreOfMass();
  const out: V3 = [c.X(), c.Y(), c.Z()];
  c.delete();
  g.delete();
  return out;
}

export function bboxOf(s: TopoDS_Shape): [V3, V3] {
  const O = oc();
  const box = new O.Bnd_Box();
  O.BRepBndLib.Add(s, box, false);
  if (box.IsVoid()) {
    box.delete();
    return [
      [0, 0, 0],
      [0, 0, 0],
    ];
  }
  const mn = box.CornerMin(),
    mx = box.CornerMax();
  const out: [V3, V3] = [
    [mn.X(), mn.Y(), mn.Z()],
    [mx.X(), mx.Y(), mx.Z()],
  ];
  mn.delete();
  mx.delete();
  box.delete();
  return out;
}

export function bboxOverlap(a: [V3, V3], b: [V3, V3], tol = 1e-6) {
  for (let i = 0; i < 3; i++) if (a[1][i] < b[0][i] - tol || b[1][i] < a[0][i] - tol) return false;
  return true;
}

export function isValidShape(s: TopoDS_Shape): boolean {
  const O = oc();
  const an = new O.BRepCheck_Analyzer(s, true, false);
  const ok = an.IsValid();
  an.delete();
  return ok;
}

export function solidsOf(s: TopoDS_Shape): TopoDS_Shape[] {
  if (shapeType(s) === 'TopAbs_SOLID') return [s];
  return explore(s, 'TopAbs_SOLID').items;
}

/** Minimum distance between two shapes (0 when touching/overlapping). */
export function shapeDistance(a: TopoDS_Shape, b: TopoDS_Shape): number {
  const O = oc();
  const d = new O.BRepExtrema_DistShapeShape(a, b);
  const v = d.IsDone() ? d.Value() : Infinity;
  d.delete();
  return v;
}

export function pointOf(p: gp_Pnt): V3 {
  return [p.X(), p.Y(), p.Z()];
}
