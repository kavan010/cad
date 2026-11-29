import initOC from "replicad-opencascadejs";
const oc = await initOC();
const TA = oc.TopAbs_ShapeEnum;
class ShapeIndex {
  constructor() { this.items = []; this.buckets = new Map(); }
  add(s) { const i = this.indexOf(s); if (i >= 0) return i; const h = oc.ReplicadShapeHasher.HashCode(s, 2147483647); const b = this.buckets.get(h) || []; b.push(this.items.length); this.buckets.set(h, b); this.items.push(s); return this.items.length - 1; }
  indexOf(s) { const h = oc.ReplicadShapeHasher.HashCode(s, 2147483647); const b = this.buckets.get(h); if (!b) return -1; for (const i of b) if (this.items[i].IsSame(s)) return i; return -1; }
  get size() { return this.items.length; }
}
const explore = (shape, type) => { const idx = new ShapeIndex(); const e = new oc.TopExp_Explorer(shape, type, TA.TopAbs_SHAPE); let visits = 0; for (; e.More(); e.Next()) { idx.add(e.Current()); visits++; } e.delete(); idx.visits = visits; return idx; };
const listToArray = (lst) => { const out = []; while (lst.Size() > 0) { out.push(lst.First()); lst.RemoveFirst(); } lst.delete(); return out; };

const pts = [[0,0],[40,0],[40,20],[0,20]].map(([x,y]) => new oc.gp_Pnt(x,y,0));
const wireB = new oc.BRepBuilderAPI_MakeWire();
const sketchEdges = [];
for (let i = 0; i < 4; i++) { const e = new oc.BRepBuilderAPI_MakeEdge(pts[i], pts[(i+1)%4]).Edge(); sketchEdges.push(e); wireB.Add(e); }
const pln = new oc.gp_Pln(new oc.gp_Pnt(0,0,0), new oc.gp_Dir(0,0,1));
const face = new oc.BRepBuilderAPI_MakeFace(pln, wireB.Wire(), true).Face();
const prism = new oc.BRepPrimAPI_MakePrism(face, new oc.gp_Vec(0,0,10), false, true);
const solid = prism.Shape();
const faces = explore(solid, TA.TopAbs_FACE);
console.log("faces", faces.size, "visits", faces.visits);
for (let i = 0; i < 4; i++) console.log(" sketch edge", i, "-> side face idx", listToArray(prism.Generated(sketchEdges[i])).map(g => faces.indexOf(g)));
console.log(" first(bottom)", faces.indexOf(prism.FirstShape()), "last(top)", faces.indexOf(prism.LastShape()));

const heap = () => new Int32Array(oc.HEAP32 ? oc.HEAP32.buffer : oc.wasmMemory.buffer);
const raw = oc.ReplicadMeshExtractor.extract(solid, 0.01, 0.1, false);
let H = heap(); const gp = raw.getFaceGroupsPtr() >>> 2;
console.log("faceGroups (start,count,faceId):", JSON.stringify(Array.from(H.subarray(gp, gp + raw.getFaceGroupsSize()))));
console.log(" vertices floats", raw.getVerticesSize(), "tri idx", raw.getTrianglesSize());
raw.delete();
const edges = explore(solid, TA.TopAbs_EDGE);
console.log("edges unique", edges.size, "visits", edges.visits);
const eraw = oc.ReplicadEdgeMeshExtractor.extract(solid, 0.01, 0.1);
H = heap(); const egp = eraw.getEdgeGroupsPtr() >>> 2;
console.log("edgeGroups (start,count,edgeId):", JSON.stringify(Array.from(H.subarray(egp, egp + eraw.getEdgeGroupsSize()))));
eraw.delete();
// hash codes for faces to compare with faceId
console.log("face hashes:", faces.items.map(f => oc.ReplicadShapeHasher.HashCode(f, 2147483647)).join(","));

// Boolean cut
const cyl = new oc.BRepPrimAPI_MakeCylinder(new oc.gp_Ax2(new oc.gp_Pnt(20,10,-5), new oc.gp_Dir(0,0,1)), 5, 20).Shape();
const pr = new oc.Message_ProgressRange();
const cut = new oc.BRepAlgoAPI_Cut(solid, cyl, pr);
const cutShape = cut.Shape();
const cutFaces = explore(cutShape, TA.TopAbs_FACE);
console.log("cut faces", cutFaces.size, "HasModified", cut.HasModified(), "HasDeleted", cut.HasDeleted());
faces.items.forEach((f, i) => console.log(" face", i, "deleted", cut.IsDeleted(f), "mods->", listToArray(cut.Modified(f)).map(m => cutFaces.indexOf(m)), "same->", cutFaces.indexOf(f)));
const cylFaces = explore(cyl, TA.TopAbs_FACE);
cylFaces.items.forEach((f, i) => console.log(" tool face", i, "deleted", cut.IsDeleted(f), "mods->", listToArray(cut.Modified(f)).map(m => cutFaces.indexOf(m))));
const props = new oc.GProp_GProps();
oc.BRepGProp.VolumeProperties(cutShape, props, false, false, false);
console.log("volume", props.Mass().toFixed(4), "expected", (40*20*10 - Math.PI*25*10).toFixed(4));

// Fillet
const fil = new oc.BRepFilletAPI_MakeFillet(solid, oc.ChFi3d_FilletShape.ChFi3d_Rational);
fil.Add(3, oc.TopoDS.Edge(edges.items[0]));
fil.Build(pr);
const fs = fil.Shape();
const fFaces = explore(fs, TA.TopAbs_FACE);
console.log("fillet done", fil.IsDone(), "faces", fFaces.size, "generated from edge0:", listToArray(fil.Generated(edges.items[0])).map(g => fFaces.indexOf(g)));
faces.items.forEach((f, i) => console.log(" face", i, "mods->", listToArray(fil.Modified(f)).map(m => fFaces.indexOf(m)), "same->", fFaces.indexOf(f)));
try {
  const bad = new oc.BRepFilletAPI_MakeFillet(solid, oc.ChFi3d_FilletShape.ChFi3d_Rational);
  bad.Add(50, oc.TopoDS.Edge(edges.items[0]));
  bad.Build(pr);
  console.log("bad fillet IsDone:", bad.IsDone());
  if (bad.IsDone()) { const s = bad.Shape(); console.log("bad shape null?", s.IsNull()); }
  else console.log("NbFaultyContours", bad.NbFaultyContours?.(), "status", bad.StripeStatus?.(1)?.value);
} catch (e) {
  console.log("caught:", typeof e, e?.constructor?.name, String(e).slice(0,200));
  try { const f = oc.OCJS.getStandard_FailureData(typeof e === "number" ? e : e.excPtr); console.log("OCCT msg:", f.GetMessageString()); } catch (e2) { console.log("no failure data", String(e2).slice(0,100)); }
}
console.log("SimplifyResult on Fuse:", typeof oc.BRepAlgoAPI_Fuse.prototype.SimplifyResult);
const keys = (o) => Object.getOwnPropertyNames(o).filter(n => !n.startsWith('_') && !['length','name','prototype','argCount'].includes(n)).join(",");
console.log("UnifySameDomain:", keys(oc.ShapeUpgrade_UnifySameDomain.prototype));
console.log("BRepGProp static:", keys(oc.BRepGProp));
console.log("TopoDS static:", keys(oc.TopoDS));
console.log("BRep_Tool static:", keys(oc.BRep_Tool));
console.log("BRepAdaptor_Curve:", keys(oc.BRepAdaptor_Curve.prototype));
console.log("BRepAdaptor_Surface:", keys(oc.BRepAdaptor_Surface.prototype));
