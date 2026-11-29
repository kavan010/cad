import { cross2, dist2, norm2, sub2, type V2 } from '../core/math';
import { coincidentGroup, pointPos } from './edit';
import { nearestOnCurveParam, tangentSign } from './ops';
import { REFERENCE_IDS, type GeoConstraintType, type SketchData, type SkConstraint } from './types';

// Turns picked entities into concrete constraints (used by the constraint
// tool and by applying a constraint to the current selection).

export interface ConstraintSpec {
  type: SkConstraint['type'];
  refs: string[];
  extra?: Partial<SkConstraint>;
}

export type Resolution = { ready: true; specs: ConstraintSpec[] } | { ready: false; need: string } | { error: string };

const kind = (sk: SketchData, id: string) => sk.entities[id]?.type;
const isRound = (t: string | undefined) => t === 'circle' || t === 'arc';

export const CONSTRAINT_HELP: Record<GeoConstraintType, string> = {
  horizontal: 'Select a line or two points',
  vertical: 'Select a line or two points',
  coincident: 'Select two points, or a point and a curve',
  pointOnCurve: 'Select a point and a curve',
  parallel: 'Select two lines',
  perpendicular: 'Select two lines',
  tangent: 'Select two curves (line, arc, circle or spline end)',
  equal: 'Select two lines or two circles/arcs',
  concentric: 'Select two circles or arcs',
  midpoint: 'Select a point and a line',
  symmetric: 'Select two points (or two lines/circles), then the symmetry line',
  fix: 'Select geometry to fix in place',
  collinear: 'Select two lines',
};

function sharedEnd(sk: SketchData, a: string, b: string): [number, number] | null {
  const ends = (id: string): string[] => {
    const e = sk.entities[id];
    if (!e) return [];
    if (e.type === 'line' || e.type === 'arc') return [e.p1, e.p2];
    if (e.type === 'spline') return [e.pts[0], e.pts[e.pts.length - 1]];
    return [];
  };
  const ea = ends(a),
    eb = ends(b);
  for (let i = 0; i < ea.length; i++) {
    const g = coincidentGroup(sk, ea[i]);
    for (let j = 0; j < eb.length; j++) if (g.includes(eb[j])) return [i, j];
  }
  // geometric fallback
  for (let i = 0; i < ea.length; i++) for (let j = 0; j < eb.length; j++) if (dist2(pointPos(sk, ea[i]), pointPos(sk, eb[j])) < 1e-6) return [i, j];
  return null;
}

