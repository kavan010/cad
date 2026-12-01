import { beforeAll, describe, expect, it } from 'vitest';
import initOC from 'replicad-opencascadejs';
import { strToU8, zipSync } from 'fflate';
import { setOC, volumeOf } from '../src/kernel/occ';
import { Regenerator } from '../src/kernel/regen';
import { exportDocument } from '../src/kernel/export';
import { lineage } from '../src/kernel/lineage';
import { makeAssembly, makeComponent, makeExtrude, makeFillet, makeSketch, newDocument } from '../src/doc/factory';
import type { CadDocument, ComponentFeature } from '../src/doc/types';
import { parse3mf, parseObj, parseStl } from '../src/exchange/meshFormats';
import { meshStats, meshVolume } from '../src/exchange/mesh';
import { flattenInstances, readStepStructure } from '../src/exchange/stepStructure';
import { decodeText, encodeText } from '../src/exchange/codec';
import { detectFormat, directUrl } from '../src/exchange/detect';
import { entry } from '../src/library/registry';
import { componentFromEntry } from '../src/library/insert';
import { readImport, requestOf } from '../src/state/importer';
import { mergeSketch, remapIds } from '../src/state/clipboard';
import { addConstraint, addLine } from '../src/sketch/edit';
import { curvesFromSketch } from '../src/sketch/geom';
import { buildArrangement } from '../src/sketch/regions';

beforeAll(async () => {
  setOC(await initOC({ print: () => {}, printErr: () => {} }));
});

// ---------- fixtures ----------

const CUBE_TRIS: number[][][] = (() => {
  const V = (x: number, y: number, z: number) => [x * 10, y * 10, z * 10];
  const q = (a: number[], b: number[], c: number[], d: number[]) => [
    [a, b, c],
    [a, c, d],
  ];
  return [
    ...q(V(0, 0, 0), V(0, 1, 0), V(1, 1, 0), V(1, 0, 0)),
    ...q(V(0, 0, 1), V(1, 0, 1), V(1, 1, 1), V(0, 1, 1)),
    ...q(V(0, 0, 0), V(1, 0, 0), V(1, 0, 1), V(0, 0, 1)),
    ...q(V(0, 1, 0), V(0, 1, 1), V(1, 1, 1), V(1, 1, 0)),
    ...q(V(0, 0, 0), V(0, 0, 1), V(0, 1, 1), V(0, 1, 0)),
    ...q(V(1, 0, 0), V(1, 1, 0), V(1, 1, 1), V(1, 0, 1)),
  ];
})();

function asciiStl(tris: number[][][], name = 'cube') {
  return `solid ${name}\n${tris.map((t) => `facet normal 0 0 0\n outer loop\n${t.map((p) => `  vertex ${p.join(' ')}`).join('\n')}\n endloop\nendfacet`).join('\n')}\nendsolid ${name}\n`;
}

function binaryStl(tris: number[][][]) {
  const buf = new ArrayBuffer(84 + tris.length * 50);
  const dv = new DataView(buf);
  dv.setUint32(80, tris.length, true);
  tris.forEach((t, i) => t.flat().forEach((v, k) => dv.setFloat32(84 + i * 50 + 12 + k * 4, v, true)));
  return new Uint8Array(buf);
}

function boxDoc(name: string, x = 0, w = 20, h = 10): { doc: CadDocument; body: string } {
  const doc = newDocument(name);
  const s = makeSketch(doc, { kind: 'origin', plane: 'XY' });
  const L = [addLine(s.data, [x, 0], [x + w, 0]), addLine(s.data, [x + w, 0], [x + w, w]), addLine(s.data, [x + w, w], [x, w]), addLine(s.data, [x, w], [x, 0])];
  for (let i = 0; i < 4; i++) addConstraint(s.data, 'coincident', [L[i].p2, L[(i + 1) % 4].p1]);
  doc.features.push(s);
  const r = buildArrangement(curvesFromSketch(s.data)).regions[0];
  const e = makeExtrude(doc, { profiles: [{ sketch: s.id, curves: r.curves, holes: r.holeCurves, pt: r.pt }], distance: h, op: 'new' });
  doc.features.push(e);
  return { doc, body: e.id };
}

async function importComponent(name: string, bytes: Uint8Array): Promise<ComponentFeature> {
  const it = await readImport(name, bytes);
  expect(it.status, it.error).toBe('ready');
  const req = requestOf(it, null)!;
  return makeComponent(newDocument('x'), { spec: req.spec, geometry: req.geometry, origin: req.origin });
}

const runOne = (f: ComponentFeature) => {
  const doc = newDocument('i');
  doc.features.push(f);
  return { doc, r: new Regenerator().run({ doc }) };
};

