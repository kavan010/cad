import { uid } from '../core/ids';
import type { ComponentGeometry } from '../doc/types';
import { libraryChanged, registerProvider } from './registry';
import type { ComponentFamily, ComponentProvider, ComponentSpec } from './types';

// ---------------------------------------------------------------------------
// Community components: user submissions that a reviewer approved. Always
// labelled "Community" (never verified), with the submitter's sources/licence.
// ---------------------------------------------------------------------------

export interface CommunityItem {
  id: string;
  status: 'pending' | 'approved' | 'rejected';
  submittedAt: number;
  submitter: string;
  note: string;
  spec: ComponentSpec;
  geometry: ComponentGeometry;
  review?: { at: number; notes: string; status: string };
}

let items: CommunityItem[] = [];
let reachable: boolean | null = null;

/** Anonymous id of this browser (lets you see your own pending submissions). */
export function clientId(): string {
  try {
    let id = localStorage.getItem('cadgod.clientId');
    if (!id) {
      id = uid(16);
      localStorage.setItem('cadgod.clientId', id);
    }
    return id;
  } catch {
    return 'anonymous';
  }
}

const reviewToken = () => {
  try {
    return localStorage.getItem('cadgod.reviewToken') ?? '';
  } catch {
    return '';
  }
};
export const isReviewer = () => !!reviewToken();

function familyOf(c: CommunityItem): ComponentFamily {
  const spec: ComponentSpec = { ...c.spec, ref: `community:${c.id}`, verification: 'community' };
  const pending = c.status !== 'approved';
  return {
    id: c.id,
    name: pending ? `${spec.name} (pending review)` : spec.name,
    category: spec.category || 'Community/Uncategorised',
    manufacturer: spec.manufacturer || 'Community',
    mpn: spec.mpn || '',
    description: spec.description ?? '',
    tags: [...(spec.tags ?? []), 'community'],
    popularity: 0.4,
    build: () => spec,
    geometry: () => c.geometry,
  };
}

export const COMMUNITY_PROVIDER: ComponentProvider = {
  id: 'community',
  name: 'Community',
  description: 'Components contributed by CADGOD users and approved by a reviewer. Check the cited sources before manufacturing.',
  families: () => items.filter((c) => c.status !== 'rejected').map(familyOf),
};

export async function loadCommunityLibrary(): Promise<void> {
  registerProvider(COMMUNITY_PROVIDER);
  try {
    if (new URLSearchParams(location.search).has('local')) return;
    const r = await fetch(`/api/components?mine=${clientId()}`);
    if (!r.ok || !(r.headers.get('content-type') ?? '').includes('json')) throw new Error(String(r.status));
    items = ((await r.json()) as { components: CommunityItem[] }).components ?? [];
    reachable = true;
    libraryChanged();
  } catch {
    reachable = false;
  }
}

export const communityReachable = () => reachable;

export async function submitComponent(spec: ComponentSpec, geometry: ComponentGeometry, note: string): Promise<string> {
  const r = await fetch('/api/components', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ spec, geometry, note, submitter: clientId() }) });
  const body = (await r.json().catch(() => ({}))) as { id?: string; error?: string };
  if (!r.ok || !body.id) throw new Error(body.error ?? `Submission failed (${r.status})`);
  await loadCommunityLibrary();
  return body.id;
}

export async function reviewQueue(): Promise<CommunityItem[]> {
  const r = await fetch('/api/components?status=pending', { headers: { 'x-review-token': reviewToken() } });
  if (!r.ok) throw new Error(`Review queue unavailable (${r.status})`);
  return ((await r.json()) as { components: CommunityItem[] }).components;
}

export async function reviewComponent(id: string, status: 'approved' | 'rejected', notes: string): Promise<void> {
  const r = await fetch(`/api/components/${id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json', 'x-review-token': reviewToken() }, body: JSON.stringify({ status, notes }) });
  if (!r.ok) throw new Error(((await r.json().catch(() => ({}))) as { error?: string }).error ?? `Review failed (${r.status})`);
  await loadCommunityLibrary();
}
