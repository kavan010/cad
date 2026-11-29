import type { Frame, V2 } from '../../core/math';
import { evaluate, formatAngle, formatLength, type LengthUnit } from '../../core/units';
import { newId } from '../../sketch/edit';
import { addConstraintsSafe, snapPoint, type CandidateConstraint, type Snap } from '../../sketch/infer';
import type { SketchData } from '../../sketch/types';
import type { SketchCommitOptions } from '../../state/sketch';
import type { SketchToolId } from '../../state/store';
import type { HudField } from '../../viewport/overlay';
import type { SketchPreview } from '../../viewport/sketchView';
import type { SelItem } from '../../state/store';

// Base class and host interface for interactive sketch tools.

export interface SkPtr {
  raw: V2;
  screen: [number, number];
  wpp: number;
  shift: boolean;
  ctrl: boolean;
  alt: boolean;
  button: number;
}

export interface ToolHost {
  data(): SketchData;
  commit(label: string, recipe: (sk: SketchData) => void, opts?: SketchCommitOptions): SketchData | null;
  gridStep(): number | null;
  autoConstrain(): boolean;
  units(): LengthUnit;
  frame(): Frame;
  selection(): string[];
  setSelection(ids: string[]): void;
  done(): void;
  redraw(): void;
  toast(text: string, kind?: 'info' | 'warn' | 'error' | 'success'): void;
  hint(text: string): void;
  toScreen(p: V2): [number, number];
  /** 3D pick under the cursor (project tool). */
  pick3d(screen: [number, number]): SelItem | null;
  editDimension(id: string): void;
}

export abstract class SketchTool {
  abstract readonly id: SketchToolId;
  /** Show 3D picking (project tool). */
  readonly wants3d: boolean = false;
  constructor(protected host: ToolHost) {}
  move(_e: SkPtr): void {}
  down(_e: SkPtr): void {}
  up(_e: SkPtr): void {}
  dblclick(_e: SkPtr): void {}
  /** Esc: return true when the tool reset an operation in progress. */
  cancel(): boolean {
    return false;
  }
  key(_e: KeyboardEvent): boolean {
    return false;
  }
  preview(): SketchPreview | null {
    return null;
  }
  hud(): HudField[] | null {
    return null;
  }
  applyHud(_values: Record<string, string>, _finish: boolean): void {}
  hint(): string {
    return '';
  }
  /** Right click inside the tool: true if consumed. */
  context(): boolean {
    return this.cancel();
  }

  protected snap(e: SkPtr, exclude?: ReadonlySet<string>): Snap {
    return snapPoint(this.host.data(), e.raw, 9 * e.wpp, { exclude, grid: this.host.gridStep() });
  }

  protected fmtLen(v: number) {
    return formatLength(v, this.host.units(), false);
  }
  protected fmtAng(v: number) {
    return formatAngle(v, false);
  }

  protected parseLen(text: string | undefined): number | null {
    if (text === undefined || !text.trim()) return null;
    const r = evaluate(text, 'length', this.host.units());
    if (!r.ok) {
      this.host.toast(r.error ?? 'Invalid value', 'warn');
      return null;
    }
    return r.value;
  }
  protected parseAng(text: string | undefined): number | null {
    if (text === undefined || !text.trim()) return null;
    const r = evaluate(text, 'angle', this.host.units());
    if (!r.ok) {
      this.host.toast(r.error ?? 'Invalid value', 'warn');
      return null;
    }
    return r.value;
  }
  protected parseCount(text: string | undefined): number | null {
    if (text === undefined || !text.trim()) return null;
    const r = evaluate(text, 'count', this.host.units());
    return r.ok ? r.value : null;
  }

  /** Add inferred constraints (only when auto-constrain is on), plus structural ones. */
  protected constrain(sk: SketchData, structural: (CandidateConstraint | null)[], inferred: (CandidateConstraint | null)[]) {
    const list = [...structural, ...(this.host.autoConstrain() ? inferred : [])];
    return addConstraintsSafe(sk, list, (s) => newId(s, 'k'));
  }
}

export const snapPreview = (s: Snap | null | undefined): SketchPreview['snap'] =>
  s && s.kind !== 'free' && s.kind !== 'align' && s.kind !== 'grid' ? { p: s.p, kind: s.kind } : null;
