import { dist2, norm2, sub2, type V2 } from '../../core/math';
import { applyExtend, chainOf, cornerChamfer, cornerFillet, findCorner, mirrorEntities, nearestOnCurveParam, offsetEntities, offsetPreview, patternEntities, planExtend, trimCurve, trimSpan, type Corner, type TrimSpan } from '../../sketch/ops';
import { closestPointOnCurve, curveFromEntity, sampleCurve, type Curve2 } from '../../sketch/geom';
import { pickSketch } from '../../sketch/pick';
import { pointPos } from '../../sketch/edit';
import { REFERENCE_IDS } from '../../sketch/types';
import type { HudField } from '../../viewport/overlay';
import type { SketchPreview } from '../../viewport/sketchView';
import { SketchTool, type SkPtr } from './base';

const empty = (): SketchPreview => ({ curves: [], points: [], guides: [] });

function spanPoints(c: Curve2, t0: number, t1: number): V2[] {
  if (c.kind === 'arc' && c.closed && t1 < t0) t1 += 1;
  return sampleCurve(c, t0, t1, 0.02);
}

// ---------- trim ----------

export class TrimTool extends SketchTool {
  readonly id = 'trim' as const;
  private span: TrimSpan | null = null;
  move(e: SkPtr) {
    const d = this.host.data();
    const pk = pickSketch(d, e.raw, 8 * e.wpp, { points: false, axes: false, filter: (id) => !d.entities[id]?.ref });
    if (!pk) {
      this.span = null;
      return;
    }
    this.span = trimSpan(d, pk.id, nearestOnCurveParam(d, pk.id, e.raw));
  }
  down(e: SkPtr) {
    if (e.button !== 0) return;
    this.move(e);
    const sp = this.span;
    if (!sp) return;
    let msg: string | undefined;
    this.host.commit('Trim', (sk) => {
      const r = trimCurve(sk, sp);
      if (!r.ok) msg = r.message ?? 'Cannot trim this curve';
    });
    if (msg) this.host.toast(msg, 'warn');
    this.span = null;
  }
  preview(): SketchPreview {
    const out = empty();
    if (this.span) {
      const c = curveFromEntity(this.host.data(), this.span.curve);
      if (c) out.segments = [{ pts: spanPoints(c, this.span.t0, this.span.t1), color: 'danger' }];
    }
    return out;
  }
  hint() {
    return 'Click the part of a curve to remove';
  }
}

// ---------- extend ----------

export class ExtendTool extends SketchTool {
  readonly id = 'extend' as const;
  private plan: ReturnType<typeof planExtend> = null;
  move(e: SkPtr) {
    const d = this.host.data();
    const pk = pickSketch(d, e.raw, 8 * e.wpp, { points: false, axes: false, filter: (id) => (d.entities[id]?.type === 'line' || d.entities[id]?.type === 'arc') && !d.entities[id]?.ref });
    this.plan = pk ? planExtend(d, pk.id, e.raw) : null;
  }
  down(e: SkPtr) {
    if (e.button !== 0) return;
    this.move(e);
    const p = this.plan;
    if (!p) {
      this.host.toast('Nothing to extend to: hover near the end of a line or arc that points at other geometry', 'info');
      return;
    }
    this.host.commit('Extend', (sk) => applyExtend(sk, p));
    this.plan = null;
  }
  preview(): SketchPreview {
    const out = empty();
    const p = this.plan;
    if (p) {
      const d = this.host.data();
      const e = d.entities[p.curve] as { p1: string; p2: string; type: string; c?: string; r?: number };
      const from = pointPos(d, e[p.end]);
      if (e.type === 'line') out.segments = [{ pts: [from, p.to], color: 'accent' }];
      else {
        const c = pointPos(d, e.c!);
        const a0 = Math.atan2(from[1] - c[1], from[0] - c[0]),
          a1 = Math.atan2(p.to[1] - c[1], p.to[0] - c[0]);
        let sw = a1 - a0;
        if (p.end === 'p2') while (sw < 0) sw += 2 * Math.PI;
        else while (sw > 0) sw -= 2 * Math.PI;
        const pts: V2[] = [];
        for (let i = 0; i <= 32; i++) pts.push([c[0] + e.r! * Math.cos(a0 + (sw * i) / 32), c[1] + e.r! * Math.sin(a0 + (sw * i) / 32)]);
        out.segments = [{ pts, color: 'accent' }];
      }
      out.points.push({ p: p.to });
    }
    return out;
  }
  hint() {
    return 'Click near the end of a line or arc to extend it to the next curve';
  }
}

