import { ConeGeometry, CylinderGeometry, DoubleSide, Group, Mesh, MeshBasicMaterial, PlaneGeometry, Quaternion, TorusGeometry, Vector3, type Object3D, type Raycaster } from 'three';
import type { CameraController } from './camera';

// Move / rotate gizmo for components: three axis arrows, three plane handles
// and three rotation rings, drawn on top of the model at a constant screen
// size. Axes are world axes.

export type GizmoHandle = 'tx' | 'ty' | 'tz' | 'pxy' | 'pxz' | 'pyz' | 'rx' | 'ry' | 'rz';

export const GIZMO_AXIS: Record<'x' | 'y' | 'z', Vector3> = { x: new Vector3(1, 0, 0), y: new Vector3(0, 1, 0), z: new Vector3(0, 0, 1) };

const COLORS = { x: 0xe5484d, y: 0x46a758, z: 0x3e8bfd };
const HOT = 0xffc53d;

interface HandleObj {
  id: GizmoHandle;
  vis: Mesh[];
  hit: Mesh[];
  mat: MeshBasicMaterial;
  base: number;
}

const ghost = new MeshBasicMaterial({ visible: false });

export class TransformGizmo {
  readonly group = new Group();
  private handles: HandleObj[] = [];
  private hover: GizmoHandle | null = null;
  private active: GizmoHandle | null = null;
  readonly center = new Vector3();

  constructor() {
    this.group.visible = false;
    this.group.renderOrder = 50;
    const up = new Vector3(0, 1, 0);
    for (const a of ['x', 'y', 'z'] as const) {
      const dir = GIZMO_AXIS[a];
      const q = new Quaternion().setFromUnitVectors(up, dir);
      // translation arrow
      const mat = this.mat(COLORS[a], 0.95);
      const shaft = new Mesh(new CylinderGeometry(0.014, 0.014, 0.72, 8), mat);
      shaft.position.copy(dir.clone().multiplyScalar(0.56));
      shaft.quaternion.copy(q);
      const head = new Mesh(new ConeGeometry(0.055, 0.18, 20), mat);
      head.position.copy(dir.clone().multiplyScalar(1.0));
      head.quaternion.copy(q);
      const hit = new Mesh(new CylinderGeometry(0.08, 0.08, 0.95, 6), ghost);
      hit.position.copy(dir.clone().multiplyScalar(0.62));
      hit.quaternion.copy(q);
      this.add({ id: `t${a}` as GizmoHandle, vis: [shaft, head], hit: [hit], mat, base: COLORS[a] });
      // rotation ring in the plane perpendicular to the axis
      const rmat = this.mat(COLORS[a], 0.85);
      const ring = new Mesh(new TorusGeometry(0.72, 0.011, 8, 96), rmat);
      const rhit = new Mesh(new TorusGeometry(0.72, 0.06, 6, 48), ghost);
      // TorusGeometry lies in the XY plane (normal +Z)
      const rq = new Quaternion().setFromUnitVectors(new Vector3(0, 0, 1), dir);
      ring.quaternion.copy(rq);
      rhit.quaternion.copy(rq);
      this.add({ id: `r${a}` as GizmoHandle, vis: [ring], hit: [rhit], mat: rmat, base: COLORS[a] });
    }
    // plane handles: small squares between two axes
    const planes: [GizmoHandle, Vector3, Vector3, number][] = [
      ['pxy', GIZMO_AXIS.x, GIZMO_AXIS.y, COLORS.z],
      ['pxz', GIZMO_AXIS.x, GIZMO_AXIS.z, COLORS.y],
      ['pyz', GIZMO_AXIS.y, GIZMO_AXIS.z, COLORS.x],
    ];
    for (const [id, u, v, color] of planes) {
      const mat = this.mat(color, 0.45);
      const sq = new Mesh(new PlaneGeometry(0.16, 0.16), mat);
      const n = u.clone().cross(v);
      sq.quaternion.setFromUnitVectors(new Vector3(0, 0, 1), n);
      sq.position.copy(u.clone().multiplyScalar(0.3).add(v.clone().multiplyScalar(0.3)));
      const hit = new Mesh(new PlaneGeometry(0.2, 0.2), ghost);
      hit.quaternion.copy(sq.quaternion);
      hit.position.copy(sq.position);
      this.add({ id, vis: [sq], hit: [hit], mat, base: color });
    }
  }

  private mat(color: number, opacity: number) {
    return new MeshBasicMaterial({ color, transparent: true, opacity, depthTest: false, depthWrite: false, side: DoubleSide });
  }

  private add(h: HandleObj) {
    for (const o of [...h.vis, ...h.hit]) {
      (o as Object3D).renderOrder = 50;
      this.group.add(o);
    }
    this.handles.push(h);
  }

  get visible() {
    return this.group.visible;
  }

  show(center: Vector3 | null) {
    if (!center) {
      this.group.visible = false;
      return;
    }
    this.center.copy(center);
    this.group.position.copy(center);
    this.group.visible = true;
  }

  /** Move the drawn gizmo without changing its drag origin. */
  displayAt(p: Vector3) {
    this.group.position.copy(p);
  }

  /** Constant on-screen size. */
  update(cam: CameraController) {
    if (!this.group.visible) return;
    this.group.scale.setScalar(cam.worldPerPixel(this.group.position) * 95);
  }

  hit(ray: Raycaster): GizmoHandle | null {
    if (!this.group.visible) return null;
    this.group.updateMatrixWorld(true);
    let best: { id: GizmoHandle; d: number } | null = null;
    for (const h of this.handles) {
      const hits = ray.intersectObjects(h.hit, false);
      // arrows and planes win over rings at the same distance
      const bias = h.id.startsWith('r') ? 1e-6 : 0;
      if (hits.length && (!best || hits[0].distance + bias < best.d)) best = { id: h.id, d: hits[0].distance + bias };
    }
    return best?.id ?? null;
  }

  setHover(id: GizmoHandle | null): boolean {
    if (id === this.hover) return false;
    this.hover = id;
    this.paint();
    return true;
  }

  setActive(id: GizmoHandle | null) {
    this.active = id;
    // while dragging, only the active handle is shown
    for (const h of this.handles) for (const v of h.vis) v.visible = !id || h.id === id;
    this.paint();
  }

  private paint() {
    for (const h of this.handles) h.mat.color.setHex(h.id === this.active || (!this.active && h.id === this.hover) ? HOT : h.base);
  }
}
