import type { ComponentFamily, PartRecipe, Solid } from '../types';
import { box, COLORS, cut, cyl, dim, ext, hex, lathe, nearest, parseMetric, ring, specOf, src, union, circ } from './helpers';

// ---------------------------------------------------------------------------
// Metric fasteners and simple mechanical hardware. All dimensions are taken
// from the ISO standards' nominal (max) values; threads are shown as plain
// cylinders (cosmetic thread data is exposed as an interface).
// ---------------------------------------------------------------------------

const SIZES = ['M2', 'M2.5', 'M3', 'M4', 'M5', 'M6', 'M8', 'M10', 'M12'] as const;
type Size = (typeof SIZES)[number];
const D: Record<Size, number> = { M2: 2, 'M2.5': 2.5, M3: 3, M4: 4, M5: 5, M6: 6, M8: 8, M10: 10, M12: 12 };
/** ISO 261 coarse pitch. */
const PITCH: Record<Size, number> = { M2: 0.4, 'M2.5': 0.45, M3: 0.5, M4: 0.7, M5: 0.8, M6: 1, M8: 1.25, M10: 1.5, M12: 1.75 };
/** ISO 273 medium-series clearance holes. */
const CLEAR: Record<Size, number> = { M2: 2.4, 'M2.5': 2.9, M3: 3.4, M4: 4.5, M5: 5.5, M6: 6.6, M8: 9, M10: 11, M12: 13.5 };
/** Common tap drill (coarse thread). */
const TAP: Record<Size, number> = { M2: 1.6, 'M2.5': 2.05, M3: 2.5, M4: 3.3, M5: 4.2, M6: 5, M8: 6.8, M10: 8.5, M12: 10.2 };

const S_ISO261 = src('iso261', 'ISO 261 — ISO general purpose metric screw threads (coarse pitch series)', 'standard');
const S_ISO273 = src('iso273', 'ISO 273 — Clearance holes for bolts and screws (medium series)', 'standard');

const threadDims = (s: Size) => [
  dim('thread', 'Thread', `${s}×${PITCH[s]}`, '', 'standard', 'iso261'),
  dim('clearance', 'Clearance hole (medium)', CLEAR[s], 'mm', 'standard', 'iso273'),
  dim('tapDrill', 'Tap drill', TAP[s], 'mm', 'standard', 'iso261', 'Common tap drill for the coarse pitch (≈ d − P)'),
];

const LENGTHS: Record<Size, number[]> = {
  M2: [3, 4, 5, 6, 8, 10, 12, 16, 20],
  'M2.5': [4, 5, 6, 8, 10, 12, 16, 20, 25],
  M3: [4, 5, 6, 8, 10, 12, 14, 16, 18, 20, 25, 30, 35, 40],
  M4: [5, 6, 8, 10, 12, 14, 16, 20, 25, 30, 35, 40, 45, 50],
  M5: [6, 8, 10, 12, 16, 20, 25, 30, 35, 40, 45, 50, 60],
  M6: [8, 10, 12, 16, 20, 25, 30, 35, 40, 45, 50, 60, 70, 80],
  M8: [10, 12, 16, 20, 25, 30, 35, 40, 45, 50, 60, 70, 80, 100],
  M10: [16, 20, 25, 30, 35, 40, 45, 50, 60, 70, 80, 100],
  M12: [20, 25, 30, 35, 40, 45, 50, 60, 70, 80, 100, 120],
};
const ALL_LENGTHS = [...new Set(Object.values(LENGTHS).flat())].sort((a, b) => a - b);

function metricVariant(q: string, defSize: Size, withLength: boolean): Record<string, string | number> | null {
  const m = parseMetric(q);
  if (!m.size || !(SIZES as readonly string[]).includes(m.size)) return null;
  const size = m.size as Size;
  const v: Record<string, string | number> = { size };
  if (withLength) v.length = m.length ? nearest(LENGTHS[size], m.length) : LENGTHS[size][Math.min(4, LENGTHS[size].length - 1)];
  void defSize;
  return v;
}

const sizeParam = (def: Size) => ({ key: 'size', label: 'Size', options: [...SIZES], default: def });
const lenParam = (def: number) => ({ key: 'length', label: 'Length', options: ALL_LENGTHS, unit: 'mm' as const, default: def });

function pickSize(v: Record<string, string | number>, def: Size): Size {
  return (SIZES as readonly string[]).includes(String(v.size)) ? (v.size as Size) : def;
}
function pickLength(v: Record<string, string | number>, s: Size): number {
  const l = Number(v.length);
  return LENGTHS[s].includes(l) ? l : Number.isFinite(l) && l > 0 ? nearest(LENGTHS[s], l) : LENGTHS[s][4];
}

/** Shank along -Z from the origin (head bearing face at z = 0). */
const shank = (d: number, len: number): Solid => cyl(d, len, [0, 0, -len]);

// ---------- ISO 4762 socket head cap screw ----------