// ---------- offset ----------

export class OffsetTool extends SketchTool {
  readonly id = 'offset' as const;
  private ids: string[] | null = null;
  private d = 0;
  private lock: number | null = null;
  private side = 1;

  constructor(host: ConstructorParameters<typeof SketchTool>[0]) {
    super(host);
    const d = host.data();
    const sel = host.selection().filter((id) => {
      const e = d.entities[id];
      return e && (e.type === 'line' || e.type === 'arc' || e.type === 'circle') && !e.construction;
    });
    if (sel.length === 1 && d.entities[sel[0]].type !== 'circle') this.ids = chainOf(d, sel[0]);
    else if (sel.length) this.ids = sel;
  }

  move(e: SkPtr) {
    if (!this.ids) return;
    const d = this.host.data();
    // distance from the chain, sign chosen so the offset passes nearest the cursor
    let best = Infinity;
    for (const id of this.ids) {
      const c = curveFromEntity(d, id);
      if (c) best = Math.min(best, closestPointOnCurve(c, e.raw).d);
    }
    if (!Number.isFinite(best) || best < 1e-9) return;
    const mag = this.lock ?? best;
    const score = (sgn: number) => {
      const pv = offsetPreview(d, this.ids!, sgn * mag);
      if (!pv) return Infinity;
      return Math.min(...pv.map((c) => closestPointOnCurve(c, e.raw).d));
    };
    this.side = score(1) <= score(-1) ? 1 : -1;
    this.d = this.side * mag;
  }

  down(e: SkPtr) {
    if (e.button !== 0) return;
    const d = this.host.data();
    if (!this.ids) {
      const pk = pickSketch(d, e.raw, 8 * e.wpp, { points: false, axes: false, filter: (id) => !d.entities[id]?.construction });
      if (!pk) return;
      const ent = d.entities[pk.id];
      if (ent.type === 'spline') {
        this.host.toast('Offsetting splines is not supported yet', 'info');
        return;
      }
      this.ids = ent.type === 'circle' ? [pk.id] : chainOf(d, pk.id);
      this.host.setSelection(this.ids);
      return;
    }
    this.move(e);
    this.apply();
  }

  private apply() {
    if (!this.ids || Math.abs(this.d) < 1e-9) return;
    const ids = this.ids,
      dist = this.d;
    let msg: string | undefined;
    this.host.commit('Offset', (sk) => {
      const r = offsetEntities(sk, ids, dist);
      if (!r.ok) msg = r.message;
    });
    if (msg) this.host.toast(msg, 'warn');
    this.ids = null;
    this.lock = null;
    this.host.setSelection([]);
  }

  cancel() {
    if (this.ids) {
      this.ids = null;
      this.lock = null;
      this.host.setSelection([]);
      return true;
    }
    return false;
  }

  preview(): SketchPreview {
    const out = empty();
    if (this.ids && Math.abs(this.d) > 1e-9) {
      const pv = offsetPreview(this.host.data(), this.ids, this.d);
      if (pv) out.curves = pv.map((c) => ({ c }));
    }
    return out;
  }

