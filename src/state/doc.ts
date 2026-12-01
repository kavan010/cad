import { produce, type Draft } from 'immer';
import { kernel, SupersededError } from '../engine/kernelClient';
import { newDocument } from '../doc/factory';
import { activeCount, type CadDocument, type SketchFeature } from '../doc/types';
import type { RegenRequest } from '../kernel/protocol';
import { saveDocument } from './persist';
import { cloudSave } from './cloud';
import { getState, setState, toast, type BodyView, type RegenView } from './store';

// ---------------------------------------------------------------------------
// Document lifecycle, undo/redo history and regeneration scheduling.
// ---------------------------------------------------------------------------

const MAX_HISTORY = 250;

export interface CommitOptions {
  /** Consecutive commits with the same key within 1.2s merge into one undo step. */
  merge?: string;
}

export function commit(label: string, recipe: (d: Draft<CadDocument>) => void, opts: CommitOptions = {}) {
  const s = getState();
  if (!s.doc) return;
  const next = produce(s.doc, (d) => {
    recipe(d);
    d.modified = Date.now();
  });
  if (next === s.doc) return;
  const now = Date.now();
  const last = s.past[s.past.length - 1];
  let past = s.past;
  if (opts.merge && last && last.mergeKey === opts.merge && now - last.at < 1200) {
    // keep the older snapshot: the whole burst undoes in one step
    past = [...s.past.slice(0, -1), { ...last, at: now }];
  } else {
    past = [...s.past, { doc: s.doc, label, mergeKey: opts.merge, at: now }].slice(-MAX_HISTORY);
  }
  setState({ doc: next, past, future: [], saveState: 'dirty' });
  afterDocChange();
}

/** Update the document without creating an undo step (derived data). */
export function patchDoc(recipe: (d: Draft<CadDocument>) => void) {
  const s = getState();
  if (!s.doc) return;
  const next = produce(s.doc, recipe);
  if (next === s.doc) return;
  setState({ doc: next, saveState: 'dirty' });
  scheduleAutosave();
}

export function canUndo() {
  return getState().past.length > 0;
}
export function canRedo() {
  return getState().future.length > 0;
}

export function undo() {
  const s = getState();
  const prev = s.past[s.past.length - 1];
  if (!prev || !s.doc) return;
  setState({
    doc: prev.doc,
    past: s.past.slice(0, -1),
    future: [{ doc: s.doc, label: prev.label, at: Date.now() }, ...s.future],
    saveState: 'dirty',
  });
  toast(`Undo: ${prev.label}`, 'info', 1400);
  afterHistoryJump();
}

export function redo() {
  const s = getState();
  const nxt = s.future[0];
  if (!nxt || !s.doc) return;
  setState({
    doc: nxt.doc,
    past: [...s.past, { doc: s.doc, label: nxt.label, at: Date.now() }],
    future: s.future.slice(1),
    saveState: 'dirty',
  });
  toast(`Redo: ${nxt.label}`, 'info', 1400);
  afterHistoryJump();
}

type Hook = () => void;
const historyHooks: Hook[] = [];
/** Called after undo/redo (sketch mode re-validates its session). */
export function onHistoryJump(h: Hook) {
  historyHooks.push(h);
}

function afterHistoryJump() {
  historyHooks.forEach((h) => h());
  afterDocChange();
}

function afterDocChange() {
  scheduleRegen();
  scheduleAutosave();
}

// ---------- regeneration ----------

let regenQueued = false;
let fitNext = false;
const regenListeners: ((v: RegenView) => void)[] = [];

export function onRegen(fn: (v: RegenView) => void) {
  regenListeners.push(fn);
}

const regenErrorListeners: ((e: Error) => void)[] = [];
/** Called when a whole regeneration fails (kernel error), not per-feature errors. */
export function onRegenError(fn: (e: Error) => void): () => void {
  regenErrorListeners.push(fn);
  return () => {
    const i = regenErrorListeners.indexOf(fn);
    if (i >= 0) regenErrorListeners.splice(i, 1);
  };
}

export function requestFitOnNextRegen() {
  fitNext = true;
}
export function consumeFitRequest() {
  const f = fitNext;
  fitNext = false;
  return f;
}

export function scheduleRegen() {
  if (regenQueued) return;
  regenQueued = true;
  queueMicrotask(() => {
    regenQueued = false;
    runRegen();
  });
}

function buildRequest(): RegenRequest | null {
  const s = getState();
  if (!s.doc) return null;
  const doc = s.doc;
  if (s.feature) {
    return {
      doc,
      preview: { feature: s.feature.draft, index: s.feature.index, insert: s.feature.mode === 'create' },
      upTo: s.feature.index + 1,
      toolPreview: true,
    };
  }
  if (s.mode.kind === 'sketch' && s.sketch) {
    const idx = doc.features.findIndex((f) => f.id === s.sketch!.id);
    if (idx >= 0) return { doc, upTo: idx + 1 };
  }
  return { doc };
}

