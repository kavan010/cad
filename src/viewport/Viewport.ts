import {
  BufferGeometry,
  Float32BufferAttribute,
  LineBasicMaterial,
  LineSegments,
  PerspectiveCamera,
  Plane,
  WebGLRenderTarget,
  AmbientLight,
  Box3,
  CanvasTexture,
  DirectionalLight,
  NeutralToneMapping,
  Raycaster,
  Scene,
  Sphere,
  SRGBColorSpace,
  Vector3,
  WebGLRenderer,
} from 'three';
import { studioEnvironment } from './environment';
import { frameToWorld, ORIGIN_FRAMES, worldToFrame, type Frame, type V2, type V3 } from '../core/math';
import { evaluate, formatAngle, formatLength } from '../core/units';
import type { AxisRef, ExtrudeFeature, FaceRef } from '../doc/types';
import type { EdgeRef } from '../sketch/types';
import { matchProfile } from '../sketch/regions';
import { isDimension } from '../sketch/types';
import { consumeFitRequest, onRegen, setThumbnailProvider } from '../state/doc';
import { editFeature, featurePick, featureWants, pickPlaneFor, updateDraft } from '../state/feature';
import { measurePick } from '../state/measure';
import { clearSelection, select, setHover } from '../state/model';
import { arrangementOf } from '../state/regions';
import {
  sketchCommit,
  sketchData,
  sketchFrame,
  setDimensionValue,
  setSketchHover,
  setSketchSelection,
  setSketchTool,
  toggleSketchSelection,
} from '../state/sketch';
import { getState, selKey, setHint, setState, store, toast, type AppState, type SelItem } from '../state/store';
import { createSketchTool } from '../tools/sketch/select';
import { DimensionTool, SelectTool } from '../tools/sketch/select';
import type { SketchTool, SkPtr, ToolHost } from '../tools/sketch/base';
import { dimensionGeometry, labelOffsetFor } from '../sketch/dimgeom';
import { BodyLayer, THEMES, type Highlight } from './bodies';
import { SectionLayer } from './section';
import { CameraController, quatFromDirection, quatFromDirUp, viewQuat, type ViewName } from './camera';
import { Grid } from './grid';
import { ArrowManipulators, type ArrowSpec } from './manipulator';
import { SketchOverlay } from './overlay';
import { GpuPicker, type PickTarget } from './picking';
import { PlaneLayer, type PlaneDisplay } from './planes';
import { dimText, overlayItems } from './sketchItems';
import { SketchLayer, type PassiveSketchInput } from './sketchView';
import { ViewCube } from './viewcube';
import { GhostLayer, InterfaceLayer } from './componentLayers';
import { seatTransform, snapPoint } from '../library/placement';
import { cancelPlacement, commitPlacement, componentBodyIds, componentCenter, componentInstances, componentOfBody, endTransform, startTransform, transformComponent, updatePlacing } from '../state/components';
import { GIZMO_AXIS, TransformGizmo, type GizmoHandle } from './transformGizmo';
import { mRot, mTrans, type M34 } from '../core/xform';
import { Matrix4 } from 'three';

type ContextHandler = (x: number, y: number, target: SelItem | null) => void;

interface PressState {
  x: number;
  y: number;
  button: number;
  shift: boolean;
  ctrl: boolean;
  alt: boolean;
  moved: boolean;
  nav: 'orbit' | 'pan' | null;
  navArmed: 'orbit' | 'pan' | null;
  pivot: Vector3 | null;
  manip: string | null;
  manipStart: number;
}

function toV3(v: V3) {
  return new Vector3(v[0], v[1], v[2]);
}

export class Viewport {
  readonly container: HTMLDivElement;
  readonly canvas: HTMLCanvasElement;
  private renderer: WebGLRenderer;
  private scene = new Scene();
  readonly cam = new CameraController();
  private grid = new Grid();
  private picker = new GpuPicker();
  private bodies: BodyLayer;
  private sketches: SketchLayer;
  private planes: PlaneLayer;
  private manip = new ArrowManipulators();
  private ghost = new GhostLayer();
  private gizmo = new TransformGizmo();
  private gizmoHud: HTMLDivElement;
  private gizmoTarget: string | null = null;
  private gizmoDrag: {
    handle: GizmoHandle;
    fid: string;
    ids: string[];
    center: Vector3;
    start: number | Vector3;
    lastAngle: number;
    turns: number;
    delta: M34;
  } | null = null;
  private ifaces = new InterfaceLayer();
  private overlay: SketchOverlay;
  private viewCube: ViewCube;
  private headlight = new DirectionalLight(0xffffff, 1.7);
  private fill = new DirectionalLight(0xdfe8ff, 0.35);
  private raf = 0;
  private dirty = true;
  private flags = { bodies: true, passive: true, edit: true, highlights: true, planes: true, overlay: true, tools: true, theme: true, section: false };
  private press: PressState | null = null;
  private pendingHover: { x: number; y: number } | null = null;
  private lastMouse: { x: number; y: number } | null = null;
  private tool: SketchTool | null = null;
  private toolId: string | null = null;
  private sketchId: string | null = null;
  private frameRef: Frame | null = null;
  private gridMinor = 1;
  private unsub: () => void;
  private resizeObs: ResizeObserver;
  private boxEl: HTMLDivElement;
  private dimDrag: { id: string } | null = null;
  private pendingEdit: string | null = null;
  private ray = new Raycaster();
  private disposed = false;
  onContext: ContextHandler = () => {};

  constructor(host: HTMLDivElement) {
    this.container = host;
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'vp-canvas';
    host.appendChild(this.canvas);
    this.renderer = new WebGLRenderer({ canvas: this.canvas, antialias: true, alpha: false, stencil: true, preserveDrawingBuffer: false, powerPreference: 'high-performance' });
    this.renderer.localClippingEnabled = true;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.outputColorSpace = SRGBColorSpace;
    this.renderer.toneMapping = NeutralToneMapping;
    this.renderer.toneMappingExposure = 1.0;
    // image-based studio lighting (built per theme in applyTheme)
    this.scene.environmentIntensity = 1.0;
    this.scene.add(new AmbientLight(0xffffff, 0.05));
    this.scene.add(this.headlight, this.headlight.target, this.fill, this.fill.target);
    this.bodies = new BodyLayer(this.picker);
    this.sketches = new SketchLayer(this.picker);
    this.planes = new PlaneLayer(this.picker);
    this.scene.add(this.grid.mesh, this.bodies.group, this.bodies.overlay, this.sketches.group, this.planes.group, this.manip.group, this.section.group, this.ghost.group, this.ifaces.group, this.gizmo.group);
    this.picker.scene.add(this.bodies.pickGroup, this.sketches.pickGroup, this.planes.pickGroup);
    this.overlay = new SketchOverlay(host, {
      hover: (id) => {
        if (id && id.startsWith('__')) return;
        setSketchHover(id);
      },
      click: (id, add) => toggleSketchSelection(id, add),
      editDim: (id) => this.editDimension(id),
      dragDimStart: (id) => {
        if (!id.startsWith('__')) this.dimDrag = { id };
      },
      hudCommit: (v, finish) => this.hudCommit(v, finish),
      hudCancel: () => {
        this.overlay.resetHudInputs();
        this.canvas.focus();
      },
    });
    this.boxEl = document.createElement('div');
    this.boxEl.className = 'box-select';
    host.appendChild(this.boxEl);
    this.gizmoHud = document.createElement('div');
    this.gizmoHud.className = 'gizmo-hud';
    host.appendChild(this.gizmoHud);
    this.viewCube = new ViewCube(host, (dir) => {
      // a cube face (not an edge or corner) gives a flat, straight-on view
      const axes = [dir.x, dir.y, dir.z].filter((v) => Math.abs(v) > 1e-6).length;
      this.cam.setFlat(axes === 1 || !!this.sketchId);
      this.cam.animateTo({ quat: quatFromDirection(dir) });
      this.cam.fit(this.sceneBox(), { quat: quatFromDirection(dir) });
    });
    this.cam.onChange = () => this.requestRender();
    this.bindEvents();
    this.resizeObs = new ResizeObserver(() => this.resize());
    this.resizeObs.observe(host);
    this.resize();
    this.unsub = store.subscribe((s, p) => this.onState(s, p));
    onRegen(() => {
      if (consumeFitRequest()) this.fitAll(false);
    });
    setThumbnailProvider(() => this.snapshot());
    this.onState(getState(), { ...getState(), regen: null, doc: null } as AppState);
    this.loop();
  }

  dispose() {
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    this.unsub();
    this.resizeObs.disconnect();
    this.viewCube.dispose();
    this.renderer.dispose();
    this.picker.dispose();
    this.canvas.remove();
    this.overlay.root.remove();
    this.boxEl.remove();
  }

  // ---------- state wiring ----------

