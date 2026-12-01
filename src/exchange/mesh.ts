import { decodeBytes, encodeBytes } from './codec';

// ---------------------------------------------------------------------------
// Triangle meshes read from STL / OBJ / 3MF. Vertices are welded so the
// kernel can build a closed B-rep shell with shared edges.
// ---------------------------------------------------------------------------

export interface MeshObject {
  name: string;
  /** xyz triples (mm). */
  positions: Float32Array;
  /** Triangle vertex indices. */
  indices: Uint32Array;
  color?: string;
}

export interface MeshStats {
  triangles: number;
  vertices: number;
  /** Every edge is shared by exactly two triangles. */
  closed: boolean;
  /** Number of edges used by one triangle only (holes in the surface). */
  openEdges: number;
  /** Edges used by more than two triangles. */
  nonManifoldEdges: number;
  bbox: [[number, number, number], [number, number, number]];
}

/** Merge coincident vertices (quantised to `tol`) and drop degenerate triangles. */
export function weld(positions: ArrayLike<number>, indices: ArrayLike<number> | null, tol = 1e-5): { positions: Float32Array; indices: Uint32Array } {
  const n = indices ? indices.length : positions.length / 3;
  const map = new Map<string, number>();
  const out: number[] = [];
  const remap = new Map<number, number>();
  const q = (v: number) => Math.round(v / tol);
  const vid = (i: number) => {
    const r = remap.get(i);
    if (r !== undefined) return r;
    const x = positions[i * 3],
      y = positions[i * 3 + 1],
      z = positions[i * 3 + 2];
    const k = `${q(x)},${q(y)},${q(z)}`;
    let v = map.get(k);
    if (v === undefined) {
      v = out.length / 3;
      map.set(k, v);
      out.push(x, y, z);
    }
    remap.set(i, v);
    return v;
  };
  const tri: number[] = [];
  for (let t = 0; t + 2 < n; t += 3) {
    const a = vid(indices ? indices[t] : t),
      b = vid(indices ? indices[t + 1] : t + 1),
      c = vid(indices ? indices[t + 2] : t + 2);
    if (a === b || b === c || a === c) continue;
    tri.push(a, b, c);
  }
  return { positions: Float32Array.from(out), indices: Uint32Array.from(tri) };
}

export function meshStats(m: Pick<MeshObject, 'positions' | 'indices'>): MeshStats {
  const edges = new Map<string, number>();
  const idx = m.indices;
  for (let t = 0; t < idx.length; t += 3) {
    for (const [a, b] of [
      [idx[t], idx[t + 1]],
      [idx[t + 1], idx[t + 2]],
      [idx[t + 2], idx[t]],
    ]) {
      const k = a < b ? `${a}_${b}` : `${b}_${a}`;
      edges.set(k, (edges.get(k) ?? 0) + 1);
    }
  }
  let open = 0,
    nm = 0;
  for (const c of edges.values()) {
    if (c === 1) open++;
    else if (c > 2) nm++;
  }
  const p = m.positions;
  const mn: [number, number, number] = [Infinity, Infinity, Infinity];
  const mx: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < p.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      if (p[i + k] < mn[k]) mn[k] = p[i + k];
      if (p[i + k] > mx[k]) mx[k] = p[i + k];
    }
  }
  if (!p.length) {
    mn.fill(0);
    mx.fill(0);
  }
  return { triangles: idx.length / 3, vertices: p.length / 3, closed: open === 0 && nm === 0 && idx.length > 0, openEdges: open, nonManifoldEdges: nm, bbox: [mn, mx] };
}

/** Signed volume (positive for outward-oriented closed meshes). */
export function meshVolume(m: Pick<MeshObject, 'positions' | 'indices'>): number {
  const p = m.positions,
    idx = m.indices;
  let v = 0;
  for (let t = 0; t < idx.length; t += 3) {
    const a = idx[t] * 3,
      b = idx[t + 1] * 3,
      c = idx[t + 2] * 3;
    v += p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1]) - p[a + 1] * (p[b] * p[c + 2] - p[b + 2] * p[c]) + p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c]);
  }
  return v / 6;
}

