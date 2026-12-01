import { produce, type Draft } from 'immer';
import { worldToFrame, type V2, type V3 } from '../../core/math';
import { featureDependencies, makeChamfer, makeCombine, makeExtrude, makeFillet, makeHole, makeLoft, makeMirror, makeMove, makePattern, makePlane, makePressPull, makeRevolve, makeShell, makeSketch, makeSweep } from '../../doc/factory';
import { MATERIALS } from '../../doc/materials';
import type { BooleanOp, CadDocument, ExtrudeFeature, Feature, ProfileRef, SketchFeature } from '../../doc/types';
import { addPoint } from '../../sketch/edit';
import { regionAt } from '../../sketch/regions';
import { arrangementOf, profileRefOf } from '../../state/regions';
import { bodyDelta, change, DEG, doc, faceFrame, insertFeatures, num, r3, resolveAxis, resolveBody, resolveBodyIds, resolveEdges, resolveFace, resolveFeature, resolvePlane, resolveSketch, statusText, ToolError, uniqueName, type ChangeOutcome } from '../cad';
import { featureParams } from '../describe';
import { regionDepths } from './inspect';
import { addItem, solveOrThrow, type Item } from './sketch';
import { getState } from '../../state/store';
import type { ToolFn, ToolOutput } from './types';

const OPS: BooleanOp[] = ['new', 'join', 'cut', 'intersect'];

function op(v: unknown): BooleanOp {
  if (!OPS.includes(v as BooleanOp)) throw new ToolError(`operation must be one of ${OPS.join(', ')}`);
  return v as BooleanOp;
}

function named<T extends Feature>(f: T, name: unknown): T {
  if (typeof name === 'string' && name.trim()) f.name = uniqueName(doc(), name.trim());
  return f;
}

/** Standard result of a feature-creating tool. */
function featureResult(f: Feature, out: ChangeOutcome, verb: string, extra: Record<string, unknown> = {}): ToolOutput {
  const st = out.after.status[f.id];
  const delta = bodyDelta(out.before, out.after);
  const d = doc();
  const cur = d.features.find((x) => x.id === f.id) ?? f;
  const touched = [...((delta.added as { name: string }[] | undefined) ?? []), ...((delta.changed as { name: string }[] | undefined) ?? [])].map((b) => b.name);
  return {
    result: { feature: f.id, name: cur.name, type: f.type, status: statusText(st), params: featureParams(cur, d), bodies: delta, ...extra },
    summary: `${verb} ${cur.name}${touched.length ? ` → ${[...new Set(touched)].slice(0, 3).join(', ')}` : ''}${st?.state === 'warning' ? ` (warning: ${st.message})` : ''}`,
  };
}

// ---------- profiles ----------

export function pickProfiles(sk: SketchFeature, spec: unknown): ProfileRef[] {
  const regions = arrangementOf(sk.data).regions;
  if (!regions.length) throw new ToolError(`${sk.name} has no closed profiles (check that its curves form closed loops: inspect_sketch)`);
  let picked = regions;
  if (spec === undefined || spec === 'auto') {
    const depth = regionDepths(regions);
    picked = regions.filter((_, i) => depth[i] % 2 === 0);
  } else if (spec === 'all') picked = regions;
  else if (Array.isArray(spec) && spec.every((x) => typeof x === 'number')) {
    picked = (spec as number[]).map((i) => {
      if (!regions[i]) throw new ToolError(`${sk.name} has profiles 0..${regions.length - 1}; no ${i}`);
      return regions[i];
    });
  } else if (Array.isArray(spec)) {
    picked = (spec as V2[]).map((p) => {
      const r = regionAt(regions, p);
      if (!r) throw new ToolError(`No closed profile of ${sk.name} contains [${p.join(', ')}]`);
      return r;
    });
  } else throw new ToolError('profiles must be "auto", "all", indices or [u,v] points');
  return [...new Set(picked)].map((r) => profileRefOf(sk.id, r));
}

// ---------- extrude ----------