const ISO4762: Record<Size, { dk: number; k: number; s: number; t: number }> = {
  M2: { dk: 3.8, k: 2, s: 1.5, t: 1 },
  'M2.5': { dk: 4.5, k: 2.5, s: 2, t: 1.1 },
  M3: { dk: 5.5, k: 3, s: 2.5, t: 1.3 },
  M4: { dk: 7, k: 4, s: 3, t: 2 },
  M5: { dk: 8.5, k: 5, s: 4, t: 2.5 },
  M6: { dk: 10, k: 6, s: 5, t: 3 },
  M8: { dk: 13, k: 8, s: 6, t: 4 },
  M10: { dk: 16, k: 10, s: 8, t: 5 },
  M12: { dk: 18, k: 12, s: 10, t: 6 },
};

function screwSpec(fam: ComponentFamily, v: Record<string, string | number>, head: (s: Size) => { solid: Solid; height: number; dims: ReturnType<typeof dim>[]; drive: string }, std: { id: string; title: string }, countersunk = false) {
  const s = pickSize(v, 'M3');
  const L = pickLength(v, s);
  const d = D[s];
  const h = head(s);
  // countersunk screws: nominal length includes the head; origin on the flush top face
  const shankLen = countersunk ? L - h.height : L;
  const solid: Solid = countersunk ? union(h.solid, cyl(d, shankLen, [0, 0, -L])) : union(h.solid, shank(d, L));
  const top = countersunk ? 0 : h.height;
  const bottom = -L;
  return specOf(fam, 1, {
    name: `${fam.name.replace(/ \(.*\)$/, '')} ${s}×${L}`,
    mpn: `${std.id.toUpperCase().replace('ISO', 'ISO ')} ${s}×${L}`,
    variant: { size: s, length: L },
    verification: 'standard',
    fidelity: 'simplified',
    dims: [dim('d', 'Nominal diameter', d, 'mm', 'standard', std.id), dim('length', countersunk ? 'Length (overall)' : 'Length (under head)', L, 'mm', 'standard', std.id), ...h.dims, ...threadDims(s)],
    materials: ['Steel 8.8 / 12.9 or A2 stainless'],
    links: {},
    sources: [src(std.id, std.title, 'standard'), S_ISO261, S_ISO273],
    notes: ['Thread shown as a plain cylinder (cosmetic thread in the interfaces).', 'Head chamfers and under-head fillet omitted.'],
    parts: [{ name: `${s}×${L} screw`, color: COLORS.darkGrey, material: 'steel', solid }],
    interfaces: {
      shafts: [{ id: 'thread', label: `Thread ${s}×${PITCH[s]}`, p: [0, 0, countersunk ? -h.height : 0], axis: [0, 0, -1], d, length: shankLen, status: 'standard', src: std.id }],
      mounts: [{ id: 'seat', label: countersunk ? 'Flush top (countersink)' : 'Head bearing face', p: [0, 0, countersunk ? 0 : 0], n: [0, 0, countersunk ? 1 : -1], pattern: `${h.drive}; clearance ${CLEAR[s]} mm`, status: 'standard', src: std.id }],
      clearances: [{ id: 'tool', label: 'Driver access', min: [-h.height, -h.height, top], max: [h.height, h.height, top + Math.max(10, L)], reason: `${h.drive} key access above the head`, status: 'estimated' }],
    },
    tags: [...fam.tags, s, `${s}x${L}`],
    ...(bottom ? {} : {}),
  });
}

const shcs: ComponentFamily = {
  id: 'iso4762',
  name: 'Socket head cap screw (ISO 4762)',
  category: 'Mechanical hardware/Screws',
  manufacturer: 'Standard part',
  mpn: 'ISO 4762 / DIN 912',
  description: 'Hexagon socket head cap screw, metric coarse thread.',
  tags: ['screw', 'bolt', 'cap screw', 'shcs', 'allen', 'hex socket', 'din 912', 'fastener', 'metric'],
  aliases: ['DIN 912', 'cap head', 'SHCS'],
  params: [sizeParam('M3'), lenParam(10)],
  popularity: 1,
  related: ['iso4032', 'iso7089', 'iso10511'],
  alternatives: ['iso7380', 'iso4017', 'iso10642'],
  matchVariant: (q) => metricVariant(q, 'M3', true),
  build(v) {
    return screwSpec(
      this,
      v,
      (s) => {
        const h = ISO4762[s];
        return {
          solid: cut(cyl(h.dk, h.k), ext(hex(h.s), h.t + 0.01, [0, 0, h.k - h.t])),
          height: h.k,
          drive: `Hex key ${h.s} mm`,
          dims: [dim('dk', 'Head diameter', h.dk, 'mm', 'standard', 'iso4762'), dim('k', 'Head height', h.k, 'mm', 'standard', 'iso4762'), dim('s', 'Hex socket', h.s, 'mm', 'standard', 'iso4762'), dim('t', 'Socket depth (min)', h.t, 'mm', 'standard', 'iso4762')],
        };
      },
      { id: 'iso4762', title: 'ISO 4762 — Hexagon socket head cap screws' },
    );
  },
};

// ---------- ISO 7380-1 button head ----------

