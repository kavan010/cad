import type { V3 } from '../../core/math';
import { activeCount } from '../../doc/types';
import { materialById, massOf } from '../../doc/materials';
import { featureDependencies } from '../../doc/factory';
import { kernel } from '../../engine/kernelClient';
import type { MeasureItem } from '../../kernel/protocol';
import { pointInPolygon2 } from '../../core/math';
import { solveSketch } from '../../sketch/solver';
import { isDimension, REFERENCE_IDS } from '../../sketch/types';
import { arrangementOf } from '../../state/regions';
import { getState } from '../../state/store';
import { viewport } from '../../ui/viewportRef';
import type { ViewName } from '../../viewport/camera';
import { featureBrief, featureParams } from '../describe';
import { bodyBrief, deg, doc, edgeKind, r3, regen, resolveBody, resolveBodyIds, resolveFeature, resolveSketch, rv, ToolError, isCurrent, awaitRegen, sizeOf } from '../cad';
import type { ToolFn } from './types';

const ensureBuilt = async () => {
  if (!isCurrent()) await awaitRegen();
};

export const getDocument: ToolFn = async () => {
  await ensureBuilt();
  const d = doc();
  const rg = regen();
  const active = activeCount(d);
  const features = d.features.map((f, i) => ({ ...featureBrief(f, d, rg.status[f.id]), ...(i >= active ? { after_marker: true } : {}) }));
  const comps = d.features.filter((f) => f.type === 'component');
  const bodies = rg.bodies.map((b) => ({ ...bodyBrief(b), ...(b.material ? { material: b.material } : {}), ...(b.hidden ? { hidden: true } : {}), created_by: b.creator }));
  const planes = d.features
    .filter((f) => f.type === 'plane')
    .map((f) => {
      const fr = rg.planes[f.id];
      return { id: f.id, name: f.name, ...(fr ? { origin: rv(fr.o), normal: rv(fr.n) } : {}) };
    });
  const errors = features.filter((f) => 'status' in f && String(f.status).startsWith('error')).length;
  return {
    result: {
      name: d.name,
      units: d.units,
      ...(d.marker !== null ? { timeline_marker: `only the first ${active} features are active` } : {}),
      features,
      bodies,
      components: comps.map((c) => ({ id: c.id, name: c.name, ...featureParams(c, d), bodies: rg.bodies.filter((b) => b.comp?.split(':')[0] === c.id).length })),
      ...(planes.length ? { construction_planes: planes } : {}),
    },
    summary: `${d.features.length} features, ${rg.bodies.length} bodies, ${comps.length} components${errors ? ` · ${errors} failing` : ''}`,
  };
};

