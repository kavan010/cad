import type { Frame, V3 } from '../core/math';
import type { CadDocument, Feature, BooleanOp } from '../doc/types';
import type { EdgeCurveInfo } from '../sketch/project';
import type { EntityStatus } from '../sketch/solver';
import type { SketchData } from '../sketch/types';

// Messages between the UI thread and the geometry kernel worker.

export type SurfaceKind = 'plane' | 'cylinder' | 'cone' | 'sphere' | 'torus' | 'bspline' | 'other';

export interface FaceInfo {
  name: string;
  /** Range in the index buffer. */
  start: number;
  count: number;
  type: SurfaceKind;
  area: number;
  center: V3;
  /** Outward normal for planar faces. */
  normal?: V3;
  /** A point on the plane for planar faces. */
  origin?: V3;
  radius?: number;
  axis?: { o: V3; d: V3 };
}

export interface EdgeInfo {
  name: string;
  /** Range in edge points (pairs form segments). */
  start: number;
  count: number;
  length: number;
  mid: V3;
  curve: EdgeCurveInfo;
  faces: number[];
  verts: number[];
}

export interface VertexInfo {
  pos: V3;
  edges: string[];
}

export interface BodyMesh {
  positions: Float32Array;
  normals: Float32Array;
  indices: Uint32Array;
  faces: FaceInfo[];
  edgePositions: Float32Array;
  edges: EdgeInfo[];
  vertices: VertexInfo[];
}

export interface BodyResult {
  id: string;
  name: string;
  version: string;
  creator: string;
  /** null when the main thread already holds this version. */
  mesh: BodyMesh | null;
  volume: number;
  area: number;
  bbox: [V3, V3];
}

export interface SketchResult {
  id: string;
  frame: Frame;
  /** Solved sketch data; present only when it differs from the document. */
  solved: SketchData | null;
  ok: boolean;
  dof: number;
  failed: string[];
  status: Record<string, EntityStatus>;
  broken: string[];
}

export type FeatureState = 'ok' | 'warning' | 'error' | 'inactive' | 'suppressed';

export interface FeatureStatus {
  state: FeatureState;
  message?: string;
  ms?: number;
}

export interface ToolPreview {
  mesh: BodyMesh;
  op: BooleanOp;
}

export interface RegenRequest {
  doc: CadDocument;
  /** Evaluate only the first `upTo` features (after applying `preview`). */
  upTo?: number;
  /** Replace (or insert at index) a feature for live preview. */
  preview?: { feature: Feature; index: number; insert: boolean };
  /** Also return meshes of the preview feature's tool bodies. */
  toolPreview?: boolean;
}

export interface RegenResult {
  bodies: BodyResult[];
  sketches: Record<string, SketchResult>;
  planes: Record<string, Frame>;
  status: Record<string, FeatureStatus>;
  tools: ToolPreview[];
  ms: number;
}

export type ExportFormat = 'step' | 'stl' | 'brep' | '3mf';

export interface ExportRequest {
  doc: CadDocument;
  format: ExportFormat;
  bodies: string[] | null;
  binary?: boolean;
}

export interface MeasureItem {
  kind: 'face' | 'edge' | 'vertex' | 'body';
  body: string;
  index: number;
}

export interface MeasureRequest {
  doc: CadDocument;
  items: MeasureItem[];
}

export interface MeasureProp {
  label: string;
  value: number;
  kind: 'length' | 'area' | 'volume' | 'angle' | 'point';
  point?: V3;
}

export interface MeasureResult {
  props: MeasureProp[];
  /** Closest points for two-item measurements. */
  p1?: V3;
  p2?: V3;
}

export interface InterferenceRequest {
  doc: CadDocument;
  bodies: string[] | null;
}

export interface InterferenceResult {
  pairs: { a: string; b: string; volume: number; mesh: BodyMesh }[];
  checked: number;
}

export type WorkerRequest =
  | { id: number; type: 'regen'; req: RegenRequest }
  | { id: number; type: 'export'; req: ExportRequest }
  | { id: number; type: 'measure'; req: MeasureRequest }
  | { id: number; type: 'interference'; req: InterferenceRequest }
  | { id: number; type: 'reset' };

export type WorkerMessage =
  | { type: 'ready'; ms: number }
  | { type: 'fatal'; error: string }
  | { id: number; type: 'response'; ok: true; result: unknown }
  | { id: number; type: 'response'; ok: false; error: string };