const ISO7380: Partial<Record<Size, { dk: number; k: number; s: number }>> = {
  M3: { dk: 5.7, k: 1.65, s: 2 },
  M4: { dk: 7.6, k: 2.2, s: 2.5 },
  M5: { dk: 9.5, k: 2.75, s: 3 },
  M6: { dk: 10.5, k: 3.3, s: 4 },
  M8: { dk: 14, k: 4.4, s: 5 },
  M10: { dk: 17.5, k: 5.5, s: 6 },
};

const button: ComponentFamily = {
  id: 'iso7380',
  name: 'Button head socket screw (ISO 7380)',
  category: 'Mechanical hardware/Screws',
  manufacturer: 'Standard part',
  mpn: 'ISO 7380-1',
  description: 'Hexagon socket button head screw, low profile.',
  tags: ['screw', 'button head', 'bhcs', 'dome', 'fastener', 'metric'],
  aliases: ['button cap', 'BHCS'],
  params: [{ ...sizeParam('M3'), options: Object.keys(ISO7380) }, lenParam(10)],
  popularity: 0.7,
  related: ['iso4032', 'iso7089'],
  alternatives: ['iso4762', 'iso10642'],
  matchVariant: (q) => {
    const v = metricVariant(q, 'M3', true);
    return v && ISO7380[v.size as Size] ? v : null;
  },
  build(v) {
    const sz = ISO7380[v.size as Size] ? (v.size as Size) : 'M3';
    return screwSpec(
      this,
      { ...v, size: sz },
      (s) => {
        const h = ISO7380[s]!;
        // dome approximated by a two-step profile (simplified)
        const dome = lathe([[0, 0], [h.dk / 2, 0], [h.dk / 2, h.k * 0.3], [h.dk * 0.32, h.k], [0, h.k]]);
        return {
          solid: cut(dome, ext(hex(h.s), h.k, [0, 0, h.k * 0.35])),
          height: h.k,
          drive: `Hex key ${h.s} mm`,
          dims: [dim('dk', 'Head diameter', h.dk, 'mm', 'standard', 'iso7380'), dim('k', 'Head height', h.k, 'mm', 'standard', 'iso7380'), dim('s', 'Hex socket', h.s, 'mm', 'standard', 'iso7380')],
        };
      },
      { id: 'iso7380', title: 'ISO 7380-1 — Button head screws with hexagon socket' },
    );
  },
};

// ---------- ISO 10642 countersunk ----------

const ISO10642: Partial<Record<Size, { dk: number; k: number; s: number }>> = {
  M3: { dk: 6.72, k: 1.86, s: 2 },
  M4: { dk: 8.96, k: 2.48, s: 2.5 },
  M5: { dk: 11.2, k: 3.1, s: 3 },
  M6: { dk: 13.44, k: 3.72, s: 4 },
  M8: { dk: 17.92, k: 4.96, s: 5 },
  M10: { dk: 22.4, k: 6.2, s: 6 },
  M12: { dk: 26.88, k: 7.44, s: 8 },
};

const countersunk: ComponentFamily = {
  id: 'iso10642',
  name: 'Countersunk socket screw (ISO 10642)',
  category: 'Mechanical hardware/Screws',
  manufacturer: 'Standard part',
  mpn: 'ISO 10642 / DIN 7991',
  description: 'Hexagon socket countersunk (90°) flat head screw.',
  tags: ['screw', 'countersunk', 'flat head', 'csk', 'din 7991', 'fastener', 'metric', 'flush'],
  aliases: ['DIN 7991', 'FHCS'],
  params: [{ ...sizeParam('M3'), options: Object.keys(ISO10642) }, lenParam(10)],
  popularity: 0.6,
  alternatives: ['iso4762', 'iso7380'],
  matchVariant: (q) => {
    const v = metricVariant(q, 'M3', true);
    return v && ISO10642[v.size as Size] ? v : null;
  },
  build(v) {
    const sz = ISO10642[v.size as Size] ? (v.size as Size) : 'M3';
    return screwSpec(
      this,
      { ...v, size: sz },
      (s) => {
        const h = ISO10642[s]!;
        const d = D[s];
        // 90° cone from the head diameter down to the shank (theoretical sharp edge)
        const head = lathe([[0, 0], [h.dk / 2, 0], [d / 2, -h.k], [0, -h.k]]);
        return {
          solid: cut(head, ext(hex(h.s), h.k, [0, 0, -h.k * 0.7])),
          height: h.k,
          drive: `Hex key ${h.s} mm`,
          dims: [dim('dk', 'Head diameter (theoretical)', h.dk, 'mm', 'standard', 'iso10642'), dim('k', 'Head height', h.k, 'mm', 'standard', 'iso10642'), dim('angle', 'Countersink angle', 90, 'deg', 'standard', 'iso10642'), dim('s', 'Hex socket', h.s, 'mm', 'standard', 'iso10642')],
        };
      },
      { id: 'iso10642', title: 'ISO 10642 — Hexagon socket countersunk head screws' },
      true,
    );
  },
};