  hud(): HudField[] | null {
    if (!this.ids) return null;
    return [{ key: 'd', label: 'Distance', value: this.fmtLen(Math.abs(this.d)), locked: this.lock !== null }];
  }

  applyHud(v: Record<string, string>, finish: boolean) {
    const L = this.parseLen(v.d);
    if (L !== null && L > 0) {
      this.lock = L;
      this.d = this.side * L;
    }
    if (finish) this.apply();
  }

  hint() {
    return this.ids ? 'Move to choose the side, click to place · type a distance' : 'Click a curve or chain to offset';
  }
}

// ---------- mirror ----------

export class MirrorTool extends SketchTool {
  readonly id = 'mirror' as const;
  private ids: string[] = [];
  private step: 'select' | 'axis' = 'select';
  private hoverAxis: string | null = null;

  constructor(host: ConstructorParameters<typeof SketchTool>[0]) {
    super(host);
    const sel = host.selection().filter((id) => !REFERENCE_IDS.has(id) && host.data().entities[id]);
    if (sel.length) {
      this.ids = sel;
      this.step = 'axis';
    }
  }

  move(e: SkPtr) {
    if (this.step !== 'axis') return;
    const d = this.host.data();
    const pk = pickSketch(d, e.raw, 8 * e.wpp, { points: false, filter: (id) => d.entities[id]?.type === 'line' && !this.ids.includes(id) });
    this.hoverAxis = pk?.id ?? null;
  }

  down(e: SkPtr) {
    if (e.button !== 0) return;
    const d = this.host.data();
    if (this.step === 'select') {
      const pk = pickSketch(d, e.raw, 8 * e.wpp, { axes: false });
      if (!pk) return;
      const id = pk.kind === 'point' && (d.entities[pk.id] as { owner?: string }).owner ? (d.entities[pk.id] as { owner?: string }).owner! : pk.id;
      this.ids = this.ids.includes(id) ? this.ids.filter((x) => x !== id) : [...this.ids, id];
      this.host.setSelection(this.ids);
      return;
    }
    this.move(e);
    const axis = this.hoverAxis;
    if (!axis) return;
    const ids = this.ids;
    let msg: string | undefined;
    this.host.commit('Mirror', (sk) => {
      const r = mirrorEntities(sk, ids, axis);
      if (!r.ok) msg = r.message;
    });
    if (msg) this.host.toast(msg, 'warn');
    this.ids = [];
    this.step = 'select';
    this.host.setSelection([]);
  }

  key(e: KeyboardEvent) {
    if (e.key === 'Enter' && this.step === 'select' && this.ids.length) {
      this.step = 'axis';
      return true;
    }
    return false;
  }

  context() {
    if (this.step === 'select' && this.ids.length) {
      this.step = 'axis';
      return true;
    }
    return this.cancel();
  }

  cancel() {
    if (this.ids.length || this.step === 'axis') {
      this.ids = [];
      this.step = 'select';
      this.host.setSelection([]);
      return true;
    }
    return false;
  }

  preview(): SketchPreview {
    const out = empty();
    if (this.step === 'axis' && this.hoverAxis) {
      const d = this.host.data();
      const ax = d.entities[this.hoverAxis] as { p1: string; p2: string };
      const A = pointPos(d, ax.p1),
        B = pointPos(d, ax.p2);
      const dir = norm2(sub2(B, A));
      const refl = (p: V2): V2 => {
        const ap = sub2(p, A);
        const t = ap[0] * dir[0] + ap[1] * dir[1];
        return [2 * (A[0] + dir[0] * t) - p[0], 2 * (A[1] + dir[1] * t) - p[1]];
      };
      for (const id of this.ids) {
        const c = curveFromEntity(d, id);
        if (!c) continue;
        const pts = sampleCurve(c, 0, 1, 0.05).map(refl);
        out.segments = [...(out.segments ?? []), { pts, color: 'accent' }];
      }
    }
    return out;
  }

