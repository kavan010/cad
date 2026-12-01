import { cross3, dot3, norm3, scale3, sub3, type V3 } from '../core/math';
import { mApply, type M34 } from '../core/xform';

// ---------------------------------------------------------------------------
// Interactive placement: seat a component's chosen side on a surface.
// ---------------------------------------------------------------------------

/** Which local direction faces the surface, with a perpendicular "forward" axis. */
export const BASES: { down: V3; forward: V3; label: string }[] = [
  { down: [0, 0, -1], forward: [1, 0, 0], label: 'Bottom (−Z) down' },
  { down: [0, -1, 0], forward: [1, 0, 0], label: 'Front (−Y) down' },
  { down: [-1, 0, 0], forward: [0, 1, 0], label: 'Left (−X) down' },
  { down: [0, 0, 1], forward: [1, 0, 0], label: 'Top (+Z) down' },
  { down: [0, 1, 0], forward: [1, 0, 0], label: 'Back (+Y) down' },
  { down: [1, 0, 0], forward: [0, 1, 0], label: 'Right (+X) down' },
];

/** A direction in the plane perpendicular to n (world X projected, or Y when n ~ X). */
function planeForward(n: V3): V3 {
  const ref: V3 = Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  return norm3(sub3(ref, scale3(n, dot3(ref, n))));
}

function rotAbout(v: V3, n: V3, ang: number): V3 {
  const c = Math.cos(ang),
    s = Math.sin(ang);
  const k = cross3(n, v);
  const d = dot3(n, v);
  return [v[0] * c + k[0] * s + n[0] * d * (1 - c), v[1] * c + k[1] * s + n[1] * d * (1 - c), v[2] * c + k[2] * s + n[2] * d * (1 - c)];
}

/**
 * Transform that puts the centre of the component's `base` side (of its local
 * bounding box) at `point`, with that side facing into the surface of normal
 * `normal`, turned by `spin` quarter turns (plus `angle` radians) about the normal.
 */
export function seatTransform(bbox: [V3, V3], base: number, spin: number, point: V3, normal: V3, angle = 0): M34 {
  const b = BASES[((base % BASES.length) + BASES.length) % BASES.length];
  const n = norm3(normal);
  // local orthonormal basis (forward, side, up)
  const uL = scale3(b.down, -1);
  const fL = b.forward;
  const sL = cross3(uL, fL);
  // world basis
  const fW = rotAbout(planeForward(n), n, (spin * Math.PI) / 2 + angle);
  const sW = cross3(n, fW);
  // R maps fL->fW, sL->sW, uL->n : R = W * L^T
  const W = [fW, sW, n];
  const L = [fL, sL, uL];
  const R: number[] = [];
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) R.push(W[0][r] * L[0][c] + W[1][r] * L[1][c] + W[2][r] * L[2][c]);
  // anchor: centre of the base side of the local bbox
  const ctr: V3 = [(bbox[0][0] + bbox[1][0]) / 2, (bbox[0][1] + bbox[1][1]) / 2, (bbox[0][2] + bbox[1][2]) / 2];
  const half: V3 = [(bbox[1][0] - bbox[0][0]) / 2, (bbox[1][1] - bbox[0][1]) / 2, (bbox[1][2] - bbox[0][2]) / 2];
  const anchor: V3 = [ctr[0] + b.down[0] * half[0], ctr[1] + b.down[1] * half[1], ctr[2] + b.down[2] * half[2]];
  const m: M34 = [R[0], R[1], R[2], 0, R[3], R[4], R[5], 0, R[6], R[7], R[8], 0];
  const ra = mApply(m, anchor);
  m[3] = point[0] - ra[0];
  m[7] = point[1] - ra[1];
  m[11] = point[2] - ra[2];
  return m;
}

/** Snap a point on the ground plane to a grid step. */
export const snapPoint = (p: V3, step: number): V3 => (step > 0 ? [Math.round(p[0] / step) * step, Math.round(p[1] / step) * step, p[2]] : p);
