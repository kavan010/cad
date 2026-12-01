import type { V3 } from '../core/math';
import { axisVec, mApply, type M34 } from '../core/xform';
import type { ComponentInterfaces, PartRecipe, Shape2, Solid } from './types';

// Pure-TS geometry helpers for recipes and interfaces (no kernel needed):
// envelopes for search filters and world-space interfaces for consumers.

export type Box3 = [V3, V3];

const EMPTY: Box3 = [
  [Infinity, Infinity, Infinity],
  [-Infinity, -Infinity, -Infinity],
];

function grow(b: Box3, p: V3): Box3 {
  return [
    [Math.min(b[0][0], p[0]), Math.min(b[0][1], p[1]), Math.min(b[0][2], p[2])],
    [Math.max(b[1][0], p[0]), Math.max(b[1][1], p[1]), Math.max(b[1][2], p[2])],
  ];
}

const merge = (a: Box3, b: Box3): Box3 => grow(grow(a, b[0]), b[1]);

function frameFor(ax: string | undefined): { u: V3; v: V3; n: V3 } {
  const n = axisVec(ax as never);
  switch (ax) {
    case 'x':
      return { u: [0, 1, 0], v: [0, 0, 1], n };
    case '-x':
      return { u: [0, 1, 0], v: [0, 0, -1], n };
    case 'y':
      return { u: [0, 0, 1], v: [1, 0, 0], n };
    case '-y':
      return { u: [0, 0, 1], v: [-1, 0, 0], n };
    case '-z':
      return { u: [1, 0, 0], v: [0, -1, 0], n };
    default:
      return { u: [1, 0, 0], v: [0, 1, 0], n };
  }
}

function shapeBounds(s: Shape2): [number, number, number, number] {
  switch (s.k) {
    case 'rect': {
      const x0 = s.c ? (s.x ?? 0) - s.w / 2 : (s.x ?? 0);
      const y0 = s.c ? (s.y ?? 0) - s.h / 2 : (s.y ?? 0);
      return [x0, y0, x0 + s.w, y0 + s.h];
    }
    case 'circle':
      return [(s.x ?? 0) - s.d / 2, (s.y ?? 0) - s.d / 2, (s.x ?? 0) + s.d / 2, (s.y ?? 0) + s.d / 2];
    case 'hex': {
      const R = s.af / Math.sqrt(3);
      return [(s.x ?? 0) - s.af / 2, (s.y ?? 0) - R, (s.x ?? 0) + s.af / 2, (s.y ?? 0) + R];
    }
    case 'poly': {
      const xs = s.pts.map((p) => p[0]),
        ys = s.pts.map((p) => p[1]);
      return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
    }
  }
}

const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sc = (a: V3, s: number): V3 => [a[0] * s, a[1] * s, a[2] * s];

