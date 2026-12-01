import type { Placement } from '../core/xform';
import { makeComponent } from '../doc/factory';
import type { CadDocument, ComponentFeature } from '../doc/types';
import { cleanVariant, geometryFor, specFor, type LibEntry } from './registry';

// Building component features from library entries (pure; used by the UI,
// the clipboard and tests).

export function componentFromEntry(doc: CadDocument, e: LibEntry, variant?: Record<string, string | number>, placement?: Placement, parent: string | null = null): ComponentFeature {
  const v = cleanVariant(e.family, variant);
  const spec = specFor(e, v);
  return makeComponent(doc, {
    spec,
    origin: { kind: 'library', provider: e.provider.id, family: e.family.id, ...(Object.keys(v).length ? { variant: v } : {}) },
    geometry: geometryFor(e, v),
    placement,
    parent,
  });
}
