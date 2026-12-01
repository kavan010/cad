// ---------------------------------------------------------------------------
// STEP (ISO 10303-21) product structure reader.
//
// The kernel's STEP reader yields geometry only. This module reads the
// assembly structure from the file text: products (names, part numbers),
// NEXT_ASSEMBLY_USAGE_OCCURRENCE instances, their placement transforms and
// how many solids each part holds. The kernel matches OCCT's located solids to
// these instances by transform, so names and nesting survive the import.
// ---------------------------------------------------------------------------

export type StepValue = string | number | null | { ref: number } | { enum: string } | { typed: string; args: StepValue[] } | StepValue[];

export interface StepEntity {
  id: number;
  /** Simple entity: one type. Complex entity: several (type, args) parts. */
  parts: { type: string; args: StepValue[] }[];
}

export interface StepHeader {
  fileName?: string;
  author?: string;
  organization?: string;
  originatingSystem?: string;
  schema?: string;
  timestamp?: string;
}

// ---------- tokenizer / parser ----------

function parseArgs(src: string, start: number): { args: StepValue[]; end: number } {
  // src[start] === '('
  const out: StepValue[] = [];
  let i = start + 1;
  const n = src.length;
  const skipWs = () => {
    while (i < n && /\s/.test(src[i])) i++;
  };
  while (i < n) {
    skipWs();
    const c = src[i];
    if (c === ')') return { args: out, end: i + 1 };
    if (c === ',') {
      i++;
      continue;
    }
    if (c === "'") {
      let s = '';
      i++;
      while (i < n) {
        if (src[i] === "'") {
          if (src[i + 1] === "'") {
            s += "'";
            i += 2;
            continue;
          }
          i++;
          break;
        }
        s += src[i++];
      }
      out.push(decodeStepString(s));
      continue;
    }
    if (c === '#') {
      let j = i + 1;
      while (j < n && /\d/.test(src[j])) j++;
      out.push({ ref: parseInt(src.slice(i + 1, j), 10) });
      i = j;
      continue;
    }
    if (c === '.') {
      const j = src.indexOf('.', i + 1);
      out.push({ enum: src.slice(i + 1, j) });
      i = j + 1;
      continue;
    }
    if (c === '$' || c === '*') {
      out.push(null);
      i++;
      continue;
    }
    if (c === '(') {
      const r = parseArgs(src, i);
      out.push(r.args);
      i = r.end;
      continue;
    }
    if (/[-+\d.]/.test(c)) {
      let j = i + 1;
      while (j < n && /[-+\d.eE]/.test(src[j])) j++;
      out.push(parseFloat(src.slice(i, j)));
      i = j;
      continue;
    }
    if (/[A-Za-z_]/.test(c)) {
      let j = i + 1;
      while (j < n && /[A-Za-z0-9_]/.test(src[j])) j++;
      const name = src.slice(i, j).toUpperCase();
      i = j;
      skipWs();
      if (src[i] === '(') {
        const r = parseArgs(src, i);
        out.push({ typed: name, args: r.args });
        i = r.end;
      } else out.push({ enum: name });
      continue;
    }
    i++;
  }
  return { args: out, end: n };
}

/** Decode \X2\...\X0\ (UTF-16 hex) and \X\hh escapes used for non-ASCII names. */
export function decodeStepString(s: string): string {
  return s
    .replace(/\\X2\\([0-9A-Fa-f]+)\\X0\\/g, (_m, hex: string) => {
      let out = '';
      for (let k = 0; k + 4 <= hex.length; k += 4) out += String.fromCharCode(parseInt(hex.slice(k, k + 4), 16));
      return out;
    })
    .replace(/\\X\\([0-9A-Fa-f]{2})/g, (_m, h: string) => String.fromCharCode(parseInt(h, 16)))
    .replace(/\\S\\(.)/g, (_m, ch: string) => String.fromCharCode(ch.charCodeAt(0) + 128));
}

