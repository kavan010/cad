import { del, get, set } from 'idb-keyval';
import type { CadDocument } from '../doc/types';

// Local persistence: documents live in IndexedDB; a small index keeps the
// recent-documents list with thumbnails.

export interface RecentEntry {
  id: string;
  name: string;
  modified: number;
  thumb?: string;
  features: number;
}

const RECENT_KEY = 'cadgod.recent';

export async function listRecent(): Promise<RecentEntry[]> {
  try {
    const r = (await get<RecentEntry[]>(RECENT_KEY)) ?? [];
    if (!Array.isArray(r)) return [];
    // tolerate entries written by older versions
    return r
      .filter((x) => x && typeof x.id === 'string')
      .map((x) => ({ ...x, name: typeof x.name === 'string' ? x.name : 'Untitled', modified: Number(x.modified) || 0, features: Number(x.features) || 0 }))
      .sort((a, b) => b.modified - a.modified);
  } catch {
    return [];
  }
}

export async function saveDocument(doc: CadDocument, thumb?: string): Promise<void> {
  await set('doc:' + doc.id, doc);
  const recent = await listRecent();
  const prev = recent.find((r) => r.id === doc.id);
  const entry: RecentEntry = { id: doc.id, name: doc.name, modified: doc.modified, thumb: thumb ?? prev?.thumb, features: doc.features.length };
  await set(RECENT_KEY, [entry, ...recent.filter((r) => r.id !== doc.id)].slice(0, 40));
}

export async function loadDocument(id: string): Promise<CadDocument | null> {
  const d = await get<CadDocument>('doc:' + id);
  return d ? migrate(d) : null;
}

export async function deleteDocument(id: string): Promise<void> {
  await del('doc:' + id);
  const recent = await listRecent();
  await set(
    RECENT_KEY,
    recent.filter((r) => r.id !== id),
  );
}

export function migrate(d: CadDocument): CadDocument {
  return {
    ...d,
    schema: 1,
    bodies: d.bodies ?? {},
    counters: d.counters ?? {},
    marker: d.marker ?? null,
    originVisible: d.originVisible ?? true,
  };
}

export function validateDocument(x: unknown): CadDocument {
  const d = x as CadDocument;
  if (!d || typeof d !== 'object' || d.schema !== 1 || !Array.isArray(d.features) || typeof d.id !== 'string') {
    throw new Error('This file is not a CADGOD design');
  }
  return migrate(d);
}

export function downloadBlob(data: BlobPart, name: string, mime: string) {
  const blob = new Blob([data], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

export function safeFileName(name: string) {
  return name.replace(/[^\w\- .()]+/g, '_').trim() || 'design';
}