// ---------- ISO 4017 hex head ----------

const ISO4017: Partial<Record<Size, { s: number; k: number }>> = {
  M3: { s: 5.5, k: 2 },
  M4: { s: 7, k: 2.8 },
  M5: { s: 8, k: 3.5 },
  M6: { s: 10, k: 4 },
  M8: { s: 13, k: 5.3 },
  M10: { s: 16, k: 6.4 },
  M12: { s: 18, k: 7.5 },
};

const hexBolt: ComponentFamily = {
  id: 'iso4017',
  name: 'Hex head screw (ISO 4017)',
  category: 'Mechanical hardware/Screws',
  manufacturer: 'Standard part',
  mpn: 'ISO 4017 / DIN 933',
  description: 'Hexagon head screw, fully threaded.',
  tags: ['screw', 'bolt', 'hex bolt', 'hex head', 'din 933', 'fastener', 'metric', 'set screw'],
  aliases: ['DIN 933', 'hex cap screw'],
  params: [{ ...sizeParam('M6'), options: Object.keys(ISO4017) }, lenParam(20)],
  popularity: 0.6,
  related: ['iso4032', 'iso7089'],
  alternatives: ['iso4762'],
  matchVariant: (q) => {
    const v = metricVariant(q, 'M6', true);
    return v && ISO4017[v.size as Size] ? v : null;
  },
  build(v) {
    const sz = ISO4017[v.size as Size] ? (v.size as Size) : 'M6';
    return screwSpec(
      this,
      { ...v, size: sz },
      (s) => {
        const h = ISO4017[s]!;
        return {
          solid: ext(hex(h.s), h.k),
          height: h.k,
          drive: `Spanner ${h.s} mm`,
          dims: [dim('s', 'Width across flats', h.s, 'mm', 'standard', 'iso4017'), dim('k', 'Head height', h.k, 'mm', 'standard', 'iso4017')],
        };
      },
      { id: 'iso4017', title: 'ISO 4017 — Hexagon head screws, product grades A and B' },
    );
  },
};

// ---------- nuts ----------

const ISO4032: Record<Size, { s: number; m: number }> = {
  M2: { s: 4, m: 1.6 },
  'M2.5': { s: 5, m: 2 },
  M3: { s: 5.5, m: 2.4 },
  M4: { s: 7, m: 3.2 },
  M5: { s: 8, m: 4.7 },
  M6: { s: 10, m: 5.2 },
  M8: { s: 13, m: 6.8 },
  M10: { s: 16, m: 8.4 },
  M12: { s: 18, m: 10.8 },
};

const ISO10511: Partial<Record<Size, { s: number; h: number }>> = {
  M3: { s: 5.5, h: 4 },
  M4: { s: 7, h: 5 },
  M5: { s: 8, h: 5 },
  M6: { s: 10, h: 6 },
  M8: { s: 13, h: 8 },
  M10: { s: 16, h: 10 },
  M12: { s: 18, h: 12 },
};

function nutSpec(fam: ComponentFamily, s: Size, af: number, height: number, std: { id: string; title: string }, nylon: boolean) {
  const d = D[s];
  const body = cut(ext(hex(af), nylon ? height * 0.75 : height), cyl(d, height + 1, [0, 0, -0.5]));
  const parts: PartRecipe[] = [{ name: `${s} nut`, color: COLORS.zinc, material: 'steel', solid: body }];
  if (nylon) parts.push({ name: 'Nylon insert', color: COLORS.white, material: 'nylon', solid: ring(af * 0.86, d * 0.95, height * 0.25, height * 0.75) });
  return specOf(fam, 1, {
    name: `${fam.name.replace(/ \(.*\)$/, '')} ${s}`,
    mpn: `${std.id.toUpperCase().replace('ISO', 'ISO ')} ${s}`,
    variant: { size: s },
    verification: 'standard',
    fidelity: 'simplified',
    dims: [dim('s', 'Width across flats', af, 'mm', 'standard', std.id), dim('m', 'Height', height, 'mm', 'standard', std.id), ...threadDims(s)],
    materials: [nylon ? 'Steel with nylon insert' : 'Steel class 8 / A2 stainless'],
    links: {},
    sources: [src(std.id, std.title, 'standard'), S_ISO261, S_ISO273],
    notes: ['Thread shown as a plain bore at the nominal diameter.', nylon ? 'Insert proportions are illustrative.' : 'Bearing-face chamfers omitted.'],
    parts,
    interfaces: {
      holes: [{ id: 'thread', label: `Thread ${s}×${PITCH[s]}`, p: [0, 0, 0], axis: [0, 0, 1], d, depth: height, thread: `${s}×${PITCH[s]}`, kind: 'threaded', status: 'standard', src: std.id }],
      mounts: [{ id: 'face', label: 'Bearing face', p: [0, 0, 0], n: [0, 0, -1], pattern: `Spanner ${af} mm`, status: 'standard', src: std.id }],
    },
    tags: [...fam.tags, s],
  });
}