export const getSelection: ToolFn = async () => {
  await ensureBuilt();
  const s = getState();
  const rg = regen();
  const out: unknown[] = [];
  for (const it of s.selection) {
    const b = 'body' in it ? rg.bodies.find((x) => x.id === it.body) : undefined;
    switch (it.kind) {
      case 'face': {
        const f = b?.mesh.faces[it.index];
        if (!b || !f) break;
        out.push({ kind: 'face', body: b.id, body_name: b.name, index: it.index, type: f.type, area: r3(f.area), center: rv(f.center), ...(f.normal ? { normal: rv(f.normal) } : {}), ...(f.radius ? { radius: r3(f.radius) } : {}), ...(f.axis ? { axis_origin: rv(f.axis.o), axis_dir: rv(f.axis.d) } : {}), picked_point: rv(it.point) });
        break;
      }
      case 'edge': {
        const e = b?.mesh.edges[it.index];
        if (!b || !e) break;
        out.push({ kind: 'edge', body: b.id, body_name: b.name, index: it.index, type: edgeKind(e), length: r3(e.length), mid: rv(e.mid), ...(e.curve.type === 'line' ? { from: rv(e.curve.a), to: rv(e.curve.b) } : {}), ...(e.curve.type === 'circle' ? { center: rv(e.curve.c), radius: r3(e.curve.r) } : {}) });
        break;
      }
      case 'vertex': {
        const v = b?.mesh.vertices[it.index];
        if (b && v) out.push({ kind: 'vertex', body: b.id, index: it.index, position: rv(v.pos) });
        break;
      }
      case 'body':
        if (b) out.push({ kind: 'body', ...bodyBrief(b) });
        break;
      case 'feature': {
        const f = s.doc?.features.find((x) => x.id === it.id);
        if (f) out.push({ kind: f.type === 'component' ? 'component' : 'feature', ...featureBrief(f, s.doc!, rg.status[f.id]) });
        break;
      }
      case 'sketch': {
        const f = s.doc?.features.find((x) => x.id === it.sketch);
        if (f) out.push({ kind: 'sketch', id: f.id, name: f.name, ...(it.entity ? { entity: it.entity } : {}) });
        break;
      }
      case 'profile':
        out.push({ kind: 'profile', sketch: it.sketch, region: it.region });
        break;
      case 'plane':
        out.push({ kind: 'plane', plane: it.plane });
        break;
    }
  }
  return { result: { selection: out, ...(out.length ? {} : { note: 'Nothing is selected' }) }, summary: out.length ? `${out.length} selected item${out.length > 1 ? 's' : ''}` : 'Nothing selected' };
};

export const inspectBody: ToolFn = async (input) => {
  await ensureBuilt();
  const b = resolveBody(input.body);
  const limit = Math.min(Number(input.limit ?? 60), 400);
  const mat = materialById(b.material);
  const res: Record<string, unknown> = {
    ...bodyBrief(b),
    area: r3(b.area),
    ...(mat ? { material: mat.name, mass_g: r3(massOf(b.volume, mat)) } : {}),
    face_count: b.mesh.faces.length,
    edge_count: b.mesh.edges.length,
  };
  if (input.faces !== false) {
    const faces = b.mesh.faces
      .map((f, i) => ({ f, i }))
      .filter(({ f }) => !input.face_type || f.type === input.face_type)
      .sort((a, c) => c.f.area - a.f.area);
    res.faces = faces.slice(0, limit).map(({ f, i }) => ({
      index: i,
      type: f.type,
      area: r3(f.area),
      center: rv(f.center),
      ...(f.normal ? { normal: rv(f.normal) } : {}),
      ...(f.type === 'plane' && f.origin && f.normal ? { plane_offset: r3(f.origin[0] * f.normal[0] + f.origin[1] * f.normal[1] + f.origin[2] * f.normal[2]) } : {}),
      ...(f.radius ? { radius: r3(f.radius), diameter: r3(f.radius * 2) } : {}),
      ...(f.axis ? { axis_origin: rv(f.axis.o), axis_dir: rv(f.axis.d) } : {}),
    }));
    if (faces.length > limit) res.faces_truncated = `${faces.length - limit} smaller faces not listed (raise limit or filter face_type)`;
  }
  if (input.edges) {
    res.edges = b.mesh.edges.slice(0, limit).map((e, i) => ({
      index: i,
      type: edgeKind(e),
      length: r3(e.length),
      mid: rv(e.mid),
      faces: e.faces,
      ...(e.curve.type === 'line' ? { from: rv(e.curve.a), to: rv(e.curve.b) } : {}),
      ...(e.curve.type === 'circle' ? { center: rv(e.curve.c), radius: r3(e.curve.r), axis: rv(e.curve.n) } : {}),
    }));
    if (b.mesh.edges.length > limit) res.edges_truncated = `${b.mesh.edges.length - limit} more edges (raise limit)`;
  }
  return { result: res, summary: `${b.name}: ${sizeOf(b).map((v) => r3(v)).join(' × ')} mm, ${b.mesh.faces.length} faces` };
};

