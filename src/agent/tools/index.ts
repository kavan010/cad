import type { V3 } from '../../core/math';
import { TOOL_BY_NAME } from '../spec';
import { analyseBody, DEFAULT_MIN_WALL, type Process } from '../dfm';
import { awaitRegen, isCurrent, regen, resolveBodyIds, ToolError } from '../cad';
import { validateInput } from '../validate';
import * as A from './assembly';
import * as I from './inspect';
import * as M from './model';
import * as S from './sketch';
import type { ToolContext, ToolFn, ToolOutput } from './types';

const manufacturingCheck: ToolFn = async (input) => {
  if (!isCurrent()) await awaitRegen();
  const process = input.process as Process;
  if (!(process in DEFAULT_MIN_WALL)) throw new ToolError('process must be fdm, sla, cnc or injection');
  const rg = regen();
  // default: the bodies the user designed (purchased components are not manufactured here)
  const ids = input.bodies ? resolveBodyIds(input.bodies) : rg.bodies.filter((b) => !b.hidden && !b.comp).map((b) => b.id);
  if (!ids.length) throw new ToolError('No bodies to check (purchased components are skipped by default; pass bodies explicitly)');
  const bodies = rg.bodies.filter((b) => ids.includes(b.id));
  const minWall = typeof input.min_wall === 'number' && input.min_wall > 0 ? input.min_wall : DEFAULT_MIN_WALL[process];
  const buildVolume = (Array.isArray(input.build_volume) && input.build_volume.length === 3 ? input.build_volume : [256, 256, 256]) as V3;
  const plateZ = Math.min(...bodies.map((b) => b.bbox[0][2]));
  const reports = [];
  for (const b of bodies) {
    reports.push(analyseBody(b.mesh, { id: b.id, name: b.name, volume: b.volume, bbox: b.bbox }, process, { minWall, buildVolume, plateZ }));
    await new Promise((r) => setTimeout(r, 0));
  }
  const all = reports.flatMap((r) => r.findings);
  const errors = all.filter((f) => f.severity === 'error').length;
  const warnings = all.filter((f) => f.severity === 'warning').length;
  return {
    result: { process, min_wall: minWall, ...(process === 'fdm' || process === 'sla' ? { build_volume: buildVolume, orientation: 'as modelled, Z up' } : {}), bodies: reports, note: 'Face indices refer to inspect_body of each body. Wall thickness is sampled by inward ray casting on the tessellation (±0.05 mm).' },
    summary: `${process.toUpperCase()}: ${errors} error${errors === 1 ? '' : 's'}, ${warnings} warning${warnings === 1 ? '' : 's'} on ${reports.length} bod${reports.length === 1 ? 'y' : 'ies'}`,
  };
};

const EXECUTORS: Record<string, ToolFn> = {
  update_plan: I.updatePlan,
  get_document: I.getDocument,
  get_selection: I.getSelection,
  inspect_body: I.inspectBody,
  inspect_feature: I.inspectFeature,
  inspect_sketch: I.inspectSketch,
  measure: I.measure,
  check_interference: I.checkInterference,
  measure_clearance: I.measureClearance,
  validate_design: I.validateDesign,
  view_model: I.viewModel,
  manufacturing_check: manufacturingCheck,
  search_library: A.searchLibrary,
  get_library_part: A.getLibraryPart,
  insert_component: A.insertComponent,
  create_part_model: A.createPartModel,
  import_cad_url: A.importCadUrl,
  import_attachment: A.importAttachment,
  get_component: A.getComponent,
  transform_component: A.transformComponent,
  align: A.align,
  create_joint: A.createJoint,
  create_assembly: A.createAssembly,
  create_sketch: S.createSketch,
  sketch_add: S.sketchAdd,
  sketch_constrain: S.sketchConstrain,
  sketch_modify: S.sketchModify,
  extrude: M.extrude,
  revolve: M.revolve,
  hole: M.hole,
  fillet: M.fillet,
  chamfer: M.chamfer,
  shell: M.shell,
  press_pull: M.pressPull,
  mirror: M.mirror,
  pattern: M.pattern,
  combine: M.combine,
  move_bodies: M.moveBodies,
  offset_plane: M.offsetPlane,
  create_solid: M.createSolid,
  loft: M.loft,
  sweep: M.sweep,
  edit_feature: M.editFeature,
  delete_features: M.deleteFeatures,
  set_appearance: M.setAppearance,
};

export const toolNames = () => Object.keys(EXECUTORS);

export interface ExecResult {
  ok: boolean;
  output?: ToolOutput;
  error?: string;
}

/** Validate and run one tool call against the live document. */
export async function executeTool(name: string, input: unknown, ctx: ToolContext, opts: { readOnly: boolean }): Promise<ExecResult> {
  const def = TOOL_BY_NAME.get(name);
  const fn = EXECUTORS[name];
  if (!def || !fn) return { ok: false, error: `Unknown tool "${name}"` };
  if (input && typeof input === 'object' && 'INVALID_JSON' in (input as object)) return { ok: false, error: 'The tool input was not valid JSON; send it again.' };
  const problems = validateInput(def.input_schema, input);
  if (problems.length) return { ok: false, error: `Invalid input for ${name}: ${problems.slice(0, 6).join('; ')}` };
  if (def.mutates && opts.readOnly) return { ok: false, error: 'Ask mode is on: the design must not be modified. Answer using inspection tools only, or tell the user to switch to Agent mode.' };
  try {
    const output = await fn(input as Record<string, unknown>, ctx);
    return { ok: true, output };
  } catch (e) {
    if (ctx.signal.aborted) return { ok: false, error: 'Interrupted by the user' };
    const msg = e instanceof ToolError ? e.message : `Internal error: ${e instanceof Error ? e.message : String(e)}`;
    if (!(e instanceof ToolError)) console.error('[agent tool]', name, e);
    return { ok: false, error: msg };
  }
}
