import { castDraft, type Draft } from 'immer';
import { dot3, frameOnPlane, ORIGIN_FRAMES, worldToFrame, type Frame, type V2, type V3 } from '../core/math';
import { activeCount, type AxisRef, type CadDocument, type FaceRef, type Feature, type PlaneRef, type SketchFeature } from '../doc/types';
import type { EdgeInfo, FaceInfo, FeatureStatus } from '../kernel/protocol';
import type { EdgeRef } from '../sketch/types';
import { commit, onRegenError, scheduleRegen } from '../state/doc';
import { componentBodyIds, componentFamilyIds } from '../state/components';
import { getState, setState, store, type BodyView, type RegenView, type SelItem } from '../state/store';

// ---------------------------------------------------------------------------
// Shared helpers for agent tools: resolving references against the live
// document, committing changes through the normal undo history, waiting for
// the kernel, and rolling back a step whose feature failed to build.
// ---------------------------------------------------------------------------

export class ToolError extends Error {}

export const r3 = (v: number) => Math.round(v * 1000) / 1000;
export const rv = (v: readonly number[]) => v.map(r3);
export const DEG = Math.PI / 180;
export const deg = (rad: number) => r3(rad / DEG);

export function doc(): CadDocument {
  const d = getState().doc;
  if (!d) throw new ToolError('No design is open');
  return d;
}

export function regen(): RegenView {
  const r = getState().regen;
  if (!r) throw new ToolError('The model has not been built yet');
  return r;
}

export const isCurrent = () => {
  const s = getState();
  return !!s.regen && s.regen.forDoc === s.doc && !s.regenBusy;
};

/** Wait until the kernel has rebuilt the current document. */
export function awaitRegen(timeoutMs = 90000): Promise<RegenView> {
  return new Promise((resolve, reject) => {
    let done = false;
    let stalled: ReturnType<typeof setTimeout> | null = null;
    const finish = (err: Error | null) => {
      if (done) return;
      done = true;
      unsub();
      offErr();
      clearTimeout(timer);
      if (stalled) clearTimeout(stalled);
      if (err) reject(err);
      else resolve(getState().regen!);
    };
    const check = () => {
      const s = getState();
      if (s.kernelState === 'error') return finish(new ToolError('The geometry kernel failed to load'));
      if (isCurrent()) return finish(null);
      // nothing running but the view is stale (e.g. a superseded request): kick it once more
      if (!s.regenBusy && s.kernelState === 'ready' && !stalled) {
        stalled = setTimeout(() => {
          stalled = null;
          if (!isCurrent() && !getState().regenBusy) scheduleRegen();
        }, 400);
      }
    };
    const unsub = store.subscribe(check);
    const offErr = onRegenError((e) => finish(new ToolError(`The kernel failed to rebuild the model: ${e.message}`)));
    const timer = setTimeout(() => finish(new ToolError('Timed out waiting for the model to rebuild')), timeoutMs);
    check();
  });
}

interface Snapshot {
  doc: CadDocument;
  past: ReturnType<typeof getState>['past'];
  future: ReturnType<typeof getState>['future'];
}

function snapshot(): Snapshot {
  const s = getState();
  return { doc: s.doc!, past: s.past, future: s.future };
}

/** Undo a step without leaving a trace in the history. */
export async function rollback(snap: Snapshot) {
  setState({ doc: snap.doc, past: snap.past, future: snap.future, saveState: 'dirty' });
  scheduleRegen();
  await awaitRegen().catch(() => undefined);
}

/** Label prefix for history entries made by the agent. */
export const AI_LABEL = 'AI: ';

type CommitObserver = (prev: CadDocument, next: CadDocument) => void;
let commitObserver: CommitObserver | null = null;
/** The change set (txn.ts) records every successful agent step. */
export function setCommitObserver(fn: CommitObserver | null) {
  commitObserver = fn;
}