/** Axis-aligned bounds of a recipe solid (conservative for cuts). */
export function solidBounds(s: Solid): Box3 {
  switch (s.k) {
    case 'box': {
      const a = s.at ?? [0, 0, 0];
      return [a, add(a, s.s)];
    }
    case 'sphere': {
      const a = s.at ?? [0, 0, 0];
      const r = s.d / 2;
      return [add(a, [-r, -r, -r]), add(a, [r, r, r])];
    }
    case 'cyl':
    case 'cone': {
      const a = s.at ?? [0, 0, 0];
      const f = frameFor(s.ax);
      const r = s.k === 'cyl' ? s.d / 2 : Math.max(s.d1, s.d2) / 2;
      let b = EMPTY;
      for (const z of [0, s.h]) for (const [x, y] of [[-r, -r], [r, -r], [r, r], [-r, r]]) b = grow(b, add(a, add(add(sc(f.u, x), sc(f.v, y)), sc(f.n, z))));
      return b;
    }
    case 'ext': {
      const a = s.at ?? [0, 0, 0];
      const f = frameFor(s.ax);
      const [x0, y0, x1, y1] = shapeBounds(s.p);
      let b = EMPTY;
      for (const z of [0, s.h]) for (const [x, y] of [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]) b = grow(b, add(a, add(add(sc(f.u, x), sc(f.v, y)), sc(f.n, z))));
      return b;
    }
    case 'lathe': {
      const a = s.at ?? [0, 0, 0];
      const f = frameFor(s.ax);
      const R = Math.max(...s.pts.map((p) => Math.abs(p[0])));
      const hs = s.pts.map((p) => p[1]);
      let b = EMPTY;
      for (const z of [Math.min(...hs), Math.max(...hs)]) for (const [x, y] of [[-R, -R], [R, -R], [R, R], [-R, R]]) b = grow(b, add(a, add(add(sc(f.u, x), sc(f.v, y)), sc(f.n, z))));
      return b;
    }
    case 'union':
      return s.of.map(solidBounds).reduce(merge, EMPTY);
    case 'common':
      return s.of.map(solidBounds).reduce((x, y) => [
        [Math.max(x[0][0], y[0][0]), Math.max(x[0][1], y[0][1]), Math.max(x[0][2], y[0][2])],
        [Math.min(x[1][0], y[1][0]), Math.min(x[1][1], y[1][1]), Math.min(x[1][2], y[1][2])],
      ]);
    case 'cut':
      return solidBounds(s.from);
    case 'copies': {
      const b0 = solidBounds(s.s);
      return s.at.map((t) => [add(b0[0], t), add(b0[1], t)] as Box3).reduce(merge, EMPTY);
    }
    case 'move': {
      const b0 = solidBounds(s.s);
      let corners: V3[] = [];
      for (const x of [b0[0][0], b0[1][0]]) for (const y of [b0[0][1], b0[1][1]]) for (const z of [b0[0][2], b0[1][2]]) corners.push([x, y, z]);
      if (s.rot) {
        const a = (s.rot.deg * Math.PI) / 180;
        const d = axisVec(s.rot.ax);
        const c = Math.cos(a),
          sn = Math.sin(a),
          t = 1 - c;
        const [x, y, z] = d;
        const m: M34 = [t * x * x + c, t * x * y - sn * z, t * x * z + sn * y, 0, t * x * y + sn * z, t * y * y + c, t * y * z - sn * x, 0, t * x * z - sn * y, t * y * z + sn * x, t * z * z + c, 0];
        corners = corners.map((p) => mApply(m, p));
      }
      if (s.t) corners = corners.map((p) => add(p, s.t!));
      return corners.reduce(grow, EMPTY);
    }
  }
}

export function partsBounds(parts: PartRecipe[]): Box3 | null {
  if (!parts.length) return null;
  const b = parts.map((p) => solidBounds(p.solid)).reduce(merge, EMPTY);
  return Number.isFinite(b[0][0]) ? b : null;
}

export const boxSize = (b: Box3): V3 => [b[1][0] - b[0][0], b[1][1] - b[0][1], b[1][2] - b[0][2]];

/** Interfaces transformed to world space by a component transform. */
export function worldInterfaces(ifs: ComponentInterfaces, xf: M34): ComponentInterfaces {
  const P = (p: V3) => mApply(xf, p);
  const D = (d: V3): V3 => {
    const o = mApply(xf, [0, 0, 0]);
    const q = mApply(xf, d);
    return [q[0] - o[0], q[1] - o[1], q[2] - o[2]];
  };
  return {
    holes: ifs.holes?.map((h) => ({ ...h, p: P(h.p), axis: D(h.axis) })),
    connectors: ifs.connectors?.map((c) => ({ ...c, p: P(c.p), dir: D(c.dir) })),
    shafts: ifs.shafts?.map((s) => ({ ...s, p: P(s.p), axis: D(s.axis) })),
    mounts: ifs.mounts?.map((m) => ({ ...m, p: P(m.p), n: D(m.n) })),
    clearances: ifs.clearances?.map((c) => {
      // world AABB of the transformed box
      let b = EMPTY;
      for (const x of [c.min[0], c.max[0]]) for (const y of [c.min[1], c.max[1]]) for (const z of [c.min[2], c.max[2]]) b = grow(b, P([x, y, z]));
      return { ...c, min: b[0], max: b[1] };
    }),
    electrical: ifs.electrical,
  };
}
