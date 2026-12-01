import { hashString } from '../core/ids';
import { makeImport } from '../doc/factory';
import { newDocument } from '../doc/factory';
import { importDxf, sketchToDxf } from '../sketch/dxf';
import { commit, openDocument, requestFitOnNextRegen, saveNow, scheduleRegen } from './doc';
import { downloadBlob, safeFileName } from './persist';
import { sketchCommit, sketchData } from './sketch';
import { getState, toast } from './store';

// File exchange: STEP import (as a parametric Import feature), DXF in/out for sketches.

/** Imported data lives in the document; keep it within what the cloud accepts. */
const MAX_IMPORT = 3.5 * 1024 * 1024;

function pickFile(accept: string): Promise<File | null> {
  return new Promise((resolve) => {
    const inp = document.createElement('input');
    inp.type = 'file';
    inp.accept = accept;
    inp.onchange = () => resolve(inp.files?.[0] ?? null);
    inp.click();
  });
}

async function readStep(f: File): Promise<string | null> {
  if (f.size > MAX_IMPORT) {
    toast(`${f.name} is ${(f.size / 1048576).toFixed(1)} MB; the import limit is 3.5 MB`, 'error', 6000);
    return null;
  }
  const text = await f.text();
  if (!text.includes('ISO-10303-21')) {
    toast(`${f.name} is not a STEP file`, 'error', 5000);
    return null;
  }
  return text;
}

/** Insert a STEP file into the current design. */
export async function insertStep(file?: File) {
  const f = file ?? (await pickFile('.step,.stp'));
  if (!f || !getState().doc) return;
  const text = await readStep(f);
  if (!text) return;
  commit(`Import ${f.name}`, (d) => {
    const feat = makeImport(d as never, f.name, text, hashString(text));
    const at = d.marker === null ? d.features.length : d.marker;
    d.features.splice(at, 0, feat as never);
    if (d.marker !== null) d.marker = at + 1;
  });
  scheduleRegen();
  requestFitOnNextRegen();
  toast(`Imported ${f.name}`, 'success');
}

/** Open a STEP file as a new design. */
export async function openStepAsDesign(f: File) {
  const text = await readStep(f);
  if (!text) return;
  const name = f.name.replace(/\.[^.]+$/, '') || 'Imported design';
  const doc = newDocument(name, getState().doc?.units ?? 'mm');
  doc.features.push(makeImport(doc, f.name, text, hashString(text)));
  openDocument(doc);
  await saveNow();
  toast(`Opened ${f.name}`, 'success');
}

export async function importDxfIntoSketch() {
  if (!getState().sketch) {
    toast('Open a sketch first: DXF geometry is added to the active sketch', 'info', 4000);
    return;
  }
  const f = await pickFile('.dxf');
  if (!f) return;
  try {
    const text = await f.text();
    let summary = '';
    sketchCommit(`Insert ${f.name}`, (sk) => {
      const r = importDxf(sk, text);
      const parts = [r.lines && `${r.lines} lines`, r.arcs && `${r.arcs} arcs`, r.circles && `${r.circles} circles`, r.splines && `${r.splines} splines`, r.points && `${r.points} points`].filter(Boolean);
      const skipped = Object.entries(r.skipped).map(([k, n]) => `${n} ${k}`);
      summary = `Inserted ${parts.join(', ') || 'nothing'}${r.scale !== 1 ? ` (scaled ×${r.scale})` : ''}${skipped.length ? `; skipped ${skipped.join(', ')}` : ''}`;
    });
    toast(summary, 'success', 5000);
  } catch (e) {
    toast(e instanceof Error ? e.message : 'Could not read the DXF file', 'error', 5000);
  }
}

export function exportSketchDxf(sketchId?: string) {
  const s = getState();
  const id = sketchId ?? s.sketch?.id ?? (s.selection.find((x) => x.kind === 'sketch') as { sketch: string } | undefined)?.sketch;
  const f = s.doc?.features.find((x) => x.id === id);
  if (!f || f.type !== 'sketch') {
    toast('Open or select a sketch to export as DXF', 'info', 4000);
    return;
  }
  const data = s.sketch?.id === f.id ? (sketchData() ?? f.data) : f.data;
  downloadBlob(sketchToDxf(data), `${safeFileName(`${s.doc!.name} ${f.name}`)}.dxf`, 'image/vnd.dxf');
  toast(`Exported ${f.name} as DXF`, 'success');
}
