import { beforeAll, describe, expect, it } from 'vitest';
import initOC from 'replicad-opencascadejs';
import { setOC } from '../src/kernel/occ';
import { Regenerator } from '../src/kernel/regen';
import { newDocument, makeExtrude, makeSketch } from '../src/doc/factory';
import type { SketchFeature } from '../src/doc/types';
import { addConstraint, addLine } from '../src/sketch/edit';
import { curvesFromSketch } from '../src/sketch/geom';
import { buildArrangement } from '../src/sketch/regions';
import type { SketchData } from '../src/sketch/types';

beforeAll(async () => {
  setOC(await initOC({ print: () => {}, printErr: () => {} }));
});

function rect(sk: SketchData, x0: number, y0: number, x1: number, y1: number) {
  const L = [addLine(sk, [x0, y0], [x1, y0]), addLine(sk, [x1, y0], [x1, y1]), addLine(sk, [x1, y1], [x0, y1]), addLine(sk, [x0, y1], [x0, y0])];
  for (let i = 0; i < 4; i++) addConstraint(sk, 'coincident', [L[i].p2, L[(i + 1) % 4].p1]);
}
const prof = (sk: SketchFeature) => {
  const r = buildArrangement(curvesFromSketch(sk.data)).regions[0];
  return [{ sketch: sk.id, curves: r.curves, holes: r.holeCurves, pt: r.pt }];
};

describe('joined bodies merge into one clean solid', () => {
  it('stacked extrude with the same footprint has no seam', () => {
    const doc = newDocument('m');
    const s1 = makeSketch(doc, { kind: 'origin', plane: 'XY' });
    rect(s1.data, 0, 0, 20, 20);
    doc.features.push(s1);
    const e1 = makeExtrude(doc, { profiles: prof(s1), distance: 10 });
    doc.features.push(e1);
    const s2 = makeSketch(doc, { kind: 'face', face: { name: `${e1.id}/end`, pt: [10, 10, 10] } });
    rect(s2.data, 0, 0, 20, 20);
    doc.features.push(s2);
    doc.features.push(makeExtrude(doc, { profiles: prof(s2), distance: 10, op: 'join' }));
    const r = new Regenerator().run({ doc });
    expect(r.bodies.length).toBe(1);
    expect(r.bodies[0].volume).toBeCloseTo(8000, 4);
    expect(r.bodies[0].mesh!.faces.length).toBe(6);
    expect(r.bodies[0].mesh!.edges.length).toBe(12);
  });

  it('adjacent extrude joins and merges coplanar faces', () => {
    const doc = newDocument('m');
    const s1 = makeSketch(doc, { kind: 'origin', plane: 'XY' });
    rect(s1.data, 0, 0, 20, 20);
    doc.features.push(s1);
    doc.features.push(makeExtrude(doc, { profiles: prof(s1), distance: 10 }));
    const s2 = makeSketch(doc, { kind: 'origin', plane: 'XY' });
    rect(s2.data, 20, 0, 40, 20);
    doc.features.push(s2);
    doc.features.push(makeExtrude(doc, { profiles: prof(s2), distance: 10, op: 'join' }));
    const r = new Regenerator().run({ doc });
    expect(r.bodies.length).toBe(1);
    expect(r.bodies[0].mesh!.faces.length).toBe(6);
    expect(r.bodies[0].mesh!.edges.length).toBe(12);
  });

  it('extrudes a planar body face directly (Fusion style)', () => {
    const doc = newDocument('f');
    const s1 = makeSketch(doc, { kind: 'origin', plane: 'XY' });
    rect(s1.data, 0, 0, 20, 20);
    doc.features.push(s1);
    const e1 = makeExtrude(doc, { profiles: prof(s1), distance: 10 });
    doc.features.push(e1);
    const e2 = makeExtrude(doc, { profiles: [], faces: [{ name: `${e1.id}/end`, pt: [10, 10, 10] }], distance: 5, op: 'join' });
    doc.features.push(e2);
    const s2 = makeSketch(doc, { kind: 'face', face: { name: `${e2.id}/end`, pt: [10, 10, 15] } });
    doc.features.push(s2);
    let r = new Regenerator().run({ doc });
    expect(r.status[e2.id].state).toBe('ok');
    expect(r.bodies.length).toBe(1);
    expect(r.bodies[0].volume).toBeCloseTo(6000, 4);
    expect(r.bodies[0].mesh!.faces.length).toBe(6);
    expect(r.sketches[s2.id].frame.o[2]).toBeCloseTo(15, 9);
    e2.distance = -4;
    e2.op = 'cut';
    r = new Regenerator().run({ doc });
    expect(r.bodies[0].volume).toBeCloseTo(2400, 4);
  });
});
