import type { CadDocument } from '../doc/types';
import { migrate } from './persist';

// Public project gallery (Supabase Storage behind /api/projects).
// Everyone sees and can open everyone's projects; accounts come later.

export interface CloudMeta {
  id: string;
  name: string;
  modified: number;
  features: number;
  thumb?: string;
}

let available: boolean | null = null;
// ?local keeps a browser session out of the public gallery (used by tests)
let localOnly = false;
try {
  if (new URLSearchParams(location.search).has('local')) sessionStorage.setItem('cadgod.local', '1');
  localOnly = !!sessionStorage.getItem('cadgod.local');
} catch {
  /* not in a browser */
}

export function cloudAvailable() {
  return available !== false && !localOnly;
}

async function req<T>(path: string, init?: RequestInit): Promise<T> {
  const r = await fetch(`/api/projects${path}`, { ...init, headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) } });
  const ct = r.headers.get('content-type') ?? '';
  if (!ct.includes('application/json')) {
    available = false;
    throw new Error('Cloud storage is not reachable');
  }
  const body = (await r.json()) as T & { error?: string };
  if (!r.ok) {
    if (r.status === 503) available = false;
    throw new Error(body.error ?? `Request failed (${r.status})`);
  }
  available = true;
  return body;
}

export async function cloudList(): Promise<CloudMeta[] | null> {
  try {
    return (await req<{ projects: CloudMeta[] }>('')).projects;
  } catch {
    return null;
  }
}

export async function cloudLoad(id: string): Promise<CadDocument | null> {
  try {
    return migrate(await req<CadDocument>(`/${id}`));
  } catch {
    return null;
  }
}

export async function cloudSave(doc: CadDocument, thumb?: string): Promise<boolean> {
  if (available === false || localOnly) return false;
  try {
    await req(`/${doc.id}`, { method: 'PUT', body: JSON.stringify({ doc, thumb }) });
    return true;
  } catch {
    return false;
  }
}

export async function cloudDelete(id: string): Promise<boolean> {
  try {
    await req(`/${id}`, { method: 'DELETE' });
    return true;
  } catch {
    return false;
  }
}
