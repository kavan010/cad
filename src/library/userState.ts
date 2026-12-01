// Favourites and recently used components (per browser, localStorage).

const KEY = 'cadgod.library';

interface Saved {
  favorites: string[];
  recent: { key: string; variant?: Record<string, string | number>; at: number }[];
}

function load(): Saved {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(KEY) : null;
    const v = raw ? (JSON.parse(raw) as Partial<Saved>) : {};
    return { favorites: Array.isArray(v.favorites) ? v.favorites.filter((x) => typeof x === 'string') : [], recent: Array.isArray(v.recent) ? v.recent.filter((x) => x && typeof x.key === 'string') : [] };
  } catch {
    return { favorites: [], recent: [] };
  }
}

let state = load();
const listeners = new Set<() => void>();

function save() {
  try {
    localStorage.setItem(KEY, JSON.stringify(state));
  } catch {
    /* storage full or unavailable */
  }
  listeners.forEach((l) => l());
}

export function onLibraryUserChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

export const favorites = () => new Set(state.favorites);
export const isFavorite = (key: string) => state.favorites.includes(key);

export function toggleFavorite(key: string) {
  state = { ...state, favorites: isFavorite(key) ? state.favorites.filter((k) => k !== key) : [key, ...state.favorites] };
  save();
}

export function recent() {
  return state.recent;
}

export function addRecent(key: string, variant?: Record<string, string | number>) {
  const rest = state.recent.filter((r) => r.key !== key);
  state = { ...state, recent: [{ key, ...(variant && Object.keys(variant).length ? { variant } : {}), at: Date.now() }, ...rest].slice(0, 24) };
  save();
}

/** Ranking boost: favourites and recently used parts float up. */
export function boosts(): Map<string, number> {
  const m = new Map<string, number>();
  state.recent.forEach((r, i) => m.set(r.key, Math.max(0, 4 - i * 0.3)));
  for (const f of state.favorites) m.set(f, (m.get(f) ?? 0) + 3);
  return m;
}
