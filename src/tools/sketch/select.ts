import { add2, cross2, dist2, dot2, norm2, sub2, type V2 } from '../../core/math';
import { captureSigns, coincidentGroup, pointPos } from '../../sketch/edit';
import { snapConstraint, snapPoint, type Snap } from '../../sketch/infer';
import { resolveConstraint, CONSTRAINT_HELP } from '../../sketch/constraintRules';
import { dimensionGeometry, labelOffsetFor } from '../../sketch/dimgeom';
import { curveFromEntity, sampleCurve } from '../../sketch/geom';
import { chainOf, addProjected } from '../../sketch/ops';
import { boxSelect, pickSketch, type SketchPick } from '../../sketch/pick';
import { projectEdge } from '../../sketch/project';
import { measureDimension, sketchAccess } from '../../sketch/solver';
import { REFERENCE_IDS, type GeoConstraintType, type SketchData, type SkConstraint } from '../../sketch/types';
import { sketchDragBegin, sketchDragCancel, sketchDragEnd, sketchDragTo, setSketchHover, tryAddConstraint, tryAddDimension } from '../../state/sketch';
import { getState, type SelItem } from '../../state/store';
import type { SketchPreview } from '../../viewport/sketchView';
import { SketchTool, type SkPtr, type ToolHost } from './base';
import { ArcTool, Arc3Tool, Circle3Tool, CircleTool, LineTool, PointTool, PolygonTool, RectTool, SlotTool, SplineTool } from './draw';
import { CornerTool, ExtendTool, MirrorTool, OffsetTool, PatternTool, TrimTool } from './modify';
import type { SketchToolId } from '../../state/store';

const empty = (): SketchPreview => ({ curves: [], points: [], guides: [] });

// ---------- select / drag ----------

type DragMode =
  | { kind: 'points'; ids: string[]; start: V2; origin: Map<string, V2>; single: string | null; snap: Snap | null }
  | { kind: 'radius'; id: string; center: V2 }
  | { kind: 'box'; start: [number, number]; cur: [number, number] };

export class SelectTool extends SketchTool {
  readonly id = 'select' as const;
  private press: { e: SkPtr; pick: SketchPick | null } | null = null;
  private drag: DragMode | null = null;
  box: { x0: number; y0: number; x1: number; y1: number; crossing: boolean } | null = null;

  private pick(e: SkPtr) {
    return pickSketch(this.host.data(), e.raw, 7 * e.wpp);
  }

  move(e: SkPtr) {
    if (this.press && !this.drag) {
      const dx = e.screen[0] - this.press.e.screen[0],
        dy = e.screen[1] - this.press.e.screen[1];
      if (Math.hypot(dx, dy) > 4) this.beginDrag(this.press.e, this.press.pick);
    }
    if (this.drag) {
      this.updateDrag(e);
      return;
    }
    const pk = this.pick(e);
    setSketchHover(pk ? pk.id : null);
  }

  down(e: SkPtr) {
    if (e.button !== 0) return;
    const pk = this.pick(e);
    this.press = { e, pick: pk };
    const additive = e.shift || e.ctrl;
    if (pk) {
      const sel = this.host.selection();
      if (additive) this.host.setSelection(sel.includes(pk.id) ? sel.filter((x) => x !== pk.id) : [...sel, pk.id]);
      else if (!sel.includes(pk.id)) this.host.setSelection([pk.id]);
    }
  }

  private beginDrag(e: SkPtr, pk: SketchPick | null) {
    const d = this.host.data();
    if (!pk) {
      this.drag = { kind: 'box', start: e.screen, cur: e.screen };
      return;
    }
    const ent = d.entities[pk.id];
    if (!ent || REFERENCE_IDS.has(pk.id) || ent.ref) {
      // reference geometry cannot move: dragging from it draws a selection box
      this.drag = { kind: 'box', start: e.screen, cur: e.screen };
      return;
    }
    // circle rim drag changes the radius
    if (ent.type === 'circle' && pk.kind === 'curve') {
      sketchDragBegin();
      this.drag = { kind: 'radius', id: ent.id, center: pointPos(d, ent.c) };
      return;
    }
    const sel = this.host.selection().includes(pk.id) ? this.host.selection() : [pk.id];
    const pts = new Set<string>();
    for (const id of sel) {
      const x = d.entities[id];
      if (!x || x.ref) continue;
      if (x.type === 'point') pts.add(id);
      else if (x.type === 'line') [x.p1, x.p2].forEach((p) => pts.add(p));
      else if (x.type === 'circle') pts.add(x.c);
      else if (x.type === 'arc') [x.c, x.p1, x.p2].forEach((p) => pts.add(p));
      else if (x.type === 'spline') x.pts.forEach((p) => pts.add(p));
    }
    if (!pts.size) {
      this.press = null;
      return;
    }
    const origin = new Map<string, V2>();
    for (const p of pts) origin.set(p, pointPos(d, p));
    sketchDragBegin();
    const single = pts.size === 1 && d.entities[pk.id]?.type === 'point' ? pk.id : null;
    this.drag = { kind: 'points', ids: [...pts], start: e.raw, origin, single, snap: null };
  }