export interface ChangeOutcome {
  /** Statuses of the watched features after the rebuild. */
  statuses: Record<string, FeatureStatus | undefined>;
  before: RegenView | null;
  after: RegenView;
}

/**
 * Commit one change through the normal history, wait for the rebuild and
 * report the watched features. A watched feature that ends in an error is
 * rolled back (the design never keeps a broken step) and a ToolError thrown.
 */
export async function change(
  label: string,
  recipe: (d: Draft<CadDocument>) => void,
  watch: string[] = [],
  opts: { keepOnError?: boolean; /** Return a message to reject (roll back) the result. */ check?: (o: ChangeOutcome) => string | null } = {},
): Promise<ChangeOutcome> {
  doc();
  if (getState().kernelState !== 'ready') await awaitRegen();
  const before = getState().regen;
  const snap = snapshot();
  leaveInteractiveModes();
  commit(AI_LABEL + label, recipe);
  const committed = getState().doc!;
  if (committed === snap.doc) throw new ToolError('Nothing changed');
  const after = await awaitRegen();
  const statuses: Record<string, FeatureStatus | undefined> = {};
  for (const id of watch) statuses[id] = after.status[id];
  const failed = watch.map((id) => [id, after.status[id]] as const).find(([, st]) => st?.state === 'error');
  if (failed && !opts.keepOnError) {
    const f = after.forDoc.features.find((x) => x.id === failed[0]);
    await rollback(snap);
    throw new ToolError(`${f?.name ?? failed[0]} failed to build: ${failed[1]?.message ?? 'unknown error'}. The step was not applied.`);
  }
  const outcome = { statuses, before, after };
  const reject = opts.check?.(outcome);
  if (reject) {
    await rollback(snap);
    throw new ToolError(reject);
  }
  commitObserver?.(snap.doc, committed);
  return outcome;
}

/** Leave sketch / feature / placement sessions so the agent edits a clean model state. */
export function leaveInteractiveModes() {
  const s = getState();
  if (s.feature || s.sketch || s.placing || s.mode.kind !== 'model' || s.transforming) {
    setState({ feature: null, sketch: null, placing: null, transforming: null, mode: { kind: 'model' }, planePick: null, hint: '' });
    scheduleRegen();
  }
}

/** Insert features at the timeline marker (like the ribbon does). */
export function insertFeatures(d: Draft<CadDocument>, fs: Feature[]) {
  const at = activeCount(d as CadDocument);
  d.features.splice(at, 0, ...fs.map((f) => castDraft(f)));
  if (d.marker !== null) d.marker = at + fs.length;
}

// ---------- reporting ----------

export function statusText(st: FeatureStatus | undefined): string {
  if (!st) return 'not evaluated';
  return st.state + (st.message ? `: ${st.message}` : '');
}

/** What happened to the bodies between two rebuilds (compact, for the model). */
export function bodyDelta(before: RegenView | null, after: RegenView): Record<string, unknown> {
  const prev = new Map((before?.bodies ?? []).map((b) => [b.id, b]));
  const next = new Map(after.bodies.map((b) => [b.id, b]));
  const added = after.bodies.filter((b) => !prev.has(b.id)).map(bodyBrief);
  const removed = [...prev.values()].filter((b) => !next.has(b.id)).map((b) => ({ id: b.id, name: b.name }));
  const changed = after.bodies
    .filter((b) => prev.has(b.id) && prev.get(b.id)!.version !== b.version)
    .map((b) => {
      const p = prev.get(b.id)!;
      return { id: b.id, name: b.name, volume: `${r3(p.volume)} → ${r3(b.volume)} mm³`, size: `${sizeOf(p).map(r3).join('×')} → ${sizeOf(b).map(r3).join('×')}` };
    });
  const out: Record<string, unknown> = {};
  if (added.length) out.added = added;
  if (changed.length) out.changed = changed;
  if (removed.length) out.removed = removed;
  if (!added.length && !changed.length && !removed.length) out.note = 'No body geometry changed';
  return out;
}

