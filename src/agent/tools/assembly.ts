import { castDraft } from 'immer';
import { hashString } from '../../core/ids';
import type { V3 } from '../../core/math';
import { matrixPlacement, mInv, mMul, mRot, mTrans, placementMatrix, type M34, type Placement } from '../../core/xform';
import { makeAssembly, makeComponent, makeJoint, makeMove } from '../../doc/factory';
import type { ComponentFeature, ComponentGeometry, ComponentOrigin, JointSnap } from '../../doc/types';
import { directUrl, fileNameFromUrl } from '../../exchange/detect';
import { partsBounds } from '../../library/geometry';
import { entry, specFor, geometryFor, cleanVariant } from '../../library/registry';
import { searchComponents } from '../../library/search';
import type { ComponentInterfaces, ComponentSpec, Dim, PartRecipe, Solid, Verification } from '../../library/types';
import { componentInstances, componentCenter, positionedLater, previewMeshes } from '../../state/components';
import { readImport, requestOf, MESH_UNIT_MM, type MeshUnit } from '../../state/importer';
import { bodyDelta, change, componentBox, DEG, deg, doc, familyOf, insertFeatures, num, r3, regen, resolveBody, resolveComponent, resolveEdges, resolveFace, rv, statusText, ToolError, uniqueName, awaitRegen, isCurrent } from '../cad';
import { featureParams } from '../describe';
import type { ToolFn } from './types';

const ensureBuilt = async () => {
  if (!isCurrent()) await awaitRegen();
};

const vec3 = (v: unknown, name: string, fallback?: V3): V3 => {
  if (v === undefined && fallback) return fallback;
  if (!Array.isArray(v) || v.length !== 3 || !v.every((x) => typeof x === 'number' && Number.isFinite(x))) throw new ToolError(`${name} must be [x, y, z]`);
  return [v[0], v[1], v[2]];
};

const placementOf = (input: Record<string, unknown>): Placement => {
  const pos = vec3(input.position, 'position', [0, 0, 0]);
  const rot = vec3(input.rotation, 'rotation', [0, 0, 0]);
  return { pos, rot: [rot[0] * DEG, rot[1] * DEG, rot[2] * DEG] };
};

function ifaceWorldSummary(ifs: ComponentInterfaces) {
  const st = (s: Verification) => (s === 'manufacturer' || s === 'standard' ? s : 'estimated');
  return {
    ...(ifs.holes?.length ? { mounting_holes: ifs.holes.map((h) => ({ id: h.id, label: h.label, center: rv(h.p), axis: rv(h.axis), diameter: r3(h.d), ...(h.fastener ? { fastener: h.fastener } : {}), kind: h.kind, data: st(h.status) })) } : {}),
    ...(ifs.connectors?.length ? { connectors: ifs.connectors.map((c) => ({ id: c.id, label: c.label, type: c.type, center: rv(c.p), plug_direction: rv(c.dir), data: st(c.status) })) } : {}),
    ...(ifs.shafts?.length ? { shafts: ifs.shafts.map((s) => ({ id: s.id, label: s.label, base: rv(s.p), axis: rv(s.axis), diameter: r3(s.d), length: r3(s.length), ...(s.flat ? { d_flat: r3(s.flat) } : {}) })) } : {}),
    ...(ifs.mounts?.length ? { mounting_faces: ifs.mounts.map((m) => ({ id: m.id, label: m.label, point: rv(m.p), normal: rv(m.n), ...(m.pattern ? { pattern: m.pattern } : {}) })) } : {}),
    ...(ifs.clearances?.length ? { keep_out: ifs.clearances.map((c) => ({ id: c.id, label: c.label, min: rv(c.min), max: rv(c.max), reason: c.reason })) } : {}),
  };
}