const hexNut: ComponentFamily = {
  id: 'iso4032',
  name: 'Hex nut (ISO 4032)',
  category: 'Mechanical hardware/Nuts',
  manufacturer: 'Standard part',
  mpn: 'ISO 4032 / DIN 934',
  description: 'Hexagon regular nut, style 1, metric coarse thread.',
  tags: ['nut', 'hex nut', 'din 934', 'fastener', 'metric'],
  aliases: ['DIN 934'],
  params: [sizeParam('M3')],
  popularity: 0.9,
  related: ['iso4762', 'iso7089'],
  alternatives: ['iso10511'],
  matchVariant: (q) => metricVariant(q, 'M3', false),
  build(v) {
    const s = pickSize(v, 'M3');
    return nutSpec(this, s, ISO4032[s].s, ISO4032[s].m, { id: 'iso4032', title: 'ISO 4032 — Hexagon regular nuts (style 1)' }, false);
  },
};

const nylocNut: ComponentFamily = {
  id: 'iso10511',
  name: 'Nylon insert lock nut (ISO 10511)',
  category: 'Mechanical hardware/Nuts',
  manufacturer: 'Standard part',
  mpn: 'ISO 10511 / DIN 985',
  description: 'Prevailing-torque hexagon thin nut with non-metallic insert.',
  tags: ['nut', 'nyloc', 'lock nut', 'locknut', 'din 985', 'fastener', 'metric'],
  aliases: ['DIN 985', 'nylock'],
  params: [{ ...sizeParam('M3'), options: Object.keys(ISO10511) }],
  popularity: 0.6,
  related: ['iso4762'],
  alternatives: ['iso4032'],
  matchVariant: (q) => {
    const v = metricVariant(q, 'M3', false);
    return v && ISO10511[v.size as Size] ? v : null;
  },
  build(v) {
    const s = ISO10511[v.size as Size] ? (v.size as Size) : 'M3';
    return nutSpec(this, s, ISO10511[s]!.s, ISO10511[s]!.h, { id: 'iso10511', title: 'ISO 10511 — Prevailing torque type hexagon thin nuts with non-metallic insert' }, true);
  },
};

// ---------- washers ----------

const ISO7089: Record<Size, { d1: number; d2: number; h: number }> = {
  M2: { d1: 2.2, d2: 5, h: 0.3 },
  'M2.5': { d1: 2.7, d2: 6, h: 0.5 },
  M3: { d1: 3.2, d2: 7, h: 0.5 },
  M4: { d1: 4.3, d2: 9, h: 0.8 },
  M5: { d1: 5.3, d2: 10, h: 1 },
  M6: { d1: 6.4, d2: 12, h: 1.6 },
  M8: { d1: 8.4, d2: 16, h: 1.6 },
  M10: { d1: 10.5, d2: 20, h: 2 },
  M12: { d1: 13, d2: 24, h: 2.5 },
};

const washer: ComponentFamily = {
  id: 'iso7089',
  name: 'Plain washer (ISO 7089)',
  category: 'Mechanical hardware/Washers',
  manufacturer: 'Standard part',
  mpn: 'ISO 7089 / DIN 125-A',
  description: 'Plain washer, normal series, product grade A.',
  tags: ['washer', 'flat washer', 'din 125', 'fastener', 'metric'],
  aliases: ['DIN 125'],
  params: [sizeParam('M3')],
  popularity: 0.7,
  related: ['iso4762', 'iso4032'],
  matchVariant: (q) => metricVariant(q, 'M3', false),
  build(v) {
    const s = pickSize(v, 'M3');
    const w = ISO7089[s];
    return specOf(this, 1, {
      name: `Plain washer ${s}`,
      mpn: `ISO 7089 ${s}`,
      variant: { size: s },
      verification: 'standard',
      fidelity: 'exact',
      dims: [dim('d1', 'Inner diameter', w.d1, 'mm', 'standard', 'iso7089'), dim('d2', 'Outer diameter', w.d2, 'mm', 'standard', 'iso7089'), dim('h', 'Thickness', w.h, 'mm', 'standard', 'iso7089')],
      materials: ['Steel 200 HV / A2 stainless'],
      links: {},
      sources: [src('iso7089', 'ISO 7089 — Plain washers, normal series, product grade A', 'standard')],
      parts: [{ name: `${s} washer`, color: COLORS.zinc, material: 'steel', solid: ring(w.d2, w.d1, w.h) }],
      interfaces: {
        holes: [{ id: 'bore', label: 'Bore', p: [0, 0, w.h], axis: [0, 0, -1], d: w.d1, depth: w.h, kind: 'through', fastener: s, status: 'standard', src: 'iso7089' }],
        mounts: [
          { id: 'top', label: 'Top face', p: [0, 0, w.h], n: [0, 0, 1], status: 'standard', src: 'iso7089' },
          { id: 'bottom', label: 'Bottom face', p: [0, 0, 0], n: [0, 0, -1], status: 'standard', src: 'iso7089' },
        ],
      },
      tags: [...this.tags, s],
    });
  },
};

// ---------- shafts ----------