export const inspectFeature: ToolFn = async (input) => {
  await ensureBuilt();
  const f = resolveFeature(input.feature);
  const d = doc();
  const rg = regen();
  const dependents = d.features.filter((x) => featureDependencies(x).includes(f.id)).map((x) => ({ id: x.id, name: x.name, type: x.type }));
  const st = rg.status[f.id];
  const made = rg.bodies.filter((b) => b.creator === f.id).map((b) => b.id);
  return {
    result: {
      id: f.id,
      type: f.type,
      name: f.name,
      status: st?.state ?? 'unknown',
      ...(st?.message ? { message: st.message } : {}),
      index: d.features.indexOf(f),
      params: featureParams(f, d),
      depends_on: featureDependencies(f).map((id) => ({ id, name: d.features.find((x) => x.id === id)?.name ?? id })),
      dependents,
      ...(made.length ? { bodies_created: made } : {}),
      ...(f.type === 'component' ? { spec: { name: f.spec.name, manufacturer: f.spec.manufacturer, mpn: f.spec.mpn, verification: f.spec.verification, fidelity: f.spec.fidelity, dims: f.spec.dims.slice(0, 30).map((x) => ({ label: x.label, value: x.value, unit: x.unit, status: x.status })) } } : {}),
    },
    summary: `${f.name} (${f.type}) — ${st?.state ?? 'unknown'}`,
  };
};

export const inspectSketch: ToolFn = async (input) => {
  await ensureBuilt();
  const sk = resolveSketch(input.sketch);
  const rg = regen();
  const sr = rg.sketches[sk.id];
  const data = sk.data;
  const P = (id: string) => {
    const p = data.entities[id];
    return p && p.type === 'point' ? [r3(p.x), r3(p.y)] : null;
  };
  const entities: unknown[] = [];
  for (const e of Object.values(data.entities)) {
    if (REFERENCE_IDS.has(e.id)) continue;
    const c = e.construction ? { construction: true } : {};
    if (e.type === 'line') entities.push({ id: e.id, type: 'line', p1: e.p1, p2: e.p2, from: P(e.p1), to: P(e.p2), ...c, ...(e.ref ? { projected: true } : {}) });
    else if (e.type === 'circle') entities.push({ id: e.id, type: 'circle', center_point: e.c, center: P(e.c), diameter: r3(e.r * 2), ...c });
    else if (e.type === 'arc') entities.push({ id: e.id, type: 'arc', center_point: e.c, center: P(e.c), radius: r3(e.r), p1: e.p1, p2: e.p2, from: P(e.p1), to: P(e.p2), ...c });
    else if (e.type === 'spline') entities.push({ id: e.id, type: 'spline', points: e.pts.map(P), ...c });
    else if (e.type === 'point' && !e.owner && !e.hidden) entities.push({ id: e.id, type: 'point', at: [r3(e.x), r3(e.y)], ...c });
  }
  const constraints = Object.values(data.constraints).map((k) => ({
    id: k.id,
    type: k.type,
    refs: k.refs,
    ...(k.value !== undefined ? { value: k.type === 'angle' ? deg(k.value) : r3(k.value) } : {}),
    ...(isDimension(k) && k.driving === false ? { driven: true } : {}),
  }));
  const an = solveSketch(data, { analyze: true });
  const arr = arrangementOf(data);
  const depth = regionDepths(arr.regions);
  const profiles = arr.regions.map((r, i) => {
    const xs = r.outer.poly.map((p) => p[0]),
      ys = r.outer.poly.map((p) => p[1]);
    return { index: i, area: r3(r.area), min: [r3(Math.min(...xs)), r3(Math.min(...ys))], max: [r3(Math.max(...xs)), r3(Math.max(...ys))], holes: r.holes.length, ...(depth[i] % 2 ? { is_hole_of_another_region: true } : {}) };
  });
  const fr = sr?.frame;
  return {
    result: {
      id: sk.id,
      name: sk.name,
      ...(fr ? { frame: { origin: rv(fr.o), u: rv(fr.x), v: rv(fr.y), normal: rv(fr.n) } } : {}),
      solved: an.ok,
      degrees_of_freedom: an.dof,
      ...(an.failed.length ? { failing_constraints: an.failed } : {}),
      ...(sr?.broken.length ? { broken_references: sr.broken } : {}),
      entities,
      constraints,
      profiles,
    },
    summary: `${sk.name}: ${entities.length} entities, ${constraints.length} constraints, ${profiles.length} profiles${an.ok ? '' : ' (does not solve)'}`,
  };
};

