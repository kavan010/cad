import { Box3, Matrix4, OrthographicCamera, PerspectiveCamera, Quaternion, Sphere, Vector2, Vector3, type Camera } from 'three';

// CAD camera: turntable orbit about world Z around a pivot, cursor-anchored
// zoom (identical behaviour in perspective and orthographic), screen-locked
// panning, animated standard views and fit-to-geometry.

const Z = new Vector3(0, 0, 1);
const FOV = 35;

export type ViewName = 'front' | 'back' | 'left' | 'right' | 'top' | 'bottom' | 'iso';

export function quatFromDirUp(dir: Vector3, up: Vector3): Quaternion {
  const z = dir.clone().normalize();
  let x = new Vector3().crossVectors(up, z);
  if (x.lengthSq() < 1e-10) x = new Vector3().crossVectors(new Vector3(0, 1, 0), z);
  if (x.lengthSq() < 1e-10) x = new Vector3(1, 0, 0);
  x.normalize();
  const y = new Vector3().crossVectors(z, x).normalize();
  return new Quaternion().setFromRotationMatrix(new Matrix4().makeBasis(x, y, z));
}

export function viewQuat(v: ViewName): Quaternion {
  switch (v) {
    case 'front':
      return quatFromDirUp(new Vector3(0, -1, 0), Z);
    case 'back':
      return quatFromDirUp(new Vector3(0, 1, 0), Z);
    case 'left':
      return quatFromDirUp(new Vector3(-1, 0, 0), Z);
    case 'right':
      return quatFromDirUp(new Vector3(1, 0, 0), Z);
    case 'top':
      return quatFromDirUp(new Vector3(0, 0, 1), new Vector3(0, 1, 0));
    case 'bottom':
      return quatFromDirUp(new Vector3(0, 0, -1), new Vector3(0, -1, 0));
    case 'iso':
      return quatFromDirUp(new Vector3(1, -1, 0.85), Z);
  }
}

/** View orientation looking from an arbitrary direction (view cube corners/edges). */
export function quatFromDirection(dir: Vector3): Quaternion {
  const d = dir.clone().normalize();
  if (Math.abs(d.z) > 0.999) return quatFromDirUp(d, new Vector3(0, d.z > 0 ? 1 : -1, 0));
  return quatFromDirUp(d, Z);
}

interface Anim {
  t0: number;
  ms: number;
  q0: Quaternion;
  q1: Quaternion;
  p0: Vector3;
  p1: Vector3;
  d0: number;
  d1: number;
}

export class CameraController {
  readonly persp = new PerspectiveCamera(FOV, 1, 0.1, 1e5);
  readonly ortho = new OrthographicCamera(-1, 1, 1, -1, -1e5, 1e5);
  target = new Vector3(0, 0, 0);
  quat = viewQuat('iso');
  distance = 260;
  /** User preference (perspective / orthographic). */
  preferOrtho = false;
  /** Flat, distortion-free view while sketching or looking straight at a cube face. */
  flat = false;
  /** While locked (sketching), orbiting keeps the flat view. */
  flatLocked = false;
  get useOrtho() {
    return this.preferOrtho || this.flat;
  }
  width = 1;
  height = 1;
  sceneRadius = 100;
  private anim: Anim | null = null;
  onChange: () => void = () => {};

  constructor() {
    this.persp.up.set(0, 0, 1);
    this.update();
  }

  get camera(): PerspectiveCamera | OrthographicCamera {
    return this.useOrtho ? this.ortho : this.persp;
  }

  setSize(w: number, h: number) {
    this.width = Math.max(1, w);
    this.height = Math.max(1, h);
    this.update();
  }

  /** Direction from the target towards the eye. */
  viewDir(out = new Vector3()) {
    return out.set(0, 0, 1).applyQuaternion(this.quat);
  }

