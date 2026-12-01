import type { CadDocument, Feature, PlaneRef, AxisRef } from '../doc/types';
import { featureDependencies } from '../doc/factory';
import { isCurve, isDimension, type SketchData } from '../sketch/types';

// ---------------------------------------------------------------------------
// Human/model-friendly descriptions of features: lengths in mm, angles in
// degrees, references by name. Used by inspection tools and by the change
// review (parameter diffs).
// ---------------------------------------------------------------------------

const r3 = (v: number) => Math.round(v * 1000) / 1000;
const deg = (rad: number) => r3((rad * 180) / Math.PI);

export function planeLabel(p: PlaneRef | null, d: CadDocument): string {
  if (!p) return 'none';
  if (p.kind === 'origin') return `${p.plane} plane`;
  if (p.kind === 'plane') return d.features.find((f) => f.id === p.id)?.name ?? p.id;
  const owner = p.face.name.split('/')[0];
  return `face of ${d.features.find((f) => f.id === owner)?.name ?? owner}`;
}

export function axisLabel(a: AxisRef | null, d: CadDocument): string {
  if (!a) return 'none';
  if (a.kind === 'world') return `${a.axis} axis`;
  if (a.kind === 'sketchLine') return `line ${a.line} of ${d.features.find((f) => f.id === a.sketch)?.name ?? a.sketch}`;
  return 'edge';
}

export function sketchStats(data: SketchData) {
  const ents = Object.values(data.entities).filter((e) => !e.ref);
  const curves = ents.filter((e) => isCurve(e) && !e.construction).length;
  const construction = ents.filter((e) => isCurve(e) && e.construction).length;
  const points = ents.filter((e) => e.type === 'point' && !e.owner && !e.hidden).length;
  const cons = Object.values(data.constraints);
  return { curves, construction, points, constraints: cons.filter((c) => !isDimension(c)).length, dimensions: cons.filter((c) => isDimension(c)).length };
}

