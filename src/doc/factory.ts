import { uid } from '../core/ids';
import type { LengthUnit } from '../core/units';
import { emptySketch } from '../sketch/types';
import { IDENTITY_PLACEMENT } from '../core/xform';
import type { ComponentSpec } from '../library/types';
import type {
  ComponentFeature,
  ComponentGeometry,
  ComponentOrigin,
  CadDocument,
  ChamferFeature,
  CombineFeature,
  ExtrudeFeature,
  HoleFeature,
  ImportFeature,
  JointFeature,
  MoveFeature,
  LoftFeature,
  MirrorFeature,
  PatternFeature,
  PressPullFeature,
  RevolveFeature,
  ShellFeature,
  SweepFeature,
  Feature,
  FeatureType,
  FilletFeature,
  PlaneFeature,
  PlaneRef,
  SketchFeature,
} from './types';
import { FEATURE_LABELS } from './types';

export function newDocument(name = 'Untitled', units: LengthUnit = 'mm'): CadDocument {
  const now = Date.now();
  return {
    schema: 1,
    id: uid(12),
    name,
    units,
    features: [],
    marker: null,
    bodies: {},
    originVisible: true,
    counters: {},
    created: now,
    modified: now,
  };
}

/** Next default feature name ("Sketch3"), based on existing names. */
export function nextFeatureName(doc: CadDocument, type: FeatureType): string {
  const base = FEATURE_LABELS[type].replace(/\s+/g, '');
  let n = 1;
  const names = new Set(doc.features.map((f) => f.name));
  while (names.has(`${base}${n}`)) n++;
  return `${base}${n}`;
}

const fid = () => 'f' + uid(7);

export function makeSketch(doc: CadDocument, plane: PlaneRef): SketchFeature {
  return { id: fid(), type: 'sketch', name: nextFeatureName(doc, 'sketch'), plane, data: emptySketch(), visible: true };
}

export function makeExtrude(doc: CadDocument, init: Partial<ExtrudeFeature> = {}): ExtrudeFeature {
  return {
    id: fid(),
    type: 'extrude',
    name: nextFeatureName(doc, 'extrude'),
    profiles: [],
    side: 'one',
    extent: 'distance',
    distance: 10,
    distance2: 10,
    op: 'new',
    targets: null,
    ...init,
  };
}

export function makeFillet(doc: CadDocument, init: Partial<FilletFeature> = {}): FilletFeature {
  return { id: fid(), type: 'fillet', name: nextFeatureName(doc, 'fillet'), edges: [], radius: 2, tangentChain: true, ...init };
}

export function makeChamfer(doc: CadDocument, init: Partial<ChamferFeature> = {}): ChamferFeature {
  return {
    id: fid(),
    type: 'chamfer',
    name: nextFeatureName(doc, 'chamfer'),
    edges: [],
    mode: 'equal',
    distance: 1,
    distance2: 2,
    flip: false,
    tangentChain: true,
    ...init,
  };
}

export function makeCombine(doc: CadDocument, init: Partial<CombineFeature> = {}): CombineFeature {
  return { id: fid(), type: 'combine', name: nextFeatureName(doc, 'combine'), target: null, tools: [], op: 'join', keepTools: false, ...init };
}

export function makePlane(doc: CadDocument, ref: PlaneRef, offset = 10): PlaneFeature {
  return { id: fid(), type: 'plane', name: nextFeatureName(doc, 'plane'), ref, offset, visible: true };
}

export function makeRevolve(doc: CadDocument, init: Partial<RevolveFeature> = {}): RevolveFeature {
  return { id: fid(), type: 'revolve', name: nextFeatureName(doc, 'revolve'), profiles: [], axis: null, angle: 2 * Math.PI, op: 'new', targets: null, ...init };
}

export function makeHole(doc: CadDocument, init: Partial<HoleFeature> = {}): HoleFeature {
  return {
    id: fid(),
    type: 'hole',
    name: nextFeatureName(doc, 'hole'),
    sketch: null,
    kind: 'simple',
    diameter: 6,
    extent: 'all',
    depth: 10,
    tipAngle: (118 * Math.PI) / 180,
    cbDiameter: 11,
    cbDepth: 6,
    csDiameter: 12,
    csAngle: (90 * Math.PI) / 180,
    flip: false,
    ...init,
  };
}

export function makeShell(doc: CadDocument, init: Partial<ShellFeature> = {}): ShellFeature {
  return { id: fid(), type: 'shell', name: nextFeatureName(doc, 'shell'), faces: [], body: null, thickness: 2, direction: 'inside', ...init };
}

export function makePressPull(doc: CadDocument, init: Partial<PressPullFeature> = {}): PressPullFeature {
  return { id: fid(), type: 'pressPull', name: nextFeatureName(doc, 'pressPull'), face: null, distance: 5, ...init };
}

export function makeMirror(doc: CadDocument, init: Partial<MirrorFeature> = {}): MirrorFeature {
  return { id: fid(), type: 'mirror', name: nextFeatureName(doc, 'mirror'), bodies: [], plane: null, join: true, ...init };
}

export function makePattern(doc: CadDocument, init: Partial<PatternFeature> = {}): PatternFeature {
  return {
    id: fid(),
    type: 'pattern',
    name: nextFeatureName(doc, 'pattern'),
    kind: 'circ',
    bodies: [],
    axis: { kind: 'world', axis: 'Z' },
    count: 6,
    spacing: 2 * Math.PI,
    dir2: null,
    count2: 1,
    spacing2: 20,
    join: true,
    ...init,
  };
}

