import type { V2, V3 } from '../core/math';

// ---------------------------------------------------------------------------
// Sketch data model (pure JSON). Geometry lives in sketch-plane coordinates
// (millimetres). Curves reference point entities by id; coincidence between
// curve endpoints is expressed with explicit 'coincident' constraints which
// the solver collapses into shared variables.
// ---------------------------------------------------------------------------

/** Topological reference to a B-rep edge (see kernel/naming). */
export interface EdgeRef {
  /** Sorted names of the faces adjacent to the edge. */
  faces: string[];
  /** Edge midpoint at the time of selection: disambiguates same-named edges. */
  mid: V3;
}

export interface VertexRef {
  /** Sorted names of the edges meeting at the vertex. */
  edges: string[];
  pos: V3;
}

export type ExtRef =
  | { kind: 'origin' }
  | { kind: 'axis'; axis: 'x' | 'y' }
  | { kind: 'edge'; edge: EdgeRef }
  | { kind: 'vertex'; vertex: VertexRef };

interface EntityBase {
  id: string;
  construction?: boolean;
  /** Reference (projected / origin) geometry: fixed, re-evaluated on regen. */
  ref?: ExtRef;
  /** True when the external reference could not be resolved on last regen. */
  refBroken?: boolean;
}

export interface SkPoint extends EntityBase {
  type: 'point';
  x: number;
  y: number;
  /** Curve that owns this point (endpoint / centre / fit point). */
  owner?: string;
  /** Never drawn or picked (e.g. axis direction helpers). */
  hidden?: boolean;
}

export interface SkLine extends EntityBase {
  type: 'line';
  p1: string;
  p2: string;
}

export interface SkCircle extends EntityBase {
  type: 'circle';
  c: string;
  r: number;
}

/** Arc runs counter-clockwise from p1 to p2 around centre c. */
export interface SkArc extends EntityBase {
  type: 'arc';
  c: string;
  p1: string;
  p2: string;
  r: number;
}

/** Fit-point (interpolating) cubic spline. */
export interface SkSpline extends EntityBase {
  type: 'spline';
  pts: string[];
}

export type SkCurve = SkLine | SkCircle | SkArc | SkSpline;
export type SkEntity = SkPoint | SkCurve;

export type GeoConstraintType =
  | 'coincident'
  | 'pointOnCurve'
  | 'horizontal'
  | 'vertical'
  | 'parallel'
  | 'perpendicular'
  | 'tangent'
  | 'equal'
  | 'concentric'
  | 'midpoint'
  | 'symmetric'
  | 'fix'
  | 'collinear';

export type DimensionType =
  | 'distance'
  | 'hdistance'
  | 'vdistance'
  | 'pointLine'
  | 'lineLine'
  | 'radius'
  | 'diameter'
  | 'angle'
  | 'offset';

export type ConstraintType = GeoConstraintType | DimensionType;

export const DIMENSION_TYPES: ReadonlySet<string> = new Set<DimensionType>([
  'distance',
  'hdistance',
  'vdistance',
  'pointLine',
  'lineLine',
  'radius',
  'diameter',
  'angle',
  'offset',
]);

export const isDimension = (c: { type: string }) => DIMENSION_TYPES.has(c.type);

export interface SkConstraint {
  id: string;
  type: ConstraintType;
  refs: string[];
  /** Dimension value: millimetres or radians. */
  value?: number;
  /** Original user expression for the value, when typed. */
  expr?: string;
  /** Dimensions only: false means driven (reference) dimension. */
  driving?: boolean;
  /** Dimension label offset in the dimension's local frame. */
  label?: V2;
  /** Branch hints captured at creation so solutions stay on the same side. */
  sign?: number;
  s1?: number;
  s2?: number;
  /** Per-pair orientation for 'offset' dimensions. */
  signs?: number[];
  /** Point-on-spline parameter (solver auxiliary variable). */
  t?: number;
  /** Spline end used for endpoint tangency (0 = start, 1 = end) per ref. */
  ends?: number[];
  /** Symmetric constraint between lines: pair p1<->p2 instead of p1<->p1. */
  swap?: boolean;
}

export interface SketchData {
  entities: Record<string, SkEntity>;
  constraints: Record<string, SkConstraint>;
  nextId: number;
}

export const ORIGIN_ID = 'o';
export const AXIS_X_ID = 'ax';
export const AXIS_Y_ID = 'ay';
const AXIS_X_END = 'axe';
const AXIS_Y_END = 'aye';

export const REFERENCE_IDS: ReadonlySet<string> = new Set([ORIGIN_ID, AXIS_X_ID, AXIS_Y_ID, AXIS_X_END, AXIS_Y_END]);

export function emptySketch(): SketchData {
  return {
    entities: {
      [ORIGIN_ID]: { id: ORIGIN_ID, type: 'point', x: 0, y: 0, ref: { kind: 'origin' } },
      [AXIS_X_END]: { id: AXIS_X_END, type: 'point', x: 1, y: 0, hidden: true, owner: AXIS_X_ID, ref: { kind: 'axis', axis: 'x' } },
      [AXIS_Y_END]: { id: AXIS_Y_END, type: 'point', x: 0, y: 1, hidden: true, owner: AXIS_Y_ID, ref: { kind: 'axis', axis: 'y' } },
      [AXIS_X_ID]: { id: AXIS_X_ID, type: 'line', p1: ORIGIN_ID, p2: AXIS_X_END, construction: true, ref: { kind: 'axis', axis: 'x' } },
      [AXIS_Y_ID]: { id: AXIS_Y_ID, type: 'line', p1: ORIGIN_ID, p2: AXIS_Y_END, construction: true, ref: { kind: 'axis', axis: 'y' } },
    },
    constraints: {},
    nextId: 1,
  };
}

export const isCurve = (e: SkEntity | undefined): e is SkCurve => !!e && e.type !== 'point';
export const isPoint = (e: SkEntity | undefined): e is SkPoint => !!e && e.type === 'point';

/** Point ids owned by a curve (endpoints, centre, fit points). */
export function curvePointIds(e: SkCurve): string[] {
  switch (e.type) {
    case 'line':
      return [e.p1, e.p2];
    case 'circle':
      return [e.c];
    case 'arc':
      return [e.c, e.p1, e.p2];
    case 'spline':
      return [...e.pts];
  }
}

/** Endpoints of an open curve (for coincidence/trim logic). */
export function curveEndpointIds(e: SkCurve): string[] {
  switch (e.type) {
    case 'line':
      return [e.p1, e.p2];
    case 'arc':
      return [e.p1, e.p2];
    case 'spline':
      return e.pts.length ? [e.pts[0], e.pts[e.pts.length - 1]] : [];
    case 'circle':
      return [];
  }
}

/** True when the entity is reference geometry (origin/axes/projections). */
export function isReference(sk: SketchData, id: string): boolean {
  const e = sk.entities[id];
  if (!e) return false;
  if (e.ref) return true;
  if (e.type === 'point' && e.owner) {
    const o = sk.entities[e.owner];
    return !!o?.ref;
  }
  return false;
}