  update() {
    const dir = this.viewDir();
    const aspect = this.width / this.height;
    const r = Math.max(this.sceneRadius, 1);
    for (const cam of [this.persp, this.ortho] as Camera[]) {
      cam.position.copy(this.target).addScaledVector(dir, this.distance);
      cam.quaternion.copy(this.quat);
    }
    this.persp.aspect = aspect;
    this.persp.near = Math.max(this.distance * 0.002, 1e-3);
    this.persp.far = this.distance * 50 + r * 20;
    this.persp.updateProjectionMatrix();
    const halfH = this.distance * Math.tan(((FOV / 2) * Math.PI) / 180);
    this.ortho.left = -halfH * aspect;
    this.ortho.right = halfH * aspect;
    this.ortho.top = halfH;
    this.ortho.bottom = -halfH;
    this.ortho.near = -(r * 20 + this.distance * 2);
    this.ortho.far = this.distance + r * 20;
    this.ortho.updateProjectionMatrix();
    this.persp.updateMatrixWorld();
    this.ortho.updateMatrixWorld();
  }

  private changed() {
    this.update();
    this.onChange();
  }

  /** World units per screen pixel at a point (or at the target depth). */
  worldPerPixel(at?: Vector3): number {
    if (this.useOrtho) return (2 * this.distance * Math.tan(((FOV / 2) * Math.PI) / 180)) / this.height;
    let depth = this.distance;
    if (at) {
      const dir = this.viewDir();
      depth = Math.max(at.clone().sub(this.persp.position).dot(dir.negate()), 1e-6);
    }
    return (2 * depth * Math.tan(((FOV / 2) * Math.PI) / 180)) / this.height;
  }

  /** Ray (origin, direction) through a canvas pixel. */
  ray(px: number, py: number): { o: Vector3; d: Vector3 } {
    const ndc = new Vector2((px / this.width) * 2 - 1, -(py / this.height) * 2 + 1);
    const cam = this.camera;
    if (this.useOrtho) {
      const o = new Vector3(ndc.x, ndc.y, -1).unproject(cam);
      const d = new Vector3(0, 0, -1).applyQuaternion(this.quat);
      return { o, d };
    }
    const o = this.persp.position.clone();
    const d = new Vector3(ndc.x, ndc.y, 0.5).unproject(cam).sub(o).normalize();
    return { o, d };
  }

  /** Intersection of the pixel ray with the plane through `p` facing the camera. */
  pointOnViewPlane(px: number, py: number, through = this.target): Vector3 {
    const { o, d } = this.ray(px, py);
    const n = this.viewDir();
    const denom = d.dot(n);
    if (Math.abs(denom) < 1e-12) return through.clone();
    const t = through.clone().sub(o).dot(n) / denom;
    return o.addScaledVector(d, t);
  }

  project(p: Vector3): { x: number; y: number; behind: boolean } {
    const v = p.clone().project(this.camera);
    return { x: ((v.x + 1) / 2) * this.width, y: ((1 - v.y) / 2) * this.height, behind: v.z > 1 };
  }

  orbit(dx: number, dy: number, pivot?: Vector3) {
    this.stopAnim();
    // orbiting away from a straight-on view returns to the normal projection
    if (this.flat && !this.flatLocked) {
      this.flat = false;
      this.changed();
    }
    const k = 0.0065;
    // copy: the pivot may be the target itself, which is modified below
    const p = (pivot ?? this.target).clone();
    const right = new Vector3(1, 0, 0).applyQuaternion(this.quat);
    // limit pitch so the eye never passes over the poles
    const dir = this.viewDir();
    // Elevation of the eye above the XY plane. Rotating the camera by +a about
    // its own right axis LOWERS the eye by a, so the rotation is -delta.
    const elev = Math.asin(Math.max(-1, Math.min(1, dir.z)));
    const maxE = Math.PI / 2 - 1e-3;
    // grab metaphor: dragging down reveals more of the top
    const delta = Math.max(-maxE - elev, Math.min(maxE - elev, dy * k));
    const up = new Vector3(0, 1, 0).applyQuaternion(this.quat);
    const yawAxis = up.z >= -1e-6 ? Z : Z.clone().negate();
    const q = new Quaternion().setFromAxisAngle(yawAxis, -dx * k).multiply(new Quaternion().setFromAxisAngle(right, -delta));
    const eye = this.target.clone().addScaledVector(dir, this.distance);
    eye.sub(p).applyQuaternion(q).add(p);
    this.target.sub(p).applyQuaternion(q).add(p);
    this.quat.premultiply(q).normalize();
    this.distance = eye.distanceTo(this.target);
    this.changed();
  }