// ---------- tests ----------

describe('format detection', () => {
  it('sniffs content before trusting the extension', () => {
    const e = new TextEncoder();
    expect(detectFormat('a.txt', e.encode('ISO-10303-21;\nHEADER;'))).toBe('step');
    expect(detectFormat('a.bin', binaryStl(CUBE_TRIS))).toBe('stl');
    expect(detectFormat('m', e.encode(asciiStl(CUBE_TRIS)))).toBe('stl');
    expect(detectFormat('m.obj', e.encode('v 0 0 0\nf 1 2 3'))).toBe('obj');
    expect(detectFormat('d', e.encode('0\nSECTION\n2\nENTITIES'))).toBe('dxf');
    expect(detectFormat('x.png', e.encode('\x89PNG'))).toBe('unknown');
    expect(directUrl('https://github.com/o/r/blob/main/parts/a.step')).toBe('https://raw.githubusercontent.com/o/r/main/parts/a.step');
  });
  it('codec round-trips and compresses', () => {
    const t = 'ISO-10303-21;' + 'CARTESIAN_POINT(0.,0.,0.);'.repeat(2000);
    const enc = encodeText(t);
    expect(enc.startsWith('z1:')).toBe(true);
    expect(enc.length).toBeLessThan(t.length / 5);
    expect(decodeText(enc)).toBe(t);
    expect(decodeText('raw text')).toBe('raw text');
  });
});

describe('mesh import', () => {
  it('ASCII and binary STL weld into closed meshes', () => {
    for (const bytes of [new TextEncoder().encode(asciiStl(CUBE_TRIS)), binaryStl(CUBE_TRIS)]) {
      const m = parseStl(bytes, 'cube').objects[0];
      const st = meshStats(m);
      expect(st.vertices).toBe(8);
      expect(st.triangles).toBe(12);
      expect(st.closed).toBe(true);
      expect(meshVolume(m)).toBeCloseTo(1000, 6);
    }
  });

  it('STL becomes a valid solid with merged planar faces', async () => {
    const f = await importComponent('cube.stl', binaryStl(CUBE_TRIS));
    const { r } = runOne(f);
    expect(r.status[f.id].state).toBe('ok');
    expect(r.bodies.length).toBe(1);
    expect(r.bodies[0].volume).toBeCloseTo(1000, 3);
    expect(r.bodies[0].mesh!.faces.length).toBe(6);
  });

  it('respects the unit chosen for unitless meshes', async () => {
    const it = await readImport('cube.stl', binaryStl(CUBE_TRIS));
    it.meshUnit = 'in';
    const req = requestOf(it, null)!;
    const f = makeComponent(newDocument('x'), { spec: req.spec, geometry: req.geometry, origin: req.origin });
    expect(runOne(f).r.bodies[0].volume).toBeCloseTo(1000 * 25.4 ** 3, -1);
  });

  it('OBJ objects become separate bodies; open meshes stay surfaces', async () => {
    const obj = ['o First', 'v 0 0 0', 'v 10 0 0', 'v 10 10 0', 'v 0 10 0', 'v 0 0 10', 'v 10 0 10', 'v 10 10 10', 'v 0 10 10', 'f 1 4 3 2', 'f 5 6 7 8', 'f 1 2 6 5', 'f 2 3 7 6', 'f 3 4 8 7', 'f 4 1 5 8', 'o Open', 'v 20 0 0', 'v 30 0 0', 'v 30 10 0', 'f 9 10 11'].join('\n');
    const mf = parseObj(obj, 'm');
    expect(mf.objects.map((o) => o.name)).toEqual(['First', 'Open']);
    const f = await importComponent('two.obj', new TextEncoder().encode(obj));
    const { r } = runOne(f);
    expect(r.bodies.map((b) => b.name)).toEqual(['First', 'Open']);
    expect(r.bodies[0].volume).toBeCloseTo(1000, 3);
    expect(Math.abs(r.bodies[1].volume)).toBeLessThan(1e-6);
    expect(r.status[f.id].state).toBe('warning');
  });

  it('3MF: units, components and build transforms', () => {
    const verts = [
      [0, 0, 0],
      [1, 0, 0],
      [1, 1, 0],
      [0, 1, 0],
      [0, 0, 1],
      [1, 0, 1],
      [1, 1, 1],
      [0, 1, 1],
    ];
    const tri = [
      [0, 3, 2],
      [0, 2, 1],
      [4, 5, 6],
      [4, 6, 7],
      [0, 1, 5],
      [0, 5, 4],
      [1, 2, 6],
      [1, 6, 5],
      [2, 3, 7],
      [2, 7, 6],
      [3, 0, 4],
      [3, 4, 7],
    ];
    const model = `<?xml version="1.0"?><model unit="inch" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"><resources><object id="1" type="model" name="Unit cube"><mesh><vertices>${verts.map((v) => `<vertex x="${v[0]}" y="${v[1]}" z="${v[2]}"/>`).join('')}</vertices><triangles>${tri.map((t) => `<triangle v1="${t[0]}" v2="${t[1]}" v3="${t[2]}"/>`).join('')}</triangles></mesh></object><object id="2" type="model" name="Pair"><components><component objectid="1"/><component objectid="1" transform="1 0 0 0 1 0 0 0 1 5 0 0"/></components></object></resources><build><item objectid="2" transform="1 0 0 0 1 0 0 0 1 0 0 2"/></build></model>`;
    const zip = zipSync({ '[Content_Types].xml': strToU8('<Types/>'), '3D/3dmodel.model': strToU8(model) });
    const mf = parse3mf(zip, 'pair');
    expect(mf.unitMm).toBe(25.4);
    expect(mf.objects.length).toBe(2);
    expect(meshStats(mf.objects[1]).bbox).toEqual([
      [5, 0, 2],
      [6, 1, 3],
    ]);
  });
});

