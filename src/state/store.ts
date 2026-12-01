import { createStore } from 'zustand/vanilla';
import { useStore } from 'zustand';
import type { Frame, V2, V3 } from '../core/math';
import type { CadDocument, Feature, PlaneRef } from '../doc/types';
import type { BodyMesh, ComponentResult, FeatureStatus, InterferenceResult, MeasureResult, SketchResult, ToolPreview } from '../kernel/protocol';
import type { ComponentGeometry, ComponentOrigin } from '../doc/types';
import type { ComponentSpec } from '../library/types';
import type { SolveResult } from '../sketch/solver';
import type { SketchData } from '../sketch/types';

// ---------------------------------------------------------------------------
// Application state (single zustand store shared by UI, viewport and tools).
// ---------------------------------------------------------------------------

export type SelItem =
  | { kind: 'face'; body: string; index: number; name: string; point: V3 }
  | { kind: 'edge'; body: string; index: number; name: string; point: V3 }
  | { kind: 'vertex'; body: string; index: number; point: V3 }
  | { kind: 'body'; body: string }
  | { kind: 'profile'; sketch: string; region: number; point: V2 }
  | { kind: 'sketch'; sketch: string; entity?: string }
  | { kind: 'plane'; plane: string }
  | { kind: 'feature'; id: string };

export type SelKind = SelItem['kind'];

export function selKey(s: SelItem): string {
  switch (s.kind) {
    case 'face':
    case 'edge':
    case 'vertex':
      return `${s.kind}:${s.body}:${s.index}`;
    case 'body':
      return `body:${s.body}`;
    case 'profile':
      return `profile:${s.sketch}:${s.region}`;
    case 'sketch':
      return `sketch:${s.sketch}${s.entity ? ':' + s.entity : ''}`;
    case 'plane':
      return `plane:${s.plane}`;
    case 'feature':
      return `feature:${s.id}`;
  }
}

export interface BodyView {
  id: string;
  name: string;
  version: string;
  creator: string;
  mesh: BodyMesh;
  volume: number;
  area: number;
  bbox: [V3, V3];
  hidden: boolean;
  color: string | null;
  material: string | null;
  /** Owning component instance, if any. */
  comp: string | null;
  /** Defaults from the kernel (component recipe colours / materials). */
  kernelColor: string | null;
  kernelMaterial: string | null;
}

export interface RegenView {
  bodies: BodyView[];
  sketches: Record<string, SketchResult>;
  planes: Record<string, Frame>;
  status: Record<string, FeatureStatus>;
  tools: ToolPreview[];
  components: ComponentResult[];
  ms: number;
  forDoc: CadDocument;
}

/** What a placement session inserts (or, with `feature`, repositions). */
export interface InsertRequest {
  spec: ComponentSpec;
  geometry: ComponentGeometry;
  origin: ComponentOrigin;
  parent: string | null;
  /** Library entry key (recent list). */
  key?: string;
  /** Reposition this existing component instead of inserting. */
  feature?: string;
}

export interface PlacingState {
  req: InsertRequest;
  label: string;
  /** Preview meshes in the component's local frame (null while loading). */
  parts: { mesh: BodyMesh; color: string | null }[] | null;
  bbox: [V3, V3] | null;
  base: number;
  spin: number;
  /** Fine rotation about the surface normal (radians). */
  angle: number;
  /** Keep placing copies after each click. */
  multi: boolean;
  /** Current candidate transform (row-major 3x4) or null when off-surface. */
  xf: number[] | null;
  /** Surface the ghost sits on. */
  onFace: boolean;
  count: number;
  error?: string;
}

export type SketchToolId =
  | 'select'
  | 'line'
  | 'rect'
  | 'centerRect'
  | 'circle'
  | 'circle3'
  | 'arc'
  | 'arc3'
  | 'polygon'
  | 'slot'
  | 'spline'
  | 'point'
  | 'dimension'
  | 'trim'
  | 'extend'
  | 'offset'
  | 'mirror'
  | 'pattern'
  | 'rpattern'
  | 'fillet'
  | 'chamfer'
  | 'project'
  | `constraint:${string}`;

export interface SketchSession {
  id: string;
  tool: SketchToolId;
  selection: string[];
  hover: string | null;
  analysis: SolveResult | null;
  /** Transient sketch state while dragging (not yet committed). */
  live: SketchData | null;
}

export interface FeatureSession {
  mode: 'create' | 'edit';
  draft: Feature;
  index: number;
  input: string | null;
}

export type Mode = { kind: 'model' } | { kind: 'sketch' } | { kind: 'feature' } | { kind: 'pickPlane' } | { kind: 'measure' } | { kind: 'place' };

export interface InterferenceState {
  pairs: InterferenceResult['pairs'];
  checked: number;
  busy?: boolean;
  error?: string;
}

export interface SectionState {
  plane: PlaneRef;
  offset: number;
  flip: boolean;
}

export interface MeasureSession {
  items: SelItem[];
  result: MeasureResult | null;
  error?: string;
  busy?: boolean;
}

export interface Toast {
  id: number;
  kind: 'info' | 'warn' | 'error' | 'success';
  text: string;
}

export interface ContextMenuItem {
  id?: string;
  label: string;
  shortcut?: string;
  icon?: string;
  danger?: boolean;
  disabled?: boolean;
  separator?: boolean;
  run?: () => void;
}