  private onState(s: AppState, p: AppState) {
    if (s.prefs.theme !== p.prefs.theme) this.flags.theme = true;
    if (s.prefs.showEdges !== p.prefs.showEdges) this.bodies.setShowEdges(s.prefs.showEdges);
    if (s.prefs.projection !== p.prefs.projection) this.cam.setProjection(s.prefs.projection === 'orthographic');
    if (s.regen?.bodies !== p.regen?.bodies) {
      this.flags.bodies = true;
      this.updateSceneRadius();
    }
    if (s.regen?.tools !== p.regen?.tools) this.flags.tools = true;
    if (s.doc !== p.doc || s.regen?.sketches !== p.regen?.sketches || s.feature !== p.feature || s.mode !== p.mode || s.prefs !== p.prefs || s.hover !== p.hover || s.selection !== p.selection) {
      this.flags.passive = true;
      this.flags.planes = true;
    }
    if (s.selection !== p.selection || s.hover !== p.hover || s.feature !== p.feature || s.regen !== p.regen || s.measure !== p.measure || s.aiDiff !== p.aiDiff) this.flags.highlights = true;
    if (s.measure !== p.measure) this.syncMeasure();
    if (s.interference !== p.interference || s.aiDiff !== p.aiDiff || s.feature !== p.feature) this.flags.tools = true;
    if (s.section !== p.section || (s.section && (s.regen !== p.regen || s.prefs.theme !== p.prefs.theme))) this.flags.section = true;
    if (s.sketch !== p.sketch || s.doc !== p.doc || s.prefs !== p.prefs || s.regen?.sketches !== p.regen?.sketches) {
      this.flags.edit = true;
      this.flags.overlay = true;
    }
    // sketch session changes
    const sid = s.sketch?.id ?? null;
    if (sid !== this.sketchId) this.enterSketchMode(sid);
    const tid = s.sketch?.tool ?? null;
    if (tid !== this.toolId) {
      this.toolId = tid;
      this.tool = s.sketch && tid ? createSketchTool(s.sketch.tool, this.toolHost()) : null;
      // a tool picked from the keyboard immediately knows where the cursor is
      const m = this.lastMouse;
      if (this.tool && m) {
        const p = this.skPtr(m.x, m.y, new MouseEvent('pointermove'));
        if (p) this.tool.move(p);
      }
      this.flags.edit = true;
      this.updateHint();
    }
    if (s.placing !== p.placing) {
      if (!s.placing) this.ghost.clear();
      else {
        this.ghost.setParts(s.placing.parts);
        this.ghost.setTransform(s.placing.xf);
        if (!p.placing || s.placing.parts !== p.placing.parts || s.placing.base !== p.placing.base || s.placing.spin !== p.placing.spin || s.placing.angle !== p.placing.angle) {
          const m = this.lastMouse;
          if (m && (!p.placing || s.placing.parts !== p.placing.parts || s.placing.base !== p.placing.base || s.placing.spin !== p.placing.spin || s.placing.angle !== p.placing.angle)) queueMicrotask(() => this.placeAt(m.x, m.y));
        }
      }
      this.canvas.style.cursor = s.placing ? 'copy' : 'default';
    }
    if (s.selection !== p.selection || s.regen !== p.regen || s.showInterfaces !== p.showInterfaces || s.feature !== p.feature || s.mode !== p.mode) this.syncInterfaces();
    if (s.transforming !== p.transforming || s.regen !== p.regen || s.selection !== p.selection || s.mode !== p.mode || s.feature !== p.feature) this.syncGizmo(s);
    if (s.feature !== p.feature) {
      this.syncManipulators();
      const t = s.feature?.draft.type;
      if (s.feature && !p.feature && (t === 'extrude' || t === 'revolve' || t === 'loft' || t === 'sweep')) this.ensureOblique();
    }
    this.requestRender();
  }

  private enterSketchMode(id: string | null) {
    this.sketchId = id;
    this.overlay.clear();
    // sketches are drawn on a flat, orthographic view (like Fusion)
    this.cam.setFlat(!!id, !!id);
    if (!id) {
      this.frameRef = null;
      this.grid.setFrame(null);
      this.requestRender();
      return;
    }
    const f = sketchFrame(id);
    this.frameRef = f;
    this.grid.setFrame(f);
    if (f && getState().prefs.lookAtSketch) this.lookAt(f);
  }

  /** Camera looks straight at a sketch plane. */
  lookAt(f: Frame) {
    const q = quatFromDirUp(toV3(f.n), toV3(f.y));
    // keep the projection of the current target on the plane
    const t = this.cam.target.clone();
    const o = toV3(f.o),
      n = toV3(f.n);
    t.addScaledVector(n, -t.clone().sub(o).dot(n));
    const data = sketchData();
    let target = t;
    let distance = this.cam.distance;
    if (data) {
      const pts = Object.values(data.entities).filter((e) => e.type === 'point' && !e.hidden && e.id !== 'o') as { x: number; y: number }[];
      if (pts.length > 1) {
        const box = new Box3();
        for (const p of pts) box.expandByPoint(toV3(frameToWorld(f, [p.x, p.y])));
        const c = box.getCenter(new Vector3());
        target = c;
        distance = Math.max(this.cam.fitDistance(box.getBoundingSphere(new Sphere())) * 1.4, 20);
      }
    }
    this.cam.animateTo({ quat: q, target, distance }, 380);
  }

  private toolHost(): ToolHost {
    return {
      data: () => sketchData()!,
      commit: (label, recipe, opts) => sketchCommit(label, recipe, opts),
      gridStep: () => (getState().prefs.snapGrid ? this.gridMinor : null),
      autoConstrain: () => getState().prefs.autoConstrain,
      units: () => getState().doc?.units ?? 'mm',
      frame: () => this.frameRef ?? ORIGIN_FRAMES.XY,
      selection: () => getState().sketch?.selection ?? [],
      setSelection: (ids) => setSketchSelection(ids),
      done: () => setSketchTool('select'),
      redraw: () => {
        this.flags.edit = true;
        this.requestRender();
      },
      toast: (t, k) => toast(t, k ?? 'info'),
      hint: (t) => setHint(t),
      toScreen: (p) => {
        const s = this.cam.project(toV3(frameToWorld(this.frameRef ?? ORIGIN_FRAMES.XY, p)));
        return [s.x, s.y];
      },
      pick3d: (scr) => this.pickAt(scr[0], scr[1], (t) => t.kind === 'edge' || t.kind === 'face' || t.kind === 'vertex'),
      editDimension: (id) => {
        this.pendingEdit = id;
        this.requestRender();
      },
    };
  }

  // ---------- rendering ----------

  requestRender() {
    this.dirty = true;
  }

  private loop = () => {
    if (this.disposed) return;
    this.raf = requestAnimationFrame(this.loop);
    const anim = this.cam.tick();
    if (this.pendingHover) {
      const h = this.pendingHover;
      this.pendingHover = null;
      this.hoverAt(h.x, h.y);
    }
    if (anim || this.dirty || Object.values(this.flags).some(Boolean)) {
      this.dirty = false;
      this.syncAll();
      this.render();
    }
  };

  private updateSceneRadius() {
    const b = this.sceneBox();
    this.cam.sceneRadius = b ? Math.max(b.getBoundingSphere(new Sphere()).radius, 10) : 100;
  }

  sceneBox(): Box3 | null {
    const s = getState();
    const box = new Box3();
    for (const b of s.regen?.bodies ?? []) {
      if (b.hidden) continue;
      box.expandByPoint(toV3(b.bbox[0]));
      box.expandByPoint(toV3(b.bbox[1]));
    }
    for (const f of s.doc?.features ?? []) {
      if (f.type !== 'sketch' || !f.visible) continue;
      const fr = s.regen?.sketches[f.id]?.frame;
      if (!fr) continue;
      for (const e of Object.values(f.data.entities)) if (e.type === 'point' && !e.hidden && !e.ref) box.expandByPoint(toV3(frameToWorld(fr, [e.x, e.y])));
    }
    return box.isEmpty() ? null : box;
  }

  private applyTheme() {
    const dark = getState().prefs.theme === 'dark';
    const c = document.createElement('canvas');
    c.width = 2;
    c.height = 256;
    const g = c.getContext('2d')!;
    const grad = g.createLinearGradient(0, 0, 0, 256);
    if (dark) {
      grad.addColorStop(0, '#3a3f46');
      grad.addColorStop(0.6, '#262a2f');
      grad.addColorStop(1, '#1a1c20');
    } else {
      grad.addColorStop(0, '#fcfcfd');
      grad.addColorStop(0.55, '#eef0f3');
      grad.addColorStop(1, '#d3d8de');
    }
    g.fillStyle = grad;
    g.fillRect(0, 0, 2, 256);
    const tex = new CanvasTexture(c);
    tex.colorSpace = SRGBColorSpace;
    (this.scene.background as CanvasTexture | null)?.dispose?.();
    this.scene.background = tex;
    this.grid.setTheme(dark);
    this.bodies.setTheme(THEMES[dark ? 'dark' : 'light']);
    this.sketches.setTheme(dark);
    this.viewCube.setTheme(dark);
    this.headlight.intensity = dark ? 1.35 : 1.25;
    const old = this.scene.environment;
    this.scene.environment = studioEnvironment(this.renderer, dark);
    old?.dispose();
  }

  private syncAll() {
    const s = getState();
    const f = this.flags;
    if (f.theme) {
      this.applyTheme();
      f.theme = false;
      f.bodies = f.passive = f.edit = f.highlights = f.planes = true;
    }
    if (f.bodies || f.passive || f.planes) {
      this.picker.registry.reset();
      if (f.bodies) this.bodies.sync(s.regen?.bodies ?? []);
      this.bodies.registerPicks();
      this.sketches.syncPassive(this.passiveInputs());
      this.planes.sync(this.planeInputs(), { visible: !!s.doc?.originVisible && s.mode.kind !== 'sketch', length: Math.min(200, Math.max(20, this.cam.sceneRadius * 0.5)) }, Math.min(400, Math.max(30, this.cam.sceneRadius * 0.9)));
      f.bodies = f.passive = f.planes = false;
      f.highlights = true;
    }
    if (f.tools) {
      const inter = s.interference?.pairs.map((p) => ({ mesh: p.mesh, op: 'cut' as const })) ?? [];
      // ghosts of bodies the pending AI change set removed
      const ghosts = s.aiDiff && s.mode.kind === 'model' ? s.aiDiff.removed.map((mesh) => ({ mesh, op: 'cut' as const })) : [];
      this.bodies.setToolPreviews(s.feature ? (s.regen?.tools ?? []) : [...inter, ...ghosts]);
      f.tools = false;
    }
    if (f.section) {
      this.syncSection();
      f.section = false;
    }
    if (f.highlights) {
      this.bodies.setHighlights(this.highlights());
      f.highlights = false;
    }
    if (f.edit) {
      this.syncEdit();
      f.edit = false;
      f.overlay = true;
    }
    if (f.overlay) {
      this.syncOverlay();
      f.overlay = false;
    }
    if (this.pendingEdit) {
      const id = this.pendingEdit;
      this.pendingEdit = null;
      requestAnimationFrame(() => this.editDimension(id));
    }
  }

