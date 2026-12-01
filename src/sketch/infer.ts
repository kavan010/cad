import { current, isDraft } from 'immer';
import type { V2 } from '../core/math';
import { closestPointOnCurve, curveFromEntity, intersectCurves, type Curve2 } from './geom';
import { solveSketch } from './solver';
import { AXIS_X_ID, AXIS_Y_ID, type ConstraintType, type SketchData, type SkConstraint } from './types';

// Snapping and automatic constraint inference while drawing.

export type SnapKind = 'point' | 'center' | 'midpoint' | 'intersection' | 'curve' | 'align' | 'grid' | 'free';

export interface Snap {
  p: V2;
  kind: SnapKind;
  /** Snapped entity: point id (point/center), line id (midpoint), curve id (curve). */
  id?: string;
  /** Second curve for intersection snaps. */
  id2?: string;
  guides: [V2, V2][];
}

export interface SnapOptions {
  exclude?: ReadonlySet<string>;
  grid?: number | null;
  curves?: boolean;
  align?: boolean;
}

/** Find the best snap for a cursor position (tol in sketch units). */
export function snapPoint(sk: SketchData, raw: V2, tolIn: number, opts: SnapOptions = {}): Snap {
  const ex = opts.exclude;
  let best: Snap | null = null;
  // points are the most useful snap target: give them a generous radius
  const tol = tolIn;
  let bestD = tol * 1.35;
  // 1. points
  for (const e of Object.values(sk.entities)) {
    if (e.type !== 'point' || e.hidden || ex?.has(e.id)) continue;
    if (e.owner && ex?.has(e.owner)) continue;
    const d = Math.hypot(e.x - raw[0], e.y - raw[1]);
    if (d < bestD) {
      const owner = e.owner ? sk.entities[e.owner] : undefined;
      const isCenter = !!owner && (owner.type === 'circle' || owner.type === 'arc') && owner.c === e.id;
      bestD = d;
      best = { p: [e.x, e.y], kind: isCenter ? 'center' : 'point', id: e.id, guides: [] };
    }
  }
  if (best) return best;
  // 2. line midpoints
  for (const e of Object.values(sk.entities)) {
    if (e.type !== 'line' || e.ref?.kind === 'axis' || ex?.has(e.id)) continue;
    const a = sk.entities[e.p1] as { x: number; y: number },
      b = sk.entities[e.p2] as { x: number; y: number };
    const m: V2 = [(a.x + b.x) / 2, (a.y + b.y) / 2];
    const d = Math.hypot(m[0] - raw[0], m[1] - raw[1]);
    if (d < bestD * 0.8) {
      bestD = d;
      best = { p: m, kind: 'midpoint', id: e.id, guides: [] };
    }
  }
  if (best) return best;
  // 3. intersections of nearby curves
  if (opts.curves !== false) {
    const near: Curve2[] = [];
    for (const e of Object.values(sk.entities)) {
      if (e.type === 'point' || ex?.has(e.id)) continue;
      let c: Curve2 | null;
      if (e.id === AXIS_X_ID) c = { kind: 'line', id: e.id, a: [raw[0] - tol * 50, 0], b: [raw[0] + tol * 50, 0] };
      else if (e.id === AXIS_Y_ID) c = { kind: 'line', id: e.id, a: [0, raw[1] - tol * 50], b: [0, raw[1] + tol * 50] };
      else c = curveFromEntity(sk, e.id);
      if (c && closestPointOnCurve(c, raw).d < tol * 1.5) near.push(c);
    }
    let bi = tol;
    for (let i = 0; i < near.length; i++)
      for (let j = i + 1; j < near.length; j++)
        for (const h of intersectCurves(near[i], near[j], 1e-7)) {
          const d = Math.hypot(h.p[0] - raw[0], h.p[1] - raw[1]);
          if (d < bi) {
            bi = d;
            best = { p: h.p, kind: 'intersection', id: near[i].id, id2: near[j].id, guides: [] };
          }
        }
    if (best) return best;
  }
  // 4. curves (axes as infinite lines)
  if (opts.curves !== false) {
    for (const e of Object.values(sk.entities)) {
      if (e.type === 'point' || ex?.has(e.id)) continue;
      let q: V2;
      if (e.id === AXIS_X_ID) q = [raw[0], 0];
      else if (e.id === AXIS_Y_ID) q = [0, raw[1]];
      else {
        const c = curveFromEntity(sk, e.id);
        if (!c) continue;
        q = closestPointOnCurve(c, raw).p;
      }
      const d = Math.hypot(q[0] - raw[0], q[1] - raw[1]);
      if (d < bestD * 0.75) {
        bestD = d;
        best = { p: q, kind: 'curve', id: e.id, guides: [] };
      }
    }
    if (best) return best;
  }
  // 4. alignment with existing points
  let p: V2 = [raw[0], raw[1]];
  const guides: [V2, V2][] = [];
  let aligned = false;
  if (opts.align !== false) {
    let bx = tol * 0.6,
      by = tol * 0.6;
    let ax: V2 | null = null,
      ay: V2 | null = null;
    for (const e of Object.values(sk.entities)) {
      if (e.type !== 'point' || e.hidden || ex?.has(e.id)) continue;
      if (e.owner && ex?.has(e.owner)) continue;
      const dx = Math.abs(e.x - raw[0]),
        dy = Math.abs(e.y - raw[1]);
      if (dx < bx) {
        bx = dx;
        ax = [e.x, e.y];
      }
      if (dy < by) {
        by = dy;
        ay = [e.x, e.y];
      }
    }
    if (ax) {
      p = [ax[0], p[1]];
      aligned = true;
    }
    if (ay) {
      p = [p[0], ay[1]];
      aligned = true;
    }
    if (ax) guides.push([ax, p]);
    if (ay) guides.push([ay, p]);
  }
  if (aligned) return { p, kind: 'align', guides };
  if (opts.grid) {
    const g = opts.grid;
    return { p: [Math.round(raw[0] / g) * g, Math.round(raw[1] / g) * g], kind: 'grid', guides: [] };
  }
  return { p, kind: 'free', guides: [] };
}

