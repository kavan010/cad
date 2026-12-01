import { hashString, stableStringify } from '../core/ids';
import { activeCount, type BooleanOp, type Feature } from '../doc/types';
import type { SketchData } from '../sketch/types';
import { evalChamfer, evalCombine, evalExtrude, evalFillet, evalPlane, evalSketch, FeatureError, type StepOutput } from './features';
import { cloneMesh, meshBody } from './mesh';
import { evalHole, evalImport, evalJoint, evalMove, evalLoft, evalMirror, evalPattern, evalPressPull, evalRevolve, evalShell, evalSweep } from './advanced';
import { copyShape, evalComponent, type ComponentContext } from './component';
import type { EmbeddedDesign } from '../doc/types';
import type { ComponentResult } from './protocol';
import { emptyState, type ModelState } from './model';
import { disposeBody, type BodyState } from './naming';
import { areaOf, occError, volumeOf } from './occ';
import type { BodyMesh, BodyResult, FeatureStatus, RegenRequest, RegenResult, SketchResult } from './protocol';

// ---------------------------------------------------------------------------
// Regeneration engine: evaluates the feature history in order, caching each
// step by a chained key (hash of the upstream key and the feature definition).
// Editing feature k re-uses every cached step before k. Sketch steps chain on
// their *solved output* so writing solved positions back into the document
// does not invalidate downstream features.
// ---------------------------------------------------------------------------

interface CacheEntry {
  state: ModelState;
  status: FeatureStatus;
  outKey: string;
  gen: number;
  toolMeshes?: BodyMesh[];
}

const ROOT = 'root';

function previewOp(f: Feature | undefined): BooleanOp {
  if (!f) return 'new';
  if (f.type === 'hole') return 'cut';
  if ('op' in f && (f.op === 'new' || f.op === 'join' || f.op === 'cut' || f.op === 'intersect')) return f.op;
  return 'new';
}

export class Regenerator {
  private cache = new Map<string, CacheEntry>();
  private gen = 0;
  private sentVersions = new Set<string>();
  private sentOrder: string[] = [];

  private retain(st: ModelState) {
    for (const b of st.bodies) b.refs++;
  }

  private release(st: ModelState) {
    for (const b of st.bodies) {
      b.refs--;
      if (b.refs <= 0) disposeBody(b);
    }
  }

  reset() {
    for (const e of this.cache.values()) this.release(e.state);
    this.cache.clear();
    this.sentVersions.clear();
    this.sentOrder = [];
  }

  /** Forget which meshes the client holds (it will receive full meshes again). */
  resetClientCache() {
    this.sentVersions.clear();
    this.sentOrder = [];
  }

  private evalFeature(f: Feature, st: ModelState, stepKey: string, wantTools: boolean): StepOutput {
    switch (f.type) {
      case 'sketch':
        return evalSketch(f, st);
      case 'plane':
        return evalPlane(f, st);
      case 'extrude':
        return evalExtrude(f, st, stepKey, wantTools);
      case 'fillet':
        return evalFillet(f, st, stepKey);
      case 'chamfer':
        return evalChamfer(f, st, stepKey);
      case 'combine':
        return evalCombine(f, st, stepKey);
      case 'revolve':
        return evalRevolve(f, st, stepKey, wantTools);
      case 'hole':
        return evalHole(f, st, stepKey, wantTools);
      case 'shell':
        return evalShell(f, st, stepKey);
      case 'pressPull':
        return evalPressPull(f, st, stepKey);
      case 'mirror':
        return evalMirror(f, st, stepKey);
      case 'pattern':
        return evalPattern(f, st, stepKey);
      case 'loft':
        return evalLoft(f, st, stepKey, wantTools);
      case 'sweep':
        return evalSweep(f, st, stepKey, wantTools);
      case 'import':
        return evalImport(f, st, stepKey);
      case 'move':
        return evalMove(f, st, stepKey);
      case 'joint':
        return evalJoint(f, st, stepKey);
      case 'component':
        return evalComponent(f, st, stepKey, this.componentContext);
    }
  }