  private passiveInputs(): PassiveSketchInput[] {
    const s = getState();
    if (!s.doc || !s.regen) return [];
    const out: PassiveSketchInput[] = [];
    const draft = s.feature?.draft;
    const draftSketches = new Set<string>();
    const draftProfiles = draft && 'profiles' in draft ? draft.profiles : [];
    draftProfiles.forEach((p) => draftSketches.add(p.sketch));
    const axisOf = (a: AxisRef | null | undefined) => (a?.kind === 'sketchLine' ? a : null);
    const axisLines = [axisOf(draft?.type === 'revolve' ? draft.axis : null), axisOf(draft?.type === 'pattern' ? draft.axis : null), axisOf(draft?.type === 'pattern' ? draft.dir2 : null)].filter(Boolean) as { sketch: string; line: string }[];
    axisLines.forEach((a) => draftSketches.add(a.sketch));
    const chosenSketch = draft?.type === 'hole' ? draft.sketch : draft?.type === 'sweep' ? draft.path : null;
    if (chosenSketch) draftSketches.add(chosenSketch);
    const wants = s.feature ? featureWants(s.feature) : null;
    const featurePicks = !!wants && (wants.has('profile') || wants.has('sketch') || wants.has('line'));
    const linePick = !!wants?.has('line');
    for (const f of s.doc.features) {
      if (f.type !== 'sketch') continue;
      if (s.sketch?.id === f.id) continue;
      const st = s.regen.status[f.id];
      if (!st || st.state === 'inactive' || st.state === 'suppressed') continue;
      if (!f.visible && !draftSketches.has(f.id)) continue;
      const fr = s.regen.sketches[f.id]?.frame;
      if (!fr) continue;
      const arr = arrangementOf(f.data);
      const regionStyle = new Map<number, 'hover' | 'select' | 'input'>();
      if (draftProfiles.length) {
        for (const pr of draftProfiles) {
          if (pr.sketch !== f.id) continue;
          const r = matchProfile(arr.regions, pr);
          if (r) regionStyle.set(r.index, 'input');
        }
      }
      for (const it of s.selection) if (it.kind === 'profile' && it.sketch === f.id) regionStyle.set(it.region, 'select');
      if (s.hover?.kind === 'profile' && s.hover.sketch === f.id && !regionStyle.has(s.hover.region)) regionStyle.set(s.hover.region, 'hover');
      const pickable = s.mode.kind === 'model' || featurePicks;
      const lineStyle = new Map<string, 'hover' | 'input'>();
      for (const a of axisLines) if (a.sketch === f.id) lineStyle.set(a.line, 'input');
      if (s.hover?.kind === 'sketch' && s.hover.sketch === f.id && s.hover.entity) lineStyle.set(s.hover.entity, 'hover');
      out.push({
        id: f.id,
        frame: fr,
        data: f.data,
        regions: arr.regions,
        regionStyle,
        selected: chosenSketch === f.id || s.selection.some((x) => x.kind === 'sketch' && x.sketch === f.id && !x.entity),
        hovered: s.hover?.kind === 'sketch' && s.hover.sketch === f.id && !s.hover.entity,
        showProfiles: s.prefs.showProfiles && ((pickable && (!wants || wants.has('profile'))) || regionStyle.size > 0),
        pickable,
        linePick,
        lineStyle,
        showPoints: true,
      });
    }
    return out;
  }

  private planeInputs(): PlaneDisplay[] {
    const s = getState();
    const out: PlaneDisplay[] = [];
    const picking = s.mode.kind === 'pickPlane' || (s.feature?.draft.type === 'plane' && s.feature.input === 'ref');
    const style = (id: string): PlaneDisplay['style'] => (s.hover?.kind === 'plane' && s.hover.plane === id ? 'hover' : s.selection.some((x) => x.kind === 'plane' && x.plane === id) ? 'select' : 'normal');
    if (picking) for (const k of ['XY', 'XZ', 'YZ'] as const) out.push({ id: k, frame: ORIGIN_FRAMES[k], label: k, style: style(k), pickable: true });
    // construction planes are drawn over the model
    const box = this.sceneBox();
    const centerOn = (fr: Frame): [number, number] => {
      if (!box) return [0, 0];
      const c = box.getCenter(new Vector3());
      return worldToFrame(fr, [c.x, c.y, c.z]);
    };
    for (const f of s.doc?.features ?? []) {
      if (f.type !== 'plane') continue;
      const fr = s.regen?.planes[f.id];
      const st = s.regen?.status[f.id];
      if (!fr || !st || st.state === 'inactive' || st.state === 'suppressed') continue;
      if (!f.visible && !picking) continue;
      out.push({ id: f.id, frame: fr, label: f.name, style: style(f.id), pickable: s.mode.kind !== 'sketch', center: centerOn(fr) });
    }
    if (s.feature?.draft.type === 'plane') {
      const fr = s.regen?.planes[s.feature.draft.id];
      if (fr) out.push({ id: s.feature.draft.id, frame: fr, label: 'preview', style: 'select', pickable: false, center: centerOn(fr) });
    }
    return out;
  }

  private highlights(): Highlight[] {
    const s = getState();
    const out: Highlight[] = [];
    const add = (it: SelItem, style: Highlight['style']) => {
      if (it.kind === 'face' || it.kind === 'edge' || it.kind === 'vertex') out.push({ kind: it.kind, body: it.body, index: it.index, style });
      else if (it.kind === 'body') out.push({ kind: 'body', body: it.body, style });
    };
    // pending AI changes (drawn first so the selection stays on top)
    if (s.aiDiff && !s.feature && s.mode.kind === 'model') {
      for (const id of s.aiDiff.added) out.push({ kind: 'body', body: id, style: 'aiAdded' });
      for (const id of s.aiDiff.changed) out.push({ kind: 'body', body: id, style: 'aiChanged' });
    }
    for (const it of s.selection) add(it, 'select');
    for (const it of s.measure?.items ?? []) add(it, 'select');
    const d = s.feature?.draft;
    if (d && (d.type === 'fillet' || d.type === 'chamfer')) {
      for (const ref of d.edges) {
        const name = [...ref.faces].sort().join('|');
        let best: { body: string; index: number } | null = null,
          bd = Infinity;
        for (const b of s.regen?.bodies ?? []) {
          b.mesh.edges.forEach((e, i) => {
            if (e.name !== name) return;
            const dd = Math.hypot(e.mid[0] - ref.mid[0], e.mid[1] - ref.mid[1], e.mid[2] - ref.mid[2]);
            if (dd < bd) {
              bd = dd;
              best = { body: b.id, index: i };
            }
          });
        }
        if (best) out.push({ kind: 'edge', body: (best as { body: string }).body, index: (best as { index: number }).index, style: 'input' });
      }
    }
    if (d && d.type === 'combine') {
      if (d.target) out.push({ kind: 'body', body: d.target, style: 'select' });
      for (const t of d.tools) out.push({ kind: 'body', body: t, style: 'input' });
    }
    if (d && 'targets' in d && d.targets) for (const t of d.targets) out.push({ kind: 'body', body: t, style: 'input' });
    const faceHl = (ref: FaceRef | null) => {
      const hit = ref && this.findFace(ref);
      if (hit) out.push({ kind: 'face', body: hit.body, index: hit.index, style: 'input' });
    };
    if (d?.type === 'shell') d.faces.forEach(faceHl);
    if (d?.type === 'extrude') (d.faces ?? []).forEach(faceHl);
    if (d?.type === 'pressPull') faceHl(d.face);
    if (d?.type === 'mirror' || d?.type === 'pattern' || d?.type === 'move') for (const b of d.bodies) out.push({ kind: 'body', body: b, style: 'input' });
    if (d?.type === 'joint') {
      for (const sn of [d.moving, d.fixed]) {
        if (sn?.kind === 'face') faceHl(sn.face);
        if (sn?.kind === 'edge') {
          const hit = this.findEdge(sn.edge);
          if (hit) out.push({ kind: 'edge', body: hit.body, index: hit.index, style: 'input' });
        }
      }
    }
    if (d?.type === 'shell' && !d.faces.length && d.body) out.push({ kind: 'body', body: d.body, style: 'input' });
    const axes = d?.type === 'revolve' || d?.type === 'move' ? [d.axis] : d?.type === 'pattern' ? [d.axis, d.dir2] : [];
    for (const a of axes) {
      if (a?.kind !== 'edge') continue;
      const hit = this.findEdge(a.edge);
      if (hit) out.push({ kind: 'edge', body: hit.body, index: hit.index, style: 'input' });
    }
    if (s.hover && !s.selection.some((x) => selKey(x) === selKey(s.hover!))) add(s.hover, 'hover');
    return out;
  }

  private section = new SectionLayer();

  /** Section plane in world space (keeps the material behind the plane normal). */
  private sectionPlane(): Plane | null {
    const s = getState();
    const sec = s.section;
    if (!sec) return null;
    let o: V3 | null = null,
      n: V3 | null = null;
    if (sec.plane.kind === 'origin') {
      const fr = ORIGIN_FRAMES[sec.plane.plane];
      o = fr.o;
      n = fr.n;
    } else if (sec.plane.kind === 'plane') {
      const fr = s.regen?.planes[sec.plane.id];
      if (fr) {
        o = fr.o;
        n = fr.n;
      }
    } else {
      o = sec.plane.face.pt;
      n = sec.plane.face.n ?? null;
    }
    if (!o || !n) return null;
    const nv = toV3(n).normalize();
    if (sec.flip) nv.negate();
    const p = toV3(o).addScaledVector(nv, sec.flip ? -sec.offset : sec.offset);
    // three keeps fragments with dot(normal, x) + constant >= 0
    return new Plane().setFromNormalAndCoplanarPoint(nv.clone().negate(), p);
  }

  private syncSection() {
    const plane = this.sectionPlane();
    this.bodies.setClipping(plane ? [plane] : []);
    const box = this.sceneBox();
    const center = box ? box.getCenter(new Vector3()) : new Vector3();
    const size = box ? box.getSize(new Vector3()).length() * 2 + 10 : 100;
    const dark = getState().prefs.theme === 'dark';
    this.section.sync(plane, plane ? this.bodies.visibleGeometries() : [], center, size, dark ? 0xc8693a : 0xd9773f);
    this.requestRender();
  }

  private measureLine: LineSegments | null = null;

  private syncMeasure() {
    const m = getState().measure;
    if (this.measureLine) {
      this.scene.remove(this.measureLine);
      this.measureLine.geometry.dispose();
      (this.measureLine.material as LineBasicMaterial).dispose();
      this.measureLine = null;
    }
    const r = m?.result;
    if (r?.p1 && r.p2) {
      const g = new BufferGeometry();
      g.setAttribute('position', new Float32BufferAttribute([...r.p1, ...r.p2], 3));
      const mat = new LineBasicMaterial({ color: 0xff9b2f, depthTest: false, transparent: true });
      this.measureLine = new LineSegments(g, mat);
      this.measureLine.renderOrder = 20;
      this.scene.add(this.measureLine);
    }
    this.requestRender();
  }

  private findFace(ref: FaceRef): { body: string; index: number } | null {
    let best: { body: string; index: number } | null = null;
    let bd = Infinity;
    for (const b of getState().regen?.bodies ?? []) {
      b.mesh.faces.forEach((f, i) => {
        if (f.name !== ref.name) return;
        const dd = Math.hypot(f.center[0] - ref.pt[0], f.center[1] - ref.pt[1], f.center[2] - ref.pt[2]);
        if (dd < bd) {
          bd = dd;
          best = { body: b.id, index: i };
        }
      });
    }
    return best;
  }

