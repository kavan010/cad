import { ConeGeometry, CylinderGeometry, Group, Mesh, MeshBasicMaterial, Quaternion, Raycaster, SphereGeometry, Vector3 } from 'three';
import type { CameraController } from './camera';

// Screen-sized linear drag handle (extrude distance): a hairline shaft with a
// slim cone, like Fusion 360 / SolidWorks. Invisible, fatter proxies make it
// easy to grab.

export interface ArrowSpec {
  id: string;
  base: Vector3;
  dir: Vector3;
  /** Current value: the arrow tip sits at base + dir * value. */
  value: number;
}

interface ArrowObj {
  spec: ArrowSpec;
  g: Group;
  vis: Mesh[];
  hit: Mesh[];
}

export class ArrowManipulators {
  readonly group = new Group();
  private arrows: ArrowObj[] = [];
  private mat = new MeshBasicMaterial({ color: 0x2f7fe6, depthTest: false, transparent: true, opacity: 0.95 });
  private hot = new MeshBasicMaterial({ color: 0xff9b2f, depthTest: false, transparent: true });
  private ghost = new MeshBasicMaterial({ visible: false });
  private hover: string | null = null;

  setArrows(specs: ArrowSpec[]) {
    for (const a of this.arrows) {
      this.group.remove(a.g);
      [...a.vis, ...a.hit].forEach((m) => m.geometry.dispose());
    }
    this.arrows = specs.map((spec) => {
      const g = new Group();
      // unit arrow: 1.0 long along +Y (scaled to ~80 px)
      const shaft = new Mesh(new CylinderGeometry(0.011, 0.011, 0.86, 8), this.mat);
      shaft.position.set(0, 0.43, 0);
      const head = new Mesh(new ConeGeometry(0.055, 0.2, 20), this.mat);
      head.position.set(0, 0.96, 0);
      const base = new Mesh(new SphereGeometry(0.03, 12, 8), this.mat);
      const hitShaft = new Mesh(new CylinderGeometry(0.07, 0.07, 1.0, 6), this.ghost);
      hitShaft.position.set(0, 0.5, 0);
      const hitHead = new Mesh(new SphereGeometry(0.14, 8, 6), this.ghost);
      hitHead.position.set(0, 0.96, 0);
      const vis = [shaft, head, base];
      for (const m of vis) m.renderOrder = 20;
      g.add(...vis, hitShaft, hitHead);
      this.group.add(g);
      return { spec, g, vis, hit: [hitShaft, hitHead] };
    });
    this.applyHover();
  }

  get specs() {
    return this.arrows.map((a) => a.spec);
  }

  /** Arrow starts at the current extent and points along the drag direction. */
  update(cam: CameraController) {
    for (const a of this.arrows) {
      const tip = a.spec.base.clone().addScaledVector(a.spec.dir, a.spec.value);
      const s = cam.worldPerPixel(tip) * 80;
      const dir = a.spec.dir.clone().multiplyScalar(Math.sign(a.spec.value || 1)).normalize();
      a.g.position.copy(tip);
      a.g.quaternion.copy(new Quaternion().setFromUnitVectors(new Vector3(0, 1, 0), dir));
      a.g.scale.setScalar(s);
    }
  }

  hit(ray: Raycaster): string | null {
    for (const a of this.arrows) if (ray.intersectObjects(a.hit, false).length) return a.spec.id;
    return null;
  }

  setHover(id: string | null) {
    if (id === this.hover) return false;
    this.hover = id;
    this.applyHover();
    return true;
  }

  private applyHover() {
    for (const a of this.arrows) for (const m of a.vis) m.material = a.spec.id === this.hover ? this.hot : this.mat;
  }

  /** Parameter along an arrow's axis closest to a picking ray. */
  static axisParam(spec: ArrowSpec, ro: Vector3, rd: Vector3): number | null {
    const d = spec.dir.clone().normalize();
    const w0 = spec.base.clone().sub(ro);
    const a = d.dot(d),
      b = d.dot(rd),
      c = rd.dot(rd),
      dd = d.dot(w0),
      e = rd.dot(w0);
    const den = a * c - b * b;
    if (Math.abs(den) < 1e-9) return null;
    return (b * e - c * dd) / den;
  }
}