/** Nesting depth of each region (0 = outermost; odd = fills another region's hole). */
export function regionDepths(regions: ReturnType<typeof arrangementOf>['regions']): number[] {
  const loopKey = (curves: string[]) => [...curves].sort().join(',');
  const holeOf = new Map<string, number>();
  regions.forEach((r, i) => r.holes.forEach((h) => holeOf.set(loopKey(h.pieces.map((p) => p.curve)), i)));
  const memo = new Map<number, number>();
  const depthOf = (i: number, guard = 0): number => {
    if (memo.has(i)) return memo.get(i)!;
    const parent = holeOf.get(loopKey(regions[i].outer.pieces.map((p) => p.curve)));
    let d = 0;
    if (parent !== undefined && parent !== i && guard < 50) d = depthOf(parent, guard + 1) + 1;
    else if (parent === undefined) {
      // a region whose interior point lies inside another region's hole loop
      const host = regions.findIndex((o, j) => j !== i && o.holes.some((h) => pointInPolygon2(regions[i].pt, h.poly)) && o.area > regions[i].area);
      if (host >= 0 && guard < 50) d = depthOf(host, guard + 1) + 1;
    }
    memo.set(i, d);
    return d;
  };
  return regions.map((_, i) => depthOf(i));
}

type MeasureRef = { body: string; face?: number; edge?: number; vertex?: number };

function measureItem(ref: MeasureRef): MeasureItem {
  const b = resolveBody(ref.body);
  if (ref.face !== undefined) {
    if (!b.mesh.faces[ref.face]) throw new ToolError(`${b.name} has no face ${ref.face}`);
    return { kind: 'face', body: b.id, index: ref.face };
  }
  if (ref.edge !== undefined) {
    if (!b.mesh.edges[ref.edge]) throw new ToolError(`${b.name} has no edge ${ref.edge}`);
    return { kind: 'edge', body: b.id, index: ref.edge };
  }
  if (ref.vertex !== undefined) {
    if (!b.mesh.vertices[ref.vertex]) throw new ToolError(`${b.name} has no vertex ${ref.vertex}`);
    return { kind: 'vertex', body: b.id, index: ref.vertex };
  }
  return { kind: 'body', body: b.id, index: 0 };
}

function selectionItems(): MeasureItem[] {
  const items: MeasureItem[] = [];
  for (const it of getState().selection) {
    if (it.kind === 'face' || it.kind === 'edge' || it.kind === 'vertex') items.push({ kind: it.kind, body: it.body, index: it.index });
    else if (it.kind === 'body') items.push({ kind: 'body', body: it.body, index: 0 });
  }
  return items.slice(0, 2);
}

function formatProps(props: { label: string; value: number; kind: string; point?: V3 }[]) {
  return props.map((p) => ({ label: p.label, ...(p.kind === 'point' ? { point: rv(p.point ?? [0, 0, 0]) } : { value: p.kind === 'angle' ? deg(p.value) : r3(p.value), unit: p.kind === 'angle' ? 'deg' : p.kind === 'area' ? 'mm²' : p.kind === 'volume' ? 'mm³' : 'mm' }) }));
}

