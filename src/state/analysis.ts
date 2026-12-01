import { kernel } from '../engine/kernelClient';
import { planeRefFromSel } from './feature';
import { finishSketch } from './sketch';
import { getState, setState, store, toast, type SectionState } from './store';

// Inspect tools that do not change the design: interference and section view.

export async function runInterference() {
  const s = getState();
  if (!s.doc) return;
  if (s.mode.kind === 'sketch') finishSketch();
  const sel = s.selection.filter((x) => x.kind === 'body').map((x) => (x as { body: string }).body);
  setState({ interference: { pairs: [], checked: 0, busy: true } });
  try {
    const r = await kernel().interference({ doc: getState().doc!, bodies: sel.length > 1 ? sel : null });
    if (!getState().interference) return;
    setState({ interference: { pairs: r.pairs, checked: r.checked } });
  } catch (e) {
    setState({ interference: { pairs: [], checked: 0, error: e instanceof Error ? e.message : String(e) } });
  }
}

export const closeInterference = () => setState({ interference: null });

export function startSection() {
  const s = getState();
  if (!s.doc) return;
  if (s.mode.kind === 'sketch') finishSketch();
  const ref = getState().selection.map(planeRefFromSel).find(Boolean);
  if (ref) {
    setState({ section: { plane: ref, offset: 0, flip: false } });
    return;
  }
  setState({ mode: { kind: 'pickPlane' }, planePick: 'section', selection: [], hint: 'Select a plane or planar face to cut the view with' });
  toast('Pick a plane or a planar face for the section', 'info', 2500);
}

export function updateSection(patch: Partial<SectionState>) {
  const s = getState().section;
  if (s) setState({ section: { ...s, ...patch } });
}

export const closeSection = () => setState({ section: null });

// interference results describe one geometry state: drop them when the design changes
store.subscribe((s, p) => {
  if (s.interference && !s.interference.busy && (s.doc?.features !== p.doc?.features || s.doc?.marker !== p.doc?.marker)) setState({ interference: null });
});
