import type { V3 } from '../core/math';
import { boxSize, partsBounds } from './geometry';
import { cleanVariant, entries, libraryGeneration, specFor, type LibEntry } from './registry';
import type { ComponentSpec, Verification } from './types';

// ---------------------------------------------------------------------------
// Component search: instant, typo tolerant, part-number aware and variant
// aware ("m3x12 socket" finds the ISO 4762 family *and* selects M3×12).
// The index is rebuilt whenever the library changes.
// ---------------------------------------------------------------------------

export interface SearchFilters {
  /** Category path prefix ("Electronics", "Motors and motion/Servos"). */
  category?: string | null;
  manufacturer?: string | null;
  /** Only show entries at least this trustworthy. */
  verifiedOnly?: boolean;
  /** Maximum envelope size (mm), any axis order: the part must fit in this box. */
  fitsIn?: { x?: number; y?: number; z?: number } | null;
  provider?: string | null;
  favorites?: Set<string> | null;
}

export interface SearchHit {
  entry: LibEntry;
  variant: Record<string, string | number>;
  spec: ComponentSpec;
  score: number;
  /** Envelope of the variant's geometry (mm). */
  size: V3 | null;
  /** Why it matched (for the UI). */
  match: string;
}

interface IndexItem {
  entry: LibEntry;
  fields: { text: string; tokens: string[]; weight: number }[];
  /** Normalised part numbers (letters+digits only). */
  pns: string[];
  /** Normalised aliases (matched like part numbers, without the label). */
  aliasPns: string[];
  defaultSpec: ComponentSpec;
  defaultSize: V3 | null;
}

const norm = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[×*]/g, 'x');
const tokenize = (s: string) => norm(s).split(/[^a-z0-9.]+/).filter(Boolean);
export const normPn = (s: string) => norm(s).replace(/[^a-z0-9]/g, '');

let index: IndexItem[] = [];
let indexGen = -1;

