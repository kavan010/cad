import { add2, dist2, norm2, scale2, sub2, wrap2Pi, wrapPi, type V2 } from '../../core/math';
import { addArc, addCircle, addConstraint, addDimension, addLine, addPoint, addSpline } from '../../sketch/edit';
import { inferHV, inferPerp, snapConstraint, type CandidateConstraint, type Snap } from '../../sketch/infer';
import { tangentSign } from '../../sketch/ops';
import { interpolateSpline } from '../../sketch/spline';
import { AXIS_X_ID } from '../../sketch/types';
import type { HudField } from '../../viewport/overlay';
import type { SketchPreview } from '../../viewport/sketchView';
import type { Curve2 } from '../../sketch/geom';
import { SketchTool, snapPreview, type SkPtr } from './base';

const line2 = (a: V2, b: V2): Curve2 => ({ kind: 'line', id: '#', a, b });
const circle2 = (c: V2, r: number): Curve2 => ({ kind: 'arc', id: '#', c, r, a0: 0, sweep: 2 * Math.PI, closed: true });
const arc2 = (c: V2, r: number, a0: number, sweep: number): Curve2 => ({ kind: 'arc', id: '#', c, r, a0, sweep, closed: false });

function circumcircle(a: V2, b: V2, c: V2): { c: V2; r: number } | null {
  const d = 2 * (a[0] * (b[1] - c[1]) + b[0] * (c[1] - a[1]) + c[0] * (a[1] - b[1]));
  if (Math.abs(d) < 1e-12) return null;
  const a2 = a[0] * a[0] + a[1] * a[1],
    b2 = b[0] * b[0] + b[1] * b[1],
    c2 = c[0] * c[0] + c[1] * c[1];
  const ux = (a2 * (b[1] - c[1]) + b2 * (c[1] - a[1]) + c2 * (a[1] - b[1])) / d;
  const uy = (a2 * (c[0] - b[0]) + b2 * (a[0] - c[0]) + c2 * (b[0] - a[0])) / d;
  return { c: [ux, uy], r: Math.hypot(a[0] - ux, a[1] - uy) };
}

// ---------- line (polyline) ----------

export class LineTool extends SketchTool {
  readonly id = 'line' as const;
  private start: { p: V2; snap: Snap | null } | null = null;
  private chain: { lastEnd: string; lastLine: string; first: string; firstPos: V2; prevDir: V2 } | null = null;
  private cur: { p: V2; snap: Snap | null; hv: 'horizontal' | 'vertical' | null; perp: boolean; guides: [V2, V2][] } | null = null;
  private lockLen: number | null = null;
  private lockAng: number | null = null;

  move(e: SkPtr) {
    const ex = new Set<string>(this.chain ? [this.chain.lastEnd] : []);
    let snap = this.snap(e, ex);
    let p = snap.p;
    let hv: 'horizontal' | 'vertical' | null = null;
    let perp = false;
    const guides = [...snap.guides];
    if (this.start) {
      if (snap.kind === 'free' || snap.kind === 'grid' || snap.kind === 'align') {
        const h = inferHV(this.start.p, p);
        if (h.type) {
          p = h.p;
          hv = h.type;
          guides.push([this.start.p, p]);
        } else if (this.chain) {
          const q = inferPerp(this.start.p, p, this.chain.prevDir);
          if (q.ok) {
            p = q.p;
            perp = true;
          }
        }
      }
      if (this.lockLen !== null || this.lockAng !== null) {
        const d = sub2(p, this.start.p);
        const ang = this.lockAng ?? Math.atan2(d[1], d[0]);
        const len = this.lockLen ?? Math.hypot(d[0], d[1]);
        p = add2(this.start.p, [Math.cos(ang) * len, Math.sin(ang) * len]);
        snap = { p, kind: 'free', guides: [] };
        hv = null;
        perp = false;
      }
    }
    this.cur = { p, snap, hv, perp, guides };
  }

  down(e: SkPtr) {
    if (e.button !== 0) return;
    this.move(e);
    const c = this.cur!;
    if (!this.start) {
      this.start = { p: c.p, snap: c.snap };
      return;
    }
    if (dist2(this.start.p, c.p) < 1e-6) return;
    this.segment();
  }