  /** Embedded designs are evaluated by a nested regenerator and copied out. */
  private componentContext: ComponentContext = {
    evalDesign: (design: EmbeddedDesign) => {
      const nested = new Regenerator();
      try {
        const doc = { schema: 1 as const, id: 'embedded', name: design.name, units: design.units, features: design.features, marker: null, bodies: design.bodies ?? {}, originVisible: false, counters: {}, created: 0, modified: 0 };
        const { state } = nested.evaluate({ doc });
        return state.bodies
          .filter((b) => !design.bodies?.[b.id]?.hidden)
          .map((b) => {
            const shape = copyShape(b.shape);
            const o = design.bodies?.[b.id] ?? {};
            return { shape, name: o.name ?? b.name, color: o.color ?? b.color, material: o.material ?? b.material };
          });
      } finally {
        nested.reset();
      }
    },
  };

  /** Evaluate the document and return the final model state. */
  evaluate(req: RegenRequest, trace?: (f: Feature, before: ModelState, after: ModelState) => void): { state: ModelState; status: Record<string, FeatureStatus>; toolMeshes: BodyMesh[]; features: Feature[] } {
    this.gen++;
    const features = [...req.doc.features];
    let upTo = req.upTo ?? activeCount(req.doc);
    let previewId: string | null = null;
    if (req.preview) {
      const { feature, index, insert } = req.preview;
      if (insert) {
        features.splice(index, 0, feature);
        if (req.upTo === undefined) upTo = Math.max(upTo, index) + 1;
      } else features[index] = feature;
      previewId = feature.id;
    }
    upTo = Math.min(upTo, features.length);
    let state = emptyState();
    let key = ROOT;
    const status: Record<string, FeatureStatus> = {};
    let toolMeshes: BodyMesh[] = [];
    for (let i = 0; i < features.length; i++) {
      const f = features[i];
      if (i >= upTo) {
        status[f.id] = { state: 'inactive' };
        continue;
      }
      if (f.suppressed) {
        status[f.id] = { state: 'suppressed' };
        continue;
      }
      const wantTools = !!req.toolPreview && f.id === previewId;
      // imported files are keyed by their content hash, not the (large) data
      const keyed =
        f.type === 'import'
          ? { ...f, data: f.hash }
          : f.type === 'component' && f.geometry.kind === 'file'
            ? { ...f, geometry: { ...f.geometry, data: f.geometry.hash } }
            : f.type === 'component' && f.geometry.kind === 'design'
              ? { ...f, geometry: { kind: 'design', hash: f.geometry.hash } }
              : f;
      const stepKey = hashString(key + '|' + stableStringify(keyed) + (wantTools ? '|tools' : ''));
      let entry = this.cache.get(stepKey);
      if (!entry) {
        const t0 = performance.now();
        let out: StepOutput;
        try {
          out = this.evalFeature(f, state, stepKey, wantTools);
        } catch (e) {
          const msg = e instanceof FeatureError ? e.message : occError(e);
          out = { state, status: { state: 'error', message: msg } };
        }
        const ms = performance.now() - t0;
        let outKey = stepKey;
        if (f.type === 'sketch') {
          const se = out.state.sketches.get(f.id);
          outKey = hashString(key + '|sk:' + f.id + ':' + (se?.sig ?? '') + ':' + (f.suppressed ? 1 : 0));
        }
        entry = { state: out.state, status: { ...out.status, ms }, outKey, gen: this.gen, toolMeshes: out.toolMeshes };
        this.retain(entry.state);
        this.cache.set(stepKey, entry);
      }
      entry.gen = this.gen;
      trace?.(f, state, entry.state);
      state = entry.state;
      key = entry.outKey;
      status[f.id] = entry.status;
      if (wantTools && entry.toolMeshes) toolMeshes = entry.toolMeshes;
    }
    // evict entries unused for two generations
    for (const [k, e] of this.cache) {
      if (e.gen < this.gen - 1) {
        this.release(e.state);
        this.cache.delete(k);
      }
    }
    return { state, status, toolMeshes, features };
  }

