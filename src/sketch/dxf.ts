import type { V2 } from '../core/math';
import { curveFromEntity, curvePoint } from './geom';
import { addArc, addCircle, addConstraint, addLine, addPoint, addSpline } from './edit';
import type { SketchData } from './types';

// DXF exchange for sketches (2D, sketch-plane coordinates in millimetres).
// Export writes R12-compatible LINE / CIRCLE / ARC / POINT entities (splines
// as fine line chains). Import reads LINE, CIRCLE, ARC, LWPOLYLINE (with
// bulges), POLYLINE/VERTEX, POINT and SPLINE (fit or control points).

// ---------- export ----------

export function sketchToDxf(sk: SketchData, includeConstruction = false): string {
  const out: string[] = [];
  const g = (code: number, v: string | number) => out.push(String(code), typeof v === 'number' ? fmt(v) : v);
  g(0, 'SECTION');
  g(2, 'HEADER');
  g(9, '$INSUNITS');
  g(70, 4);
  g(0, 'ENDSEC');
  g(0, 'SECTION');
  g(2, 'ENTITIES');
  const layer = (construction?: boolean) => (construction ? 'CONSTRUCTION' : '0');
  for (const e of Object.values(sk.entities)) {
    if (e.ref?.kind === 'axis' || e.ref?.kind === 'origin') continue;
    if (e.construction && !includeConstruction) continue;
    if (e.type === 'point') {
      if (e.owner || e.hidden) continue;
      g(0, 'POINT');
      g(8, layer(e.construction));
      g(10, e.x);
      g(20, e.y);
      g(30, 0);
      continue;
    }
    const c = curveFromEntity(sk, e.id);
    if (!c) continue;
    if (c.kind === 'line') {
      g(0, 'LINE');
      g(8, layer(e.construction));
      g(10, c.a[0]);
      g(20, c.a[1]);
      g(30, 0);
      g(11, c.b[0]);
      g(21, c.b[1]);
      g(31, 0);
    } else if (c.kind === 'arc' && c.closed) {
      g(0, 'CIRCLE');
      g(8, layer(e.construction));
      g(10, c.c[0]);
      g(20, c.c[1]);
      g(30, 0);
      g(40, c.r);
    } else if (c.kind === 'arc') {
      g(0, 'ARC');
      g(8, layer(e.construction));
      g(10, c.c[0]);
      g(20, c.c[1]);
      g(30, 0);
      g(40, c.r);
      g(50, (c.a0 * 180) / Math.PI);
      g(51, ((c.a0 + c.sweep) * 180) / Math.PI);
    } else {
      const n = 64;
      for (let i = 0; i < n; i++) {
        const a = curvePoint(c, i / n),
          b = curvePoint(c, (i + 1) / n);
        g(0, 'LINE');
        g(8, layer(e.construction));
        g(10, a[0]);
        g(20, a[1]);
        g(30, 0);
        g(11, b[0]);
        g(21, b[1]);
        g(31, 0);
      }
    }
  }
  g(0, 'ENDSEC');
  g(0, 'EOF');
  return out.join('\n') + '\n';
}

function fmt(v: number) {
  const r = Math.round(v * 1e9) / 1e9;
  return Object.is(r, -0) ? '0' : String(r);
}

// ---------- import ----------

type Pair = [number, string];

export interface DxfImportResult {
  lines: number;
  arcs: number;
  circles: number;
  splines: number;
  points: number;
  skipped: Record<string, number>;
  scale: number;
}

const UNIT_SCALE: Record<number, number> = { 0: 1, 1: 25.4, 2: 304.8, 4: 1, 5: 10, 6: 1000, 8: 0.0254, 9: 0.0254, 13: 0.001, 14: 100 };

function pairs(text: string): Pair[] {
  const ls = text.split(/\r?\n/);
  const out: Pair[] = [];
  for (let i = 0; i + 1 < ls.length; i += 2) {
    const code = parseInt(ls[i].trim(), 10);
    if (Number.isNaN(code)) throw new Error('Not a valid DXF file');
    out.push([code, ls[i + 1].trim()]);
  }
  return out;
}