  private segment() {
    const s = this.start!,
      c = this.cur!;
    let newEnd = '',
      lineId = '',
      firstPt = '';
    const firstPos: V2 = this.chain?.firstPos ?? s.p;
    const chain = this.chain;
    const lockLen = this.lockLen,
      lockAng = this.lockAng;
    this.host.commit('Line', (sk) => {
      const l = addLine(sk, s.p, c.p);
      lineId = l.id;
      newEnd = l.p2;
      firstPt = chain?.first ?? l.p1;
      const structural: CandidateConstraint[] = [];
      if (chain) structural.push({ type: 'coincident', refs: [chain.lastEnd, l.p1] });
      const inferred: (CandidateConstraint | null)[] = [];
      if (!chain) inferred.push(snapConstraint(s.snap, l.p1));
      inferred.push(snapConstraint(c.snap, l.p2));
      if (c.hv) inferred.push({ type: c.hv, refs: [l.id] });
      if (c.perp && chain) inferred.push({ type: 'perpendicular', refs: [chain.lastLine, l.id] });
      // closing back onto the chain start always connects
      if (chain && dist2(c.p, chain.firstPos) < 1e-9) structural.push({ type: 'coincident', refs: [chain.first, l.p2] });
      this.constrain(sk, structural, inferred);
      if (lockLen !== null) addDimension(sk, 'distance', [l.p1, l.p2], { value: lockLen });
      if (lockAng !== null) addDimension(sk, 'angle', [AXIS_X_ID, l.id]);
    });
    this.lockLen = this.lockAng = null;
    const closed = !!chain && dist2(c.p, firstPos) < 1e-9;
    if (closed) {
      this.start = null;
      this.chain = null;
    } else {
      this.start = { p: c.p, snap: null };
      this.chain = { lastEnd: newEnd, lastLine: lineId, first: firstPt, firstPos, prevDir: sub2(c.p, s.p) };
    }
  }

  dblclick() {
    this.start = null;
    this.chain = null;
  }

  cancel() {
    if (this.start) {
      this.start = null;
      this.chain = null;
      this.lockLen = this.lockAng = null;
      return true;
    }
    return false;
  }

  key(e: KeyboardEvent) {
    if (e.key === 'Enter' && this.start) {
      this.cancel();
      return true;
    }
    return false;
  }

  preview(): SketchPreview {
    const c = this.cur;
    const out: SketchPreview = { curves: [], points: [], guides: c?.guides ?? [], snap: snapPreview(c?.snap) };
    if (this.start && c) {
      out.curves.push({ c: line2(this.start.p, c.p) });
      out.points.push({ p: this.start.p }, { p: c.p });
    }
    return out;
  }

  hud(): HudField[] | null {
    if (!this.start || !this.cur) return null;
    const d = sub2(this.cur.p, this.start.p);
    return [
      { key: 'len', label: 'Length', value: this.fmtLen(Math.hypot(d[0], d[1])), locked: this.lockLen !== null },
      { key: 'ang', label: 'Angle', value: this.fmtAng(Math.atan2(d[1], d[0])), locked: this.lockAng !== null },
    ];
  }

  applyHud(v: Record<string, string>, finish: boolean) {
    const L = this.parseLen(v.len);
    const A = this.parseAng(v.ang);
    if (L !== null) this.lockLen = Math.abs(L);
    if (A !== null) this.lockAng = A;
    if (finish && this.start && this.cur) {
      const d = sub2(this.cur.p, this.start.p);
      const ang = this.lockAng ?? Math.atan2(d[1], d[0]);
      const len = this.lockLen ?? Math.hypot(d[0], d[1]);
      if (len < 1e-9) return;
      const p = add2(this.start.p, [Math.cos(ang) * len, Math.sin(ang) * len]);
      this.cur = { p, snap: null, hv: null, perp: false, guides: [] };
      this.segment();
    }
  }

  hint() {
    return this.start ? 'Click to place the end point · type a length · double-click or Esc to finish' : 'Click to place the start point';
  }
}

// ---------- rectangles ----------

export class RectTool extends SketchTool {
  readonly id: 'rect' | 'centerRect';
  private a: { p: V2; snap: Snap | null } | null = null;
  private cur: { p: V2; snap: Snap | null } | null = null;
  private lockW: number | null = null;
  private lockH: number | null = null;

  constructor(host: ConstructorParameters<typeof SketchTool>[0], private centered: boolean) {
    super(host);
    this.id = centered ? 'centerRect' : 'rect';
  }

  private corners(): V2[] | null {
    if (!this.a || !this.cur) return null;
    const c = this.a.p;
    let b = this.cur.p;
    const sx = Math.sign(b[0] - c[0]) || 1,
      sy = Math.sign(b[1] - c[1]) || 1;
    if (this.lockW !== null) b = [c[0] + sx * (this.centered ? this.lockW / 2 : this.lockW), b[1]];
    if (this.lockH !== null) b = [b[0], c[1] + sy * (this.centered ? this.lockH / 2 : this.lockH)];
    const p0: V2 = this.centered ? [2 * c[0] - b[0], 2 * c[1] - b[1]] : c;
    return [p0, [b[0], p0[1]], b, [p0[0], b[1]]];
  }

  move(e: SkPtr) {
    const s = this.snap(e);
    this.cur = { p: s.p, snap: s };
  }

  down(e: SkPtr) {
    if (e.button !== 0) return;
    this.move(e);
    if (!this.a) {
      this.a = { p: this.cur!.p, snap: this.cur!.snap };
      return;
    }
    this.create();
  }