  run(req: RegenRequest): RegenResult {
    const t0 = performance.now();
    const { state, status, toolMeshes, features } = this.evaluate(req);
    const bodies: BodyResult[] = state.bodies.map((b) => this.bodyResult(b));
    const sketches: Record<string, SketchResult> = {};
    const docSketch = new Map<string, SketchData>();
    for (const f of features) if (f.type === 'sketch') docSketch.set(f.id, f.data);
    for (const [id, se] of state.sketches) {
      const docData = docSketch.get(id);
      sketches[id] = {
        id,
        frame: se.frame,
        solved: docData && sketchDiffers(docData, se.data) ? se.data : null,
        ok: se.solve.ok,
        dof: se.solve.dof,
        failed: se.solve.failed,
        status: se.solve.entityStatus,
        broken: se.broken,
      };
    }
    const planes: RegenResult['planes'] = {};
    for (const [id, f] of state.planes) planes[id] = f;
    const components: ComponentResult[] = [...state.comps.values()].map((c) => ({
      id: c.id,
      feature: c.feature,
      name: c.name,
      parent: c.parent && state.comps.has(c.parent) ? c.parent : null,
      xf: c.xf,
      bodies: state.bodies.filter((b) => b.comp === c.id).map((b) => b.id),
    }));
    return {
      bodies,
      sketches,
      planes,
      status,
      tools: toolMeshes.map((m) => ({ mesh: cloneMesh(m), op: previewOp(req.preview?.feature) })),
      components,
      ms: performance.now() - t0,
    };
  }

  private bodyResult(b: BodyState): BodyResult {
    const ext = b as BodyState & { _vol?: number; _area?: number };
    if (ext._vol === undefined) ext._vol = volumeOf(b.shape);
    if (ext._area === undefined) ext._area = areaOf(b.shape);
    const mesh = meshBody(b);
    let send: BodyMesh | null = null;
    if (!this.sentVersions.has(b.version)) {
      send = cloneMesh(mesh);
      this.sentVersions.add(b.version);
      this.sentOrder.push(b.version);
      if (this.sentOrder.length > 96) this.sentVersions.delete(this.sentOrder.shift()!);
    }
    const bb = b._bbox ?? [
      [0, 0, 0],
      [0, 0, 0],
    ];
    const r: BodyResult = { id: b.id, name: b.name, version: b.version, creator: b.creator, mesh: send, volume: ext._vol, area: ext._area, bbox: bb as BodyResult['bbox'] };
    if (b.comp) r.comp = b.comp;
    if (b.color) r.color = b.color;
    if (b.material) r.material = b.material;
    return r;
  }
}

function sketchDiffers(a: SketchData, b: SketchData): boolean {
  for (const [id, e] of Object.entries(b.entities)) {
    const o = a.entities[id];
    if (!o) return true;
    if (e.type === 'point' && o.type === 'point') {
      if (Math.abs(e.x - o.x) > 1e-9 || Math.abs(e.y - o.y) > 1e-9) return true;
    } else if ((e.type === 'circle' || e.type === 'arc') && (o.type === 'circle' || o.type === 'arc')) {
      if (Math.abs(e.r - o.r) > 1e-9) return true;
    }
    if (!!e.refBroken !== !!(o as { refBroken?: boolean }).refBroken) return true;
  }
  for (const [id, c] of Object.entries(b.constraints)) {
    const o = a.constraints[id];
    if (o && c.t !== undefined && Math.abs((o.t ?? -1) - c.t) > 1e-9) return true;
  }
  return false;
}