  hint() {
    return this.step === 'select' ? 'Select geometry to mirror, then press Enter (or right-click)' : 'Select the mirror line';
  }
}

// ---------- patterns ----------

export class PatternTool extends SketchTool {
  readonly id: 'pattern' | 'rpattern';
  private ids: string[] = [];
  private step: 'select' | 'place' = 'select';
  private center: V2 | null = null;
  private n = 6;
  private angle = 2 * Math.PI;
  private nx = 3;
  private ny = 1;
  private dx = 10;
  private dy = 10;

  constructor(host: ConstructorParameters<typeof SketchTool>[0], private circular: boolean) {
    super(host);
    this.id = circular ? 'pattern' : 'rpattern';
    const sel = host.selection().filter((id) => !REFERENCE_IDS.has(id) && host.data().entities[id] && !host.data().constraints[id]);
    if (sel.length) {
      this.ids = sel;
      this.step = 'place';
      if (!circular) this.initSpacing();
    }
  }

  private initSpacing() {
    const d = this.host.data();
    let minx = Infinity,
      maxx = -Infinity,
      miny = Infinity,
      maxy = -Infinity;
    for (const id of this.ids) {
      const c = curveFromEntity(d, id);
      const pts = c ? sampleCurve(c, 0, 1, 0.2) : d.entities[id]?.type === 'point' ? [pointPos(d, id)] : [];
      for (const p of pts) {
        minx = Math.min(minx, p[0]);
        maxx = Math.max(maxx, p[0]);
        miny = Math.min(miny, p[1]);
        maxy = Math.max(maxy, p[1]);
      }
    }
    const w = maxx - minx,
      h = maxy - miny;
    this.dx = Number.isFinite(w) ? Math.max(1, Math.ceil(w * 1.5)) : 10;
    this.dy = Number.isFinite(h) ? Math.max(1, Math.ceil(h * 1.5)) : 10;
  }

  down(e: SkPtr) {
    if (e.button !== 0) return;
    const d = this.host.data();
    if (this.step === 'select') {
      const pk = pickSketch(d, e.raw, 8 * e.wpp, { axes: false });
      if (!pk) return;
      const id = pk.kind === 'point' && (d.entities[pk.id] as { owner?: string }).owner ? (d.entities[pk.id] as { owner?: string }).owner! : pk.id;
      this.ids = this.ids.includes(id) ? this.ids.filter((x) => x !== id) : [...this.ids, id];
      this.host.setSelection(this.ids);
      return;
    }
    if (this.circular) {
      const s = this.snap(e);
      this.center = s.p;
    }
  }

  private toNext() {
    if (this.step === 'select' && this.ids.length) {
      this.step = 'place';
      if (!this.circular) this.initSpacing();
      return true;
    }
    return false;
  }

  key(e: KeyboardEvent) {
    if (e.key === 'Enter') {
      if (this.toNext()) return true;
      if (this.step === 'place') {
        this.apply();
        return true;
      }
    }
    return false;
  }

  context() {
    if (this.toNext()) return true;
    return this.cancel();
  }

  private opts() {
    return this.circular
      ? ({ kind: 'circ', n: this.n, center: this.center ?? [0, 0], angle: this.angle } as const)
      : ({ kind: 'rect', nx: this.nx, ny: this.ny, dx: this.dx, dy: this.dy } as const);
  }

  private apply() {
    if (this.circular && !this.center) {
      this.host.toast('Click the pattern center first', 'info');
      return;
    }
    const ids = this.ids,
      opts = this.opts();
    let msg: string | undefined;
    this.host.commit(this.circular ? 'Circular pattern' : 'Rectangular pattern', (sk) => {
      const r = patternEntities(sk, ids, opts);
      if (!r.ok) msg = r.message;
    });
    if (msg) this.host.toast(msg, 'warn');
    this.ids = [];
    this.step = 'select';
    this.center = null;
    this.host.setSelection([]);
  }