  private create() {
    const P = this.corners();
    if (!P) return;
    if (Math.abs(P[2][0] - P[0][0]) < 1e-6 || Math.abs(P[2][1] - P[0][1]) < 1e-6) return;
    const a = this.a!,
      b = this.cur!;
    const lockW = this.lockW,
      lockH = this.lockH;
    const centered = this.centered;
    this.host.commit(centered ? 'Center rectangle' : 'Rectangle', (sk) => {
      const L = [0, 1, 2, 3].map((i) => addLine(sk, P[i], P[(i + 1) % 4]));
      const structural: CandidateConstraint[] = [];
      for (let i = 0; i < 4; i++) structural.push({ type: 'coincident', refs: [L[i].p2, L[(i + 1) % 4].p1] });
      structural.push({ type: 'horizontal', refs: [L[0].id] }, { type: 'horizontal', refs: [L[2].id] }, { type: 'vertical', refs: [L[1].id] }, { type: 'vertical', refs: [L[3].id] });
      const inferred: (CandidateConstraint | null)[] = [];
      if (centered) {
        const diag = addLine(sk, P[0], P[2], true);
        const cp = addPoint(sk, a.p);
        structural.push({ type: 'coincident', refs: [diag.p1, L[0].p1] }, { type: 'coincident', refs: [diag.p2, L[2].p1] }, { type: 'midpoint', refs: [cp, diag.id] });
        inferred.push(snapConstraint(a.snap, cp));
      } else inferred.push(snapConstraint(a.snap, L[0].p1));
      inferred.push(snapConstraint(b.snap, L[2].p1));
      this.constrain(sk, structural, inferred);
      if (lockW !== null) addDimension(sk, 'distance', [L[0].p1, L[0].p2], { value: lockW, label: [0, -8] });
      if (lockH !== null) addDimension(sk, 'distance', [L[1].p1, L[1].p2], { value: lockH, label: [0, -8] });
    });
    this.a = null;
    this.lockW = this.lockH = null;
  }

  cancel() {
    if (this.a) {
      this.a = null;
      this.lockW = this.lockH = null;
      return true;
    }
    return false;
  }

  preview(): SketchPreview {
    const out: SketchPreview = { curves: [], points: [], guides: this.cur?.snap?.guides ?? [], snap: snapPreview(this.cur?.snap) };
    const P = this.corners();
    if (P) {
      for (let i = 0; i < 4; i++) out.curves.push({ c: line2(P[i], P[(i + 1) % 4]) });
      if (this.centered) {
        out.curves.push({ c: line2(P[0], P[2]), construction: true });
        out.points.push({ p: this.a!.p, kind: 'center' });
      }
    }
    return out;
  }

  hud(): HudField[] | null {
    const P = this.corners();
    if (!P) return null;
    return [
      { key: 'w', label: 'Width', value: this.fmtLen(Math.abs(P[2][0] - P[0][0])), locked: this.lockW !== null },
      { key: 'h', label: 'Height', value: this.fmtLen(Math.abs(P[2][1] - P[0][1])), locked: this.lockH !== null },
    ];
  }

  applyHud(v: Record<string, string>, finish: boolean) {
    const w = this.parseLen(v.w),
      h = this.parseLen(v.h);
    if (w !== null && w > 0) this.lockW = w;
    if (h !== null && h > 0) this.lockH = h;
    if (finish && this.a && this.cur) this.create();
  }

  hint() {
    if (this.centered) return this.a ? 'Click to place a corner · type width and height' : 'Click to place the center';
    return this.a ? 'Click to place the opposite corner · type width and height' : 'Click to place the first corner';
  }
}

// ---------- circles ----------

export class CircleTool extends SketchTool {
  readonly id = 'circle' as const;
  private c: { p: V2; snap: Snap | null } | null = null;
  private cur: { p: V2; snap: Snap | null } | null = null;
  private lockD: number | null = null;

  move(e: SkPtr) {
    const s = this.snap(e);
    this.cur = { p: s.p, snap: s };
  }
  private radius() {
    if (!this.c || !this.cur) return 0;
    return this.lockD !== null ? this.lockD / 2 : dist2(this.c.p, this.cur.p);
  }
  down(e: SkPtr) {
    if (e.button !== 0) return;
    this.move(e);
    if (!this.c) {
      this.c = { p: this.cur!.p, snap: this.cur!.snap };
      return;
    }
    this.create();
  }
  private create() {
    const r = this.radius();
    if (r < 1e-6) return;
    const c = this.c!,
      rim = this.cur!;
    const lockD = this.lockD;
    this.host.commit('Circle', (sk) => {
      const ci = addCircle(sk, c.p, r);
      const inferred: (CandidateConstraint | null)[] = [snapConstraint(c.snap, ci.c)];
      if (lockD === null && rim.snap?.id && (rim.snap.kind === 'point' || rim.snap.kind === 'center')) inferred.push({ type: 'pointOnCurve', refs: [rim.snap.id, ci.id] });
      this.constrain(sk, [], inferred);
      if (lockD !== null) addDimension(sk, 'diameter', [ci.id], { value: lockD });
    });
    this.c = null;
    this.lockD = null;
  }
  cancel() {
    if (this.c) {
      this.c = null;
      this.lockD = null;
      return true;
    }
    return false;
  }
  preview(): SketchPreview {
    const out: SketchPreview = { curves: [], points: [], guides: this.cur?.snap?.guides ?? [], snap: snapPreview(this.cur?.snap) };
    if (this.c) {
      const r = this.radius();
      if (r > 0) out.curves.push({ c: circle2(this.c.p, r) });
      out.points.push({ p: this.c.p, kind: 'center' });
    }
    return out;
  }
  hud(): HudField[] | null {
    if (!this.c) return null;
    return [{ key: 'd', label: 'Diameter', value: this.fmtLen(this.radius() * 2), locked: this.lockD !== null }];
  }
  applyHud(v: Record<string, string>, finish: boolean) {
    const d = this.parseLen(v.d);
    if (d !== null && d > 0) this.lockD = d;
    if (finish && this.c) this.create();
  }
  hint() {
    return this.c ? 'Click to set the size · type a diameter' : 'Click to place the center';
  }
}

