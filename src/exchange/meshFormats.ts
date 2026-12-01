import { unzipSync, strFromU8 } from 'fflate';
import { weld, type MeshObject } from './mesh';

// ---------------------------------------------------------------------------
// Mesh file readers: STL (ASCII + binary), OBJ and 3MF. All return welded
// meshes in the file's own length unit plus that unit's size in mm when the
// format declares one (3MF); STL and OBJ carry no unit.
// ---------------------------------------------------------------------------

export interface MeshFile {
  objects: MeshObject[];
  /** Millimetres per file unit when the file declares it, else null. */
  unitMm: number | null;
  warnings: string[];
}

export class ImportError extends Error {}

// ---------- STL ----------

function isBinaryStl(bytes: Uint8Array): boolean {
  if (bytes.length < 84) return false;
  const n = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(80, true);
  if (84 + n * 50 === bytes.length) return true;
  // ASCII files start with "solid" and contain "facet"
  const head = strFromU8(bytes.subarray(0, Math.min(bytes.length, 512)));
  return !(/^\s*solid/.test(head) && /facet|endsolid/.test(strFromU8(bytes.subarray(0, Math.min(bytes.length, 4096)))));
}

export function parseStl(bytes: Uint8Array, name = 'Mesh'): MeshFile {
  const warnings: string[] = [];
  if (isBinaryStl(bytes)) {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const n = dv.getUint32(80, true);
    if (84 + n * 50 > bytes.length) throw new ImportError(`The STL file is truncated: it declares ${n} triangles but holds ${Math.floor((bytes.length - 84) / 50)}`);
    const pos = new Float32Array(n * 9);
    for (let i = 0; i < n; i++) {
      const o = 84 + i * 50 + 12;
      for (let k = 0; k < 9; k++) pos[i * 9 + k] = dv.getFloat32(o + k * 4, true);
    }
    if (!n) throw new ImportError('The STL file contains no triangles');
    const w = weld(pos, null);
    return { objects: [{ name, ...w }], unitMm: null, warnings };
  }
  const text = strFromU8(bytes);
  const objects: MeshObject[] = [];
  const solidRe = /solid\s*([^\n\r]*)[\s\S]*?endsolid/g;
  const blocks = [...text.matchAll(solidRe)];
  const parseBlock = (src: string, label: string) => {
    const nums: number[] = [];
    const vre = /vertex\s+([-+0-9.eE]+)\s+([-+0-9.eE]+)\s+([-+0-9.eE]+)/g;
    for (const m of src.matchAll(vre)) nums.push(+m[1], +m[2], +m[3]);
    if (nums.length % 9) warnings.push(`${label}: incomplete facet ignored`);
    const usable = nums.slice(0, nums.length - (nums.length % 9));
    if (usable.some((v) => !Number.isFinite(v))) throw new ImportError('The STL file contains invalid numbers');
    if (usable.length) objects.push({ name: label, ...weld(usable, null) });
  };
  if (blocks.length) blocks.forEach((b, i) => parseBlock(b[0], b[1].trim() || (blocks.length > 1 ? `${name} ${i + 1}` : name)));
  else parseBlock(text, name);
  if (!objects.length) throw new ImportError('The STL file contains no triangles');
  return { objects, unitMm: null, warnings };
}

// ---------- OBJ ----------

export function parseObj(text: string, name = 'Mesh'): MeshFile {
  const warnings: string[] = [];
  const v: number[] = [];
  const groups: { name: string; tri: number[] }[] = [];
  let cur = { name, tri: [] as number[] };
  groups.push(cur);
  let skippedLines = 0,
    lineNo = 0;
  for (const raw of text.split(/\r?\n/)) {
    lineNo++;
    const line = raw.trim();
    if (!line || line[0] === '#') continue;
    const parts = line.split(/\s+/);
    const tag = parts[0];
    if (tag === 'v') {
      const x = +parts[1],
        y = +parts[2],
        z = +parts[3];
      if (![x, y, z].every(Number.isFinite)) throw new ImportError(`OBJ line ${lineNo}: invalid vertex`);
      v.push(x, y, z);
    } else if (tag === 'f') {
      const ids = parts.slice(1).map((p) => {
        const i = parseInt(p.split('/')[0], 10);
        return i < 0 ? v.length / 3 + i : i - 1;
      });
      if (ids.length < 3 || ids.some((i) => !Number.isInteger(i) || i < 0 || i >= v.length / 3)) throw new ImportError(`OBJ line ${lineNo}: face refers to a missing vertex`);
      for (let k = 1; k + 1 < ids.length; k++) cur.tri.push(ids[0], ids[k], ids[k + 1]);
    } else if (tag === 'o' || tag === 'g') {
      const nm = parts.slice(1).join(' ') || name;
      if (!cur.tri.length) cur.name = nm;
      else {
        cur = { name: nm, tri: [] };
        groups.push(cur);
      }
    } else if (!['vn', 'vt', 'vp', 's', 'usemtl', 'mtllib', 'l'].includes(tag)) skippedLines++;
  }
  if (skippedLines) warnings.push(`${skippedLines} unsupported OBJ statement(s) ignored`);
  const objects = groups.filter((g) => g.tri.length).map((g) => ({ name: g.name, ...weld(v, g.tri) }));
  if (!objects.length) throw new ImportError('The OBJ file contains no faces');
  return { objects, unitMm: null, warnings };
}

