import {
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  ConeGeometry,
  CylinderGeometry,
  DoubleSide,
  EdgesGeometry,
  Group,
  LineBasicMaterial,
  LineSegments,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  Quaternion,
  RingGeometry,
  Vector3,
  type Material,
  type Object3D,
} from 'three';
import type { V3 } from '../core/math';
import type { BodyMesh } from '../kernel/protocol';
import type { ComponentInterfaces } from '../library/types';

// Placement ghost (translucent component following the cursor) and the
// interface markers (mounting holes, connectors, shafts, keep-outs) shown for
// selected components.

const m4 = (xf: number[]) => new Matrix4().set(xf[0], xf[1], xf[2], xf[3], xf[4], xf[5], xf[6], xf[7], xf[8], xf[9], xf[10], xf[11], 0, 0, 0, 1);

function disposeTree(o: Object3D) {
  o.traverse((c) => {
    const m = c as Mesh;
    m.geometry?.dispose();
    const mat = m.material as Material | Material[] | undefined;
    if (Array.isArray(mat)) mat.forEach((x) => x.dispose());
    else mat?.dispose();
  });
}

export class GhostLayer {
  readonly group = new Group();
  private inner = new Group();
  private partsRef: unknown = null;

  constructor() {
    this.group.add(this.inner);
    this.group.visible = false;
    this.inner.matrixAutoUpdate = false;
    this.group.renderOrder = 30;
  }

  setParts(parts: { mesh: BodyMesh; color: string | null }[] | null, invalid = false) {
    if (parts === this.partsRef && !invalid) return;
    this.partsRef = parts;
    for (const c of [...this.inner.children]) {
      this.inner.remove(c);
      disposeTree(c);
    }
    if (!parts) return;
    for (const p of parts) {
      const g = new BufferGeometry();
      g.setAttribute('position', new BufferAttribute(p.mesh.positions, 3));
      g.setAttribute('normal', new BufferAttribute(p.mesh.normals, 3));
      g.setIndex(new BufferAttribute(p.mesh.indices, 1));
      const mat = new MeshStandardMaterial({ color: p.color ?? '#9fb6d6', transparent: true, opacity: 0.55, roughness: 0.5, metalness: 0.1, depthWrite: false, side: DoubleSide });
      const mesh = new Mesh(g, mat);
      mesh.renderOrder = 30;
      this.inner.add(mesh);
      if (p.mesh.edgePositions.length) {
        const eg = new BufferGeometry();
        eg.setAttribute('position', new BufferAttribute(p.mesh.edgePositions, 3));
        const edges = new LineSegments(eg, new LineBasicMaterial({ color: 0x2f7fe6, transparent: true, opacity: 0.9, depthTest: false }));
        edges.renderOrder = 31;
        this.inner.add(edges);
      }
    }
  }

  setTransform(xf: number[] | null) {
    if (!xf) {
      this.group.visible = false;
      return;
    }
    this.group.visible = this.inner.children.length > 0;
    this.inner.matrix.copy(m4(xf));
    this.inner.matrixWorldNeedsUpdate = true;
  }

  clear() {
    this.setParts(null);
    this.group.visible = false;
  }
}

const v = (p: V3) => new Vector3(p[0], p[1], p[2]);

export class InterfaceLayer {
  readonly group = new Group();
  private key = '';

  /** Rebuild markers; `key` avoids rebuilding when nothing changed. */
  set(list: ComponentInterfaces[], key: string, scale: number) {
    if (key === this.key) return;
    this.key = key;
    for (const c of [...this.group.children]) {
      this.group.remove(c);
      disposeTree(c);
    }
    const s = Math.max(0.5, scale);
    const holeMat = new MeshBasicMaterial({ color: 0x19c37d, side: DoubleSide, transparent: true, opacity: 0.95, depthTest: false });
    const axisMat = new LineBasicMaterial({ color: 0x19c37d, depthTest: false, transparent: true, opacity: 0.8 });
    const connMat = new MeshBasicMaterial({ color: 0xff9b2f, depthTest: false, transparent: true, opacity: 0.95 });
    const shaftMat = new LineBasicMaterial({ color: 0xb36bff, depthTest: false });
    const keepMat = new LineBasicMaterial({ color: 0xff5c7a, transparent: true, opacity: 0.7, depthTest: false });
    const up = new Vector3(0, 1, 0);
    for (const ifs of list) {
      for (const h of ifs.holes ?? []) {
        const n = v(h.axis).normalize();
        const ring = new Mesh(new RingGeometry(h.d / 2, h.d / 2 + Math.max(0.25, s * 0.05), 32), holeMat);
        ring.position.copy(v(h.p));
        ring.quaternion.copy(new Quaternion().setFromUnitVectors(new Vector3(0, 0, 1), n));
        ring.renderOrder = 40;
        this.group.add(ring);
        const g = new BufferGeometry().setFromPoints([v(h.p).addScaledVector(n, -Math.max(2, s * 0.6)), v(h.p).addScaledVector(n, Math.max(3, h.depth ?? s))]);
        const line = new LineSegments(g, axisMat);
        line.renderOrder = 40;
        this.group.add(line);
      }
      for (const c of ifs.connectors ?? []) {
        const d = v(c.dir).normalize();
        const len = Math.max(3, s * 0.9);
        const cone = new Mesh(new ConeGeometry(len * 0.18, len * 0.45, 16), connMat);
        cone.position.copy(v(c.p).addScaledVector(d, len * 0.75));
        cone.quaternion.copy(new Quaternion().setFromUnitVectors(up, d));
        const stem = new Mesh(new CylinderGeometry(len * 0.04, len * 0.04, len * 0.6, 8), connMat);
        stem.position.copy(v(c.p).addScaledVector(d, len * 0.3));
        stem.quaternion.copy(cone.quaternion);
        cone.renderOrder = stem.renderOrder = 40;
        this.group.add(cone, stem);
      }
      for (const sh of ifs.shafts ?? []) {
        const a = v(sh.axis).normalize();
        const g = new BufferGeometry().setFromPoints([v(sh.p).addScaledVector(a, -2), v(sh.p).addScaledVector(a, sh.length + 4)]);
        const line = new LineSegments(g, shaftMat);
        line.renderOrder = 40;
        this.group.add(line);
      }
      for (const k of ifs.clearances ?? []) {
        const size = new Vector3(k.max[0] - k.min[0], k.max[1] - k.min[1], k.max[2] - k.min[2]);
        if (size.x <= 0 || size.y <= 0 || size.z <= 0) continue;
        const box = new LineSegments(new EdgesGeometry(new BoxGeometry(size.x, size.y, size.z)), keepMat);
        box.position.set((k.min[0] + k.max[0]) / 2, (k.min[1] + k.max[1]) / 2, (k.min[2] + k.max[2]) / 2);
        box.renderOrder = 39;
        this.group.add(box);
      }
    }
  }
}
