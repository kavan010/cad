import { beforeAll, describe, expect, it } from 'vitest';
import initOC from 'replicad-opencascadejs';
import { setOC } from '../src/kernel/occ';
import { Regenerator } from '../src/kernel/regen';
import {
  makeExtrude,
  makeHole,
  makeLoft,
  makeMirror,
  makePattern,
  makePlane,
  makePressPull,
  makeRevolve,
  makeShell,
  makeSketch,
  makeSweep,
  newDocument,
} from '../src/doc/factory';
import type { CadDocument, SketchFeature } from '../src/doc/types';
import { addCircle, addConstraint, addLine, addPoint } from '../src/sketch/edit';
import { curvesFromSketch } from '../src/sketch/geom';
import { buildArrangement } from '../src/sketch/regions';
import type { SketchData } from '../src/sketch/types';

beforeAll(async () => {
  setOC(await initOC({ print: () => {}, printErr: () => {} }));
});

function rect(sk: SketchData, x0: number, y0: number, x1: number, y1: number) {
  const L = [addLine(sk, [x0, y0], [x1, y0]), addLine(sk, [x1, y0], [x1, y1]), addLine(sk, [x1, y1], [x0, y1]), addLine(sk, [x0, y1], [x0, y0])];
  for (let i = 0; i < 4; i++) addConstraint(sk, 'coincident', [L[i].p2, L[(i + 1) % 4].p1]);
  return L;
}
const prof = (sk: SketchFeature, i = 0) => {
  const r = buildArrangement(curvesFromSketch(sk.data)).regions[i];
  return [{ sketch: sk.id, curves: r.curves, holes: r.holeCurves, pt: r.pt }];
};
const run = (doc: CadDocument) => new Regenerator().run({ doc });
const statusOf = (doc: CadDocument, r: ReturnType<typeof run>) => doc.features.map((f) => `${f.type}:${r.status[f.id]?.state}${r.status[f.id]?.message ? ' ' + r.status[f.id]?.message : ''}`);

/** 20x20x20 box on XY at the origin corner. */
function boxDoc(size = 20) {
  const doc = newDocument('t');
  const s = makeSketch(doc, { kind: 'origin', plane: 'XY' });
  rect(s.data, 0, 0, size, size);
  doc.features.push(s);
  const e = makeExtrude(doc, { profiles: prof(s), distance: size });
  doc.features.push(e);
  return { doc, sketch: s, extrude: e };
}

describe('revolve', () => {
  it('full revolve of a rectangle about a sketch line is a tube', () => {
    const doc = newDocument('r');
    const s = makeSketch(doc, { kind: 'origin', plane: 'XZ' });
    rect(s.data, 5, 0, 10, 20);
    const ax = addLine(s.data, [0, 0], [0, 30], true);
    doc.features.push(s);
    doc.features.push(makeRevolve(doc, { profiles: prof(s), axis: { kind: 'sketchLine', sketch: s.id, line: ax.id } }));
    const r = run(doc);
    expect(statusOf(doc, r)).toEqual(['sketch:ok', 'revolve:ok']);
    expect(r.bodies[0].volume).toBeCloseTo(Math.PI * (100 - 25) * 20, 3);
  });
  it('half revolve about world Z with the profile touching the axis', () => {
    const doc = newDocument('r');
    const s = makeSketch(doc, { kind: 'origin', plane: 'XZ' });
    rect(s.data, 0, 0, 10, 20);
    doc.features.push(s);
    doc.features.push(makeRevolve(doc, { profiles: prof(s), axis: { kind: 'world', axis: 'Z' }, angle: Math.PI }));
    const r = run(doc);
    expect(statusOf(doc, r)).toEqual(['sketch:ok', 'revolve:ok']);
    expect(r.bodies[0].volume).toBeCloseTo((Math.PI * 100 * 20) / 2, 3);
  });
  it('rejects an axis crossing the profile', () => {
    const doc = newDocument('r');
    const s = makeSketch(doc, { kind: 'origin', plane: 'XZ' });
    rect(s.data, -5, 0, 10, 20);
    doc.features.push(s);
    doc.features.push(makeRevolve(doc, { profiles: prof(s), axis: { kind: 'world', axis: 'Z' } }));
    const r = run(doc);
    expect(r.status[doc.features[1].id].state).toBe('error');
  });
});

