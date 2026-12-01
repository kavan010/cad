import {
  BufferAttribute,
  BufferGeometry,
  Color,
  DoubleSide,
  Float32BufferAttribute,
  Group,
  Mesh,
  MeshBasicMaterial,
  MeshPhysicalMaterial,
  MeshStandardMaterial,
  Points,
  PointsMaterial,
  type Matrix4,
  type Plane,
} from 'three';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { LineSegments2 } from 'three/addons/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js';
import type { BodyMesh, ToolPreview } from '../kernel/protocol';
import type { BodyView } from '../state/store';
import { materialById } from '../doc/materials';
import { encodeId, makeFacePickMaterial, makeLinePickMaterial, makePointPickMaterial, type GpuPicker } from './picking';

// Rendering of B-rep bodies (faces + crisp edges), their pick proxies,
// highlight overlays and translucent tool previews.

export type HighlightStyle = 'hover' | 'select' | 'input' | 'error' | 'aiAdded' | 'aiChanged';

export interface Highlight {
  kind: 'face' | 'edge' | 'body' | 'vertex';
  body: string;
  index?: number;
  style: HighlightStyle;
}

export interface Theme {
  dark: boolean;
  body: number;
  edge: number;
  select: number;
  hover: number;
  input: number;
  error: number;
}

export const THEMES: Record<'dark' | 'light', Theme> = {
  dark: { dark: true, body: 0xa7aeb7, edge: 0x1a1d21, select: 0xff9b2f, hover: 0x6fb2ff, input: 0x3d8bfd, error: 0xff5c5c },
  light: { dark: false, body: 0xa9b0b9, edge: 0x30353b, select: 0xf08a00, hover: 0x2f7fe6, input: 0x2f7fe6, error: 0xd62f2f },
};

interface BodyObj {
  version: string;
  color: string | null;
  look: string;
  mesh: BodyMesh;
  geom: BufferGeometry;
  faces: Mesh;
  edges: LineSegments2;
  edgeMat: LineMaterial;
  faceMat: MeshPhysicalMaterial;
  pickFaces: Mesh;
  pickEdges: LineSegments2;
  pickVerts: Points;
}

export class BodyLayer {
  readonly group = new Group();
  readonly pickGroup = new Group();
  readonly overlay = new Group();
  private objs = new Map<string, BodyObj>();
  private theme: Theme = THEMES.dark;
  private lineMats = new Set<LineMaterial>();
  private toolGroup = new Group();
  private width = 1;
  private height = 1;
  private showEdges = true;

  constructor(private picker: GpuPicker) {
    this.overlay.add(this.toolGroup);
  }

  setTheme(t: Theme) {
    this.theme = t;
    for (const o of this.objs.values()) {
      this.applyLook(o, null);
      o.edgeMat.color.set(t.edge);
    }
  }

  setShowEdges(v: boolean) {
    this.showEdges = v;
    for (const o of this.objs.values()) o.edges.visible = v;
  }

  setResolution(w: number, h: number) {
    this.width = w;
    this.height = h;
    for (const m of this.lineMats) m.resolution.set(w, h);
  }

  private lineMat(opts: ConstructorParameters<typeof LineMaterial>[0]) {
    const m = new LineMaterial(opts);
    m.resolution.set(this.width, this.height);
    this.lineMats.add(m);
    return m;
  }

  private disposeObj(o: BodyObj) {
    this.group.remove(o.faces, o.edges);
    this.pickGroup.remove(o.pickFaces, o.pickEdges, o.pickVerts);
    o.geom.dispose();
    o.edges.geometry.dispose();
    o.pickEdges.geometry.dispose();
    o.pickVerts.geometry.dispose();
    o.faceMat.dispose();
    o.edgeMat.dispose();
    this.lineMats.delete(o.edgeMat);
    this.picker.lineMaterials.delete(o.pickEdges.material as LineMaterial);
    (o.pickEdges.material as LineMaterial).dispose();
  }

