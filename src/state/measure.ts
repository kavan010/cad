import { kernel } from '../engine/kernelClient';
import type { MeasureItem } from '../kernel/protocol';
import { cancelFeature } from './feature';
import { finishSketch } from './sketch';
import { getState, setState, type SelItem } from './store';

// Measure tool: pick one item for its properties, two for distance / angle.

const measurable = (x: SelItem) => x.kind === 'face' || x.kind === 'edge' || x.kind === 'vertex' || x.kind === 'body';

function toItem(x: SelItem): MeasureItem | null {
  if (x.kind === 'face' || x.kind === 'edge' || x.kind === 'vertex') return { kind: x.kind, body: x.body, index: x.index };
  if (x.kind === 'body') return { kind: 'body', body: x.body, index: 0 };
  return null;
}

let seq = 0;

async function run() {
  const s = getState();
  const m = s.measure;
  if (!m || !s.doc) return;
  const items = m.items.map(toItem).filter(Boolean) as MeasureItem[];
  if (!items.length) {
    setState({ measure: { ...m, result: null, error: undefined, busy: false } });
    return;
  }
  const my = ++seq;
  setState({ measure: { ...m, busy: true } });
  try {
    const result = await kernel().measure({ doc: s.doc, items });
    if (my !== seq || !getState().measure) return;
    setState({ measure: { ...getState().measure!, result, error: undefined, busy: false } });
  } catch (e) {
    if (my !== seq || !getState().measure) return;
    setState({ measure: { ...getState().measure!, result: null, error: e instanceof Error ? e.message : String(e), busy: false } });
  }
}

export function startMeasure() {
  const s = getState();
  if (!s.doc) return;
  if (s.mode.kind === 'sketch') finishSketch();
  if (getState().feature) cancelFeature();
  const items = getState().selection.filter(measurable).slice(-2);
  setState({ mode: { kind: 'measure' }, measure: { items, result: null }, selection: [], hover: null, planePick: null, hint: 'Pick a face, edge, vertex or body; pick a second one for distance and angle' });
  if (items.length) void run();
}

export function measurePick(item: SelItem) {
  const m = getState().measure;
  if (!m || !measurable(item)) return;
  const same = m.items.findIndex((x) => JSON.stringify(x) === JSON.stringify(item));
  let items: SelItem[];
  if (same >= 0) items = m.items.filter((_, i) => i !== same);
  else items = m.items.length >= 2 ? [item] : [...m.items, item];
  setState({ measure: { ...m, items, result: m.result } });
  void run();
}

export function clearMeasure() {
  const m = getState().measure;
  if (m) setState({ measure: { items: [], result: null } });
}

export function exitMeasure() {
  if (!getState().measure && getState().mode.kind !== 'measure') return;
  setState({ mode: { kind: 'model' }, measure: null, hint: '', hover: null });
}