export const sizeOf = (b: { bbox: [V3, V3] }): V3 => [b.bbox[1][0] - b.bbox[0][0], b.bbox[1][1] - b.bbox[0][1], b.bbox[1][2] - b.bbox[0][2]];

export function bodyBrief(b: BodyView) {
  return { id: b.id, name: b.name, size: rv(sizeOf(b)), min: rv(b.bbox[0]), max: rv(b.bbox[1]), volume: r3(b.volume), ...(b.comp ? { component: b.comp.split(':')[0] } : {}) };
}

// ---------- features ----------

export function findFeature(ref: string): Feature | null {
  const d = doc();
  const r = ref.trim();
  return d.features.find((f) => f.id === r) ?? d.features.find((f) => f.name.toLowerCase() === r.toLowerCase()) ?? null;
}

export function resolveFeature(ref: unknown): Feature {
  if (typeof ref !== 'string' || !ref) throw new ToolError('A feature id or name is required');
  const f = findFeature(ref);
  if (!f) throw new ToolError(`No feature "${ref}". Features: ${doc().features.map((x) => `${x.name} (${x.id})`).join(', ') || 'none'}`);
  return f;
}

export function resolveSketch(ref: unknown): SketchFeature {
  const f = resolveFeature(ref);
  if (f.type !== 'sketch') throw new ToolError(`${f.name} is a ${f.type}, not a sketch`);
  return f;
}

// ---------- bodies ----------

function allBodies(): BodyView[] {
  return regen().bodies;
}

export function selectedBodyIds(): string[] {
  const s = getState();
  const out = new Set<string>();
  for (const it of s.selection) {
    if (it.kind === 'body' || it.kind === 'face' || it.kind === 'edge' || it.kind === 'vertex') out.add(it.body);
    if (it.kind === 'feature') {
      const f = s.doc?.features.find((x) => x.id === it.id);
      if (f?.type === 'component') componentBodyIds(f.id).forEach((b) => out.add(b));
      else if (f) allBodies().filter((b) => b.creator === f.id || b.id === f.id).forEach((b) => out.add(b.id));
    }
  }
  return [...out];
}

/** One body by id or name. */
export function resolveBody(ref: unknown): BodyView {
  if (ref === 'selected') {
    const ids = selectedBodyIds();
    if (!ids.length) throw new ToolError('Nothing is selected');
    return allBodies().find((b) => b.id === ids[0])!;
  }
  if (typeof ref !== 'string' || !ref) throw new ToolError('A body id or name is required');
  const bs = allBodies();
  const r = ref.trim();
  const b = bs.find((x) => x.id === r) ?? bs.find((x) => x.name.toLowerCase() === r.toLowerCase());
  if (b) return b;
  // a feature that created exactly one body, or a single-body component
  const f = findFeature(r);
  if (f) {
    const ids = f.type === 'component' ? componentBodyIds(f.id) : bs.filter((x) => x.creator === f.id).map((x) => x.id);
    if (ids.length === 1) return bs.find((x) => x.id === ids[0])!;
    if (ids.length > 1) throw new ToolError(`"${ref}" has ${ids.length} bodies (${ids.join(', ')}); name one`);
  }
  throw new ToolError(`No body "${ref}". Bodies: ${bs.map((x) => `${x.name} (${x.id})`).join(', ') || 'none'}`);
}

