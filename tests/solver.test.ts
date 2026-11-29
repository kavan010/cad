import { describe, expect, it } from 'vitest';
import { addArc, addCircle, addConstraint, addDimension, addLine, addPoint, addSpline, pointPos } from '../src/sketch/edit';
import { applySolution, solveSketch, testConstraint } from '../src/sketch/solver';
import { emptySketch, ORIGIN_ID, AXIS_X_ID, type SketchData } from '../src/sketch/types';
import { evalBSpline, interpolateSpline } from '../src/sketch/spline';

function rect(sk: SketchData, x0: number, y0: number, x1: number, y1: number) {
  const a = addLine(sk, [x0, y0], [x1, y0]);
  const b = addLine(sk, [x1, y0], [x1, y1]);
  const c = addLine(sk, [x1, y1], [x0, y1]);
  const d = addLine(sk, [x0, y1], [x0, y0]);
  addConstraint(sk, 'coincident', [a.p2, b.p1]);
  addConstraint(sk, 'coincident', [b.p2, c.p1]);
  addConstraint(sk, 'coincident', [c.p2, d.p1]);
  addConstraint(sk, 'coincident', [d.p2, a.p1]);
  addConstraint(sk, 'horizontal', [a.id]);
  addConstraint(sk, 'horizontal', [c.id]);
  addConstraint(sk, 'vertical', [b.id]);
  addConstraint(sk, 'vertical', [d.id]);
  return { a, b, c, d };
}

const solve = (sk: SketchData) => {
  const r = solveSketch(sk, { analyze: true });
  return { r, sk: applySolution(sk, r) };
};

