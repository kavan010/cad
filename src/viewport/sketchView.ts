import {
  BufferAttribute,
  BufferGeometry,
  Color,
  DoubleSide,
  Float32BufferAttribute,
  Group,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  Points,
  ShaderMaterial,
  Vector3,
} from 'three';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { LineSegments2 } from 'three/addons/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js';
import type { Frame, V2 } from '../core/math';
import { dimensionGeometry } from '../sketch/dimgeom';
import { curveFromEntity, sampleCurve, type Curve2 } from '../sketch/geom';
import type { Region } from '../sketch/regions';
import type { EntityStatus } from '../sketch/solver';
import { isDimension, REFERENCE_IDS, type SketchData } from '../sketch/types';
import { makeLinePickMaterial, makeUniformPickMaterial, encodeId, type GpuPicker } from './picking';

export interface SketchColors {
  free: number;
  full: number;
  conflict: number;
  construction: number;
  reference: number;
  select: number;
  hover: number;
  passive: number;
  profile: number;
  profileHover: number;
  profileSelect: number;
  dim: number;
  preview: number;
  guide: number;
  snap: number;
  danger: number;
  axisX: number;
  axisY: number;
}

export const SKETCH_COLORS: Record<'dark' | 'light', SketchColors> = {
  dark: {
    free: 0x5aa9ff,
    full: 0xe8ebef,
    conflict: 0xff5c5c,
    construction: 0xe8a33d,
    reference: 0xc084fc,
    select: 0xffa133,
    hover: 0xffd08a,
    passive: 0x9aa3ae,
    profile: 0x6aa7ff,
    profileHover: 0x6fb2ff,
    profileSelect: 0xffa133,
    dim: 0xd5dae1,
    preview: 0x5aa9ff,
    guide: 0x8f98a3,
    snap: 0xffe066,
    danger: 0xff5c5c,
    axisX: 0xd9534f,
    axisY: 0x4caf50,
  },
  light: {
    free: 0x1f6fd1,
    full: 0x15181c,
    conflict: 0xd62f2f,
    construction: 0xc27a12,
    reference: 0x8b45d6,
    select: 0xf08a00,
    hover: 0xf6b24d,
    passive: 0x5b636d,
    profile: 0x2f7fe6,
    profileHover: 0x2f7fe6,
    profileSelect: 0xf08a00,
    dim: 0x2a2f36,
    preview: 0x1f6fd1,
    guide: 0x7c858f,
    snap: 0xe0a100,
    danger: 0xd62f2f,
    axisX: 0xd23f3a,
    axisY: 0x2e9a41,
  },
};

export interface SketchPreview {
  curves: { c: Curve2; construction?: boolean }[];
  points: { p: V2; kind?: 'point' | 'center' }[];
  guides: [V2, V2][];
  snap?: { p: V2; kind: string } | null;
  segments?: { pts: V2[]; color: 'danger' | 'accent' }[];
}

export interface EditSketchInput {
  id: string;
  frame: Frame;
  data: SketchData;
  status: Record<string, EntityStatus>;
  failed: Set<string>;
  selection: Set<string>;
  hover: string | null;
  regions: Region[];
  showProfiles: boolean;
  showDimensions: boolean;
  preview: SketchPreview | null;
  wpp: number;
  viewExtent: number;
}

export interface PassiveSketchInput {
  id: string;
  frame: Frame;
  data: SketchData;
  regions: Region[];
  regionStyle: Map<number, 'hover' | 'select' | 'input'>;
  selected: boolean;
  hovered: boolean;
  showProfiles: boolean;
  pickable: boolean;
  /** Pick individual lines (axis inputs) instead of the whole sketch. */
  linePick?: boolean;
  /** Line highlighted as hover / feature input. */
  lineStyle?: Map<string, 'hover' | 'input'>;
  /** Draw standalone points (hole centres). */
  showPoints?: boolean;
}

