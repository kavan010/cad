import type { V2, V3 } from '../core/math';
import type { Placement } from '../core/xform';
import type { LengthUnit } from '../core/units';
import type { ComponentSpec } from '../library/types';
import type { EdgeRef, SketchData } from '../sketch/types';

// ---------------------------------------------------------------------------
// Parametric document model. The document is the single source of truth: an
// ordered feature history. All geometry is regenerated from it by the kernel.
// Everything here is plain JSON (persisted, diffed, used for undo snapshots).
// ---------------------------------------------------------------------------

export type OriginPlane = 'XY' | 'XZ' | 'YZ';

/** Persistent reference to a B-rep face (topological name + hint point). */
export interface FaceRef {
  name: string;
  pt: V3;
  n?: V3;
}

export type PlaneRef =
  | { kind: 'origin'; plane: OriginPlane }
  | { kind: 'face'; face: FaceRef }
  | { kind: 'plane'; id: string };

/** Persistent reference to a sketch region. */
export interface ProfileRef {
  sketch: string;
  curves: string[];
  holes: string[];
  pt: V2;
}

interface FeatureBase {
  id: string;
  name: string;
  suppressed?: boolean;
}

export interface SketchFeature extends FeatureBase {
  type: 'sketch';
  plane: PlaneRef;
  data: SketchData;
  visible: boolean;
}

export type BooleanOp = 'new' | 'join' | 'cut' | 'intersect';

export interface ExtrudeFeature extends FeatureBase {
  type: 'extrude';
  profiles: ProfileRef[];
  /** Planar body faces extruded directly along their outward normal (Fusion style). */
  faces?: FaceRef[];
  side: 'one' | 'symmetric' | 'two';
  extent: 'distance' | 'all';
  /** Signed distance along the sketch normal (side 'one'), total length for symmetric. */
  distance: number;
  /** Second side distance (side 'two'), measured opposite to the normal. */
  distance2: number;
  op: BooleanOp;
  /** Participant bodies; null = automatic (bodies touched by the tool). */
  targets: string[] | null;
}

export interface FilletFeature extends FeatureBase {
  type: 'fillet';
  edges: EdgeRef[];
  radius: number;
  tangentChain: boolean;
}

export interface ChamferFeature extends FeatureBase {
  type: 'chamfer';
  edges: EdgeRef[];
  mode: 'equal' | 'two';
  distance: number;
  distance2: number;
  flip: boolean;
  tangentChain: boolean;
}

export interface CombineFeature extends FeatureBase {
  type: 'combine';
  target: string | null;
  tools: string[];
  op: 'join' | 'cut' | 'intersect';
  keepTools: boolean;
}

export interface PlaneFeature extends FeatureBase {
  type: 'plane';
  ref: PlaneRef;
  offset: number;
  visible: boolean;
}

/** An axis for revolves and circular patterns. */
export type AxisRef =
  | { kind: 'world'; axis: 'X' | 'Y' | 'Z' }
  | { kind: 'sketchLine'; sketch: string; line: string }
  | { kind: 'edge'; edge: EdgeRef };

export interface RevolveFeature extends FeatureBase {
  type: 'revolve';
  profiles: ProfileRef[];
  axis: AxisRef | null;
  /** Radians; 2*PI = full revolution. Negative reverses the direction. */
  angle: number;
  op: BooleanOp;
  targets: string[] | null;
}

export interface HoleFeature extends FeatureBase {
  type: 'hole';
  /** Sketch whose points (and circle centres) locate the holes. */
  sketch: string | null;
  kind: 'simple' | 'counterbore' | 'countersink';
  diameter: number;
  extent: 'distance' | 'all';
  depth: number;
  /** Drill point angle in radians (0 = flat bottom). */
  tipAngle: number;
  cbDiameter: number;
  cbDepth: number;
  csDiameter: number;
  csAngle: number;
  /** Drill direction: into the material opposite to the sketch normal. */
  flip: boolean;
}

export interface ShellFeature extends FeatureBase {
  type: 'shell';
  /** Faces to remove (open faces). Empty = hollow closed body (needs `body`). */
  faces: FaceRef[];
  body: string | null;
  thickness: number;
  direction: 'inside' | 'outside';
}

export interface PressPullFeature extends FeatureBase {
  type: 'pressPull';
  face: FaceRef | null;
  /** Positive pulls the face outwards (adds material), negative pushes in. */
  distance: number;
}

export interface MirrorFeature extends FeatureBase {
  type: 'mirror';
  bodies: string[];
  plane: PlaneRef | null;
  join: boolean;
}

export interface PatternFeature extends FeatureBase {
  type: 'pattern';
  kind: 'rect' | 'circ';
  bodies: string[];
  /** Circular: rotation axis. Rectangular: first direction. */
  axis: AxisRef;
  count: number;
  /** Circular: total angle (rad). Rectangular: spacing (mm). */
  spacing: number;
  dir2: AxisRef | null;
  count2: number;
  spacing2: number;
  join: boolean;
}

export interface LoftFeature extends FeatureBase {
  type: 'loft';
  /** Ordered sections, one profile per sketch. */
  profiles: ProfileRef[];
  ruled: boolean;
  op: BooleanOp;
  targets: string[] | null;
}

