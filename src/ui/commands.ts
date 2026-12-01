import { toggleAgentPanel } from './agent/AgentPanel';
import { validateDocument, downloadBlob, safeFileName } from '../state/persist';
import { closeDocument, createNewDocument, openDocument, redo, saveNow, undo } from '../state/doc';
import { beginCreateSketch, cancelFeature, cancelPlanePick, okFeature, startFeature } from '../state/feature';
import { exitMeasure, startMeasure } from '../state/measure';
import { closeSection, runInterference, startSection } from '../state/analysis';
import { exportSketchDxf, importDxfIntoSketch, openStepAsDesign } from '../state/exchange';
import { clearSelection, deleteFeature, exportAs, rollToEnd, setMarker, setOriginVisible, setUnits } from '../state/model';
import { deleteSketchSelection, finishSketch, selectAllSketch, setSketchTool, sketchData, toggleConstruction } from '../state/sketch';
import { getState, setPrefs, setState, toast, type AppState, type SketchToolId } from '../state/store';
import { applyConstraintToSelection } from '../tools/sketch/select';
import type { GeoConstraintType } from '../sketch/types';
import { uid } from '../core/ids';
import type { IconName } from './icons';
import { viewport } from './viewportRef';
import { pickAndImport } from '../state/importer';
import { copySelection, pasteFromClipboard } from '../state/clipboard';
import { newAssembly, repositionComponent, componentOfBody, startTransform, endTransform } from '../state/components';
import { selectedComponent } from './ComponentPanel';
import { exportBomCsv } from '../state/bom';
import { saveSelectionToMyParts } from '../state/mylib';

export interface Command {
  id: string;
  label: string;
  group: string;
  icon?: IconName;
  /** Display shortcut. */
  shortcut?: string;
  /** Normalised key combos ("ctrl+z", "shift+f", "e"). */
  keys?: string[];
  keywords?: string;
  when?: (s: AppState) => boolean;
  run: () => void;
  /** Allowed while typing in an input. */
  global?: boolean;
}

const inSketch = (s: AppState) => s.mode.kind === 'sketch' && !!s.sketch;
const inModel = (s: AppState) => !!s.doc && s.mode.kind !== 'sketch';
const hasDoc = (s: AppState) => !!s.doc;

function sketchTool(id: SketchToolId, label: string, icon: IconName, keys?: string[], shortcut?: string, keywords?: string): Command {
  return { id: `sketch.${id}`, label, group: 'Sketch', icon, keys, shortcut, keywords, when: inSketch, run: () => setSketchTool(id) };
}

const CONSTRAINTS: { type: GeoConstraintType; label: string; icon: IconName; key?: string }[] = [
  { type: 'horizontal', label: 'Horizontal', icon: 'horizontal', key: 'h' },
  { type: 'vertical', label: 'Vertical', icon: 'vertical', key: 'v' },
  { type: 'coincident', label: 'Coincident', icon: 'coincident', key: 'i' },
  { type: 'parallel', label: 'Parallel', icon: 'parallel' },
  { type: 'perpendicular', label: 'Perpendicular', icon: 'perpendicular' },
  { type: 'tangent', label: 'Tangent', icon: 'tangent' },
  { type: 'equal', label: 'Equal', icon: 'equal', key: '=' },
  { type: 'concentric', label: 'Concentric', icon: 'concentric' },
  { type: 'midpoint', label: 'Midpoint', icon: 'midpoint' },
  { type: 'symmetric', label: 'Symmetric', icon: 'symmetric' },
  { type: 'collinear', label: 'Collinear', icon: 'collinear' },
  { type: 'fix', label: 'Fix / Unfix', icon: 'fix', key: 'shift+f' },
];
export { CONSTRAINTS };