export const extrude: ToolFn = async (input) => {
  const d = doc();
  const operation = op(input.operation);
  const sk = input.sketch ? resolveSketch(input.sketch) : null;
  const profiles = sk ? pickProfiles(sk, input.profiles) : [];
  const faces = ((input.faces ?? []) as unknown[]).map((x) => {
    const f = resolveFace(x);
    if (f.info.type !== 'plane') throw new ToolError(`Face ${f.index} of ${f.body.name} is not planar`);
    return f.ref;
  });
  if (!profiles.length && !faces.length) throw new ToolError('Give a sketch (with closed profiles) or planar faces');
  const through = !!input.through_all;
  // a cut from a sketch on a body face goes into the material unless told otherwise
  const dir = (input.direction ?? (operation === 'cut' && sk?.plane.kind === 'face' ? 'reverse' : 'normal')) as string;
  const dist = through ? 1 : num(input.distance, 'distance', { positive: true });
  const init: Partial<ExtrudeFeature> = { profiles, faces, op: operation, extent: through ? 'all' : 'distance', targets: input.targets ? resolveBodyIds(input.targets) : null };
  if (dir === 'normal') Object.assign(init, { side: 'one', distance: dist });
  else if (dir === 'reverse') Object.assign(init, { side: 'one', distance: -dist });
  else if (dir === 'symmetric') Object.assign(init, { side: 'symmetric', distance: dist });
  else if (dir === 'two_sided') Object.assign(init, { side: 'two', distance: dist, distance2: through ? 1 : num(input.distance2, 'distance2', { positive: true }) });
  else throw new ToolError('direction must be normal, reverse, symmetric or two_sided');
  const f = named(makeExtrude(d, init), input.name);
  const out = await change(
    `Extrude ${sk?.name ?? 'faces'}`,
    (x) => {
      insertFeatures(x, [f]);
      const s = x.features.find((y) => y.id === sk?.id);
      if (s && s.type === 'sketch') s.visible = false;
    },
    [f.id],
    {
      // a cut that removes nothing is always a mistake (usually the direction): reject it
      check: (o) => {
        const msg = o.after.status[f.id]?.message;
        return (operation === 'cut' || operation === 'intersect') && msg?.includes('does not')
          ? `${msg}. The cut was not applied — check the direction (positive distance goes along the sketch normal; use direction "reverse" to cut into a face you sketched on, or "symmetric") and that the profile overlaps the body.`
          : null;
      },
    },
  );
  return featureResult(f, out, 'Extruded');
};

// ---------- create_solid (offset plane + dimensioned sketch + extrude) ----------

export const createSolid: ToolFn = async (input) => {
  const d = doc();
  const shape = input.shape;
  if (shape !== 'box' && shape !== 'cylinder') throw new ToolError('shape must be box or cylinder');
  const operation = input.operation === undefined ? 'new' : op(input.operation);
  const name = typeof input.name === 'string' && input.name.trim() ? input.name.trim() : shape === 'box' ? 'Box' : 'Cylinder';
  const v3 = (v: unknown, n: string): V3 => {
    if (!Array.isArray(v) || v.length !== 3 || !v.every((x) => typeof x === 'number' && Number.isFinite(x))) throw new ToolError(`${n} must be [x, y, z]`);
    return [v[0], v[1], v[2]];
  };
  let plane: 'XY' | 'YZ' | 'XZ' = 'XY';
  let offset = 0;
  let item: Item;
  let distance: number;
  let reverse = false;
  if (shape === 'box') {
    const min = v3(input.min, 'min');
    const size = v3(input.size, 'size');
    if (size.some((x) => !(x > 0))) throw new ToolError('size must be positive in X, Y and Z');
    offset = min[2];
    item = { type: 'rect', corner: [min[0], min[1]], width: size[0], height: size[1], ...(input.corner_radius ? { corner_radius: num(input.corner_radius, 'corner_radius', { positive: true }) } : {}) };
    distance = size[2];
  } else {
    const base = v3(input.base, 'base');
    const dia = num(input.diameter, 'diameter', { positive: true });
    distance = num(input.height, 'height', { positive: true });
    const axis = (input.axis ?? 'Z') as string;
    if (axis === 'Z') {
      offset = base[2];
      item = { type: 'circle', center: [base[0], base[1]], diameter: dia };
    } else if (axis === 'X') {
      plane = 'YZ';
      offset = base[0];
      item = { type: 'circle', center: [base[1], base[2]], diameter: dia };
    } else if (axis === 'Y') {
      // the XZ plane's normal is -Y: offset -y puts it at y, extrude in reverse to go +Y
      plane = 'XZ';
      offset = -base[1];
      reverse = true;
      item = { type: 'circle', center: [base[0], base[2]], diameter: dia };
    } else throw new ToolError('axis must be X, Y or Z');
  }
  const feats: Feature[] = [];
  let ref: SketchFeature['plane'] = { kind: 'origin', plane };
  if (Math.abs(offset) > 1e-9) {
    const pl = makePlane(d, ref, offset);
    pl.name = uniqueName(d, `${name} plane`);
    pl.visible = false;
    feats.push(pl);
    ref = { kind: 'plane', id: pl.id };
  }
  const sk = makeSketch(d, ref);
  sk.name = uniqueName(d, `${name} sketch`);
  sk.visible = false;
  sk.data = solveOrThrow(produce(sk.data, (draft) => void addItem(draft as typeof sk.data, item, 'full', (v, n) => {
    if (!Array.isArray(v) || v.length !== 2) throw new ToolError(`${n} must be [u, v]`);
    return [v[0] as number, v[1] as number];
  })), 'This shape').data;
  feats.push(sk);
  const ex = makeExtrude(d, { profiles: pickProfiles(sk, 'auto'), side: 'one', distance: reverse ? -distance : distance, op: operation, targets: input.targets ? resolveBodyIds(input.targets) : null });
  ex.name = uniqueName(d, name);
  feats.push(ex);
  const out = await change(`${shape === 'box' ? 'Box' : 'Cylinder'} ${name}`, (x) => {
    insertFeatures(x, feats);
    if (operation === 'new') x.bodies[ex.id] = { ...(x.bodies[ex.id] ?? {}), name: uniqueBodyName(name) };
  }, feats.map((f) => f.id), {
    check: (o) => (operation === 'cut' && o.after.status[ex.id]?.message?.includes('does not') ? `The ${shape} does not intersect any body, so nothing was cut. Check its position.` : null),
  });
  return featureResult(ex, out, `Created ${shape}`, { sketch: sk.id, ...(operation === 'new' ? { body: ex.id } : {}) });
};

