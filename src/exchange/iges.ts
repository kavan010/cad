// ---------------------------------------------------------------------------
// IGES 5.3 reader (file structure, global section, directory entries and
// parameter data). The kernel builds B-rep faces from the parsed entities.
// ---------------------------------------------------------------------------

export type IgesValue = number | string | null;

export interface IgesEntity {
  /** Directory entry sequence number (odd). */
  de: number;
  type: number;
  form: number;
  params: IgesValue[];
  /** DE of a transformation matrix (124), or 0. */
  transform: number;
  status: string;
  label: string;
  color: number;
}

export interface IgesGlobal {
  paramDelim: string;
  recordDelim: string;
  fileName: string;
  system: string;
  scale: number;
  unitFlag: number;
  unitName: string;
  /** Millimetres per model unit. */
  unitMm: number;
  author: string;
  organization: string;
  resolution: number;
}

export interface IgesFile {
  global: IgesGlobal;
  entities: Map<number, IgesEntity>;
}

const UNIT_MM: Record<number, number> = { 1: 25.4, 2: 1, 4: 304.8, 5: 1609344, 6: 1000, 7: 1e6, 8: 0.0254, 9: 0.001, 10: 10, 11: 0.0000254 };
const UNIT_NAMES: Record<string, number> = { IN: 25.4, INCH: 25.4, MM: 1, FT: 304.8, M: 1000, KM: 1e6, MIL: 0.0254, UM: 0.001, CM: 10, UIN: 0.0000254 };

export class IgesError extends Error {}

function parseNumber(tok: string): number | null {
  const t = tok.trim();
  if (!t) return null;
  const v = Number(t.replace(/[dD]/, 'e'));
  return Number.isFinite(v) ? v : null;
}

/** Split free-format parameter text into values (handles nH Hollerith strings). */
export function splitParams(text: string, pd: string, rd: string): IgesValue[] {
  const out: IgesValue[] = [];
  let i = 0;
  const n = text.length;
  let cur = '';
  while (i < n) {
    const c = text[i];
    // Hollerith: digits followed by H
    if (cur.trim() === '' && /\d/.test(c)) {
      let j = i;
      while (j < n && /\d/.test(text[j])) j++;
      if (text[j] === 'H' || text[j] === 'h') {
        const len = parseInt(text.slice(i, j), 10);
        out.push(text.slice(j + 1, j + 1 + len));
        i = j + 1 + len;
        // skip to the next delimiter
        while (i < n && text[i] !== pd && text[i] !== rd) i++;
        if (text[i] === rd) return out;
        i++;
        cur = '';
        continue;
      }
    }
    if (c === pd || c === rd) {
      const v = parseNumber(cur);
      out.push(v);
      cur = '';
      if (c === rd) return out;
      i++;
      continue;
    }
    cur += c;
    i++;
  }
  if (cur.trim()) out.push(parseNumber(cur));
  return out;
}