/** Bodies from ids / names / component ids / "selected". */
export function resolveBodyIds(refs: unknown): string[] {
  const list = refs === 'selected' ? ['selected'] : Array.isArray(refs) ? refs : typeof refs === 'string' ? [refs] : null;
  if (!list || !list.length) throw new ToolError('At least one body is required');
  const out = new Set<string>();
  const bs = allBodies();
  for (const r of list) {
    if (r === 'selected') {
      const ids = selectedBodyIds();
      if (!ids.length) throw new ToolError('Nothing is selected');
      ids.forEach((x) => out.add(x));
      continue;
    }
    if (typeof r !== 'string') throw new ToolError('Body references must be strings');
    const f = findFeature(r);
    if (f?.type === 'component') {
      const ids = componentBodyIds(f.id);
      if (!ids.length) throw new ToolError(`Component ${f.name} has no bodies`);
      ids.forEach((x) => out.add(x));
      continue;
    }
    if (f && !bs.some((b) => b.id === r || b.name.toLowerCase() === r.toLowerCase())) {
      const ids = bs.filter((x) => x.creator === f.id).map((x) => x.id);
      if (ids.length) {
        ids.forEach((x) => out.add(x));
        continue;
      }
    }
    out.add(resolveBody(r).id);
  }
  return [...out];
}

// ---------- components ----------

export function resolveComponent(ref: unknown): Extract<Feature, { type: 'component' }> {
  if (ref === 'selected') {
    const s = getState();
    for (const it of s.selection) {
      if (it.kind === 'feature') {
        const f = s.doc?.features.find((x) => x.id === it.id);
        if (f?.type === 'component') return f;
      }
      if (it.kind === 'body' || it.kind === 'face' || it.kind === 'edge') {
        const comp = allBodies().find((b) => b.id === it.body)?.comp?.split(':')[0];
        const f = comp ? s.doc?.features.find((x) => x.id === comp) : null;
        if (f?.type === 'component') return f;
      }
    }
    throw new ToolError('No component is selected');
  }
  const f = typeof ref === 'string' ? findFeature(ref) : null;
  if (f?.type === 'component') return f;
  // a body of a component
  if (typeof ref === 'string') {
    const b = allBodies().find((x) => x.id === ref || x.name.toLowerCase() === ref.toLowerCase());
    const cid = b?.comp?.split(':')[0];
    const cf = cid ? doc().features.find((x) => x.id === cid) : null;
    if (cf?.type === 'component') return cf;
  }
  const comps = doc().features.filter((x) => x.type === 'component');
  throw new ToolError(`No component "${String(ref)}". Components: ${comps.map((c) => `${c.name} (${c.id})`).join(', ') || 'none'}`);
}

export function componentBox(fid: string): [V3, V3] | null {
  const ids = new Set(componentBodyIds(fid));
  const bs = allBodies().filter((b) => ids.has(b.id));
  if (!bs.length) return null;
  return [[0, 1, 2].map((k) => Math.min(...bs.map((b) => b.bbox[0][k]))) as V3, [0, 1, 2].map((k) => Math.max(...bs.map((b) => b.bbox[1][k]))) as V3];
}

export const familyOf = componentFamilyIds;

// ---------- faces ----------

export interface FaceHit {
  body: BodyView;
  index: number;
  info: FaceInfo;
  ref: FaceRef;
}

const DIRS: Record<string, V3> = { '+X': [1, 0, 0], '-X': [-1, 0, 0], '+Y': [0, 1, 0], '-Y': [0, -1, 0], '+Z': [0, 0, 1], '-Z': [0, 0, -1] };
export const dirVec = (d: string): V3 => {
  const v = DIRS[d];
  if (!v) throw new ToolError(`Direction must be one of ${Object.keys(DIRS).join(', ')}`);
  return v;
};

function faceRefFor(b: BodyView, index: number, pt?: V3): FaceRef {
  const fi = b.mesh.faces[index];
  return { name: fi.name, pt: pt ?? facePoint(b, index), ...(fi.normal ? { n: fi.normal } : {}) };
}

