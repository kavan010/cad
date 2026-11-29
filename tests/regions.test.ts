import { describe, expect, it } from 'vitest';
import { addCircle, addLine, addSpline } from '../src/sketch/edit';
import { curvesFromSketch } from '../src/sketch/geom';
import { buildArrangement, matchProfile, unionRegions } from '../src/sketch/regions';
import { emptySketch, type SketchData } from '../src/sketch/types';

function rect(sk: SketchData, x0: number, y0: number, x1: number, y1: number) {
  addLine(sk, [x0, y0], [x1, y0]);
  addLine(sk, [x1, y0], [x1, y1]);
  addLine(sk, [x1, y1], [x0, y1]);
  addLine(sk, [x0, y1], [x0, y0]);
}

const regionsOf = (sk: SketchData) => buildArrangement(curvesFromSketch(sk));

describe('profile detection', () => {
  it('single rectangle', () => {
    const sk = emptySketch();
    rect(sk, 0, 0, 40, 20);
    const arr = regionsOf(sk);
    expect(arr.regions.length).toBe(1);
    expect(arr.regions[0].area).toBeCloseTo(800, 6);
    expect(arr.regions[0].outer.pieces.length).toBe(4);
  });

  it('rectangle with a hole and the hole itself', () => {
    const sk = emptySketch();
    rect(sk, 0, 0, 40, 20);
    addCircle(sk, [20, 10], 5);
    const arr = regionsOf(sk);
    expect(arr.regions.length).toBe(2);
    const areas = arr.regions.map((r) => r.area).sort((a, b) => a - b);
    expect(areas[0]).toBeCloseTo(Math.PI * 25, 2);
    expect(areas[1]).toBeCloseTo(800 - Math.PI * 25, 2);
    const ring = arr.regions.find((r) => r.holes.length === 1)!;
    expect(ring).toBeTruthy();
    // union of both = full rectangle without holes
    const u = unionRegions(arr, arr.regions.map((r) => r.index));
    expect(u.length).toBe(1);
    expect(u[0].holes.length).toBe(0);
    expect(u[0].outer.area).toBeCloseTo(800, 4);
  });

  it('two overlapping circles produce three regions', () => {
    const sk = emptySketch();
    addCircle(sk, [0, 0], 10);
    addCircle(sk, [12, 0], 10);
    const arr = regionsOf(sk);
    expect(arr.regions.length).toBe(3);
    const total = arr.regions.reduce((s, r) => s + r.area, 0);
    const d = 12,
      r = 10;
    const lens = 2 * r * r * Math.acos(d / (2 * r)) - (d / 2) * Math.sqrt(4 * r * r - d * d);
    expect(total).toBeCloseTo(2 * Math.PI * r * r - lens, 1);
  });

  it('split rectangle unions back with merged edge pieces', () => {
    const sk = emptySketch();
    rect(sk, 0, 0, 40, 20);
    addLine(sk, [15, 0], [15, 20]);
    const arr = regionsOf(sk);
    expect(arr.regions.length).toBe(2);
    const u = unionRegions(arr, [0, 1]);
    expect(u.length).toBe(1);
    expect(u[0].outer.pieces.length).toBe(4);
    expect(u[0].outer.area).toBeCloseTo(800, 6);
  });

  it('dangling lines do not create regions; line crossing outward is pruned', () => {
    const sk = emptySketch();
    rect(sk, 0, 0, 40, 20);
    addLine(sk, [10, 10], [60, 10]);
    const arr = regionsOf(sk);
    expect(arr.regions.length).toBe(1);
    expect(arr.regions[0].area).toBeCloseTo(800, 6);
  });

  it('bridge between outer boundary and inner island', () => {
    const sk = emptySketch();
    rect(sk, 0, 0, 40, 20);
    rect(sk, 10, 5, 20, 15);
    addLine(sk, [0, 10], [10, 10]); // bridge from outer to island
    const arr = regionsOf(sk);
    expect(arr.regions.length).toBe(2);
    const areas = arr.regions.map((r) => r.area).sort((a, b) => a - b);
    expect(areas[0]).toBeCloseTo(100, 6);
    expect(areas[1]).toBeCloseTo(700, 6);
  });

  it('spline closed by a line forms a region and matching survives edits', () => {
    const sk = emptySketch();
    const s = addSpline(sk, [
      [0, 0],
      [10, 10],
      [20, 12],
      [30, 0],
    ]);
    const l = addLine(sk, [30, 0], [0, 0]);
    const arr = regionsOf(sk);
    expect(arr.regions.length).toBe(1);
    const reg = arr.regions[0];
    expect(reg.curves).toEqual([l.id, s.id].sort());
    const m = matchProfile(arr.regions, { curves: reg.curves, pt: reg.pt });
    expect(m?.index).toBe(0);
  });
});