  cancel() {
    if (this.ids.length) {
      this.ids = [];
      this.step = 'select';
      this.center = null;
      this.host.setSelection([]);
      return true;
    }
    return false;
  }

  preview(): SketchPreview {
    const out = empty();
    if (this.step !== 'place' || (this.circular && !this.center)) return out;
    const d = this.host.data();
    const o = this.opts();
    const segs: { pts: V2[]; color: 'accent' }[] = [];
    const xf: ((p: V2) => V2)[] = [];
    if (o.kind === 'rect') {
      for (let i = 0; i < o.nx; i++) for (let j = 0; j < o.ny; j++) if (i || j) xf.push((p) => [p[0] + i * o.dx, p[1] + j * o.dy]);
    } else {
      const full = Math.abs(Math.abs(o.angle) - 2 * Math.PI) < 1e-9;
      const step = full ? o.angle / o.n : o.angle / Math.max(1, o.n - 1);
      for (let k = 1; k < o.n; k++) {
        const a = step * k,
          c = Math.cos(a),
          s = Math.sin(a);
        xf.push((p) => [o.center[0] + (p[0] - o.center[0]) * c - (p[1] - o.center[1]) * s, o.center[1] + (p[0] - o.center[0]) * s + (p[1] - o.center[1]) * c]);
      }
      out.points.push({ p: o.center, kind: 'center' });
    }
    for (const id of this.ids) {
      const c = curveFromEntity(d, id);
      if (!c) continue;
      const pts = sampleCurve(c, 0, 1, 0.05);
      for (const T of xf) segs.push({ pts: pts.map(T), color: 'accent' });
    }
    out.segments = segs;
    return out;
  }

  hud(): HudField[] | null {
    if (this.step !== 'place') return null;
    if (this.circular)
      return [
        { key: 'n', label: 'Count', value: String(this.n), locked: false },
        { key: 'a', label: 'Angle', value: this.fmtAng(this.angle), locked: false },
      ];
    return [
      { key: 'nx', label: 'Count X', value: String(this.nx), locked: false },
      { key: 'dx', label: 'Spacing X', value: this.fmtLen(this.dx), locked: false },
      { key: 'ny', label: 'Count Y', value: String(this.ny), locked: false },
      { key: 'dy', label: 'Spacing Y', value: this.fmtLen(this.dy), locked: false },
    ];
  }

  applyHud(v: Record<string, string>, finish: boolean) {
    const n = this.parseCount(v.n);
    if (n !== null && n >= 2 && n <= 360) this.n = n;
    const a = this.parseAng(v.a);
    if (a !== null && Math.abs(a) > 1e-6) this.angle = a;
    const nx = this.parseCount(v.nx);
    if (nx !== null && nx >= 1 && nx <= 200) this.nx = nx;
    const ny = this.parseCount(v.ny);
    if (ny !== null && ny >= 1 && ny <= 200) this.ny = ny;
    const dx = this.parseLen(v.dx);
    if (dx !== null) this.dx = dx;
    const dy = this.parseLen(v.dy);
    if (dy !== null) this.dy = dy;
    if (finish) this.apply();
  }

  hint() {
    if (this.step === 'select') return 'Select geometry to pattern, then press Enter';
    if (this.circular && !this.center) return 'Click the center of the circular pattern';
    return 'Adjust the values, then press Enter to create the pattern';
  }
}

// ---------- corner fillet / chamfer ----------

export class CornerTool extends SketchTool {
  readonly id: 'fillet' | 'chamfer';
  private corner: Corner | null = null;
  private value: number | null = null;

  constructor(host: ConstructorParameters<typeof SketchTool>[0], private chamfer: boolean) {
    super(host);
    this.id = chamfer ? 'chamfer' : 'fillet';
  }

