import { castDraft } from 'immer';
import { hashString, stableStringify, uid } from '../core/ids';
import { IDENTITY_PLACEMENT, type Placement } from '../core/xform';
import { makeComponent, makeSketch, newDocument } from '../doc/factory';
import type { CadDocument, ComponentGeometry, ComponentNode } from '../doc/types';
import { encodeText } from '../exchange/codec';
import { detectFormat, directUrl, fileNameFromUrl, FORMAT_LABEL, IMPORT_ACCEPT, type ImportFormat } from '../exchange/detect';
import { encodeMeshes, meshStats, orientOutward, scaleMesh, type MeshObject } from '../exchange/mesh';
import { ImportError, parse3mf, parseObj, parseStl } from '../exchange/meshFormats';
import { readStepStructure, type StepInstance, type StepStructure } from '../exchange/stepStructure';
import { readIgesSummary } from '../exchange/iges';
import type { ComponentSpec } from '../library/types';
import { importDxf } from '../sketch/dxf';
import { commit, openDocument, requestFitOnNextRegen, saveNow, scheduleRegen } from './doc';
import { arrangeAfterRegen, beginPlacement, designRequest } from './components';
import { validateDocument } from './persist';
import { sketchCommit } from './sketch';
import { getState, toast, type InsertRequest } from './store';

// ---------------------------------------------------------------------------
// Universal import: files (picker, drag & drop, clipboard) and URLs, any of
// STEP / IGES / STL / OBJ / 3MF / DXF / BREP / CADGOD designs, one or many.
// Files are parsed up front so the import dialog can show structure,
// warnings and a preview before anything changes the document.
// ---------------------------------------------------------------------------

/** Encoded geometry stored in a document (the public gallery accepts ~4 MB per design). */
export const SOFT_LIMIT = 3.5 * 1024 * 1024;
export const HARD_LIMIT = 24 * 1024 * 1024;

export type MeshUnit = 'mm' | 'cm' | 'm' | 'in';
export const MESH_UNIT_MM: Record<MeshUnit, number> = { mm: 1, cm: 10, m: 1000, in: 25.4 };

export interface ImportItem {
  id: string;
  name: string;
  size: number;
  url?: string;
  format: ImportFormat;
  status: 'reading' | 'ready' | 'error';
  error?: string;
  warnings: string[];
  summary: string;
  include: boolean;
  // parsed payloads
  step?: { text: string; structure: StepStructure };
  meshes?: MeshObject[];
  meshUnit?: MeshUnit;
  /** Unit declared by the file (3MF), if any. */
  declaredUnit?: number | null;
  dxf?: string;
  design?: CadDocument;
  brep?: string;
  iges?: string;
  tree?: ComponentNode;
}

export interface ImportSession {
  items: ImportItem[];
  /** 'insert' into the open design or open each file as a new design. */
  mode: 'insert' | 'newDesign';
  parent: string | null;
  arrange: boolean;
  busy: boolean;
  selected: string | null;
}

let session: ImportSession | null = null;
const listeners = new Set<() => void>();

export function importSession() {
  return session;
}
export function onImportChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
function emit(next: ImportSession | null) {
  session = next;
  listeners.forEach((l) => l());
}
export function patchSession(p: Partial<ImportSession>) {
  if (session) emit({ ...session, ...p });
}
export function patchItem(id: string, p: Partial<ImportItem>) {
  if (session) emit({ ...session, items: session.items.map((it) => (it.id === id ? { ...it, ...p } : it)) });
}
export function closeImport() {
  emit(null);
}

// ---------- parsing ----------

function stepTree(s: StepStructure, fallback: string): ComponentNode | undefined {
  if (!s.isAssembly) return undefined;
  const node = (n: StepInstance): ComponentNode => ({
    name: n.name,
    solids: [],
    children: n.children.map(node),
    xf: n.xf,
    meta: { product: n.product, ...(n.partNumber ? { partNumber: n.partNumber } : {}), ...(n.description ? { description: n.description } : {}) },
  });
  if (s.roots.length === 1) return node(s.roots[0]);
  return { name: fallback, solids: [], children: s.roots.map(node) };
}