function runRegen() {
  const s = getState();
  if (!s.doc || s.kernelState !== 'ready') return;
  const req = buildRequest();
  if (!req) return;
  setState({ regenBusy: true });
  const docAtRequest = s.doc;
  kernel().regen(req, (out) => {
    if (out instanceof SupersededError) return;
    setState({ regenBusy: false });
    if (out instanceof Error) {
      toast(`Regeneration failed: ${out.message}`, 'error', 6000);
      regenErrorListeners.forEach((fn) => fn(out));
      return;
    }
    const cur = getState();
    if (!cur.doc || cur.doc.id !== docAtRequest.id) return;
    const { result, meshes } = out;
    const overrides = cur.doc.bodies;
    const bodies: BodyView[] = [];
    for (const b of result.bodies) {
      const mesh = meshes.get(b.version);
      if (!mesh) continue;
      const o = overrides[b.id] ?? {};
      bodies.push({
        id: b.id,
        name: o.name ?? b.name,
        version: b.version,
        creator: b.creator,
        mesh,
        volume: b.volume,
        area: b.area,
        bbox: b.bbox,
        hidden: !!o.hidden,
        color: o.color ?? b.color ?? null,
        material: o.material ?? b.material ?? null,
        comp: b.comp ?? null,
        kernelColor: b.color ?? null,
        kernelMaterial: b.material ?? null,
      });
    }
    const view: RegenView = {
      bodies,
      sketches: result.sketches,
      planes: result.planes,
      status: result.status,
      tools: result.tools,
      components: result.components ?? [],
      ms: result.ms,
      forDoc: docAtRequest,
    };
    setState({ regen: view });
    // write solved sketch geometry back (only if the document did not move on)
    if (cur.doc === docAtRequest) {
      const patches = Object.values(result.sketches).filter((sr) => sr.solved);
      const editing = cur.sketch?.id;
      if (patches.length) {
        patchDoc((d) => {
          for (const sr of patches) {
            if (sr.id === editing && cur.sketch?.live) continue;
            const f = d.features.find((x) => x.id === sr.id) as Draft<SketchFeature> | undefined;
            if (f && f.type === 'sketch') f.data = sr.solved as Draft<SketchFeature['data']>;
          }
        });
        // keep the cached view aligned with the patched doc
        const after = getState();
        if (after.regen) setState({ regen: { ...after.regen, forDoc: after.doc! } });
      }
    }
    regenListeners.forEach((fn) => fn(getState().regen!));
  });
}

/** Re-apply body overrides (rename / colour / visibility) without regenerating. */
export function refreshBodyOverrides() {
  const s = getState();
  if (!s.regen || !s.doc) return;
  const o = s.doc.bodies;
  const bodies = s.regen.bodies.map((b) => {
    const ov = o[b.id] ?? {};
    const name = ov.name ?? b.name;
    return { ...b, name, hidden: !!ov.hidden, color: ov.color ?? b.kernelColor ?? null, material: ov.material ?? b.kernelMaterial ?? null };
  });
  setState({ regen: { ...s.regen, bodies } });
}

// ---------- autosave ----------

let saveTimer: ReturnType<typeof setTimeout> | null = null;
let thumbProvider: (() => string | undefined) | null = null;
export function setThumbnailProvider(fn: () => string | undefined) {
  thumbProvider = fn;
}

export function scheduleAutosave(delay = 900) {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveTimer = null;
    void saveNow();
  }, delay);
}

export async function saveNow(): Promise<void> {
  const s = getState();
  if (!s.doc) return;
  setState({ saveState: 'saving' });
  try {
    let thumb: string | undefined;
    try {
      thumb = thumbProvider?.();
    } catch {
      thumb = undefined;
    }
    await saveDocument(s.doc, thumb);
    if (getState().doc === s.doc) setState({ saveState: 'saved' });
    else setState({ saveState: 'dirty' });
    scheduleCloudSync(s.doc, thumb);
  } catch (e) {
    setState({ saveState: 'error' });
    toast(`Could not save: ${e instanceof Error ? e.message : e}`, 'error', 6000);
  }
}

// ---------- public gallery sync (throttled) ----------

let cloudTimer: ReturnType<typeof setTimeout> | null = null;
let cloudPending: { doc: CadDocument; thumb?: string } | null = null;
let cloudRunning = false;

function scheduleCloudSync(doc: CadDocument, thumb?: string) {
  cloudPending = { doc, thumb: thumb ?? cloudPending?.thumb };
  if (cloudTimer || cloudRunning) return;
  cloudTimer = setTimeout(flushCloud, 1500);
}

export async function flushCloud(): Promise<void> {
  if (cloudTimer) clearTimeout(cloudTimer);
  cloudTimer = null;
  const job = cloudPending;
  if (!job || cloudRunning) return;
  cloudPending = null;
  cloudRunning = true;
  setState({ cloudState: 'syncing' });
  const ok = await cloudSave(job.doc, job.thumb);
  cloudRunning = false;
  setState({ cloudState: ok ? 'synced' : 'offline' });
  if (cloudPending) cloudTimer = setTimeout(flushCloud, 1500);
}

// ---------- lifecycle ----------

export function openDocument(doc: CadDocument) {
  setState({
    doc,
    past: [],
    future: [],
    regen: null,
    mode: { kind: 'model' },
    sketch: null,
    feature: null,
    planePick: null,
    selection: [],
    hover: null,
    showHome: false,
    saveState: 'saved',
    contextMenu: null,
  });
  fitNext = true;
  scheduleRegen();
  try {
    localStorage.setItem('cadgod.lastDoc', doc.id);
    history.replaceState(null, '', `?p=${doc.id}`);
  } catch {
    /* ignore */
  }
}

export function createNewDocument(name?: string) {
  const s = getState();
  const d = newDocument(name ?? nextUntitled(), s.doc?.units ?? 'mm');
  openDocument(d);
  void saveNow();
}

function nextUntitled() {
  const n = new Date();
  return `Design ${n.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })} ${n.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}`;
}

export async function closeDocument() {
  await saveNow();
  await flushCloud();
  setState({ showHome: true, feature: null, sketch: null, mode: { kind: 'model' }, selection: [], hover: null });
  try {
    history.replaceState(null, '', location.pathname);
  } catch {
    /* ignore */
  }
}

export function activeFeatureCount(): number {
  const d = getState().doc;
  return d ? activeCount(d) : 0;
}