describe('STEP assemblies', () => {
  it('export keeps the component tree and import restores names, nesting and positions', async () => {
    const doc = newDocument('Robot base');
    const asm = makeAssembly(doc, 'Electronics bay');
    doc.features.push(asm);
    const uno = componentFromEntry(doc, entry('builtin:arduino-uno-r3')!, undefined, { pos: [10, 20, 5], rot: [0, 0, Math.PI / 2] }, asm.id);
    doc.features.push(uno);
    const motor = componentFromEntry(doc, entry('builtin:nema17')!, undefined, { pos: [-80, 0, 0], rot: [Math.PI / 2, 0, 0] });
    doc.features.push(motor);
    const { doc: bdoc } = boxDoc('plate');
    doc.features.push(...bdoc.features);
    const before = new Regenerator().run({ doc });
    const out = exportDocument(new Regenerator(), { doc, format: 'step', bodies: null });
    const text = new TextDecoder().decode(out.data);
    const s = readStepStructure(text);
    expect(s.isAssembly).toBe(true);
    expect(s.roots.length).toBe(1);
    const names = (n: { name: string; children: { name: string }[] }): string[] => [n.name, ...n.children.flatMap((c) => names(c as never))];
    const all = names(s.roots[0]);
    expect(all).toContain('Electronics bay');
    expect(all).toContain('Arduino UNO R3');
    expect(all).toContain('NEMA 17 stepper motor, 40 mm body');
    expect(all.some((n) => n.startsWith('Body'))).toBe(true);
    // a body made of several disjoint solids (the UNO's header strips) is one product with several solids
    expect(s.solidCount).toBeGreaterThanOrEqual(before.bodies.length);
    // re-import: the tree matches the solids by placement
    const f = await importComponent('robot.step', new TextEncoder().encode(text));
    expect(f.geometry.kind === 'file' && f.geometry.tree?.name).toBe('Robot base');
    const { r } = runOne(f);
    expect(r.status[f.id].state).toBe('ok');
    expect(r.bodies.length).toBe(before.bodies.length);
    const compNames = r.components.map((c) => c.name);
    expect(compNames).toContain('Electronics bay');
    expect(compNames).toContain('Arduino UNO R3');
    // the Arduino PCB is nested under the bay and sits where it was
    const unoComp = r.components.find((c) => c.name === 'Arduino UNO R3')!;
    expect(r.components.find((c) => c.id === unoComp.parent)?.name).toBe('Electronics bay');
    const pcbBefore = before.bodies.find((b) => b.id === uno.id)!.bbox;
    // each STEP product is a component node: the PCB is a leaf under the UNO
    const pcbNode = r.components.find((c) => c.name === 'PCB' && c.parent === unoComp.id)!;
    expect(pcbNode.bodies.length).toBe(1);
    const pcbAfter = r.bodies.find((b) => b.id === pcbNode.bodies[0])!.bbox;
    for (let k = 0; k < 3; k++) {
      expect(pcbAfter[0][k]).toBeCloseTo(pcbBefore[0][k], 3);
      expect(pcbAfter[1][k]).toBeCloseTo(pcbBefore[1][k], 3);
    }
    // the leaf transforms were reconstructed (non-identity rotation + translation)
    const leaves = flattenInstances(s);
    expect(leaves.some((l) => Math.abs(l.world[3] - 10) < 1e-6 && Math.abs(l.world[1] + 1) < 1e-9)).toBe(true);
  });

  it('imported geometry can be exported again (STEP, STL, 3MF)', async () => {
    const f = await importComponent('cube.stl', binaryStl(CUBE_TRIS));
    const doc = newDocument('again');
    doc.features.push(f);
    const step = exportDocument(new Regenerator(), { doc, format: 'step', bodies: null });
    const back = await importComponent('again.step', step.data);
    expect(runOne(back).r.bodies[0].volume).toBeCloseTo(1000, 3);
    const stl = exportDocument(new Regenerator(), { doc, format: 'stl', bodies: null, binary: true });
    const m = parseStl(stl.data, 'x').objects[0];
    expect(meshStats(m).closed).toBe(true);
    expect(meshVolume(m)).toBeCloseTo(1000, 1);
    const tmf = exportDocument(new Regenerator(), { doc, format: '3mf', bodies: null });
    expect(parse3mf(tmf.data, 'x').objects.length).toBe(1);
  });
});