function countNodes(n: ComponentNode): { nodes: number; depth: number } {
  let nodes = 0,
    depth = 0;
  const walk = (x: ComponentNode, d: number) => {
    nodes++;
    depth = Math.max(depth, d);
    x.children.forEach((c) => walk(c, d + 1));
  };
  walk(n, 0);
  return { nodes, depth };
}

/** Parse one file into an import item (never throws). */
export async function readImport(name: string, bytes: Uint8Array, url?: string): Promise<ImportItem> {
  const it: ImportItem = { id: uid(8), name, size: bytes.length, url, format: detectFormat(name, bytes), status: 'ready', warnings: [], summary: '', include: true };
  const base = name.replace(/\.[^.]+$/, '') || 'Import';
  try {
    if (bytes.length > HARD_LIMIT * 3) throw new ImportError(`${(bytes.length / 1048576).toFixed(1)} MB is too large to import in the browser`);
    const text = () => new TextDecoder().decode(bytes);
    switch (it.format) {
      case 'step': {
        const t = text();
        if (!/ISO-10303-21/.test(t.slice(0, 4096))) throw new ImportError('This is not a STEP (ISO 10303-21) file');
        const structure = readStepStructure(t);
        it.step = { text: t, structure };
        it.tree = stepTree(structure, base);
        const sys = structure.header.originatingSystem ? ` · from ${structure.header.originatingSystem}` : '';
        if (it.tree) {
          const c = countNodes(it.tree);
          it.summary = `Assembly · ${c.nodes - 1} components · ${c.depth} level${c.depth > 1 ? 's' : ''} · ${structure.solidCount} solids${sys}`;
        } else it.summary = `Part · ${structure.solidCount || 'unknown number of'} solid${structure.solidCount === 1 ? '' : 's'}${structure.unitMm !== 1 ? ` · units ${structure.unitMm === 25.4 ? 'inch' : structure.unitMm + ' mm'}` : ''}${sys}`;
        if (!structure.solidCount) it.warnings.push('No B-rep solids were declared: surface models are converted when they form closed shells.');
        break;
      }
      case 'stl':
      case 'obj':
      case '3mf': {
        const mf = it.format === 'stl' ? parseStl(bytes, base) : it.format === 'obj' ? parseObj(text(), base) : parse3mf(bytes, base);
        it.meshes = mf.objects.map(orientOutward);
        it.declaredUnit = mf.unitMm;
        it.meshUnit = mf.unitMm ? (Object.entries(MESH_UNIT_MM).find(([, v]) => v === mf.unitMm)?.[0] as MeshUnit) ?? 'mm' : 'mm';
        it.warnings.push(...mf.warnings);
        const tris = it.meshes.reduce((s, m) => s + m.indices.length / 3, 0);
        const open = it.meshes.filter((m) => !meshStats(m).closed).length;
        it.summary = `Mesh · ${it.meshes.length} object${it.meshes.length > 1 ? 's' : ''} · ${tris.toLocaleString()} triangles${open ? ` · ${open} open` : ' · watertight'}`;
        if (open) it.warnings.push(`${open} object${open > 1 ? 's are' : ' is'} not watertight: imported as surface${open > 1 ? 's' : ''} without volume.`);
        if (tris > 60000) it.warnings.push('Large mesh: converting every triangle to a B-rep face can take several seconds.');
        if (!mf.unitMm) it.warnings.push('STL and OBJ files carry no unit: check the unit below.');
        break;
      }
      case 'dxf': {
        it.dxf = text();
        const n = (it.dxf.match(/\n\s*0\s*\r?\n\s*(LINE|ARC|CIRCLE|LWPOLYLINE|POLYLINE|SPLINE|POINT|ELLIPSE)\s*\r?\n/g) ?? []).length;
        it.summary = `2D drawing · ${n} entities → ${getState().sketch ? 'active sketch' : 'new sketch on the XY plane'}`;
        break;
      }
      case 'cadgod': {
        const d = validateDocument(JSON.parse(text()));
        it.design = d;
        it.summary = `CADGOD design · ${d.features.length} features (history preserved)`;
        break;
      }
      case 'brep': {
        it.brep = text();
        it.summary = 'OpenCascade BREP shape';
        break;
      }
      case 'iges': {
        it.iges = text();
        const s = readIgesSummary(it.iges);
        it.summary = `IGES · ${s.entities} entities · ${s.surfaces} surfaces${s.solids ? ` · ${s.solids} solids` : ''}${s.unit ? ` · ${s.unit}` : ''}`;
        it.warnings.push(...s.warnings);
        break;
      }
      default:
        throw new ImportError(`Unsupported file type. Supported: ${IMPORT_ACCEPT.replace(/\./g, '').toUpperCase().replace(/,/g, ', ')}`);
    }
  } catch (e) {
    it.status = 'error';
    it.error = e instanceof Error ? e.message : String(e);
    it.include = false;
  }
  return it;
}