  private build(b: BodyView): BodyObj {
    const m = b.mesh;
    const geom = new BufferGeometry();
    geom.setAttribute('position', new BufferAttribute(m.positions, 3));
    geom.setAttribute('normal', new BufferAttribute(m.normals, 3));
    geom.setIndex(new BufferAttribute(m.indices, 1));
    geom.setAttribute('pickId', new Float32BufferAttribute(new Float32Array(m.positions.length / 3), 1));
    geom.computeBoundingSphere();
    // satin aluminium: soft studio reflections, gentle clear coat
    const faceMat = new MeshPhysicalMaterial({
      color: b.color ?? this.theme.body,
      metalness: 0.08,
      roughness: 0.42,
      clearcoat: 0.4,
      clearcoatRoughness: 0.18,
      envMapIntensity: 0.6,
      side: DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: 1,
      polygonOffsetUnits: 1,
    });
    const faces = new Mesh(geom, faceMat);
    faces.userData.bodyId = b.id;
    const eg = new LineSegmentsGeometry();
    if (m.edgePositions.length) eg.setPositions(m.edgePositions);
    const edgeMat = this.lineMat({ color: this.theme.edge, linewidth: 1.35, worldUnits: false });
    const edges = new LineSegments2(eg, edgeMat);
    edges.visible = this.showEdges;
    const pickFaces = new Mesh(geom, makeFacePickMaterial());
    const peg = new LineSegmentsGeometry();
    if (m.edgePositions.length) peg.setPositions(m.edgePositions);
    const pem = makeLinePickMaterial(9);
    this.picker.lineMaterials.add(pem);
    const pickEdges = new LineSegments2(peg, pem);
    const vg = new BufferGeometry();
    vg.setAttribute('position', new Float32BufferAttribute(m.vertices.flatMap((v) => v.pos), 3));
    vg.setAttribute('pickId', new Float32BufferAttribute(new Float32Array(m.vertices.length), 1));
    const pickVerts = new Points(vg, makePointPickMaterial(12));
    this.group.add(faces, edges);
    this.pickGroup.add(pickFaces, pickEdges, pickVerts);
    if (this.clip.length) {
      faceMat.clippingPlanes = this.clip;
      edgeMat.clippingPlanes = this.clip;
    }
    const obj: BodyObj = { version: b.version, color: b.color, look: '', mesh: m, geom, faces, edges, edgeMat, faceMat, pickFaces, pickEdges, pickVerts };
    this.applyLook(obj, b);
    return obj;
  }

  private looks = new Map<BodyObj, { color: string | null; material: string | null }>();

  /** Appearance: explicit colour over the material's look over the default satin grey. */
  private applyLook(o: BodyObj, b: { color: string | null; material: string | null } | null) {
    const src = b ?? this.looks.get(o) ?? { color: o.color, material: null };
    this.looks.set(o, { color: src.color, material: src.material });
    o.color = src.color;
    o.look = `${src.color}|${src.material}`;
    const mat = materialById(src.material);
    const m = o.faceMat;
    m.color.set(src.color ?? mat?.color ?? this.theme.body);
    // metals keep some diffuse and a brighter environment so they read well
    // against the dark studio (CAD viewports favour legibility over realism)
    const metal = !!mat && mat.metalness > 0.5;
    m.metalness = mat ? (metal ? Math.min(0.72, mat.metalness) : mat.metalness) : 0.08;
    m.roughness = mat ? mat.roughness : 0.42;
    m.clearcoat = mat ? (mat.clearcoat ?? (metal ? 0.25 : 0)) : 0.4;
    m.envMapIntensity = metal ? 1.6 : 0.6;
    m.needsUpdate = true;
  }

  private clip: Plane[] = [];

  /** Clip faces and edges (section view). */
  setClipping(planes: Plane[]) {
    this.clip = planes;
    for (const o of this.objs.values()) {
      o.faceMat.clippingPlanes = planes;
      o.edgeMat.clippingPlanes = planes;
      o.faceMat.needsUpdate = o.edgeMat.needsUpdate = true;
    }
  }

  /** Geometries of the visible bodies (section caps). */
  visibleGeometries(): BufferGeometry[] {
    return [...this.objs.values()].filter((o) => o.faces.visible).map((o) => o.geom);
  }

  private tempIds = new Set<string>();

  /**
   * Visual-only rigid transform of some bodies (live component dragging).
   * Cleared by the next sync, i.e. when the regenerated geometry arrives.
   */
  setTempTransform(ids: Iterable<string>, m: Matrix4 | null) {
    for (const id of this.tempIds) {
      const o = this.objs.get(id);
      if (o) this.applyMatrix(o, null);
    }
    this.tempIds.clear();
    if (m) {
      for (const id of ids) {
        const o = this.objs.get(id);
        if (!o) continue;
        this.applyMatrix(o, m);
        this.tempIds.add(id);
      }
    }
    // selection highlights would stay behind: hide them while dragging
    this.overlay.visible = !m;
  }