/** A point that lies on the face (centroid of its largest triangle). */
export function facePoint(b: BodyView, index: number): V3 {
  const fi = b.mesh.faces[index];
  const P = b.mesh.positions;
  const I = b.mesh.indices;
  let best = -1;
  let out: V3 = fi.center;
  for (let k = fi.start; k < fi.start + fi.count; k += 3) {
    const a = I[k] * 3,
      bb = I[k + 1] * 3,
      c = I[k + 2] * 3;
    const ux = P[bb] - P[a],
      uy = P[bb + 1] - P[a + 1],
      uz = P[bb + 2] - P[a + 2];
    const vx = P[c] - P[a],
      vy = P[c + 1] - P[a + 1],
      vz = P[c + 2] - P[a + 2];
    const area = Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
    if (area > best) {
      best = area;
      out = [(P[a] + P[bb] + P[c]) / 3, (P[a + 1] + P[bb + 1] + P[c + 1]) / 3, (P[a + 2] + P[bb + 2] + P[c + 2]) / 3];
    }
  }
  return out;
}

function bodiesForFace(ref: string): BodyView[] {
  const f = findFeature(ref);
  if (f?.type === 'component') {
    const ids = new Set(componentBodyIds(f.id));
    return allBodies().filter((b) => ids.has(b.id));
  }
  return [resolveBody(ref)];
}

export function resolveFace(sel: unknown): FaceHit {
  if (sel === 'selected') {
    const it = getState().selection.find((x) => x.kind === 'face') as Extract<SelItem, { kind: 'face' }> | undefined;
    if (!it) throw new ToolError('No face is selected');
    const b = allBodies().find((x) => x.id === it.body);
    if (!b) throw new ToolError('The selected face no longer exists');
    return { body: b, index: it.index, info: b.mesh.faces[it.index], ref: faceRefFor(b, it.index, it.point) };
  }
  if (!sel || typeof sel !== 'object') throw new ToolError('A face is "selected" or {body, index | direction | near}');
  const q = sel as { body: string; index?: number; direction?: string; near?: V3; type?: string };
  const bodies = bodiesForFace(q.body);
  if (q.index !== undefined) {
    const b = bodies[0];
    if (!b.mesh.faces[q.index]) throw new ToolError(`${b.name} has faces 0..${b.mesh.faces.length - 1}; there is no face ${q.index}`);
    return { body: b, index: q.index, info: b.mesh.faces[q.index], ref: faceRefFor(b, q.index) };
  }
  let cands: { b: BodyView; i: number; f: FaceInfo }[] = [];
  for (const b of bodies) b.mesh.faces.forEach((f, i) => cands.push({ b, i, f }));
  if (q.type) cands = cands.filter((c) => c.f.type === q.type);
  if (q.direction) {
    const d = dirVec(q.direction);
    cands = cands.filter((c) => c.f.type === 'plane' && c.f.normal && dot3(c.f.normal, d) > 0.999);
    if (!cands.length) throw new ToolError(`${q.body} has no planar face facing ${q.direction}`);
    if (!q.near) {
      // outermost along the direction, then the largest
      const key = (c: (typeof cands)[0]) => dot3(c.f.origin ?? c.f.center, d);
      const top = Math.max(...cands.map(key));
      cands = cands.filter((c) => key(c) > top - 1e-4).sort((a, b) => b.f.area - a.f.area);
    }
  }
  if (q.near) {
    const p = q.near;
    cands.sort((a, b) => Math.hypot(...(sub(a.f.center, p) as [number, number, number])) - Math.hypot(...(sub(b.f.center, p) as [number, number, number])));
  }
  if (!q.direction && !q.near && !q.type) throw new ToolError('Give index, direction, near or type to pick a face');
  const c = cands[0];
  if (!c) throw new ToolError(`No face of ${q.body} matches`);
  return { body: c.b, index: c.i, info: c.f, ref: faceRefFor(c.b, c.i) };
}

const sub = (a: readonly number[], b: readonly number[]) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];

/** Sketch frame of a planar face (same construction the kernel uses). */
export function faceFrame(f: FaceInfo): Frame {
  if (f.type !== 'plane' || !f.normal || !f.origin) throw new ToolError(`Face ${f.name} is not planar (${f.type})`);
  return frameOnPlane(f.origin, f.normal);
}