function specSummary(spec: ComponentSpec) {
  const src = new Map(spec.sources.map((s) => [s.id, s]));
  return {
    name: spec.name,
    manufacturer: spec.manufacturer,
    mpn: spec.mpn,
    ...(spec.description ? { description: spec.description } : {}),
    verification: spec.verification,
    fidelity: spec.fidelity,
    dims: spec.dims.map((d: Dim) => ({ label: d.label, value: typeof d.value === 'number' ? r3(d.value) : d.value, ...(d.unit ? { unit: d.unit } : {}), status: d.status, ...(d.src && src.get(d.src) ? { source: src.get(d.src)!.title } : {}), ...(d.note ? { note: d.note } : {}) })),
    ...(spec.mass ? { mass_g: spec.mass.value } : {}),
    ...(spec.notes?.length ? { notes: spec.notes } : {}),
  };
}

// ---------- library ----------

export const searchLibrary: ToolFn = async (input) => {
  const q = String(input.query ?? '').trim();
  if (!q) throw new ToolError('query is required');
  const hits = searchComponents(q, {}, { limit: Math.min(Number(input.limit ?? 8), 20) });
  return {
    result: {
      query: q,
      results: hits.map((h) => ({
        key: h.entry.key,
        name: h.spec.name,
        manufacturer: h.spec.manufacturer,
        mpn: h.spec.mpn,
        category: h.entry.family.category,
        ...(Object.keys(h.variant).length ? { matched_variant: h.variant } : {}),
        ...(h.entry.family.params?.length ? { variants: Object.fromEntries(h.entry.family.params.map((p) => [p.key, p.options])) } : {}),
        ...(h.size ? { envelope_mm: rv(h.size) } : {}),
        verification: h.spec.verification,
        fidelity: h.spec.fidelity,
      })),
      ...(hits.length ? {} : { note: 'No library match. For a real purchased part, research it (web_search / web_fetch) and use create_part_model, or import a CAD file.' }),
    },
    summary: hits.length ? `${hits.length} result${hits.length > 1 ? 's' : ''}: ${hits.slice(0, 3).map((h) => h.spec.name).join(', ')}` : `No library match for "${q}"`,
  };
};

export const getLibraryPart: ToolFn = async (input) => {
  const e = entry(String(input.key ?? ''));
  if (!e) throw new ToolError(`Unknown library key "${input.key}". Use search_library.`);
  const variant = cleanVariant(e.family, input.variant as Record<string, string | number> | undefined);
  const spec = specFor(e, variant);
  let bounds = partsBounds(spec.parts);
  if (!bounds) {
    const pm = await previewMeshes({ spec, geometry: geometryFor(e, variant), origin: { kind: 'library', provider: e.provider.id, family: e.family.id, variant } });
    bounds = pm.bbox;
  }
  return {
    result: {
      key: e.key,
      variant,
      ...(e.family.params?.length ? { variant_options: Object.fromEntries(e.family.params.map((p) => [p.key, { options: p.options, default: p.default, ...(p.unit ? { unit: p.unit } : {}) }])) } : {}),
      ...specSummary(spec),
      local_bounds: bounds ? { min: rv(bounds[0]), max: rv(bounds[1]), size: rv([bounds[1][0] - bounds[0][0], bounds[1][1] - bounds[0][1], bounds[1][2] - bounds[0][2]]) } : null,
      interfaces_local: ifaceWorldSummary(spec.interfaces),
      sources: spec.sources.map((s) => ({ title: s.title, ...(s.url ? { url: s.url } : {}) })),
      note: 'Coordinates are in the part frame. After insert_component, get_component reports them in world coordinates.',
    },
    summary: `${spec.name}${bounds ? ` · ${rv([bounds[1][0] - bounds[0][0], bounds[1][1] - bounds[0][1], bounds[1][2] - bounds[0][2]]).join(' × ')} mm` : ''} · ${spec.verification}`,
  };
};

async function insert(spec: ComponentSpec, geometry: ComponentGeometry, origin: ComponentOrigin, input: Record<string, unknown>, label: string) {
  const d = doc();
  const parent = input.parent ? resolveComponent(input.parent).id : null;
  const f = makeComponent(d, { spec, geometry, origin, placement: placementOf(input), parent, ...(typeof input.name === 'string' && input.name.trim() ? { name: uniqueName(d, input.name.trim()) } : {}) });
  const out = await change(label, (x) => insertFeatures(x, [f]), [f.id]);
  return { f, out };
}

