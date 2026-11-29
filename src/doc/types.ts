import type { V2, V3 } from '../core/math';
import type { LengthUnit } from '../core/units';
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

export type Feature = SketchFeature | ExtrudeFeature | FilletFeature | ChamferFeature | CombineFeature | PlaneFeature;
export type FeatureType = Feature['type'];

export interface BodyOverride {
  name?: string;
  color?: string;
  hidden?: boolean;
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
};

export const activeCount = (doc: CadDocument) => (doc.marker === null ? doc.features.length : Math.min(doc.marker, doc.features.length));