const SHAFT_D = [3, 4, 5, 6, 8, 10, 12, 16, 20];
const SHAFT_L = [50, 100, 150, 200, 250, 300, 400, 500, 600, 800, 1000];

const shaft: ComponentFamily = {
  id: 'linear-shaft',
  name: 'Precision linear shaft (h6)',
  category: 'Mechanical hardware/Shafts',
  manufacturer: 'Standard part',
  mpn: 'ISO 286 h6 hardened shaft',
  description: 'Ground, hardened round shaft for linear bearings; diameter tolerance h6.',
  tags: ['shaft', 'rod', 'linear rod', 'smooth rod', 'guide rod', 'axle', 'h6'],
  aliases: ['smooth rod', 'linear rod', 'guide rail rod'],
  params: [
    { key: 'd', label: 'Diameter', options: SHAFT_D, unit: 'mm', default: 8 },
    { key: 'length', label: 'Length', options: SHAFT_L, unit: 'mm', default: 300 },
  ],
  popularity: 0.6,
  related: ['lmuu', 'iso15-bearing'],
  matchVariant: (q) => {
    const m = /(\d+)\s*mm\s*(?:x\s*(\d+))?/i.exec(q) ?? /\bd\s*(\d+)/i.exec(q);
    if (!m) return null;
    const d = nearest(SHAFT_D, +m[1]);
    return { d, ...(m[2] ? { length: nearest(SHAFT_L, +m[2]) } : {}) };
  },
  build(v) {
    const d = SHAFT_D.includes(Number(v.d)) ? Number(v.d) : 8;
    const L = SHAFT_L.includes(Number(v.length)) ? Number(v.length) : 300;
    return specOf(this, 1, {
      name: `Linear shaft Ø${d} × ${L} mm`,
      mpn: `Ø${d} h6 × ${L}`,
      variant: { d, length: L },
      verification: 'standard',
      fidelity: 'exact',
      dims: [dim('d', 'Diameter (h6)', d, 'mm', 'standard', 'iso286'), dim('length', 'Length', L, 'mm', 'standard', 'iso286', 'Cut length as ordered')],
      materials: ['Hardened bearing steel (e.g. Cf53 / SUJ2), chrome plated'],
      mass: { value: Math.round(((Math.PI * d * d) / 4) * L * 7.85e-3 * 10) / 10, status: 'estimated', src: 'iso286' },
      links: {},
      sources: [src('iso286', 'ISO 286-2 — Tolerance classes for shafts (h6)', 'standard')],
      notes: ['Mass computed from the nominal volume at 7.85 g/cm³.'],
      parts: [{ name: `Shaft Ø${d}`, color: COLORS.silver, material: 'stainless', solid: cyl(d, L, [0, 0, 0], 'x') }],
      interfaces: { shafts: [{ id: 'shaft', label: `Shaft Ø${d} h6`, p: [0, 0, 0], axis: [1, 0, 0], d, length: L, status: 'standard', src: 'iso286' }] },
      tags: [...this.tags, `${d}mm`],
    });
  },
};

// ---------- springs (parametric, from the user's spring data) ----------

const spring: ComponentFamily = {
  id: 'compression-spring',
  name: 'Compression spring (parametric envelope)',
  category: 'Mechanical hardware/Springs',
  manufacturer: 'Generic',
  mpn: 'Parametric',
  description: 'Helical compression spring shown as its free-length envelope. Enter the values from your spring supplier’s datasheet.',
  tags: ['spring', 'compression spring', 'coil spring', 'helical'],
  params: [
    { key: 'od', label: 'Outer diameter', options: [4, 5, 6, 8, 10, 12, 16, 20], unit: 'mm', default: 8 },
    { key: 'wire', label: 'Wire diameter', options: [0.4, 0.5, 0.6, 0.8, 1, 1.2, 1.5, 2], unit: 'mm', default: 0.8 },
    { key: 'length', label: 'Free length', options: [10, 15, 20, 25, 30, 40, 50, 60], unit: 'mm', default: 20 },
  ],
  popularity: 0.3,
  build(v) {
    const od = Number(v.od) || 8,
      w = Number(v.wire) || 0.8,
      L = Number(v.length) || 20;
    return specOf(this, 1, {
      name: `Compression spring OD ${od} × wire ${w} × L0 ${L}`,
      variant: { od, wire: w, length: L },
      verification: 'estimated',
      fidelity: 'envelope',
      dims: [dim('od', 'Outer diameter', od, 'mm', 'estimated', undefined, 'Value you selected'), dim('wire', 'Wire diameter', w, 'mm', 'estimated', undefined, 'Value you selected'), dim('length', 'Free length', L, 'mm', 'estimated', undefined, 'Value you selected')],
      links: {},
      sources: [],
      notes: ['Not a specific catalogue part: geometry is the envelope of the values you choose. Replace with your supplier’s data for rate and solid length.'],
      parts: [{ name: 'Spring envelope', color: COLORS.steel, material: 'steel', solid: ring(od, od - 2 * w, L) }],
      interfaces: { mounts: [{ id: 'seat', label: 'Seat', p: [0, 0, 0], n: [0, 0, -1], status: 'estimated' }] },
    });
  },
};