  private updateDrag(e: SkPtr) {
    const dr = this.drag!;
    if (dr.kind === 'box') {
      dr.cur = e.screen;
      this.box = { x0: dr.start[0], y0: dr.start[1], x1: e.screen[0], y1: e.screen[1], crossing: e.screen[0] < dr.start[0] };
      return;
    }
    if (dr.kind === 'radius') {
      sketchDragTo([], [{ id: dr.id, to: Math.max(1e-6, dist2(dr.center, e.raw)) }]);
      return;
    }
    const delta = sub2(e.raw, dr.start);
    let pts = dr.ids.map((id) => ({ id, to: add2(dr.origin.get(id)!, delta) }));
    dr.snap = null;
    if (dr.single) {
      // a single dragged point snaps onto other geometry and connects on drop
      const d = this.host.data();
      const own = (d.entities[dr.single] as { owner?: string }).owner;
      const exclude = new Set([...coincidentGroup(d, dr.single), ...(own ? [own] : [])]);
      const sn = snapPoint(d, pts[0].to, 10 * e.wpp, { exclude, grid: this.host.gridStep(), align: false });
      if (sn.kind !== 'free') {
        pts = [{ id: dr.single, to: sn.p }];
        if (sn.id) dr.snap = sn;
      }
    }
    sketchDragTo(pts);
  }

  up(e: SkPtr) {
    const dr = this.drag;
    if (dr?.kind === 'box') {
      const ids = boxSelect(this.host.data(), (p) => this.host.toScreen(p), dr.start[0], dr.start[1], dr.cur[0], dr.cur[1], dr.cur[0] < dr.start[0]);
      const additive = e.shift || e.ctrl;
      this.host.setSelection(additive ? [...new Set([...this.host.selection(), ...ids])] : ids);
      this.box = null;
    } else if (dr) {
      sketchDragEnd(dr.kind === 'radius' ? 'Resize' : 'Move');
      if (dr.kind === 'points' && dr.single && dr.snap) {
        for (const c of [snapConstraint(dr.snap, dr.single)].flat()) if (c) tryAddConstraint(c.type, c.refs, c.extra, true);
      }
    } else if (this.press && !this.press.pick && !(e.shift || e.ctrl)) {
      this.host.setSelection([]);
    }
    this.drag = null;
    this.press = null;
  }

  dblclick(e: SkPtr) {
    const pk = this.pick(e);
    if (!pk) return;
    const d = this.host.data();
    const ent = d.entities[pk.id];
    if (ent && (ent.type === 'line' || ent.type === 'arc')) this.host.setSelection(chainOf(d, pk.id));
  }

  cancel() {
    if (this.drag) {
      if (this.drag.kind !== 'box') sketchDragCancel();
      this.drag = null;
      this.box = null;
      this.press = null;
      return true;
    }
    if (this.host.selection().length) {
      this.host.setSelection([]);
      return true;
    }
    return false;
  }

  get dragging() {
    return !!this.drag && this.drag.kind !== 'box';
  }

  preview(): SketchPreview | null {
    const dr = this.drag;
    if (dr?.kind === 'points' && dr.snap) return { curves: [], points: [], guides: [], snap: { p: dr.snap.p, kind: dr.snap.kind } };
    return null;
  }

  /** Right click opens the context menu for the current selection. */
  context() {
    if (this.drag) return this.cancel();
    return false;
  }

  hint() {
    return 'Click to select · drag geometry to move it · drag on empty space to box-select';
  }
}

// ---------- dimension ----------

interface DimCand {
  type: SkConstraint['type'];
  refs: string[];
  extra?: Partial<SkConstraint>;
}

export class DimensionTool extends SketchTool {
  readonly id = 'dimension' as const;
  private picks: SketchPick[] = [];
  private cursor: V2 = [0, 0];
  private wpp = 1;

  private normalize(pk: SketchPick): SketchPick {
    // points owned by circles/arcs centre: keep as points; axis lines stay lines
    return pk;
  }

