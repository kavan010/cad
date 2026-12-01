import { beforeAll, describe, expect, it } from 'vitest';
import initOC from 'replicad-opencascadejs';
import { setOC } from '../src/kernel/occ';
import { Regenerator } from '../src/kernel/regen';
import { exportDocument } from '../src/kernel/export';
import { makeExtrude, makeFillet, makeImport, makeSketch, newDocument } from '../src/doc/factory';
import { addConstraint, addLine } from '../src/sketch/edit';
import { curvesFromSketch } from '../src/sketch/geom';
import { buildArrangement } from '../src/sketch/regions';
import { crc32 } from '../src/core/zip';

beforeAll(async () => {
  setOC(await initOC({ print: () => {}, printErr: () => {} }));
});

function boxDoc() {
  const doc = newDocument('box');
  const s = makeSketch(doc, { kind: 'origin', plane: 'XY' });
  const L = [addLine(s.data, [0, 0], [20, 0]), addLine(s.data, [20, 0], [20, 20]), addLine(s.data, [20, 20], [0, 20]), addLine(s.data, [0, 20], [0, 0])];
  for (let i = 0; i < 4; i++) addConstraint(s.data, 'coincident', [L[i].p2, L[(i + 1) % 4].p1]);
  doc.features.push(s);
  const r = buildArrangement(curvesFromSketch(s.data)).regions[0];
  const e = makeExtrude(doc, { profiles: [{ sketch: s.id, curves: r.curves, holes: r.holeCurves, pt: r.pt }], distance: 20 });
  doc.features.push(e);
  return { doc, e };
}

/** Files of a stored (uncompressed) zip. */
function unzip(buf: Uint8Array): Map<string, Uint8Array> {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const out = new Map<string, Uint8Array>();
  let p = 0;
  while (dv.getUint32(p, true) === 0x04034b50) {
    const size = dv.getUint32(p + 18, true);
    const nl = dv.getUint16(p + 26, true);
    const name = new TextDecoder().decode(buf.subarray(p + 30, p + 30 + nl));
    const data = buf.subarray(p + 30 + nl, p + 30 + nl + size);
    expect(crc32(data)).toBe(dv.getUint32(p + 14, true));
    out.set(name, data);
    p += 30 + nl + size;
  }
  return out;
}

describe('exchange', () => {
  it('STEP export then import reproduces the solid', () => {
    const { doc } = boxDoc();
    const regen = new Regenerator();
    const out = exportDocument(regen, { doc, format: 'step', bodies: null });
    const text = new TextDecoder().decode(out.data);
    expect(text).toContain('ISO-10303-21');
    const doc2 = newDocument('imported');
    doc2.features.push(makeImport(doc2, 'box.step', text, 'h1'));
    const r = new Regenerator().run({ doc: doc2 });
    expect(r.status[doc2.features[0].id].state).toBe('ok');
    expect(r.bodies.length).toBe(1);
    expect(r.bodies[0].volume).toBeCloseTo(8000, 4);
    expect(r.bodies[0].mesh!.faces.length).toBe(6);
  });

  it('imported bodies can be modified by later features', () => {
    const { doc } = boxDoc();
    const text = new TextDecoder().decode(exportDocument(new Regenerator(), { doc, format: 'step', bodies: null }).data);
    const doc2 = newDocument('imported');
    const imp = makeImport(doc2, 'box.step', text, 'h1');
    doc2.features.push(imp);
    const r0 = new Regenerator().run({ doc: doc2 });
    const edge = r0.bodies[0].mesh!.edges[0];
    doc2.features.push(makeFillet(doc2, { edges: [{ faces: edge.name.split('|'), mid: edge.mid }], radius: 2 }));
    const r = new Regenerator().run({ doc: doc2 });
    expect(r.status[doc2.features[1].id].state).toBe('ok');
    expect(r.bodies[0].volume).toBeLessThan(8000);
  });

  it('3MF is a valid package with a closed mesh', () => {
    const { doc } = boxDoc();
    const out = exportDocument(new Regenerator(), { doc, format: '3mf', bodies: null });
    const files = unzip(out.data);
    expect([...files.keys()].sort()).toEqual(['3D/3dmodel.model', '[Content_Types].xml', '_rels/.rels']);
    const xml = new TextDecoder().decode(files.get('3D/3dmodel.model'));
    expect(xml).toContain('unit="millimeter"');
    const tris = [...xml.matchAll(/<triangle v1="(\d+)" v2="(\d+)" v3="(\d+)"\/>/g)].map((m) => [+m[1], +m[2], +m[3]]);
    expect(tris.length).toBeGreaterThanOrEqual(12);
    // watertight and consistently oriented: every directed edge appears once, its reverse once
    const edges = new Map<string, number>();
    for (const [a, b, c] of tris) for (const [u, v] of [[a, b], [b, c], [c, a]]) edges.set(`${u}>${v}`, (edges.get(`${u}>${v}`) ?? 0) + 1);
    for (const [k, n] of edges) {
      const [u, v] = k.split('>');
      expect(n).toBe(1);
      expect(edges.get(`${v}>${u}`)).toBe(1);
    }
  });
});
