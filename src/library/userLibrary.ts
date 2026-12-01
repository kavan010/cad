import { del, get, set } from 'idb-keyval';
import type { ComponentGeometry, ComponentOrigin } from '../doc/types';
import { libraryChanged, registerProvider } from './registry';
import type { ComponentFamily, ComponentProvider, ComponentSpec } from './types';

// ---------------------------------------------------------------------------
// "My parts": components saved by the user (from a placed component, a
// selection of bodies or an imported file). Stored in IndexedDB, exposed to
// the rest of the app as an ordinary component provider.
// ---------------------------------------------------------------------------

export interface StoredComponent {
  id: string;
  savedAt: number;
  spec: ComponentSpec;
  geometry: ComponentGeometry;
  origin: ComponentOrigin;
}

const INDEX = 'cadgod.mylib.index';
const itemKey = (id: string) => `cadgod.mylib.item:${id}`;

let items: StoredComponent[] = [];
let loaded = false;

function familyOf(c: StoredComponent, provider: string): ComponentFamily {
  const spec: ComponentSpec = { ...c.spec, ref: `${provider}:${c.id}` };
  return {
    id: c.id,
    name: spec.name,
    category: spec.category || 'My parts/Uncategorised',
    manufacturer: spec.manufacturer || 'You',
    mpn: spec.mpn || '',
    description: spec.description ?? '',
    tags: spec.tags ?? [],
    popularity: 0.5,
    build: () => spec,
    geometry: () => c.geometry,
  };
}

export const USER_PROVIDER: ComponentProvider = {
  id: 'user',
  name: 'My parts',
  description: 'Components you saved in this browser.',
  families: () => items.map((c) => familyOf(c, 'user')),
};

export async function loadUserLibrary(): Promise<void> {
  if (loaded) return;
  loaded = true;
  registerProvider(USER_PROVIDER);
  try {
    const ids = (await get<string[]>(INDEX)) ?? [];
    const all = await Promise.all(ids.map((id) => get<StoredComponent>(itemKey(id)).catch(() => undefined)));
    items = all.filter((x): x is StoredComponent => !!x && !!x.spec && !!x.geometry);
    libraryChanged();
  } catch {
    /* no IndexedDB (private mode): the library stays empty */
  }
}

export function userItems(): StoredComponent[] {
  return items;
}

export async function saveUserComponent(c: StoredComponent): Promise<void> {
  items = [c, ...items.filter((x) => x.id !== c.id)];
  await set(itemKey(c.id), c);
  await set(
    INDEX,
    items.map((x) => x.id),
  );
  libraryChanged();
}

export async function deleteUserComponent(id: string): Promise<void> {
  items = items.filter((x) => x.id !== id);
  await del(itemKey(id));
  await set(
    INDEX,
    items.map((x) => x.id),
  );
  libraryChanged();
}
