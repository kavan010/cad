import { featureDependencies } from '../doc/factory';
import { activeCount } from '../doc/types';
import type { LineageRequest, LineageResult } from './protocol';
import type { Regenerator } from './regen';
import type { ModelState } from './model';

// Which features make a body: used to copy bodies *with* their feature history.

const versions = (st: ModelState) => new Map(st.bodies.map((b) => [b.id, b.version]));

export function lineage(regen: Regenerator, req: LineageRequest): LineageResult {
  const steps: { fid: string; before: Map<string, string>; after: Map<string, string> }[] = [];
  regen.evaluate({ doc: req.doc }, (f, before, after) => steps.push({ fid: f.id, before: versions(before), after: versions(after) }));
  const need = new Set(req.bodies);
  const feats = new Set<string>();
  for (let i = steps.length - 1; i >= 0; i--) {
    const st = steps[i];
    const touched = [...need].filter((id) => st.after.has(id) && st.before.get(id) !== st.after.get(id));
    if (!touched.length) continue;
    feats.add(st.fid);
    // bodies consumed here (joined / combined into the result) are part of its history
    for (const id of st.before.keys()) if (!st.after.has(id)) need.add(id);
    // split results ("<base>~<feature>.<k>") come from their base body
    for (const id of touched) if (id.includes('~')) need.add(id.split('~')[0]);
  }
  // close over references: sketches, planes, features named by face references
  const byId = new Map(req.doc.features.map((f) => [f.id, f]));
  const queue = [...feats];
  while (queue.length) {
    const f = byId.get(queue.pop()!);
    if (!f) continue;
    for (const d of featureDependencies(f)) {
      if (!feats.has(d) && byId.has(d)) {
        feats.add(d);
        queue.push(d);
      }
    }
  }
  const active = req.doc.features.slice(0, activeCount(req.doc));
  const features = active.filter((f) => feats.has(f.id)).map((f) => f.id);
  // does the reduced history reproduce exactly the requested bodies?
  const sub = { ...req.doc, features: active.filter((f) => feats.has(f.id)), marker: null };
  const { state } = regen.evaluate({ doc: sub });
  const ids = new Set(state.bodies.map((b) => b.id));
  const extra = [...ids].filter((id) => !req.bodies.includes(id));
  const exact = !extra.length && req.bodies.every((id) => ids.has(id));
  return { features, exact, extra };
}