export interface CandidateConstraint {
  type: ConstraintType;
  refs: string[];
  extra?: Partial<SkConstraint>;
}

/** Constraint(s) implied by snapping a newly created point. */
export function snapConstraint(snap: Snap | null | undefined, newPoint: string): CandidateConstraint | CandidateConstraint[] | null {
  if (!snap || !snap.id) return null;
  switch (snap.kind) {
    case 'intersection':
      return [
        { type: 'pointOnCurve', refs: [newPoint, snap.id] },
        ...(snap.id2 ? [{ type: 'pointOnCurve' as const, refs: [newPoint, snap.id2] }] : []),
      ];
    case 'point':
    case 'center':
      return { type: 'coincident', refs: [snap.id, newPoint] };
    case 'midpoint':
      return { type: 'midpoint', refs: [newPoint, snap.id] };
    case 'curve':
      return { type: 'pointOnCurve', refs: [newPoint, snap.id] };
  }
  return null;
}

/** H/V snapping of a segment end relative to its start (degrees tolerance). */
export function inferHV(a: V2, b: V2, tolDeg = 3): { p: V2; type: 'horizontal' | 'vertical' | null } {
  const dx = b[0] - a[0],
    dy = b[1] - a[1];
  const len = Math.hypot(dx, dy);
  if (len < 1e-9) return { p: b, type: null };
  const ang = (Math.atan2(Math.abs(dy), Math.abs(dx)) * 180) / Math.PI;
  if (ang < tolDeg) return { p: [b[0], a[1]], type: 'horizontal' };
  if (ang > 90 - tolDeg) return { p: [a[0], b[1]], type: 'vertical' };
  return { p: b, type: null };
}

/** Perpendicular snapping to a previous direction. */
export function inferPerp(a: V2, b: V2, prevDir: V2 | null, tolDeg = 3): { p: V2; ok: boolean } {
  if (!prevDir) return { p: b, ok: false };
  const d: V2 = [b[0] - a[0], b[1] - a[1]];
  const len = Math.hypot(d[0], d[1]);
  const pl = Math.hypot(prevDir[0], prevDir[1]);
  if (len < 1e-9 || pl < 1e-9) return { p: b, ok: false };
  const cos = (d[0] * prevDir[0] + d[1] * prevDir[1]) / (len * pl);
  if (Math.abs(cos) < Math.sin((tolDeg * Math.PI) / 180)) {
    const n: V2 = [-prevDir[1] / pl, prevDir[0] / pl];
    const s = d[0] * n[0] + d[1] * n[1];
    return { p: [a[0] + n[0] * s, a[1] + n[1] * s], ok: true };
  }
  return { p: b, ok: false };
}

/**
 * Add candidate constraints one by one, keeping only those that remove
 * degrees of freedom without conflicting. Works on immer drafts.
 */
export type CandidateList = (CandidateConstraint | CandidateConstraint[] | null | undefined)[];

export function addConstraintsSafe(sk: SketchData, cands: CandidateList, newId: (sk: SketchData) => string): string[] {
  const list = cands.flat().filter((c): c is CandidateConstraint => !!c && c.refs.every((r) => !!sk.entities[r]));
  if (!list.length) return [];
  const plain: SketchData = isDraft(sk) ? current(sk) : JSON.parse(JSON.stringify(sk));
  const work: SketchData = { ...plain, constraints: { ...plain.constraints } };
  let before = solveSketch(work, { analyze: true });
  const added: string[] = [];
  for (const c of list) {
    // skip duplicates of existing constraints
    const dup = Object.values(work.constraints).some((o) => o.type === c.type && o.refs.length === c.refs.length && o.refs.every((r) => c.refs.includes(r)));
    if (dup) continue;
    const id = newId(sk);
    const con: SkConstraint = { id, type: c.type, refs: c.refs, ...(c.extra ?? {}) };
    work.constraints[id] = con;
    const after = solveSketch(work, { analyze: true });
    const conflict = !after.ok && (before.ok || after.failed.length > before.failed.length);
    if (conflict || after.dof >= before.dof) {
      delete work.constraints[id];
      continue;
    }
    sk.constraints[id] = con;
    added.push(id);
    before = after;
  }
  return added;
}

export function curveNear(sk: SketchData, p: V2, tol: number, filter?: (c: Curve2) => boolean): { id: string; t: number; d: number; c: Curve2 } | null {
  let best: { id: string; t: number; d: number; c: Curve2 } | null = null;
  for (const e of Object.values(sk.entities)) {
    if (e.type === 'point' || e.ref?.kind === 'axis') continue;
    const c = curveFromEntity(sk, e.id);
    if (!c || (filter && !filter(c))) continue;
    const r = closestPointOnCurve(c, p);
    if (r.d < tol && (!best || r.d < best.d)) best = { id: e.id, t: r.t, d: r.d, c };
  }
  return best;
}