/** Bounds of a face in a frame's (u, v) coordinates. */
export function faceBoundsIn(b: BodyView, index: number, fr: Frame): { min: V2; max: V2 } {
  const fi = b.mesh.faces[index];
  const P = b.mesh.positions;
  const I = b.mesh.indices;
  const min: V2 = [Infinity, Infinity],
    max: V2 = [-Infinity, -Infinity];
  for (let k = fi.start; k < fi.start + fi.count; k++) {
    const i = I[k] * 3;
    const uv = worldToFrame(fr, [P[i], P[i + 1], P[i + 2]]);
    min[0] = Math.min(min[0], uv[0]);
    min[1] = Math.min(min[1], uv[1]);
    max[0] = Math.max(max[0], uv[0]);
    max[1] = Math.max(max[1], uv[1]);
  }
  return { min: rv(min) as V2, max: rv(max) as V2 };
}

// ---------- edges ----------

export interface EdgeHit {
  body: BodyView;
  index: number;
  info: EdgeInfo;
  ref: EdgeRef;
}

export function edgeKind(e: EdgeInfo): 'line' | 'circle' | 'arc' | 'other' {
  if (e.curve.type === 'line') return 'line';
  if (e.curve.type === 'circle') return e.curve.closed ? 'circle' : 'arc';
  return 'other';
}

const edgeHit = (b: BodyView, i: number): EdgeHit => ({ body: b, index: i, info: b.mesh.edges[i], ref: { faces: b.mesh.edges[i].name.split('|'), mid: b.mesh.edges[i].mid } });

export function resolveEdges(sel: unknown): EdgeHit[] {
  if (sel === 'selected') {
    const out: EdgeHit[] = [];
    for (const it of getState().selection) {
      const b = (it.kind === 'edge' || it.kind === 'face') && allBodies().find((x) => x.id === it.body);
      if (!b) continue;
      if (it.kind === 'edge') out.push(edgeHit(b, it.index));
      else b.mesh.edges.forEach((e, i) => e.faces.includes(it.index) && e.faces.length === 2 && out.push(edgeHit(b, i)));
    }
    if (!out.length) throw new ToolError('No edges or faces are selected');
    return dedupeEdges(out);
  }
  if (!sel || typeof sel !== 'object') throw new ToolError('Edges are "selected" or {body, …filters}');
  const q = sel as { body: string; indices?: number[]; of_face?: unknown; parallel_to?: 'X' | 'Y' | 'Z'; type?: string; near?: V3; all?: boolean };
  const bodies = bodiesForFace(q.body);
  let cands: EdgeHit[] = [];
  for (const b of bodies) b.mesh.edges.forEach((_, i) => cands.push(edgeHit(b, i)));
  const filtered = !!(q.indices || q.of_face || q.parallel_to || q.type || q.near);
  if (!filtered && !q.all) throw new ToolError('Give indices, of_face, parallel_to, type, near or all:true');
  if (q.indices) {
    const set = new Set(q.indices);
    const bad = q.indices.filter((i) => !bodies[0].mesh.edges[i]);
    if (bad.length) throw new ToolError(`${bodies[0].name} has edges 0..${bodies[0].mesh.edges.length - 1}; no edge ${bad.join(', ')}`);
    cands = cands.filter((c) => c.body === bodies[0] && set.has(c.index));
  }
  if (q.of_face) {
    const f = resolveFace(q.of_face);
    cands = cands.filter((c) => c.body.id === f.body.id && c.info.faces.includes(f.index));
  }
  if (q.parallel_to) {
    const d = dirVec('+' + q.parallel_to);
    cands = cands.filter((c) => {
      if (c.info.curve.type !== 'line') return false;
      const { a, b } = c.info.curve;
      const v = sub(b, a);
      const L = Math.hypot(v[0], v[1], v[2]);
      return L > 1e-9 && Math.abs(dot3(v as V3, d)) / L > 0.999;
    });
  }
  if (q.type) cands = cands.filter((c) => edgeKind(c.info) === q.type);
  if (q.near) {
    const p = q.near;
    cands.sort((a, b) => Math.hypot(...(sub(a.info.mid, p) as [number, number, number])) - Math.hypot(...(sub(b.info.mid, p) as [number, number, number])));
    cands = cands.slice(0, 1);
  }
  // seam / degenerate edges with a single face cannot be filleted meaningfully
  cands = cands.filter((c) => c.info.faces.length === 2 || !!q.indices);
  if (!cands.length) throw new ToolError(`No edges of ${q.body} match those filters`);
  return dedupeEdges(cands);
}