export function applyConstraint(type: GeoConstraintType) {
  const s = getState();
  const data = sketchData();
  if (!s.sketch || !data) return;
  const sel = s.sketch.selection;
  if (type === 'fix') {
    const fixes = Object.values(data.constraints).filter((c) => c.type === 'fix' && sel.includes(c.refs[0]));
    if (fixes.length) {
      // unfix
      import('../state/sketch').then(({ sketchCommit }) =>
        sketchCommit('Unfix', (sk) => {
          for (const f of fixes) delete sk.constraints[f.id];
        }),
      );
      return;
    }
  }
  const r = applyConstraintToSelection(data, type, sel);
  if (r === 'applied') {
    setState({ sketch: { ...getState().sketch!, selection: [] } });
    return;
  }
  // not enough selected: enter the constraint tool
  setSketchTool(`constraint:${type}`);
}

async function importDesign() {
  const inp = document.createElement('input');
  inp.type = 'file';
  inp.accept = '.cadgod,.json,.step,.stp,application/json';
  inp.onchange = async () => {
    const f = inp.files?.[0];
    if (!f) return;
    if (/\.(step|stp)$/i.test(f.name)) {
      await openStepAsDesign(f);
      return;
    }
    try {
      const doc = validateDocument(JSON.parse(await f.text()));
      openDocument({ ...doc, id: getState().doc?.id === doc.id ? uid(12) : doc.id });
      await saveNow();
      toast(`Opened ${doc.name}`, 'success');
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not open the file', 'error', 5000);
    }
  };
  inp.click();
}

function saveAs() {
  const d = getState().doc;
  if (!d) return;
  downloadBlob(JSON.stringify(d, null, 1), `${safeFileName(d.name)}.cadgod`, 'application/json');
  toast('Design downloaded', 'success');
}

function duplicate() {
  const d = getState().doc;
  if (!d) return;
  const copy = { ...d, id: uid(12), name: `${d.name} (copy)`, created: Date.now(), modified: Date.now() };
  openDocument(copy);
  void saveNow();
  toast('Design duplicated', 'success');
}

function escape() {
  const s = getState();
  if (s.paletteOpen) return setState({ paletteOpen: false });
  if (s.dialog) return setState({ dialog: null });
  if (s.libraryOpen && !s.placing) return setState({ libraryOpen: false });
  if (s.transforming) return endTransform();
  if (s.contextMenu) return setState({ contextMenu: null });
  if (viewport()?.handleKey(new KeyboardEvent('keydown', { key: 'Escape' }))) return;
  if (s.feature) return cancelFeature();
  if (s.mode.kind === 'measure') return exitMeasure();
  if (s.mode.kind === 'pickPlane') return cancelPlanePick();
  if (s.interference) return setState({ interference: null });
  if (s.selection.length) return clearSelection();
}

function deleteSelection() {
  const s = getState();
  if (s.sketch) return deleteSketchSelection();
  const feat = s.selection.find((x) => x.kind === 'feature' || x.kind === 'sketch');
  if (feat) deleteFeature(feat.kind === 'feature' ? feat.id : (feat as { sketch: string }).sketch);
  else if (s.selection.some((x) => x.kind === 'face' || x.kind === 'edge' || x.kind === 'body')) toast('To remove geometry, delete or edit the feature that created it in the timeline', 'info', 4000);
}