// ---------- entry points ----------

export async function importFiles(files: File[], opts: { mode?: 'insert' | 'newDesign' } = {}) {
  if (!files.length) return;
  const mode = opts.mode ?? (getState().doc && !getState().showHome ? 'insert' : 'newDesign');
  const placeholders: ImportItem[] = files.map((f) => ({ id: uid(8), name: f.name, size: f.size, format: 'unknown', status: 'reading', warnings: [], summary: 'Reading…', include: true }));
  const parent = defaultParent();
  emit({ items: placeholders, mode, parent, arrange: files.length > 1, busy: false, selected: placeholders[0].id });
  await Promise.all(
    files.map(async (f, i) => {
      const bytes = new Uint8Array(await f.arrayBuffer());
      const it = await readImport(f.name, bytes);
      if (!session) return;
      emit({ ...session, items: session.items.map((x) => (x.id === placeholders[i].id ? { ...it, id: x.id } : x)) });
    }),
  );
}

export async function importFromUrl(raw: string, opts: { mode?: 'insert' | 'newDesign' } = {}) {
  const url = directUrl(raw.trim());
  if (!/^https?:\/\//i.test(url)) {
    toast('Enter an http(s) link to a CAD or mesh file', 'warn');
    return;
  }
  const name = fileNameFromUrl(url);
  const mode = opts.mode ?? (getState().doc && !getState().showHome ? 'insert' : 'newDesign');
  const ph: ImportItem = { id: uid(8), name, size: 0, url, format: 'unknown', status: 'reading', warnings: [], summary: `Downloading ${url}…`, include: true };
  emit({ items: [ph], mode, parent: defaultParent(), arrange: false, busy: false, selected: ph.id });
  try {
    let r: Response;
    try {
      r = await fetch(url, { mode: 'cors', credentials: 'omit' });
    } catch {
      throw new ImportError('The server did not allow this download from the browser (CORS). Download the file and drop it here instead — direct links from GitHub/GitLab raw files work.');
    }
    if (!r.ok) throw new ImportError(`Download failed (${r.status} ${r.statusText})`);
    const ct = r.headers.get('content-type') ?? '';
    const buf = new Uint8Array(await r.arrayBuffer());
    if (/text\/html/i.test(ct) && !/ISO-10303-21/.test(new TextDecoder().decode(buf.slice(0, 2048)))) throw new ImportError('This link is a web page, not a file. Use the direct download link of the model file.');
    const disp = /filename\*?=(?:UTF-8'')?"?([^";]+)/i.exec(r.headers.get('content-disposition') ?? '')?.[1];
    const it = await readImport(disp ? decodeURIComponent(disp) : name, buf, url);
    if (session) emit({ ...session, items: [{ ...it, id: ph.id }] });
  } catch (e) {
    if (session) patchItem(ph.id, { status: 'error', error: e instanceof Error ? e.message : String(e), include: false, summary: '' });
  }
}

export function pickAndImport(mode?: 'insert' | 'newDesign') {
  const inp = document.createElement('input');
  inp.type = 'file';
  inp.multiple = true;
  inp.accept = IMPORT_ACCEPT;
  inp.onchange = () => void importFiles([...(inp.files ?? [])], { mode });
  inp.click();
}