export function resolveConstraint(sk: SketchData, type: GeoConstraintType, ids: string[]): Resolution {
  const picks = ids.filter((id) => sk.entities[id]);
  const k = picks.map((id) => kind(sk, id));
  const lines = picks.filter((id) => kind(sk, id) === 'line');
  const points = picks.filter((id) => kind(sk, id) === 'point');
  const rounds = picks.filter((id) => isRound(kind(sk, id)));
  switch (type) {
    case 'horizontal':
    case 'vertical': {
      if (points.length >= 2 && !lines.length) return { ready: true, specs: [{ type, refs: [points[0], points[1]] }] };
      const ls = lines.filter((l) => !REFERENCE_IDS.has(l));
      if (ls.length) return { ready: true, specs: ls.map((l) => ({ type, refs: [l] })) };
      if (points.length === 1) return { ready: false, need: 'Select a second point' };
      return { ready: false, need: CONSTRAINT_HELP[type] };
    }
    case 'coincident':
    case 'pointOnCurve': {
      if (points.length >= 2) return { ready: true, specs: [{ type: 'coincident', refs: [points[0], points[1]] }] };
      if (points.length === 1 && picks.length >= 2) {
        const curve = picks.find((id) => kind(sk, id) !== 'point')!;
        const e = sk.entities[curve];
        const extra: Partial<SkConstraint> = e.type === 'spline' ? { t: nearestOnCurveParam(sk, curve, pointPos(sk, points[0])) } : {};
        return { ready: true, specs: [{ type: 'pointOnCurve', refs: [points[0], curve], extra }] };
      }
      return { ready: false, need: picks.length ? 'Select a second point or a curve' : CONSTRAINT_HELP.coincident };
    }
    case 'parallel':
    case 'perpendicular':
    case 'collinear': {
      if (lines.length >= 2) {
        if (type === 'parallel' && lines.length > 2) return { ready: true, specs: lines.slice(1).map((l) => ({ type, refs: [lines[0], l] })) };
        return { ready: true, specs: [{ type, refs: [lines[0], lines[1]] }] };
      }
      if (picks.length && !lines.length) return { error: 'Select lines' };
      return { ready: false, need: lines.length ? 'Select a second line' : CONSTRAINT_HELP[type] };
    }
    case 'equal': {
      if (lines.length >= 2) return { ready: true, specs: lines.slice(1).map((l) => ({ type, refs: [lines[0], l] })) };
      if (rounds.length >= 2) return { ready: true, specs: rounds.slice(1).map((r) => ({ type, refs: [rounds[0], r] })) };
      if (lines.length && rounds.length) return { error: 'Equal needs two lines or two circles/arcs' };
      return { ready: false, need: picks.length ? 'Select a second matching curve' : CONSTRAINT_HELP.equal };
    }
    case 'concentric': {
      if (rounds.length >= 2) return { ready: true, specs: [{ type, refs: [rounds[0], rounds[1]] }] };
      if (rounds.length === 1 && points.length) {
        const c = (sk.entities[rounds[0]] as { c: string }).c;
        return { ready: true, specs: [{ type: 'coincident', refs: [c, points[0]] }] };
      }
      return { ready: false, need: rounds.length ? 'Select a second circle or arc' : CONSTRAINT_HELP.concentric };
    }
    case 'midpoint': {
      if (points.length && lines.length) return { ready: true, specs: [{ type, refs: [points[0], lines[0]] }] };
      return { ready: false, need: picks.length ? (points.length ? 'Select a line' : 'Select a point') : CONSTRAINT_HELP.midpoint };
    }
    case 'tangent': {
      if (picks.length < 2) return { ready: false, need: picks.length ? 'Select a second curve' : CONSTRAINT_HELP.tangent };
      const [a, b] = picks;
      const ka = k[0],
        kb = k[1];
      if (ka === 'point' || kb === 'point') return { error: 'Tangent needs two curves' };
      if (ka === 'spline' || kb === 'spline') {
        const se = sharedEnd(sk, a, b);
        if (!se) return { error: 'A spline can only be tangent at a shared end point' };
        return { ready: true, specs: [{ type, refs: [a, b], extra: { ends: se } }] };
      }
      if (ka === 'line' && isRound(kb)) return { ready: true, specs: [{ type, refs: [a, b], extra: { sign: tangentSign(sk, a, b) } }] };
      if (isRound(ka) && kb === 'line') return { ready: true, specs: [{ type, refs: [b, a], extra: { sign: tangentSign(sk, b, a) } }] };
      if (isRound(ka) && isRound(kb)) {
        const ea = sk.entities[a] as { c: string; r: number },
          eb = sk.entities[b] as { c: string; r: number };
        const d = dist2(pointPos(sk, ea.c), pointPos(sk, eb.c));
        const ext = Math.abs(d - (ea.r + eb.r)) <= Math.abs(d - Math.abs(ea.r - eb.r));
        return { ready: true, specs: [{ type, refs: [a, b], extra: ext ? { sign: 1 } : { sign: -1, s2: ea.r >= eb.r ? 1 : -1 } }] };
      }
      return { error: 'Lines cannot be tangent to each other' };
    }
    case 'symmetric': {
      if (picks.length < 3) {
        if (picks.length === 2 && lines.length === 2 && k[0] === 'line') return { ready: false, need: 'Select the symmetry line' };
        return { ready: false, need: picks.length === 2 ? 'Select the symmetry line' : CONSTRAINT_HELP.symmetric };
      }
      const [a, b, axis] = picks;
      if (kind(sk, axis) !== 'line') return { error: 'The third selection must be a line' };
      const ka = kind(sk, a),
        kb = kind(sk, b);
      if (ka === 'point' && kb === 'point') return { ready: true, specs: [{ type, refs: [a, b, axis] }] };
      if (ka === 'line' && kb === 'line') {
        const la = sk.entities[a] as { p1: string; p2: string },
          lb = sk.entities[b] as { p1: string; p2: string };
        const ax = sk.entities[axis] as { p1: string; p2: string };
        const A = pointPos(sk, ax.p1),
          B = pointPos(sk, ax.p2);
        const refl = (p: V2): V2 => {
          const d = norm2(sub2(B, A));
          const ap = sub2(p, A);
          const t = ap[0] * d[0] + ap[1] * d[1];
          const proj: V2 = [A[0] + d[0] * t, A[1] + d[1] * t];
          return [2 * proj[0] - p[0], 2 * proj[1] - p[1]];
        };
        const e1 = dist2(refl(pointPos(sk, la.p1)), pointPos(sk, lb.p1)) + dist2(refl(pointPos(sk, la.p2)), pointPos(sk, lb.p2));
        const e2 = dist2(refl(pointPos(sk, la.p1)), pointPos(sk, lb.p2)) + dist2(refl(pointPos(sk, la.p2)), pointPos(sk, lb.p1));
        return { ready: true, specs: [{ type, refs: [a, b, axis], extra: { swap: e2 < e1 } }] };
      }
      if (isRound(ka) && isRound(kb)) return { ready: true, specs: [{ type, refs: [a, b, axis] }] };
      return { error: 'Symmetry needs two points, two lines or two circles/arcs' };
    }
    case 'fix': {
      if (!picks.length) return { ready: false, need: CONSTRAINT_HELP.fix };
      return { ready: true, specs: picks.filter((id) => !REFERENCE_IDS.has(id)).map((id) => ({ type, refs: [id] })) };
    }
  }
  void cross2;
  return { error: 'Unsupported constraint' };
}