function uniqueBodyName(base: string): string {
  const names = new Set((getState().regen?.bodies ?? []).map((b) => b.name));
  if (!names.has(base)) return base;
  let n = 2;
  while (names.has(`${base} ${n}`)) n++;
  return `${base} ${n}`;
}

// ---------- revolve ----------

export const revolve: ToolFn = async (input) => {
  const d = doc();
  const sk = resolveSketch(input.sketch);
  const profiles = pickProfiles(sk, input.profiles);
  const axis = resolveAxis(input.axis);
  const angle = num(input.angle, 'angle', { fallback: 360 }) * DEG;
  const f = named(makeRevolve(d, { profiles, axis, angle, op: op(input.operation), targets: input.targets ? resolveBodyIds(input.targets) : null }), input.name);
  const out = await change(`Revolve ${sk.name}`, (x) => {
    insertFeatures(x, [f]);
    const s = x.features.find((y) => y.id === sk.id);
    if (s && s.type === 'sketch') s.visible = false;
  }, [f.id]);
  return featureResult(f, out, 'Revolved');
};

// ---------- hole ----------

export const hole: ToolFn = async (input) => {
  const d = doc();
  const diameter = num(input.diameter, 'diameter', { positive: true });
  const through = input.through_all === true || input.depth === undefined;
  const kind = (input.kind ?? 'simple') as 'simple' | 'counterbore' | 'countersink';
  const feats: Feature[] = [];
  let sketchId: string;
  if (input.sketch) {
    const sk = resolveSketch(input.sketch);
    const pts = Object.values(sk.data.entities).filter((e) => e.type === 'point' && !e.owner && !e.ref && !e.hidden && !e.construction);
    if (!pts.length) throw new ToolError(`${sk.name} has no standalone points; add {type:"point"} items for the hole centres`);
    sketchId = sk.id;
  } else {
    if (!input.face) throw new ToolError('Give either sketch, or face with positions/world_positions');
    const face = resolveFace(input.face);
    const fr = faceFrame(face.info);
    let uv: V2[] = [];
    if (Array.isArray(input.positions)) uv = (input.positions as V2[]).map((p) => [Number(p[0]), Number(p[1])]);
    if (Array.isArray(input.world_positions)) uv = uv.concat((input.world_positions as V3[]).map((p) => worldToFrame(fr, p)));
    if (!uv.length) throw new ToolError('positions (or world_positions) is required with face');
    const sk = makeSketch(d, { kind: 'face', face: face.ref });
    sk.name = uniqueName(d, `${typeof input.name === 'string' ? input.name : 'Hole'} points`);
    sk.visible = false;
    for (const p of uv) addPoint(sk.data, p);
    feats.push(sk);
    sketchId = sk.id;
  }
  const f = named(
    makeHole(d, {
      sketch: sketchId,
      kind,
      diameter,
      extent: through ? 'all' : 'distance',
      depth: through ? 10 : num(input.depth, 'depth', { positive: true }),
      ...(input.cb_diameter !== undefined ? { cbDiameter: num(input.cb_diameter, 'cb_diameter', { positive: true }) } : kind === 'counterbore' ? { cbDiameter: r3(diameter * 1.8) } : {}),
      ...(input.cb_depth !== undefined ? { cbDepth: num(input.cb_depth, 'cb_depth', { positive: true }) } : kind === 'counterbore' ? { cbDepth: r3(diameter * 0.9) } : {}),
      ...(input.cs_diameter !== undefined ? { csDiameter: num(input.cs_diameter, 'cs_diameter', { positive: true }) } : kind === 'countersink' ? { csDiameter: r3(diameter * 2) } : {}),
      ...(input.cs_angle !== undefined ? { csAngle: num(input.cs_angle, 'cs_angle') * DEG } : {}),
    }),
    input.name,
  );
  feats.push(f);
  const out = await change(
    `Hole ⌀${diameter}`,
    (x) => {
      insertFeatures(x, feats);
      const s = x.features.find((y) => y.id === sketchId);
      if (s && s.type === 'sketch') s.visible = false;
    },
    feats.map((x) => x.id),
    {
      check: (o) => {
        const dl = bodyDelta(o.before, o.after);
        return dl.changed || dl.added ? null : 'The holes did not remove any material, so nothing was applied. Check that the positions lie on the body (face sketch coordinates or world_positions) and that the face is the entry face.';
      },
    },
  );
  const n = Object.values((d.features.find((x) => x.id === sketchId) as SketchFeature | undefined)?.data.entities ?? (feats[0] as SketchFeature | undefined)?.data.entities ?? {}).filter((e) => e.type === 'point' && !e.owner && !e.ref).length;
  return featureResult(f, out, `Drilled ${n || ''} ⌀${diameter}`.replace('  ', ' '), { point_sketch: sketchId });
};

