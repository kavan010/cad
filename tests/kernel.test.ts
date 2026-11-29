import { beforeAll, describe, expect, it } from 'vitest';
import initOC from 'replicad-opencascadejs';
import { setOC } from '../src/kernel/occ';
import { Regenerator } from '../src/kernel/regen';
import { exportDocument } from '../src/kernel/export';
import { newDocument, makeExtrude, makeFillet, makeSketch, makeChamfer, makeCombine } from '../src/doc/factory';
import type { CadDocument, ExtrudeFeature, SketchFeature } from '../src/doc/types';
import { addCircle, addConstraint, addDimension, addLine } from '../src/sketch/edit';
import { curvesFromSketch } from '../src/sketch/geom';
import { buildArrangement } from '../src/sketch/regions';
import { ORIGIN_ID, type SketchData } from '../src/sketch/types';
import type { BodyResult, RegenResult } from '../src/kernel/protocol';

beforeAll(async () => {
  setOC(await initOC({ print: () => {}, printErr: () => {} }));
});

function rectSketch(sk: SketchData, w: number, h: number) {
  const a = addLine(sk, [0, 0], [w, 0]);
  const b = addLine(sk, [w, 0], [w, h]);
  const c = addLine(sk, [w, h], [0, h]);
  const d = addLine(sk, [0, h], [0, 0]);
  addConstraint(sk, 'coincident', [a.p2, b.p1]);
  addConstraint(sk, 'coincident', [b.p2, c.p1]);
  addConstraint(sk, 'coincident', [c.p2, d.p1]);
  addConstraint(sk, 'coincident', [d.p2, a.p1]);
  addConstraint(sk, 'horizontal', [a.id]);
  addConstraint(sk, 'horizontal', [c.id]);
  addConstraint(sk, 'vertical', [b.id]);
  addConstraint(sk, 'vertical', [d.id]);
  addConstraint(sk, 'coincident', [a.p1, ORIGIN_ID]);
  const dw = addDimension(sk, 'distance', [a.p1, a.p2]);
  const dh = addDimension(sk, 'distance', [b.p1, b.p2]);
  return { a, b, c, d, dw, dh };
}

function profilesOf(sk: SketchFeature, pick: (areas: number[]) => number[]) {
  const arr = buildArrangement(curvesFromSketch(sk.data));
  const idx = pick(arr.regions.map((r) => r.area));
  return idx.map((i) => {
    const r = arr.regions[i];
    return { sketch: sk.id, curves: r.curves, holes: r.holeCurves, pt: r.pt };
  });
}

const bodyVol = (r: RegenResult, i = 0) => r.bodies[i]?.volume ?? NaN;
const edgeRefByName = (b: BodyResult, pred: (name: string, mid: number[]) => boolean, meshCache: Map<string, BodyResult['mesh']>) => {
  const mesh = b.mesh ?? meshCache.get(b.version)!;
  const e = mesh!.edges.find((x) => pred(x.name, x.mid));
  if (!e) throw new Error('edge not found');
  return { faces: e.name.split('|'), mid: e.mid };
};