const pointVert = /* glsl */ `
attribute vec3 color;
attribute float size;
attribute float shape;
varying vec3 vColor;
varying float vShape;
void main() {
  vColor = color;
  vShape = shape;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  gl_Position.z -= 0.0015 * gl_Position.w;
  gl_PointSize = size;
}`;
const pointFrag = /* glsl */ `
varying vec3 vColor;
varying float vShape;
uniform vec3 uBorder;
void main() {
  vec2 c = gl_PointCoord - 0.5;
  float d = vShape > 0.5 ? length(c) * 2.0 : max(abs(c.x), abs(c.y)) * 2.0;
  if (d > 1.0) discard;
  vec3 col = d > 0.62 ? uBorder : vColor;
  gl_FragColor = vec4(col, 1.0);
  #include <colorspace_fragment>
}`;

function frameMatrix(f: Frame): Matrix4 {
  const m = new Matrix4().makeBasis(new Vector3(...f.x), new Vector3(...f.y), new Vector3(...f.n));
  m.setPosition(new Vector3(...f.o));
  return m;
}

function lin(hex: number): [number, number, number] {
  const c = new Color(hex);
  return [c.r, c.g, c.b];
}

export class SketchLayer {
  readonly group = new Group();
  readonly pickGroup = new Group();
  private passiveGroup = new Group();
  private editGroup = new Group();
  private colors: SketchColors = SKETCH_COLORS.dark;
  private dark = true;
  private lineMats = new Set<LineMaterial>();
  private width = 1;
  private height = 1;
  private pointMat: ShaderMaterial;

  constructor(private picker: GpuPicker) {
    this.group.add(this.passiveGroup, this.editGroup);
    this.pointMat = new ShaderMaterial({
      vertexShader: pointVert,
      fragmentShader: pointFrag,
      uniforms: { uBorder: { value: new Color(0x15181c) } },
      depthTest: true,
    });
  }

  setTheme(dark: boolean) {
    this.dark = dark;
    this.colors = SKETCH_COLORS[dark ? 'dark' : 'light'];
    (this.pointMat.uniforms.uBorder.value as Color).set(dark ? 0x101214 : 0xffffff);
  }

  setResolution(w: number, h: number) {
    this.width = w;
    this.height = h;
    for (const m of this.lineMats) m.resolution.set(w, h);
  }

  private clear(which: 'passive' | 'edit') {
    const dispose = (g: Group) => {
      for (const c of [...g.children]) {
        g.remove(c);
        c.traverse((o) => {
          const m = o as Mesh;
          m.geometry?.dispose();
          const mat = m.material as { dispose?: () => void } | undefined;
          if (mat && mat !== this.pointMat) {
            if (mat instanceof LineMaterial) {
              this.lineMats.delete(mat);
              this.picker.lineMaterials.delete(mat);
            }
            mat.dispose?.();
          }
        });
      }
    };
    if (which === 'passive') {
      dispose(this.passiveGroup);
      dispose(this.pickGroup);
    } else dispose(this.editGroup);
  }

  private lines(segs: number[], colors: number[] | number, width: number, opts: { dashed?: boolean; dash?: number; depthTest?: boolean; offset?: number } = {}) {
    if (!segs.length) return null;
    const g = new LineSegmentsGeometry();
    g.setPositions(segs);
    const perVertex = Array.isArray(colors);
    if (perVertex) g.setColors(colors as number[]);
    const mat = new LineMaterial({
      color: perVertex ? 0xffffff : (colors as number),
      vertexColors: perVertex,
      linewidth: width,
      worldUnits: false,
      dashed: !!opts.dashed,
      dashSize: opts.dash ?? 1,
      gapSize: (opts.dash ?? 1) * 0.7,
      depthTest: opts.depthTest ?? true,
      transparent: true,
    });
    mat.polygonOffset = true;
    mat.polygonOffsetFactor = opts.offset ?? -3;
    mat.polygonOffsetUnits = (opts.offset ?? -3) * 2;
    mat.resolution.set(this.width, this.height);
    this.lineMats.add(mat);
    const l = new LineSegments2(g, mat);
    if (opts.dashed) l.computeLineDistances();
    return l;
  }