// ---------- fillet / chamfer ----------

export const fillet: ToolFn = async (input) => {
  const d = doc();
  const edges = resolveEdges(input.edges);
  const f = named(makeFillet(d, { edges: edges.map((e) => e.ref), radius: num(input.radius, 'radius', { positive: true }) }), input.name);
  const out = await change(`Fillet R${input.radius}`, (x) => insertFeatures(x, [f]), [f.id]);
  return featureResult(f, out, `Filleted ${edges.length} edge${edges.length > 1 ? 's' : ''} R${input.radius}`);
};

export const chamfer: ToolFn = async (input) => {
  const d = doc();
  const edges = resolveEdges(input.edges);
  const two = input.distance2 !== undefined;
  const f = named(makeChamfer(d, { edges: edges.map((e) => e.ref), distance: num(input.distance, 'distance', { positive: true }), mode: two ? 'two' : 'equal', distance2: two ? num(input.distance2, 'distance2', { positive: true }) : 2 }), input.name);
  const out = await change(`Chamfer ${input.distance}`, (x) => insertFeatures(x, [f]), [f.id]);
  return featureResult(f, out, `Chamfered ${edges.length} edge${edges.length > 1 ? 's' : ''}`);
};

// ---------- shell / press pull ----------

export const shell: ToolFn = async (input) => {
  const d = doc();
  const faces = ((input.remove_faces ?? []) as unknown[]).map(resolveFace);
  const bodyIds = new Set(faces.map((f) => f.body.id));
  if (bodyIds.size > 1) throw new ToolError('All removed faces must belong to one body');
  const body = input.body ? resolveBody(input.body).id : [...bodyIds][0];
  if (!body) throw new ToolError('Give body (and optionally remove_faces)');
  if (faces.length && faces[0].body.id !== body) throw new ToolError('The removed faces are not on that body');
  const f = named(makeShell(d, { faces: faces.map((x) => x.ref), body, thickness: num(input.thickness, 'thickness', { positive: true }), direction: input.direction === 'outside' ? 'outside' : 'inside' }), input.name);
  const out = await change(`Shell ${input.thickness} mm`, (x) => insertFeatures(x, [f]), [f.id]);
  return featureResult(f, out, `Shelled ${input.thickness} mm`);
};

