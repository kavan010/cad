import { describe, expect, it } from 'vitest';
import { addCircle, addConstraint, addLine, pointPos } from '../src/sketch/edit';
import { applyExtend, chainOf, cornerChamfer, cornerFillet, findCorner, mirrorEntities, offsetEntities, planExtend, trimCurve, trimSpan, nearestOnCurveParam } from '../src/sketch/ops';
import { applySolution, solveSketch } from '../src/sketch/solver';
import { curvesFromSketch } from '../src/sketch/geom';
import { buildArrangement } from '../src/sketch/regions';
import { AXIS_Y_ID, emptySketch, type SketchData } from '../src/sketch/types';

function rect(sk: SketchData, x0: number, y0: number, x1: number, y1: number) {
  const L = [addLine(sk, [x0, y0], [x1, y0]), addLine(sk, [x1, y0], [x1, y1]), addLine(sk, [x1, y1], [x0, y1]), addLine(sk, [x0, y1], [x0, y0])];
  for (let i = 0; i < 4; i++) addConstraint(sk, 'coincident', [L[i].p2, L[(i + 1) % 4].p1]);
  addConstraint(sk, 'horizontal', [L[0].id]);
  addConstraint(sk, 'horizontal', [L[2].id]);
  addConstraint(sk, 'vertical', [L[1].id]);
  addConstraint(sk, 'vertical', [L[3].id]);
  return L;
}
const solve = (sk: SketchData) => {
  const r = solveSketch(sk, { analyze: true });
  return { r, sk: applySolution(sk, r) };
};
const regions = (sk: SketchData) => buildArrangement(curvesFromSketch(sk)).regions;

describe('sketch operations', () => {
  it('trim removes the span under the cursor and keeps the rest constrained', () => {
    let sk = emptySketch();
    rect(sk, 0, 0, 40, 20);
    const cut = addLine(sk, [20, -10], [20, 30]);
    // trim the part below the rectangle
    const span = trimSpan(sk, cut.id, nearestOnCurveParam(sk, cut.id, [20, -5]))!;
    expect(span.whole).toBe(false);
    expect(trimCurve(sk, span).ok).toBe(true);
    const res = solve(sk);
    expect(res.r.ok).toBe(true);
    sk = res.sk;
    expect(pointPos(sk, cut.p1)[1]).toBeCloseTo(0, 6);
    // trim the part above, then middle piece of the top edge
    const sp2 = trimSpan(sk, cut.id, nearestOnCurveParam(sk, cut.id, [20, 25]))!;
    trimCurve(sk, sp2);
    sk = solve(sk).sk;
    expect(regions(sk).length).toBe(2);
  });

  it('trim of a circle between two cuts leaves an arc', () => {
    let sk = emptySketch();
    const c = addCircle(sk, [0, 0], 10);
    addLine(sk, [-20, 0], [20, 0]);
    const span = trimSpan(sk, c.id, nearestOnCurveParam(sk, c.id, [0, 10]))!;
    expect(trimCurve(sk, span).ok).toBe(true);
    expect(sk.entities[c.id].type).toBe('arc');
    sk = solve(sk).sk;
    // lower semicircle remains: arc + line form one region (the half disk)
    const r = regions(sk);
    expect(r.length).toBe(1);
    expect(r[0].area).toBeCloseTo((Math.PI * 100) / 2, 3);
  });

  it('corner fillet and chamfer produce tangent, solvable geometry', () => {
    let sk = emptySketch();
    rect(sk, 0, 0, 40, 20);
    const cn = findCorner(sk, [40, 20], 1)!;
    expect(cn).toBeTruthy();
    expect(cornerFillet(sk, cn, 5).ok).toBe(true);
    let res = solve(sk);
    expect(res.r.ok).toBe(true);
    sk = res.sk;
    const reg = regions(sk);
    expect(reg.length).toBe(1);
    expect(reg[0].area).toBeCloseTo(800 - (25 - (Math.PI * 25) / 4), 3);
    const cn2 = findCorner(sk, [0, 0], 1)!;
    expect(cornerChamfer(sk, cn2, 4).ok).toBe(true);
    res = solve(sk);
    expect(res.r.ok).toBe(true);
    expect(regions(res.sk)[0].area).toBeCloseTo(800 - (25 - (Math.PI * 25) / 4) - 8, 3);
  });

  it('mirror is driven by symmetric constraints', () => {
    let sk = emptySketch();
    const l = addLine(sk, [5, 0], [12, 7]);
    const m = mirrorEntities(sk, [l.id], AXIS_Y_ID);
    expect(m.ok).toBe(true);
    sk = solve(sk).sk;
    const copy = sk.entities[m.created[0]] as { p1: string; p2: string };
    expect(pointPos(sk, copy.p1)[0]).toBeCloseTo(-5, 6);
    // move the original: the copy follows
    const r = solveSketch(sk, { dragPoints: [{ id: l.p2, to: [20, 3] }] });
    expect(r.points[copy.p2][0]).toBeCloseTo(-20, 3);
    expect(r.points[copy.p2][1]).toBeCloseTo(3, 3);
  });

  it('offset of a closed chain is fully determined by the source', () => {
    let sk = emptySketch();
    const L = rect(sk, 0, 0, 40, 20);
    const before = solve(sk).r.dof;
    const chain = chainOf(sk, L[0].id);
    expect(chain.length).toBe(4);
    const o = offsetEntities(sk, chain, 3);
    expect(o.ok).toBe(true);
    const res = solve(sk);
    expect(res.r.ok).toBe(true);
    expect(res.r.dof).toBe(before);
    const areas = regions(res.sk).map((r) => r.area).sort((a, b) => a - b);
    // offset to the left of travel (CCW rectangle) goes inwards: 34 x 14 inner + ring
    expect(areas[1]).toBeCloseTo(34 * 14, 4);
    expect(areas[0]).toBeCloseTo(800 - 34 * 14, 4);
  });

  it('offset of an open chain pins the free ends', () => {
    let sk = emptySketch();
    const a = addLine(sk, [0, 0], [20, 0]);
    const b = addLine(sk, [20, 0], [20, 15]);
    addConstraint(sk, 'coincident', [a.p2, b.p1]);
    const before = solve(sk).r.dof;
    expect(offsetEntities(sk, chainOf(sk, a.id), 2).ok).toBe(true);
    const res = solve(sk);
    expect(res.r.ok).toBe(true);
    expect(res.r.dof).toBe(before);
  });

  it('extend a line to a circle', () => {
    let sk = emptySketch();
    const c = addCircle(sk, [30, 0], 5);
    void c;
    const l = addLine(sk, [0, 0], [10, 0]);
    const plan = planExtend(sk, l.id, [9, 0])!;
    expect(plan).toBeTruthy();
    expect(plan.to[0]).toBeCloseTo(25, 6);
    applyExtend(sk, plan);
    sk = solve(sk).sk;
    expect(pointPos(sk, l.p2)[0]).toBeCloseTo(25, 6);
  });
});
