import type { V3 } from '../core/math';
import { GLYPHS } from './glyphs';

// HTML overlay above the canvas: dimension labels, constraint glyphs and the
// heads-up numeric input used while drawing.

export type OverlayState = 'normal' | 'hover' | 'select' | 'conflict';

export interface OverlayDim {
  id: string;
  pos: V3;
  text: string;
  driven: boolean;
  state: OverlayState;
}

export interface OverlayGlyph {
  key: string;
  cid: string;
  type: string;
  pos: V3;
  offset: [number, number];
  state: OverlayState;
}

export interface HudField {
  key: string;
  label: string;
  value: string;
  locked: boolean;
}

export interface HudSpec {
  fields: HudField[];
  x: number;
  y: number;
}

export interface OverlayHandlers {
  hover(id: string | null): void;
  click(id: string, additive: boolean): void;
  editDim(id: string): void;
  dragDimStart(id: string, ev: PointerEvent): void;
  hudCommit(values: Record<string, string>, finish: boolean): void;
  hudCancel(): void;
}

type Projector = (p: V3) => { x: number; y: number; behind: boolean };

export class SketchOverlay {
  readonly root: HTMLDivElement;
  private dimEls = new Map<string, HTMLDivElement>();
  private glyphEls = new Map<string, HTMLDivElement>();
  private dims: OverlayDim[] = [];
  private glyphs: OverlayGlyph[] = [];
  private editor: { id: string; el: HTMLInputElement } | null = null;
  private hud: HTMLDivElement;
  private hudSpec: HudSpec | null = null;
  private hudInputs = new Map<string, HTMLInputElement>();
  private hudDirty = new Set<string>();

  constructor(container: HTMLElement, private h: OverlayHandlers) {
    this.root = document.createElement('div');
    this.root.className = 'vp-overlay';
    container.appendChild(this.root);
    this.hud = document.createElement('div');
    this.hud.className = 'hud';
    this.hud.style.display = 'none';
    this.root.appendChild(this.hud);
  }

  setItems(dims: OverlayDim[], glyphs: OverlayGlyph[], project: Projector) {
    this.dims = dims;
    this.glyphs = glyphs;
    const seenD = new Set<string>();
    for (const d of dims) {
      seenD.add(d.id);
      let el = this.dimEls.get(d.id);
      if (!el) {
        el = document.createElement('div');
        el.className = 'dim-label';
        const id = d.id;
        el.addEventListener('pointerenter', () => this.h.hover(id));
        el.addEventListener('pointerleave', () => this.h.hover(null));
        el.addEventListener('pointerdown', (ev) => {
          if (ev.button !== 0) return;
          ev.stopPropagation();
          this.h.dragDimStart(id, ev);
        });
        el.addEventListener('click', (ev) => {
          ev.stopPropagation();
          this.h.click(id, ev.shiftKey || ev.ctrlKey || ev.metaKey);
        });
        el.addEventListener('dblclick', (ev) => {
          ev.stopPropagation();
          this.h.editDim(id);
        });
        this.root.appendChild(el);
        this.dimEls.set(d.id, el);
      }
      const text = d.driven ? `(${d.text})` : d.text;
      if (el.textContent !== text) el.textContent = text;
      // preview ("ghost") labels follow the cursor and must never catch clicks
      if (d.id.startsWith('__')) el.style.pointerEvents = 'none';
      el.dataset.state = d.state;
      el.classList.toggle('driven', d.driven);
    }
    for (const [id, el] of this.dimEls) {
      if (!seenD.has(id)) {
        el.remove();
        this.dimEls.delete(id);
      }
    }
    const seenG = new Set<string>();
    for (const g of glyphs) {
      seenG.add(g.key);
      let el = this.glyphEls.get(g.key);
      if (!el) {
        el = document.createElement('div');
        el.className = 'cglyph';
        el.innerHTML = GLYPHS[g.type] ?? GLYPHS.coincident;
        const cid = g.cid;
        el.addEventListener('pointerenter', () => this.h.hover(cid));
        el.addEventListener('pointerleave', () => this.h.hover(null));
        el.addEventListener('pointerdown', (ev) => ev.stopPropagation());
        el.addEventListener('click', (ev) => {
          ev.stopPropagation();
          this.h.click(cid, ev.shiftKey || ev.ctrlKey || ev.metaKey);
        });
        el.title = g.type;
        this.root.appendChild(el);
        this.glyphEls.set(g.key, el);
      }
      el.dataset.state = g.state;
    }
    for (const [k, el] of this.glyphEls) {
      if (!seenG.has(k)) {
        el.remove();
        this.glyphEls.delete(k);
      }
    }
    this.updatePositions(project);
  }

  updatePositions(project: Projector) {
    for (const d of this.dims) {
      const el = this.dimEls.get(d.id);
      if (!el) continue;
      const p = project(d.pos);
      el.style.transform = `translate(${p.x}px, ${p.y}px) translate(-50%, -50%)`;
      el.style.visibility = p.behind ? 'hidden' : 'visible';
      if (this.editor?.id === d.id) {
        this.editor.el.style.transform = el.style.transform;
      }
    }
    for (const g of this.glyphs) {
      const el = this.glyphEls.get(g.key);
      if (!el) continue;
      const p = project(g.pos);
      el.style.transform = `translate(${p.x + g.offset[0]}px, ${p.y + g.offset[1]}px) translate(-50%, -50%)`;
      el.style.visibility = p.behind ? 'hidden' : 'visible';
    }
  }