export const pressPull: ToolFn = async (input) => {
  const d = doc();
  const face = resolveFace(input.face);
  if (face.info.type !== 'plane') throw new ToolError('Press pull needs a planar face');
  const f = named(makePressPull(d, { face: face.ref, distance: num(input.distance, 'distance') }), input.name);
  const out = await change(`Press pull ${input.distance}`, (x) => insertFeatures(x, [f]), [f.id]);
  return featureResult(f, out, `Press-pulled ${input.distance} mm`);
};

// ---------- mirror / pattern / combine / move ----------

export const mirror: ToolFn = async (input) => {
  const d = doc();
  const plane = resolvePlane(input.plane);
  const f = named(makeMirror(d, { bodies: resolveBodyIds(input.bodies), plane: plane.ref, join: input.join !== false }), input.name);
  const out = await change('Mirror', (x) => insertFeatures(x, [f]), [f.id]);
  return featureResult(f, out, `Mirrored across ${plane.label}`);
};

export const pattern: ToolFn = async (input) => {
  const d = doc();
  const kind = input.kind === 'rect' ? 'rect' : input.kind === 'circ' ? 'circ' : null;
  if (!kind) throw new ToolError('kind must be rect or circ');
  const count = Math.round(num(input.count, 'count', { min: 1, max: 500 }));
  const f = named(
    makePattern(d, {
      kind,
      bodies: resolveBodyIds(input.bodies),
      axis: resolveAxis(input.axis),
      count,
      spacing: kind === 'circ' ? num(input.angle, 'angle', { fallback: 360 }) * DEG : num(input.spacing, 'spacing', { positive: true }),
      dir2: input.axis2 ? resolveAxis(input.axis2) : null,
      count2: input.axis2 ? Math.round(num(input.count2, 'count2', { min: 1, max: 500 })) : 1,
      spacing2: input.axis2 ? num(input.spacing2, 'spacing2', { positive: true }) : 20,
      join: input.join !== false,
    }),
    input.name,
  );
  const out = await change(`Pattern ×${count}`, (x) => insertFeatures(x, [f]), [f.id]);
  return featureResult(f, out, `Patterned ×${count}`);
};

export const combine: ToolFn = async (input) => {
  const d = doc();
  const target = resolveBody(input.target).id;
  const tools = resolveBodyIds(input.tools).filter((t) => t !== target);
  if (!tools.length) throw new ToolError('tools must contain bodies other than the target');
  const operation = input.operation === 'cut' ? 'cut' : input.operation === 'intersect' ? 'intersect' : 'join';
  const f = named(makeCombine(d, { target, tools, op: operation, keepTools: !!input.keep_tools }), input.name);
  const out = await change(`Combine (${operation})`, (x) => insertFeatures(x, [f]), [f.id]);
  return featureResult(f, out, `Combined (${operation})`);
};

export const moveBodies: ToolFn = async (input) => {
  const d = doc();
  const t = (input.translate ?? [0, 0, 0]) as V3;
  const rot = input.rotate as { axis: unknown; angle: number } | undefined;
  const f = named(
    makeMove(d, {
      bodies: resolveBodyIds(input.bodies),
      translate: [num(t[0], 'translate[0]'), num(t[1], 'translate[1]'), num(t[2], 'translate[2]')],
      axis: rot ? resolveAxis(rot.axis) : null,
      angle: rot ? num(rot.angle, 'rotate.angle') * DEG : 0,
      copy: !!input.copy,
    }),
    input.name,
  );
  const out = await change(input.copy ? 'Copy bodies' : 'Move bodies', (x) => insertFeatures(x, [f]), [f.id]);
  return featureResult(f, out, input.copy ? 'Copied' : 'Moved');
};