  move(e: SkPtr) {
    this.cursor = e.raw;
    this.wpp = e.wpp;
    if (!this.picks.length || this.picks.length === 1) {
      const pk = pickSketch(this.host.data(), e.raw, 7 * e.wpp);
      setSketchHover(pk?.id ?? null);
    }
  }

  private centerOf(id: string): string | null {
    const e = this.host.data().entities[id];
    return e && (e.type === 'circle' || e.type === 'arc') ? e.c : null;
  }

  private candidate(): DimCand | null {
    const d = this.host.data();
    const ps = this.picks.map((p) => this.normalize(p));
    if (!ps.length) return null;
    const kindOf = (id: string) => d.entities[id]?.type;
    const pointLike = (id: string): string | null => (kindOf(id) === 'point' ? id : this.centerOf(id));
    const linear = (a: string, b: string): DimCand => {
      const A = pointPos(d, a),
        B = pointPos(d, b),
        C = this.cursor;
      const minx = Math.min(A[0], B[0]),
        maxx = Math.max(A[0], B[0]),
        miny = Math.min(A[1], B[1]),
        maxy = Math.max(A[1], B[1]);
      const dx = Math.abs(B[0] - A[0]),
        dy = Math.abs(B[1] - A[1]);
      if (dx > 1e-7 && dy > 1e-7) {
        const inX = C[0] > minx && C[0] < maxx,
          inY = C[1] > miny && C[1] < maxy;
        if (inX && !inY) return { type: 'hdistance', refs: [a, b] };
        if (inY && !inX) return { type: 'vdistance', refs: [a, b] };
      }
      return { type: 'distance', refs: [a, b] };
    };
    if (ps.length === 1) {
      const id = ps[0].id;
      const t = kindOf(id);
      if (t === 'line') {
        const l = d.entities[id] as { p1: string; p2: string };
        return linear(l.p1, l.p2);
      }
      if (t === 'circle') return { type: 'diameter', refs: [id] };
      if (t === 'arc') return { type: 'radius', refs: [id] };
      return null;
    }
    const [a, b] = [ps[0].id, ps[1].id];
    const ta = kindOf(a),
      tb = kindOf(b);
    if (ta === 'line' && tb === 'line') {
      const la = d.entities[a] as { p1: string; p2: string },
        lb = d.entities[b] as { p1: string; p2: string };
      const u = sub2(pointPos(d, la.p2), pointPos(d, la.p1)),
        w = sub2(pointPos(d, lb.p2), pointPos(d, lb.p1));
      const cr = cross2(norm2(u), norm2(w));
      if (Math.abs(cr) < 1e-6) return { type: 'lineLine', refs: [a, b] };
      // angle: choose the sector under the cursor
      const A1 = pointPos(d, la.p1),
        B1 = pointPos(d, la.p2);
      const den = cross2(u, w);
      const t = cross2(sub2(pointPos(d, lb.p1), A1), w) / den;
      const V = add2(A1, [u[0] * t, u[1] * t]);
      void B1;
      const q = sub2(this.cursor, V);
      const s1 = dot2(q, u) >= 0 ? 1 : -1,
        s2 = dot2(q, w) >= 0 ? 1 : -1;
      return { type: 'angle', refs: [a, b], extra: { s1, s2 } };
    }
    const pa = pointLike(a),
      pb = pointLike(b);
    if (ta === 'line' && pb) return { type: 'pointLine', refs: [pb, a] };
    if (tb === 'line' && pa) return { type: 'pointLine', refs: [pa, b] };
    if (pa && pb && pa !== pb) return linear(pa, pb);
    return null;
  }

  private combinable(pk: SketchPick): boolean {
    const d = this.host.data();
    const first = this.picks[0];
    if (!first || pk.id === first.id) return false;
    const t1 = d.entities[first.id]?.type,
      t2 = d.entities[pk.id]?.type;
    if (t1 === 'spline' || t2 === 'spline') return false;
    if (t1 === 'point' || t2 === 'point' || t1 === 'line' || t2 === 'line') return true;
    return (t1 === 'circle' || t1 === 'arc') && (t2 === 'circle' || t2 === 'arc');
  }