describe('hole', () => {
  it('drills through-all simple and counterbored holes from the top face', () => {
    const { doc, extrude } = boxDoc();
    const s = makeSketch(doc, { kind: 'face', face: { name: `${extrude.id}/end`, pt: [10, 10, 20] } });
    addPoint(s.data, [5, 5]);
    addPoint(s.data, [15, 15]);
    doc.features.push(s);
    doc.features.push(makeHole(doc, { sketch: s.id, diameter: 4, extent: 'all' }));
    const r = run(doc);
    expect(statusOf(doc, r)).toEqual(['sketch:ok', 'extrude:ok', 'sketch:ok', 'hole:ok']);
    expect(r.bodies[0].volume).toBeCloseTo(8000 - 2 * Math.PI * 4 * 20, 2);

    const doc2 = boxDoc().doc;
    const s2 = makeSketch(doc2, { kind: 'face', face: { name: `${doc2.features[1].id}/end`, pt: [10, 10, 20] } });
    addPoint(s2.data, [10, 10]);
    doc2.features.push(s2);
    doc2.features.push(makeHole(doc2, { sketch: s2.id, kind: 'counterbore', diameter: 4, cbDiameter: 8, cbDepth: 5, extent: 'distance', depth: 15, tipAngle: 0 }));
    const r2 = run(doc2);
    expect(r2.status[doc2.features[3].id].state).toBe('ok');
    expect(r2.bodies[0].volume).toBeCloseTo(8000 - Math.PI * 16 * 5 - Math.PI * 4 * 10, 2);
  });
  it('countersink and drill point', () => {
    const { doc, extrude } = boxDoc();
    const s = makeSketch(doc, { kind: 'face', face: { name: `${extrude.id}/end`, pt: [10, 10, 20] } });
    addPoint(s.data, [10, 10]);
    doc.features.push(s);
    doc.features.push(makeHole(doc, { sketch: s.id, kind: 'countersink', diameter: 4, csDiameter: 8, csAngle: Math.PI / 2, extent: 'distance', depth: 10 }));
    const r = run(doc);
    expect(r.status[doc.features[3].id].state).toBe('ok');
    // cone frustum r 4->2 over h 2, cylinder r2 from 2..10, tip cone h = 2/tan(59°)
    const frustum = (Math.PI * 2 * (16 + 8 + 4)) / 3;
    const cyl = Math.PI * 4 * 8;
    const tip = (Math.PI * 4 * (2 / Math.tan((59 * Math.PI) / 180))) / 3;
    expect(r.bodies[0].volume).toBeCloseTo(8000 - frustum - cyl - tip, 2);
  });
});

describe('shell / press pull', () => {
  it('shells a box with the top face removed', () => {
    const { doc, extrude } = boxDoc();
    doc.features.push(makeShell(doc, { faces: [{ name: `${extrude.id}/end`, pt: [10, 10, 20] }], thickness: 2 }));
    const r = run(doc);
    expect(statusOf(doc, r)).toEqual(['sketch:ok', 'extrude:ok', 'shell:ok']);
    expect(r.bodies[0].volume).toBeCloseTo(8000 - 16 * 16 * 18, 2);
  });
  it('hollows a closed body', () => {
    const { doc, extrude } = boxDoc();
    doc.features.push(makeShell(doc, { body: extrude.id, thickness: 2 }));
    const r = run(doc);
    expect(statusOf(doc, r)).toEqual(['sketch:ok', 'extrude:ok', 'shell:ok']);
    expect(r.bodies[0].volume).toBeCloseTo(8000 - 16 * 16 * 16, 2);
  });
  it('pulls and pushes a planar face and keeps its name', () => {
    const { doc, extrude } = boxDoc();
    const pp = makePressPull(doc, { face: { name: `${extrude.id}/end`, pt: [10, 10, 20] }, distance: 5 });
    doc.features.push(pp);
    const s = makeSketch(doc, { kind: 'face', face: { name: `${extrude.id}/end`, pt: [10, 10, 25] } });
    doc.features.push(s);
    let r = run(doc);
    expect(statusOf(doc, r)).toEqual(['sketch:ok', 'extrude:ok', 'pressPull:ok', 'sketch:ok']);
    expect(r.bodies[0].volume).toBeCloseTo(20 * 20 * 25, 3);
    expect(r.bodies[0].mesh!.faces.length).toBe(6);
    expect(r.sketches[s.id].frame.o[2]).toBeCloseTo(25, 6);
    pp.distance = -8;
    r = run(doc);
    expect(r.bodies[0].volume).toBeCloseTo(20 * 20 * 12, 3);
    expect(r.sketches[s.id].frame.o[2]).toBeCloseTo(12, 6);
  });
});

