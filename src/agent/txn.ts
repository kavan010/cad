import { castDraft } from 'immer';
import type { V3 } from '../core/math';
import type { BodyOverride, CadDocument, Feature } from '../doc/types';
import type { BodyMesh } from '../kernel/protocol';
import { commit, scheduleRegen } from '../state/doc';
import { getState, setState, store, toast, type HistEntry, type RegenView } from '../state/store';
import { paramDiff } from './describe';
import { AI_LABEL, setCommitObserver } from './cad';

// ---------------------------------------------------------------------------
// Change set of the agent ("the diff"): every agent commit is applied to the
// real document right away (so the user sees it in the viewport and timeline)
// and recorded here against the state before the agent started. The user then
// accepts (squashed into one undo step) or rejects (exact revert of what the
// agent touched, preserving the user's own edits made meanwhile).
// ---------------------------------------------------------------------------

interface Txn {
  title: string;
  base: CadDocument;
  baseRegen: RegenView | null;
  /** History before the agent's first commit. */
  past0: HistEntry[];
  /** Features the agent created. */
  added: Set<string>;
  /** Original versions of features the agent modified or deleted. */
  original: Map<string, { f: Feature; index: number }>;
  /** Original body overrides the agent changed. */
  bodies: Map<string, BodyOverride | undefined>;
  /** Other document fields (name, marker) at the start. */
  meta: { name: string; marker: number | null; units: CadDocument['units'] };
  /** The user committed their own edits while changes were pending. */
  userEdits: boolean;
  started: number;
}

let txn: Txn | null = null;
let inAgentCommit = false;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export function onTxnChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export const hasPending = () => !!txn && (txn.added.size > 0 || txn.original.size > 0 || txn.bodies.size > 0);
export const pendingTitle = () => txn?.title ?? '';

/** Start (or continue) the change set before the agent runs. */
export function beginTxn(title: string) {
  const s = getState();
  if (!s.doc) return;
  if (txn && txn.base.id !== s.doc.id) txn = null;
  if (txn) return;
  txn = {
    title,
    base: s.doc,
    baseRegen: s.regen,
    past0: s.past,
    added: new Set(),
    original: new Map(),
    bodies: new Map(),
    meta: { name: s.doc.name, marker: s.doc.marker, units: s.doc.units },
    userEdits: false,
    started: Date.now(),
  };
  emit();
}

/** Record what one agent commit changed (called by cad.change after a successful step). */
function record(prev: CadDocument, next: CadDocument) {
  if (!txn || txn.base.id !== next.id) return;
  const prevIdx = new Map(prev.features.map((f, i) => [f.id, i]));
  const nextIds = new Set(next.features.map((f) => f.id));
  for (const f of next.features) {
    if (!prevIdx.has(f.id)) {
      if (!txn.original.has(f.id)) txn.added.add(f.id);
    } else {
      const old = prev.features[prevIdx.get(f.id)!];
      if (old !== f && !txn.added.has(f.id) && !txn.original.has(f.id)) txn.original.set(f.id, { f: old, index: prevIdx.get(f.id)! });
    }
  }
  for (const f of prev.features) {
    if (nextIds.has(f.id)) continue;
    if (txn.added.has(f.id)) txn.added.delete(f.id);
    else if (!txn.original.has(f.id)) txn.original.set(f.id, { f, index: prevIdx.get(f.id)! });
  }
  for (const id of new Set([...Object.keys(prev.bodies), ...Object.keys(next.bodies)])) {
    if (prev.bodies[id] !== next.bodies[id] && !txn.bodies.has(id)) txn.bodies.set(id, prev.bodies[id]);
  }
  emit();
}

setCommitObserver((prev, next) => {
  inAgentCommit = true;
  try {
    record(prev, next);
  } finally {
    inAgentCommit = false;
  }
});

// the user's own commits while a change set is pending (history grows without the AI label)
store.subscribe((s, p) => {
  if (!txn || inAgentCommit || s.past === p.past) return;
  const last = s.past[s.past.length - 1];
  if (s.past.length > p.past.length && last && !last.label.startsWith(AI_LABEL)) txn.userEdits = true;
  if (s.doc && s.doc.id !== txn.base.id) {
    txn = null;
    emit();
  }
});

// ---------- accept / reject ----------

/** Keep the changes: the whole agent session becomes one undo step. */
export function acceptChanges() {
  const s = getState();
  if (!txn || !s.doc) return;
  if (s.doc !== txn.base) {
    const past = [...txn.past0, { doc: txn.base, label: `${AI_LABEL}${txn.title}`, at: Date.now() }];
    setState({ past, future: [] });
  }
  txn = null;
  emit();
  toast('AI changes accepted · Ctrl+Z undoes them', 'success', 2200);
}

/** Discard everything the agent changed (the user's own edits are kept). */
export function rejectChanges() {
  const s = getState();
  if (!txn || !s.doc) return;
  const t = txn;
  txn = null;
  if (!t.userEdits) {
    // nothing else happened: restore the exact state and history
    setState({ doc: t.base, past: t.past0, future: [], saveState: 'dirty' });
    scheduleRegen();
  } else {
    commit('Reject AI changes', (d) => {
      d.features = d.features.filter((f) => !t.added.has(f.id));
      const restore = [...t.original.entries()].sort((a, b) => a[1].index - b[1].index);
      for (const [id, o] of restore) {
        const i = d.features.findIndex((f) => f.id === id);
        if (i >= 0) d.features[i] = castDraft(o.f);
        else d.features.splice(Math.min(o.index, d.features.length), 0, castDraft(o.f));
      }
      for (const [id, o] of t.bodies) {
        if (o === undefined) delete d.bodies[id];
        else d.bodies[id] = castDraft(o);
      }
      d.marker = t.meta.marker !== null ? Math.min(t.meta.marker, d.features.length) : null;
    });
  }
  emit();
  toast('AI changes rejected', 'info', 1800);
}