  down(e: SkPtr) {
    if (e.button !== 0) return;
    this.move(e);
    const d = this.host.data();
    const pk = pickSketch(d, e.raw, 7 * e.wpp);
    if (!this.picks.length) {
      if (!pk) return;
      if (pk.id === 'ax' || pk.id === 'ay') {
        this.host.toast('Pick sketch geometry first; the axes can be used as the second reference', 'info');
        return;
      }
      const t = d.entities[pk.id]?.type;
      if (t === 'spline') {
        this.host.toast('Dimension a spline through its fit points', 'info');
        return;
      }
      this.picks = [pk];
      return;
    }
    if (pk && this.picks.length === 1 && this.combinable(pk)) {
      this.picks.push(pk);
      return;
    }
    this.place();
  }

  private place() {
    const cand = this.candidate();
    if (!cand) {
      this.picks = [];
      this.host.toast('These entities cannot be dimensioned together', 'info');
      return;
    }
    const d = this.host.data();
    const probe: SkConstraint = { id: '__p', type: cand.type, refs: cand.refs, driving: true, ...(cand.extra ?? {}) };
    captureSigns(d, probe);
    const g = dimensionGeometry(d, { ...probe, label: [0, 0] }, this.wpp);
    const label = g ? labelOffsetFor(g, this.cursor) : undefined;
    const id = tryAddDimension(cand.type, cand.refs, { ...(cand.extra ?? {}), sign: probe.sign, s1: probe.s1, s2: probe.s2, label });
    this.picks = [];
    if (id) this.host.editDimension(id);
  }

  cancel() {
    if (this.picks.length) {
      this.picks = [];
      return true;
    }
    return false;
  }

  preview(): SketchPreview {
    const out = empty();
    const cand = this.candidate();
    const d = this.host.data();
    for (const p of this.picks) {
      const c = curveFromEntity(d, p.id);
      if (c) out.segments = [...(out.segments ?? []), { pts: sampleCurve(c, 0, 1, 0.05), color: 'accent' }];
      else if (d.entities[p.id]?.type === 'point') out.points.push({ p: pointPos(d, p.id) });
    }
    if (cand) {
      const probe: SkConstraint = { id: '__p', type: cand.type, refs: cand.refs, driving: true, ...(cand.extra ?? {}) };
      captureSigns(d, probe);
      const g0 = dimensionGeometry(d, { ...probe, label: [0, 0] }, this.wpp);
      if (g0) {
        const g = dimensionGeometry(d, { ...probe, label: labelOffsetFor(g0, this.cursor) }, this.wpp);
        if (g) for (const [a, b] of g.lines) out.guides.push([a, b]);
      }
    }
    return out;
  }

  /** Current candidate value (shown by the viewport as a ghost label). */
  ghost(): { pos: V2; value: number; type: string } | null {
    const cand = this.candidate();
    if (!cand) return null;
    const d = this.host.data();
    const probe: SkConstraint = { id: '__p', type: cand.type, refs: cand.refs, driving: true, ...(cand.extra ?? {}) };
    captureSigns(d, probe);
    return { pos: this.cursor, value: Math.abs(measureDimension(sketchAccess(d), probe)), type: cand.type };
  }

  hint() {
    if (!this.picks.length) return 'Select a line, circle, arc or point to dimension';
    if (this.picks.length === 1) return 'Click to place the dimension, or select a second entity';
    return 'Click to place the dimension';
  }
}

// ---------- constraint tool ----------

export class ConstraintTool extends SketchTool {
  readonly id: SketchToolId;
  private picks: string[] = [];
  constructor(host: ToolHost, readonly ctype: GeoConstraintType) {
    super(host);
    this.id = `constraint:${ctype}`;
  }
  move(e: SkPtr) {
    const pk = pickSketch(this.host.data(), e.raw, 7 * e.wpp);
    setSketchHover(pk?.id ?? null);
  }
  down(e: SkPtr) {
    if (e.button !== 0) return;
    const d = this.host.data();
    const pk = pickSketch(d, e.raw, 7 * e.wpp);
    if (!pk) return;
    if (this.picks.includes(pk.id)) return;
    // a point on a curve for "fix"/"horizontal" etc. picks the point itself
    this.picks.push(pk.id);
    this.host.setSelection(this.picks);
    const r = resolveConstraint(d, this.ctype, this.picks);
    if ('error' in r) {
      this.host.toast(r.error, 'warn');
      this.picks = [];
      this.host.setSelection([]);
      return;
    }
    // horizontal/vertical with a single point waits for a second point
    if (!r.ready) return;
    if ((this.ctype === 'horizontal' || this.ctype === 'vertical') && this.picks.length === 1 && d.entities[pk.id]?.type === 'point') return;
    if (this.ctype === 'symmetric' && this.picks.length < 3) return;
    for (const s of r.specs) tryAddConstraint(s.type, s.refs, s.extra);
    this.picks = [];
    this.host.setSelection([]);
  }
  cancel() {
    if (this.picks.length) {
      this.picks = [];
      this.host.setSelection([]);
      return true;
    }
    return false;
  }
  hint() {
    const r = resolveConstraint(this.host.data(), this.ctype, this.picks);
    if ('need' in r) return r.need;
    return CONSTRAINT_HELP[this.ctype];
  }
}

