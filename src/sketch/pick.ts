import type { V2 } from '../core/math';
import { closestPointOnCurve, curveFromEntity, sampleCurve } from './geom';
import { AXIS_X_ID, AXIS_Y_ID, isDimension, type SketchData } from './types';

// CPU picking of sketch entities in sketch-plane coordinates.

export interface SketchPick {
  id: string;
  kind: 'point' | 'curve';
  d: number;
  /** For circles: true when picked on the circumference (radius drag). */
  onRim?: boolean;
}

export interface SketchPickOptions {
  points?: boolean;
  curves?: boolean;
  axes?: boolean;
  filter?: (id: string) => boolean;
}

export function pickSketch(sk: SketchData, p: V2, tol: number, opts: SketchPickOptions = {}): SketchPick | null {
  const wantPts = opts.points !== false,
    wantCurves = opts.curves !== false;
  let best: SketchPick | null = null;
  if (wantPts) {
    let bd = tol * 1.15;
    for (const e of Object.values(sk.entities)) {
      if (e.type !== 'point' || e.hidden) continue;
      if (opts.filter && !opts.filter(e.id)) continue;
      const d = Math.hypot(e.x - p[0], e.y - p[1]);
      if (d < bd) {
        bd = d;
        best = { id: e.id, kind: 'point', d };
      }
    }
    if (best) return best;
  }
  if (!wantCurves) return null;
  let bd = tol;
  for (const e of Object.values(sk.entities)) {
    if (e.type === 'point') continue;
    if (opts.filter && !opts.filter(e.id)) continue;
    let d: number;
    if (e.id === AXIS_X_ID || e.id === AXIS_Y_ID) {
      if (opts.axes === false) continue;
      d = e.id === AXIS_X_ID ? Math.abs(p[1]) : Math.abs(p[0]);
      d = d * 1.25 + tol * 0.35; // real geometry lying on an axis always wins
    } else {
      const c = curveFromEntity(sk, e.id);
      if (!c) continue;
      d = closestPointOnCurve(c, p).d;
    }
    if (d < bd) {
      bd = d;
      best = { id: e.id, kind: 'curve', d, onRim: e.type === 'circle' || e.type === 'arc' };
    }
  }
  return best;
}

/** Entities inside (window) or touching (crossing) a screen rectangle. */
export function boxSelect(sk: SketchData, toScreen: (p: V2) => [number, number], x0: number, y0: number, x1: number, y1: number, crossing: boolean): string[] {
  const minx = Math.min(x0, x1),
    maxx = Math.max(x0, x1),
    miny = Math.min(y0, y1),
    maxy = Math.max(y0, y1);
  const inside = (p: V2) => {
    const s = toScreen(p);
    return s[0] >= minx && s[0] <= maxx && s[1] >= miny && s[1] <= maxy;
  };
  const out: string[] = [];
  for (const e of Object.values(sk.entities)) {
    if (e.id === AXIS_X_ID || e.id === AXIS_Y_ID || e.id === 'o') continue;
    if (e.type === 'point') {
      if (e.hidden || e.owner) continue;
      if (inside([e.x, e.y])) out.push(e.id);
      continue;
    }
    const c = curveFromEntity(sk, e.id);
    if (!c) continue;
    const pts = sampleCurve(c, 0, 1, 0.5);
    const hits = pts.map(inside);
    if (crossing ? hits.some(Boolean) : hits.every(Boolean)) out.push(e.id);
  }
  for (const c of Object.values(sk.constraints)) {
    if (!isDimension(c)) continue;
    if (c.refs.every((r) => out.includes(r) || (sk.entities[r]?.type === 'point' && out.includes((sk.entities[r] as { owner?: string }).owner ?? '')))) out.push(c.id);
  }
  return out;
}