/** Revert one feature the agent added or changed (partial reject). */
export function revertFeature(id: string) {
  const t = txn;
  if (!t) return;
  if (t.added.has(id)) {
    commit(`${AI_LABEL}revert ${id}`, (d) => {
      d.features = d.features.filter((f) => f.id !== id);
      if (d.marker !== null) d.marker = Math.min(d.marker, d.features.length);
    });
    t.added.delete(id);
  } else if (t.original.has(id)) {
    const o = t.original.get(id)!;
    commit(`${AI_LABEL}revert ${o.f.name}`, (d) => {
      const i = d.features.findIndex((f) => f.id === id);
      if (i >= 0) d.features[i] = castDraft(o.f);
      else d.features.splice(Math.min(o.index, d.features.length), 0, castDraft(o.f));
    });
    t.original.delete(id);
  }
  emit();
}

// ---------- the diff, for review ----------

export interface ChangeSet {
  title: string;
  features: {
    added: { id: string; name: string; type: string; status?: string }[];
    modified: { id: string; name: string; type: string; changes: { key: string; from: string; to: string }[]; status?: string }[];
    removed: { id: string; name: string; type: string }[];
  };
  bodies: {
    added: { id: string; name: string; size: number[] }[];
    changed: { id: string; name: string; volume: [number, number]; size: [number[], number[]] }[];
    removed: { id: string; name: string }[];
  };
  components: { id: string; name: string; what: 'inserted' | 'moved' | 'changed' | 'removed' }[];
  appearance: number;
  failures: { feature: string; state: string; message?: string }[];
  userEdits: boolean;
}

const r2 = (v: number) => Math.round(v * 100) / 100;
const size = (b: [V3, V3]) => [0, 1, 2].map((k) => r2(b[1][k] - b[0][k]));

export function changeSet(): ChangeSet | null {
  const s = getState();
  if (!txn || !s.doc || !hasPending()) return null;
  const d = s.doc;
  const rg = s.regen;
  const st = (id: string) => {
    const x = rg?.status[id];
    return x && (x.state === 'error' || x.state === 'warning') ? `${x.state}${x.message ? ': ' + x.message : ''}` : undefined;
  };
  const added = d.features.filter((f) => txn!.added.has(f.id)).map((f) => ({ id: f.id, name: f.name, type: f.type, status: st(f.id) }));
  const modified: ChangeSet['features']['modified'] = [];
  const removed: ChangeSet['features']['removed'] = [];
  const components: ChangeSet['components'] = [];
  for (const [id, o] of txn.original) {
    const cur = d.features.find((f) => f.id === id);
    if (!cur) {
      removed.push({ id, name: o.f.name, type: o.f.type });
      if (o.f.type === 'component') components.push({ id, name: o.f.name, what: 'removed' });
      continue;
    }
    const changes = paramDiff(o.f, cur, txn.base, d);
    if (!changes.length) continue;
    modified.push({ id, name: cur.name, type: cur.type, changes, status: st(id) });
    if (cur.type === 'component') components.push({ id, name: cur.name, what: changes.some((c) => c.key === 'position' || c.key === 'rotation') ? 'moved' : 'changed' });
  }
  for (const a of added) if (a.type === 'component') components.push({ id: a.id, name: a.name, what: 'inserted' });
  const prev = new Map((txn.baseRegen?.bodies ?? []).map((b) => [b.id, b]));
  const next = new Map((rg?.bodies ?? []).map((b) => [b.id, b]));
  const bodies: ChangeSet['bodies'] = {
    added: [...next.values()].filter((b) => !prev.has(b.id) && !b.comp).map((b) => ({ id: b.id, name: b.name, size: size(b.bbox) })),
    changed: [...next.values()]
      .filter((b) => prev.has(b.id) && prev.get(b.id)!.version !== b.version && !b.comp)
      .map((b) => ({ id: b.id, name: b.name, volume: [r2(prev.get(b.id)!.volume), r2(b.volume)] as [number, number], size: [size(prev.get(b.id)!.bbox), size(b.bbox)] as [number[], number[]] })),
    removed: [...prev.values()].filter((b) => !next.has(b.id) && !b.comp).map((b) => ({ id: b.id, name: b.name })),
  };
  const failures = (rg ? Object.entries(rg.status) : [])
    .filter(([id, x]) => (x.state === 'error' || x.state === 'warning') && txn!.baseRegen?.status[id]?.state !== x.state)
    .map(([id, x]) => ({ feature: d.features.find((f) => f.id === id)?.name ?? id, state: x.state, message: x.message }));
  return { title: txn.title, features: { added, modified, removed }, bodies, components, appearance: txn.bodies.size, failures, userEdits: txn.userEdits };
}

/** Viewport diff overlay: bodies the agent added / changed, ghosts of removed ones. */
export function viewportDiff(): { added: string[]; changed: string[]; removed: BodyMesh[] } | null {
  const s = getState();
  if (!txn || !hasPending() || !s.regen) return null;
  const prev = new Map((txn.baseRegen?.bodies ?? []).map((b) => [b.id, b]));
  const next = new Map(s.regen.bodies.map((b) => [b.id, b]));
  return {
    added: [...next.values()].filter((b) => !prev.has(b.id)).map((b) => b.id),
    changed: [...next.values()].filter((b) => prev.has(b.id) && prev.get(b.id)!.version !== b.version).map((b) => b.id),
    removed: [...prev.values()].filter((b) => !next.has(b.id)).map((b) => b.mesh),
  };
}