// ---------- 3MF ----------

const UNIT_MM: Record<string, number> = { micron: 0.001, millimeter: 1, centimeter: 10, inch: 25.4, foot: 304.8, meter: 1000 };

const attr = (tag: string, k: string) => {
  const m = new RegExp(`\\s${k}\\s*=\\s*"([^"]*)"`).exec(tag);
  return m ? m[1] : null;
};

function parseTransform(s: string | null): number[] {
  if (!s) return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];
  // 3MF: m00 m01 m02 m10 m11 m12 m20 m21 m22 m30 m31 m32 (row vectors)
  const m = s.trim().split(/\s+/).map(Number);
  if (m.length !== 12 || m.some((x) => !Number.isFinite(x))) return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];
  return [m[0], m[3], m[6], m[9], m[1], m[4], m[7], m[10], m[2], m[5], m[8], m[11]];
}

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

export function parse3mf(bytes: Uint8Array, name = 'Model'): MeshFile {
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(bytes);
  } catch {
    throw new ImportError('The 3MF file is not a valid zip package');
  }
  const modelPath = Object.keys(files).find((k) => /\.model$/i.test(k) && /3D\//i.test(k)) ?? Object.keys(files).find((k) => /\.model$/i.test(k));
  if (!modelPath) throw new ImportError('The 3MF package has no 3D model part');
  const xml = strFromU8(files[modelPath]);
  const modelTag = /<model\b[^>]*>/.exec(xml)?.[0] ?? '';
  const unitMm = UNIT_MM[attr(modelTag, 'unit') ?? 'millimeter'] ?? 1;
  const warnings: string[] = [];
  interface Obj {
    id: string;
    name: string;
    pos: number[];
    tri: number[];
    comps: { id: string; t: number[] }[];
  }
  const objs = new Map<string, Obj>();
  const objRe = /<object\b([^>]*)>([\s\S]*?)<\/object>/g;
  for (const m of xml.matchAll(objRe)) {
    const head = `<object ${m[1]}>`;
    const id = attr(head, 'id') ?? '';
    const body = m[2];
    const pos: number[] = [];
    for (const vm of body.matchAll(/<vertex\b[^>]*\/?>/g)) pos.push(+(attr(vm[0], 'x') ?? 0), +(attr(vm[0], 'y') ?? 0), +(attr(vm[0], 'z') ?? 0));
    const tri: number[] = [];
    for (const tm of body.matchAll(/<triangle\b[^>]*\/?>/g)) tri.push(+(attr(tm[0], 'v1') ?? 0), +(attr(tm[0], 'v2') ?? 0), +(attr(tm[0], 'v3') ?? 0));
    const comps: Obj['comps'] = [];
    for (const cm of body.matchAll(/<component\b[^>]*\/?>/g)) comps.push({ id: attr(cm[0], 'objectid') ?? '', t: parseTransform(attr(cm[0], 'transform')) });
    if (pos.some((x) => !Number.isFinite(x))) throw new ImportError(`3MF object ${id}: invalid vertex coordinates`);
    objs.set(id, { id, name: attr(head, 'name') ?? `Object ${id}`, pos, tri, comps });
  }
  const build = [...xml.matchAll(/<item\b[^>]*\/?>/g)].map((m) => ({ id: attr(m[0], 'objectid') ?? '', t: parseTransform(attr(m[0], 'transform')) }));
  const objects: MeshObject[] = [];
  const emit = (id: string, t: number[], label: string | null, depth: number) => {
    const o = objs.get(id);
    if (!o || depth > 16) {
      warnings.push(`3MF references a missing object ${id}`);
      return;
    }
    if (o.tri.length) {
      const p = new Float32Array(o.pos.length);
      for (let i = 0; i < p.length; i += 3) {
        const x = o.pos[i],
          y = o.pos[i + 1],
          z = o.pos[i + 2];
        p[i] = t[0] * x + t[1] * y + t[2] * z + t[3];
        p[i + 1] = t[4] * x + t[5] * y + t[6] * z + t[7];
        p[i + 2] = t[8] * x + t[9] * y + t[10] * z + t[11];
      }
      if (o.tri.some((i) => i < 0 || i >= o.pos.length / 3)) throw new ImportError(`3MF object ${o.name}: triangle refers to a missing vertex`);
      objects.push({ name: label ?? o.name, ...weld(p, o.tri) });
    }
    for (const c of o.comps) emit(c.id, mul(t, c.t), null, depth + 1);
  };
  const items = build.length ? build : [...objs.keys()].map((id) => ({ id, t: parseTransform(null) }));
  for (const it of items) emit(it.id, it.t, null, 0);
  if (!objects.length) throw new ImportError('The 3MF package contains no mesh objects');
  if (objects.length === 1 && objects[0].name.startsWith('Object ')) objects[0].name = name;
  return { objects, unitMm, warnings };
}