export function parseIges(text: string): IgesFile {
  const raw = text.split(/\r?\n/);
  const sec: Record<string, string[]> = { S: [], G: [], D: [], P: [], T: [] };
  for (const l of raw) {
    if (!l.trim()) continue;
    const line = l.length < 80 ? l.padEnd(80, ' ') : l;
    const k = line[72];
    if (sec[k]) sec[k].push(line);
  }
  if (!sec.D.length || !sec.P.length) throw new IgesError('This is not a valid IGES file (no directory or parameter section)');
  // ---- global ----
  const gtext = sec.G.map((l) => l.slice(0, 72)).join('');
  let pd = ',',
    rd = ';';
  // the first two fields define the delimiters (may be defaulted)
  const m1 = /^\s*1H(.)/.exec(gtext);
  if (m1) pd = m1[1];
  const afterPd = m1 ? gtext.slice(m1[0].length) : gtext;
  const m2 = new RegExp(`^\\s*\\${pd}\\s*1H(.)`).exec(afterPd);
  if (m2) rd = m2[1];
  const g = splitParams(gtext, pd, rd);
  const str = (i: number) => (typeof g[i] === 'string' ? (g[i] as string) : '');
  const num = (i: number, d: number) => (typeof g[i] === 'number' ? (g[i] as number) : d);
  const unitFlag = num(13, 1);
  const unitName = str(14).trim().toUpperCase();
  const unitMm = unitFlag === 3 ? (UNIT_NAMES[unitName] ?? 1) : (UNIT_MM[unitFlag] ?? 1);
  const global: IgesGlobal = { paramDelim: pd, recordDelim: rd, fileName: str(3), system: str(4), scale: num(12, 1), unitFlag, unitName, unitMm, author: str(20), organization: str(21), resolution: num(18, 1e-6) };
  // ---- parameter lines indexed by sequence number ----
  const pLines = new Map<number, string>();
  for (const l of sec.P) pLines.set(parseInt(l.slice(73, 80), 10), l.slice(0, 64));
  // ---- directory ----
  const entities = new Map<number, IgesEntity>();
  for (let k = 0; k + 1 < sec.D.length; k += 2) {
    const a = sec.D[k],
      b = sec.D[k + 1];
    const f = (l: string, i: number) => l.slice(i * 8, i * 8 + 8).trim();
    const de = parseInt(a.slice(73, 80), 10);
    const type = parseInt(f(a, 0), 10);
    const pptr = parseInt(f(a, 1), 10);
    const pcount = parseInt(f(b, 3), 10) || 1;
    let ptext = '';
    for (let s = pptr; s < pptr + pcount; s++) ptext += pLines.get(s) ?? '';
    const params = splitParams(ptext, pd, rd);
    if (Number(params[0]) !== type) continue;
    const xf = parseInt(f(a, 6), 10);
    entities.set(de, { de, type, form: parseInt(f(b, 4), 10) || 0, params: params.slice(1), transform: Number.isFinite(xf) && xf > 0 ? xf : 0, status: f(a, 8).padStart(8, '0'), label: f(b, 7), color: Math.abs(parseInt(f(b, 2), 10) || 0) });
  }
  return { global, entities };
}

const SURFACE_TYPES = new Set([108, 114, 118, 120, 122, 128, 140, 143, 144, 190, 192, 194, 196, 198, 510]);
export const IGES_SUPPORTED = new Set([100, 102, 108, 110, 116, 123, 124, 126, 128, 142, 144, 120, 122, 186, 190, 192, 194, 196, 198, 502, 504, 508, 510, 514, 314, 402, 406, 212, 0]);

export function readIgesSummary(text: string): { entities: number; surfaces: number; solids: number; unit: string; warnings: string[] } {
  const f = parseIges(text);
  const counts = new Map<number, number>();
  for (const e of f.entities.values()) counts.set(e.type, (counts.get(e.type) ?? 0) + 1);
  const surfaces = [...counts.entries()].filter(([t]) => SURFACE_TYPES.has(t)).reduce((s, [, n]) => s + n, 0);
  const warnings: string[] = [];
  const unsupported = [...counts.keys()].filter((t) => !IGES_SUPPORTED.has(t) && (SURFACE_TYPES.has(t) || t === 186 || t === 104 || t === 112));
  if (unsupported.length) warnings.push(`Entity types ${unsupported.join(', ')} are not supported and will be skipped.`);
  if (!counts.get(144) && !counts.get(128) && !counts.get(186) && !counts.get(510)) warnings.push('No surfaces or solids found: IGES wireframe-only files cannot become solids.');
  const unit = f.global.unitFlag === 2 ? 'mm' : f.global.unitFlag === 1 ? 'inch' : f.global.unitName || `unit ${f.global.unitFlag}`;
  return { entities: f.entities.size, surfaces, solids: counts.get(186) ?? 0, unit, warnings };
}
