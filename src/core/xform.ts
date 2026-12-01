import { cross3, dot3, len3, norm3, scale3, type V3 } from './math';

// ---------------------------------------------------------------------------
// Rigid transforms as row-major 3x4 matrices [R | t] (shared by the kernel,
// the viewport and component placement). Placements are stored in documents
// as position + XYZ Euler angles (radians, applied X then Y then Z, i.e.
// R = Rz * Ry * Rx) because those are what people type.
// ---------------------------------------------------------------------------

export type M34 = number[];

export interface Placement {
  pos: V3;
  /** Euler angles in radians: rotate about X, then Y, then Z (world axes). */
  rot: V3;
}

export const IDENTITY_PLACEMENT: Placement = { pos: [0, 0, 0], rot: [0, 0, 0] };

export const M_ID: M34 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];

export function mMul(a: M34, b: M34): M34 {
  const o: M34 = new Array(12).fill(0);
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 4; c++) {
      let v = c === 3 ? a[r * 4 + 3] : 0;
      for (let k = 0; k < 3; k++) v += a[r * 4 + k] * b[k * 4 + c];
      o[r * 4 + c] = v;
    }
  }
  return o;
}

export const mTrans = (v: V3): M34 => [1, 0, 0, v[0], 0, 1, 0, v[1], 0, 0, 1, v[2]];

/** Rotation by `ang` about the axis through `o` with direction `d` (Rodrigues). */
export function mRot(o: V3, dIn: V3, ang: number): M34 {
  const [x, y, z] = norm3(dIn);
  const c = Math.cos(ang),
    s = Math.sin(ang),
    t = 1 - c;
  const R: M34 = [t * x * x + c, t * x * y - s * z, t * x * z + s * y, 0, t * x * y + s * z, t * y * y + c, t * y * z - s * x, 0, t * x * z - s * y, t * y * z + s * x, t * z * z + c, 0];
  return mMul(mTrans(o), mMul(R, mTrans(scale3(o, -1))));
}

/** Minimal rotation taking unit vector a onto b, about point o. */
export function mAlign(o: V3, a: V3, b: V3): M34 {
  const ax = cross3(a, b);
  const s = len3(ax),
    c = dot3(a, b);
  if (s < 1e-12) {
    if (c > 0) return M_ID;
    // opposite: half turn about any perpendicular
    const p = Math.abs(a[0]) < 0.9 ? cross3(a, [1, 0, 0]) : cross3(a, [0, 1, 0]);
    return mRot(o, p, Math.PI);
  }
  return mRot(o, ax, Math.atan2(s, c));
}

export const mApply = (m: M34, p: V3): V3 => [0, 1, 2].map((r) => m[r * 4] * p[0] + m[r * 4 + 1] * p[1] + m[r * 4 + 2] * p[2] + m[r * 4 + 3]) as V3;
export const mApplyDir = (m: M34, d: V3): V3 => [0, 1, 2].map((r) => m[r * 4] * d[0] + m[r * 4 + 1] * d[1] + m[r * 4 + 2] * d[2]) as V3;

/** Inverse of a rigid transform. */
export function mInv(m: M34): M34 {
  const R = [m[0], m[1], m[2], m[4], m[5], m[6], m[8], m[9], m[10]];
  const t: V3 = [m[3], m[7], m[11]];
  // transpose
  const Rt = [R[0], R[3], R[6], R[1], R[4], R[7], R[2], R[5], R[8]];
  const ti: V3 = [-(Rt[0] * t[0] + Rt[1] * t[1] + Rt[2] * t[2]), -(Rt[3] * t[0] + Rt[4] * t[1] + Rt[5] * t[2]), -(Rt[6] * t[0] + Rt[7] * t[1] + Rt[8] * t[2])];
  return [Rt[0], Rt[1], Rt[2], ti[0], Rt[3], Rt[4], Rt[5], ti[1], Rt[6], Rt[7], Rt[8], ti[2]];
}

/** R = Rz * Ry * Rx, then translate. */
export function placementMatrix(p: Placement): M34 {
  const [rx, ry, rz] = p.rot;
  const cx = Math.cos(rx),
    sx = Math.sin(rx),
    cy = Math.cos(ry),
    sy = Math.sin(ry),
    cz = Math.cos(rz),
    sz = Math.sin(rz);
  return [
    cz * cy,
    cz * sy * sx - sz * cx,
    cz * sy * cx + sz * sx,
    p.pos[0],
    sz * cy,
    sz * sy * sx + cz * cx,
    sz * sy * cx - cz * sx,
    p.pos[1],
    -sy,
    cy * sx,
    cy * cx,
    p.pos[2],
  ];
}

/** Decompose a rigid transform into a placement (inverse of placementMatrix). */
export function matrixPlacement(m: M34): Placement {
  const r20 = m[8];
  let rx: number, ry: number, rz: number;
  if (Math.abs(r20) < 1 - 1e-12) {
    ry = -Math.asin(r20);
    const cy = Math.cos(ry);
    rx = Math.atan2(m[9] / cy, m[10] / cy);
    rz = Math.atan2(m[4] / cy, m[0] / cy);
  } else {
    // gimbal lock: rz is arbitrary, put everything in rx
    rz = 0;
    if (r20 < 0) {
      ry = Math.PI / 2;
      rx = Math.atan2(m[1], m[2]);
    } else {
      ry = -Math.PI / 2;
      rx = Math.atan2(-m[1], -m[2]);
    }
  }
  const clean = (a: number) => {
    // snap to exact multiples of 90 degrees (keeps typed values tidy)
    const q = Math.round(a / (Math.PI / 2));
    return Math.abs(a - (q * Math.PI) / 2) < 1e-9 ? (q * Math.PI) / 2 : a;
  };
  const tidy = (v: number) => (Math.abs(v) < 1e-9 ? 0 : v);
  return { pos: [tidy(m[3]), tidy(m[7]), tidy(m[11])], rot: [clean(rx), clean(ry), clean(rz)].map(tidy) as V3 };
}

/** Axis token to unit vector. */
export function axisVec(a: 'x' | 'y' | 'z' | '-x' | '-y' | '-z' | undefined): V3 {
  switch (a) {
    case 'x':
      return [1, 0, 0];
    case '-x':
      return [-1, 0, 0];
    case 'y':
      return [0, 1, 0];
    case '-y':
      return [0, -1, 0];
    case '-z':
      return [0, 0, -1];
    default:
      return [0, 0, 1];
  }
}

export const isIdentity = (m: M34, tol = 1e-12) => m.every((v, i) => Math.abs(v - M_ID[i]) <= tol);