describe('mirror / pattern', () => {
  it('mirrors and joins across a touching plane', () => {
    const { doc, extrude } = boxDoc();
    doc.features.push(makeMirror(doc, { bodies: [extrude.id], plane: { kind: 'origin', plane: 'YZ' }, join: true }));
    const r = run(doc);
    expect(statusOf(doc, r)).toEqual(['sketch:ok', 'extrude:ok', 'mirror:ok']);
    expect(r.bodies.length).toBe(1);
    expect(r.bodies[0].volume).toBeCloseTo(16000, 3);
    expect(r.bodies[0].mesh!.faces.length).toBe(6);
  });
  it('mirrors to a separate body', () => {
    const { doc, extrude } = boxDoc();
    doc.features.push(makeMirror(doc, { bodies: [extrude.id], plane: { kind: 'origin', plane: 'XZ' }, join: false }));
    const r = run(doc);
    expect(r.bodies.length).toBe(2);
    expect(r.bodies[1].volume).toBeCloseTo(8000, 3);
    expect(r.bodies[1].bbox[1][1]).toBeCloseTo(0, 6);
  });
  it('circular and rectangular patterns', () => {
    const doc = newDocument('p');
    const s = makeSketch(doc, { kind: 'origin', plane: 'XY' });
    rect(s.data, 20, -2, 24, 2);
    doc.features.push(s);
    const e = makeExtrude(doc, { profiles: prof(s), distance: 5 });
    doc.features.push(e);
    doc.features.push(makePattern(doc, { kind: 'circ', bodies: [e.id], axis: { kind: 'world', axis: 'Z' }, count: 6, spacing: 2 * Math.PI, join: false }));
    let r = run(doc);
    expect(r.bodies.length).toBe(6);
    expect(r.bodies.reduce((a, b) => a + b.volume, 0)).toBeCloseTo(6 * 80, 3);
    doc.features[2] = makePattern(doc, { kind: 'rect', bodies: [e.id], axis: { kind: 'world', axis: 'X' }, count: 3, spacing: 10, dir2: { kind: 'world', axis: 'Y' }, count2: 2, spacing2: 10, join: true });
    r = run(doc);
    expect(statusOf(doc, r)[2]).toBe('pattern:ok');
    expect(r.bodies.reduce((a, b) => a + b.volume, 0)).toBeCloseTo(6 * 80, 3);
  });
});

describe('loft / sweep', () => {
  it('lofts a square into a circle', () => {
    const doc = newDocument('l');
    const s1 = makeSketch(doc, { kind: 'origin', plane: 'XY' });
    rect(s1.data, -10, -10, 10, 10);
    doc.features.push(s1);
    const pl = makePlane(doc, { kind: 'origin', plane: 'XY' }, 30);
    doc.features.push(pl);
    const s2 = makeSketch(doc, { kind: 'plane', id: pl.id });
    addCircle(s2.data, [0, 0], 6);
    doc.features.push(s2);
    doc.features.push(makeLoft(doc, { profiles: [...prof(s1), ...prof(s2)] }));
    const r = run(doc);
    expect(statusOf(doc, r)).toEqual(['sketch:ok', 'plane:ok', 'sketch:ok', 'loft:ok']);
    expect(r.bodies[0].volume).toBeGreaterThan(Math.PI * 36 * 30);
    expect(r.bodies[0].volume).toBeLessThan(400 * 30);
  });
  it('sweeps a circle along an L path', () => {
    const doc = newDocument('s');
    const s1 = makeSketch(doc, { kind: 'origin', plane: 'XY' });
    addCircle(s1.data, [0, 0], 2);
    doc.features.push(s1);
    const s2 = makeSketch(doc, { kind: 'origin', plane: 'XZ' });
    const l1 = addLine(s2.data, [0, 0], [0, 30]);
    doc.features.push(s2);
    void l1;
    doc.features.push(makeSweep(doc, { profiles: prof(s1), path: s2.id }));
    const r = run(doc);
    expect(statusOf(doc, r)).toEqual(['sketch:ok', 'sketch:ok', 'sweep:ok']);
    expect(r.bodies[0].volume).toBeCloseTo(Math.PI * 4 * 30, 2);
  });
  it('mitres sharp path corners and keeps profile holes', () => {
    const doc = newDocument('s');
    const s1 = makeSketch(doc, { kind: 'origin', plane: 'XY' });
    addCircle(s1.data, [0, 0], 3);
    addCircle(s1.data, [0, 0], 2);
    doc.features.push(s1);
    const s2 = makeSketch(doc, { kind: 'origin', plane: 'XZ' });
    const a = addLine(s2.data, [0, 0], [0, 30]);
    const b = addLine(s2.data, [0, 30], [25, 30]);
    addConstraint(s2.data, 'coincident', [a.p2, b.p1]);
    doc.features.push(s2);
    // the ring region (outer circle minus inner) is region index of the annulus
    const regions = buildArrangement(curvesFromSketch(s1.data)).regions;
    const ring = regions.find((x) => x.holeCurves.length === 1)!;
    doc.features.push(makeSweep(doc, { profiles: [{ sketch: s1.id, curves: ring.curves, holes: ring.holeCurves, pt: ring.pt }], path: s2.id }));
    const r = run(doc);
    expect(statusOf(doc, r)).toEqual(['sketch:ok', 'sketch:ok', 'sweep:ok']);
    // a mitred tube has exactly area x centreline length
    expect(r.bodies[0].volume).toBeCloseTo(Math.PI * (9 - 4) * 55, 1);
  });
});