// ---------- couplings, brackets, hinges (parametric envelopes) ----------

const TYPICAL = 'Typical size for this part type, not a specific catalogue item — enter your supplier’s values';

const coupling: ComponentFamily = {
  id: 'shaft-coupling',
  name: 'Shaft coupling (parametric)',
  category: 'Mechanical hardware/Couplings',
  manufacturer: 'Generic',
  mpn: 'Parametric',
  description: 'Clamp / flexible shaft coupling envelope joining two shafts (e.g. a NEMA 17 motor to a Tr8 lead screw).',
  tags: ['coupling', 'shaft coupler', 'flexible coupling', 'motor coupling', '5x8', 'lead screw'],
  aliases: ['5x8 coupler', 'flex coupling'],
  params: [
    { key: 'bore1', label: 'Bore 1', options: [3, 4, 5, 6, 6.35, 8, 10, 12], unit: 'mm', default: 5 },
    { key: 'bore2', label: 'Bore 2', options: [3, 4, 5, 6, 6.35, 8, 10, 12], unit: 'mm', default: 8 },
    { key: 'od', label: 'Outer diameter', options: [14, 16, 19, 20, 25, 30], unit: 'mm', default: 19 },
    { key: 'length', label: 'Length', options: [20, 22, 25, 30, 35], unit: 'mm', default: 25 },
  ],
  popularity: 0.5,
  related: ['nema17', 'leadscrew-tr8'],
  matchVariant: (q) => {
    const m = /(\d+(?:\.\d+)?)\s*[x×]\s*(\d+(?:\.\d+)?)/.exec(q);
    return m ? { bore1: +m[1], bore2: +m[2] } : null;
  },
  build(v) {
    const b1 = Number(v.bore1) || 5,
      b2 = Number(v.bore2) || 8,
      od = Number(v.od) || 19,
      L = Number(v.length) || 25;
    return specOf(this, 1, {
      name: `Shaft coupling ${b1}×${b2} mm (Ø${od} × ${L})`,
      mpn: `Coupling ${b1}x${b2} D${od}L${L}`,
      variant: { bore1: b1, bore2: b2, od, length: L },
      verification: 'estimated',
      fidelity: 'envelope',
      dims: [dim('bore1', 'Bore 1', b1, 'mm', 'estimated', undefined, 'Value you selected'), dim('bore2', 'Bore 2', b2, 'mm', 'estimated', undefined, 'Value you selected'), dim('od', 'Outer diameter', od, 'mm', 'estimated', undefined, TYPICAL), dim('length', 'Length', L, 'mm', 'estimated', undefined, TYPICAL)],
      links: {},
      sources: [],
      notes: ['Envelope only (no slots / clamp screws). Check your coupling’s datasheet for bore depth and set-screw positions.'],
      parts: [{ name: 'Coupling', color: COLORS.aluminium, material: 'aluminium', solid: cut(cyl(od, L), cyl(b1, L / 2 + 0.01, [0, 0, -0.01]), cyl(b2, L / 2 + 0.01, [0, 0, L / 2])) }],
      interfaces: {
        holes: [
          { id: 'b1', label: `Bore Ø${b1}`, p: [0, 0, 0], axis: [0, 0, 1], d: b1, depth: L / 2, kind: 'bore', status: 'estimated' },
          { id: 'b2', label: `Bore Ø${b2}`, p: [0, 0, L], axis: [0, 0, -1], d: b2, depth: L / 2, kind: 'bore', status: 'estimated' },
        ],
      },
    });
  },
};