function dedupeEdges(list: EdgeHit[]): EdgeHit[] {
  const seen = new Set<string>();
  return list.filter((e) => {
    const k = `${e.body.id}:${e.index}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

// ---------- planes & axes ----------

export function resolvePlane(p: unknown): { ref: PlaneRef; frame: Frame | null; label: string } {
  if (p === 'XY' || p === 'XZ' || p === 'YZ') return { ref: { kind: 'origin', plane: p }, frame: ORIGIN_FRAMES[p], label: `${p} plane` };
  if (p && typeof p === 'object' && 'face' in p) {
    const f = resolveFace((p as { face: unknown }).face);
    const fr = faceFrame(f.info);
    return { ref: { kind: 'face', face: f.ref }, frame: fr, label: `face ${f.index} of ${f.body.name}` };
  }
  if (p && typeof p === 'object' && 'plane' in p) {
    const f = resolveFeature((p as { plane: string }).plane);
    if (f.type !== 'plane') throw new ToolError(`${f.name} is not a construction plane`);
    return { ref: { kind: 'plane', id: f.id }, frame: getState().regen?.planes[f.id] ?? null, label: f.name };
  }
  throw new ToolError('A plane is "XY" | "XZ" | "YZ" | {face} | {plane}');
}

export function resolveAxis(a: unknown): AxisRef {
  if (a === 'X' || a === 'Y' || a === 'Z') return { kind: 'world', axis: a };
  if (a && typeof a === 'object' && 'sketch' in a) {
    const q = a as { sketch: string; line: string };
    const sk = resolveSketch(q.sketch);
    const e = sk.data.entities[q.line];
    if (!e || e.type !== 'line') throw new ToolError(`${q.line} is not a line in ${sk.name}`);
    return { kind: 'sketchLine', sketch: sk.id, line: q.line };
  }
  if (a && typeof a === 'object' && 'edge' in a) {
    const es = resolveEdges((a as { edge: unknown }).edge);
    if (es.length !== 1) throw new ToolError(`The axis edge selector matched ${es.length} edges; it must match exactly one`);
    const k = edgeKind(es[0].info);
    if (k !== 'line' && k !== 'circle' && k !== 'arc') throw new ToolError('The axis edge must be straight or circular');
    return { kind: 'edge', edge: es[0].ref };
  }
  throw new ToolError('An axis is "X" | "Y" | "Z" | {sketch, line} | {edge}');
}

// ---------- misc ----------

export function num(v: unknown, name: string, opts: { min?: number; max?: number; positive?: boolean; fallback?: number } = {}): number {
  if (v === undefined || v === null) {
    if (opts.fallback !== undefined) return opts.fallback;
    throw new ToolError(`${name} is required`);
  }
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new ToolError(`${name} must be a number`);
  if (opts.positive && v <= 0) throw new ToolError(`${name} must be greater than 0`);
  if (opts.min !== undefined && v < opts.min) throw new ToolError(`${name} must be ≥ ${opts.min}`);
  if (opts.max !== undefined && v > opts.max) throw new ToolError(`${name} must be ≤ ${opts.max}`);
  return v;
}

export function uniqueName(d: CadDocument, base: string): string {
  const names = new Set(d.features.map((f) => f.name));
  if (!names.has(base)) return base;
  let n = 2;
  while (names.has(`${base} ${n}`)) n++;
  return `${base} ${n}`;
}