export const offsetPlane: ToolFn = async (input) => {
  const d = doc();
  const ref = resolvePlane(input.ref);
  const f = named(makePlane(d, ref.ref, num(input.offset, 'offset')), input.name);
  const out = await change('Offset plane', (x) => insertFeatures(x, [f]), [f.id]);
  const fr = out.after.planes[f.id];
  return { ...featureResult(f, out, 'Created plane'), result: { feature: f.id, name: f.name, ...(fr ? { origin: fr.o.map(r3), normal: fr.n.map(r3) } : {}) } };
};

export const loft: ToolFn = async (input) => {
  const d = doc();
  const sections = (input.sections ?? []) as { sketch: string; profile?: number }[];
  if (sections.length < 2) throw new ToolError('A loft needs at least two sections');
  const profiles = sections.map((s) => {
    const sk = resolveSketch(s.sketch);
    if (s.profile !== undefined) return pickProfiles(sk, [s.profile])[0];
    const all = pickProfiles(sk, 'auto');
    if (!all.length) throw new ToolError(`${sk.name} has no closed profile`);
    return all[0];
  });
  const f = named(makeLoft(d, { profiles, ruled: !!input.ruled, op: op(input.operation) }), input.name);
  const sk = new Set(profiles.map((p) => p.sketch));
  const out = await change('Loft', (x) => {
    insertFeatures(x, [f]);
    for (const s of x.features) if (s.type === 'sketch' && sk.has(s.id)) s.visible = false;
  }, [f.id]);
  return featureResult(f, out, 'Lofted');
};

export const sweep: ToolFn = async (input) => {
  const d = doc();
  const sk = resolveSketch(input.sketch);
  const path = resolveSketch(input.path);
  const f = named(makeSweep(d, { profiles: pickProfiles(sk, input.profiles), path: path.id, op: op(input.operation) }), input.name);
  const out = await change('Sweep', (x) => {
    insertFeatures(x, [f]);
    for (const s of x.features) if (s.type === 'sketch' && (s.id === sk.id || s.id === path.id)) s.visible = false;
  }, [f.id]);
  return featureResult(f, out, 'Swept');
};

// ---------- edit / delete / appearance ----------

type P = Record<string, unknown>;

