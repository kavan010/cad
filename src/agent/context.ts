import { getState, selKey, type SelItem } from '../state/store';
import type { ContextChip } from './state';
import type { Attachment } from './tools/types';
import { hasPending } from './txn';

// What the user is pointing at, as chips in the composer and as a compact,
// structured context block appended to each user message.

const r2 = (v: number) => Math.round(v * 100) / 100;
const fmt = (v: readonly number[]) => `[${v.map(r2).join(', ')}]`;

function bodyName(id: string) {
  return getState().regen?.bodies.find((b) => b.id === id)?.name ?? id;
}

function chipOf(it: SelItem): ContextChip | null {
  const s = getState();
  const key = selKey(it);
  switch (it.kind) {
    case 'face': {
      const f = s.regen?.bodies.find((b) => b.id === it.body)?.mesh.faces[it.index];
      return { key, kind: 'face', label: `${f?.type === 'plane' ? 'Face' : f?.type === 'cylinder' ? 'Cylindrical face' : 'Face'} · ${bodyName(it.body)}` };
    }
    case 'edge':
      return { key, kind: 'edge', label: `Edge · ${bodyName(it.body)}` };
    case 'vertex':
      return { key, kind: 'vertex', label: `Vertex · ${bodyName(it.body)}` };
    case 'body':
      return { key, kind: 'body', label: bodyName(it.body) };
    case 'feature': {
      const f = s.doc?.features.find((x) => x.id === it.id);
      return f ? { key, kind: f.type === 'component' ? 'component' : 'feature', label: f.name } : null;
    }
    case 'sketch': {
      const f = s.doc?.features.find((x) => x.id === it.sketch);
      return f ? { key, kind: 'sketch', label: it.entity ? `${it.entity} · ${f.name}` : f.name } : null;
    }
    case 'profile': {
      const f = s.doc?.features.find((x) => x.id === it.sketch);
      return { key, kind: 'profile', label: `Profile · ${f?.name ?? it.sketch}` };
    }
    case 'plane':
      return { key, kind: 'plane', label: /^(XY|XZ|YZ)$/.test(it.plane) ? `${it.plane} plane` : (s.doc?.features.find((x) => x.id === it.plane)?.name ?? 'Plane') };
  }
}

/** Chips for the current selection; component bodies collapse into their component. */
export function selectionChips(): ContextChip[] {
  const s = getState();
  const out: ContextChip[] = [];
  const compsShown = new Set<string>();
  for (const it of s.selection) {
    if (it.kind === 'feature') compsShown.add(it.id);
  }
  for (const it of s.selection) {
    if (it.kind === 'body') {
      const comp = s.regen?.bodies.find((b) => b.id === it.body)?.comp?.split(':')[0];
      if (comp && compsShown.has(comp)) continue;
    }
    const c = chipOf(it);
    if (c && !out.some((x) => x.key === c.key)) out.push(c);
  }
  return out;
}

function describe(it: SelItem): string | null {
  const s = getState();
  const b = 'body' in it ? s.regen?.bodies.find((x) => x.id === it.body) : undefined;
  switch (it.kind) {
    case 'face': {
      const f = b?.mesh.faces[it.index];
      if (!b || !f) return null;
      return `face {body:"${b.id}", index:${it.index}} of ${b.name}: ${f.type}${f.normal ? `, normal ${fmt(f.normal)}` : ''}${f.radius ? `, radius ${r2(f.radius)}` : ''}, area ${r2(f.area)} mm², centre ${fmt(f.center)}, picked at ${fmt(it.point)}`;
    }
    case 'edge': {
      const e = b?.mesh.edges[it.index];
      if (!b || !e) return null;
      return `edge {body:"${b.id}", indices:[${it.index}]} of ${b.name}: ${e.curve.type}, length ${r2(e.length)} mm, midpoint ${fmt(e.mid)}${e.curve.type === 'circle' ? `, radius ${r2(e.curve.r)}` : ''}`;
    }
    case 'vertex': {
      const v = b?.mesh.vertices[it.index];
      return b && v ? `vertex ${it.index} of ${b.name} at ${fmt(v.pos)}` : null;
    }
    case 'body':
      return b ? `body "${b.id}" (${b.name})${b.comp ? ` of component ${b.comp.split(':')[0]}` : ''}, bounds ${fmt(b.bbox[0])}–${fmt(b.bbox[1])}` : null;
    case 'feature': {
      const f = s.doc?.features.find((x) => x.id === it.id);
      return f ? `${f.type === 'component' ? 'component' : f.type + ' feature'} "${f.id}" (${f.name})` : null;
    }
    case 'sketch': {
      const f = s.doc?.features.find((x) => x.id === it.sketch);
      return f ? `sketch "${f.id}" (${f.name})${it.entity ? `, entity ${it.entity}` : ''}` : null;
    }
    case 'profile':
      return `profile region ${it.region} of sketch "${it.sketch}"`;
    case 'plane':
      return `plane ${it.plane}`;
  }
}

/** The context block appended (append-only) to a user message. */
export function contextBlock(opts: { mode: 'agent' | 'ask'; excluded: string[]; attachments: Attachment[] }): string {
  const s = getState();
  const d = s.doc;
  const lines: string[] = [`Mode: ${opts.mode}${opts.mode === 'ask' ? ' (answer only; do not modify the design)' : ''}`];
  if (d) lines.push(`Design: "${d.name}" — ${d.features.length} features, ${s.regen?.bodies.length ?? 0} bodies, ${d.features.filter((f) => f.type === 'component').length} components (units ${d.units})`);
  const excluded = new Set(opts.excluded);
  const sel = s.selection.filter((it) => !excluded.has(selKey(it)));
  // a component selected in the browser also selects its bodies: describe the component only
  const comps = new Set(sel.filter((x) => x.kind === 'feature').map((x) => (x as { id: string }).id));
  const items = sel
    .filter((it) => !(it.kind === 'body' && comps.has(s.regen?.bodies.find((b) => b.id === it.body)?.comp?.split(':')[0] ?? '')))
    .map(describe)
    .filter(Boolean) as string[];
  lines.push(items.length ? `Selected (the user may mean these by "this/here/these"):\n${items.slice(0, 20).map((x) => `- ${x}`).join('\n')}` : 'Selected: nothing');
  if (opts.attachments.length) lines.push(`Attachments:\n${opts.attachments.map((a) => `- [attachment ${a.id}: ${a.name}, ${a.kind}${a.kind === 'cad' ? ', insert with import_attachment' : ''}]`).join('\n')}`);
  if (hasPending()) lines.push('Earlier AI changes are still pending review (not yet accepted); they are part of the current design.');
  return `<context>\n${lines.join('\n')}\n</context>`;
}