/** Key parameters of a feature, in friendly units. */
export function featureParams(f: Feature, d: CadDocument): Record<string, unknown> {
  const name = (id: string) => d.features.find((x) => x.id === id)?.name ?? id;
  switch (f.type) {
    case 'sketch':
      return { plane: planeLabel(f.plane, d), ...sketchStats(f.data), visible: f.visible };
    case 'extrude':
      return {
        sketches: [...new Set(f.profiles.map((p) => name(p.sketch)))],
        profiles: f.profiles.length,
        ...(f.faces?.length ? { faces: f.faces.length } : {}),
        direction: f.side === 'one' ? (f.distance < 0 ? 'reverse' : 'normal') : f.side === 'symmetric' ? 'symmetric' : 'two_sided',
        distance: f.extent === 'all' ? 'through all' : r3(Math.abs(f.distance)),
        ...(f.side === 'two' ? { distance2: r3(f.distance2) } : {}),
        operation: f.op,
        ...(f.targets ? { targets: f.targets } : {}),
      };
    case 'revolve':
      return { sketches: [...new Set(f.profiles.map((p) => name(p.sketch)))], axis: axisLabel(f.axis, d), angle: deg(f.angle), operation: f.op };
    case 'fillet':
      return { radius: r3(f.radius), edges: f.edges.length };
    case 'chamfer':
      return { distance: r3(f.distance), ...(f.mode === 'two' ? { distance2: r3(f.distance2) } : {}), edges: f.edges.length };
    case 'hole':
      return {
        sketch: f.sketch ? name(f.sketch) : null,
        kind: f.kind,
        diameter: r3(f.diameter),
        depth: f.extent === 'all' ? 'through all' : r3(f.depth),
        ...(f.kind === 'counterbore' ? { cb_diameter: r3(f.cbDiameter), cb_depth: r3(f.cbDepth) } : {}),
        ...(f.kind === 'countersink' ? { cs_diameter: r3(f.csDiameter), cs_angle: deg(f.csAngle) } : {}),
      };
    case 'shell':
      return { thickness: r3(f.thickness), direction: f.direction, removed_faces: f.faces.length, ...(f.body ? { body: f.body } : {}) };
    case 'pressPull':
      return { distance: r3(f.distance) };
    case 'mirror':
      return { bodies: f.bodies, plane: planeLabel(f.plane, d), join: f.join };
    case 'pattern':
      return {
        kind: f.kind,
        bodies: f.bodies,
        axis: axisLabel(f.axis, d),
        count: f.count,
        ...(f.kind === 'circ' ? { angle: deg(f.spacing) } : { spacing: r3(f.spacing) }),
        ...(f.dir2 ? { axis2: axisLabel(f.dir2, d), count2: f.count2, spacing2: r3(f.spacing2) } : {}),
        join: f.join,
      };
    case 'combine':
      return { target: f.target, tools: f.tools, operation: f.op, keep_tools: f.keepTools };
    case 'plane':
      return { ref: planeLabel(f.ref, d), offset: r3(f.offset) };
    case 'loft':
      return { sections: f.profiles.map((p) => name(p.sketch)), ruled: f.ruled, operation: f.op };
    case 'sweep':
      return { sketches: [...new Set(f.profiles.map((p) => name(p.sketch)))], path: f.path ? name(f.path) : null, operation: f.op };
    case 'move':
      return { bodies: f.bodies, translate: f.translate.map(r3), ...(f.axis ? { axis: axisLabel(f.axis, d), angle: deg(f.angle) } : {}), copy: f.copy };
    case 'joint':
      return { kind: f.kind, angle: deg(f.angle), offset: r3(f.offset), flip: f.flip };
    case 'component':
      return {
        part: f.spec.name,
        ...(f.spec.manufacturer ? { manufacturer: f.spec.manufacturer } : {}),
        ...(f.spec.mpn ? { mpn: f.spec.mpn } : {}),
        source: f.origin.kind === 'library' ? `library ${f.origin.provider}:${f.origin.family}` : f.origin.kind,
        ...(f.spec.variant ? { variant: f.spec.variant } : {}),
        position: f.placement.pos.map(r3),
        rotation: f.placement.rot.map(deg),
        ...(f.parent ? { parent: name(f.parent) } : {}),
        verification: f.spec.verification,
      };
    case 'import':
      return { file: f.fileName };
  }
}

export function featureBrief(f: Feature, d: CadDocument, status?: { state: string; message?: string }) {
  return {
    id: f.id,
    type: f.type,
    name: f.name,
    ...(status && status.state !== 'ok' ? { status: status.state + (status.message ? `: ${status.message}` : '') } : {}),
    ...(f.suppressed ? { suppressed: true } : {}),
    params: featureParams(f, d),
    ...(featureDependencies(f).length ? { depends_on: featureDependencies(f) } : {}),
  };
}

/** Flat list of changed parameters between two versions of a feature. */
export function paramDiff(a: Feature, b: Feature, da: CadDocument, db: CadDocument): { key: string; from: string; to: string }[] {
  const pa = featureParams(a, da) as Record<string, unknown>;
  const pb = featureParams(b, db) as Record<string, unknown>;
  const out: { key: string; from: string; to: string }[] = [];
  const show = (v: unknown) => (v === undefined ? '—' : typeof v === 'object' ? JSON.stringify(v) : String(v));
  for (const k of new Set([...Object.keys(pa), ...Object.keys(pb)])) {
    const x = show(pa[k]),
      y = show(pb[k]);
    if (x !== y) out.push({ key: k, from: x, to: y });
  }
  if (a.name !== b.name) out.unshift({ key: 'name', from: a.name, to: b.name });
  if (!!a.suppressed !== !!b.suppressed) out.push({ key: 'suppressed', from: String(!!a.suppressed), to: String(!!b.suppressed) });
  if (!out.length && a.type === 'sketch' && b.type === 'sketch' && JSON.stringify(a.data) !== JSON.stringify(b.data)) out.push({ key: 'geometry', from: 'previous', to: 'edited' });
  return out;
}