/** Split a STEP file into entities (comments removed). */
export function parseStepEntities(text: string): { entities: Map<number, StepEntity>; header: StepHeader } {
  const header: StepHeader = {};
  const clean = text.replace(/\/\*[\s\S]*?\*\//g, '');
  const hs = clean.indexOf('HEADER;');
  const ds = clean.indexOf('DATA;');
  if (hs >= 0 && ds > hs) {
    const h = clean.slice(hs, ds);
    const fn = /FILE_NAME\s*\(/.exec(h);
    if (fn) {
      const a = parseArgs(h, fn.index + fn[0].length - 1).args;
      header.fileName = typeof a[0] === 'string' ? a[0] : undefined;
      header.timestamp = typeof a[1] === 'string' ? a[1] : undefined;
      header.author = Array.isArray(a[2]) ? a[2].filter((x) => typeof x === 'string' && x).join(', ') : undefined;
      header.organization = Array.isArray(a[3]) ? a[3].filter((x) => typeof x === 'string' && x).join(', ') : undefined;
      header.originatingSystem = typeof a[5] === 'string' ? a[5] : undefined;
    }
    const sc = /FILE_SCHEMA\s*\(\s*\(\s*'([^']*)'/.exec(h);
    if (sc) header.schema = sc[1];
  }
  const entities = new Map<number, StepEntity>();
  const body = ds >= 0 ? clean.slice(ds + 5) : clean;
  const re = /#(\d+)\s*=\s*/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(body))) {
    const id = parseInt(m[1], 10);
    let i = re.lastIndex;
    const parts: StepEntity['parts'] = [];
    if (body[i] === '(') {
      // complex entity: (TYPE(args) TYPE(args) ...)
      i++;
      while (i < body.length) {
        while (/\s/.test(body[i])) i++;
        if (body[i] === ')') {
          i++;
          break;
        }
        let j = i;
        while (/[A-Za-z0-9_]/.test(body[j])) j++;
        const type = body.slice(i, j).toUpperCase();
        while (/\s/.test(body[j])) j++;
        const r = parseArgs(body, j);
        parts.push({ type, args: r.args });
        i = r.end;
      }
    } else {
      let j = i;
      while (/[A-Za-z0-9_]/.test(body[j])) j++;
      const type = body.slice(i, j).toUpperCase();
      while (/\s/.test(body[j])) j++;
      if (body[j] !== '(') continue;
      const r = parseArgs(body, j);
      parts.push({ type, args: r.args });
      i = r.end;
    }
    entities.set(id, { id, parts });
    re.lastIndex = i;
  }
  return { entities, header };
}

// ---------- structure ----------

export interface StepInstance {
  /** Display name (product name; instance name when the product is reused). */
  name: string;
  product: string;
  partNumber?: string;
  description?: string;
  /** Placement relative to the parent (row-major 3x4, file units). */
  xf: number[];
  /** Solids defined directly by this product's shape. */
  solidCount: number;
  children: StepInstance[];
}

export interface StepStructure {
  header: StepHeader;
  /** Millimetres per file length unit. */
  unitMm: number;
  roots: StepInstance[];
  /** Total solids in the flattened tree. */
  solidCount: number;
  productCount: number;
  isAssembly: boolean;
}

type V = number[];

const ID: number[] = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];

function mul(a: number[], b: number[]): number[] {
  const o = new Array(12).fill(0);
  for (let r = 0; r < 3; r++)
    for (let c = 0; c < 4; c++) {
      let v = c === 3 ? a[r * 4 + 3] : 0;
      for (let k = 0; k < 3; k++) v += a[r * 4 + k] * b[k * 4 + c];
      o[r * 4 + c] = v;
    }
  return o;
}

function inv(m: number[]): number[] {
  const Rt = [m[0], m[4], m[8], m[1], m[5], m[9], m[2], m[6], m[10]];
  const t = [m[3], m[7], m[11]];
  return [Rt[0], Rt[1], Rt[2], -(Rt[0] * t[0] + Rt[1] * t[1] + Rt[2] * t[2]), Rt[3], Rt[4], Rt[5], -(Rt[3] * t[0] + Rt[4] * t[1] + Rt[5] * t[2]), Rt[6], Rt[7], Rt[8], -(Rt[6] * t[0] + Rt[7] * t[1] + Rt[8] * t[2])];
}

export const composeXf = mul;
export const invertXf = inv;

const norm = (v: V) => {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
};
const cross = (a: V, b: V) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