interface RawEntity {
  type: string;
  codes: Pair[];
}

function entitiesOf(ps: Pair[]): { ents: RawEntity[]; insunits: number } {
  let insunits = 0;
  const ents: RawEntity[] = [];
  let section = '';
  let cur: RawEntity | null = null;
  for (let i = 0; i < ps.length; i++) {
    const [c, v] = ps[i];
    if (c === 0 && v === 'SECTION') {
      section = ps[i + 1]?.[1] ?? '';
      i++;
      continue;
    }
    if (c === 0 && v === 'ENDSEC') {
      if (cur) ents.push(cur);
      cur = null;
      section = '';
      continue;
    }
    if (section === 'HEADER' && c === 9 && v === '$INSUNITS') {
      const nx = ps[i + 1];
      if (nx && nx[0] === 70) insunits = parseInt(nx[1], 10) || 0;
      continue;
    }
    if (section !== 'ENTITIES' && section !== 'BLOCKS') continue;
    if (section === 'BLOCKS') continue; // block definitions are not instantiated
    if (c === 0) {
      if (cur) ents.push(cur);
      cur = { type: v, codes: [] };
    } else cur?.codes.push([c, v]);
  }
  if (cur) ents.push(cur);
  return { ents, insunits };
}

const num = (e: RawEntity, code: number, def = 0) => {
  const p = e.codes.find((x) => x[0] === code);
  return p ? parseFloat(p[1]) : def;
};

/** Vertices with bulges of an LWPOLYLINE. */
function lwVertices(e: RawEntity): { p: V2; bulge: number }[] {
  const out: { p: V2; bulge: number }[] = [];
  let x: number | null = null;
  for (const [c, v] of e.codes) {
    if (c === 10) x = parseFloat(v);
    else if (c === 20 && x !== null) {
      out.push({ p: [x, parseFloat(v)], bulge: 0 });
      x = null;
    } else if (c === 42 && out.length) out[out.length - 1].bulge = parseFloat(v);
  }
  return out;
}