export const measure: ToolFn = async (input) => {
  await ensureBuilt();
  let items: MeasureItem[];
  if (input.a === 'selected') {
    items = selectionItems();
    if (!items.length) throw new ToolError('Nothing measurable is selected');
  } else items = [measureItem(input.a as MeasureRef)];
  if (input.b) items.push(measureItem(input.b as MeasureRef));
  const r = await kernel().measure({ doc: doc(), items: items.slice(0, 2) });
  const props = formatProps(r.props);
  const dist = props.find((p) => p.label === 'Minimum distance');
  return {
    result: { items: items.map((i) => `${i.kind}${i.kind === 'body' ? '' : ' ' + i.index} of ${i.body}`), properties: props, ...(r.p1 ? { closest_a: rv(r.p1) } : {}), ...(r.p2 ? { closest_b: rv(r.p2) } : {}) },
    summary: dist && 'value' in dist ? `Distance ${dist.value} mm` : props.slice(0, 2).map((p) => ('value' in p ? `${p.label} ${p.value}` : p.label)).join(', '),
  };
};

export const checkInterference: ToolFn = async (input) => {
  await ensureBuilt();
  const rg = regen();
  const ids = input.bodies ? resolveBodyIds(input.bodies) : rg.bodies.filter((b) => !b.hidden).map((b) => b.id);
  if (ids.length < 2) return { result: { pairs: [], note: 'Fewer than two bodies to check' }, summary: 'Nothing to check' };
  const r = await kernel().interference({ doc: doc(), bodies: ids });
  const name = (id: string) => rg.bodies.find((b) => b.id === id)?.name ?? id;
  const comp = (id: string) => {
    const c = rg.bodies.find((b) => b.id === id)?.comp?.split(':')[0];
    return c ? doc().features.find((f) => f.id === c)?.name : undefined;
  };
  const pairs = r.pairs.map((p) => ({ a: p.a, a_name: name(p.a), ...(comp(p.a) ? { a_component: comp(p.a) } : {}), b: p.b, b_name: name(p.b), ...(comp(p.b) ? { b_component: comp(p.b) } : {}), overlap_volume: r3(p.volume) }));
  return {
    result: { checked_bodies: ids.length, pairs_checked: r.checked, interferences: pairs },
    summary: pairs.length ? `${pairs.length} interference${pairs.length > 1 ? 's' : ''} found` : `No interference (${ids.length} bodies)`,
  };
};

export const measureClearance: ToolFn = async (input) => {
  await ensureBuilt();
  const A = resolveBodyIds(input.a);
  const B = resolveBodyIds(input.b).filter((x) => !A.includes(x));
  if (!B.length) throw new ToolError('The two groups must contain different bodies');
  const rg = regen();
  const box = (id: string) => rg.bodies.find((b) => b.id === id)!.bbox;
  const boxGap = (p: [V3, V3], q: [V3, V3]) => Math.hypot(...[0, 1, 2].map((k) => Math.max(0, p[0][k] - q[1][k], q[0][k] - p[1][k])) as [number, number, number]);
  // closest candidate pairs first (by bounding-box gap), exact distance on up to 48 of them
  const pairs = A.flatMap((a) => B.map((b) => ({ a, b, g: boxGap(box(a), box(b)) }))).sort((x, y) => x.g - y.g).slice(0, 48);
  let best: { a: string; b: string; d: number; p1?: V3; p2?: V3 } | null = null;
  for (const p of pairs) {
    if (best && p.g > best.d) break;
    const r = await kernel().measure({ doc: doc(), items: [{ kind: 'body', body: p.a, index: 0 }, { kind: 'body', body: p.b, index: 0 }] });
    const d = r.props.find((x) => x.label === 'Minimum distance')?.value;
    if (d !== undefined && (!best || d < best.d)) best = { a: p.a, b: p.b, d, p1: r.p1, p2: r.p2 };
  }
  if (!best) throw new ToolError('Could not measure the distance');
  const name = (id: string) => rg.bodies.find((b) => b.id === id)?.name ?? id;
  return {
    result: { min_clearance: r3(best.d), between: [name(best.a), name(best.b)], ...(best.p1 ? { point_a: rv(best.p1) } : {}), ...(best.p2 ? { point_b: rv(best.p2) } : {}), note: best.d < 1e-6 ? 'Touching or overlapping (use check_interference for overlap volume)' : undefined },
    summary: `Clearance ${r3(best.d)} mm`,
  };
};