function componentReport(fid: string) {
  const inst = componentInstances().find((c) => c.id === fid);
  const f = doc().features.find((x) => x.id === fid) as ComponentFeature | undefined;
  const box = componentBox(fid);
  return {
    component: fid,
    name: f?.name,
    ...(f ? { placement: { position: rv(f.placement.pos), rotation: f.placement.rot.map(deg) } } : {}),
    ...(box ? { world_bounds: { min: rv(box[0]), max: rv(box[1]), size: rv([box[1][0] - box[0][0], box[1][1] - box[0][1], box[1][2] - box[0][2]]) } } : {}),
    bodies: regen().bodies.filter((b) => b.comp?.split(':')[0] === fid).map((b) => ({ id: b.id, name: b.name })),
    interfaces_world: inst ? ifaceWorldSummary(inst.interfaces) : {},
  };
}

export const insertComponent: ToolFn = async (input) => {
  const e = entry(String(input.key ?? ''));
  if (!e) throw new ToolError(`Unknown library key "${input.key}". Use search_library.`);
  const variant = cleanVariant(e.family, input.variant as Record<string, string | number> | undefined);
  const spec = specFor(e, variant);
  const origin: ComponentOrigin = { kind: 'library', provider: e.provider.id, family: e.family.id, ...(Object.keys(variant).length ? { variant } : {}) };
  const { f } = await insert(spec, geometryFor(e, variant), origin, input, `Insert ${spec.name}`);
  const rep = componentReport(f.id);
  return { result: { ...rep, part: specSummary(spec).name, verification: spec.verification }, summary: `Inserted ${f.name}${rep.world_bounds ? ` (${rep.world_bounds.size.join(' × ')} mm)` : ''}` };
};

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'part';

