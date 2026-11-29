import { ConeGeometry, CylinderGeometry, Group, Mesh, MeshBasicMaterial, Quaternion, Raycaster, SphereGeometry, Vector3 } from 'three';
import type { CameraController } from './camera';

// Screen-sized linear drag handle (e.g. extrude distance).

export interface ArrowSpec {
  id: string;
  base: Vector3;
  dir: Vector3;
  /** Current value: the arrow tip sits at base + dir * value. */
  value: number;
}

export class ArrowManipulators {
  readonly group = new Group();
  private arrows: { spec: ArrowSpec; g: Group; head: Mesh; shaft: Mesh; knob: Mesh }[] = [];
  private mat = new MeshBasicMaterial({ color: 0x3d8bfd, depthTest: false, transparent: true });
  private hot = new MeshBasicMaterial({ color: 0xffa133, depthTest: false, transparent: true });
  private hover: string | null = null;

  setArrows(specs: ArrowSpec[]) {
    for (const a of this.arrows) {
      this.group.remove(a.g);
      a.head.geometry.dispose();
      a.shaft.geometry.dispose();
      a.knob.geometry.dispose();
    }
    this.arrows = specs.map((spec) => {
      const g = new Group();
      const shaft = new Mesh(new CylinderGeometry(0.06, 0.06, 1, 10), this.mat);
      const head = new Mesh(new ConeGeometry(0.22, 0.55, 18), this.mat);
      const knob = new Mesh(new SphereGeometry(0.16, 16, 12), this.mat);
      for (const m of [shaft, head, knob]) m.renderOrder = 20;
      g.add(shaft, head, knob);
      this.group.add(g);
      return { spec, g, head, shaft, knob };
    });
    this.applyHover();
  }

  get specs() {
    return this.arrows.map((a) => a.spec);
  }

  /** Re-size for the current zoom (arrow length ~ 70 px). */
  update(cam: CameraController) {
    for (const a of this.arrows) {
      const tip = a.spec.base.clone().addScaledVector(a.spec.dir, a.spec.value);
      const s = cam.worldPerPixel(tip) * 70;
      const dir = a.spec.dir.clone().multiplyScalar(Math.sign(a.spec.value || 1)).normalize();
      const q = new Quaternion().setFromUnitVectors(new Vector3(0, 1, 0), dir);
      a.g.position.copy(tip);
      a.g.quaternion.copy(q);
      a.g.scale.setScalar(s);
      a.shaft.position.set(0, 0.5, 0);
      a.head.position.set(0, 1.15, 0);
      a.knob.position.set(0, 0, 0);
    }
  }

  hit(ray: Raycaster): string | null {
    for (const a of this.arrows) {
      if (ray.intersectObjects([a.head, a.shaft, a.knob], false).length) return a.spec.id;
    }
    return null;
  }

  setHover(id: string | null) {
    if (id === this.hover) return false;
    this.hover = id;
    this.applyHover();
    return true;
  }

  private applyHover() {
    for (const a of this.arrows) {
      const m = a.spec.id === this.hover ? this.hot : this.mat;
      a.head.material = a.shaft.material = a.knob.material = m;
    }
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