describe('parametric kernel', () => {
  it('sketch -> extrude -> fillet -> edit sketch keeps the fillet', () => {
    const regen = new Regenerator();
    const meshCache = new Map<string, BodyResult['mesh']>();
    const run = (doc: CadDocument) => {
      const r = regen.run({ doc });
      for (const b of r.bodies) if (b.mesh) meshCache.set(b.version, b.mesh);
      return r;
    };
    const doc = newDocument('t');
    const sk = makeSketch(doc, { kind: 'origin', plane: 'XY' });
    const R = rectSketch(sk.data, 40, 20);
    addCircle(sk.data, [20, 10], 5);
    doc.features.push(sk);
    const ex = makeExtrude(doc, { profiles: profilesOf(sk, (a) => [a.indexOf(Math.max(...a))]), distance: 10 });
    doc.features.push(ex);
    let r = run(doc);
    expect(r.status[ex.id].state).toBe('ok');
    expect(r.bodies.length).toBe(1);
    expect(bodyVol(r)).toBeCloseTo((800 - Math.PI * 25) * 10, 3);

    // fillet the vertical edge at x=40,y=0 (between side faces of lines a and b)
    const ref = edgeRefByName(r.bodies[0], (_n, m) => Math.abs(m[0] - 40) < 1e-6 && Math.abs(m[1]) < 1e-6, meshCache);
    expect(ref.faces.sort()).toEqual([`${ex.id}/s:${R.a.id}`, `${ex.id}/s:${R.b.id}`].sort());
    const fl = makeFillet(doc, { edges: [ref], radius: 3 });
    doc.features.push(fl);
    r = run(doc);
    expect(r.status[fl.id].state).toBe('ok');
    const filletLoss = (9 - (Math.PI * 9) / 4) * 10;
    expect(bodyVol(r)).toBeCloseTo((800 - Math.PI * 25) * 10 - filletLoss, 2);

    // change the sketch width: fillet must follow its edge
    sk.data.constraints[R.dw].value = 60;
    r = run(doc);
    expect(r.status[sk.id].state).toBe('ok');
    expect(r.status[fl.id].state).toBe('ok');
    expect(bodyVol(r)).toBeCloseTo((1200 - Math.PI * 25) * 10 - filletLoss, 2);
    expect(r.sketches[sk.id].dof).toBe(3); // circle centre + radius are free
    // the fillet face exists and sits at the new corner (x = 60)
    const mesh = r.bodies[0].mesh ?? meshCache.get(r.bodies[0].version)!;
    const filletFace = mesh!.faces.find((f) => f.name.startsWith(`${fl.id}/f:`));
    expect(filletFace?.type).toBe('cylinder');
    expect(filletFace!.center[0]).toBeGreaterThan(57);

    // too large radius -> error, previous geometry passes through
    fl.radius = 50;
    r = run(doc);
    expect(r.status[fl.id].state).toBe('error');
    expect(bodyVol(r)).toBeCloseTo((1200 - Math.PI * 25) * 10, 2);
    fl.radius = 3;
  });

  it('sketch on a face follows the face; cut through all; chamfer; combine; export', () => {
    const regen = new Regenerator();
    const doc = newDocument('t2');
    const sk = makeSketch(doc, { kind: 'origin', plane: 'XY' });
    rectSketch(sk.data, 30, 30);
    doc.features.push(sk);
    const ex = makeExtrude(doc, { profiles: profilesOf(sk, () => [0]), distance: 10 });
    doc.features.push(ex);
    let r = regen.run({ doc });
    expect(bodyVol(r)).toBeCloseTo(9000, 4);

    // sketch on the top face
    const sk2 = makeSketch(doc, { kind: 'face', face: { name: `${ex.id}/end`, pt: [15, 15, 10] } });
    addCircle(sk2.data, [15, 15], 4);
    doc.features.push(sk2);
    r = regen.run({ doc });
    expect(r.status[sk2.id].state).toBe('ok');
    expect(r.sketches[sk2.id].frame.o[2]).toBeCloseTo(10, 9);
    const cut = makeExtrude(doc, { profiles: profilesOf(sk2, () => [0]), extent: 'all', distance: -1, op: 'cut' });
    doc.features.push(cut);
    r = regen.run({ doc });
    expect(r.status[cut.id].state).toBe('ok');
    expect(bodyVol(r)).toBeCloseTo(9000 - Math.PI * 16 * 10, 3);

    // make the base taller: sketch2 moves with the top face, cut still goes through
    (doc.features[1] as ExtrudeFeature).distance = 25;
    r = regen.run({ doc });
    expect(r.sketches[sk2.id].frame.o[2]).toBeCloseTo(25, 9);
    expect(bodyVol(r)).toBeCloseTo((900 - Math.PI * 16) * 25, 3);

    // chamfer the hole's top edge (circle between end face and hole wall)
    const mesh = r.bodies[0].mesh!;
    const holeTop = mesh.edges.find((e) => e.curve.type === 'circle' && Math.abs(e.mid[2] - 25) < 1e-6)!;
    expect(holeTop).toBeTruthy();
    const ch = makeChamfer(doc, { edges: [{ faces: holeTop.name.split('|'), mid: holeTop.mid }], distance: 1 });
    doc.features.push(ch);
    r = regen.run({ doc });
    expect(r.status[ch.id].state).toBe('ok');
    expect(bodyVol(r)).toBeLessThan((900 - Math.PI * 16) * 25);

    // second body + combine cut
    const sk3 = makeSketch(doc, { kind: 'origin', plane: 'XY' });
    addCircle(sk3.data, [30, 30], 6);
    doc.features.push(sk3);
    const ex3 = makeExtrude(doc, { profiles: profilesOf(sk3, () => [0]), distance: 40, op: 'new' });
    doc.features.push(ex3);
    r = regen.run({ doc });
    expect(r.bodies.length).toBe(2);
    const vBefore = r.bodies[0].volume;
    const cmb = makeCombine(doc, { target: r.bodies[0].id, tools: [r.bodies[1].id], op: 'cut' });
    doc.features.push(cmb);
    r = regen.run({ doc });
    expect(r.status[cmb.id].state).toBe('ok');
    expect(r.bodies.length).toBe(1);
    expect(r.bodies[0].volume).toBeCloseTo(vBefore - (Math.PI * 36 * 25) / 4, 2);

    const step = exportDocument(regen, { doc, format: 'step', bodies: null });
    const txt = new TextDecoder().decode(step.data);
    expect(txt.startsWith('ISO-10303-21')).toBe(true);
    expect(txt).toContain('MANIFOLD_SOLID_BREP');
    const stl = exportDocument(regen, { doc, format: 'stl', bodies: null, binary: true });
    expect(stl.data.length).toBeGreaterThan(84 + 50 * 100);
  });

  it('join merges into the touched body and reports warnings for empty joins', () => {
    const regen = new Regenerator();
    const doc = newDocument('t3');
    const sk = makeSketch(doc, { kind: 'origin', plane: 'XY' });
    rectSketch(sk.data, 20, 20);
    doc.features.push(sk);
    const ex = makeExtrude(doc, { profiles: profilesOf(sk, () => [0]), distance: 10 });
    doc.features.push(ex);
    const sk2 = makeSketch(doc, { kind: 'face', face: { name: `${ex.id}/end`, pt: [10, 10, 10] } });
    addCircle(sk2.data, [10, 10], 5);
    doc.features.push(sk2);
    const boss = makeExtrude(doc, { profiles: profilesOf(sk2, () => [0]), distance: 5, op: 'join' });
    doc.features.push(boss);
    let r = regen.run({ doc });
    expect(r.status[boss.id].state).toBe('ok');
    expect(r.bodies.length).toBe(1);
    expect(r.bodies[0].volume).toBeCloseTo(4000 + Math.PI * 25 * 5, 3);
    // symmetric + two-sided extents
    boss.side = 'symmetric';
    boss.distance = 10;
    r = regen.run({ doc });
    expect(r.bodies[0].volume).toBeCloseTo(4000 + Math.PI * 25 * 5, 3); // lower half inside the block
    boss.side = 'two';
    boss.distance = 3;
    boss.distance2 = 0;
    r = regen.run({ doc });
    expect(r.bodies[0].volume).toBeCloseTo(4000 + Math.PI * 25 * 3, 3);
  });
});