export class Circle3Tool extends SketchTool {
  readonly id = 'circle3' as const;
  private pts: { p: V2; snap: Snap | null }[] = [];
  private cur: { p: V2; snap: Snap | null } | null = null;
  move(e: SkPtr) {
    const s = this.snap(e);
    this.cur = { p: s.p, snap: s };
  }
  down(e: SkPtr) {
    if (e.button !== 0) return;
    this.move(e);
    this.pts.push(this.cur!);
    if (this.pts.length === 3) {
      const cc = circumcircle(this.pts[0].p, this.pts[1].p, this.pts[2].p);
      const pts = this.pts;
      this.pts = [];
      if (!cc) {
        this.host.toast('The three points are collinear', 'warn');
        return;
      }
      this.host.commit('Circle', (sk) => {
        const ci = addCircle(sk, cc.c, cc.r);
        const inferred = pts.map((q) => (q.snap?.id && (q.snap.kind === 'point' || q.snap.kind === 'center') ? ({ type: 'pointOnCurve', refs: [q.snap.id, ci.id] } as CandidateConstraint) : null));
        this.constrain(sk, [], inferred);
      });
    }
  }
  cancel() {
    if (this.pts.length) {
      this.pts = [];
      return true;
    }
    return false;
  }
  preview(): SketchPreview {
    const out: SketchPreview = { curves: [], points: this.pts.map((q) => ({ p: q.p })), guides: [], snap: snapPreview(this.cur?.snap) };
    if (this.cur && this.pts.length === 2) {
      const cc = circumcircle(this.pts[0].p, this.pts[1].p, this.cur.p);
      if (cc) out.curves.push({ c: circle2(cc.c, cc.r) });
    } else if (this.cur && this.pts.length === 1) out.curves.push({ c: line2(this.pts[0].p, this.cur.p), construction: true });
    return out;
  }
  hint() {
    return ['Click the first point on the circle', 'Click the second point', 'Click the third point'][this.pts.length] ?? '';
  }
}

// ---------- arcs ----------

export class ArcTool extends SketchTool {
  readonly id = 'arc' as const;
  private c: { p: V2; snap: Snap | null } | null = null;
  private s: { p: V2; snap: Snap | null } | null = null;
  private cur: { p: V2; snap: Snap | null } | null = null;
  private sweep = 0;
  private lastAng: number | null = null;
  private lockR: number | null = null;
  private lockSweep: number | null = null;

