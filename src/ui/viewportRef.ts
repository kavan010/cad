import type { Viewport } from '../viewport/Viewport';

let vp: Viewport | null = null;
export const setViewport = (v: Viewport | null) => {
  vp = v;
};
export const viewport = () => vp;
