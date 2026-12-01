import { stableStringify } from '../core/ids';
import type { ComponentGeometry } from '../doc/types';
import { ELECTRONICS } from './catalog/electronics';
import { HARDWARE } from './catalog/hardware';
import { MOTION } from './catalog/motion';
import type { ComponentFamily, ComponentProvider, ComponentSpec } from './types';

// ---------------------------------------------------------------------------
// Provider-independent component registry. Providers contribute families
// (parametric generators or stored snapshots); everything else in the app
// (search, insertion, previews) talks to the registry only.
// ---------------------------------------------------------------------------

export interface LibEntry {
  /** "<provider>:<family id>" */
  key: string;
  provider: ComponentProvider;
  family: ComponentFamily;
}

export const BUILTIN: ComponentProvider = {
  id: 'builtin',
  name: 'CADGOD library',
  description: 'Components generated from manufacturer drawings and published standards (every dimension cites its source).',
  families: () => [...ELECTRONICS, ...MOTION, ...HARDWARE],
};

const providers: ComponentProvider[] = [BUILTIN];
const listeners = new Set<() => void>();
let entryCache: LibEntry[] | null = null;
let generation = 0;

export function registerProvider(p: ComponentProvider) {
  const i = providers.findIndex((x) => x.id === p.id);
  if (i >= 0) providers[i] = p;
  else providers.push(p);
  libraryChanged();
}

/** Call when a provider's families changed (user saved a part, community list loaded). */
export function libraryChanged() {
  entryCache = null;
  specCache.clear();
  generation++;
  listeners.forEach((l) => l());
}

export function onLibraryChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

export const libraryGeneration = () => generation;

export function getProviders(): ComponentProvider[] {
  return providers;
}

export function entries(): LibEntry[] {
  if (!entryCache) entryCache = providers.flatMap((p) => p.families().map((family) => ({ key: `${p.id}:${family.id}`, provider: p, family })));
  return entryCache;
}

export function entry(key: string): LibEntry | undefined {
  return entries().find((e) => e.key === key);
}

export function defaultVariant(f: ComponentFamily): Record<string, string | number> {
  const v: Record<string, string | number> = {};
  for (const p of f.params ?? []) v[p.key] = p.default;
  return v;
}

/** Normalise a variant to the family's options (unknown keys dropped). */
export function cleanVariant(f: ComponentFamily, v: Record<string, string | number> | undefined): Record<string, string | number> {
  const out = defaultVariant(f);
  for (const p of f.params ?? []) {
    const val = v?.[p.key];
    if (val === undefined) continue;
    const hit = p.options.find((o) => String(o) === String(val));
    if (hit !== undefined) out[p.key] = hit;
  }
  return out;
}

const specCache = new Map<string, ComponentSpec>();

export function specFor(e: LibEntry, variant?: Record<string, string | number>): ComponentSpec {
  const v = cleanVariant(e.family, variant);
  const k = e.key + '|' + stableStringify(v);
  let s = specCache.get(k);
  if (!s) {
    s = e.family.build(v);
    if (!s.variant && Object.keys(v).length) s = { ...s, variant: v };
    specCache.set(k, s);
  }
  return s;
}

export function geometryFor(e: LibEntry, variant?: Record<string, string | number>): ComponentGeometry {
  return e.family.geometry?.(cleanVariant(e.family, variant)) ?? { kind: 'recipe' };
}

/** Top-level categories (first path segment) in catalogue order. */
export function categories(): { path: string; count: number }[] {
  const out = new Map<string, number>();
  for (const e of entries()) {
    const parts = e.family.category.split('/');
    for (let i = 1; i <= parts.length; i++) {
      const p = parts.slice(0, i).join('/');
      out.set(p, (out.get(p) ?? 0) + 1);
    }
  }
  return [...out.entries()].map(([path, count]) => ({ path, count }));
}