const bracket: ComponentFamily = {
  id: 'corner-bracket',
  name: 'Corner bracket (parametric)',
  category: 'Mechanical hardware/Brackets',
  manufacturer: 'Generic',
  mpn: 'Parametric',
  description: 'L-shaped angle bracket with one mounting hole per leg (e.g. for 20-series extrusion).',
  tags: ['bracket', 'corner bracket', 'angle bracket', 'l bracket', 'extrusion bracket', '2020'],
  params: [
    { key: 'leg', label: 'Leg length', options: [20, 28, 40, 60], unit: 'mm', default: 20 },
    { key: 'width', label: 'Width', options: [10, 18, 20, 30], unit: 'mm', default: 18 },
    { key: 'thickness', label: 'Thickness', options: [2, 3, 4, 5], unit: 'mm', default: 4 },
    { key: 'hole', label: 'Hole', options: [3.4, 4.5, 5.5, 6.6], unit: 'mm', default: 5.5 },
  ],
  popularity: 0.45,
  related: ['alu-extrusion-20', 'iso4762'],
  build(v) {
    const L = Number(v.leg) || 20,
      W = Number(v.width) || 18,
      t = Number(v.thickness) || 4,
      h = Number(v.hole) || 5.5;
    const body = cut(union(box(L, W, t), box(t, W, L)), cyl(h, t + 0.02, [L / 2 + t / 2, W / 2, -0.01]), cyl(h, t + 0.02, [-0.01, W / 2, L / 2 + t / 2], 'x'));
    return specOf(this, 1, {
      name: `Corner bracket ${L}×${L}×${W}, ${t} mm`,
      variant: { leg: L, width: W, thickness: t, hole: h },
      verification: 'estimated',
      fidelity: 'envelope',
      dims: [dim('leg', 'Leg length', L, 'mm', 'estimated', undefined, 'Value you selected'), dim('width', 'Width', W, 'mm', 'estimated', undefined, 'Value you selected'), dim('t', 'Thickness', t, 'mm', 'estimated', undefined, 'Value you selected'), dim('hole', 'Hole (ISO 273 medium clearance sizes)', h, 'mm', 'standard', 'iso273')],
      links: {},
      sources: [S_ISO273],
      notes: ['Not a specific catalogue part: choose values that match your bracket. Holes use ISO 273 medium clearance sizes (M3 3.4, M4 4.5, M5 5.5, M6 6.6).'],
      parts: [{ name: 'Bracket', color: COLORS.aluminium, material: 'aluminium', solid: body }],
      interfaces: {
        holes: [
          { id: 'h1', label: 'Hole (base leg)', p: [L / 2 + t / 2, W / 2, t], axis: [0, 0, -1], d: h, kind: 'mounting', status: 'estimated' },
          { id: 'h2', label: 'Hole (upright leg)', p: [t, W / 2, L / 2 + t / 2], axis: [-1, 0, 0], d: h, kind: 'mounting', status: 'estimated' },
        ],
        mounts: [
          { id: 'base', label: 'Base face', p: [L / 2, W / 2, 0], n: [0, 0, -1], status: 'estimated' },
          { id: 'upright', label: 'Upright face', p: [0, W / 2, L / 2], n: [-1, 0, 0], status: 'estimated' },
        ],
      },
    });
  },
};

const hinge: ComponentFamily = {
  id: 'butt-hinge',
  name: 'Butt hinge (parametric)',
  category: 'Mechanical hardware/Hinges',
  manufacturer: 'Generic',
  mpn: 'Parametric',
  description: 'Two-leaf butt hinge shown open flat, with a pin axis interface for revolute joints.',
  tags: ['hinge', 'butt hinge', 'door hinge', 'lid hinge', 'pivot'],
  params: [
    { key: 'length', label: 'Length', options: [25, 38, 50, 75, 100], unit: 'mm', default: 38 },
    { key: 'width', label: 'Open width', options: [20, 25, 38, 50, 64], unit: 'mm', default: 38 },
    { key: 'thickness', label: 'Leaf thickness', options: [1, 1.5, 2, 2.5], unit: 'mm', default: 1.5 },
  ],
  popularity: 0.4,
  build(v) {
    const L = Number(v.length) || 38,
      W = Number(v.width) || 38,
      t = Number(v.thickness) || 1.5;
    const knuckle = t * 3;
    const leaves = union(box(W / 2 - knuckle / 2, L, t, [-W / 2, -L / 2, 0]), box(W / 2 - knuckle / 2, L, t, [knuckle / 2, -L / 2, 0]), cyl(knuckle, L, [0, -L / 2, knuckle / 2], 'y'));
    return specOf(this, 1, {
      name: `Butt hinge ${L} × ${W} mm`,
      variant: { length: L, width: W, thickness: t },
      verification: 'estimated',
      fidelity: 'envelope',
      dims: [dim('length', 'Length', L, 'mm', 'estimated', undefined, 'Value you selected'), dim('width', 'Open width', W, 'mm', 'estimated', undefined, 'Value you selected'), dim('t', 'Leaf thickness', t, 'mm', 'estimated', undefined, 'Value you selected'), dim('knuckle', 'Knuckle Ø', knuckle, 'mm', 'estimated', undefined, TYPICAL)],
      links: {},
      sources: [],
      notes: ['Screw holes not modelled: check your hinge’s hole pattern.', 'Use the pin axis with a revolute Joint to animate the lid.'],
      parts: [{ name: 'Hinge', color: COLORS.steel, material: 'stainless', solid: leaves }],
      interfaces: {
        shafts: [{ id: 'pin', label: 'Hinge pin axis', p: [0, -L / 2, knuckle / 2], axis: [0, 1, 0], d: knuckle / 3, length: L, status: 'estimated' }],
        mounts: [
          { id: 'leafA', label: 'Leaf A', p: [-W / 4, 0, 0], n: [0, 0, -1], status: 'estimated' },
          { id: 'leafB', label: 'Leaf B', p: [W / 4, 0, 0], n: [0, 0, -1], status: 'estimated' },
        ],
      },
    });
  },
};

export const HARDWARE: ComponentFamily[] = [shcs, button, countersunk, hexBolt, hexNut, nylocNut, washer, shaft, spring, coupling, bracket, hinge];

/** Exposed for other catalog files (clearance holes for mounting patterns). */
export { CLEAR as CLEARANCE_HOLES, circ };