  private findEdge(ref: EdgeRef): { body: string; index: number } | null {
    const name = [...ref.faces].sort().join('|');
    let best: { body: string; index: number } | null = null;
    let bd = Infinity;
    for (const b of getState().regen?.bodies ?? []) {
      b.mesh.edges.forEach((e, i) => {
        if (e.name !== name) return;
        const dd = Math.hypot(e.mid[0] - ref.mid[0], e.mid[1] - ref.mid[1], e.mid[2] - ref.mid[2]);
        if (dd < bd) {
          bd = dd;
          best = { body: b.id, index: i };
        }
      });
    }
    return best;
  }

  private syncEdit() {
    const s = getState();
    if (!s.sketch || !this.frameRef) {
      this.sketches.syncEdit(null);
      return;
    }
    const frameNow = s.regen?.sketches[s.sketch.id]?.frame;
    if (frameNow && frameNow !== this.frameRef) {
      this.frameRef = frameNow;
      this.grid.setFrame(frameNow);
    }
    const data = sketchData();
    if (!data) return;
    const wpp = this.cam.worldPerPixel(toV3(this.frameRef.o));
    const an = s.sketch.analysis;
    this.sketches.syncEdit({
      id: s.sketch.id,
      frame: this.frameRef,
      data,
      status: an?.entityStatus ?? {},
      failed: new Set(an?.failed ?? []),
      selection: new Set(s.sketch.selection),
      hover: s.sketch.hover,
      regions: s.prefs.showProfiles ? arrangementOf(data).regions : [],
      showProfiles: s.prefs.showProfiles,
      showDimensions: s.prefs.showDimensions,
      preview: this.tool?.preview() ?? null,
      wpp,
      viewExtent: Math.max(this.cam.distance * 4, this.cam.sceneRadius * 4),
    });
    // box selection rectangle
    const st = this.tool instanceof SelectTool ? this.tool.box : null;
    if (st) {
      this.boxEl.style.display = 'block';
      this.boxEl.style.left = `${Math.min(st.x0, st.x1)}px`;
      this.boxEl.style.top = `${Math.min(st.y0, st.y1)}px`;
      this.boxEl.style.width = `${Math.abs(st.x1 - st.x0)}px`;
      this.boxEl.style.height = `${Math.abs(st.y1 - st.y0)}px`;
      this.boxEl.classList.toggle('crossing', st.crossing);
    } else this.boxEl.style.display = 'none';
  }

  private syncOverlay() {
    const s = getState();
    if (!s.sketch || !this.frameRef) {
      this.overlay.setItems([], [], (p) => this.cam.project(toV3(p)));
      this.overlay.setHud(this.featureHudSpec());
      return;
    }
    const data = sketchData();
    if (!data) return;
    const wpp = this.cam.worldPerPixel(toV3(this.frameRef.o));
    const items = overlayItems(data, this.frameRef, wpp, s.doc?.units ?? 'mm', {
      selection: new Set(s.sketch.selection),
      hover: s.sketch.hover,
      failed: new Set(s.sketch.analysis?.failed ?? []),
      showDims: s.prefs.showDimensions,
      showConstraints: s.prefs.showConstraints,
    });
    if (this.tool instanceof DimensionTool) {
      const gh = this.tool.ghost();
      if (gh) items.dims.push({ id: '__ghost', pos: frameToWorld(this.frameRef, gh.pos), text: dimText(gh.type, gh.value, s.doc?.units ?? 'mm'), driven: false, state: 'hover' });
    }
    this.overlay.setItems(items.dims, items.glyphs, (p) => this.cam.project(toV3(p)));
    const hud = this.tool?.hud();
    const m = this.lastMouse;
    this.overlay.setHud(hud && m ? { fields: hud, x: m.x, y: m.y } : null);
  }

  private render() {
    const r = this.renderer;
    const cam = this.cam.camera;
    const w = this.cam.width,
      h = this.cam.height;
    this.bodies.setResolution(w, h);
    this.sketches.setResolution(w, h);
    this.planes.setResolution(w, h);
    const { minor } = this.grid.update(this.cam);
    this.gridMinor = minor;
    this.grid.mesh.visible = getState().prefs.showGrid;
    // headlight follows the camera
    const up = new Vector3(0, 1, 0).applyQuaternion(this.cam.quat);
    const right = new Vector3(1, 0, 0).applyQuaternion(this.cam.quat);
    // key light: above and to the left of the viewer (classic CAD 3-point setup)
    this.headlight.position.copy(cam.position).addScaledVector(up, this.cam.distance * 1.1).addScaledVector(right, -this.cam.distance * 0.75);
    this.headlight.target.position.copy(this.cam.target);
    this.fill.position.copy(cam.position).addScaledVector(right, this.cam.distance * 1.2).addScaledVector(up, -this.cam.distance * 0.3);
    this.fill.target.position.copy(this.cam.target);
    this.manip.update(this.cam);
    this.gizmo.update(this.cam);
    r.render(this.scene, cam);
    this.overlay.updatePositions((p) => this.cam.project(toV3(p)));
    this.viewCube.sync(this.cam.quat);
    this.updateAnchor();
    if (this.featureHudVisible()) this.overlay.setHud(this.featureHudSpec());
  }

  private resize() {
    const rect = this.container.getBoundingClientRect();
    const w = Math.max(1, Math.floor(rect.width)),
      h = Math.max(1, Math.floor(rect.height));
    this.renderer.setSize(w, h, false);
    this.canvas.style.width = `${w}px`;
    this.canvas.style.height = `${h}px`;
    this.cam.setSize(w, h);
    this.requestRender();
  }

  /** Thumbnail: framed isometric render into an offscreen target (the screen is untouched). */
  snapshot(): string | undefined {
    const c = this.renderOffscreen('iso', 480, 300);
    return c ? c.toDataURL('image/jpeg', 0.8) : undefined;
  }

  /**
   * Render one or more standard views offscreen (screen untouched), tiled into
   * one labelled image. `focus` frames that box instead of the whole scene.
   */
  renderViews(views: ViewName[], opts: { w?: number; h?: number; focus?: [V3, V3] | null } = {}): string | undefined {
    const W = opts.w ?? 720,
      H = opts.h ?? 480;
    const tiles = views.map((v) => ({ v, c: this.renderOffscreen(v, W, H, opts.focus ?? null) })).filter((t) => t.c) as { v: ViewName; c: HTMLCanvasElement }[];
    if (!tiles.length) return undefined;
    const cols = tiles.length === 1 ? 1 : 2;
    const rows = Math.ceil(tiles.length / cols);
    const out = document.createElement('canvas');
    out.width = W * cols;
    out.height = H * rows;
    const g = out.getContext('2d')!;
    g.fillStyle = '#1b1d21';
    g.fillRect(0, 0, out.width, out.height);
    tiles.forEach((t, i) => {
      const x = (i % cols) * W,
        y = Math.floor(i / cols) * H;
      g.drawImage(t.c, x, y);
      g.fillStyle = 'rgba(0,0,0,0.55)';
      g.fillRect(x + 8, y + 8, 64, 22);
      g.fillStyle = '#fff';
      g.font = '600 13px sans-serif';
      g.fillText(t.v.toUpperCase(), x + 16, y + 24);
      g.strokeStyle = '#444';
      g.strokeRect(x + 0.5, y + 0.5, W - 1, H - 1);
    });
    return out.toDataURL('image/jpeg', 0.85);
  }

  private renderOffscreen(view: ViewName, W: number, H: number, focus: [V3, V3] | null = null): HTMLCanvasElement | null {
    const box = focus ? new Box3(toV3(focus[0]), toV3(focus[1])) : this.sceneBox();
    if (!box || box.isEmpty()) return null;
    const r = this.renderer;
    const rt = new WebGLRenderTarget(W, H, { samples: 4 });
    rt.texture.colorSpace = SRGBColorSpace;
    try {
      const sphere = box.getBoundingSphere(new Sphere());
      const cam = new PerspectiveCamera(view === 'iso' ? 35 : 20, W / H, 0.1, 1e5);
      const q = viewQuat(view);
      const fovV = (cam.fov * Math.PI) / 180;
      const fovH = 2 * Math.atan(Math.tan(fovV / 2) * (W / H));
      const dist = (Math.max(sphere.radius, 0.5) / Math.sin(Math.min(fovV, fovH) / 2)) * 1.02;
      cam.position.copy(sphere.center).addScaledVector(new Vector3(0, 0, 1).applyQuaternion(q), dist);
      cam.quaternion.copy(q);
      cam.near = dist / 500;
      cam.far = dist * 20 + sphere.radius * 4;
      cam.updateProjectionMatrix();
      cam.updateMatrixWorld();
      // light from this camera (the next on-screen frame restores the lights)
      const up = new Vector3(0, 1, 0).applyQuaternion(q);
      const right = new Vector3(1, 0, 0).applyQuaternion(q);
      this.headlight.position.copy(cam.position).addScaledVector(up, dist * 1.1).addScaledVector(right, -dist * 0.75);
      this.headlight.target.position.copy(sphere.center);
      this.headlight.target.updateMatrixWorld();
      this.fill.position.copy(cam.position).addScaledVector(right, dist * 1.2).addScaledVector(up, -dist * 0.3);
      this.fill.target.position.copy(sphere.center);
      this.fill.target.updateMatrixWorld();
      this.bodies.setResolution(W, H);
      this.sketches.setResolution(W, H);
      this.planes.setResolution(W, H);
      const prevGrid = this.grid.mesh.visible;
      this.grid.mesh.visible = false;
      r.setRenderTarget(rt);
      r.render(this.scene, cam);
      const px = new Uint8Array(W * H * 4);
      r.readRenderTargetPixels(rt, 0, 0, W, H, px);
      r.setRenderTarget(null);
      this.grid.mesh.visible = prevGrid;
      const c = document.createElement('canvas');
      c.width = W;
      c.height = H;
      const g = c.getContext('2d')!;
      const img = g.createImageData(W, H);
      for (let y = 0; y < H; y++) img.data.set(px.subarray((H - 1 - y) * W * 4, (H - y) * W * 4), y * W * 4);
      g.putImageData(img, 0, 0);
      return c;
    } catch {
      return null;
    } finally {
      rt.dispose();
      this.requestRender();
    }
  }

  // ---------- picking ----------

