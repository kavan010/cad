import { massOf, materialById } from '../doc/materials';
import type { ComponentFeature } from '../doc/types';
import { VERIFICATION_LABEL } from '../library/types';
import { downloadBlob, safeFileName } from './persist';
import { getState, toast } from './store';

// Bill of materials from component metadata (and custom bodies).

export interface BomRow {
  item: number;
  qty: number;
  name: string;
  manufacturer: string;
  mpn: string;
  category: string;
  verification: string;
  /** Unit mass in grams (published, or computed from volume × density). */
  mass: number | null;
  massSource: 'published' | 'computed' | null;
  datasheet: string;
  source: string;
  instances: string[];
}

export function buildBom(): BomRow[] {
  const s = getState();
  if (!s.doc || !s.regen) return [];
  const groups = new Map<string, Omit<BomRow, 'item'>>();
  const comps = s.doc.features.filter((f): f is ComponentFeature => f.type === 'component' && f.geometry.kind !== 'group');
  const evaluated = new Set(s.regen.components.map((c) => c.feature));
  for (const c of comps) {
    if (!evaluated.has(c.id) || c.suppressed) continue;
    const sp = c.spec;
    const key = `${sp.ref}|${JSON.stringify(sp.variant ?? {})}|${sp.mpn}|${c.geometry.kind === 'file' ? c.geometry.hash : ''}`;
    const g = groups.get(key);
    if (g) {
      g.qty++;
      g.instances.push(c.name);
      continue;
    }
    let mass: number | null = sp.mass?.value ?? null;
    let massSource: BomRow['massSource'] = mass !== null ? 'published' : null;
    if (mass === null) {
      // sum of body volumes × material density
      const bodies = s.regen.bodies.filter((b) => b.comp?.split(':')[0] === c.id);
      let m = 0,
        known = bodies.length > 0;
      for (const b of bodies) {
        const mat = materialById(b.material);
        if (!mat) known = false;
        else m += massOf(b.volume, mat);
      }
      if (known && m > 0) {
        mass = m;
        massSource = 'computed';
      }
    }
    groups.set(key, {
      qty: 1,
      name: sp.name,
      manufacturer: sp.manufacturer,
      mpn: sp.mpn,
      category: sp.category,
      verification: VERIFICATION_LABEL[sp.verification],
      mass,
      massSource,
      datasheet: sp.links.datasheet ?? sp.links.product ?? '',
      source: sp.sources[0]?.title ?? '',
      instances: [c.name],
    });
  }
  // custom bodies (not part of a component)
  for (const b of s.regen.bodies) {
    if (b.comp || b.hidden) continue;
    const mat = materialById(b.material);
    groups.set(`body:${b.id}`, {
      qty: 1,
      name: b.name,
      manufacturer: 'Custom part',
      mpn: '',
      category: 'Designed',
      verification: 'Your model',
      mass: mat ? massOf(b.volume, mat) : null,
      massSource: mat ? 'computed' : null,
      datasheet: '',
      source: mat ? mat.name : 'No material set',
      instances: [b.name],
    });
  }
  return [...groups.values()].map((r, i) => ({ ...r, item: i + 1 }));
}

const csvCell = (v: string | number | null) => {
  const t = v === null ? '' : String(v);
  return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
};

export function bomCsv(rows: BomRow[]): string {
  const head = ['Item', 'Qty', 'Name', 'Manufacturer', 'MPN', 'Category', 'Data', 'Unit mass (g)', 'Mass source', 'Datasheet / page', 'Source', 'Instances'];
  const lines = rows.map((r) => [r.item, r.qty, r.name, r.manufacturer, r.mpn, r.category, r.verification, r.mass === null ? '' : r.mass.toFixed(2), r.massSource ?? '', r.datasheet, r.source, r.instances.join('; ')].map(csvCell).join(','));
  return [head.join(','), ...lines].join('\n') + '\n';
}

export function exportBomCsv() {
  const rows = buildBom();
  const d = getState().doc;
  if (!d || !rows.length) {
    toast('Nothing to list: insert components or create bodies first', 'info');
    return;
  }
  downloadBlob(bomCsv(rows), `${safeFileName(d.name)} BOM.csv`, 'text/csv');
  toast(`Exported BOM (${rows.length} line${rows.length > 1 ? 's' : ''})`, 'success');
}