  move(e: SkPtr) {
    const sn = this.snap(e);
    this.cur = { p: sn.p, snap: sn };
    if (this.c && this.s) {
      const a = Math.atan2(sn.p[1] - this.c.p[1], sn.p[0] - this.c.p[0]);
      if (this.lastAng !== null) this.sweep += wrapPi(a - this.lastAng);
      this.lastAng = a;
    }
  }
  private geom(): { c: V2; r: number; a0: number; sweep: number } | null {
    if (!this.c || !this.s) return null;
    const r = this.lockR ?? dist2(this.c.p, this.s.p);
    const a0 = Math.atan2(this.s.p[1] - this.c.p[1], this.s.p[0] - this.c.p[0]);
    let sw = this.sweep;
    if (this.lockSweep !== null) sw = Math.sign(sw || 1) * this.lockSweep;
    sw = Math.max(-2 * Math.PI + 1e-3, Math.min(2 * Math.PI - 1e-3, sw));
    return { c: this.c.p, r, a0, sweep: sw };
  }
  down(e: SkPtr) {
    if (e.button !== 0) return;
    this.move(e);
    if (!this.c) {
      this.c = { ...this.cur! };
      return;
    }
    if (!this.s) {
      if (dist2(this.c.p, this.cur!.p) < 1e-6) return;
      this.s = { ...this.cur! };
      this.sweep = 0;
      this.lastAng = Math.atan2(this.s.p[1] - this.c.p[1], this.s.p[0] - this.c.p[0]);
      return;
    }
    this.create();
  }
  private create() {
    const g = this.geom();
    if (!g || Math.abs(g.sweep) < 1e-4) return;
    const start: V2 = [g.c[0] + g.r * Math.cos(g.a0), g.c[1] + g.r * Math.sin(g.a0)];
    const end: V2 = [g.c[0] + g.r * Math.cos(g.a0 + g.sweep), g.c[1] + g.r * Math.sin(g.a0 + g.sweep)];
    const ccw = g.sweep > 0;
    const cs = this.c!,
      ss = this.s!,
      es = this.cur!;
    const lockR = this.lockR;
    this.host.commit('Arc', (sk) => {
      const a = ccw ? addArc(sk, g.c, start, end) : addArc(sk, g.c, end, start);
      const pS = ccw ? a.p1 : a.p2,
        pE = ccw ? a.p2 : a.p1;
      this.constrain(sk, [], [snapConstraint(cs.snap, a.c), lockR === null ? snapConstraint(ss.snap, pS) : null, snapConstraint(es.snap, pE)]);
      if (lockR !== null) addDimension(sk, 'radius', [a.id], { value: lockR });
    });
    this.c = this.s = null;
    this.lockR = this.lockSweep = null;
  }
  cancel() {
    if (this.c) {
      this.c = this.s = null;
      this.lockR = this.lockSweep = null;
      return true;
    }
    return false;
  }
  preview(): SketchPreview {
    const out: SketchPreview = { curves: [], points: [], guides: this.cur?.snap?.guides ?? [], snap: snapPreview(this.cur?.snap) };
    if (this.c) out.points.push({ p: this.c.p, kind: 'center' });
    if (this.c && !this.s && this.cur) out.curves.push({ c: line2(this.c.p, this.cur.p), construction: true });
    const g = this.geom();
    if (g && Math.abs(g.sweep) > 1e-4) out.curves.push({ c: arc2(g.c, g.r, g.sweep > 0 ? g.a0 : g.a0 + g.sweep, Math.abs(g.sweep)) });
    return out;
  }
  hud(): HudField[] | null {
    const g = this.geom();
    if (!this.c) return null;
    if (!g) return [{ key: 'r', label: 'Radius', value: this.cur ? this.fmtLen(dist2(this.c.p, this.cur.p)) : '', locked: false }];
    return [
      { key: 'r', label: 'Radius', value: this.fmtLen(g.r), locked: this.lockR !== null },
      { key: 'a', label: 'Sweep', value: this.fmtAng(Math.abs(g.sweep)), locked: this.lockSweep !== null },
    ];
  }
  applyHud(v: Record<string, string>, finish: boolean) {
    const r = this.parseLen(v.r),
      a = this.parseAng(v.a);
    if (r !== null && r > 0) this.lockR = r;
    if (a !== null) this.lockSweep = Math.abs(a);
    if (this.c && !this.s && this.lockR !== null && this.cur) {
      const d = norm2(sub2(this.cur.p, this.c.p));
      this.s = { p: add2(this.c.p, scale2(d[0] || d[1] ? d : [1, 0], this.lockR)), snap: null };
      this.sweep = 0;
      this.lastAng = Math.atan2(this.s.p[1] - this.c.p[1], this.s.p[0] - this.c.p[0]);
    }
    if (finish && this.s && (this.lockSweep !== null || Math.abs(this.sweep) > 1e-4)) this.create();
  }
  hint() {
    if (!this.c) return 'Click to place the arc center';
    if (!this.s) return 'Click to place the start point · type a radius';
    return 'Click to place the end point · type the sweep angle';
  }
}

export class Arc3Tool extends SketchTool {
  readonly id = 'arc3' as const;
  private pts: { p: V2; snap: Snap | null }[] = [];
  private cur: { p: V2; snap: Snap | null } | null = null;
  move(e: SkPtr) {
    const s = this.snap(e);
    this.cur = { p: s.p, snap: s };
  }
  private geom(m: V2): { c: V2; r: number; a0: number; sweep: number; ccw: boolean } | null {
    const [S, E] = [this.pts[0].p, this.pts[1].p];
    const cc = circumcircle(S, m, E);
    if (!cc) return null;
    const aS = Math.atan2(S[1] - cc.c[1], S[0] - cc.c[0]);
    const aE = Math.atan2(E[1] - cc.c[1], E[0] - cc.c[0]);
    const aM = Math.atan2(m[1] - cc.c[1], m[0] - cc.c[0]);
    const swE = wrap2Pi(aE - aS),
      swM = wrap2Pi(aM - aS);
    const ccw = swM < swE;
    return ccw ? { c: cc.c, r: cc.r, a0: aS, sweep: swE, ccw } : { c: cc.c, r: cc.r, a0: aE, sweep: 2 * Math.PI - swE, ccw };
  }
  down(e: SkPtr) {
    if (e.button !== 0) return;
    this.move(e);
    if (this.pts.length < 2) {
      if (this.pts.length === 1 && dist2(this.pts[0].p, this.cur!.p) < 1e-6) return;
      this.pts.push({ ...this.cur! });
      return;
    }
    const g = this.geom(this.cur!.p);
    const [S, E] = this.pts;
    this.pts = [];
    if (!g) {
      this.host.toast('The points are collinear', 'warn');
      return;
    }
    this.host.commit('Arc', (sk) => {
      const a = g.ccw ? addArc(sk, g.c, S.p, E.p) : addArc(sk, g.c, E.p, S.p);
      const pS = g.ccw ? a.p1 : a.p2,
        pE = g.ccw ? a.p2 : a.p1;
      this.constrain(sk, [], [snapConstraint(S.snap, pS), snapConstraint(E.snap, pE)]);
    });
  }
  cancel() {
    if (this.pts.length) {
      this.pts = [];
      return true;
    }
    return false;
  }
  preview(): SketchPreview {
    const out: SketchPreview = { curves: [], points: this.pts.map((q) => ({ p: q.p })), guides: [], snap: snapPreview(this.cur?.snap) };
    if (this.cur && this.pts.length === 1) out.curves.push({ c: line2(this.pts[0].p, this.cur.p), construction: true });
    if (this.cur && this.pts.length === 2) {
      const g = this.geom(this.cur.p);
      if (g) out.curves.push({ c: arc2(g.c, g.r, g.a0, g.sweep) });
    }
    return out;
  }
  hint() {
    return ['Click the start point', 'Click the end point', 'Click a point on the arc'][this.pts.length] ?? '';
  }
}