export const COMMANDS: Command[] = [
  // file
  { id: 'file.new', label: 'New Design', group: 'File', icon: 'new', shortcut: 'Alt+N', keys: ['alt+n'], run: () => createNewDocument() },
  { id: 'file.home', label: 'Open… (Home)', group: 'File', icon: 'open', shortcut: 'Ctrl+O', keys: ['ctrl+o'], keywords: 'recent documents', run: () => void closeDocument() },
  { id: 'file.save', label: 'Save', group: 'File', icon: 'save', shortcut: 'Ctrl+S', keys: ['ctrl+s'], when: hasDoc, global: true, run: () => void saveNow().then(() => toast('Saved', 'success', 1200)) },
  { id: 'file.saveAs', label: 'Save As (download .cadgod)', group: 'File', icon: 'download', shortcut: 'Ctrl+Shift+S', keys: ['ctrl+shift+s'], when: hasDoc, global: true, run: saveAs },
  { id: 'file.import', label: 'Open design file…', group: 'File', icon: 'upload', keywords: 'import load', run: () => void importDesign() },
  { id: 'file.duplicate', label: 'Duplicate Design', group: 'File', icon: 'copy', when: hasDoc, run: duplicate },
  { id: 'file.rename', label: 'Rename Design', group: 'File', icon: 'edit', when: hasDoc, run: () => setState({ renaming: 'doc' }) },
  { id: 'export.step', label: 'Export STEP', group: 'Export', icon: 'download', keywords: 'stp cad', when: hasDoc, run: () => void exportAs('step') },
  { id: 'export.3mf', label: 'Export 3MF', group: 'Export', icon: 'download', keywords: '3d print slicer mesh', when: hasDoc, run: () => void exportAs('3mf') },
  { id: 'file.insertStep', label: 'Insert STEP…', group: 'File', icon: 'upload', keywords: 'import stp cad part', when: hasDoc, run: () => pickAndImport('insert') },
  { id: 'insert.component', label: 'Insert Component (library)…', group: 'Insert', icon: 'library', shortcut: 'Shift+I', keys: ['shift+i'], keywords: 'part library arduino raspberry pi screw bearing motor servo nema hardware catalog', when: hasDoc, run: () => setState({ libraryOpen: !getState().libraryOpen }) },
  { id: 'insert.import', label: 'Import Files…', group: 'Insert', icon: 'importFile', keywords: 'step stp stl obj 3mf dxf iges igs brep open mesh', when: hasDoc, run: () => pickAndImport() },
  { id: 'insert.url', label: 'Import from URL…', group: 'Insert', icon: 'globe', keywords: 'link download web github', when: hasDoc, run: () => setState({ dialog: 'url' }) },
  { id: 'insert.assembly', label: 'New Assembly', group: 'Assemble', icon: 'assembly', keywords: 'group sub-assembly component container', when: inModel, run: () => void newAssembly() },
  { id: 'insert.reposition', label: 'Reposition Component', group: 'Assemble', icon: 'place', keywords: 'place move component', when: (s) => inModel(s) && s.selection.some((x) => x.kind === 'body' && !!componentOfBody(x.body)), run: () => {
      const b = getState().selection.find((x) => x.kind === 'body') as { body: string } | undefined;
      const c = b && componentOfBody(b.body);
      if (c) repositionComponent(c.id);
    } },
  { id: 'component.transform', label: 'Move / Rotate Component', group: 'Assemble', icon: 'move', shortcut: 'T', keys: ['t'], keywords: 'gizmo transform rotate translate drag reposition component part', when: (s) => inModel(s) && !s.feature && !!selectedComponent(s.selection), run: () => {
      const s = getState();
      if (s.transforming) return endTransform();
      const id = selectedComponent(s.selection);
      if (id) startTransform(id);
    } },
  { id: 'edit.copy', label: 'Copy', group: 'Edit', icon: 'copy', shortcut: 'Ctrl+C', keys: ['ctrl+c'], keywords: 'clipboard duplicate', when: (s) => inModel(s) && s.selection.length > 0, run: () => void copySelection() },
  { id: 'edit.paste', label: 'Paste', group: 'Edit', icon: 'clipboard', shortcut: 'Ctrl+V', keywords: 'clipboard', when: hasDoc, run: () => void pasteFromClipboard() },
  { id: 'edit.pasteGeometry', label: 'Paste as Geometry (no history)', group: 'Edit', icon: 'clipboard', shortcut: 'Ctrl+Shift+V', keywords: 'clipboard brep static', when: hasDoc, run: () => void pasteFromClipboard({ geometryOnly: true }) },
  { id: 'component.save', label: 'Save to My Parts', group: 'Assemble', icon: 'star', keywords: 'reuse library favourite group geometry', when: (s) => inModel(s) && s.selection.length > 0, run: () => void saveSelectionToMyParts() },
  { id: 'view.interfaces', label: 'Toggle Component Interfaces', group: 'View', icon: 'hole', keywords: 'mounting holes connectors clearance keep out', run: () => setState({ showInterfaces: !getState().showInterfaces }) },
  { id: 'export.bom', label: 'Export Bill of Materials (CSV)', group: 'Export', icon: 'bom', keywords: 'bom parts list csv purchasing', when: hasDoc, run: exportBomCsv },
  { id: 'view.bom', label: 'Bill of Materials…', group: 'Inspect', icon: 'bom', keywords: 'bom parts list', when: hasDoc, run: () => setState({ dialog: 'bom' }) },
  { id: 'sketch.importDxf', label: 'Insert DXF into Sketch…', group: 'Sketch', icon: 'upload', keywords: 'import dxf drawing 2d', when: inSketch, run: () => void importDxfIntoSketch() },
  { id: 'sketch.exportDxf', label: 'Export Sketch as DXF', group: 'Sketch', icon: 'download', keywords: 'dxf drawing 2d laser cnc', when: (s) => !!s.sketch || s.selection.some((x) => x.kind === 'sketch'), run: () => exportSketchDxf() },
  { id: 'export.stl', label: 'Export STL', group: 'Export', icon: 'download', keywords: '3d print mesh', when: hasDoc, run: () => void exportAs('stl') },
  { id: 'export.brep', label: 'Export BREP (OpenCascade)', group: 'Export', icon: 'download', when: hasDoc, run: () => void exportAs('brep') },
  // edit
  { id: 'edit.undo', label: 'Undo', group: 'Edit', icon: 'undo', shortcut: 'Ctrl+Z', keys: ['ctrl+z'], when: hasDoc, run: undo },
  { id: 'edit.redo', label: 'Redo', group: 'Edit', icon: 'redo', shortcut: 'Ctrl+Y', keys: ['ctrl+y', 'ctrl+shift+z'], when: hasDoc, run: redo },
  { id: 'edit.delete', label: 'Delete', group: 'Edit', icon: 'trash', shortcut: 'Del', keys: ['delete', 'backspace'], when: hasDoc, run: deleteSelection },
  { id: 'edit.escape', label: 'Cancel / Clear selection', group: 'Edit', shortcut: 'Esc', keys: ['escape'], run: escape },
  { id: 'view.agent', label: 'AI Agent panel', group: 'View', icon: 'sparkle', shortcut: 'Ctrl+L', keys: ['ctrl+l'], keywords: 'ai assistant chat copilot claude', when: hasDoc, global: true, run: () => toggleAgentPanel() },
  { id: 'edit.palette', label: 'Command Search', group: 'Edit', icon: 'search', shortcut: 'Ctrl+K', keys: ['ctrl+k', '/'], global: true, run: () => setState({ paletteOpen: true }) },
  { id: 'edit.selectAll', label: 'Select All (sketch)', group: 'Edit', shortcut: 'Ctrl+A', keys: ['ctrl+a'], when: inSketch, run: selectAllSketch },
  // view
  { id: 'view.fit', label: 'Fit to Screen', group: 'View', icon: 'fit', shortcut: 'F6', keys: ['f6', 'shift+v'], run: () => viewport()?.fitAll() },
  { id: 'view.fitSel', label: 'Zoom to Selection', group: 'View', icon: 'fit', keys: ['shift+z'], shortcut: 'Shift+Z', run: () => viewport()?.fitSelection() },
  { id: 'view.home', label: 'Home View (Isometric)', group: 'View', icon: 'home', shortcut: '0', keys: ['0', 'home'], when: inModel, run: () => viewport()?.setView('iso') },
  { id: 'view.front', label: 'Front View', group: 'View', icon: 'camera', shortcut: '1', keys: ['1'], when: inModel, run: () => viewport()?.setView('front') },
  { id: 'view.back', label: 'Back View', group: 'View', icon: 'camera', shortcut: '2', keys: ['2'], when: inModel, run: () => viewport()?.setView('back') },
  { id: 'view.left', label: 'Left View', group: 'View', icon: 'camera', shortcut: '3', keys: ['3'], when: inModel, run: () => viewport()?.setView('left') },
  { id: 'view.right', label: 'Right View', group: 'View', icon: 'camera', shortcut: '4', keys: ['4'], when: inModel, run: () => viewport()?.setView('right') },
  { id: 'view.top', label: 'Top View', group: 'View', icon: 'camera', shortcut: '5', keys: ['5'], when: inModel, run: () => viewport()?.setView('top') },
  { id: 'view.bottom', label: 'Bottom View', group: 'View', icon: 'camera', shortcut: '6', keys: ['6'], when: inModel, run: () => viewport()?.setView('bottom') },
  { id: 'view.projection', label: 'Toggle Perspective / Orthographic', group: 'View', icon: 'perspective', shortcut: 'Shift+O', keys: ['shift+o'], keywords: 'ortho camera', run: () => viewport()?.toggleProjection() },
  { id: 'view.grid', label: 'Toggle Grid', group: 'View', icon: 'grid', shortcut: 'G', keys: ['g'], run: () => setPrefs({ showGrid: !getState().prefs.showGrid }) },
  { id: 'view.edges', label: 'Toggle Edges', group: 'View', icon: 'body', run: () => setPrefs({ showEdges: !getState().prefs.showEdges }) },
  { id: 'view.origin', label: 'Toggle Origin Axes', group: 'View', icon: 'origin', when: hasDoc, run: () => setOriginVisible(!getState().doc?.originVisible) },
  { id: 'view.theme', label: 'Toggle Dark / Light Theme', group: 'View', icon: 'moon', run: () => setPrefs({ theme: getState().prefs.theme === 'dark' ? 'light' : 'dark' }) },
  { id: 'view.lookAt', label: 'Look At Sketch', group: 'View', icon: 'sketch', when: inSketch, run: () => viewport()?.lookAtSketch() },
  // create / modify (model)
  { id: 'create.sketch', label: 'Create Sketch', group: 'Create', icon: 'sketch', shortcut: 'S', keys: ['s'], keywords: 'draw plane', when: inModel, run: beginCreateSketch },
  { id: 'create.extrude', label: 'Extrude', group: 'Create', icon: 'extrude', shortcut: 'E', keys: ['e'], keywords: 'pull pad boss cut pocket', when: hasDoc, run: () => startFeature('extrude') },
  { id: 'create.plane', label: 'Offset Plane', group: 'Construct', icon: 'offsetPlane', keywords: 'construction workplane', when: inModel, run: () => startFeature('plane') },
  { id: 'modify.fillet', label: 'Fillet', group: 'Modify', icon: 'fillet', shortcut: 'F', keys: ['f'], keywords: 'round radius', when: inModel, run: () => startFeature('fillet') },
  { id: 'modify.chamfer', label: 'Chamfer', group: 'Modify', icon: 'chamfer', keywords: 'bevel', when: inModel, run: () => startFeature('chamfer') },
  { id: 'modify.combine', label: 'Combine (Join / Cut / Intersect)', group: 'Modify', icon: 'combine', keywords: 'boolean union subtract', when: inModel, run: () => startFeature('combine') },
  { id: 'create.revolve', label: 'Revolve', group: 'Create', icon: 'revolve', keywords: 'lathe turn rotate axis', when: hasDoc, run: () => startFeature('revolve') },
  { id: 'create.sweep', label: 'Sweep', group: 'Create', icon: 'sweep', keywords: 'pipe path rib', when: hasDoc, run: () => startFeature('sweep') },
  { id: 'create.loft', label: 'Loft', group: 'Create', icon: 'loft', keywords: 'blend sections transition', when: hasDoc, run: () => startFeature('loft') },
  { id: 'create.hole', label: 'Hole', group: 'Create', icon: 'hole', shortcut: 'H', keys: ['h'], keywords: 'drill counterbore countersink bore', when: inModel, run: () => startFeature('hole') },
  { id: 'create.mirror', label: 'Mirror', group: 'Create', icon: 'mirrorBody', keywords: 'symmetry reflect', when: inModel, run: () => startFeature('mirror') },
  { id: 'create.pattern', label: 'Pattern', group: 'Create', icon: 'patternCirc', keywords: 'array circular rectangular copy repeat', when: inModel, run: () => startFeature('pattern') },
  { id: 'modify.pressPull', label: 'Press Pull', group: 'Modify', icon: 'pressPull', shortcut: 'Q', keys: ['q'], keywords: 'push pull offset face move', when: inModel, run: () => startFeature('pressPull') },
  { id: 'inspect.section', label: 'Section Analysis', group: 'Inspect', icon: 'sectionCut', keywords: 'cut clip cross section view', when: hasDoc, run: () => (getState().section ? closeSection() : startSection()) },
  { id: 'inspect.interference', label: 'Interference', group: 'Inspect', icon: 'interference', keywords: 'collision overlap clash check', when: hasDoc, run: () => void runInterference() },
  { id: 'inspect.measure', label: 'Measure', group: 'Inspect', icon: 'measure', shortcut: 'I', keys: ['i'], keywords: 'distance angle area volume length inspect', when: hasDoc, run: () => (getState().mode.kind === 'measure' ? exitMeasure() : startMeasure()) },
  { id: 'modify.move', label: 'Move / Copy', group: 'Modify', icon: 'move', shortcut: 'M', keys: ['m'], keywords: 'translate rotate position copy', when: inModel, run: () => startFeature('move') },
  { id: 'assemble.joint', label: 'Joint', group: 'Assemble', icon: 'joint', shortcut: 'J', keys: ['j'], keywords: 'assembly mate revolute slider rigid connect', when: inModel, run: () => startFeature('joint') },
  { id: 'modify.shell', label: 'Shell', group: 'Modify', icon: 'shell', keywords: 'hollow thickness wall', when: inModel, run: () => startFeature('shell') },
  { id: 'feature.ok', label: 'OK (finish feature)', group: 'Edit', shortcut: 'Enter', keys: ['enter'], when: (s) => !!s.feature, run: () => void okFeature() },
  // timeline
  { id: 'timeline.end', label: 'Roll Timeline to End', group: 'Timeline', icon: 'skipFwd', when: hasDoc, run: rollToEnd },
  { id: 'timeline.start', label: 'Roll Timeline to Start', group: 'Timeline', icon: 'skipBack', when: hasDoc, run: () => setMarker(0) },
  // units
  { id: 'units.mm', label: 'Units: Millimetres', group: 'Document', icon: 'units', when: hasDoc, run: () => setUnits('mm') },
  { id: 'units.in', label: 'Units: Inches', group: 'Document', icon: 'units', when: hasDoc, run: () => setUnits('in') },
  { id: 'units.cm', label: 'Units: Centimetres', group: 'Document', icon: 'units', when: hasDoc, run: () => setUnits('cm') },
  // sketch tools
  sketchTool('select', 'Select', 'select', ['q'], 'Q'),
  sketchTool('line', 'Line', 'line', ['l'], 'L', 'polyline segment'),
  sketchTool('rect', '2-Point Rectangle', 'rect', ['r'], 'R', 'box square'),
  sketchTool('centerRect', 'Center Rectangle', 'centerRect', ['shift+r'], 'Shift+R'),
  sketchTool('circle', 'Center Diameter Circle', 'circle', ['c'], 'C', 'round hole'),
  sketchTool('circle3', '3-Point Circle', 'circle3', ['shift+c'], 'Shift+C'),
  sketchTool('arc3', '3-Point Arc', 'arc3', ['a'], 'A'),
  sketchTool('arc', 'Center Point Arc', 'arc', ['shift+a'], 'Shift+A'),
  sketchTool('polygon', 'Polygon', 'polygon', ['shift+p'], 'Shift+P', 'hexagon'),
  sketchTool('slot', 'Center to Center Slot', 'slot', ['shift+s'], 'Shift+S'),
  sketchTool('spline', 'Fit Point Spline', 'spline', ['shift+l'], 'Shift+L', 'curve bezier'),
  sketchTool('point', 'Point', 'point', ['.'], '.'),
  sketchTool('dimension', 'Sketch Dimension', 'dimension', ['d'], 'D', 'measure size distance'),
  sketchTool('trim', 'Trim', 'trim', ['t'], 'T', 'cut delete segment'),
  sketchTool('extend', 'Extend', 'extend', ['shift+e'], 'Shift+E'),
  sketchTool('offset', 'Offset', 'offset', ['o'], 'O'),
  sketchTool('mirror', 'Mirror', 'mirror', ['m'], 'M', 'reflect'),
  sketchTool('pattern', 'Circular Pattern', 'patternCirc', undefined, undefined, 'array polar'),
  sketchTool('rpattern', 'Rectangular Pattern', 'patternRect', undefined, undefined, 'array grid'),
  sketchTool('fillet', 'Sketch Fillet', 'sketchFillet', ['shift+g'], 'Shift+G', 'round corner'),
  sketchTool('chamfer', 'Sketch Chamfer', 'sketchChamfer', undefined, undefined, 'bevel corner'),
  sketchTool('project', 'Project Geometry', 'project', ['p'], 'P', 'include reference edge'),
  { id: 'sketch.construction', label: 'Toggle Construction', group: 'Sketch', icon: 'construction', shortcut: 'X', keys: ['x'], when: inSketch, run: toggleConstruction },
  { id: 'sketch.finish', label: 'Finish Sketch', group: 'Sketch', icon: 'finish', shortcut: 'Ctrl+Enter', keys: ['ctrl+enter'], when: inSketch, run: finishSketch },
  { id: 'sketch.autoConstrain', label: 'Toggle Auto-Constrain', group: 'Sketch', icon: 'magnet', when: inSketch, run: () => setPrefs({ autoConstrain: !getState().prefs.autoConstrain }) },
  { id: 'sketch.snapGrid', label: 'Toggle Snap to Grid', group: 'Sketch', icon: 'grid', when: inSketch, run: () => setPrefs({ snapGrid: !getState().prefs.snapGrid }) },
  ...CONSTRAINTS.map(
    (c): Command => ({
      id: `constraint.${c.type}`,
      label: `${c.label} Constraint`,
      group: 'Constraints',
      icon: c.icon,
      keys: c.key ? [c.key] : undefined,
      shortcut: c.key?.toUpperCase(),
      when: inSketch,
      run: () => applyConstraint(c.type),
    }),
  ),
];