export const createPartModel: ToolFn = async (input) => {
  const name = String(input.name ?? '').trim();
  if (!name) throw new ToolError('name is required');
  const sources = ((input.sources ?? []) as { title: string; url?: string }[]).filter((s) => s && s.title);
  const dimsIn = (input.dims ?? []) as { label: string; value: number | string; unit?: string; status: string; source?: number; note?: string }[];
  if (!dimsIn.length) throw new ToolError('dims must list the dimensions you used, with their status and source');
  for (const d of dimsIn) {
    if (d.status === 'estimated' && !d.note) throw new ToolError(`"${d.label}" is estimated: add a note saying how it was estimated`);
    if (d.status !== 'estimated' && (d.source === undefined || !sources[d.source])) throw new ToolError(`"${d.label}" is marked ${d.status}: give the index of the source you read it from (or mark it estimated with a note)`);
  }
  const solidsIn = (input.solids ?? []) as { kind: string; size?: V3; at?: V3; diameter?: number; height?: number; axis?: string; name?: string; color?: string; cut?: boolean }[];
  if (!solidsIn.length) throw new ToolError('solids is empty');
  const parts: PartRecipe[] = [];
  solidsIn.forEach((s, i) => {
    let solid: Solid;
    if (s.kind === 'box') {
      const size = vec3(s.size, `solids[${i}].size`);
      if (size.some((v) => v <= 0)) throw new ToolError(`solids[${i}].size must be positive`);
      solid = { k: 'box', s: size, at: vec3(s.at, `solids[${i}].at`, [0, 0, 0]) };
    } else if (s.kind === 'cylinder') {
      solid = { k: 'cyl', d: num(s.diameter, `solids[${i}].diameter`, { positive: true }), h: num(s.height, `solids[${i}].height`, { positive: true }), at: vec3(s.at, `solids[${i}].at`, [0, 0, 0]), ax: (s.axis ?? 'z') as 'z' };
    } else throw new ToolError(`solids[${i}].kind must be box or cylinder`);
    if (s.cut) {
      const prev = parts[parts.length - 1];
      if (!prev) throw new ToolError('A cut solid needs a solid before it');
      prev.solid = { k: 'cut', from: prev.solid, of: [solid] };
      return;
    }
    parts.push({ name: s.name || `Part ${parts.length + 1}`, ...(s.color && /^#[0-9a-f]{6}$/i.test(s.color) ? { color: s.color } : {}), solid });
  });
  const statuses = dimsIn.map((d) => d.status as Verification);
  const verification: Verification = statuses.includes('estimated') ? 'estimated' : statuses.includes('standard') ? 'standard' : 'manufacturer';
  const holes = ((input.holes ?? []) as { at: V3; diameter: number; axis?: V3; label?: string }[]).map((h, i) => ({
    id: `h${i + 1}`,
    label: h.label ?? `Mounting hole ${i + 1}`,
    p: vec3(h.at, `holes[${i}].at`),
    axis: vec3(h.axis, `holes[${i}].axis`, [0, 0, -1]),
    d: num(h.diameter, `holes[${i}].diameter`, { positive: true }),
    kind: 'mounting' as const,
    status: verification,
  }));
  const connectors = ((input.connectors ?? []) as { label: string; type?: string; at: V3; direction: V3 }[]).map((c, i) => ({ id: `c${i + 1}`, label: c.label, type: c.type ?? c.label, p: vec3(c.at, `connectors[${i}].at`), dir: vec3(c.direction, `connectors[${i}].direction`), status: verification }));
  const key = slug(`${input.manufacturer ?? ''} ${input.mpn || name}`);
  const spec: ComponentSpec = {
    ref: `agent:${key}-${hashString(JSON.stringify([dimsIn, solidsIn])).slice(0, 6)}`,
    version: 1,
    name,
    category: String(input.category ?? 'Purchased parts'),
    manufacturer: String(input.manufacturer ?? ''),
    mpn: String(input.mpn ?? ''),
    ...(input.description ? { description: String(input.description) } : {}),
    verification,
    fidelity: parts.length > 2 ? 'simplified' : 'envelope',
    dims: dimsIn.map((d, i) => ({ key: `d${i + 1}`, label: d.label, value: d.value, ...(d.unit ? { unit: d.unit as Dim['unit'] } : {}), status: d.status as Verification, ...(d.source !== undefined && sources[d.source] ? { src: `s${d.source}` } : {}), ...(d.note ? { note: d.note } : {}) })),
    links: sources[0]?.url ? { product: sources[0].url } : {},
    sources: sources.map((s, i) => ({ id: `s${i}`, title: s.title, kind: 'distributor' as const, ...(s.url ? { url: s.url } : {}) })),
    license: { id: 'none', name: 'Simplified model created by the CADGOD agent from the cited sources', redistributable: true },
    notes: ['Simplified model generated by the AI agent from the cited sources — verify critical dimensions against the manufacturer drawing before manufacturing.'],
    parts,
    interfaces: { ...(holes.length ? { holes } : {}), ...(connectors.length ? { connectors } : {}) },
  };
  const { f } = await insert(spec, { kind: 'recipe' }, { kind: 'library', provider: 'AI agent', family: key }, input, `Model ${name}`);
  const rep = componentReport(f.id);
  return { result: { ...rep, verification, fidelity: spec.fidelity }, summary: `Modelled ${name} (${verification}, ${spec.fidelity})` };
};

async function importBytes(name: string, bytes: Uint8Array, input: Record<string, unknown>, url?: string) {
  const item = await readImport(name, bytes, url);
  if (item.status === 'error') throw new ToolError(`Could not read ${name}: ${item.error}`);
  if (item.meshes && input.unit) {
    if (!(String(input.unit) in MESH_UNIT_MM)) throw new ToolError('unit must be mm, cm, m or in');
    item.meshUnit = input.unit as MeshUnit;
  }
  const req = requestOf(item, null);
  if (!req) throw new ToolError(`${name} (${item.format}) contains no importable 3D geometry${item.dxf ? ' (it is a 2D DXF drawing)' : ''}`);
  const { f } = await insert(req.spec, req.geometry, req.origin, { ...input, name: input.name ?? name.replace(/\.[^.]+$/, '') }, `Import ${name}`);
  const rep = componentReport(f.id);
  return { result: { ...rep, format: item.format, ...(item.warnings.length ? { warnings: item.warnings } : {}), ...(item.summary ? { file: item.summary } : {}) }, summary: `Imported ${name}${rep.world_bounds ? ` (${rep.world_bounds.size.join(' × ')} mm)` : ''}` };
}

export const importCadUrl: ToolFn = async (input, ctx) => {
  const raw = String(input.url ?? '').trim();
  if (!/^https?:\/\//i.test(raw)) throw new ToolError('url must be an http(s) link');
  const url = directUrl(raw);
  const r = await fetch('/api/agent/fetch', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url }), signal: ctx.signal });
  if (!r.ok) {
    const j = (await r.json().catch(() => ({}))) as { error?: string };
    throw new ToolError(j.error ?? `Download failed (${r.status})`);
  }
  const bytes = new Uint8Array(await r.arrayBuffer());
  const ct = r.headers.get('content-type') ?? '';
  const head = new TextDecoder().decode(bytes.slice(0, 2048));
  if (/text\/html/i.test(ct) && !/ISO-10303-21/.test(head)) throw new ToolError('That link is a web page, not a CAD file. Read it with web_fetch and look for a direct download link (.step/.stl).');
  const disp = /filename\*?=(?:UTF-8'')?"?([^";]+)/i.exec(r.headers.get('x-content-disposition') ?? '')?.[1];
  return importBytes(disp ? decodeURIComponent(disp) : fileNameFromUrl(r.headers.get('x-final-url') ?? url), bytes, input, url);
};

