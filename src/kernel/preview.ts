import type { V3 } from '../core/math';
import { cloneMesh, meshBody } from './mesh';
import { bodyBBox } from './naming';
import type { ComponentMeshRequest, ComponentMeshResult } from './protocol';
import { Regenerator } from './regen';

// Component preview meshes (library thumbnails, the placement ghost).

export function componentMesh(req: ComponentMeshRequest): ComponentMeshResult {
  const regen = new Regenerator();
  try {
    const f = { ...req.feature, placement: { pos: [0, 0, 0] as V3, rot: [0, 0, 0] as V3 }, parent: null };
    const doc = { schema: 1 as const, id: 'preview', name: 'preview', units: 'mm' as const, features: [f], marker: null, bodies: {}, originVisible: false, counters: {}, created: 0, modified: 0 };
    const { state, status } = regen.evaluate({ doc });
    const lo: V3 = [Infinity, Infinity, Infinity];
    const hi: V3 = [-Infinity, -Infinity, -Infinity];
    const parts = state.bodies.map((b) => {
      const bb = bodyBBox(b);
      for (let k = 0; k < 3; k++) {
        lo[k] = Math.min(lo[k], bb[0][k]);
        hi[k] = Math.max(hi[k], bb[1][k]);
      }
      return { name: b.name, color: b.color ?? null, mesh: cloneMesh(meshBody(b)) };
    });
    if (!parts.length) {
      lo.fill(0);
      hi.fill(0);
    }
    return { parts, bbox: [lo, hi], status: status[f.id] ?? { state: 'ok' } };
  } finally {
    regen.reset();
  }
}