function applyParams(x: Draft<Feature>, p: P): string[] {
  const used: string[] = [];
  const take = (k: string) => {
    if (p[k] === undefined) return undefined;
    used.push(k);
    return p[k];
  };
  const n = (k: string, o: Parameters<typeof num>[2] = {}) => {
    const v = take(k);
    return v === undefined ? undefined : num(v, k, o);
  };
  const name = take('name');
  if (typeof name === 'string' && name.trim()) x.name = name.trim();
  const sup = take('suppressed');
  if (sup !== undefined) {
    if (sup) x.suppressed = true;
    else delete x.suppressed;
  }
  switch (x.type) {
    case 'extrude': {
      const dir = take('direction') as string | undefined;
      const dist = n('distance', { positive: true });
      const sign = x.distance < 0 ? -1 : 1;
      if (dir === 'normal' || dir === 'reverse') {
        x.side = 'one';
        x.distance = (dist ?? Math.abs(x.distance)) * (dir === 'reverse' ? -1 : 1);
      } else if (dir === 'symmetric') {
        x.side = 'symmetric';
        x.distance = dist ?? Math.abs(x.distance);
      } else if (dir === 'two_sided') {
        x.side = 'two';
        x.distance = dist ?? Math.abs(x.distance);
      } else if (dir !== undefined) throw new ToolError('direction must be normal, reverse, symmetric or two_sided');
      else if (dist !== undefined) x.distance = x.side === 'one' ? dist * sign : dist;
      const d2 = n('distance2', { positive: true });
      if (d2 !== undefined) x.distance2 = d2;
      const o = take('operation');
      if (o !== undefined) x.op = op(o);
      const ta = take('through_all');
      if (ta !== undefined) x.extent = ta ? 'all' : 'distance';
      if (dist !== undefined && x.extent === 'all' && ta === undefined) x.extent = 'distance';
      break;
    }
    case 'revolve': {
      const a = n('angle');
      if (a !== undefined) x.angle = a * DEG;
      const o = take('operation');
      if (o !== undefined) x.op = op(o);
      break;
    }
    case 'fillet': {
      const r = n('radius', { positive: true });
      if (r !== undefined) x.radius = r;
      break;
    }
    case 'chamfer': {
      const a = n('distance', { positive: true });
      if (a !== undefined) x.distance = a;
      const b = n('distance2', { positive: true });
      if (b !== undefined) {
        x.distance2 = b;
        x.mode = 'two';
      }
      break;
    }
    case 'shell': {
      const t = n('thickness', { positive: true });
      if (t !== undefined) x.thickness = t;
      const dir = take('direction');
      if (dir === 'inside' || dir === 'outside') x.direction = dir;
      break;
    }
    case 'hole': {
      const v = n('diameter', { positive: true });
      if (v !== undefined) x.diameter = v;
      const dp = n('depth', { positive: true });
      if (dp !== undefined) {
        x.depth = dp;
        x.extent = 'distance';
      }
      const ta = take('through_all');
      if (ta !== undefined) x.extent = ta ? 'all' : 'distance';
      const k = take('kind');
      if (k === 'simple' || k === 'counterbore' || k === 'countersink') x.kind = k;
      const cbd = n('cb_diameter', { positive: true });
      if (cbd !== undefined) x.cbDiameter = cbd;
      const cbh = n('cb_depth', { positive: true });
      if (cbh !== undefined) x.cbDepth = cbh;
      const csd = n('cs_diameter', { positive: true });
      if (csd !== undefined) x.csDiameter = csd;
      const csa = n('cs_angle');
      if (csa !== undefined) x.csAngle = csa * DEG;
      break;
    }
    case 'pattern': {
      const c = n('count', { min: 1, max: 500 });
      if (c !== undefined) x.count = Math.round(c);
      const s = n('spacing', { positive: true });
      if (s !== undefined && x.kind === 'rect') x.spacing = s;
      const a = n('angle');
      if (a !== undefined && x.kind === 'circ') x.spacing = a * DEG;
      const c2 = n('count2', { min: 1, max: 500 });
      if (c2 !== undefined) x.count2 = Math.round(c2);
      const s2 = n('spacing2', { positive: true });
      if (s2 !== undefined) x.spacing2 = s2;
      const j = take('join');
      if (j !== undefined) x.join = !!j;
      break;
    }
    case 'mirror': {
      const j = take('join');
      if (j !== undefined) x.join = !!j;
      break;
    }
    case 'move': {
      const t = take('translate');
      if (t !== undefined) {
        if (!Array.isArray(t) || t.length !== 3) throw new ToolError('translate must be [x,y,z]');
        x.translate = [num(t[0], 'translate'), num(t[1], 'translate'), num(t[2], 'translate')];
      }
      const a = n('angle');
      if (a !== undefined) x.angle = a * DEG;
      break;
    }
    case 'plane': {
      const o = n('offset');
      if (o !== undefined) x.offset = o;
      break;
    }
    case 'joint': {
      const a = n('angle');
      if (a !== undefined) x.angle = a * DEG;
      const o = n('offset');
      if (o !== undefined) x.offset = o;
      const fl = take('flip');
      if (fl !== undefined) x.flip = !!fl;
      const k = take('kind');
      if (k === 'rigid' || k === 'revolute' || k === 'slider') x.kind = k;
      break;
    }
    case 'combine': {
      const o = take('operation');
      if (o === 'join' || o === 'cut' || o === 'intersect') x.op = o;
      const kt = take('keep_tools');
      if (kt !== undefined) x.keepTools = !!kt;
      break;
    }
    case 'pressPull': {
      const v = n('distance');
      if (v !== undefined) x.distance = v;
      break;
    }
    default:
      break;
  }
  const unknown = Object.keys(p).filter((k) => !used.includes(k));
  if (unknown.length) throw new ToolError(`Unsupported parameter(s) for a ${x.type}: ${unknown.join(', ')}`);
  return used;
}