export interface ContextMenuState {
  x: number;
  y: number;
  items: ContextMenuItem[];
}

export interface Prefs {
  theme: 'dark' | 'light';
  autoConstrain: boolean;
  snapGrid: boolean;
  showConstraints: boolean;
  showDimensions: boolean;
  showProfiles: boolean;
  lookAtSketch: boolean;
  navigation: 'default' | 'fusion' | 'solidworks';
  projection: 'perspective' | 'orthographic';
  showGrid: boolean;
  showEdges: boolean;
}

export interface HistEntry {
  doc: CadDocument;
  label: string;
  mergeKey?: string;
  at: number;
}

export interface AppState {
  doc: CadDocument | null;
  past: HistEntry[];
  future: HistEntry[];
  saveState: 'saved' | 'saving' | 'dirty' | 'error';
  /** Public gallery sync: 'synced' | 'syncing' | 'offline' (stored only in this browser). */
  cloudState: 'synced' | 'syncing' | 'offline';
  kernelState: 'loading' | 'ready' | 'error';
  kernelMessage: string;
  regen: RegenView | null;
  regenBusy: boolean;
  mode: Mode;
  sketch: SketchSession | null;
  feature: FeatureSession | null;
  measure: MeasureSession | null;
  /** Purpose of plane picking (create sketch / offset plane). */
  planePick: 'sketch' | 'section' | null;
  interference: InterferenceState | null;
  section: SectionState | null;
  selection: SelItem[];
  hover: SelItem | null;
  prefs: Prefs;
  toasts: Toast[];
  paletteOpen: boolean;
  contextMenu: ContextMenuState | null;
  renaming: string | null;
  showHome: boolean;
  hint: string;
  /** Last body/feature summary for the status bar. */
  cursorInfo: string;
  /** Screen anchor of the current selection (contextual toolbar). */
  selAnchor: { x: number; y: number } | null;
  /** Sketch most recently finished (Extrude picks its profile automatically). */
  lastSketch: string | null;
  /** Floating input bound to the feature being edited. */
  featureHud: { x: number; y: number; key: string; label: string; kind: 'length' | 'angle' } | null;
  /** Component placement session. */
  placing: PlacingState | null;
  /** Component library panel. */
  libraryOpen: boolean;
  /** Query handed to the library panel (from the command palette). */
  libraryQuery: string;
  /** Show component interfaces (holes, connectors…) in the viewport. */
  showInterfaces: boolean;
  /** Small modal dialogs. */
  dialog: 'url' | 'bom' | 'submit' | null;
  /** Component shown with the move / rotate gizmo. */
  transforming: string | null;
  /** Pending AI change set shown in the viewport (added / changed bodies, ghosts of removed ones). */
  aiDiff: { added: string[]; changed: string[]; removed: BodyMesh[] } | null;
}

const PREFS_KEY = 'cadgod.prefs';

export const DEFAULT_PREFS: Prefs = {
  theme: 'dark',
  autoConstrain: true,
  snapGrid: false,
  showConstraints: true,
  showDimensions: true,
  showProfiles: true,
  lookAtSketch: true,
  navigation: 'default',
  projection: 'perspective',
  showGrid: true,
  showEdges: true,
};

function loadPrefs(): Prefs {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(PREFS_KEY) : null;
    if (raw) return { ...DEFAULT_PREFS, ...JSON.parse(raw) };
  } catch {
    /* ignore */
  }
  return { ...DEFAULT_PREFS };
}

export const store = createStore<AppState>()(() => ({
  doc: null,
  past: [],
  future: [],
  saveState: 'saved',
  cloudState: 'synced',
  kernelState: 'loading',
  kernelMessage: 'Loading geometry kernel…',
  regen: null,
  regenBusy: false,
  mode: { kind: 'model' },
  sketch: null,
  feature: null,
  measure: null,
  planePick: null,
  interference: null,
  section: null,
  selection: [],
  hover: null,
  prefs: loadPrefs(),
  toasts: [],
  paletteOpen: false,
  contextMenu: null,
  renaming: null,
  showHome: true,
  hint: '',
  cursorInfo: '',
  selAnchor: null,
  featureHud: null,
  lastSketch: null,
  placing: null,
  libraryOpen: false,
  libraryQuery: '',
  showInterfaces: true,
  dialog: null,
  transforming: null,
  aiDiff: null,
}));

export const getState = store.getState;
export const setState = store.setState;
export function useApp<T>(sel: (s: AppState) => T): T {
  return useStore(store, sel);
}

export function setPrefs(p: Partial<Prefs>) {
  const prefs = { ...getState().prefs, ...p };
  setState({ prefs });
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {
    /* ignore */
  }
}

let toastId = 1;
export function toast(text: string, kind: Toast['kind'] = 'info', ms = 3200) {
  const id = toastId++;
  setState((s) => ({ toasts: [...s.toasts.slice(-3), { id, kind, text }] }));
  setTimeout(() => setState((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })), ms);
}

export function setHint(hint: string) {
  if (getState().hint !== hint) setState({ hint });
}

export function featureById(id: string): Feature | undefined {
  return getState().doc?.features.find((f) => f.id === id);
}

export function bodyView(id: string): BodyView | undefined {
  return getState().regen?.bodies.find((b) => b.id === id);
}