  private curveSegments(c: Curve2, tol: number, out: number[]) {
    const pts = sampleCurve(c, 0, 1, tol);
    for (let i = 0; i + 1 < pts.length; i++) out.push(pts[i][0], pts[i][1], 0, pts[i + 1][0], pts[i + 1][1], 0);
  }

  private regionMesh(r: Region, color: number, opacity: number, offset = -1) {
    const g = new BufferGeometry();
    const v = new Float32Array((r.triVerts.length / 2) * 3);
    for (let i = 0; i < r.triVerts.length / 2; i++) {
      v[i * 3] = r.triVerts[i * 2];
      v[i * 3 + 1] = r.triVerts[i * 2 + 1];
    }
    g.setAttribute('position', new BufferAttribute(v, 3));
    g.setIndex(r.triIndices);
    const m = new Mesh(
      g,
      new MeshBasicMaterial({ color, transparent: true, opacity, depthWrite: false, side: DoubleSide, polygonOffset: true, polygonOffsetFactor: offset, polygonOffsetUnits: offset * 2 }),
    );
    m.renderOrder = 3;
    return m;
  }

  /** Rebuild passive sketches (registers pick ids: call after registry reset). */
  syncPassive(passive: PassiveSketchInput[]) {
    this.clear('passive');
    const reg = this.picker.registry;
    const C = this.colors;
    for (const ps of passive) {
      const grp = new Group();
      grp.matrixAutoUpdate = false;
      grp.matrix.copy(frameMatrix(ps.frame));
      const pgrp = new Group();
      pgrp.matrixAutoUpdate = false;
      pgrp.matrix.copy(grp.matrix);
      const segs: number[] = [];
      const cons: number[] = [];
      for (const e of Object.values(ps.data.entities)) {
        if (e.type === 'point' || e.ref?.kind === 'axis') continue;
        const c = curveFromEntity(ps.data, e.id);
        if (!c) continue;
        this.curveSegments(c, 0.02, e.construction ? cons : segs);
      }
      const col = ps.selected ? C.select : ps.hovered ? C.hover : C.passive;
      const l1 = this.lines(segs, col, ps.selected || ps.hovered ? 2 : 1.4);
      if (l1) grp.add(l1);
      const l2 = this.lines(cons, C.construction, 1, { dashed: true, dash: 2 });
      if (l2) grp.add(l2);
      for (const [lid, st] of ps.lineStyle ?? []) {
        const c = curveFromEntity(ps.data, lid);
        if (!c) continue;
        const hs: number[] = [];
        this.curveSegments(c, 0.02, hs);
        const hl = this.lines(hs, st === 'hover' ? C.hover : C.select, 2.6);
        if (hl) {
          hl.renderOrder = 6;
          grp.add(hl);
        }
      }
      if (ps.showPoints) {
        const pv: number[] = [],
          pc: number[] = [],
          psz: number[] = [],
          psh: number[] = [];
        for (const e of Object.values(ps.data.entities)) {
          if (e.type !== 'point' || e.owner || e.ref || e.hidden || e.construction) continue;
          pv.push(e.x, e.y, 0);
          pc.push(...lin(ps.selected || ps.hovered ? C.select : C.passive));
          psz.push(7 * (window.devicePixelRatio || 1));
          psh.push(0);
        }
        if (pv.length) {
          const g = new BufferGeometry();
          g.setAttribute('position', new Float32BufferAttribute(pv, 3));
          g.setAttribute('color', new Float32BufferAttribute(pc, 3));
          g.setAttribute('size', new Float32BufferAttribute(psz, 1));
          g.setAttribute('shape', new Float32BufferAttribute(psh, 1));
          const pts = new Points(g, this.pointMat);
          pts.renderOrder = 7;
          grp.add(pts);
        }
      }
      if (ps.showProfiles) {
        for (const r of ps.regions) {
          const st = ps.regionStyle.get(r.index);
          const color = st === 'select' || st === 'input' ? C.profileSelect : st === 'hover' ? C.profileHover : C.profile;
          const opacity = st === 'select' || st === 'input' ? 0.42 : st === 'hover' ? 0.3 : 0.1;
          grp.add(this.regionMesh(r, color, opacity));
        }
      }
      if (ps.pickable) {
        for (const r of ps.regions) {
          const id = reg.add({ kind: 'profile', sketch: ps.id, region: r.index });
          const g = new BufferGeometry();
          const v = new Float32Array((r.triVerts.length / 2) * 3);
          for (let i = 0; i < r.triVerts.length / 2; i++) {
            v[i * 3] = r.triVerts[i * 2];
            v[i * 3 + 1] = r.triVerts[i * 2 + 1];
          }
          g.setAttribute('position', new BufferAttribute(v, 3));
          g.setIndex(r.triIndices);
          pgrp.add(new Mesh(g, makeUniformPickMaterial(id, -2)));
        }
        if (ps.linePick) {
          for (const e of Object.values(ps.data.entities)) {
            if (e.type !== 'line' || e.ref?.kind === 'axis') continue;
            const c = curveFromEntity(ps.data, e.id);
            if (!c) continue;
            const ls: number[] = [];
            this.curveSegments(c, 0.02, ls);
            const id = reg.add({ kind: 'sketch', sketch: ps.id, entity: e.id });
            const [r, g, b] = encodeId(id);
            const pg = new LineSegmentsGeometry();
            pg.setPositions(ls);
            pg.setColors(new Array(ls.length).fill(0).map((_, i) => [r, g, b][i % 3]));
            const pm = makeLinePickMaterial(10);
            this.picker.lineMaterials.add(pm);
            pm.polygonOffsetFactor = -4;
            pm.polygonOffsetUnits = -8;
            pgrp.add(new LineSegments2(pg, pm));
          }
        } else if (segs.length || cons.length) {
          const all = [...segs, ...cons];
          const id = reg.add({ kind: 'sketch', sketch: ps.id });
          const [r, g, b] = encodeId(id);
          const cols = new Array((all.length / 3) * 3).fill(0).map((_, i) => [r, g, b][i % 3]);
          const pg = new LineSegmentsGeometry();
          pg.setPositions(all);
          pg.setColors(cols);
          const pm = makeLinePickMaterial(8);
          this.picker.lineMaterials.add(pm);
          pm.polygonOffsetFactor = -4;
          pm.polygonOffsetUnits = -8;
          pgrp.add(new LineSegments2(pg, pm));
        }
      }
      this.passiveGroup.add(grp);
      this.pickGroup.add(pgrp);
    }
  }