/** Add DXF geometry to a sketch. Endpoints that meet are joined with coincident constraints. */
export function importDxf(sk: SketchData, text: string, offset: V2 = [0, 0]): DxfImportResult {
  const { ents, insunits } = entitiesOf(pairs(text));
  const scale = UNIT_SCALE[insunits] ?? 1;
  const P = (x: number, y: number): V2 => [x * scale + offset[0], y * scale + offset[1]];
  const res: DxfImportResult = { lines: 0, arcs: 0, circles: 0, splines: 0, points: 0, skipped: {}, scale };
  const ends: { id: string; p: V2 }[] = [];
  const seg = (a: V2, b: V2, bulge: number) => {
    if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 1e-9) return;
    if (Math.abs(bulge) < 1e-9) {
      const l = addLine(sk, a, b);
      ends.push({ id: l.p1, p: a }, { id: l.p2, p: b });
      res.lines++;
      return;
    }
    // bulge = tan(theta / 4), positive = counter-clockwise from a to b
    const theta = 4 * Math.atan(bulge);
    const chord = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const r = chord / (2 * Math.sin(Math.abs(theta) / 2));
    const mx = (a[0] + b[0]) / 2,
      my = (a[1] + b[1]) / 2;
    const d = Math.sqrt(Math.max(0, r * r - (chord / 2) ** 2));
    const ux = -(b[1] - a[1]) / chord,
      uy = (b[0] - a[0]) / chord;
    const s = Math.sign(bulge) * (Math.abs(theta) > Math.PI ? -1 : 1);
    const c: V2 = [mx + ux * d * s, my + uy * d * s];
    const arc = bulge > 0 ? addArc(sk, c, a, b) : addArc(sk, c, b, a);
    ends.push({ id: arc.p1, p: bulge > 0 ? a : b }, { id: arc.p2, p: bulge > 0 ? b : a });
    res.arcs++;
  };
  for (const e of ents) {
    switch (e.type) {
      case 'LINE':
        seg(P(num(e, 10), num(e, 20)), P(num(e, 11), num(e, 21)), 0);
        break;
      case 'CIRCLE':
        addCircle(sk, P(num(e, 10), num(e, 20)), num(e, 40) * scale);
        res.circles++;
        break;
      case 'ARC': {
        const c = P(num(e, 10), num(e, 20));
        const r = num(e, 40) * scale;
        const a0 = (num(e, 50) * Math.PI) / 180,
          a1 = (num(e, 51) * Math.PI) / 180;
        const a: V2 = [c[0] + r * Math.cos(a0), c[1] + r * Math.sin(a0)];
        const b: V2 = [c[0] + r * Math.cos(a1), c[1] + r * Math.sin(a1)];
        const arc = addArc(sk, c, a, b);
        ends.push({ id: arc.p1, p: a }, { id: arc.p2, p: b });
        res.arcs++;
        break;
      }
      case 'LWPOLYLINE': {
        const vs = lwVertices(e).map((v) => ({ p: P(v.p[0], v.p[1]), bulge: v.bulge }));
        const closed = (num(e, 70) & 1) === 1;
        for (let i = 0; i + 1 < vs.length; i++) seg(vs[i].p, vs[i + 1].p, vs[i].bulge);
        if (closed && vs.length > 2) seg(vs[vs.length - 1].p, vs[0].p, vs[vs.length - 1].bulge);
        break;
      }
      case 'POINT':
        addPoint(sk, P(num(e, 10), num(e, 20)));
        res.points++;
        break;
      case 'SPLINE': {
        const fit: V2[] = [],
          ctrl: V2[] = [];
        let x: number | null = null,
          fx: number | null = null;
        for (const [c, v] of e.codes) {
          if (c === 10) x = parseFloat(v);
          else if (c === 20 && x !== null) {
            ctrl.push(P(x, parseFloat(v)));
            x = null;
          } else if (c === 11) fx = parseFloat(v);
          else if (c === 21 && fx !== null) {
            fit.push(P(fx, parseFloat(v)));
            fx = null;
          }
        }
        const pts = fit.length >= 2 ? fit : ctrl;
        if (pts.length >= 2) {
          const sp = addSpline(sk, pts);
          ends.push({ id: sp.pts[0], p: pts[0] }, { id: sp.pts[sp.pts.length - 1], p: pts[pts.length - 1] });
          res.splines++;
        }
        break;
      }
      default:
        res.skipped[e.type] = (res.skipped[e.type] ?? 0) + 1;
    }
  }
  // POLYLINE / VERTEX / SEQEND (R12 polylines)
  for (let i = 0; i < ents.length; i++) {
    if (ents[i].type !== 'POLYLINE') continue;
    delete res.skipped.POLYLINE;
    const closed = (num(ents[i], 70) & 1) === 1;
    const vs: { p: V2; bulge: number }[] = [];
    let j = i + 1;
    for (; j < ents.length && ents[j].type === 'VERTEX'; j++) vs.push({ p: P(num(ents[j], 10), num(ents[j], 20)), bulge: num(ents[j], 42) });
    if (res.skipped.VERTEX) res.skipped.VERTEX -= vs.length;
    if (!res.skipped.VERTEX) delete res.skipped.VERTEX;
    if (ents[j]?.type === 'SEQEND' && res.skipped.SEQEND) {
      res.skipped.SEQEND--;
      if (!res.skipped.SEQEND) delete res.skipped.SEQEND;
    }
    for (let k = 0; k + 1 < vs.length; k++) seg(vs[k].p, vs[k + 1].p, vs[k].bulge);
    if (closed && vs.length > 2) seg(vs[vs.length - 1].p, vs[0].p, vs[vs.length - 1].bulge);
  }
  // join coincident endpoints (union-find on rounded positions)
  const tol = 1e-6 * Math.max(1, scale);
  const key = (p: V2) => `${Math.round(p[0] / tol)}:${Math.round(p[1] / tol)}`;
  const first = new Map<string, string>();
  for (const e of ends) {
    const k = key(e.p);
    const f = first.get(k);
    if (f) addConstraint(sk, 'coincident', [f, e.id]);
    else first.set(k, e.id);
  }
  return res;
}