function buildIndex(): IndexItem[] {
  return entries().map((e) => {
    const f = e.family;
    const spec = specFor(e);
    const optionText = (f.params ?? []).flatMap((p) => p.options.map(String)).join(' ');
    const fields = [
      { text: f.name, weight: 1.6 },
      { text: [f.mpn, ...(f.aliases ?? [])].join(' '), weight: 1.5 },
      { text: f.manufacturer, weight: 1.2 },
      { text: f.tags.join(' '), weight: 1.0 },
      { text: f.category.replace(/\//g, ' '), weight: 0.8 },
      { text: optionText, weight: 0.7 },
      { text: f.description, weight: 0.4 },
    ].map((x) => ({ ...x, text: norm(x.text), tokens: tokenize(x.text) }));
    const pns = [f.mpn, spec.mpn].map(normPn).filter((x) => x.length >= 3);
    const aliasPns = (f.aliases ?? []).map(normPn).filter((x) => x.length >= 3);
    const b = partsBounds(spec.parts);
    return { entry: e, fields, pns, aliasPns, defaultSpec: spec, defaultSize: b ? boxSize(b) : null };
  });
}

function ensureIndex() {
  if (indexGen !== libraryGeneration() || !index.length) {
    index = buildIndex();
    indexGen = libraryGeneration();
  }
  return index;
}

/** Damerau-Levenshtein distance with an early cut-off. */
export function editDistance(a: string, b: string, max = 2): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  const d: number[][] = Array.from({ length: a.length + 1 }, (_x, i) => [i, ...new Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    let rowMin = Infinity;
    for (let j = 1; j <= b.length; j++) {
      const c = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + c);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
      rowMin = Math.min(rowMin, d[i][j]);
    }
    if (rowMin > max) return max + 1;
  }
  return d[a.length][b.length];
}

/** Score of one query token against one field. */
function tokenScore(q: string, field: IndexItem['fields'][number]): number {
  let best = 0;
  for (const t of field.tokens) {
    let s = 0;
    if (t === q) s = 10;
    else if (t.startsWith(q)) s = q.length >= 2 ? 7 : 3;
    else if (q.length >= 3 && t.includes(q)) s = 4;
    else if (q.length >= 4 && !/\d/.test(q)) {
      const dist = editDistance(q, t, q.length >= 7 ? 2 : 1);
      if (dist <= (q.length >= 7 ? 2 : 1)) s = 3.5 - dist;
    }
    if (s > best) best = s;
  }
  if (!best && q.length >= 3 && field.text.includes(q)) best = 3;
  return best * field.weight;
}

function fits(size: V3 | null, box: NonNullable<SearchFilters['fitsIn']>): boolean {
  if (!size) return false;
  const lim = [box.x ?? Infinity, box.y ?? Infinity, box.z ?? Infinity].sort((a, b) => a - b);
  const s = [...size].sort((a, b) => a - b);
  return s.every((v, i) => v <= lim[i] + 1e-6);
}

const TRUST: Verification[] = ['manufacturer', 'standard'];

/** Words that only qualify a size ("4 pin", "20 teeth", "300 mm long"). */
const VARIANT_WORDS = new Set(['pin', 'pins', 'way', 'circuit', 'mm', 'teeth', 'tooth', 't', 'bore', 'long', 'length', 'size', 'x', 'body', 'rail', 'block']);

export interface SearchOptions {
  limit?: number;
  /** Extra boosts (recently used / favourites) by entry key. */
  boost?: Map<string, number>;
}

export function searchComponents(query: string, filters: SearchFilters = {}, opts: SearchOptions = {}): SearchHit[] {
  const idx = ensureIndex();
  const q = norm(query.trim());
  const qTokens = tokenize(q);
  const qPn = normPn(q);
  const hits: SearchHit[] = [];
  for (const it of idx) {
    const f = it.entry.family;
    if (filters.provider && it.entry.provider.id !== filters.provider) continue;
    if (filters.category && !(f.category === filters.category || f.category.startsWith(filters.category + '/'))) continue;
    if (filters.manufacturer && f.manufacturer !== filters.manufacturer) continue;
    if (filters.favorites && !filters.favorites.has(it.entry.key)) continue;
    // variant implied by the query
    const implied = q ? (f.matchVariant?.(q) ?? null) : null;
    const variant = cleanVariant(f, implied ?? undefined);
    const spec = implied ? specFor(it.entry, variant) : it.defaultSpec;
    if (filters.verifiedOnly && !TRUST.includes(spec.verification)) continue;
    let size = it.defaultSize;
    if (implied) {
      const b = partsBounds(spec.parts);
      size = b ? boxSize(b) : null;
    }
    if (filters.fitsIn && !fits(size, filters.fitsIn)) continue;
    let score = 0;
    let match = '';
    if (!qTokens.length) {
      score = 1;
    } else {
      // every query token must match something (or be explained by the variant)
      let all = true;
      for (const t of qTokens) {
        let best = 0;
        for (const field of it.fields) best = Math.max(best, tokenScore(t, field));
        if (!best && implied && (/\d/.test(t) || VARIANT_WORDS.has(t))) best = /\d/.test(t) ? 6 : 3;
        if (!best) {
          all = false;
          break;
        }
        score += best;
      }
      // part numbers: "A000066", "sc0194", "608zz", "b2b-xh-a"
      if (qPn.length >= 3) {
        for (const pn of it.aliasPns) {
          if (pn === qPn) {
            score += 25;
            all = true;
          } else if (qPn.length >= 4 && pn.startsWith(qPn)) {
            score += 10;
            all = true;
          }
        }
        for (const pn of it.pns) {
          if (pn === qPn) {
            score += 40;
            match = 'Part number';
            all = true;
          } else if (pn.startsWith(qPn) || (qPn.length >= 4 && pn.includes(qPn))) {
            score += 18;
            match = match || 'Part number';
            all = true;
          }
        }
      }
      if (!all) continue;
      if (it.fields[0].text.includes(q)) score += 8;
      if (implied) {
        score += 5;
        match = match || `Variant ${Object.values(variant).join(' × ')}`;
      }
    }
    score += (f.popularity ?? 0.3) * 3 + (opts.boost?.get(it.entry.key) ?? 0);
    hits.push({ entry: it.entry, variant, spec, score, size, match });
  }
  hits.sort((a, b) => b.score - a.score || a.spec.name.localeCompare(b.spec.name));
  return opts.limit ? hits.slice(0, opts.limit) : hits;
}

/** Manufacturers present in the library (for the filter menu). */
export function manufacturers(): string[] {
  return [...new Set(ensureIndex().map((i) => i.entry.family.manufacturer))].sort();
}

/** Related and alternative components of an entry. */
export function relatedOf(e: LibEntry): { related: LibEntry[]; alternatives: LibEntry[] } {
  const all = entries();
  const find = (id: string) => all.find((x) => x.family.id === id && x.provider.id === e.provider.id) ?? all.find((x) => x.family.id === id);
  const related = (e.family.related ?? []).map(find).filter((x): x is LibEntry => !!x);
  let alternatives = (e.family.alternatives ?? []).map(find).filter((x): x is LibEntry => !!x);
  if (!alternatives.length) alternatives = all.filter((x) => x !== e && x.family.category === e.family.category).slice(0, 4);
  return { related, alternatives };
}
