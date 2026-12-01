/// <reference lib="webworker" />
import initOC from 'replicad-opencascadejs';
import wasmUrl from 'replicad-opencascadejs/wasm?url';
import { exportDocument } from './export';
import { interference, measure } from './measure';
import { setOC } from './occ';
import type { RegenResult, WorkerMessage, WorkerRequest } from './protocol';
import { Regenerator } from './regen';
import { componentMesh } from './preview';
import { lineage } from './lineage';

// Geometry kernel worker: owns OpenCascade and the regeneration cache.

declare const self: DedicatedWorkerGlobalScope;

const regen = new Regenerator();
const post = (m: WorkerMessage, transfer: Transferable[] = []) => self.postMessage(m, transfer);

const ready = (async () => {
  const t0 = performance.now();
  try {
    const oc = await initOC({
      locateFile: () => wasmUrl,
      print: () => {},
      printErr: () => {},
    });
    setOC(oc);
    post({ type: 'ready', ms: performance.now() - t0 });
  } catch (e) {
    post({ type: 'fatal', error: e instanceof Error ? e.message : String(e) });
    throw e;
  }
})();

function transferablesOf(r: RegenResult): Transferable[] {
  const out: Transferable[] = [];
  for (const b of r.bodies) {
    if (!b.mesh) continue;
    out.push(b.mesh.positions.buffer, b.mesh.normals.buffer, b.mesh.indices.buffer, b.mesh.edgePositions.buffer);
  }
  for (const t of r.tools) out.push(t.mesh.positions.buffer, t.mesh.normals.buffer, t.mesh.indices.buffer, t.mesh.edgePositions.buffer);
  return out;
}

self.onmessage = async (ev: MessageEvent<WorkerRequest>) => {
  const msg = ev.data;
  try {
    await ready;
  } catch {
    return;
  }
  try {
    if (msg.type === 'regen') {
      const result = regen.run(msg.req);
      post({ id: msg.id, type: 'response', ok: true, result }, transferablesOf(result));
    } else if (msg.type === 'export') {
      const out = exportDocument(regen, msg.req);
      post({ id: msg.id, type: 'response', ok: true, result: out }, [out.data.buffer as ArrayBuffer]);
    } else if (msg.type === 'interference') {
      const out = interference(regen, msg.req);
      const tr: Transferable[] = out.pairs.flatMap((p) => [p.mesh.positions.buffer, p.mesh.normals.buffer, p.mesh.indices.buffer, p.mesh.edgePositions.buffer]);
      post({ id: msg.id, type: 'response', ok: true, result: out }, tr);
    } else if (msg.type === 'measure') {
      post({ id: msg.id, type: 'response', ok: true, result: measure(regen, msg.req) });
    } else if (msg.type === 'componentMesh') {
      const out = componentMesh(msg.req);
      const tr: Transferable[] = out.parts.flatMap((p) => [p.mesh.positions.buffer, p.mesh.normals.buffer, p.mesh.indices.buffer, p.mesh.edgePositions.buffer]);
      post({ id: msg.id, type: 'response', ok: true, result: out }, tr);
    } else if (msg.type === 'lineage') {
      post({ id: msg.id, type: 'response', ok: true, result: lineage(regen, msg.req) });
    } else if (msg.type === 'reset') {
      regen.resetClientCache();
      post({ id: msg.id, type: 'response', ok: true, result: null });
    }
  } catch (e) {
    post({ id: msg.id, type: 'response', ok: false, error: e instanceof Error ? e.message : String(e) });
  }
};