export const importAttachment: ToolFn = async (input, ctx) => {
  const a = ctx.attachments.get(String(input.attachment ?? ''));
  if (!a) throw new ToolError(`No attachment "${input.attachment}". Attached: ${[...ctx.attachments.values()].map((x) => `${x.id} (${x.name})`).join(', ') || 'none'}`);
  const bin = atob(a.data);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return importBytes(a.name, bytes, input);
};

export const getComponent: ToolFn = async (input) => {
  await ensureBuilt();
  const f = resolveComponent(input.component);
  const rep = componentReport(f.id);
  const children = doc().features.filter((x) => x.type === 'component' && x.parent === f.id).map((x) => ({ id: x.id, name: x.name }));
  const later = positionedLater(f.id);
  return {
    result: { ...rep, part: specSummary(f.spec), source: featureParams(f, doc()).source, ...(children.length ? { sub_components: children } : {}), ...(later.joints.length ? { positioned_by_joints: later.joints } : {}) },
    summary: `${f.name}${rep.world_bounds ? ` at ${rep.world_bounds.min.join(', ')}` : ''}`,
  };
};

// ---------- placement ----------

/** Apply a world-space motion to a component family inside one change (same maths as the move gizmo). */
async function moveComponent(fid: string, delta: M34, label: string) {
  const fam = familyOf(fid);
  const world = new Map(regen().components.map((c) => [c.id, c.xf]));
  return change(label, (d) => {
    for (const id of fam) {
      const f = d.features.find((x) => x.id === id);
      if (f?.type !== 'component') continue;
      const P = placementMatrix(f.placement as Placement);
      const xf = world.get(id);
      const later = xf ? mMul(xf, mInv(P)) : null;
      const local = later ? mMul(mInv(later), mMul(delta, later)) : delta;
      f.placement = castDraft(matrixPlacement(mMul(local, P)));
    }
  }, [fid]);
}