function defaultParent(): string | null {
  const s = getState();
  const sel = s.selection.find((x) => x.kind === 'feature');
  const f = sel && s.doc?.features.find((x) => x.id === (sel as { id: string }).id);
  return f?.type === 'component' && f.geometry.kind === 'group' ? f.id : null;
}

// ---------- building components ----------

const fileSpec = (it: ImportItem, extra: Partial<ComponentSpec> = {}): ComponentSpec => ({
  ref: `file:${it.name}`,
  version: 1,
  name: it.name.replace(/\.[^.]+$/, '') || 'Import',
  category: 'Imported',
  manufacturer: it.step?.structure.header.organization || '',
  mpn: '',
  description: `${FORMAT_LABEL[it.format]} file${it.url ? ` from ${it.url}` : ''}`,
  verification: 'imported',
  fidelity: it.format === 'stl' || it.format === 'obj' || it.format === '3mf' ? 'exact' : 'exact',
  dims: [],
  links: it.url ? { cad: it.url } : {},
  sources: [{ id: 'file', title: `${it.name}${it.step?.structure.header.originatingSystem ? ` (${it.step.structure.header.originatingSystem})` : ''}`, kind: 'derived', ...(it.url ? { url: it.url } : {}) }],
  license: { id: 'unspecified', name: 'Imported file — check the original licence before sharing', redistributable: false, ...(it.url ? { attribution: it.url } : {}) },
  parts: [],
  interfaces: {},
  ...extra,
});

/** Geometry payload for a parsed item (encoded for the document). */
export function geometryOf(it: ImportItem): ComponentGeometry | null {
  if (it.step) {
    const data = encodeText(it.step.text);
    return { kind: 'file', format: 'step', data, hash: hashString(it.step.text), ...(it.tree ? { tree: it.tree } : {}) };
  }
  if (it.meshes) {
    // meshes are in file units; the chosen unit (defaulting to the declared one) scales them to mm
    const meshes = it.meshes.map((m) => scaleMesh(m, MESH_UNIT_MM[it.meshUnit ?? 'mm']));
    const data = encodeMeshes(meshes);
    return { kind: 'file', format: 'mesh', data, hash: hashString(data) };
  }
  if (it.brep) return { kind: 'file', format: 'brep', data: encodeText(it.brep), hash: hashString(it.brep) };
  if (it.iges) return { kind: 'file', format: 'iges', data: encodeText(it.iges), hash: hashString(it.iges) };
  return null;
}

export function requestOf(it: ImportItem, parent: string | null): InsertRequest | null {
  if (it.design) return designRequest(it.design, 'local', parent);
  const geometry = geometryOf(it);
  if (!geometry) return null;
  return { spec: fileSpec(it), geometry, origin: { kind: 'file', fileName: it.name, format: it.format, ...(it.url ? { url: it.url } : {}), size: it.size }, parent };
}

/** Run the import with the session's options. */
export async function runImport() {
  const s = session;
  if (!s) return;
  const items = s.items.filter((x) => x.include && x.status === 'ready');
  if (!items.length) {
    toast('Nothing to import', 'info');
    return;
  }
  emit({ ...s, busy: true });
  try {
    if (s.mode === 'newDesign') {
      for (const it of items) await openAsDesign(it);
      closeImport();
      return;
    }
    if (!getState().doc) return;
    // one geometry file: let the user place it interactively
    const geo = items.filter((x) => x.format !== 'dxf');
    if (items.length === 1 && geo.length === 1 && !items[0].tree) {
      const req = requestOf(items[0], s.parent);
      if (req) {
        checkSize(req, items[0].name);
        closeImport();
        beginPlacement(req);
        return;
      }
    }
    const ids: string[] = [];
    for (const it of items) {
      if (it.format === 'dxf') {
        importDxfItem(it);
        continue;
      }
      const req = requestOf(it, s.parent);
      if (!req) continue;
      checkSize(req, it.name);
      const placement: Placement = { pos: [...IDENTITY_PLACEMENT.pos], rot: [...IDENTITY_PLACEMENT.rot] };
      const id = insertItem(req, placement);
      if (id) ids.push(id);
    }
    // side by side from the real bounding boxes once the kernel has built them
    if (s.arrange) arrangeAfterRegen(ids);
    requestFitOnNextRegen();
    toast(`Imported ${items.length} file${items.length > 1 ? 's' : ''}`, 'success');
    closeImport();
  } catch (e) {
    toast(e instanceof Error ? e.message : String(e), 'error', 6000);
    if (session) emit({ ...session, busy: false });
  }
}