// ---------- polygon ----------

export class PolygonTool extends SketchTool {
  readonly id = 'polygon' as const;
  private c: { p: V2; snap: Snap | null } | null = null;
  private cur: { p: V2; snap: Snap | null } | null = null;
  private sides = 6;
  private lockR: number | null = null;

  move(e: SkPtr) {
    const s = this.snap(e);
    this.cur = { p: s.p, snap: s };
  }
  private verts(): V2[] | null {
    if (!this.c || !this.cur) return null;
    const d = sub2(this.cur.p, this.c.p);
    const r = this.lockR ?? Math.hypot(d[0], d[1]);
    if (r < 1e-6) return null;
    const a0 = Math.atan2(d[1], d[0]);
    const out: V2[] = [];
    for (let k = 0; k < this.sides; k++) out.push(add2(this.c.p, [r * Math.cos(a0 + (2 * Math.PI * k) / this.sides), r * Math.sin(a0 + (2 * Math.PI * k) / this.sides)]));
    return out;
  }
  down(e: SkPtr) {
    if (e.button !== 0) return;
    this.move(e);
    if (!this.c) {
      this.c = { ...this.cur! };
      return;
    }
    this.create();
  }
  private create() {
    const V = this.verts();
    if (!V) return;
    const c = this.c!;
    const r = dist2(c.p, V[0]);
    const n = this.sides;
    const lockR = this.lockR;
    this.host.commit('Polygon', (sk) => {
      const circ = addCircle(sk, c.p, r, true);
      const L = V.map((p, i) => addLine(sk, p, V[(i + 1) % n]));
      const structural: CandidateConstraint[] = [];
      for (let i = 0; i < n; i++) structural.push({ type: 'coincident', refs: [L[i].p2, L[(i + 1) % n].p1] });
      for (let i = 1; i < n; i++) structural.push({ type: 'equal', refs: [L[0].id, L[i].id] });
      for (let i = 0; i < n; i++) structural.push({ type: 'pointOnCurve', refs: [L[i].p1, circ.id] });
      this.constrain(sk, structural, [snapConstraint(c.snap, circ.c)]);
      if (lockR !== null) addDimension(sk, 'diameter', [circ.id], { value: lockR * 2 });
    });
    this.c = null;
    this.lockR = null;
  }
  cancel() {
    if (this.c) {
      this.c = null;
      this.lockR = null;
      return true;
    }
    return false;
  }
  key(e: KeyboardEvent) {
    if (e.key === '+' || e.key === '=' || e.key === ']') {
      this.sides = Math.min(64, this.sides + 1);
      return true;
    }
    if (e.key === '-' || e.key === '[') {
      this.sides = Math.max(3, this.sides - 1);
      return true;
    }
    return false;
  }
  preview(): SketchPreview {
    const out: SketchPreview = { curves: [], points: [], guides: this.cur?.snap?.guides ?? [], snap: snapPreview(this.cur?.snap) };
    const V = this.verts();
    if (this.c) out.points.push({ p: this.c.p, kind: 'center' });
    if (V) {
      for (let i = 0; i < V.length; i++) out.curves.push({ c: line2(V[i], V[(i + 1) % V.length]) });
      out.curves.push({ c: circle2(this.c!.p, dist2(this.c!.p, V[0])), construction: true });
    }
    return out;
  }
  hud(): HudField[] | null {
    if (!this.c) return [{ key: 'n', label: 'Sides', value: String(this.sides), locked: false }];
    const V = this.verts();
    return [
      { key: 'n', label: 'Sides', value: String(this.sides), locked: false },
      { key: 'r', label: 'Radius', value: V ? this.fmtLen(dist2(this.c.p, V[0])) : '', locked: this.lockR !== null },
    ];
  }
  applyHud(v: Record<string, string>, finish: boolean) {
    const n = this.parseCount(v.n);
    if (n !== null && n >= 3 && n <= 64) this.sides = n;
    const r = this.parseLen(v.r);
    if (r !== null && r > 0) this.lockR = r;
    if (finish && this.c) this.create();
  }
  hint() {
    return this.c ? `Click to place a vertex (${this.sides} sides, +/- to change) · type a radius` : 'Click to place the polygon center';
  }
}