describe('designs and clipboard', () => {
  it('an embedded design regenerates with its own history', () => {
    const { doc: src } = boxDoc('Bracket', 0, 30, 6);
    const host = newDocument('host');
    const f = makeComponent(host, {
      spec: { ref: 'design:x', version: 1, name: 'Bracket', category: 'Designs', manufacturer: '', mpn: '', verification: 'imported', fidelity: 'exact', dims: [], links: {}, sources: [], license: { id: 'none', name: 'x', redistributable: true }, parts: [], interfaces: {} },
      origin: { kind: 'design', docId: src.id, name: src.name, source: 'local' },
      geometry: { kind: 'design', design: { name: src.name, units: 'mm', features: src.features, bodies: {} }, hash: 'h' },
      placement: { pos: [0, 0, 50], rot: [0, 0, 0] },
    });
    host.features.push(f);
    const r = new Regenerator().run({ doc: host });
    expect(r.bodies.length).toBe(1);
    expect(r.bodies[0].volume).toBeCloseTo(30 * 30 * 6, 3);
    expect(r.bodies[0].bbox[0][2]).toBeCloseTo(50, 6);
  });

  it('lineage finds the features that build a body', () => {
    const { doc, body } = boxDoc('two');
    const { doc: d2 } = boxDoc('other', 50);
    doc.features.push(...d2.features);
    const r0 = new Regenerator().run({ doc });
    const e = r0.bodies.find((b) => b.id === body)!.mesh!.edges[0];
    doc.features.push(makeFillet(doc, { edges: [{ faces: e.name.split('|'), mid: e.mid }], radius: 1 }));
    const res = lineage(new Regenerator(), { doc, bodies: [body] });
    expect(res.features).toEqual([doc.features[0].id, doc.features[1].id, doc.features[4].id]);
    expect(res.exact).toBe(true);
    const both = lineage(new Regenerator(), { doc, bodies: [body, d2.features[1].id] });
    expect(both.features.length).toBe(5);
  });

  it('pasted ids are fresh and every reference follows', () => {
    const { doc } = boxDoc('p');
    const ids = doc.features.map((f) => f.id);
    const { value, map } = remapIds({ features: doc.features }, ids);
    expect(new Set(value.features.map((f) => f.id)).size).toBe(2);
    for (const id of ids) expect(map.get(id)).not.toBe(id);
    const ex = value.features[1];
    expect(ex.type === 'extrude' && ex.profiles[0].sketch).toBe(map.get(ids[0]));
    const r = new Regenerator().run({ doc: { ...doc, features: value.features } });
    expect(r.bodies[0].volume).toBeCloseTo(4000, 3);
  });

  it('sketch geometry merges into another sketch with new ids', () => {
    const a = makeSketch(newDocument('a'), { kind: 'origin', plane: 'XY' });
    addLine(a.data, [0, 0], [10, 0]);
    const b = makeSketch(newDocument('b'), { kind: 'origin', plane: 'XY' });
    const l = addLine(b.data, [0, 0], [5, 5]);
    addConstraint(b.data, 'horizontal', [l.id]);
    const before = Object.keys(a.data.entities).length;
    const n = mergeSketch(a.data, b.data);
    expect(n).toBe(3);
    expect(Object.keys(a.data.entities).length).toBe(before + 3);
    const lines = Object.values(a.data.entities).filter((e) => e.type === 'line' && !e.ref);
    expect(lines.length).toBe(2);
    const c = Object.values(a.data.constraints).find((x) => x.type === 'horizontal')!;
    expect(c.refs[0]).not.toBe(l.id);
    expect(a.data.entities[c.refs[0]]?.type).toBe('line');
  });
});

void volumeOf;
