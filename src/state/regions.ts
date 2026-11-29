import { curvesFromSketch } from '../sketch/geom';
import { buildArrangement, matchProfile, type Arrangement, type Region } from '../sketch/regions';
import type { SketchData } from '../sketch/types';
import type { ProfileRef } from '../doc/types';

// Main-thread cache of sketch arrangements (profiles), keyed by data identity.
const cache = new WeakMap<SketchData, Arrangement>();

export function arrangementOf(data: SketchData): Arrangement {
  let a = cache.get(data);
  if (!a) {
    a = buildArrangement(curvesFromSketch(data));
    cache.set(data, a);
  }
  return a;
}

export function profileRefOf(sketchId: string, r: Region): ProfileRef {
  return { sketch: sketchId, curves: r.curves, holes: r.holeCurves, pt: r.pt };
}

export function regionForRef(data: SketchData, ref: ProfileRef): Region | null {
  return matchProfile(arrangementOf(data).regions, ref);
}