export const transformComponent: ToolFn = async (input) => {
  await ensureBuilt();
  const f = resolveComponent(input.component);
  let delta: M34 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];
  const steps: string[] = [];
  if (input.position !== undefined || input.rotation !== undefined) {
    const target: Placement = { pos: vec3(input.position, 'position', f.placement.pos as V3), rot: input.rotation !== undefined ? (vec3(input.rotation, 'rotation').map((v) => v * DEG) as V3) : (f.placement.rot as V3) };
    delta = mMul(placementMatrix(target), mInv(placementMatrix(f.placement)));
    steps.push('placed');
  }
  if (input.translate !== undefined) {
    delta = mMul(mTrans(vec3(input.translate, 'translate')), delta);
    steps.push('translated');
  }
  if (input.rotate) {
    const r = input.rotate as { axis: unknown; angle: number; about?: unknown };
    const axis: V3 = r.axis === 'X' ? [1, 0, 0] : r.axis === 'Y' ? [0, 1, 0] : r.axis === 'Z' ? [0, 0, 1] : vec3(r.axis, 'rotate.axis');
    let pivot: V3;
    if (Array.isArray(r.about)) pivot = vec3(r.about, 'rotate.about');
    else if (r.about === 'origin') {
      const c = regen().components.find((x) => x.id === f.id);
      pivot = c ? [c.xf[3], c.xf[7], c.xf[11]] : (f.placement.pos as V3);
    } else pivot = componentCenter(f.id) ?? (f.placement.pos as V3);
    delta = mMul(mRot(pivot, axis, num(r.angle, 'rotate.angle') * DEG), delta);
    steps.push('rotated');
  }
  if (!steps.length) throw new ToolError('Give position/rotation, translate or rotate');
  const out = await moveComponent(f.id, delta, `Move ${f.name}`);
  const later = positionedLater(f.id);
  const rep = componentReport(f.id);
  return {
    result: { ...rep, ...(later.joints.length ? { warning: `Joint(s) ${later.joints.join(', ')} also position this part and override the move` } : {}), status: statusText(out.after.status[f.id]) },
    summary: `${steps.join(' & ')} ${f.name}${rep.world_bounds ? ` → min ${rep.world_bounds.min.join(', ')}` : ''}`,
  };
};

function boxOf(ref: string): { box: [V3, V3]; comp: string | null; body: string | null } {
  const f = doc().features.find((x) => x.id === ref || x.name.toLowerCase() === ref.toLowerCase());
  if (f?.type === 'component') {
    const box = componentBox(f.id);
    if (!box) throw new ToolError(`${f.name} has no geometry`);
    return { box, comp: f.id, body: null };
  }
  const b = resolveBody(ref);
  const comp = b.comp?.split(':')[0] ?? null;
  if (comp) {
    const box = componentBox(comp)!;
    return { box, comp, body: null };
  }
  return { box: b.bbox, comp: null, body: b.id };
}

export const align: ToolFn = async (input) => {
  await ensureBuilt();
  const axis = ({ X: 0, Y: 1, Z: 2 } as Record<string, number>)[String(input.axis)];
  if (axis === undefined) throw new ToolError('axis must be X, Y or Z');
  const side = (box: [V3, V3], s: unknown) => (s === 'min' ? box[0][axis] : s === 'max' ? box[1][axis] : s === 'center' ? (box[0][axis] + box[1][axis]) / 2 : NaN);
  const m = boxOf(String(input.moving));
  const from = side(m.box, input.moving_side);
  if (Number.isNaN(from)) throw new ToolError('moving_side must be min, max or center');
  let to: number;
  if (typeof input.target === 'number') to = input.target;
  else {
    const t = boxOf(String(input.target));
    to = side(t.box, input.target_side ?? input.moving_side);
    if (Number.isNaN(to)) throw new ToolError('target_side must be min, max or center');
  }
  const dv = to - from + num(input.offset, 'offset', { fallback: 0 });
  const t: V3 = [0, 0, 0];
  t[axis] = dv;
  if (Math.abs(dv) < 1e-9) return { result: { moved: 0, note: 'Already aligned' }, summary: 'Already aligned' };
  if (m.comp) {
    const cf = doc().features.find((x) => x.id === m.comp)!;
    await moveComponent(m.comp, mTrans(t), `Align ${cf.name}`);
    return { result: { ...componentReport(m.comp), moved: rv(t) }, summary: `Aligned ${cf.name} (${r3(dv)} mm along ${input.axis})` };
  }
  const d = doc();
  const mv = makeMove(d, { bodies: [m.body!], translate: t });
  const out = await change(`Align ${m.body}`, (x) => insertFeatures(x, [mv]), [mv.id]);
  return { result: { feature: mv.id, moved: rv(t), bodies: bodyDelta(out.before, out.after) }, summary: `Aligned ${resolveBody(m.body!).name} (${r3(dv)} mm along ${input.axis})` };
};

