import type { TopoDS_Shape } from 'replicad-opencascadejs';
import { dist3 } from '../core/math';
import type { ExportRequest } from './protocol';
import type { Regenerator } from './regen';
import { bodyBBox } from './naming';
import { oc } from './occ';
import { extractRaw } from './mesh';
import { zipStore } from '../core/zip';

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
  if (req.format === '3mf') {
    const names = new Map(Object.entries(req.doc.bodies).map(([id, o]) => [id, o.name]));
    return { data: build3mf(bodies.map((b) => ({ name: names.get(b.id) ?? b.name, shape: b.shape, diag: dist3(...bodyBBox(b)) }))), mime: 'model/3mf', ext: '3mf' };
  }
  const comp = compoundOf(bodies.map((b) => b.shape));
  const txt = O.BRepToolsWrapper.Write(comp);
  comp.delete();
  return { data: new TextEncoder().encode(txt), mime: 'text/plain', ext: 'brep' };
}

const xmlEsc = (t: string) => t.replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c]!);

/** 3MF package: one welded, watertight mesh object per body (millimetres). */
function build3mf(items: { name: string; shape: TopoDS_Shape; diag: number }[]): Uint8Array {
  const objs: string[] = [];
  items.forEach((it, k) => {
    const raw = extractRaw(it.shape, Math.min(0.05, Math.max(0.001, it.diag * 0.0004)), 0.1);
    // weld vertices shared between faces so slicers see a closed manifold
    const map = new Map<string, number>();
    const verts: string[] = [];
    const remap = new Uint32Array(raw.positions.length / 3);
    for (let i = 0; i < remap.length; i++) {
      const x = raw.positions[i * 3],
        y = raw.positions[i * 3 + 1],
        z = raw.positions[i * 3 + 2];
      const key = `${Math.round(x * 1e5)},${Math.round(y * 1e5)},${Math.round(z * 1e5)}`;
      let v = map.get(key);
      if (v === undefined) {
        v = verts.length;
        map.set(key, v);
        verts.push(`<vertex x="${+x.toFixed(6)}" y="${+y.toFixed(6)}" z="${+z.toFixed(6)}"/>`);
      }
      remap[i] = v;
    }
    const tris: string[] = [];
    for (let i = 0; i < raw.indices.length; i += 3) {
      const a = remap[raw.indices[i]],
        b = remap[raw.indices[i + 1]],
        c = remap[raw.indices[i + 2]];
      if (a === b || b === c || a === c) continue;
      tris.push(`<triangle v1="${a}" v2="${b}" v3="${c}"/>`);
    }
    objs.push(`<object id="${k + 1}" name="${xmlEsc(it.name)}" type="model"><mesh><vertices>${verts.join('')}</vertices><triangles>${tris.join('')}</triangles></mesh></object>`);
  });
  const model =
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">' +
    `<metadata name="Application">CADGOD</metadata><resources>${objs.join('')}</resources>` +
    `<build>${items.map((_x, k) => `<item objectid="${k + 1}"/>`).join('')}</build></model>`;
  const types =
    '<?xml version="1.0" encoding="UTF-8"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>';
  const rels =
    '<?xml version="1.0" encoding="UTF-8"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>';
  const enc = new TextEncoder();
  return zipStore([
    { name: '[Content_Types].xml', data: enc.encode(types) },
    { name: '_rels/.rels', data: enc.encode(rels) },
    { name: '3D/3dmodel.model', data: enc.encode(model) },
  ]);
}