export const editFeature: ToolFn = async (input) => {
  const f = resolveFeature(input.feature);
  const params = (input.params ?? {}) as P;
  if (!Object.keys(params).length) throw new ToolError('params is empty');
  if (f.type === 'sketch' && Object.keys(params).some((k) => k !== 'name' && k !== 'suppressed')) throw new ToolError('Edit sketch geometry with sketch_modify (dimension ids from inspect_sketch)');
  const before = featureParams(f, doc());
  let used: string[] = [];
  const out = await change(`Edit ${f.name}`, (d) => {
    const x = d.features.find((y) => y.id === f.id);
    if (x) used = applyParams(x, params);
  }, [f.id]);
  const after = doc().features.find((x) => x.id === f.id)!;
  const failing = Object.entries(out.after.status)
    .filter(([id, st]) => st.state === 'error' && out.before?.status[id]?.state !== 'error')
    .map(([id, st]) => ({ feature: doc().features.find((x) => x.id === id)?.name ?? id, message: st.message }));
  return {
    result: { feature: f.id, name: after.name, changed: used, before, after: featureParams(after, doc()), status: statusText(out.after.status[f.id]), bodies: bodyDelta(out.before, out.after), ...(failing.length ? { downstream_failures: failing } : {}) },
    summary: `Edited ${after.name}: ${used.map((k) => `${k} ${JSON.stringify(params[k])}`).join(', ')}${failing.length ? ` · ${failing.length} downstream failure(s)` : ''}`,
  };
};

function dependentsOf(d: CadDocument, ids: Set<string>): Feature[] {
  const out = new Set(ids);
  let grew = true;
  while (grew) {
    grew = false;
    for (const f of d.features) {
      if (out.has(f.id)) continue;
      // components nested in a deleted assembly go with it
      if (featureDependencies(f).some((x) => out.has(x)) || (f.type === 'component' && f.parent && out.has(f.parent))) {
        out.add(f.id);
        grew = true;
      }
    }
  }
  return d.features.filter((f) => out.has(f.id) && !ids.has(f.id));
}

export const deleteFeatures: ToolFn = async (input) => {
  const d = doc();
  const list = ((input.features ?? []) as string[]).map((r) => resolveFeature(r));
  if (!list.length) throw new ToolError('features is empty');
  const ids = new Set(list.map((f) => f.id));
  const deps = dependentsOf(d, ids);
  if (input.cascade) deps.forEach((f) => ids.add(f.id));
  const out = await change(`Delete ${list.map((f) => f.name).join(', ')}`, (x) => {
    const removedBefore = (i: number) => x.features.slice(0, i).filter((f) => ids.has(f.id)).length;
    if (x.marker !== null) x.marker = x.marker - removedBefore(x.marker);
    x.features = x.features.filter((f) => !ids.has(f.id));
  });
  const failing = Object.entries(out.after.status)
    .filter(([, st]) => st.state === 'error')
    .map(([id, st]) => ({ feature: doc().features.find((f) => f.id === id)?.name ?? id, message: st.message }));
  return {
    result: { deleted: [...ids], ...(deps.length && !input.cascade ? { dependents_kept: deps.map((f) => f.name) } : {}), bodies: bodyDelta(out.before, out.after), ...(failing.length ? { now_failing: failing } : {}) },
    summary: `Deleted ${ids.size} feature${ids.size > 1 ? 's' : ''}${failing.length ? ` · ${failing.length} now failing` : ''}`,
  };
};

export const setAppearance: ToolFn = async (input) => {
  const ids = resolveBodyIds(input.bodies);
  if (input.name !== undefined && ids.length !== 1) throw new ToolError('name can only be set on one body at a time');
  if (input.color !== undefined && !/^#[0-9a-f]{6}$/i.test(String(input.color))) throw new ToolError('color must be #rrggbb');
  if (input.material !== undefined && input.material !== null && !MATERIALS.some((m) => m.id === input.material)) throw new ToolError(`Unknown material. Use one of: ${MATERIALS.map((m) => m.id).join(', ')}`);
  const changes: string[] = [];
  await change('Appearance', (d) => {
    for (const id of ids) {
      const o = (d.bodies[id] ??= {});
      if (typeof input.name === 'string') o.name = input.name;
      if (input.color !== undefined) o.color = String(input.color);
      if (input.material !== undefined) o.material = input.material as string;
      if (input.hidden !== undefined) o.hidden = !!input.hidden;
    }
  });
  if (input.name) changes.push(`name ${input.name}`);
  if (input.color) changes.push(`colour ${input.color}`);
  if (input.material) changes.push(`material ${input.material}`);
  if (input.hidden !== undefined) changes.push(input.hidden ? 'hidden' : 'shown');
  return { result: { bodies: ids, changes }, summary: `${ids.length} bod${ids.length > 1 ? 'ies' : 'y'}: ${changes.join(', ')}` };
};

