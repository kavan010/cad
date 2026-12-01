import { describe, expect, it } from 'vitest';
import { addArc, addCircle, addConstraint, addLine, addPoint } from '../src/sketch/edit';
import { importDxf, sketchToDxf } from '../src/sketch/dxf';
import { curvesFromSketch } from '../src/sketch/geom';
import { buildArrangement } from '../src/sketch/regions';
import { emptySketch } from '../src/sketch/types';

const area = (sk: ReturnType<typeof emptySketch>) => buildArrangement(curvesFromSketch(sk)).regions.reduce((a, r) => a + Math.abs(r.area), 0);

describe('dxf', () => {
  it('round-trips lines, arcs, circles and points', () => {
    const sk = emptySketch();
    const a = addLine(sk, [0, 0], [20, 0]);
    const b = addLine(sk, [20, 0], [20, 10]);
    const arc = addArc(sk, [10, 10], [20, 10], [0, 10]);
    const c = addLine(sk, [0, 10], [0, 0]);
    addConstraint(sk, 'coincident', [a.p2, b.p1]);
    addConstraint(sk, 'coincident', [b.p2, arc.p1]);
    addConstraint(sk, 'coincident', [arc.p2, c.p1]);
    addConstraint(sk, 'coincident', [c.p2, a.p1]);
    addCircle(sk, [10, 5], 2);
    addPoint(sk, [5, 5]);
    const text = sketchToDxf(sk);
    expect(text).toContain('ARC');
    const back = emptySketch();
    const r = importDxf(back, text);
    expect(r).toMatchObject({ lines: 3, arcs: 1, circles: 1, points: 1 });
    expect(Object.values(back.constraints).filter((x) => x.type === 'coincident').length).toBe(4);
    expect(area(back)).toBeCloseTo(area(sk), 6);
  });

  it('reads LWPOLYLINE bulges and inch units', () => {
    // closed 2 x 1 inch slot: two straight edges and two half-circle bulges
    const dxf = ['0', 'SECTION', '2', 'HEADER', '9', '$INSUNITS', '70', '1', '0', 'ENDSEC', '0', 'SECTION', '2', 'ENTITIES',
      '0', 'LWPOLYLINE', '8', '0', '90', '4', '70', '1',
      '10', '0', '20', '0', '42', '0',
      '10', '2', '20', '0', '42', '1',
      '10', '2', '20', '1', '42', '0',
      '10', '0', '20', '1', '42', '1',
      '0', 'ENDSEC', '0', 'EOF'].join('\n');
    const sk = emptySketch();
    const r = importDxf(sk, dxf);
    expect(r).toMatchObject({ lines: 2, arcs: 2, scale: 25.4 });
    const inch2 = 2 * 1 + Math.PI * 0.25;
    expect(area(sk)).toBeCloseTo(inch2 * 25.4 * 25.4, 3);
  });
});