  private allowedFor(s: AppState): ((t: PickTarget) => boolean) | null {
    const bodyHidden = (id: string) => !!s.regen?.bodies.find((b) => b.id === id)?.hidden;
    const visibleBody = (t: PickTarget) => !('body' in t) || !bodyHidden((t as { body: string }).body);
    if (s.mode.kind === 'sketch' || s.mode.kind === 'place') return null;
    if (s.mode.kind === 'pickPlane') return (t) => t.kind === 'plane' || (t.kind === 'face' && this.isPlanarFace(t.body, t.index));
    if (s.mode.kind === 'measure') return (t) => (t.kind === 'face' || t.kind === 'edge' || t.kind === 'vertex') && visibleBody(t);
    if (s.feature) {
      const w = featureWants(s.feature);
      return (t) => {
        if (t.kind === 'profile') return w.has('profile');
        if (t.kind === 'sketch') return t.entity ? w.has('line') : w.has('sketch');
        if (t.kind === 'plane') return w.has('plane');
        if (!visibleBody(t)) return false;
        if (t.kind === 'edge') return w.has('edge') || (w.has('axisEdge') && this.isAxisEdge(t.body, t.index));
        if (t.kind === 'face') return w.has('face') || w.has('body') || (w.has('planarFace') && this.isPlanarFace(t.body, t.index));
        return false;
      };
    }
    return (t) => t.kind !== 'vertex' && visibleBody(t);
  }

  private isAxisEdge(body: string, index: number) {
    const t = getState().regen?.bodies.find((b) => b.id === body)?.mesh.edges[index]?.curve.type;
    return t === 'line' || t === 'circle';
  }

  /** Feature inputs that take whole bodies turn face picks into body picks. */
  private asBodyPick(s: AppState, item: SelItem | null): SelItem | null {
    if (item?.kind !== 'face' || !s.feature) return item;
    const w = featureWants(s.feature);
    return w.has('body') && !w.has('face') ? { kind: 'body', body: item.body } : item;
  }

  private isPlanarFace(body: string, index: number) {
    return getState().regen?.bodies.find((b) => b.id === body)?.mesh.faces[index]?.type === 'plane';
  }

  private toSel(t: PickTarget, x: number, y: number): SelItem | null {
    const s = getState();
    switch (t.kind) {
      case 'face': {
        const b = s.regen?.bodies.find((q) => q.id === t.body);
        const f = b?.mesh.faces[t.index];
        if (!f) return null;
        return { kind: 'face', body: t.body, index: t.index, name: f.name, point: this.surfacePoint(t.body, x, y) ?? f.center };
      }
      case 'edge': {
        const b = s.regen?.bodies.find((q) => q.id === t.body);
        const e = b?.mesh.edges[t.index];
        if (!e) return null;
        return { kind: 'edge', body: t.body, index: t.index, name: e.name, point: e.mid };
      }
      case 'vertex': {
        const b = s.regen?.bodies.find((q) => q.id === t.body);
        const v = b?.mesh.vertices[t.index];
        return v ? { kind: 'vertex', body: t.body, index: t.index, point: v.pos } : null;
      }
      case 'profile': {
        const fr = s.regen?.sketches[t.sketch]?.frame;
        const pt: V2 = fr ? this.planePoint(fr, x, y) ?? [0, 0] : [0, 0];
        return { kind: 'profile', sketch: t.sketch, region: t.region, point: pt };
      }
      case 'sketch':
        return t.entity ? { kind: 'sketch', sketch: t.sketch, entity: t.entity } : { kind: 'sketch', sketch: t.sketch };
      case 'plane':
        return { kind: 'plane', plane: t.plane };
    }
  }

  private surfacePoint(body: string, x: number, y: number): V3 | null {
    const meshes = this.bodies.meshes();
    const { o, d } = this.cam.ray(x, y);
    this.ray.set(o, d);
    const hit = this.ray.intersectObjects(meshes, false)[0];
    void body;
    return hit ? [hit.point.x, hit.point.y, hit.point.z] : null;
  }

  private planePoint(f: Frame, x: number, y: number): V2 | null {
    const { o, d } = this.cam.ray(x, y);
    const n = toV3(f.n);
    const den = n.dot(d);
    if (Math.abs(den) < 1e-12) return null;
    const t = toV3(f.o).sub(o).dot(n) / den;
    const P = o.addScaledVector(d, t);
    return worldToFrame(f, [P.x, P.y, P.z]);
  }

  pickAt(x: number, y: number, allowed: (t: PickTarget) => boolean): SelItem | null {
    this.syncAll();
    const hit = this.picker.pick(this.renderer, this.cam, x, y, allowed);
    return hit ? this.toSel(hit.target, x, y) : null;
  }

  private hoverAt(x: number, y: number) {
    const s = getState();
    if (s.mode.kind === 'sketch') {
      if (this.tool?.wants3d) {
        const it = this.pickAt(x, y, (t) => t.kind === 'edge' || t.kind === 'face' || t.kind === 'vertex');
        setHover(it);
      } else if (s.hover) setHover(null);
      return;
    }
    const allowed = this.allowedFor(s);
    if (!allowed) return;
    const hit = this.picker.pick(this.renderer, this.cam, x, y, allowed);
    let item = hit ? this.toSel(hit.target, x, y) : null;
    item = this.asBodyPick(s, item);
    setHover(item);
    this.canvas.style.cursor = item ? 'pointer' : 'default';
  }

  // ---------- component move / rotate gizmo ----------

  private syncGizmo(s: AppState) {
    let fid = s.transforming;
    if (fid && (s.feature || s.mode.kind !== 'model' || !s.doc?.features.some((f) => f.id === fid))) fid = null;
    // the gizmo follows the selection: another component takes it over, anything else ends it
    if (fid && s.selection.length && !this.gizmoDrag) {
      const comps = new Set(
        s.selection.flatMap((it) => {
          if (it.kind === 'feature') return [it.id];
          if (it.kind === 'body' || it.kind === 'face' || it.kind === 'edge' || it.kind === 'vertex') {
            const c = s.regen?.bodies.find((b) => b.id === it.body)?.comp;
            return c ? [c.split(':')[0]] : ['__other'];
          }
          return ['__other'];
        }),
      );
      const own = comps.has(fid);
      const other = [...comps].find((c) => c !== fid && c !== '__other' && s.doc?.features.some((f) => f.id === c && f.type === 'component' && f.parent !== fid));
      if (other && !own) queueMicrotask(() => startTransform(other));
      else if (!own) queueMicrotask(endTransform);
    } else if (fid && !s.selection.length && !this.gizmoDrag) queueMicrotask(endTransform);
    this.gizmoTarget = fid;
    if (this.gizmoDrag) return;
    const c = fid ? componentCenter(fid) : null;
    this.gizmo.show(c ? toV3(c) : null);
    this.requestRender();
  }