export interface SweepFeature extends FeatureBase {
  type: 'sweep';
  profiles: ProfileRef[];
  /** Path: the connected non-construction curves of a sketch. */
  path: string | null;
  op: BooleanOp;
  targets: string[] | null;
}

/** Rigid transform of bodies (optionally copying them). */
export interface MoveFeature extends FeatureBase {
  type: 'move';
  bodies: string[];
  translate: V3;
  /** Rotation axis (null = no rotation). */
  axis: AxisRef | null;
  angle: number;
  copy: boolean;
}

/** Where a joint attaches: a planar/cylindrical face or a straight/circular edge. */
export type JointSnap = { kind: 'face'; face: FaceRef } | { kind: 'edge'; edge: EdgeRef };

/**
 * Positions the moving body so its snap meets the fixed body's snap (faces
 * against each other / axes aligned). Revolute joints turn by `angle`, slider
 * joints slide by `offset`; rigid joints use both as fixed offsets.
 */
export interface JointFeature extends FeatureBase {
  type: 'joint';
  kind: 'rigid' | 'revolute' | 'slider';
  moving: JointSnap | null;
  fixed: JointSnap | null;
  angle: number;
  offset: number;
  flip: boolean;
}

/** Geometry imported from a STEP file (kept in the document). */
export interface ImportFeature extends FeatureBase {
  type: 'import';
  fileName: string;
  format: 'step';
  data: string;
  /** Content hash: regeneration keys use it instead of the data. */
  hash: string;
}

/** Where a component came from (kept for attribution and "update from library"). */
export type ComponentOrigin =
  | { kind: 'library'; provider: string; family: string; variant?: Record<string, string | number> }
  | { kind: 'file'; fileName: string; format: string; url?: string; size?: number }
  | { kind: 'design'; docId: string; name: string; source: 'community' | 'local' }
  | { kind: 'clipboard'; fromDoc: string; fromName: string }
  | { kind: 'group' };

/** Assembly structure of an imported file (names, nesting, which solids belong where). */
export interface ComponentNode {
  name: string;
  /** Indices into the file's solids (in reading order) owned directly by this node. */
  solids: number[];
  children: ComponentNode[];
  /** Instance transform relative to the parent (row-major 3x4), informational. */
  xf?: number[];
  meta?: Record<string, string>;
}

/** Embedded design: a full feature history evaluated as one component. */
export interface EmbeddedDesign {
  name: string;
  units: LengthUnit;
  features: Feature[];
  bodies: Record<string, BodyOverride>;
}

export type ComponentGeometry =
  /** Generated from the spec's part recipes. */
  | { kind: 'recipe' }
  /** Exact geometry from a file. `data` is encoded (see exchange/codec). */
  | { kind: 'file'; format: 'step' | 'brep' | 'mesh' | 'iges'; data: string; hash: string; tree?: ComponentNode }
  | { kind: 'design'; design: EmbeddedDesign; hash: string }
  /** Empty assembly container. */
  | { kind: 'group' };

/**
 * A component instance: an assembly entity with identity, metadata,
 * placement and a parent in the assembly tree. Its bodies move together.
 */
export interface ComponentFeature extends FeatureBase {
  type: 'component';
  origin: ComponentOrigin;
  spec: ComponentSpec;
  geometry: ComponentGeometry;
  placement: Placement;
  /** Parent component (assembly) id, or null for the top level. */
  parent: string | null;
}

export type Feature =
  | ComponentFeature
  | MoveFeature
  | JointFeature
  | ImportFeature
  | SketchFeature
  | ExtrudeFeature
  | FilletFeature
  | ChamferFeature
  | CombineFeature
  | PlaneFeature
  | RevolveFeature
  | HoleFeature
  | ShellFeature
  | PressPullFeature
  | MirrorFeature
  | PatternFeature
  | LoftFeature
  | SweepFeature;
export type FeatureType = Feature['type'];

export interface BodyOverride {
  name?: string;
  color?: string;
  hidden?: boolean;
  /** Physical material id (see doc/materials). */
  material?: string;
}

export interface CadDocument {
  schema: 1;
  id: string;
  name: string;
  units: LengthUnit;
  features: Feature[];
  /** Number of active features from the start; null = all (marker at end). */
  marker: number | null;
  bodies: Record<string, BodyOverride>;
  originVisible: boolean;
  counters: Record<string, number>;
  created: number;
  modified: number;
}

export const FEATURE_LABELS: Record<FeatureType, string> = {
  sketch: 'Sketch',
  extrude: 'Extrude',
  fillet: 'Fillet',
  chamfer: 'Chamfer',
  combine: 'Combine',
  plane: 'Offset Plane',
  revolve: 'Revolve',
  hole: 'Hole',
  shell: 'Shell',
  pressPull: 'Press Pull',
  mirror: 'Mirror',
  pattern: 'Pattern',
  loft: 'Loft',
  sweep: 'Sweep',
  import: 'Import',
  move: 'Move',
  joint: 'Joint',
  component: 'Component',
};

export const activeCount = (doc: CadDocument) => (doc.marker === null ? doc.features.length : Math.min(doc.marker, doc.features.length));
