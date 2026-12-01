import type { BodyMesh, ComponentMeshRequest, ComponentMeshResult, LineageRequest, LineageResult, ExportRequest, InterferenceRequest, InterferenceResult, MeasureRequest, MeasureResult, RegenRequest, RegenResult, WorkerMessage, WorkerRequest } from '../kernel/protocol';
import type { ExportOutput } from '../kernel/export';

// Main-thread client for the geometry worker. Regeneration requests are
// "latest wins": while one is running, newer requests replace the pending one.

type DistOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

type Pending = { resolve: (v: unknown) => void; reject: (e: Error) => void };

export interface RegenOutcome {
  result: RegenResult;
  /** Meshes resolved from the version cache (never null). */
  meshes: Map<string, BodyMesh>;
}

export class KernelClient {
  private worker: Worker;
  private nextId = 1;
  private pending = new Map<number, Pending>();
  private meshCache = new Map<string, BodyMesh>();
  private meshOrder: string[] = [];
  private regenRunning = false;
  private queued: { req: RegenRequest; cb: (o: RegenOutcome | Error) => void } | null = null;
  readyPromise: Promise<number>;
  private readyResolve!: (ms: number) => void;
  private readyReject!: (e: Error) => void;
  ready = false;

  constructor() {
    this.readyPromise = new Promise((res, rej) => {
      this.readyResolve = res;
      this.readyReject = rej;
    });
    this.worker = new Worker(new URL('../kernel/worker.ts', import.meta.url), { type: 'module' });
    this.worker.onmessage = (ev: MessageEvent<WorkerMessage>) => this.onMessage(ev.data);
    this.worker.onerror = (ev) => {
      this.readyReject(new Error(ev.message || 'Geometry kernel failed to start'));
    };
  }

  private onMessage(m: WorkerMessage) {
    if (m.type === 'ready') {
      this.ready = true;
      this.readyResolve(m.ms);
      return;
    }
    if (m.type === 'fatal') {
      this.readyReject(new Error(m.error));
      return;
    }
    const p = this.pending.get(m.id);
    if (!p) return;
    this.pending.delete(m.id);
    if (m.ok) p.resolve(m.result);
    else p.reject(new Error(m.error));
  }

  private call<T>(msg: DistOmit<WorkerRequest, 'id'>): Promise<T> {
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
      this.worker.postMessage({ ...msg, id } as WorkerRequest);
    });
  }

  private ingest(result: RegenResult): Map<string, BodyMesh> {
    const out = new Map<string, BodyMesh>();
    for (const b of result.bodies) {
      if (b.mesh) {
        this.meshCache.set(b.version, b.mesh);
        this.meshOrder.push(b.version);
      }
      const m = this.meshCache.get(b.version);
      if (m) out.set(b.version, m);
    }
    while (this.meshOrder.length > 192) {
      const v = this.meshOrder.shift()!;
      if (!result.bodies.some((b) => b.version === v)) this.meshCache.delete(v);
    }
    return out;
  }

  /** Schedule a regeneration; the callback receives the outcome unless superseded. */
  regen(req: RegenRequest, cb: (o: RegenOutcome | Error) => void) {
    if (this.regenRunning) {
      if (this.queued) this.queued.cb(new SupersededError());
      this.queued = { req, cb };
      return;
    }
    this.regenRunning = true;
    this.call<RegenResult>({ type: 'regen', req })
      .then((result) => {
        const meshes = this.ingest(result);
        // missing meshes: the worker believes we have them; request a resend
        const missing = result.bodies.some((b) => !meshes.has(b.version));
        if (missing) {
          return this.call({ type: 'reset' }).then(() => this.call<RegenResult>({ type: 'regen', req })).then((r2) => {
            cb({ result: r2, meshes: this.ingest(r2) });
          });
        }
        cb({ result, meshes });
      })
      .catch((e: Error) => cb(e))
      .finally(() => {
        this.regenRunning = false;
        const q = this.queued;
        this.queued = null;
        if (q) this.regen(q.req, q.cb);
      });
  }

  export(req: ExportRequest): Promise<ExportOutput> {
    return this.call<ExportOutput>({ type: 'export', req });
  }

  interference(req: InterferenceRequest): Promise<InterferenceResult> {
    return this.call<InterferenceResult>({ type: 'interference', req });
  }

  lineage(req: LineageRequest): Promise<LineageResult> {
    return this.call<LineageResult>({ type: 'lineage', req });
  }

  componentMesh(req: ComponentMeshRequest): Promise<ComponentMeshResult> {
    return this.call<ComponentMeshResult>({ type: 'componentMesh', req });
  }

  measure(req: MeasureRequest): Promise<MeasureResult> {
    return this.call<MeasureResult>({ type: 'measure', req });
  }
}

export class SupersededError extends Error {
  constructor() {
    super('superseded');
  }
}

let client: KernelClient | null = null;
export function kernel(): KernelClient {
  if (!client) client = new KernelClient();
  return client;
}