/** Apply a constraint to the current selection; returns false if it needs more picks. */
export function applyConstraintToSelection(sk: SketchData, type: GeoConstraintType, sel: string[]): 'applied' | 'need' | 'error' {
  if (!sel.length) return 'need';
  // fix toggles
  if (type === 'fix') {
    const existing = Object.values(sk.constraints).filter((c) => c.type === 'fix' && sel.includes(c.refs[0]));
    if (existing.length) return 'need';
  }
  const r = resolveConstraint(sk, type, sel);
  if ('error' in r) return 'error';
  if (!r.ready) return 'need';
  if (type === 'symmetric' && sel.length < 3) return 'need';
  let any = false;
  for (const s of r.specs) any = tryAddConstraint(s.type, s.refs, s.extra) || any;
  return any ? 'applied' : 'error';
}

// ---------- project ----------

export class ProjectTool extends SketchTool {
  readonly id = 'project' as const;
  readonly wants3d = true;
  down(e: SkPtr) {
    if (e.button !== 0) return;
    const item = this.host.pick3d(e.screen);
    if (!item) {
      this.host.toast('Click an edge, face or vertex of a body to project it', 'info');
      return;
    }
    this.project(item);
  }
  private project(item: SelItem) {
    const s = getState();
    const frame = this.host.frame();
    if (item.kind === 'edge' || item.kind === 'face' || item.kind === 'vertex') {
      const b = s.regen?.bodies.find((x) => x.id === item.body);
      if (!b) return;
      const edges = item.kind === 'edge' ? [b.mesh.edges[item.index]] : item.kind === 'face' ? b.mesh.edges.filter((e) => e.faces.includes(item.index)) : [];
      let n = 0;
      this.host.commit('Project', (sk) => {
        if (item.kind === 'vertex') {
          const v = b.mesh.vertices[item.index];
          const pc = projectEdge({ type: 'line', a: v.pos, b: v.pos }, frame);
          if (pc && addProjected(sk, pc, { kind: 'vertex', vertex: { edges: v.edges, pos: v.pos } })) n++;
          return;
        }
        for (const e of edges) {
          if (!e) continue;
          const pc = projectEdge(e.curve, frame);
          if (!pc || pc.type === 'point') continue;
          if (addProjected(sk, pc, { kind: 'edge', edge: { faces: e.name.split('|'), mid: e.mid } })) n++;
        }
      });
      if (!n) this.host.toast('Nothing to project (the edge is perpendicular to the sketch plane)', 'info');
    }
  }
  hint() {
    return 'Click body edges, faces or vertices to project them onto the sketch';
  }
}

// ---------- factory ----------

export function createSketchTool(id: SketchToolId, host: ToolHost): SketchTool {
  switch (id) {
    case 'line':
      return new LineTool(host);
    case 'rect':
      return new RectTool(host, false);
    case 'centerRect':
      return new RectTool(host, true);
    case 'circle':
      return new CircleTool(host);
    case 'circle3':
      return new Circle3Tool(host);
    case 'arc':
      return new ArcTool(host);
    case 'arc3':
      return new Arc3Tool(host);
    case 'polygon':
      return new PolygonTool(host);
    case 'slot':
      return new SlotTool(host);
    case 'spline':
      return new SplineTool(host);
    case 'point':
      return new PointTool(host);
    case 'dimension':
      return new DimensionTool(host);
    case 'trim':
      return new TrimTool(host);
    case 'extend':
      return new ExtendTool(host);
    case 'offset':
      return new OffsetTool(host);
    case 'mirror':
      return new MirrorTool(host);
    case 'pattern':
      return new PatternTool(host, true);
    case 'rpattern':
      return new PatternTool(host, false);
    case 'fillet':
      return new CornerTool(host, false);
    case 'chamfer':
      return new CornerTool(host, true);
    case 'project':
      return new ProjectTool(host);
    case 'select':
      return new SelectTool(host);
    default:
      if (id.startsWith('constraint:')) return new ConstraintTool(host, id.slice(11) as GeoConstraintType);
      return new SelectTool(host);
  }
}