export const commandById = (id: string) => COMMANDS.find((c) => c.id === id);

export function runCommand(id: string) {
  const c = commandById(id);
  if (!c) return;
  if (c.when && !c.when(getState())) return;
  setState({ contextMenu: null, paletteOpen: false });
  c.run();
}

export function keyString(e: KeyboardEvent): string {
  const parts: string[] = [];
  if (e.ctrlKey || e.metaKey) parts.push('ctrl');
  if (e.altKey) parts.push('alt');
  let k = e.key.toLowerCase();
  if (k === ' ') k = 'space';
  if (k === 'esc') k = 'escape';
  // shifted symbols keep their glyph, letters record shift explicitly
  if (e.shiftKey && (k.length > 1 || /[a-z0-9]/.test(k))) parts.push('shift');
  parts.push(k);
  return parts.join('+');
}

export function handleGlobalKey(e: KeyboardEvent): boolean {
  const target = e.target as HTMLElement | null;
  const typing = !!target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable);
  const s = getState();
  if (!typing && viewport()?.handleKey(e)) return true;
  const ks = keyString(e);
  for (const c of COMMANDS) {
    if (!c.keys?.includes(ks)) continue;
    if (typing && !c.global) continue;
    if (c.when && !c.when(s)) continue;
    // single letters belong to the sketch tools while sketching and to model commands otherwise
    e.preventDefault();
    setState({ contextMenu: null });
    c.run();
    return true;
  }
  return false;
}
