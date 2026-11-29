import type { V2 } from '../core/math';
import { measureDimension, sketchAccess } from './solver';
import {
  curvePointIds,
  isCurve,
  REFERENCE_IDS,
  type ConstraintType,
  type SketchData,
  type SkConstraint,
  type SkEntity,
} from './types';

// Mutating edit helpers. They operate on plain objects or immer drafts.

export function newId(sk: SketchData, prefix = 'e'): string {
  let id: string;
  do {
    id = `${prefix}${sk.nextId++}`;
  } while (sk.entities[id] || sk.constraints[id]);
  return id;
}

export function addPoint(sk: SketchData, p: V2, opts: { owner?: string; construction?: boolean } = {}): string {
  const id = newId(sk, 'p');
  sk.entities[id] = { id, type: 'point', x: p[0], y: p[1], ...(opts.owner ? { owner: opts.owner } : {}), ...(opts.construction ? { construction: true } : {}) };
  return id;
}

export function addLine(sk: SketchData, a: V2, b: V2, construction = false) {
  const id = newId(sk, 'l');
  const p1 = addPoint(sk, a, { owner: id });
  const p2 = addPoint(sk, b, { owner: id });
  sk.entities[id] = { id, type: 'line', p1, p2, ...(construction ? { construction: true } : {}) };
  return { id, p1, p2 };
}

export function addCircle(sk: SketchData, c: V2, r: number, construction = false) {
  const id = newId(sk, 'c');
  const cp = addPoint(sk, c, { owner: id });
  sk.entities[id] = { id, type: 'circle', c: cp, r, ...(construction ? { construction: true } : {}) };
  return { id, c: cp };
}

/** Arc from p1 counter-clockwise to p2 about centre c (radius from p1). */
export function addArc(sk: SketchData, c: V2, a: V2, b: V2, construction = false) {
  const id = newId(sk, 'a');
  const r = Math.hypot(a[0] - c[0], a[1] - c[1]);
  // place end point exactly on the circle
  const ang = Math.atan2(b[1] - c[1], b[0] - c[0]);
  const bb: V2 = [c[0] + r * Math.cos(ang), c[1] + r * Math.sin(ang)];
  const cp = addPoint(sk, c, { owner: id });
  const p1 = addPoint(sk, a, { owner: id });
  const p2 = addPoint(sk, bb, { owner: id });
  sk.entities[id] = { id, type: 'arc', c: cp, p1, p2, r, ...(construction ? { construction: true } : {}) };
  return { id, c: cp, p1, p2 };
}

export function addSpline(sk: SketchData, pts: V2[], construction = false) {
  const id = newId(sk, 's');
  const ids = pts.map((p) => addPoint(sk, p, { owner: id }));
  sk.entities[id] = { id, type: 'spline', pts: ids, ...(construction ? { construction: true } : {}) };
  return { id, pts: ids };
}

export function addConstraint(sk: SketchData, type: ConstraintType, refs: string[], extra: Partial<SkConstraint> = {}): string {
  const id = newId(sk, 'k');
  sk.constraints[id] = { id, type, refs, ...extra };
  return id;
}

/** Add a driving dimension, capturing branch signs from the current geometry. */
export function addDimension(sk: SketchData, type: ConstraintType, refs: string[], extra: Partial<SkConstraint> = {}): string {
  const c: SkConstraint = { id: newId(sk, 'd'), type, refs, driving: true, ...extra };
  captureSigns(sk, c);
  if (c.value === undefined) c.value = measureDimension(sketchAccess(sk), c);
  sk.constraints[c.id] = c;
  return c.id;
}

/** Fill sign fields so that the current configuration satisfies the dimension with a positive value. */
export function captureSigns(sk: SketchData, c: SkConstraint) {
  const A = sketchAccess(sk);
  const probe = { ...c, sign: 1, s1: 1, s2: 1 };
  switch (c.type) {
    case 'hdistance':
    case 'vdistance':
    case 'pointLine':
    case 'lineLine': {
      if (c.sign === undefined) {
        const m = measureDimension(A, probe);
        c.sign = m < 0 ? -1 : 1;
      }
      break;
    }
    case 'angle': {
      if (c.s1 === undefined) c.s1 = 1;
      if (c.s2 === undefined) c.s2 = 1;
      if (c.sign === undefined) {
        const m = measureDimension(A, { ...c, sign: 1 });
        c.sign = m < 0 ? -1 : 1;
      }
      break;
    }
    case 'offset': {
      if (!c.signs) {
        const n = Math.floor(c.refs.length / 2);
        c.signs = [];
        for (let i = 0; i < n; i++) {
          const m = measureDimension(A, { ...c, refs: [c.refs[i * 2], c.refs[i * 2 + 1]], signs: [1] });
          c.signs.push(m < 0 ? -1 : 1);
        }
      }
      break;
    }
    default:
      break;
  }
}

/** All constraint ids referencing any of the given entity ids. */
export function constraintsReferencing(sk: SketchData, ids: Iterable<string>): string[] {
  const set = new Set(ids);
  return Object.values(sk.constraints)
    .filter((c) => c.refs.some((r) => set.has(r)))
    .map((c) => c.id);
}

/**
 * Delete entities (curves take their owned points with them) and every
 * constraint that references something removed. Reference geometry is kept.
 */
export function deleteEntities(sk: SketchData, ids: Iterable<string>) {
  const kill = new Set<string>();
  for (const id of ids) {
    if (REFERENCE_IDS.has(id)) continue;
    const e = sk.entities[id];
    if (!e) continue;
    if (e.type === 'point' && e.owner && sk.entities[e.owner]) {
      // deleting an endpoint deletes its curve (spline fit points excepted)
      const o = sk.entities[e.owner];
      if (o.type === 'spline' && o.pts.length > 2) {
        o.pts = o.pts.filter((p) => p !== id);
        kill.add(id);
        continue;
      }
      kill.add(o.id);
      curvePointIds(o as never).forEach((p) => kill.add(p));
      continue;
    }
    kill.add(id);
    if (isCurve(e)) curvePointIds(e).forEach((p) => kill.add(p));
  }
  for (const id of kill) delete sk.entities[id];
  for (const cid of constraintsReferencing(sk, kill)) delete sk.constraints[cid];
}

export function deleteConstraints(sk: SketchData, ids: Iterable<string>) {
  for (const id of ids) delete sk.constraints[id];
}

export function pointPos(sk: SketchData, id: string): V2 {
  const e = sk.entities[id] as { x: number; y: number };
  return [e.x, e.y];
}

export function setPointPos(sk: SketchData, id: string, p: V2) {
  const e = sk.entities[id];
  if (e && e.type === 'point') {
    e.x = p[0];
    e.y = p[1];
  }
}

/** Ids of points coincident with the given point (including itself). */
export function coincidentGroup(sk: SketchData, pid: string): string[] {
  const out = new Set([pid]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const c of Object.values(sk.constraints)) {
      if (c.type !== 'coincident') continue;
      const [a, b] = c.refs;
      if (out.has(a) && !out.has(b)) {
        out.add(b);
        grew = true;
      } else if (out.has(b) && !out.has(a)) {
        out.add(a);
        grew = true;
      }
    }
  }
  return [...out];
}

export function entityLabel(e: SkEntity): string {
  switch (e.type) {
    case 'point':
      return 'Point';
    case 'line':
      return e.construction ? 'Construction line' : 'Line';
    case 'circle':
      return e.construction ? 'Construction circle' : 'Circle';
    case 'arc':
      return 'Arc';
    case 'spline':
      return 'Spline';
  }
}