  private defaultValue(cn: Corner) {
    const d = this.host.data();
    const L = Math.min(dist2(pointPos(d, cn.o1), cn.v), dist2(pointPos(d, cn.o2), cn.v));
    const raw = L * 0.25;
    const p = Math.pow(10, Math.floor(Math.log10(raw)));
    return Math.max(p, Math.round(raw / p) * p);
  }

  move(e: SkPtr) {
    this.corner = findCorner(this.host.data(), e.raw, 14 * e.wpp);
  }

  down(e: SkPtr) {
    if (e.button !== 0) return;
    this.move(e);
    this.apply();
  }

  private apply() {
    const cn = this.corner;
    if (!cn) {
      this.host.toast('Click near a corner where two lines meet', 'info');
      return;
    }
    const v = this.value ?? this.defaultValue(cn);
    let msg: string | undefined;
    this.host.commit(this.chamfer ? 'Sketch chamfer' : 'Sketch fillet', (sk) => {
      const r = this.chamfer ? cornerChamfer(sk, cn, v) : cornerFillet(sk, cn, v);
      if (!r.ok) msg = r.message;
    });
    if (msg) this.host.toast(msg, 'warn');
    this.corner = null;
  }

  preview(): SketchPreview {
    const out = empty();
    const cn = this.corner;
    if (!cn) return out;
    const d = this.host.data();
    const v = this.value ?? this.defaultValue(cn);
    const u1 = norm2(sub2(pointPos(d, cn.o1), cn.v)),
      u2 = norm2(sub2(pointPos(d, cn.o2), cn.v));
    if (this.chamfer) {
      out.segments = [{ pts: [[cn.v[0] + u1[0] * v, cn.v[1] + u1[1] * v], [cn.v[0] + u2[0] * v, cn.v[1] + u2[1] * v]], color: 'accent' }];
    } else {
      const th = Math.acos(Math.max(-1, Math.min(1, u1[0] * u2[0] + u1[1] * u2[1])));
      const t = v / Math.tan(th / 2);
      const T1: V2 = [cn.v[0] + u1[0] * t, cn.v[1] + u1[1] * t];
      const bis = norm2([u1[0] + u2[0], u1[1] + u2[1]]);
      const C: V2 = [cn.v[0] + bis[0] * (v / Math.sin(th / 2)), cn.v[1] + bis[1] * (v / Math.sin(th / 2))];
      const T2: V2 = [cn.v[0] + u2[0] * t, cn.v[1] + u2[1] * t];
      const a0 = Math.atan2(T1[1] - C[1], T1[0] - C[0]),
        a1 = Math.atan2(T2[1] - C[1], T2[0] - C[0]);
      let sw = a1 - a0;
      while (sw > Math.PI) sw -= 2 * Math.PI;
      while (sw < -Math.PI) sw += 2 * Math.PI;
      const pts: V2[] = [];
      for (let i = 0; i <= 24; i++) pts.push([C[0] + v * Math.cos(a0 + (sw * i) / 24), C[1] + v * Math.sin(a0 + (sw * i) / 24)]);
      out.segments = [{ pts, color: 'accent' }];
    }
    out.points.push({ p: cn.v });
    return out;
  }

  hud(): HudField[] | null {
    const cn = this.corner;
    return [{ key: 'v', label: this.chamfer ? 'Distance' : 'Radius', value: this.fmtLen(this.value ?? (cn ? this.defaultValue(cn) : 1)), locked: this.value !== null }];
  }

  applyHud(v: Record<string, string>, finish: boolean) {
    const L = this.parseLen(v.v);
    if (L !== null && L > 0) this.value = L;
    if (finish && this.corner) this.apply();
  }

  cancel() {
    if (this.value !== null) {
      this.value = null;
      return true;
    }
    return false;
  }

  hint() {
    return `Click a corner to ${this.chamfer ? 'chamfer' : 'fillet'} it · type a value to set the ${this.chamfer ? 'distance' : 'radius'}`;
  }
}

