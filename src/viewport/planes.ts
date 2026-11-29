import { DoubleSide, Group, Matrix4, Mesh, MeshBasicMaterial, PlaneGeometry, Vector3 } from 'three';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { LineSegments2 } from 'three/addons/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js';
import { ORIGIN_FRAMES, type Frame } from '../core/math';
import { makeUniformPickMaterial, type GpuPicker } from './picking';

// Origin planes/axes and construction planes.

export interface PlaneDisplay {
  id: string;
  frame: Frame;
  label: string;
  style: 'normal' | 'hover' | 'select';
  pickable: boolean;
  /** Centre of the drawn square in plane coordinates (construction planes). */
  center?: [number, number];
}

const PLANE_COLORS: Record<string, number> = { XY: 0x4f86f7, XZ: 0x47b36b, YZ: 0xe06c5a };

function frameMatrix(f: Frame): Matrix4 {
  const m = new Matrix4().makeBasis(new Vector3(...f.x), new Vector3(...f.y), new Vector3(...f.n));
  m.setPosition(new Vector3(...f.o));
  return m;
}

export class PlaneLayer {
  readonly group = new Group();
  readonly pickGroup = new Group();
  private lineMats = new Set<LineMaterial>();
  private w = 1;
  private h = 1;

  constructor(private picker: GpuPicker) {}

  setResolution(w: number, h: number) {
    this.w = w;
    this.h = h;
    for (const m of this.lineMats) m.resolution.set(w, h);
  }

  private clear() {
    for (const g of [this.group, this.pickGroup])
      for (const c of [...g.children]) {
        g.remove(c);
        c.traverse((o) => {
          const m = o as Mesh;
          m.geometry?.dispose();
          const mat = m.material as { dispose?: () => void } | undefined;
          if (mat instanceof LineMaterial) this.lineMats.delete(mat);
          mat?.dispose?.();
        });
      }
  }

  sync(planes: PlaneDisplay[], axes: { visible: boolean; length: number }, size: number) {
    this.clear();
    const reg = this.picker.registry;
    for (const p of planes) {
      const isOrigin = p.id in ORIGIN_FRAMES;
      const color = isOrigin ? PLANE_COLORS[p.id] : 0xd99a3a;
      const s = size;
      const g = new Group();
      g.matrixAutoUpdate = false;
      // origin planes sit in the first quadrant like most CAD packages
      const m = frameMatrix(p.frame);
      if (isOrigin) m.multiply(new Matrix4().makeTranslation(s / 2, s / 2, 0));
      else if (p.center) m.multiply(new Matrix4().makeTranslation(p.center[0], p.center[1], 0));
      g.matrix.copy(m);
      const quad = new Mesh(
        new PlaneGeometry(s, s),
        new MeshBasicMaterial({
          color,
          transparent: true,
          opacity: p.style === 'hover' ? 0.32 : p.style === 'select' ? 0.4 : 0.12,
          side: DoubleSide,
          depthWrite: false,
        }),
      );
      quad.renderOrder = 2;
      g.add(quad);
      const h = s / 2;
      const lg = new LineSegmentsGeometry();
      lg.setPositions([-h, -h, 0, h, -h, 0, h, -h, 0, h, h, 0, h, h, 0, -h, h, 0, -h, h, 0, -h, -h, 0]);
      const lm = new LineMaterial({ color, linewidth: p.style === 'normal' ? 1.2 : 2.2, transparent: true, opacity: 0.9, worldUnits: false });
      lm.resolution.set(this.w, this.h);
      this.lineMats.add(lm);
      g.add(new LineSegments2(lg, lm));
      this.group.add(g);
      if (p.pickable) {
        const id = reg.add({ kind: 'plane', plane: p.id });
        const pg = new Group();
        pg.matrixAutoUpdate = false;
        pg.matrix.copy(m);
        pg.add(new Mesh(new PlaneGeometry(s, s), makeUniformPickMaterial(id, 0)));
        this.pickGroup.add(pg);
      }
    }
    if (axes.visible) {
      const L = axes.length;
      const mk = (to: [number, number, number], color: number) => {
        const lg = new LineSegmentsGeometry();
        lg.setPositions([0, 0, 0, ...to]);
        const lm = new LineMaterial({ color, linewidth: 1.8, worldUnits: false });
        lm.resolution.set(this.w, this.h);
        this.lineMats.add(lm);
        const l = new LineSegments2(lg, lm);
        l.renderOrder = 1;
        return l;
      };
      this.group.add(mk([L, 0, 0], 0xd9534f), mk([0, L, 0], 0x4caf50), mk([0, 0, L], 0x4f86f7));
    }
  }
}