function snapOf(s: unknown, which: string): JointSnap {
  if (s && typeof s === 'object' && 'face' in s) {
    const f = resolveFace((s as { face: unknown }).face);
    if (f.info.type !== 'plane' && f.info.type !== 'cylinder') throw new ToolError(`The ${which} face must be planar or cylindrical (it is ${f.info.type})`);
    return { kind: 'face', face: f.ref };
  }
  if (s && typeof s === 'object' && 'edge' in s) {
    const es = resolveEdges((s as { edge: unknown }).edge);
    if (es.length !== 1) throw new ToolError(`The ${which} edge selector matched ${es.length} edges; it must match one`);
    return { kind: 'edge', edge: es[0].ref };
  }
  throw new ToolError(`${which} must be {face} or {edge}`);
}

export const createJoint: ToolFn = async (input) => {
  await ensureBuilt();
  const d = doc();
  const kind = input.kind === 'revolute' || input.kind === 'slider' ? input.kind : input.kind === 'rigid' ? 'rigid' : null;
  if (!kind) throw new ToolError('kind must be rigid, revolute or slider');
  const j = makeJoint(d, { kind, moving: snapOf(input.moving, 'moving'), fixed: snapOf(input.fixed, 'fixed'), angle: num(input.angle, 'angle', { fallback: 0 }) * DEG, offset: num(input.offset, 'offset', { fallback: 0 }), flip: !!input.flip });
  if (typeof input.name === 'string' && input.name.trim()) j.name = uniqueName(d, input.name.trim());
  const out = await change(`${kind} joint`, (x) => insertFeatures(x, [j]), [j.id]);
  return {
    result: { feature: j.id, name: j.name, kind, status: statusText(out.after.status[j.id]), bodies: bodyDelta(out.before, out.after), note: kind === 'revolute' ? 'Change the angle later with edit_feature {angle} to open/close or rotate.' : undefined },
    summary: `${kind[0].toUpperCase() + kind.slice(1)} joint ${j.name}`,
  };
};

export const createAssembly: ToolFn = async (input) => {
  const d = doc();
  const name = String(input.name ?? 'Assembly').trim() || 'Assembly';
  const parent = input.parent ? resolveComponent(input.parent).id : null;
  const a = makeAssembly(d, name, parent);
  const kids = ((input.components ?? []) as string[]).map((c) => resolveComponent(c));
  for (const k of kids) {
    let p: string | null = parent;
    while (p) {
      if (p === k.id) throw new ToolError(`${k.name} cannot go inside its own sub-assembly`);
      const pf = d.features.find((x) => x.id === p);
      p = pf?.type === 'component' ? pf.parent : null;
    }
  }
  await change(`Assembly ${name}`, (x) => {
    insertFeatures(x, [a]);
    for (const k of kids) {
      const f = x.features.find((y) => y.id === k.id);
      if (f?.type === 'component') f.parent = a.id;
    }
  }, [a.id]);
  return { result: { assembly: a.id, name: a.name, components: kids.map((k) => k.name) }, summary: `Assembly ${a.name}${kids.length ? ` with ${kids.length} component${kids.length > 1 ? 's' : ''}` : ''}` };
};

