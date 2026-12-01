import { beforeAll, describe, expect, it } from 'vitest';
import initOC from 'replicad-opencascadejs';
import { setOC } from '../src/kernel/occ';
import { Regenerator } from '../src/kernel/regen';
import { makeExtrude, makeJoint, makeMove, makeSketch, newDocument } from '../src/doc/factory';
import type { CadDocument } from '../src/doc/types';
import { addConstraint, addLine } from '../src/sketch/edit';
import { curvesFromSketch } from '../src/sketch/geom';
import { buildArrangement } from '../src/sketch/regions';

beforeAll(async () => {
  setOC(await initOC({ print: () => {}, printErr: () => {} }));
});

/** Adds a w x w x h box with its corner at (x, y, 0); returns the extrude id. */
function box(doc: CadDocument, x: number, y: number, w: number, h: number) {
  const s = makeSketch(doc, { kind: 'origin', plane: 'XY' });
  const L = [addLine(s.data, [x, y], [x + w, y]), addLine(s.data, [x + w, y], [x + w, y + w]), addLine(s.data, [x + w, y + w], [x, y + w]), addLine(s.data, [x, y + w], [x, y])];
  for (let i = 0; i < 4; i++) addConstraint(s.data, 'coincident', [L[i].p2, L[(i + 1) % 4].p1]);
  doc.features.push(s);
  const r = buildArrangement(curvesFromSketch(s.data)).regions[0];
  const e = makeExtrude(doc, { profiles: [{ sketch: s.id, curves: r.curves, holes: r.holeCurves, pt: r.pt }], distance: h, op: 'new' });
  doc.features.push(e);
  return e.id;
}
const run = (doc: CadDocument) => new Regenerator().run({ doc });
const bb = (r: ReturnType<typeof run>, i: number) => r.bodies[i].bbox.map((p) => p.map((v) => Math.round(v * 1e6) / 1e6 + 0));

describe('move', () => {
  it('translates, rotates and copies bodies', () => {
    const doc = newDocument('m');
    const a = box(doc, 0, 0, 10, 10);
    const mv = makeMove(doc, { bodies: [a], translate: [5, 0, 0] });
    doc.features.push(mv);
    let r = run(doc);
    expect(bb(r, 0)).toEqual([[5, 0, 0], [15, 10, 10]]);
    mv.translate = [0, 0, 0];
    mv.axis = { kind: 'world', axis: 'Z' };
    mv.angle = Math.PI / 2;
    r = run(doc);
    expect(bb(r, 0)).toEqual([[-10, 0, 0], [0, 10, 10]]);
    mv.copy = true;
    r = run(doc);
    expect(r.bodies.length).toBe(2);
    expect(bb(r, 0)).toEqual([[0, 0, 0], [10, 10, 10]]);
  });
  it('keeps face names so sketches on moved faces follow', () => {
    const doc = newDocument('m');
    const a = box(doc, 0, 0, 10, 10);
    doc.features.push(makeMove(doc, { bodies: [a], translate: [0, 0, 7] }));
    const s = makeSketch(doc, { kind: 'face', face: { name: `${a}/end`, pt: [5, 5, 17] } });
    doc.features.push(s);
    const r = run(doc);
    expect(r.status[s.id].state).toBe('ok');
    expect(r.sketches[s.id].frame.o[2]).toBeCloseTo(17, 9);
  });
});

describe('joint', () => {
  it('seats one body on another and drives revolute / slider values', () => {
    const doc = newDocument('j');
    const a = box(doc, 0, 0, 20, 20);
    const b = box(doc, 100, 0, 10, 10);
    const j = makeJoint(doc, { moving: { kind: 'face', face: { name: `${b}/start`, pt: [105, 5, 0] } }, fixed: { kind: 'face', face: { name: `${a}/end`, pt: [10, 10, 20] } } });
    doc.features.push(j);
    let r = run(doc);
    expect(r.status[j.id].state).toBe('ok');
    expect(bb(r, 1)).toEqual([[5, 5, 20], [15, 15, 30]]);
    j.kind = 'slider';
    j.offset = 5;
    r = run(doc);
    expect(bb(r, 1)).toEqual([[5, 5, 25], [15, 15, 35]]);
    j.kind = 'revolute';
    j.offset = 0;
    j.angle = Math.PI / 4;
    r = run(doc);
    const h = 5 * Math.SQRT2;
    const got = bb(r, 1);
    expect(got[0][0]).toBeCloseTo(10 - h, 6);
    expect(got[1][1]).toBeCloseTo(10 + h, 6);
    j.angle = 0;
    j.flip = true;
    r = run(doc);
    expect(bb(r, 1)).toEqual([[5, 5, 10], [15, 15, 20]]);
  });
  it('rejects snaps on the same body', () => {
    const doc = newDocument('j');
    const a = box(doc, 0, 0, 20, 20);
    const j = makeJoint(doc, { moving: { kind: 'face', face: { name: `${a}/start`, pt: [10, 10, 0] } }, fixed: { kind: 'face', face: { name: `${a}/end`, pt: [10, 10, 20] } } });
    doc.features.push(j);
    expect(run(doc).status[j.id].state).toBe('error');
  });
});