// ---------- slot ----------

export class SlotTool extends SketchTool {
  readonly id = 'slot' as const;
  private c1: { p: V2; snap: Snap | null } | null = null;
  private c2: { p: V2; snap: Snap | null } | null = null;
  private cur: { p: V2; snap: Snap | null } | null = null;
  private lockW: number | null = null;

  move(e: SkPtr) {
    let s = this.snap(e);
    if (this.c1 && !this.c2 && (s.kind === 'free' || s.kind === 'grid')) {
      const h = inferHV(this.c1.p, s.p);
      if (h.type) s = { ...s, p: h.p, guides: [[this.c1.p, h.p]] };
    }
    this.cur = { p: s.p, snap: s };
  }
  private width(): number {
    if (this.lockW !== null) return this.lockW;
    if (!this.c1 || !this.c2 || !this.cur) return 0;
    const d = norm2(sub2(this.c2.p, this.c1.p));
    const n: V2 = [-d[1], d[0]];
    const off = Math.abs((this.cur.p[0] - this.c1.p[0]) * n[0] + (this.cur.p[1] - this.c1.p[1]) * n[1]);
    return off * 2;
  }
  down(e: SkPtr) {
    if (e.button !== 0) return;
    this.move(e);
    if (!this.c1) {
      this.c1 = { ...this.cur! };
      return;
    }
    if (!this.c2) {
      if (dist2(this.c1.p, this.cur!.p) < 1e-6) return;
      this.c2 = { ...this.cur! };
      return;
    }
    this.create();
  }
  private geometry(w: number) {
    const A = this.c1!.p,
      B = this.c2!.p;
    const th = Math.atan2(B[1] - A[1], B[0] - A[0]);
    const r = w / 2;
    const pt = (c: V2, a: number): V2 => [c[0] + r * Math.cos(a), c[1] + r * Math.sin(a)];
    return {
      A,
      B,
      r,
      th,
      // arc at B: from th-90 to th+90 (CCW); arc at A: from th+90 to th+270
      b1: pt(B, th - Math.PI / 2),
      b2: pt(B, th + Math.PI / 2),
      a1: pt(A, th + Math.PI / 2),
      a2: pt(A, th + (3 * Math.PI) / 2),
    };
  }
  private create() {
    const w = this.width();
    if (w < 1e-6) return;
    const g = this.geometry(w);
    const c1 = this.c1!,
      c2 = this.c2!;
    const lockW = this.lockW;
    this.host.commit('Slot', (sk) => {
      const cl = addLine(sk, g.A, g.B, true);
      const arcB = addArc(sk, g.B, g.b1, g.b2);
      const arcA = addArc(sk, g.A, g.a1, g.a2);
      const top = addLine(sk, g.b2, g.a1);
      const bot = addLine(sk, g.a2, g.b1);
      const structural: CandidateConstraint[] = [
        { type: 'coincident', refs: [arcA.c, cl.p1] },
        { type: 'coincident', refs: [arcB.c, cl.p2] },
        { type: 'coincident', refs: [top.p1, arcB.p2] },
        { type: 'coincident', refs: [top.p2, arcA.p1] },
        { type: 'coincident', refs: [bot.p1, arcA.p2] },
        { type: 'coincident', refs: [bot.p2, arcB.p1] },
      ];
      for (const s0 of structural) addConstraint(sk, s0.type, s0.refs);
      addConstraint(sk, 'tangent', [top.id, arcA.id], { sign: tangentSign(sk, top.id, arcA.id) });
      addConstraint(sk, 'tangent', [top.id, arcB.id], { sign: tangentSign(sk, top.id, arcB.id) });
      addConstraint(sk, 'tangent', [bot.id, arcA.id], { sign: tangentSign(sk, bot.id, arcA.id) });
      addConstraint(sk, 'tangent', [bot.id, arcB.id], { sign: tangentSign(sk, bot.id, arcB.id) });
      addConstraint(sk, 'equal', [arcA.id, arcB.id]);
      const inferred: (CandidateConstraint | null)[] = [snapConstraint(c1.snap, cl.p1), snapConstraint(c2.snap, cl.p2)];
      if (Math.abs(Math.sin(g.th)) < 1e-9) inferred.push({ type: 'horizontal', refs: [cl.id] });
      else if (Math.abs(Math.cos(g.th)) < 1e-9) inferred.push({ type: 'vertical', refs: [cl.id] });
      this.constrain(sk, [], inferred);
      if (lockW !== null) addDimension(sk, 'diameter', [arcA.id], { value: lockW });
    });
    this.c1 = this.c2 = null;
    this.lockW = null;
  }
  cancel() {
    if (this.c1) {
      this.c1 = this.c2 = null;
      this.lockW = null;
      return true;
    }
    return false;
  }
  preview(): SketchPreview {
    const out: SketchPreview = { curves: [], points: [], guides: this.cur?.snap?.guides ?? [], snap: snapPreview(this.cur?.snap) };
    if (this.c1) out.points.push({ p: this.c1.p, kind: 'center' });
    if (this.c1 && !this.c2 && this.cur) out.curves.push({ c: line2(this.c1.p, this.cur.p), construction: true });
    if (this.c1 && this.c2) {
      out.points.push({ p: this.c2.p, kind: 'center' });
      const w = this.width();
      if (w > 1e-6) {
        const g = this.geometry(w);
        out.curves.push(
          { c: arc2(g.B, g.r, g.th - Math.PI / 2, Math.PI) },
          { c: arc2(g.A, g.r, g.th + Math.PI / 2, Math.PI) },
          { c: line2(g.b2, g.a1) },
          { c: line2(g.a2, g.b1) },
          { c: line2(g.A, g.B), construction: true },
        );
      }
    }
    return out;
  }
  hud(): HudField[] | null {
    if (!this.c1 || !this.c2) return null;
    return [{ key: 'w', label: 'Width', value: this.fmtLen(this.width()), locked: this.lockW !== null }];
  }
  applyHud(v: Record<string, string>, finish: boolean) {
    const w = this.parseLen(v.w);
    if (w !== null && w > 0) this.lockW = w;
    if (finish && this.c1 && this.c2) this.create();
  }
  hint() {
    if (!this.c1) return 'Click to place the first slot center';
    if (!this.c2) return 'Click to place the second slot center';
    return 'Click to set the slot width · type a width';
  }
}