  private beginGizmoDrag(handle: GizmoHandle, fid: string, o: Vector3, d: Vector3) {
    const center = this.gizmo.center.clone();
    let start: number | Vector3 = 0;
    let lastAngle = 0;
    if (handle[0] === 't') {
      const axis = GIZMO_AXIS[handle[1] as 'x' | 'y' | 'z'];
      start = ArrowManipulators.axisParam({ id: handle, base: center, dir: axis, value: 0 }, o, d) ?? 0;
    } else {
      const n = this.gizmoPlaneNormal(handle);
      const p = this.rayPlane(o, d, center, n);
      start = p ?? center.clone();
      if (handle[0] === 'r' && p) lastAngle = this.ringAngle(handle, p, center);
    }
    this.gizmoDrag = { handle, fid, ids: componentBodyIds(fid), center, start, lastAngle, turns: 0, delta: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0] };
    this.gizmo.setActive(handle);
    this.canvas.style.cursor = 'grabbing';
  }

  private gizmoPlaneNormal(h: GizmoHandle): Vector3 {
    if (h === 'pxy' || h === 'rz') return GIZMO_AXIS.z;
    if (h === 'pxz' || h === 'ry') return GIZMO_AXIS.y;
    return GIZMO_AXIS.x;
  }

  private rayPlane(o: Vector3, d: Vector3, p0: Vector3, n: Vector3): Vector3 | null {
    const den = n.dot(d);
    if (Math.abs(den) < 1e-9) return null;
    const t = p0.clone().sub(o).dot(n) / den;
    return t > 0 ? o.clone().addScaledVector(d, t) : null;
  }

  private ringAngle(h: GizmoHandle, p: Vector3, c: Vector3): number {
    const n = this.gizmoPlaneNormal(h);
    const u = Math.abs(n.x) < 0.9 ? new Vector3(1, 0, 0) : new Vector3(0, 1, 0);
    u.sub(n.clone().multiplyScalar(u.dot(n))).normalize();
    const v = n.clone().cross(u);
    const r = p.clone().sub(c);
    return Math.atan2(r.dot(v), r.dot(u));
  }

  private dragGizmo(o: Vector3, d: Vector3, free: boolean, x: number, y: number) {
    const g = this.gizmoDrag;
    if (!g) return;
    const wpp = this.cam.worldPerPixel(g.center);
    const step = free ? 0 : Math.pow(10, Math.floor(Math.log10(Math.max(wpp * 6, 1e-6))));
    const snap = (v: number) => (step ? Math.round(v / step) * step : v);
    const units = getState().doc?.units ?? 'mm';
    let label = '';
    if (g.handle[0] === 't') {
      const a = g.handle[1] as 'x' | 'y' | 'z';
      const axis = GIZMO_AXIS[a];
      const t = ArrowManipulators.axisParam({ id: g.handle, base: g.center, dir: axis, value: 0 }, o, d);
      if (t === null) return;
      const dist = snap(t - (g.start as number));
      g.delta = mTrans([axis.x * dist, axis.y * dist, axis.z * dist]);
      label = `${a.toUpperCase()} ${dist >= 0 ? '+' : ''}${formatLength(dist, units)}`;
    } else if (g.handle[0] === 'p') {
      const n = this.gizmoPlaneNormal(g.handle);
      const p = this.rayPlane(o, d, g.center, n);
      if (!p) return;
      const v = p.sub(g.start as Vector3);
      const [a1, a2] = g.handle === 'pxy' ? ['x', 'y'] : g.handle === 'pxz' ? ['x', 'z'] : ['y', 'z'];
      const d1 = snap(v.dot(GIZMO_AXIS[a1 as 'x'])),
        d2 = snap(v.dot(GIZMO_AXIS[a2 as 'x']));
      const t = GIZMO_AXIS[a1 as 'x'].clone().multiplyScalar(d1).addScaledVector(GIZMO_AXIS[a2 as 'x'], d2);
      g.delta = mTrans([t.x, t.y, t.z]);
      label = `${a1.toUpperCase()} ${formatLength(d1, units)}  ${a2.toUpperCase()} ${formatLength(d2, units)}`;
    } else {
      const p = this.rayPlane(o, d, g.center, this.gizmoPlaneNormal(g.handle));
      if (!p) return;
      const a = this.ringAngle(g.handle, p, g.center);
      // unwrap so the rotation can go past ±180°
      let da = a - g.lastAngle;
      if (da > Math.PI) da -= 2 * Math.PI;
      if (da < -Math.PI) da += 2 * Math.PI;
      g.turns += da;
      g.lastAngle = a;
      const st = free ? Math.PI / 180 : Math.PI / 12;
      const ang = Math.round(g.turns / st) * st;
      const axis = GIZMO_AXIS[g.handle[1] as 'x' | 'y' | 'z'];
      g.delta = mRot([g.center.x, g.center.y, g.center.z], [axis.x, axis.y, axis.z], ang);
      label = `R${g.handle[1]} ${formatAngle(ang)}`;
    }
    const m = g.delta;
    const m4 = new Matrix4().set(m[0], m[1], m[2], m[3], m[4], m[5], m[6], m[7], m[8], m[9], m[10], m[11], 0, 0, 0, 1);
    this.bodies.setTempTransform(g.ids, m4);
    this.ifaces.group.matrixAutoUpdate = false;
    this.ifaces.group.matrix.copy(m4);
    this.ifaces.group.matrixWorldNeedsUpdate = true;
    this.gizmo.displayAt(g.center.clone().applyMatrix4(m4));
    this.gizmoHud.textContent = label;
    this.gizmoHud.style.display = 'block';
    this.gizmoHud.style.left = `${x + 16}px`;
    this.gizmoHud.style.top = `${y + 16}px`;
    this.requestRender();
  }

  private endGizmoDrag() {
    const g = this.gizmoDrag;
    this.gizmoDrag = null;
    this.gizmo.setActive(null);
    this.gizmoHud.style.display = 'none';
    this.canvas.style.cursor = 'default';
    this.ifaces.group.matrix.identity();
    this.ifaces.group.matrixWorldNeedsUpdate = true;
    if (!g) return;
    const moved = g.delta.some((v, i) => Math.abs(v - [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0][i]) > 1e-9);
    if (!moved) {
      this.bodies.setTempTransform([], null);
      this.syncGizmo(getState());
      return;
    }
    // keep showing the moved bodies until the regenerated ones arrive
    this.gizmo.show(g.center.clone().applyMatrix4(new Matrix4().set(g.delta[0], g.delta[1], g.delta[2], g.delta[3], g.delta[4], g.delta[5], g.delta[6], g.delta[7], g.delta[8], g.delta[9], g.delta[10], g.delta[11], 0, 0, 0, 1)));
    transformComponent(g.fid, g.delta, g.handle[0] === 'r' ? 'Rotate component' : 'Move component');
  }

  // ---------- component placement ----------

  /** Seat the placement ghost on the face under the cursor, or on the ground grid. */
  private placeAt(x: number, y: number, ev?: { ctrlKey?: boolean; metaKey?: boolean }) {
    const st = getState();
    const p = st.placing;
    if (!p || !p.bbox) return;
    const { o, d } = this.cam.ray(x, y);
    this.ray.set(o, d);
    const skip = p.req.feature;
    const comps = new Map((st.regen?.bodies ?? []).map((b) => [b.id, b.comp ?? '']));
    const meshes = this.bodies.meshes().filter((m) => !skip || !(comps.get(m.userData.bodyId as string) ?? '').split(':')[0].startsWith(skip));
    const hit = this.ray.intersectObjects(meshes, false)[0];
    let point: V3 | null = null;
    let normal: V3 = [0, 0, 1];
    let onFace = false;
    if (hit?.face) {
      const n = hit.face.normal.clone();
      if (n.dot(d) > 0) n.negate();
      point = [hit.point.x, hit.point.y, hit.point.z];
      normal = [n.x, n.y, n.z];
      onFace = true;
    } else if (Math.abs(d.z) > 1e-9) {
      const t = -o.z / d.z;
      if (t > 0) point = snapPoint([o.x + d.x * t, o.y + d.y * t, 0], ev?.ctrlKey || ev?.metaKey ? 0 : this.gridMinor);
    }
    if (!point) {
      if (p.xf) updatePlacing({ xf: null });
      return;
    }
    updatePlacing({ xf: seatTransform(p.bbox, p.base, p.spin, point, normal, p.angle), onFace });
  }

  private placementKey(ev: KeyboardEvent): boolean {
    const p = getState().placing!;
    const k = ev.key;
    if (k === 'Escape') {
      cancelPlacement();
      return true;
    }
    if (k === 'r' || k === 'R') {
      updatePlacing({ spin: p.spin + (ev.shiftKey ? -1 : 1) });
      return true;
    }
    if (k === 'Tab') {
      ev.preventDefault();
      updatePlacing({ base: p.base + (ev.shiftKey ? 5 : 1), spin: 0 });
      return true;
    }
    if (k === '[' || k === ']') {
      updatePlacing({ angle: p.angle + ((k === ']' ? 1 : -1) * 15 * Math.PI) / 180 });
      return true;
    }
    if (k === 'Enter') {
      if (p.bbox) commitPlacement(p.xf ?? seatTransform(p.bbox, p.base, p.spin, [0, 0, 0], [0, 0, 1], p.angle), ev.shiftKey);
      return true;
    }
    return false;
  }

  /** Interface markers (holes, connectors, shafts, keep-outs) of selected components. */
  private syncInterfaces() {
    const s = getState();
    if (!s.showInterfaces || !s.regen || s.mode.kind === 'sketch' || s.placing) {
      this.ifaces.set([], 'none', 1);
      this.requestRender();
      return;
    }
    const ids = new Set<string>();
    for (const it of s.selection) {
      if (it.kind === 'body' || it.kind === 'face' || it.kind === 'edge') {
        const comp = s.regen.bodies.find((b) => b.id === it.body)?.comp;
        if (comp) ids.add(comp.split(':')[0]);
      } else if (it.kind === 'feature') ids.add(it.id);
    }
    if (s.feature?.draft.type === 'component') ids.add(s.feature.draft.id);
    const list = componentInstances().filter((c) => ids.has(c.feature) && c.id === c.feature);
    this.ifaces.set(
      list.map((c) => c.interfaces),
      `${[...ids].join(',')}|${list.map((c) => c.xf.join(',')).join(';')}|${Math.round(this.cam.sceneRadius)}`,
      Math.max(1, this.cam.sceneRadius * 0.03),
    );
    this.requestRender();
  }

  // ---------- manipulators ----------

  private syncManipulators() {
    const s = getState();
    const d = s.feature?.draft;
    const specs: ArrowSpec[] = [];
    if (d?.type === 'extrude' && d.extent === 'distance' && d.profiles.length) {
      const pr = d.profiles[0];
      const f = s.doc?.features.find((x) => x.id === pr.sketch);
      const fr = s.regen?.sketches[pr.sketch]?.frame;
      if (f?.type === 'sketch' && fr) {
        const r = matchProfile(arrangementOf(f.data).regions, pr);
        if (r) {
          const base = toV3(frameToWorld(fr, r.pt));
          const n = toV3(fr.n);
          if (d.side === 'one') specs.push({ id: 'd1', base, dir: n, value: d.distance });
          else if (d.side === 'symmetric') specs.push({ id: 'sym', base, dir: n, value: Math.abs(d.distance) / 2 });
          else {
            specs.push({ id: 'd1', base, dir: n, value: d.distance });
            specs.push({ id: 'd2', base, dir: n.clone().negate(), value: d.distance2 });
          }
        }
      }
    }
    if (d?.type === 'extrude' && d.extent === 'distance' && !d.profiles.length && d.faces?.[0]?.n) {
      const f0 = d.faces[0];
      const base = toV3(f0.pt);
      const n = toV3(f0.n!);
      if (d.side === 'one') specs.push({ id: 'd1', base, dir: n, value: d.distance });
      else if (d.side === 'symmetric') specs.push({ id: 'sym', base, dir: n, value: Math.abs(d.distance) / 2 });
      else {
        specs.push({ id: 'd1', base, dir: n, value: d.distance });
        specs.push({ id: 'd2', base, dir: n.clone().negate(), value: d.distance2 });
      }
    }
    if (d?.type === 'pressPull' && d.face?.n) {
      specs.push({ id: 'pp', base: toV3(d.face.pt), dir: toV3(d.face.n), value: d.distance });
    }
    this.manip.setArrows(specs);
    this.flags.overlay = true;
    this.requestRender();
  }

  private featureHudVisible() {
    const d = getState().feature?.draft;
    return !!d && !getState().sketch;
  }

  private featureHudSpec() {
    const s = getState();
    const d = s.feature?.draft;
    if (!d || s.sketch) return null;
    const units = s.doc?.units ?? 'mm';
    let anchor: Vector3 | null = null;
    let field: { key: string; label: string; value: string } | null = null;
    if (d.type === 'extrude' && d.extent === 'distance') {
      const a = this.manip.specs[0];
      if (a) {
        anchor = a.base.clone().addScaledVector(a.dir, a.value);
        field = { key: 'distance', label: d.side === 'symmetric' ? 'Total' : 'Distance', value: formatLength(d.side === 'symmetric' ? Math.abs(d.distance) : d.distance, units, false) };
      }
    } else if ((d.type === 'fillet' || d.type === 'chamfer') && d.edges.length) {
      anchor = toV3(d.edges[0].mid);
      field = d.type === 'fillet' ? { key: 'radius', label: 'Radius', value: formatLength(d.radius, units, false) } : { key: 'distance', label: 'Distance', value: formatLength(d.distance, units, false) };
    } else if (d.type === 'pressPull') {
      const a = this.manip.specs[0];
      if (a) {
        anchor = a.base.clone().addScaledVector(a.dir, a.value);
        field = { key: 'distance', label: 'Distance', value: formatLength(d.distance, units, false) };
      }
    } else if (d.type === 'shell' && d.faces.length) {
      anchor = toV3(d.faces[0].pt);
      field = { key: 'thickness', label: 'Thickness', value: formatLength(d.thickness, units, false) };
    } else if (d.type === 'revolve' && d.profiles.length) {
      const fr = s.regen?.sketches[d.profiles[0].sketch]?.frame;
      if (fr) {
        anchor = toV3(frameToWorld(fr, d.profiles[0].pt));
        field = { key: 'angle', label: 'Angle', value: formatAngle(d.angle, false) };
      }
    } else if (d.type === 'plane') {
      const fr = s.regen?.planes[d.id];
      if (fr) {
        anchor = toV3(fr.o);
        field = { key: 'offset', label: 'Offset', value: formatLength(d.offset, units, false) };
      }
    }
    if (!anchor || !field) return null;
    const p = this.cam.project(anchor);
    return { fields: [{ ...field, locked: false }], x: p.x, y: p.y };
  }

  private hudCommit(v: Record<string, string>, finish: boolean) {
    const s = getState();
    if (s.sketch) {
      this.tool?.applyHud(v, finish);
      this.flags.edit = true;
      this.requestRender();
      if (finish) this.canvas.focus();
      return;
    }
    const d = s.feature?.draft;
    if (!d) return;
    const units = s.doc?.units ?? 'mm';
    const key = Object.keys(v)[0];
    if (!key) return;
    const r = evaluate(v[key], key === 'angle' ? 'angle' : 'length', units);
    if (!r.ok) {
      toast(r.error ?? 'Invalid value', 'warn');
      return;
    }
    updateDraft((x) => {
      const xx = x as unknown as Record<string, number>;
      if ((key === 'distance' && (x.type === 'extrude' || x.type === 'pressPull')) || key === 'angle') {
        xx[key] = r.value;
      } else xx[key] = Math.abs(r.value);
    });
    if (finish) this.canvas.focus();
  }

  // ---------- dimensions ----------

  editDimension(id: string) {
    const data = sketchData();
    const c = data?.constraints[id];
    if (!data || !c || !isDimension(c)) return;
    if (c.driving === false) {
      toast('This is a driven dimension. Use the context menu to make it driving.', 'info');
      return;
    }
    const units = getState().doc?.units ?? 'mm';
    const kind = c.type === 'angle' ? 'angle' : 'length';
    const init = c.expr ?? (kind === 'angle' ? formatAngle(Math.abs(c.value ?? 0), false) : formatLength(Math.abs(c.value ?? 0), units, false));
    this.flags.overlay = true;
    this.syncAll();
    this.overlay.openEditor(
      id,
      init,
      (text) => {
        const r = evaluate(text, kind, units);
        if (!r.ok) {
          toast(r.error ?? 'Invalid value', 'warn');
          return false;
        }
        const numeric = /^\s*[-+]?[0-9.]+\s*$/.test(text);
        return setDimensionValue(id, Math.abs(r.value), numeric ? undefined : text);
      },
      () => this.canvas.focus(),
    );
  }

  // ---------- input ----------

  private local(ev: MouseEvent) {
    const r = this.canvas.getBoundingClientRect();
    return { x: ev.clientX - r.left, y: ev.clientY - r.top };
  }

  private skPtr(x: number, y: number, ev: MouseEvent): SkPtr | null {
    const f = this.frameRef;
    if (!f) return null;
    const { o, d } = this.cam.ray(x, y);
    const n = toV3(f.n);
    const den = n.dot(d);
    if (Math.abs(den) < 1e-9) return null;
    const t = toV3(f.o).sub(o).dot(n) / den;
    const P = o.addScaledVector(d, t);
    return {
      raw: worldToFrame(f, [P.x, P.y, P.z]),
      screen: [x, y],
      wpp: this.cam.worldPerPixel(P),
      shift: ev.shiftKey,
      ctrl: ev.ctrlKey || ev.metaKey,
      alt: ev.altKey,
      button: ev.button,
    };
  }

  private navFor(ev: PointerEvent): { now: 'orbit' | 'pan' | null; armed: 'orbit' | 'pan' | null } {
    const style = getState().prefs.navigation;
    const b = ev.button,
      sh = ev.shiftKey,
      ct = ev.ctrlKey || ev.metaKey;
    if (style === 'fusion') {
      if (b === 1) return { now: sh ? 'orbit' : 'pan', armed: null };
      return { now: null, armed: null };
    }
    if (style === 'solidworks') {
      if (b === 1) return { now: ct ? 'pan' : 'orbit', armed: null };
      return { now: null, armed: null };
    }
    if (b === 1) return { now: sh ? 'orbit' : 'pan', armed: null };
    if (b === 2) return { now: null, armed: sh ? 'pan' : 'orbit' };
    if (b === 0 && getState().mode.kind !== 'sketch') return { now: null, armed: sh ? 'pan' : 'orbit' };
    return { now: null, armed: null };
  }

  private orbitPivot(x: number, y: number): Vector3 | null {
    const { o, d } = this.cam.ray(x, y);
    this.ray.set(o, d);
    const hit = this.ray.intersectObjects(this.bodies.meshes(), false)[0];
    return hit ? hit.point.clone() : null;
  }

  private bindEvents() {
    const c = this.canvas;
    c.tabIndex = 0;
    c.addEventListener('contextmenu', (e) => e.preventDefault());
    c.addEventListener('pointerdown', (ev) => this.onDown(ev));
    c.addEventListener('pointermove', (ev) => this.onMove(ev));
    c.addEventListener('pointerup', (ev) => this.onUp(ev));
    c.addEventListener('pointerleave', () => {
      if (!this.press) {
        setHover(null);
        if (getState().sketch) setSketchHover(null);
      }
    });
    c.addEventListener('dblclick', (ev) => this.onDbl(ev));
    c.addEventListener(
      'wheel',
      (ev) => {
        ev.preventDefault();
        const { x, y } = this.local(ev);
        let dy = ev.deltaY;
        if (ev.deltaMode === 1) dy *= 16;
        else if (ev.deltaMode === 2) dy *= 120;
        const factor = Math.exp(Math.max(-0.6, Math.min(0.6, dy * 0.0016)));
        const hit = this.orbitPivot(x, y);
        let anchor = hit;
        if (!anchor && this.frameRef) {
          const p = this.planePoint(this.frameRef, x, y);
          if (p) anchor = toV3(frameToWorld(this.frameRef, p));
        }
        this.cam.zoom(factor, anchor ?? this.cam.pointOnViewPlane(x, y));
        this.flags.edit = true;
        this.flags.overlay = true;
      },
      { passive: false },
    );
  }

  private onDown(ev: PointerEvent) {
    this.canvas.focus({ preventScroll: true });
    this.canvas.setPointerCapture(ev.pointerId);
    const { x, y } = this.local(ev);
    const nav = this.navFor(ev);
    const s = getState();
    this.press = { x, y, button: ev.button, shift: ev.shiftKey, ctrl: ev.ctrlKey || ev.metaKey, alt: ev.altKey, moved: false, nav: nav.now, navArmed: nav.armed, pivot: null, manip: null, manipStart: 0 };
    if (nav.now || nav.armed) this.press.pivot = nav.now === 'orbit' || nav.armed === 'orbit' ? this.orbitPivot(x, y) : null;
    if (nav.now) return;
    if (ev.button === 0 && this.gizmo.visible && !s.feature && !s.placing) {
      const { o, d } = this.cam.ray(x, y);
      this.ray.set(o, d);
      const h = this.gizmo.hit(this.ray);
      if (h && this.gizmoTarget) {
        this.press.navArmed = null;
        this.press.manip = 'gizmo';
        this.beginGizmoDrag(h, this.gizmoTarget, o, d);
        return;
      }
    }
    if (ev.button === 0) {
      if (s.feature) {
        const { o, d } = this.cam.ray(x, y);
        this.ray.set(o, d);
        const id = this.manip.hit(this.ray);
        if (id) {
          this.press.manip = id;
          this.press.navArmed = null;
          const spec = this.manip.specs.find((a) => a.id === id)!;
          this.press.manipStart = ArrowManipulators.axisParam(spec, o, d) ?? spec.value;
          return;
        }
      }
      if (s.sketch && this.tool) {
        const p = this.skPtr(x, y, ev);
        if (p) this.tool.down(p);
        this.flags.edit = true;
      }
    }
  }

  private onMove(ev: PointerEvent) {
    const { x, y } = this.local(ev);
    const pr = this.press;
    const s = getState();
    this.lastMouse = { x, y };
    if (this.dimDrag && s.sketch && this.frameRef) {
      const p = this.skPtr(x, y, ev);
      const data = sketchData();
      const c = data?.constraints[this.dimDrag.id];
      if (p && data && c) {
        const wpp = this.cam.worldPerPixel(toV3(this.frameRef.o));
        const g = dimensionGeometry(data, { ...c, label: [0, 0] }, wpp);
        if (g) {
          const off = labelOffsetFor(g, p.raw);
          const id = this.dimDrag.id;
          sketchCommit('Move dimension', (sk) => {
            sk.constraints[id].label = off;
          }, { merge: 'dimlabel:' + id });
        }
      }
      return;
    }
    if (pr) {
      const dx = ev.movementX,
        dy = ev.movementY;
      if (!pr.moved && Math.hypot(x - pr.x, y - pr.y) > 4) {
        pr.moved = true;
        if (pr.navArmed && !(s.sketch && pr.button === 0)) pr.nav = pr.navArmed;
      }
      if (pr.nav === 'orbit') {
        this.cam.orbit(dx, dy, pr.pivot ?? undefined);
        this.flags.edit = this.flags.overlay = true;
        return;
      }
      if (pr.nav === 'pan') {
        this.cam.pan(dx, dy, pr.pivot ?? undefined);
        this.flags.overlay = true;
        return;
      }
      if (pr.manip === 'gizmo') {
        const { o, d } = this.cam.ray(x, y);
        this.dragGizmo(o, d, ev.shiftKey, x, y);
        return;
      }
      if (pr.manip) {
        const spec = this.manip.specs.find((a) => a.id === pr.manip);
        if (spec) {
          const { o, d } = this.cam.ray(x, y);
          const t = ArrowManipulators.axisParam(spec, o, d);
          if (t !== null) this.dragManip(spec.id, t, ev.shiftKey);
        }
        return;
      }
    }
    if (s.placing && !pr) {
      this.placeAt(x, y, ev);
      return;
    }
    if (!pr && this.gizmo.visible) {
      const { o, d } = this.cam.ray(x, y);
      this.ray.set(o, d);
      const h = this.gizmo.hit(this.ray);
      if (this.gizmo.setHover(h)) this.requestRender();
      if (h) {
        this.canvas.style.cursor = 'grab';
        if (s.hover) setHover(null);
        return;
      }
    }
    if (s.sketch && this.tool) {
      const p = this.skPtr(x, y, ev);
      if (p) {
        this.tool.move(p);
        this.flags.edit = true;
        this.updateHint();
      }
      if (this.tool.wants3d) this.pendingHover = { x, y };
      return;
    }
    if (s.feature && !pr) {
      const { o, d } = this.cam.ray(x, y);
      this.ray.set(o, d);
      if (this.manip.setHover(this.manip.hit(this.ray))) this.requestRender();
    }
    if (!pr) this.pendingHover = { x, y };
  }

  private dragManip(id: string, t: number, fine: boolean) {
    const wpp = this.cam.worldPerPixel(this.cam.target);
    const step = fine ? 0 : Math.pow(10, Math.floor(Math.log10(Math.max(wpp * 6, 1e-6))));
    const snapv = (v: number) => (step ? Math.round(v / step) * step : v);
    updateDraft((x) => {
      if (x.type === 'pressPull' && id === 'pp') {
        let v = snapv(t);
        if (Math.abs(v) < step) v = v < 0 ? -step : step;
        x.distance = v;
        return;
      }
      if (x.type !== 'extrude') return;
      const e = x as ExtrudeFeature;
      if (id === 'd1') {
        let v = snapv(t);
        if (Math.abs(v) < step) v = v < 0 ? -step : step;
        e.distance = v;
      } else if (id === 'd2') e.distance2 = Math.max(0, snapv(t));
      else if (id === 'sym') e.distance = Math.max(step || 1e-3, snapv(Math.abs(t) * 2));
    });
  }

  private onUp(ev: PointerEvent) {
    const { x, y } = this.local(ev);
    const pr = this.press;
    this.press = null;
    try {
      this.canvas.releasePointerCapture(ev.pointerId);
    } catch {
      /* ignore */
    }
    if (this.dimDrag) {
      this.dimDrag = null;
      return;
    }
    if (!pr) return;
    if (pr.nav) {
      this.flags.edit = this.flags.overlay = true;
      return;
    }
    if (pr.manip === 'gizmo') {
      this.endGizmoDrag();
      return;
    }
    if (pr.manip) {
      this.syncManipulators();
      return;
    }
    const s = getState();
    if (s.placing) {
      if (ev.button === 2 && !pr.moved) cancelPlacement();
      else if (ev.button === 0 && !pr.moved) {
        this.placeAt(x, y, ev);
        const cur = getState().placing;
        if (cur?.xf) commitPlacement(cur.xf, ev.shiftKey);
      }
      return;
    }
    if (ev.button === 2) {
      if (s.sketch && this.tool && this.tool.context()) {
        this.flags.edit = true;
        this.updateHint();
        return;
      }
      const target = s.sketch ? null : s.hover;
      this.onContext(ev.clientX, ev.clientY, target);
      return;
    }
    if (s.sketch && this.tool) {
      const p = this.skPtr(x, y, ev);
      if (p) this.tool.up(p);
      this.flags.edit = true;
      this.updateHint();
      return;
    }
    if (ev.button !== 0 || pr.moved) return;
    this.click(x, y, pr.shift || pr.ctrl);
  }

  private click(x: number, y: number, additive: boolean) {
    const s = getState();
    const allowed = this.allowedFor(s);
    if (!allowed) return;
    const hit = this.picker.pick(this.renderer, this.cam, x, y, allowed);
    let item = hit ? this.toSel(hit.target, x, y) : null;
    if (s.mode.kind === 'pickPlane') {
      if (item) pickPlaneFor(item);
      return;
    }
    if (s.mode.kind === 'measure') {
      if (item) measurePick(item);
      return;
    }
    if (s.feature) {
      if (!item) return;
      item = this.asBodyPick(s, item);
      if (item) featurePick(item, true);
      return;
    }
    if (!item) {
      if (!additive) clearSelection();
      return;
    }
    select(item, additive ? 'toggle' : 'replace');
  }

  private onDbl(ev: MouseEvent) {
    const { x, y } = this.local(ev);
    const s = getState();
    if (s.sketch && this.tool) {
      const p = this.skPtr(x, y, ev);
      if (p) this.tool.dblclick(p);
      this.flags.edit = true;
      return;
    }
    if (s.feature || s.mode.kind !== 'model') return;
    const allowed = this.allowedFor(s);
    if (!allowed) return;
    const hit = this.picker.pick(this.renderer, this.cam, x, y, allowed);
    const item = hit ? this.toSel(hit.target, x, y) : null;
    if (!item) {
      this.fitAll();
      return;
    }
    if ((item.kind === 'face' || item.kind === 'edge') && componentOfBody(item.body)) {
      startTransform(componentOfBody(item.body)!.id);
      return;
    }
    if (item.kind === 'face' || item.kind === 'edge') select({ kind: 'body', body: item.body }, 'replace');
    else if (item.kind === 'profile' || item.kind === 'sketch') editFeature(item.sketch);
    else if (item.kind === 'plane' && s.doc?.features.some((f) => f.id === item.plane)) editFeature(item.plane);
  }

  /** Keyboard routing for the active tool; returns true when handled. */
  handleKey(ev: KeyboardEvent): boolean {
    const s = getState();
    if (s.placing) return this.placementKey(ev);
    if (s.transforming && ev.key === 'Escape' && !this.gizmoDrag) {
      endTransform();
      return true;
    }
    if (s.sketch && this.tool) {
      if (ev.key === 'Escape') {
        if (this.tool.cancel()) {
          this.flags.edit = true;
          this.updateHint();
          return true;
        }
        if (s.sketch.tool !== 'select') {
          setSketchTool('select');
          return true;
        }
        return false;
      }
      if (this.tool.key(ev)) {
        this.flags.edit = true;
        this.updateHint();
        return true;
      }
      if (/^[0-9.\-]$/.test(ev.key) && !ev.ctrlKey && !ev.metaKey && !ev.altKey && this.tool.hud()) {
        this.syncAll();
        if (this.overlay.focusHud(ev.key)) {
          ev.preventDefault();
          return true;
        }
      }
      return false;
    }
    if (s.feature && /^[0-9.\-]$/.test(ev.key) && !ev.ctrlKey && !ev.metaKey && !ev.altKey && this.featureHudSpec()) {
      this.overlay.setHud(this.featureHudSpec());
      if (this.overlay.focusHud(ev.key)) {
        ev.preventDefault();
        return true;
      }
    }
    return false;
  }

  private updateHint() {
    const s = getState();
    if (s.sketch && this.tool) setHint(this.tool.hint());
  }

  private lastAnchor = '';
  private updateAnchor() {
    const s = getState();
    let p: V3 | null = null;
    const last = s.selection[s.selection.length - 1];
    if (last && !s.feature && s.mode.kind === 'model') {
      if (last.kind === 'face' || last.kind === 'edge' || last.kind === 'vertex') p = last.point;
      else if (last.kind === 'body') {
        const b = s.regen?.bodies.find((q) => q.id === last.body);
        if (b) p = [(b.bbox[0][0] + b.bbox[1][0]) / 2, (b.bbox[0][1] + b.bbox[1][1]) / 2, b.bbox[1][2]];
      } else if (last.kind === 'profile') {
        const fr = s.regen?.sketches[last.sketch]?.frame;
        if (fr) p = frameToWorld(fr, last.point);
      }
    }
    let anchor: { x: number; y: number } | null = null;
    if (p) {
      const q = this.cam.project(toV3(p));
      if (!q.behind) anchor = { x: Math.round(q.x), y: Math.round(q.y) };
    }
    const key = anchor ? `${anchor.x},${anchor.y}` : '';
    if (key !== this.lastAnchor) {
      this.lastAnchor = key;
      setState({ selAnchor: anchor });
    }
  }

  /** If the camera looks straight down a sketch normal, swing to an isometric (Z-up) view onto the sketch's front side. */
  ensureOblique() {
    const d = this.cam.viewDir();
    const s = getState();
    const draft = s.feature?.draft;
    let n: Vector3 | null = null;
    if (draft && 'profiles' in draft && draft.profiles[0]) {
      const fr = s.regen?.sketches[draft.profiles[0].sketch]?.frame;
      if (fr) n = toV3(fr.n);
    }
    if (!n || Math.abs(d.dot(n)) < 0.97) return;
    const want = n.clone().multiplyScalar(Math.sign(d.dot(n)) || 1);
    let best: Vector3 | null = null,
      bd = -Infinity;
    for (const sx of [1, -1])
      for (const sy of [-1, 1])
        for (const sz of [1, -1]) {
          const c = new Vector3(sx, sy, sz * 0.85).normalize();
          const score = c.dot(want) + (sz > 0 ? 0.05 : 0) + (sy < 0 ? 0.02 : 0) + (sx > 0 ? 0.01 : 0);
          if (score > bd) {
            bd = score;
            best = c;
          }
        }
    const q = quatFromDirection(best!);
    const box = this.sceneBox();
    if (box) {
      const sphere = box.getBoundingSphere(new Sphere());
      this.cam.animateTo({ quat: q, target: sphere.center, distance: this.cam.fitDistance(sphere) * 1.7 }, 420);
    } else this.cam.animateTo({ quat: q }, 420);
  }

  // ---------- view commands ----------

  setView(v: ViewName) {
    this.cam.setFlat(v !== 'iso' || !!this.sketchId);
    this.cam.fit(this.sceneBox(), { quat: viewQuat(v) });
  }

  fitAll(animate = true) {
    this.cam.fit(this.sceneBox(), { animate, quat: this.sceneBox() ? undefined : viewQuat('iso') });
  }

  fitSelection() {
    const s = getState();
    const box = new Box3();
    for (const it of s.selection) {
      if (it.kind === 'body') {
        const b = s.regen?.bodies.find((q) => q.id === it.body);
        if (b) {
          box.expandByPoint(toV3(b.bbox[0]));
          box.expandByPoint(toV3(b.bbox[1]));
        }
      } else if ('point' in it && Array.isArray(it.point) && it.point.length === 3) {
        const pt = toV3(it.point as V3);
        box.expandByPoint(pt.clone().addScalar(5));
        box.expandByPoint(pt.clone().addScalar(-5));
      }
    }
    if (box.isEmpty()) this.fitAll();
    else this.cam.fit(box);
  }

  lookAtSketch() {
    if (this.frameRef) this.lookAt(this.frameRef);
  }

  toggleProjection() {
    const s = getState();
    const next = s.prefs.projection === 'perspective' ? 'orthographic' : 'perspective';
    setState({ prefs: { ...s.prefs, projection: next } });
    try {
      localStorage.setItem('cadgod.prefs', JSON.stringify({ ...s.prefs, projection: next }));
    } catch {
      /* ignore */
    }
  }
}