export function makeLoft(doc: CadDocument, init: Partial<LoftFeature> = {}): LoftFeature {
  return { id: fid(), type: 'loft', name: nextFeatureName(doc, 'loft'), profiles: [], ruled: false, op: 'new', targets: null, ...init };
}

export function makeSweep(doc: CadDocument, init: Partial<SweepFeature> = {}): SweepFeature {
  return { id: fid(), type: 'sweep', name: nextFeatureName(doc, 'sweep'), profiles: [], path: null, op: 'new', targets: null, ...init };
}

export function makeImport(doc: CadDocument, fileName: string, data: string, hash: string): ImportFeature {
  const base = fileName.replace(/\.[^.]+$/, '') || 'Import';
  return { id: fid(), type: 'import', name: base.slice(0, 40), fileName, format: 'step', data, hash };
}

export function makeMove(doc: CadDocument, init: Partial<MoveFeature> = {}): MoveFeature {
  return { id: fid(), type: 'move', name: nextFeatureName(doc, 'move'), bodies: [], translate: [0, 0, 0], axis: null, angle: 0, copy: false, ...init };
}

export function makeJoint(doc: CadDocument, init: Partial<JointFeature> = {}): JointFeature {
  return { id: fid(), type: 'joint', name: nextFeatureName(doc, 'joint'), kind: 'rigid', moving: null, fixed: null, angle: 0, offset: 0, flip: false, ...init };
}

/** Unique, readable instance name ("Arduino UNO R3 (2)"). */
export function uniqueComponentName(doc: CadDocument, base: string): string {
  const names = new Set(doc.features.map((f) => f.name));
  const clean = base.trim().slice(0, 60) || 'Component';
  if (!names.has(clean)) return clean;
  let n = 2;
  while (names.has(`${clean} (${n})`)) n++;
  return `${clean} (${n})`;
}

export function makeComponent(
  doc: CadDocument,
  init: { spec: ComponentSpec; origin: ComponentOrigin; geometry: ComponentGeometry } & Partial<Pick<ComponentFeature, 'placement' | 'parent' | 'name'>>,
): ComponentFeature {
  return {
    id: fid(),
    type: 'component',
    name: init.name ?? uniqueComponentName(doc, init.spec.name),
    origin: init.origin,
    spec: init.spec,
    geometry: init.geometry,
    placement: init.placement ?? { pos: [...IDENTITY_PLACEMENT.pos], rot: [...IDENTITY_PLACEMENT.rot] },
    parent: init.parent ?? null,
  };
}

/** Empty assembly node that components can be placed into. */
export function makeAssembly(doc: CadDocument, name = 'Assembly', parent: string | null = null): ComponentFeature {
  return makeComponent(doc, {
    name: uniqueComponentName(doc, name),
    origin: { kind: 'group' },
    geometry: { kind: 'group' },
    parent,
    spec: {
      ref: 'group',
      version: 1,
      name,
      category: 'Assembly',
      manufacturer: '',
      mpn: '',
      verification: 'imported',
      fidelity: 'exact',
      dims: [],
      links: {},
      sources: [],
      license: { id: 'none', name: 'Your design', redistributable: true },
      parts: [],
      interfaces: {},
    },
  });
}

/** Feature ids referenced by a feature (direct dependencies). */
export function featureDependencies(f: Feature): string[] {
  const out = new Set<string>();
  const fromName = (n: string) => {
    const i = n.indexOf('/');
    if (i > 0) out.add(n.slice(0, i));
  };
  const fromPlane = (p: PlaneRef) => {
    if (p.kind === 'face') fromName(p.face.name);
    if (p.kind === 'plane') out.add(p.id);
  };
  switch (f.type) {
    case 'sketch':
      fromPlane(f.plane);
      for (const e of Object.values(f.data.entities)) {
        if (e.ref?.kind === 'edge') e.ref.edge.faces.forEach(fromName);
        if (e.ref?.kind === 'vertex') e.ref.vertex.edges.forEach((en) => en.split('|').forEach(fromName));
      }
      break;
    case 'extrude':
      f.profiles.forEach((p) => out.add(p.sketch));
      (f.faces ?? []).forEach((x) => fromName(x.name));
      break;
    case 'fillet':
    case 'chamfer':
      f.edges.forEach((e) => e.faces.forEach(fromName));
      break;
    case 'plane':
      fromPlane(f.ref);
      break;
    case 'revolve':
    case 'loft':
    case 'sweep':
      f.profiles.forEach((p) => out.add(p.sketch));
      if (f.type === 'revolve' && f.axis?.kind === 'sketchLine') out.add(f.axis.sketch);
      if (f.type === 'revolve' && f.axis?.kind === 'edge') f.axis.edge.faces.forEach(fromName);
      if (f.type === 'sweep' && f.path) out.add(f.path);
      break;
    case 'hole':
      if (f.sketch) out.add(f.sketch);
      break;
    case 'shell':
      f.faces.forEach((x) => fromName(x.name));
      break;
    case 'pressPull':
      if (f.face) fromName(f.face.name);
      break;
    case 'mirror':
      if (f.plane) fromPlane(f.plane);
      break;
    case 'pattern':
      if (f.axis.kind === 'sketchLine') out.add(f.axis.sketch);
      break;
    case 'move':
      if (f.axis?.kind === 'sketchLine') out.add(f.axis.sketch);
      if (f.axis?.kind === 'edge') f.axis.edge.faces.forEach(fromName);
      break;
    case 'joint':
      for (const sn of [f.moving, f.fixed]) {
        if (sn?.kind === 'face') fromName(sn.face.name);
        if (sn?.kind === 'edge') sn.edge.faces.forEach(fromName);
      }
      break;
    case 'combine':
    case 'component':
    case 'import':
      break;
  }
  out.delete(f.id);
  return [...out];
}