// ---------- spline ----------

export class SplineTool extends SketchTool {
  readonly id = 'spline' as const;
  private pts: { p: V2; snap: Snap | null }[] = [];
  private cur: { p: V2; snap: Snap | null } | null = null;
  move(e: SkPtr) {
    const s = this.snap(e);
    this.cur = { p: s.p, snap: s };
  }
  down(e: SkPtr) {
    if (e.button !== 0) return;
    this.move(e);
    const last = this.pts[this.pts.length - 1];
    if (last && dist2(last.p, this.cur!.p) < 1e-6) return;
    this.pts.push({ ...this.cur! });
  }
  private finish() {
    const pts = this.pts;
    this.pts = [];
    if (pts.length < 2) return;
    this.host.commit('Spline', (sk) => {
      const s = addSpline(sk, pts.map((q) => q.p));
      this.constrain(sk, [], pts.map((q, i) => snapConstraint(q.snap, s.pts[i])));
    });
  }
  dblclick() {
    this.finish();
  }
  key(e: KeyboardEvent) {
    if (e.key === 'Enter') {
      this.finish();
      return true;
    }
    return false;
  }
  cancel() {
    if (this.pts.length) {
      if (this.pts.length >= 2) this.finish();
      else this.pts = [];
      return true;
    }
    return false;
  }
  context() {
    if (this.pts.length >= 2) {
      this.finish();
      return true;
    }
    return this.cancel();
  }
  preview(): SketchPreview {
    const out: SketchPreview = { curves: [], points: this.pts.map((q) => ({ p: q.p })), guides: this.cur?.snap?.guides ?? [], snap: snapPreview(this.cur?.snap) };
    const all = this.cur ? [...this.pts.map((q) => q.p), this.cur.p] : this.pts.map((q) => q.p);
    if (all.length >= 2) out.curves.push({ c: { kind: 'spline', id: '#', s: interpolateSpline(all) } });
    return out;
  }
  hint() {
    return this.pts.length ? 'Click to add fit points · double-click or Enter to finish' : 'Click to place the first fit point';
  }
}

// ---------- point ----------

export class PointTool extends SketchTool {
  readonly id = 'point' as const;
  private cur: { p: V2; snap: Snap | null } | null = null;
  move(e: SkPtr) {
    const s = this.snap(e);
    this.cur = { p: s.p, snap: s };
  }
  down(e: SkPtr) {
    if (e.button !== 0) return;
    this.move(e);
    const c = this.cur!;
    this.host.commit('Point', (sk) => {
      const p = addPoint(sk, c.p);
      this.constrain(sk, [], [snapConstraint(c.snap, p)]);
    });
  }
  preview(): SketchPreview {
    return { curves: [], points: this.cur ? [{ p: this.cur.p }] : [], guides: this.cur?.snap?.guides ?? [], snap: snapPreview(this.cur?.snap) };
  }
  hint() {
    return 'Click to place points';
  }
}

export { circumcircle };