  private applyMatrix(o: BodyObj, m: Matrix4 | null) {
    for (const x of [o.faces, o.edges, o.pickFaces, o.pickEdges, o.pickVerts]) {
      x.matrixAutoUpdate = false;
      if (m) x.matrix.copy(m);
      else x.matrix.identity();
      x.matrixWorldNeedsUpdate = true;
    }
  }

  /** Synchronise with the regenerated bodies. Returns true if anything changed. */
  sync(bodies: BodyView[]): boolean {
    let changed = false;
    if (this.tempIds.size) this.setTempTransform([], null);
    const keep = new Set<string>();
    for (const b of bodies) {
      keep.add(b.id);
      let o = this.objs.get(b.id);
      if (o && o.version !== b.version) {
        this.disposeObj(o);
        this.objs.delete(b.id);
        o = undefined;
      }
      if (!o) {
        o = this.build(b);
        this.objs.set(b.id, o);
        changed = true;
      }
      if (o.look !== `${b.color}|${b.material}`) this.applyLook(o, b);
      const vis = !b.hidden;
      if (o.faces.visible !== vis) changed = true;
      o.faces.visible = vis;
      o.edges.visible = vis && this.showEdges;
      o.pickFaces.visible = o.pickEdges.visible = o.pickVerts.visible = vis;
    }
    for (const [id, o] of this.objs) {
      if (!keep.has(id)) {
        this.disposeObj(o);
        this.objs.delete(id);
        changed = true;
      }
    }
    return changed;
  }

  /** Assign pick ids (after any change of the registry). */
  registerPicks() {
    const reg = this.picker.registry;
    for (const [id, o] of this.objs) {
      const m = o.mesh;
      const pickAttr = o.geom.getAttribute('pickId') as BufferAttribute;
      const arr = pickAttr.array as Float32Array;
      m.faces.forEach((f, fi) => {
        const pid = reg.add({ kind: 'face', body: id, index: fi });
        for (let k = f.start; k < f.start + f.count; k++) arr[m.indices[k]] = pid;
      });
      pickAttr.needsUpdate = true;
      const nSeg = m.edgePositions.length / 6;
      const cols = new Float32Array(nSeg * 6);
      m.edges.forEach((e, ei) => {
        const pid = reg.add({ kind: 'edge', body: id, index: ei });
        const [r, g, b] = encodeId(pid);
        for (let p = e.start; p < e.start + e.count; p++) {
          cols[p * 3] = r;
          cols[p * 3 + 1] = g;
          cols[p * 3 + 2] = b;
        }
      });
      if (nSeg) (o.pickEdges.geometry as LineSegmentsGeometry).setColors(cols);
      const va = o.pickVerts.geometry.getAttribute('pickId') as BufferAttribute;
      const varr = va.array as Float32Array;
      m.vertices.forEach((_v, vi) => (varr[vi] = reg.add({ kind: 'vertex', body: id, index: vi })));
      va.needsUpdate = true;
    }
  }

  bodyMesh(id: string): BodyMesh | undefined {
    return this.objs.get(id)?.mesh;
  }

  // ---------- highlights ----------

  private hlObjects: (Mesh | LineSegments2 | Points)[] = [];

