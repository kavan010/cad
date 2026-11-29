import { frameToWorld, type Frame, type V2 } from '../core/math';
import { formatAngle, formatLength, type LengthUnit } from '../core/units';
import { dimensionGeometry } from '../sketch/dimgeom';
import { pointPos } from '../sketch/edit';
import { isDimension, type SketchData } from '../sketch/types';
import type { OverlayDim, OverlayGlyph, OverlayState } from './overlay';

// Overlay items (dimension labels and constraint glyphs) for the edited sketch.

export function dimText(type: string, value: number, units: LengthUnit): string {
  if (type === 'angle') return formatAngle(Math.abs(value), true, 2);
  const v = formatLength(Math.abs(value), units, false);
  if (type === 'radius') return `R${v}`;
  if (type === 'diameter') return `⌀${v}`;
  return v;
}

function midOf(sk: SketchData, id: string): V2 | null {
  const e = sk.entities[id];
  if (!e) return null;
  if (e.type === 'point') return [e.x, e.y];
  if (e.type === 'line') {
    const a = pointPos(sk, e.p1),
      b = pointPos(sk, e.p2);
    return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  }
  if (e.type === 'circle') {
    const c = pointPos(sk, e.c);
    return [c[0] + e.r * Math.SQRT1_2, c[1] + e.r * Math.SQRT1_2];
  }
  if (e.type === 'arc') {
    const c = pointPos(sk, e.c);
    const a1 = Math.atan2(pointPos(sk, e.p1)[1] - c[1], pointPos(sk, e.p1)[0] - c[0]);
    let a2 = Math.atan2(pointPos(sk, e.p2)[1] - c[1], pointPos(sk, e.p2)[0] - c[0]);
    while (a2 <= a1) a2 += 2 * Math.PI;
    const m = (a1 + a2) / 2;
    return [c[0] + e.r * Math.cos(m), c[1] + e.r * Math.sin(m)];
  }
  if (e.type === 'spline') {
    const k = e.pts[Math.floor(e.pts.length / 2)];
    return pointPos(sk, k);
  }
  return null;
}

export function overlayItems(
  sk: SketchData,
  frame: Frame,
  wpp: number,
  units: LengthUnit,
  opts: { selection: Set<string>; hover: string | null; failed: Set<string>; showDims: boolean; showConstraints: boolean },
): { dims: OverlayDim[]; glyphs: OverlayGlyph[] } {
  const state = (id: string): OverlayState => (opts.selection.has(id) ? 'select' : opts.hover === id ? 'hover' : opts.failed.has(id) ? 'conflict' : 'normal');
  const W = (p: V2) => frameToWorld(frame, p);
  const dims: OverlayDim[] = [];
  const glyphs: OverlayGlyph[] = [];
  const stack = new Map<string, number>();
  const shown = new Set<string>();
  const place = (cid: string, type: string, at: V2 | null, anchorKey: string, k = 0) => {
    if (!at) return;
    // one glyph per entity and constraint type (e.g. a polygon's many "equal"s)
    const tag = `${anchorKey}|${type}`;
    if (shown.has(tag) && !opts.selection.has(cid) && opts.hover !== cid) return;
    shown.add(tag);
    const n = stack.get(anchorKey) ?? 0;
    stack.set(anchorKey, n + 1);
    glyphs.push({ key: `${cid}:${k}`, cid, type, pos: W(at), offset: [12 + n * 15, -12], state: state(cid) });
  };
  for (const c of Object.values(sk.constraints)) {
    if (!c.refs.every((r) => sk.entities[r])) continue;
    if (isDimension(c)) {
      if (!opts.showDims) continue;
      const g = dimensionGeometry(sk, c, wpp);
      if (!g) continue;
      dims.push({ id: c.id, pos: W(g.label), text: dimText(c.type, g.value, units), driven: c.driving === false, state: state(c.id) });
      continue;
    }
    if (!opts.showConstraints) continue;
    const sel = opts.selection.has(c.id) || opts.hover === c.id || c.refs.some((r) => opts.selection.has(r) || opts.hover === r);
    switch (c.type) {
      case 'coincident':
        if (sel) place(c.id, 'coincident', midOf(sk, c.refs[0]), c.refs[0]);
        break;
      case 'pointOnCurve':
        place(c.id, 'pointOnCurve', midOf(sk, c.refs[0]), c.refs[0]);
        break;
      case 'horizontal':
      case 'vertical':
        if (sk.entities[c.refs[0]]?.type === 'line') place(c.id, c.type, midOf(sk, c.refs[0]), c.refs[0]);
        else {
          const a = midOf(sk, c.refs[0]),
            b = midOf(sk, c.refs[1]);
          if (a && b) place(c.id, c.type, [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], c.id);
        }
        break;
      case 'parallel':
      case 'perpendicular':
      case 'equal':
      case 'collinear':
      case 'tangent':
        c.refs.forEach((r, i) => {
          if (r === 'ax' || r === 'ay') return;
          place(c.id, c.type, midOf(sk, r), r, i);
        });
        break;
      case 'concentric': {
        const e = sk.entities[c.refs[0]] as { c?: string };
        if (e.c) place(c.id, 'concentric', pointPos(sk, e.c), e.c);
        break;
      }
      case 'midpoint':
        place(c.id, 'midpoint', midOf(sk, c.refs[0]), c.refs[0]);
        break;
      case 'symmetric': {
        const a = midOf(sk, c.refs[0]),
          b = midOf(sk, c.refs[1]);
        if (a && b) place(c.id, 'symmetric', [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], c.id);
        break;
      }
      case 'fix':
        place(c.id, 'fix', midOf(sk, c.refs[0]), c.refs[0]);
        break;
    }
  }
  return { dims, glyphs };
}