/** Flip triangle winding when a closed mesh is inside-out. */
export function orientOutward(m: MeshObject): MeshObject {
  if (meshVolume(m) >= 0) return m;
  const idx = m.indices.slice();
  for (let t = 0; t < idx.length; t += 3) {
    const tmp = idx[t + 1];
    idx[t + 1] = idx[t + 2];
    idx[t + 2] = tmp;
  }
  return { ...m, indices: idx };
}

export function scaleMesh(m: MeshObject, s: number): MeshObject {
  if (s === 1) return m;
  const p = new Float32Array(m.positions.length);
  for (let i = 0; i < p.length; i++) p[i] = m.positions[i] * s;
  return { ...m, positions: p };
}

/** Apply a row-major 3x4 transform. */
export function transformMesh(m: MeshObject, t: number[]): MeshObject {
  const p = m.positions;
  const o = new Float32Array(p.length);
  for (let i = 0; i < p.length; i += 3) {
    const x = p[i],
      y = p[i + 1],
      z = p[i + 2];
    o[i] = t[0] * x + t[1] * y + t[2] * z + t[3];
    o[i + 1] = t[4] * x + t[5] * y + t[6] * z + t[7];
    o[i + 2] = t[8] * x + t[9] * y + t[10] * z + t[11];
  }
  // a mirroring transform flips the winding
  const det = t[0] * (t[5] * t[10] - t[6] * t[9]) - t[1] * (t[4] * t[10] - t[6] * t[8]) + t[2] * (t[4] * t[9] - t[5] * t[8]);
  if (det >= 0) return { ...m, positions: o };
  const idx = m.indices.slice();
  for (let k = 0; k < idx.length; k += 3) {
    const tmp = idx[k + 1];
    idx[k + 1] = idx[k + 2];
    idx[k + 2] = tmp;
  }
  return { ...m, positions: o, indices: idx };
}

// ---------- document payload ----------

interface Header {
  v: 1;
  objects: { name: string; nv: number; nt: number; color?: string }[];
}

/** Encode mesh objects for storage in a document (deflate + base64). */
export function encodeMeshes(objects: MeshObject[]): string {
  const header: Header = { v: 1, objects: objects.map((o) => ({ name: o.name, nv: o.positions.length / 3, nt: o.indices.length / 3, ...(o.color ? { color: o.color } : {}) })) };
  const hj = new TextEncoder().encode(JSON.stringify(header));
  let size = 4 + hj.length;
  size = (size + 3) & ~3;
  for (const o of objects) size += o.positions.byteLength + o.indices.byteLength;
  const buf = new Uint8Array(size);
  const dv = new DataView(buf.buffer);
  dv.setUint32(0, hj.length, true);
  buf.set(hj, 4);
  let off = (4 + hj.length + 3) & ~3;
  for (const o of objects) {
    buf.set(new Uint8Array(o.positions.buffer, o.positions.byteOffset, o.positions.byteLength), off);
    off += o.positions.byteLength;
    buf.set(new Uint8Array(o.indices.buffer, o.indices.byteOffset, o.indices.byteLength), off);
    off += o.indices.byteLength;
  }
  return encodeBytes(buf);
}

export function decodeMeshes(data: string): MeshObject[] {
  const buf = decodeBytes(data);
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const hl = dv.getUint32(0, true);
  const header = JSON.parse(new TextDecoder().decode(buf.subarray(4, 4 + hl))) as Header;
  let off = (4 + hl + 3) & ~3;
  const out: MeshObject[] = [];
  for (const h of header.objects) {
    // copy into aligned buffers
    const positions = new Float32Array(buf.slice(off, off + h.nv * 12).buffer);
    off += h.nv * 12;
    const indices = new Uint32Array(buf.slice(off, off + h.nt * 12).buffer);
    off += h.nt * 12;
    out.push({ name: h.name, positions, indices, ...(h.color ? { color: h.color } : {}) });
  }
  return out;
}
