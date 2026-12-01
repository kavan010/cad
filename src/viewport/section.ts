import {
  AlwaysStencilFunc,
  BackSide,
  DecrementWrapStencilOp,
  DoubleSide,
  FrontSide,
  Group,
  IncrementWrapStencilOp,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  NotEqualStencilFunc,
  PlaneGeometry,
  ReplaceStencilOp,
  Vector3,
  type BufferGeometry,
  type Plane,
} from 'three';

// Section view: bodies are clipped by a plane and the cut is capped with a
// solid face using the stencil buffer (count back minus front faces behind
// the plane: non-zero means "inside material").

export class SectionLayer {
  readonly group = new Group();

  clear() {
    for (const o of [...this.group.children]) {
      const m = o as Mesh;
      (m.material as MeshBasicMaterial).dispose();
      if (m.userData.ownGeom) m.geometry.dispose();
      this.group.remove(o);
    }
  }

  sync(plane: Plane | null, geoms: BufferGeometry[], center: Vector3, size: number, capColor: number) {
    this.clear();
    if (!plane) return;
    const base = { depthWrite: false, depthTest: false, colorWrite: false, stencilWrite: true, stencilFunc: AlwaysStencilFunc, clippingPlanes: [plane] };
    for (const g of geoms) {
      const back = new MeshBasicMaterial({ ...base, side: BackSide, stencilFail: IncrementWrapStencilOp, stencilZFail: IncrementWrapStencilOp, stencilZPass: IncrementWrapStencilOp });
      const front = new MeshBasicMaterial({ ...base, side: FrontSide, stencilFail: DecrementWrapStencilOp, stencilZFail: DecrementWrapStencilOp, stencilZPass: DecrementWrapStencilOp });
      const mb = new Mesh(g, back);
      const mf = new Mesh(g, front);
      mb.renderOrder = mf.renderOrder = 1;
      this.group.add(mb, mf);
    }
    const capMat = new MeshStandardMaterial({
      color: capColor,
      metalness: 0.05,
      roughness: 0.7,
      side: DoubleSide,
      stencilWrite: true,
      stencilRef: 0,
      stencilFunc: NotEqualStencilFunc,
      stencilFail: ReplaceStencilOp,
      stencilZFail: ReplaceStencilOp,
      stencilZPass: ReplaceStencilOp,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
    });
    const cap = new Mesh(new PlaneGeometry(size, size), capMat);
    cap.userData.ownGeom = true;
    const on = plane.projectPoint(center, new Vector3());
    cap.position.copy(on);
    cap.lookAt(on.clone().add(plane.normal));
    cap.renderOrder = 1.1;
    cap.onAfterRender = (r) => r.clearStencil();
    this.group.add(cap);
  }
}