export function readStepStructure(text: string): StepStructure {
  const { entities, header } = parseStepEntities(text);
  const byType = new Map<string, StepEntity[]>();
  for (const e of entities.values())
    for (const p of e.parts) {
      const l = byType.get(p.type);
      if (l) l.push(e);
      else byType.set(p.type, [e]);
    }
  const part = (e: StepEntity | undefined, type: string) => e?.parts.find((p) => p.type === type);
  const ref = (v: StepValue | undefined): number | null => (v && typeof v === 'object' && !Array.isArray(v) && 'ref' in v ? v.ref : null);
  const get = (v: StepValue | undefined) => {
    const r = ref(v);
    return r === null ? undefined : entities.get(r);
  };
  const str = (v: StepValue | undefined) => (typeof v === 'string' ? v : '');

  // ---- units ----
  let unitMm = 1;
  for (const e of byType.get('LENGTH_UNIT') ?? []) {
    const si = part(e, 'SI_UNIT');
    if (si) {
      const prefix = (si.args[0] as { enum?: string } | null)?.enum;
      const unit = (si.args[1] as { enum?: string } | null)?.enum;
      if (unit === 'METRE') unitMm = prefix === 'MILLI' ? 1 : prefix === 'CENTI' ? 10 : prefix === 'MICRO' ? 0.001 : prefix === 'KILO' ? 1e6 : !prefix ? 1000 : 1;
    }
    const cb = part(e, 'CONVERSION_BASED_UNIT');
    if (cb) {
      const nm = str(cb.args[0]).toUpperCase();
      if (/INCH/.test(nm)) unitMm = 25.4;
      else if (/FOOT/.test(nm)) unitMm = 304.8;
      else {
        const mwu = get(cb.args[1]);
        const lm = mwu?.parts[0]?.args[0] as { typed?: string; args?: StepValue[] } | undefined;
        if (lm && typeof lm === 'object' && 'args' in lm && typeof lm.args?.[0] === 'number') unitMm = lm.args[0] as number;
      }
    }
    break;
  }

  // ---- geometry helpers ----
  const point = (e: StepEntity | undefined): V => {
    const c = part(e, 'CARTESIAN_POINT');
    const a = c?.args[1];
    return Array.isArray(a) ? [Number(a[0]) || 0, Number(a[1]) || 0, Number(a[2]) || 0] : [0, 0, 0];
  };
  const dir = (e: StepEntity | undefined, def: V): V => {
    const c = part(e, 'DIRECTION');
    const a = c?.args[1];
    return Array.isArray(a) ? norm([Number(a[0]) || 0, Number(a[1]) || 0, Number(a[2]) || 0]) : def;
  };
  const axis2 = (e: StepEntity | undefined): number[] => {
    const a = part(e, 'AXIS2_PLACEMENT_3D');
    if (!a) return ID;
    const o = point(get(a.args[1]));
    const z = dir(get(a.args[2]), [0, 0, 1]);
    let x = dir(get(a.args[3]), Math.abs(z[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]);
    // orthonormalise x against z
    const d = x[0] * z[0] + x[1] * z[1] + x[2] * z[2];
    x = norm([x[0] - d * z[0], x[1] - d * z[1], x[2] - d * z[2]]);
    const y = cross(z, x);
    return [x[0], y[0], z[0], o[0], x[1], y[1], z[1], o[1], x[2], y[2], z[2], o[2]];
  };

  // ---- products ----
  const productOfPD = new Map<number, { name: string; pn: string; desc: string }>();
  for (const e of byType.get('PRODUCT_DEFINITION') ?? []) {
    const pd = part(e, 'PRODUCT_DEFINITION')!;
    const pdf = get(pd.args[2]);
    const pdfp = pdf?.parts.find((p) => p.type.startsWith('PRODUCT_DEFINITION_FORMATION'));
    const prod = part(get(pdfp?.args[2]), 'PRODUCT');
    const pn = str(prod?.args[0]);
    const name = str(prod?.args[1]) || pn || `Part ${e.id}`;
    productOfPD.set(e.id, { name, pn, desc: str(prod?.args[2]) });
  }

  // PDS -> definition (PD or NAUO)
  const pdsOf = new Map<number, number>();
  for (const e of byType.get('PRODUCT_DEFINITION_SHAPE') ?? []) {
    const d = ref(part(e, 'PRODUCT_DEFINITION_SHAPE')!.args[2]);
    if (d !== null) pdsOf.set(d, e.id);
  }
  // PDS -> shape representation
  const repOfPDS = new Map<number, number>();
  for (const e of byType.get('SHAPE_DEFINITION_REPRESENTATION') ?? []) {
    const sdr = part(e, 'SHAPE_DEFINITION_REPRESENTATION')!;
    const a = ref(sdr.args[0]),
      r = ref(sdr.args[1]);
    if (a !== null && r !== null) repOfPDS.set(a, r);
  }
  // representation -> related representations (SRR without transformation)
  const repLinks = new Map<number, number[]>();
  for (const e of [...(byType.get('SHAPE_REPRESENTATION_RELATIONSHIP') ?? []), ...(byType.get('REPRESENTATION_RELATIONSHIP') ?? [])]) {
    if (e.parts.some((p) => p.type === 'REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION')) continue;
    const rr = e.parts.find((p) => p.type === 'SHAPE_REPRESENTATION_RELATIONSHIP' || p.type === 'REPRESENTATION_RELATIONSHIP')!;
    const r1 = ref(rr.args[2]),
      r2 = ref(rr.args[3]);
    if (r1 === null || r2 === null) continue;
    repLinks.set(r1, [...(repLinks.get(r1) ?? []), r2]);
    repLinks.set(r2, [...(repLinks.get(r2) ?? []), r1]);
  }
  const SOLID_TYPES = new Set(['MANIFOLD_SOLID_BREP', 'BREP_WITH_VOIDS', 'FACETED_BREP']);
  const solidsInRep = (repId: number, seen = new Set<number>()): number => {
    if (seen.has(repId)) return 0;
    seen.add(repId);
    const rep = entities.get(repId);
    if (!rep) return 0;
    let n = 0;
    const items = rep.parts[0]?.args[1];
    if (Array.isArray(items))
      for (const it of items) {
        const ie = get(it);
        if (ie && ie.parts.some((p) => SOLID_TYPES.has(p.type))) n++;
      }
    for (const other of repLinks.get(repId) ?? []) {
      const oe = entities.get(other);
      // only follow links into geometric representations (not into the parent assembly)
      if (oe && oe.parts.some((p) => /BREP_SHAPE_REPRESENTATION|MANIFOLD_SURFACE_SHAPE_REPRESENTATION|^SHAPE_REPRESENTATION$/.test(p.type))) n += solidsInRep(other, seen);
    }
    return n;
  };

  // ---- assembly usages with their transforms ----
  const cdsrOfPDS = new Map<number, { a1: number[]; a2: number[]; rep1: number | null; rep2: number | null }>();
  for (const e of byType.get('CONTEXT_DEPENDENT_SHAPE_REPRESENTATION') ?? []) {
    const c = part(e, 'CONTEXT_DEPENDENT_SHAPE_REPRESENTATION')!;
    const rr = get(c.args[0]);
    const pds = ref(c.args[1]);
    if (!rr || pds === null) continue;
    const rrPart = rr.parts.find((p) => p.type === 'REPRESENTATION_RELATIONSHIP');
    const rrt = rr.parts.find((p) => p.type === 'REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION');
    const idt = part(get(rrt?.args[0]), 'ITEM_DEFINED_TRANSFORMATION');
    if (!idt || !rrPart) continue;
    cdsrOfPDS.set(pds, { a1: axis2(get(idt.args[2])), a2: axis2(get(idt.args[3])), rep1: ref(rrPart.args[2]), rep2: ref(rrPart.args[3]) });
  }
  const repOfPD = (pd: number) => {
    const pds = pdsOf.get(pd);
    return pds !== undefined ? repOfPDS.get(pds) : undefined;
  };
  const usages = new Map<number, { child: number; name: string; xf: number[] }[]>();
  const usedAsChild = new Set<number>();
  for (const e of byType.get('NEXT_ASSEMBLY_USAGE_OCCURRENCE') ?? []) {
    const n = part(e, 'NEXT_ASSEMBLY_USAGE_OCCURRENCE')!;
    const parent = ref(n.args[3]),
      child = ref(n.args[4]);
    if (parent === null || child === null) continue;
    const pds = pdsOf.get(e.id);
    const t = pds !== undefined ? cdsrOfPDS.get(pds) : undefined;
    let xf = ID;
    if (t) {
      // the transformation maps item1 onto item2 in the direction rep_1 -> rep_2;
      // when rep_1 is the parent's representation the relation is reversed (as in OCCT)
      const parentRep = repOfPD(parent);
      const reversed = t.rep1 !== null && t.rep1 === parentRep;
      const m = mul(t.a2, inv(t.a1));
      xf = reversed ? inv(m) : m;
    }
    usages.set(parent, [...(usages.get(parent) ?? []), { child, name: str(n.args[1]), xf }]);
    usedAsChild.add(child);
  }

  const solidCountOfPD = (pd: number) => {
    const rep = repOfPD(pd);
    return rep !== undefined ? solidsInRep(rep) : 0;
  };

  let total = 0;
  const build = (pd: number, name: string, xf: number[], depth: number): StepInstance => {
    const prod = productOfPD.get(pd) ?? { name: `Part ${pd}`, pn: '', desc: '' };
    const kids = depth > 32 ? [] : (usages.get(pd) ?? []);
    const own = kids.length ? 0 : solidCountOfPD(pd);
    total += own;
    const seen = new Map<string, number>();
    return {
      name,
      product: prod.name,
      partNumber: prod.pn && prod.pn !== prod.name ? prod.pn : undefined,
      description: prod.desc || undefined,
      xf,
      solidCount: own,
      children: kids.map((k) => {
        const cp = productOfPD.get(k.child);
        const base = cp?.name ?? `Part ${k.child}`;
        const count = (seen.get(base) ?? 0) + 1;
        seen.set(base, count);
        const reuse = kids.filter((x) => productOfPD.get(x.child)?.name === base).length > 1;
        return build(k.child, reuse ? `${base}:${count}` : base, k.xf, depth + 1);
      }),
    };
  };
  const rootPDs = [...productOfPD.keys()].filter((pd) => !usedAsChild.has(pd));
  const roots = rootPDs.map((pd) => build(pd, productOfPD.get(pd)!.name, ID, 0));
  if (!roots.length) {
    // no product structure at all: count solids directly
    total = (byType.get('MANIFOLD_SOLID_BREP')?.length ?? 0) + (byType.get('BREP_WITH_VOIDS')?.length ?? 0);
  }
  return { header, unitMm, roots, solidCount: total, productCount: productOfPD.size, isAssembly: usages.size > 0 };
}

/** Leaf instances in depth-first order with their world transforms (scaled to mm). */
export function flattenInstances(s: StepStructure): { path: number[]; node: StepInstance; world: number[] }[] {
  const out: { path: number[]; node: StepInstance; world: number[] }[] = [];
  const walk = (n: StepInstance, parent: number[], path: number[]) => {
    const w = mul(parent, n.xf);
    if (n.solidCount > 0) out.push({ path, node: n, world: [w[0], w[1], w[2], w[3] * s.unitMm, w[4], w[5], w[6], w[7] * s.unitMm, w[8], w[9], w[10], w[11] * s.unitMm] });
    n.children.forEach((c, i) => walk(c, w, [...path, i]));
  };
  s.roots.forEach((r, i) => walk(r, ID, [i]));
  return out;
}

/**
 * Assign each solid (with its location from the kernel, mm) to a leaf instance.
 * Returns, per solid, the index into `flattenInstances` or -1.
 */
export function matchSolidsToInstances(solidXfs: number[][], leaves: { node: StepInstance; world: number[] }[], tolMm = 1e-3): number[] {
  const remaining = leaves.map((l) => l.node.solidCount);
  const close = (a: number[], b: number[]) => {
    for (const i of [0, 1, 2, 4, 5, 6, 8, 9, 10]) if (Math.abs(a[i] - b[i]) > 1e-4) return false;
    for (const i of [3, 7, 11]) if (Math.abs(a[i] - b[i]) > tolMm * Math.max(1, Math.abs(b[i]))) return false;
    return true;
  };
  const out = solidXfs.map((xf) => {
    const k = leaves.findIndex((l, i) => remaining[i] > 0 && close(xf, l.world));
    if (k >= 0) remaining[k]--;
    return k;
  });
  // unmatched solids: fall back to reading order when the counts agree
  if (out.some((k) => k < 0)) {
    const total = leaves.reduce((s, l) => s + l.node.solidCount, 0);
    if (total === solidXfs.length) {
      const seq: number[] = [];
      leaves.forEach((l, i) => {
        for (let k = 0; k < l.node.solidCount; k++) seq.push(i);
      });
      return seq;
    }
  }
  return out;
}
