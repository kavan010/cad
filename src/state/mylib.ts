import { hashString, uid } from '../core/ids';
import { kernel } from '../engine/kernelClient';
import { encodeText } from '../exchange/codec';
import type { ComponentSpec } from '../library/types';
import { saveUserComponent } from '../library/userLibrary';
import { componentOfBody } from './components';
import { getState, setState, toast } from './store';

// Save components or groups of bodies as reusable parts ("My parts").

export async function saveSelectionToMyParts(): Promise<void> {
  const s = getState();
  if (!s.doc || !s.regen) return;
  const bodyIds = [...new Set(s.selection.flatMap((x) => (x.kind === 'body' || x.kind === 'face' || x.kind === 'edge' ? [x.body] : [])))];
  const featIds = s.selection.flatMap((x) => (x.kind === 'feature' ? [x.id] : []));
  const comps = [...new Set([...bodyIds.map((b) => componentOfBody(b)?.id).filter(Boolean), ...featIds.filter((id) => s.doc!.features.find((f) => f.id === id)?.type === 'component')])] as string[];
  const userBodies = bodyIds.filter((b) => !s.regen!.bodies.find((x) => x.id === b)?.comp);
  try {
    if (comps.length === 1 && !userBodies.length) {
      const f = s.doc.features.find((x) => x.id === comps[0]);
      if (f?.type !== 'component') return;
      if (f.geometry.kind === 'group') {
        toast('Empty assemblies cannot be saved as parts', 'info');
        return;
      }
      await saveUserComponent({ id: 'u' + uid(8), savedAt: Date.now(), spec: { ...f.spec, name: f.name, category: `My parts/${f.spec.category.split('/')[0]}` }, geometry: f.geometry, origin: f.origin });
      toast(`Saved “${f.name}” to My parts`, 'success');
      return;
    }
    const ids = userBodies.length ? userBodies : bodyIds;
    if (!ids.length) {
      toast('Select a component or bodies to save as a reusable part', 'info');
      return;
    }
    const first = s.regen.bodies.find((b) => b.id === ids[0]);
    const name = window.prompt('Name for the reusable part', ids.length === 1 ? (first?.name ?? 'Part') : `${s.doc.name} part`);
    if (!name?.trim()) return;
    const out = await kernel().export({ doc: s.doc, format: 'brep', bodies: ids });
    const text = new TextDecoder().decode(out.data);
    const spec: ComponentSpec = {
      ref: 'user',
      version: 1,
      name: name.trim(),
      category: 'My parts/Saved geometry',
      manufacturer: 'You',
      mpn: '',
      description: `${ids.length} bod${ids.length > 1 ? 'ies' : 'y'} saved from “${s.doc.name}”`,
      verification: 'imported',
      fidelity: 'exact',
      dims: [],
      links: {},
      sources: [{ id: 'design', title: `Design “${s.doc.name}”`, kind: 'derived' }],
      license: { id: 'none', name: 'Your design', redistributable: true },
      parts: [],
      interfaces: {},
    };
    await saveUserComponent({ id: 'u' + uid(8), savedAt: Date.now(), spec, geometry: { kind: 'file', format: 'brep', data: encodeText(text), hash: hashString(text) }, origin: { kind: 'clipboard', fromDoc: s.doc.id, fromName: s.doc.name } });
    toast(`Saved “${spec.name}” to My parts`, 'success');
    setState({});
  } catch (e) {
    toast(`Could not save: ${e instanceof Error ? e.message : e}`, 'error', 5000);
  }
}
