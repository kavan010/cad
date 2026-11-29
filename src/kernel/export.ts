import type { TopoDS_Shape } from 'replicad-opencascadejs';
import { dist3 } from '../core/math';
import type { ExportRequest } from './protocol';
import type { Regenerator } from './regen';
import { bodyBBox } from './naming';
import { oc } from './occ';

export interface ExportOutput {
  data: Uint8Array;
  mime: string;
  ext: string;
}

function compoundOf(shapes: TopoDS_Shape[]): TopoDS_Shape {
  const O = oc();
  const builder = new O.TopoDS_Builder();
  const comp = new O.TopoDS_Compound();
  builder.MakeCompound(comp);
  for (const s of shapes) (builder as unknown as { Add(a: TopoDS_Shape, b: TopoDS_Shape): void }).Add(comp, s);
  builder.delete();
  return comp;
}

/** Export bodies of the evaluated document as real CAD geometry. */
export function exportDocument(regen: Regenerator, req: ExportRequest): ExportOutput {
  const O = oc();
  const { state } = regen.evaluate({ doc: req.doc });
  const hidden = new Set(Object.entries(req.doc.bodies).filter(([, o]) => o.hidden).map(([id]) => id));
  const bodies = state.bodies.filter((b) => (req.bodies ? req.bodies.includes(b.id) : !hidden.has(b.id)));
  if (!bodies.length) throw new Error('There are no bodies to export');
  const FS = (O as unknown as { FS: { readFile(p: string): Uint8Array; unlink(p: string): void } }).FS;
  if (req.format === 'step') {
    const w = new O.STEPControl_Writer();
    O.Interface_Static.SetIVal('write.step.schema', 5);
    O.Interface_Static.SetCVal('write.step.unit', 'MM');
    const pr = new O.Message_ProgressRange();
    for (const b of bodies) w.Transfer(b.shape, O.STEPControl_StepModelType.STEPControl_AsIs, true, pr);
    const path = '/export.step';
    const st = w.Write(path) as unknown as string;
    w.delete();
    pr.delete();
    if (st !== 'IFSelect_RetDone') throw new Error('STEP export failed');
    const data = FS.readFile(path);
    FS.unlink(path);
    return { data, mime: 'model/step', ext: 'step' };
  }
  if (req.format === 'stl') {
    const comp = compoundOf(bodies.map((b) => b.shape));
    let diag = 1;
    for (const b of bodies) {
      const bb = bodyBBox(b);
      diag = Math.max(diag, dist3(bb[0], bb[1]));
    }
    // finer than display tessellation
    O.ReplicadMeshExtractor.mesh(comp, Math.min(0.05, Math.max(0.001, diag * 0.0004)), 0.1);
    const path = '/export.stl';
    const okW = O.StlAPI.Write(comp, path, !req.binary);
    comp.delete();
    if (!okW) throw new Error('STL export failed');
    const data = FS.readFile(path);
    FS.unlink(path);
    return { data, mime: 'model/stl', ext: 'stl' };
  }
  const comp = compoundOf(bodies.map((b) => b.shape));
  const txt = O.BRepToolsWrapper.Write(comp);
  comp.delete();
  return { data: new TextEncoder().encode(txt), mime: 'text/plain', ext: 'brep' };
}