function checkSize(req: InsertRequest, name: string) {
  const g = req.geometry;
  const n = g.kind === 'file' ? g.data.length : 0;
  if (n > HARD_LIMIT) throw new ImportError(`${name} is too large to store in a design (${(n / 1048576).toFixed(1)} MB encoded; limit ${HARD_LIMIT / 1048576} MB)`);
  if (n > SOFT_LIMIT) toast(`${name} adds ${(n / 1048576).toFixed(1)} MB: the design will save locally but is too large for the public gallery`, 'warn', 7000);
}

function insertItem(req: InsertRequest, placement: Placement): string | null {
  let id: string | null = null;
  commit(`Import ${req.spec.name}`, (d) => {
    const f = makeComponent(d as CadDocument, { spec: req.spec, geometry: req.geometry, origin: req.origin, placement, parent: req.parent });
    id = f.id;
    const at = d.marker === null ? d.features.length : d.marker;
    d.features.splice(at, 0, castDraft(f));
    if (d.marker !== null) d.marker = at + 1;
  });
  scheduleRegen();
  return id;
}

function importDxfItem(it: ImportItem) {
  if (!it.dxf) return;
  if (getState().sketch) {
    sketchCommit(`Insert ${it.name}`, (sk) => void importDxf(sk, it.dxf!));
    return;
  }
  commit(`Import ${it.name}`, (d) => {
    const sk = makeSketch(d as CadDocument, { kind: 'origin', plane: 'XY' });
    importDxf(sk.data, it.dxf!);
    sk.name = it.name.replace(/\.[^.]+$/, '').slice(0, 40) || sk.name;
    const at = d.marker === null ? d.features.length : d.marker;
    d.features.splice(at, 0, castDraft(sk));
    if (d.marker !== null) d.marker = at + 1;
  });
  scheduleRegen();
}

async function openAsDesign(it: ImportItem) {
  if (it.design) {
    const doc = getState().doc?.id === it.design.id ? { ...it.design, id: uid(12) } : it.design;
    openDocument(doc);
    await saveNow();
    return;
  }
  const doc = newDocument(it.name.replace(/\.[^.]+$/, '') || 'Imported design', getState().doc?.units ?? 'mm');
  if (it.format === 'dxf' && it.dxf) {
    const sk = makeSketch(doc, { kind: 'origin', plane: 'XY' });
    importDxf(sk.data, it.dxf);
    doc.features.push(sk);
  } else {
    const req = requestOf(it, null);
    if (!req) return;
    checkSize(req, it.name);
    doc.features.push(makeComponent(doc, { spec: req.spec, geometry: req.geometry, origin: req.origin }));
  }
  openDocument(doc);
  await saveNow();
}

// ---------- clipboard text ----------

/** Text pasted from the clipboard that is importable (URL or file content). */
export async function importFromText(text: string): Promise<boolean> {
  const t = text.trim();
  if (/^https?:\/\/\S+$/i.test(t)) {
    await importFromUrl(t);
    return true;
  }
  const bytes = new TextEncoder().encode(t);
  const fmt = detectFormat('clipboard', bytes);
  if (fmt === 'step' || fmt === 'stl' || fmt === 'obj' || fmt === 'dxf' || fmt === 'iges') {
    const it = await readImport(`Pasted.${fmt}`, bytes);
    emit({ items: [it], mode: 'insert', parent: defaultParent(), arrange: false, busy: false, selected: it.id });
    return true;
  }
  return false;
}

export const stableKey = (x: unknown) => hashString(stableStringify(x));