describe('sketch solver', () => {
  it('rectangle has 4 DOF, becomes fully constrained with dims and origin', () => {
    const sk = emptySketch();
    const R = rect(sk, 0, 0, 30, 20);
    let { r } = solve(sk);
    expect(r.ok).toBe(true);
    expect(r.dof).toBe(4);
    addDimension(sk, 'distance', [R.a.p1, R.a.p2]);
    addDimension(sk, 'distance', [R.b.p1, R.b.p2]);
    ({ r } = solve(sk));
    expect(r.dof).toBe(2);
    addConstraint(sk, 'coincident', [R.a.p1, ORIGIN_ID]);
    ({ r } = solve(sk));
    expect(r.ok).toBe(true);
    expect(r.dof).toBe(0);
    for (const id of [R.a.id, R.b.id, R.c.id, R.d.id]) expect(r.entityStatus[id]).toBe('full');
  });

  it('changing a dimension updates geometry and keeps other constraints', () => {
    let sk = emptySketch();
    const R = rect(sk, 0, 0, 30, 20);
    const dw = addDimension(sk, 'distance', [R.a.p1, R.a.p2]);
    addDimension(sk, 'distance', [R.b.p1, R.b.p2]);
    addConstraint(sk, 'coincident', [R.a.p1, ORIGIN_ID]);
    sk = solve(sk).sk;
    sk.constraints[dw].value = 55;
    const res = solve(sk);
    expect(res.r.ok).toBe(true);
    const p2 = pointPos(res.sk, R.a.p2);
    expect(p2[0]).toBeCloseTo(55, 6);
    expect(p2[1]).toBeCloseTo(0, 6);
    const top = pointPos(res.sk, R.c.p1);
    expect(top[0]).toBeCloseTo(55, 6);
    expect(top[1]).toBeCloseTo(20, 6);
    // stability: solving again does not move anything
    const again = solveSketch(res.sk, {});
    expect(again.iterations).toBe(0);
  });

  it('detects conflicting dimensions (impossible triangle)', () => {
    const sk = emptySketch();
    const a = addLine(sk, [0, 0], [10, 0]);
    const b = addLine(sk, [10, 0], [5, 8]);
    const c = addLine(sk, [5, 8], [0, 0]);
    addConstraint(sk, 'coincident', [a.p2, b.p1]);
    addConstraint(sk, 'coincident', [b.p2, c.p1]);
    addConstraint(sk, 'coincident', [c.p2, a.p1]);
    addDimension(sk, 'distance', [a.p1, a.p2], { value: 10 });
    addDimension(sk, 'distance', [b.p1, b.p2], { value: 10 });
    const d3 = addDimension(sk, 'distance', [c.p1, c.p2], { value: 30 });
    const r = solveSketch(sk, { analyze: true });
    expect(r.ok).toBe(false);
    expect(r.failed.length).toBeGreaterThan(0);
    expect(r.failed).toContain(d3);
  });

  it('flags redundant constraints', () => {
    let sk = emptySketch();
    const R = rect(sk, 0, 0, 30, 20);
    sk = solve(sk).sk;
    const t = testConstraint(sk, { id: 'x1', type: 'parallel', refs: [R.a.id, R.c.id] });
    expect(t.redundant).toBe(true);
    const t2 = testConstraint(sk, { id: 'x2', type: 'distance', refs: [R.a.p1, R.a.p2], value: 30, driving: true });
    expect(t2.ok).toBe(true);
  });

  it('line tangent to circle and point on circle', () => {
    let sk = emptySketch();
    const c = addCircle(sk, [0, 0], 10);
    const l = addLine(sk, [-20, 12], [20, 12]);
    addConstraint(sk, 'coincident', [c.c, ORIGIN_ID]);
    addConstraint(sk, 'horizontal', [l.id]);
    addConstraint(sk, 'tangent', [l.id, c.id], { sign: -1 });
    addDimension(sk, 'radius', [c.id], { value: 10 });
    const res = solve(sk);
    expect(res.r.ok).toBe(true);
    sk = res.sk;
    const y = pointPos(sk, l.p1)[1];
    expect(Math.abs(y)).toBeCloseTo(10, 6);
  });

  it('arc endpoints stay on the arc circle when radius changes', () => {
    let sk = emptySketch();
    const a = addArc(sk, [0, 0], [10, 0], [0, 10]);
    addConstraint(sk, 'coincident', [a.c, ORIGIN_ID]);
    const d = addDimension(sk, 'radius', [a.id]);
    sk = solve(sk).sk;
    sk.constraints[d].value = 25;
    const res = solve(sk);
    expect(res.r.ok).toBe(true);
    for (const p of [a.p1, a.p2]) {
      const q = pointPos(res.sk, p);
      expect(Math.hypot(q[0], q[1])).toBeCloseTo(25, 6);
    }
  });

  it('point on spline, midpoint, symmetric, equal, perpendicular, angle', () => {
    let sk = emptySketch();
    const s = addSpline(sk, [
      [0, 0],
      [10, 8],
      [20, -3],
      [30, 5],
    ]);
    const p = addPoint(sk, [12, 12]);
    const k = addConstraint(sk, 'pointOnCurve', [p, s.id], { t: 0.4 });
    let res = solve(sk);
    expect(res.r.ok).toBe(true);
    sk = res.sk;
    const sp = interpolateSpline(sk.entities[s.id].type === 'spline' ? (sk.entities[s.id] as { pts: string[] }).pts.map((id) => pointPos(sk, id)) : []);
    const on = evalBSpline(sp, sk.constraints[k].t!);
    const pp = pointPos(sk, p);
    expect(Math.hypot(on[0] - pp[0], on[1] - pp[1])).toBeLessThan(1e-6);

    sk = emptySketch();
    const l1 = addLine(sk, [0, 0], [10, 1]);
    const l2 = addLine(sk, [0, 5], [3, 12]);
    const m = addPoint(sk, [4, 4]);
    addConstraint(sk, 'midpoint', [m, l1.id]);
    addConstraint(sk, 'perpendicular', [l1.id, l2.id]);
    addConstraint(sk, 'equal', [l1.id, l2.id]);
    res = solve(sk);
    expect(res.r.ok).toBe(true);
    sk = res.sk;
    const A = pointPos(sk, l1.p1),
      B = pointPos(sk, l1.p2),
      M = pointPos(sk, m);
    expect(M[0]).toBeCloseTo((A[0] + B[0]) / 2, 6);
    const C = pointPos(sk, l2.p1),
      D = pointPos(sk, l2.p2);
    const u = [B[0] - A[0], B[1] - A[1]],
      w = [D[0] - C[0], D[1] - C[1]];
    expect(u[0] * w[0] + u[1] * w[1]).toBeCloseTo(0, 6);
    expect(Math.hypot(u[0], u[1])).toBeCloseTo(Math.hypot(w[0], w[1]), 6);

    sk = emptySketch();
    const q1 = addPoint(sk, [3, 4]);
    const q2 = addPoint(sk, [-2, 6]);
    addConstraint(sk, 'symmetric', [q1, q2, 'ay']);
    res = solve(sk);
    expect(res.r.ok).toBe(true);
    const Q1 = pointPos(res.sk, q1),
      Q2 = pointPos(res.sk, q2);
    expect(Q1[0]).toBeCloseTo(-Q2[0], 6);
    expect(Q1[1]).toBeCloseTo(Q2[1], 6);

    sk = emptySketch();
    const la = addLine(sk, [0, 0], [10, 0]);
    const lb = addLine(sk, [0, 0], [10, 6]);
    addConstraint(sk, 'coincident', [la.p1, lb.p1]);
    addConstraint(sk, 'collinear', [la.id, AXIS_X_ID]);
    const ang = addDimension(sk, 'angle', [la.id, lb.id]);
    sk.constraints[ang].value = Math.PI / 4;
    res = solve(sk);
    expect(res.r.ok).toBe(true);
    const B2 = pointPos(res.sk, lb.p2),
      A2 = pointPos(res.sk, lb.p1);
    expect(Math.atan2(B2[1] - A2[1], B2[0] - A2[0])).toBeCloseTo(Math.PI / 4, 6);
  });

  it('dragging moves free geometry but not fully constrained geometry', () => {
    let sk = emptySketch();
    const l = addLine(sk, [0, 0], [10, 0]);
    addConstraint(sk, 'horizontal', [l.id]);
    let r = solveSketch(sk, { dragPoints: [{ id: l.p2, to: [15, 5] }] });
    expect(r.ok).toBe(true);
    // horizontal: both ends move up together, dragged end reaches target
    expect(r.points[l.p2][0]).toBeCloseTo(15, 3);
    expect(r.points[l.p2][1]).toBeCloseTo(r.points[l.p1][1], 8);
    sk = applySolution(sk, r);
    addConstraint(sk, 'fix', [l.id]);
    r = solveSketch(sk, { dragPoints: [{ id: l.p2, to: [40, 40] }] });
    expect(r.points[l.p2][0]).toBeCloseTo(sk.entities[l.p2].type === 'point' ? (sk.entities[l.p2] as { x: number }).x : 0, 9);
  });
});