  clear() {
    for (const el of this.dimEls.values()) el.remove();
    for (const el of this.glyphEls.values()) el.remove();
    this.dimEls.clear();
    this.glyphEls.clear();
    this.dims = [];
    this.glyphs = [];
    this.closeEditor();
    this.setHud(null);
  }

  // ---------- inline dimension editor ----------

  openEditor(id: string, initial: string, onCommit: (text: string) => boolean, onClose: () => void) {
    this.closeEditor();
    const label = this.dimEls.get(id);
    const el = document.createElement('input');
    el.className = 'dim-editor';
    el.value = initial;
    el.spellcheck = false;
    if (label) el.style.transform = label.style.transform;
    const finish = (commit: boolean) => {
      if (!this.editor || this.editor.el !== el) return;
      if (commit && !onCommit(el.value)) {
        el.classList.add('invalid');
        el.select();
        return;
      }
      this.closeEditor();
      onClose();
    };
    el.addEventListener('keydown', (ev) => {
      ev.stopPropagation();
      if (ev.key === 'Enter') finish(true);
      else if (ev.key === 'Escape') finish(false);
    });
    el.addEventListener('input', () => el.classList.remove('invalid'));
    el.addEventListener('blur', () => setTimeout(() => finish(false), 0));
    el.addEventListener('pointerdown', (ev) => ev.stopPropagation());
    this.root.appendChild(el);
    this.editor = { id, el };
    requestAnimationFrame(() => {
      el.focus();
      el.select();
    });
  }

  closeEditor() {
    if (this.editor) {
      this.editor.el.remove();
      this.editor = null;
    }
  }

  get editing() {
    return !!this.editor;
  }

  // ---------- heads-up numeric input ----------

  setHud(spec: HudSpec | null) {
    if (!spec || !spec.fields.length) {
      this.hudSpec = null;
      this.hud.style.display = 'none';
      this.hudInputs.clear();
      this.hud.innerHTML = '';
      this.hudDirty.clear();
      return;
    }
    const keys = spec.fields.map((f) => f.key).join(',');
    const prevKeys = this.hudSpec?.fields.map((f) => f.key).join(',');
    this.hudSpec = spec;
    if (keys !== prevKeys) {
      this.hud.innerHTML = '';
      this.hudInputs.clear();
      this.hudDirty.clear();
      for (const f of spec.fields) {
        const wrap = document.createElement('label');
        wrap.className = 'hud-field';
        const lab = document.createElement('span');
        lab.textContent = f.label;
        const inp = document.createElement('input');
        inp.spellcheck = false;
        inp.addEventListener('pointerdown', (ev) => ev.stopPropagation());
        inp.addEventListener('input', () => this.hudDirty.add(f.key));
        inp.addEventListener('keydown', (ev) => this.onHudKey(ev, f.key));
        wrap.append(lab, inp);
        this.hud.appendChild(wrap);
        this.hudInputs.set(f.key, inp);
      }
    }
    for (const f of spec.fields) {
      const inp = this.hudInputs.get(f.key)!;
      if (!this.hudDirty.has(f.key) && document.activeElement !== inp) inp.value = f.value;
      inp.classList.toggle('locked', f.locked);
    }
    this.hud.style.display = 'flex';
    this.hud.style.transform = `translate(${spec.x + 18}px, ${spec.y + 18}px)`;
  }

  get hudActive() {
    return !!this.hudSpec;
  }

  /** Start typing into the first HUD field (called when a digit is pressed). */
  focusHud(initial?: string) {
    const first = this.hudSpec?.fields[0];
    if (!first) return false;
    const inp = this.hudInputs.get(first.key)!;
    inp.focus();
    if (initial !== undefined) {
      inp.value = initial;
      this.hudDirty.add(first.key);
    } else inp.select();
    return true;
  }

  private hudValues(): Record<string, string> {
    const out: Record<string, string> = {};
    for (const [k, inp] of this.hudInputs) if (this.hudDirty.has(k)) out[k] = inp.value;
    return out;
  }

  private onHudKey(ev: KeyboardEvent, key: string) {
    ev.stopPropagation();
    if (ev.key === 'Tab') {
      ev.preventDefault();
      const keys = [...this.hudInputs.keys()];
      const i = keys.indexOf(key);
      const next = this.hudInputs.get(keys[(i + (ev.shiftKey ? keys.length - 1 : 1)) % keys.length])!;
      // lock the value typed so far
      this.h.hudCommit(this.hudValues(), false);
      next.focus();
      next.select();
    } else if (ev.key === 'Enter') {
      ev.preventDefault();
      const vals = this.hudValues();
      this.hudDirty.clear();
      (document.activeElement as HTMLElement | null)?.blur();
      this.h.hudCommit(vals, true);
    } else if (ev.key === 'Escape') {
      ev.preventDefault();
      this.hudDirty.clear();
      (document.activeElement as HTMLElement | null)?.blur();
      this.h.hudCancel();
    }
  }

  resetHudInputs() {
    this.hudDirty.clear();
  }
}