  pan(dx: number, dy: number, at?: Vector3) {
    this.stopAnim();
    const wpp = this.worldPerPixel(at);
    const right = new Vector3(1, 0, 0).applyQuaternion(this.quat);
    const up = new Vector3(0, 1, 0).applyQuaternion(this.quat);
    this.target.addScaledVector(right, -dx * wpp).addScaledVector(up, dy * wpp);
    this.changed();
  }

  /** Zoom by factor (<1 zooms in) keeping `anchor` fixed on screen. */
  zoom(factor: number, anchor?: Vector3) {
    this.stopAnim();
    const nd = Math.min(1e6, Math.max(1e-3, this.distance * factor));
    const f = nd / this.distance;
    if (anchor) this.target.sub(anchor).multiplyScalar(f).add(anchor);
    this.distance = nd;
    this.changed();
  }

  setProjection(ortho: boolean) {
    this.preferOrtho = ortho;
    this.changed();
  }

  setFlat(flat: boolean, locked = this.flatLocked) {
    this.flatLocked = locked;
    if (this.flat === flat) return;
    this.flat = flat;
    this.changed();
  }

  stopAnim() {
    this.anim = null;
  }

  get animating() {
    return !!this.anim;
  }

  animateTo(opts: { quat?: Quaternion; target?: Vector3; distance?: number }, ms = 320) {
    this.anim = {
      t0: performance.now(),
      ms,
      q0: this.quat.clone(),
      q1: (opts.quat ?? this.quat).clone(),
      p0: this.target.clone(),
      p1: (opts.target ?? this.target).clone(),
      d0: this.distance,
      d1: opts.distance ?? this.distance,
    };
    this.onChange();
  }

  /** Advance animation; returns true while animating. */
  tick(now = performance.now()): boolean {
    const a = this.anim;
    if (!a) return false;
    let t = Math.min(1, (now - a.t0) / a.ms);
    t = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
    this.quat.slerpQuaternions(a.q0, a.q1, t);
    this.target.lerpVectors(a.p0, a.p1, t);
    this.distance = Math.exp(Math.log(a.d0) + (Math.log(a.d1) - Math.log(a.d0)) * t);
    this.update();
    if (t >= 1) this.anim = null;
    return true;
  }

  fitDistance(sphere: Sphere): number {
    const aspect = this.width / this.height;
    const fovV = (FOV * Math.PI) / 180;
    const fovH = 2 * Math.atan(Math.tan(fovV / 2) * aspect);
    const r = Math.max(sphere.radius, 0.5);
    return (r / Math.sin(Math.min(fovV, fovH) / 2)) * 1.08;
  }

  fit(box: Box3 | null, opts: { quat?: Quaternion; animate?: boolean } = {}) {
    const b = box && !box.isEmpty() ? box : new Box3(new Vector3(-50, -50, -50), new Vector3(50, 50, 50));
    const sphere = b.getBoundingSphere(new Sphere());
    const distance = this.fitDistance(sphere);
    if (opts.animate === false) {
      this.quat.copy(opts.quat ?? this.quat);
      this.target.copy(sphere.center);
      this.distance = distance;
      this.changed();
    } else this.animateTo({ quat: opts.quat, target: sphere.center, distance });
  }

  setView(v: ViewName, box: Box3 | null) {
    this.fit(box, { quat: viewQuat(v) });
  }
}