  /** Rebuild the sketch being edited (no pick ids; picking is analytic). */
  syncEdit(edit: EditSketchInput | null) {
    this.clear('edit');
    if (edit) this.buildEdit(edit);
  }

  private buildEdit(es: EditSketchInput) {
    const C = this.colors;
    const grp = new Group();
    grp.matrixAutoUpdate = false;
    grp.matrix.copy(frameMatrix(es.frame));
    const d = es.data;
    const tol = Math.max(es.wpp * 0.4, 1e-4);
    const colorOf = (id: string, base: number) => {
      if (es.selection.has(id)) return C.select;
      if (es.hover === id) return C.hover;
      return base;
    };
    const statusColor = (id: string) => {
      const e = d.entities[id];
      if (e?.ref || (e?.type === 'point' && e.owner && d.entities[e.owner]?.ref)) return C.reference;
      const st = es.status[id];
      if (st === 'conflict') return C.conflict;
      if (st === 'full') return C.full;
      return C.free;
    };
    // reference axes
    const L = es.viewExtent;
    const ax = this.lines([-L, 0, 0, L, 0, 0], C.axisX, 1, { dashed: true, dash: es.wpp * 10, offset: -1 });
    const ay = this.lines([0, -L, 0, 0, L, 0], C.axisY, 1, { dashed: true, dash: es.wpp * 10, offset: -1 });
    for (const a of [ax, ay]) if (a) {
      (a.material as LineMaterial).opacity = 0.75;
      grp.add(a);
    }
    // profiles
    if (es.showProfiles) for (const r of es.regions) grp.add(this.regionMesh(r, C.profile, 0.12, -1));
    // curves
    const segs: number[] = [],
      cols: number[] = [];
    const csegs: number[] = [],
      ccols: number[] = [];
    const wide: number[] = [],
      wcols: number[] = [];
    for (const e of Object.values(d.entities)) {
      if (e.type === 'point' || REFERENCE_IDS.has(e.id)) continue;
      const c = curveFromEntity(d, e.id);
      if (!c) continue;
      const col = lin(colorOf(e.id, e.construction && !e.ref ? C.construction : statusColor(e.id)));
      const emph = es.selection.has(e.id) || es.hover === e.id;
      const tgtS = emph ? wide : e.construction && !e.ref ? csegs : segs;
      const tgtC = emph ? wcols : e.construction && !e.ref ? ccols : cols;
      const before = tgtS.length;
      this.curveSegments(c, tol, tgtS);
      for (let i = before; i < tgtS.length; i += 3) tgtC.push(col[0], col[1], col[2]);
    }
    const l1 = this.lines(segs, cols, 2);
    if (l1) grp.add(l1);
    const l2 = this.lines(csegs, ccols, 1.6, { dashed: true, dash: es.wpp * 7 });
    if (l2) grp.add(l2);
    const l3 = this.lines(wide, wcols, 3.2, { offset: -4 });
    if (l3) grp.add(l3);
    // points
    const pv: number[] = [],
      pc: number[] = [],
      psz: number[] = [],
      psh: number[] = [];
    const drawn = new Set<string>();
    for (const e of Object.values(d.entities)) {
      if (e.type !== 'point' || e.hidden) continue;
      const owner = e.owner ? d.entities[e.owner] : undefined;
      const isCenter = owner && (owner.type === 'circle' || owner.type === 'arc') && owner.c === e.id;
      const key = `${e.x.toFixed(6)},${e.y.toFixed(6)}`;
      const emph = es.selection.has(e.id) || es.hover === e.id;
      if (drawn.has(key) && !emph) continue;
      drawn.add(key);
      const base = e.id === 'o' ? C.full : statusColor(e.id);
      const col = lin(colorOf(e.id, e.construction ? C.construction : base));
      pv.push(e.x, e.y, 0);
      pc.push(...col);
      psz.push(emph ? 10 : isCenter ? 7 : e.id === 'o' ? 8 : 7);
      psh.push(isCenter ? 1 : 0);
    }
    // preview
    const pr = es.preview;
    if (pr) {
      const ps: number[] = [],
        pcs: number[] = [];
      for (const pc0 of pr.curves) this.curveSegments(pc0.c, tol, pc0.construction ? pcs : ps);
      const pl = this.lines(ps, C.preview, 2, { offset: -4 });
      if (pl) grp.add(pl);
      const pl2 = this.lines(pcs, C.construction, 1.6, { dashed: true, dash: es.wpp * 7, offset: -4 });
      if (pl2) grp.add(pl2);
      const gs: number[] = [];
      for (const [a, b] of pr.guides) gs.push(a[0], a[1], 0, b[0], b[1], 0);
      const gl = this.lines(gs, C.guide, 1, { dashed: true, dash: es.wpp * 4, offset: -4 });
      if (gl) grp.add(gl);
      for (const sg of pr.segments ?? []) {
        const s: number[] = [];
        for (let i = 0; i + 1 < sg.pts.length; i++) s.push(sg.pts[i][0], sg.pts[i][1], 0, sg.pts[i + 1][0], sg.pts[i + 1][1], 0);
        const l = this.lines(s, sg.color === 'danger' ? C.danger : C.select, 3.4, { offset: -5 });
        if (l) grp.add(l);
      }
      for (const p of pr.points) {
        pv.push(p.p[0], p.p[1], 0);
        pc.push(...lin(C.preview));
        psz.push(7);
        psh.push(p.kind === 'center' ? 1 : 0);
      }
      if (pr.snap) {
        pv.push(pr.snap.p[0], pr.snap.p[1], 0);
        pc.push(...lin(C.snap));
        psz.push(11);
        psh.push(pr.snap.kind === 'curve' ? 1 : 0);
      }
    }
    if (pv.length) {
      const g = new BufferGeometry();
      g.setAttribute('position', new Float32BufferAttribute(pv, 3));
      g.setAttribute('color', new Float32BufferAttribute(pc, 3));
      g.setAttribute('size', new Float32BufferAttribute(psz.map((s) => s * (window.devicePixelRatio || 1)), 1));
      g.setAttribute('shape', new Float32BufferAttribute(psh, 1));
      const pts = new Points(g, this.pointMat);
      pts.renderOrder = 7;
      grp.add(pts);
    }
    // dimensions
    if (es.showDimensions) {
      const ds: number[] = [],
        dc: number[] = [];
      const tris: number[] = [],
        tcol: number[] = [];
      for (const c of Object.values(d.constraints)) {
        if (!isDimension(c)) continue;
        const g = dimensionGeometry(d, c, es.wpp);
        if (!g) continue;
        const col = lin(es.selection.has(c.id) ? C.select : es.hover === c.id ? C.hover : es.failed.has(c.id) ? C.conflict : C.dim);
        const push = (a: V2, b: V2) => {
          ds.push(a[0], a[1], 0, b[0], b[1], 0);
          dc.push(...col, ...col);
        };
        for (const [a, b] of g.lines) push(a, b);
        if (g.arc) {
          const n = Math.max(8, Math.ceil(Math.abs(g.arc.sweep) / 0.08));
          let prev: V2 = [g.arc.c[0] + g.arc.r * Math.cos(g.arc.a0), g.arc.c[1] + g.arc.r * Math.sin(g.arc.a0)];
          for (let i = 1; i <= n; i++) {
            const a = g.arc.a0 + (g.arc.sweep * i) / n;
            const q: V2 = [g.arc.c[0] + g.arc.r * Math.cos(a), g.arc.c[1] + g.arc.r * Math.sin(a)];
            push(prev, q);
            prev = q;
          }
        }
        const al = 9 * es.wpp,
          aw = 3 * es.wpp;
        for (const ar of g.arrows) {
          const len = Math.hypot(ar.dir[0], ar.dir[1]) || 1;
          const ux = ar.dir[0] / len,
            uy = ar.dir[1] / len;
          const bx = ar.tip[0] - ux * al,
            by = ar.tip[1] - uy * al;
          tris.push(ar.tip[0], ar.tip[1], 0, bx - uy * aw, by + ux * aw, 0, bx + uy * aw, by - ux * aw, 0);
          tcol.push(...col, ...col, ...col);
        }
      }
      // dimension lines are lighter weight than geometry
      const dl = this.lines(ds, dc.map((v) => v), 1.1, { offset: -4 });
      if (dl) grp.add(dl);
      if (tris.length) {
        const g = new BufferGeometry();
        g.setAttribute('position', new Float32BufferAttribute(tris, 3));
        g.setAttribute('color', new Float32BufferAttribute(tcol, 3));
        const m = new Mesh(g, new MeshBasicMaterial({ vertexColors: true, side: DoubleSide, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -8 }));
        m.renderOrder = 6;
        grp.add(m);
      }
    }
    this.editGroup.add(grp);
  }

  get isDark() {
    return this.dark;
  }
}