  setHighlights(list: Highlight[]) {
    for (const o of this.hlObjects) {
      this.overlay.remove(o);
      if (o instanceof LineSegments2) {
        o.geometry.dispose();
        this.lineMats.delete(o.material as LineMaterial);
        (o.material as LineMaterial).dispose();
      } else {
        o.geometry.dispose();
        (o.material as MeshBasicMaterial).dispose();
      }
    }
    this.hlObjects = [];
    const color = (s: HighlightStyle) =>
      s === 'hover' ? this.theme.hover : s === 'select' ? this.theme.select : s === 'error' ? this.theme.error : s === 'aiAdded' ? 0x3fb26b : s === 'aiChanged' ? 0xe7a33e : this.theme.input;
    for (const h of list) {
      const o = this.objs.get(h.body);
      if (!o || !o.faces.visible) continue;
      const m = o.mesh;
      if (h.kind === 'face' || h.kind === 'body') {
        const ranges = h.kind === 'body' ? m.faces.map((f) => [f.start, f.count]) : [[m.faces[h.index!]?.start ?? 0, m.faces[h.index!]?.count ?? 0]];
        let total = 0;
        for (const r of ranges) total += r[1];
        if (!total) continue;
        const idx = new Uint32Array(total);
        let k = 0;
        for (const [s, c] of ranges) {
          idx.set(m.indices.subarray(s, s + c), k);
          k += c;
        }
        const g = new BufferGeometry();
        g.setAttribute('position', o.geom.getAttribute('position'));
        g.setIndex(new BufferAttribute(idx, 1));
        const mat = new MeshBasicMaterial({
          color: color(h.style),
          transparent: true,
          opacity: h.style === 'hover' ? 0.32 : h.style === 'aiAdded' || h.style === 'aiChanged' ? 0.22 : h.kind === 'body' ? 0.3 : 0.45,
          depthWrite: false,
          side: DoubleSide,
          polygonOffset: true,
          polygonOffsetFactor: -1,
          polygonOffsetUnits: -1,
        });
        const mesh = new Mesh(g, mat);
        mesh.renderOrder = 5;
        this.overlay.add(mesh);
        this.hlObjects.push(mesh);
        if (h.kind === 'face') {
          // outline the face boundary
          const edges = m.edges.filter((e) => e.faces.includes(h.index!));
          this.addEdgeLines(m, edges.map((e) => [e.start, e.count]), color(h.style), h.style === 'hover' ? 2 : 2.4);
        }
      } else if (h.kind === 'edge') {
        const e = m.edges[h.index!];
        if (e) this.addEdgeLines(m, [[e.start, e.count]], color(h.style), h.style === 'hover' ? 3.2 : 3.6);
      } else if (h.kind === 'vertex') {
        const v = m.vertices[h.index!];
        if (!v) continue;
        const g = new BufferGeometry();
        g.setAttribute('position', new Float32BufferAttribute(v.pos, 3));
        const pts = new Points(g, new PointsMaterial({ color: color(h.style), size: 9, sizeAttenuation: false, depthTest: false, transparent: true }));
        pts.renderOrder = 8;
        this.overlay.add(pts);
        this.hlObjects.push(pts);
      }
    }
  }

  private addEdgeLines(m: BodyMesh, ranges: number[][], color: number, width: number) {
    let total = 0;
    for (const r of ranges) total += r[1];
    if (!total) return;
    const pos = new Float32Array(total * 3);
    let k = 0;
    for (const [s, c] of ranges) {
      pos.set(m.edgePositions.subarray(s * 3, (s + c) * 3), k);
      k += c * 3;
    }
    const g = new LineSegmentsGeometry();
    g.setPositions(pos);
    const mat = this.lineMat({ color, linewidth: width, worldUnits: false, transparent: true, depthTest: true });
    mat.polygonOffset = true;
    mat.polygonOffsetFactor = -2;
    mat.polygonOffsetUnits = -4;
    const l = new LineSegments2(g, mat);
    l.renderOrder = 6;
    this.overlay.add(l);
    this.hlObjects.push(l);
  }

  // ---------- tool previews ----------

  setToolPreviews(tools: ToolPreview[]) {
    for (const c of [...this.toolGroup.children]) {
      this.toolGroup.remove(c);
      const mm = c as Mesh;
      mm.geometry.dispose();
      (mm.material as MeshBasicMaterial).dispose();
    }
    for (const t of tools) {
      if (t.op !== 'cut' && t.op !== 'intersect') continue;
      const g = new BufferGeometry();
      g.setAttribute('position', new BufferAttribute(t.mesh.positions, 3));
      g.setAttribute('normal', new BufferAttribute(t.mesh.normals, 3));
      g.setIndex(new BufferAttribute(t.mesh.indices, 1));
      const mat = new MeshStandardMaterial({
        color: new Color(t.op === 'cut' ? 0xe5484d : 0x3d8bfd),
        transparent: true,
        opacity: 0.28,
        depthWrite: false,
        side: DoubleSide,
        roughness: 0.6,
        metalness: 0,
      });
      const mesh = new Mesh(g, mat);
      mesh.renderOrder = 4;
      this.toolGroup.add(mesh);
    }
  }

  meshes(): Mesh[] {
    return [...this.objs.values()].filter((o) => o.faces.visible).map((o) => o.faces);
  }
}