export const validateDesign: ToolFn = async (input, ctx) => {
  await ensureBuilt();
  const d = doc();
  const rg = regen();
  const problems: unknown[] = [];
  for (const f of d.features) {
    const st = rg.status[f.id];
    if (st?.state === 'error' || st?.state === 'warning') problems.push({ feature: f.name, id: f.id, type: f.type, state: st.state, message: st.message });
    if (f.type === 'sketch' && st?.state !== 'inactive' && st?.state !== 'suppressed') {
      const sr = rg.sketches[f.id];
      if (sr && !sr.ok) problems.push({ feature: f.name, id: f.id, type: 'sketch', state: 'error', message: `Sketch does not solve (${sr.failed.length} conflicting constraints)` });
      if (sr?.broken.length) problems.push({ feature: f.name, id: f.id, type: 'sketch', state: 'warning', message: `${sr.broken.length} projected references are broken` });
    }
  }
  for (const b of rg.bodies) if (!(b.volume > 1e-9)) problems.push({ body: b.name, id: b.id, state: 'error', message: 'Body has no volume (open or invalid solid)' });
  let interference: unknown = undefined;
  if (input.interference) {
    const r = await checkInterference({}, ctx);
    interference = (r.result as { interferences: unknown[] }).interferences;
  }
  const ok = !problems.length && (!interference || !(interference as unknown[]).length);
  return {
    result: { ok, features: d.features.length, bodies: rg.bodies.length, problems, ...(interference !== undefined ? { interference } : {}) },
    summary: ok ? 'Design is valid' : `${problems.length} problem${problems.length === 1 ? '' : 's'}${interference && (interference as unknown[]).length ? `, ${(interference as unknown[]).length} interference(s)` : ''}`,
  };
};

export const viewModel: ToolFn = async (input) => {
  await ensureBuilt();
  const vp = viewport();
  if (!vp) throw new ToolError('The 3D view is not available');
  const views = (Array.isArray(input.views) && input.views.length ? input.views : ['iso']).slice(0, 4) as ViewName[];
  let focus: [V3, V3] | null = null;
  if (input.focus) {
    const ids = resolveBodyIds(input.focus);
    const bs = regen().bodies.filter((b) => ids.includes(b.id));
    if (bs.length) focus = [[0, 1, 2].map((k) => Math.min(...bs.map((b) => b.bbox[0][k]))) as V3, [0, 1, 2].map((k) => Math.max(...bs.map((b) => b.bbox[1][k]))) as V3];
  }
  // let the on-screen frame catch up with the latest rebuild before rendering
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  const url = vp.renderViews(views, { w: views.length > 1 ? 640 : 900, h: views.length > 1 ? 440 : 600, focus });
  if (!url) throw new ToolError('Nothing to render (the model is empty)');
  const data = url.slice(url.indexOf(',') + 1);
  return { result: { views, note: 'Rendered image attached. Front looks along +Y, right looks along -X, top looks down -Z.' }, summary: `Rendered ${views.join(', ')}`, images: [{ media_type: 'image/jpeg', data }] };
};

export const updatePlan: ToolFn = async (input, ctx) => {
  const steps = (Array.isArray(input.steps) ? input.steps : []) as { text: string; status: string }[];
  ctx.setPlan(steps);
  const done = steps.filter((s) => s.status === 'done').length;
  return { result: { ok: true }, summary: `Plan: ${done}/${steps.length} done` };
};

