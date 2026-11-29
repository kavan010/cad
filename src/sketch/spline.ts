import type { V2 } from '../core/math';

// Clamped B-spline utilities. Sketch splines are fit-point splines: the curve
// interpolates the user's points (Piegl & Tiller global interpolation, chord
// length parameterisation, knot averaging). The resulting poles/knots are sent
// verbatim to OpenCascade so both sides share one exact parameterisation on
// [0, 1].

export interface BSpline2 {
  degree: number;
  /** Full (expanded) clamped knot vector. */
  knots: number[];
  poles: V2[];
}

export function findSpan(n: number, p: number, u: number, U: number[]): number {
  // n = number of poles - 1
  if (u >= U[n + 1]) return n;
  if (u <= U[p]) return p;
  let lo = p,
    hi = n + 1,
    mid = (lo + hi) >> 1;
  while (u < U[mid] || u >= U[mid + 1]) {
    if (u < U[mid]) hi = mid;
    else lo = mid;
    mid = (lo + hi) >> 1;
  }
  return mid;
}

export function basisFuns(i: number, u: number, p: number, U: number[]): number[] {
  const N = new Array(p + 1).fill(0);
  const left = new Array(p + 1).fill(0);
  const right = new Array(p + 1).fill(0);
  N[0] = 1;
  for (let j = 1; j <= p; j++) {
    left[j] = u - U[i + 1 - j];
    right[j] = U[i + j] - u;
    let saved = 0;
    for (let r = 0; r < j; r++) {
      const denom = right[r + 1] + left[j - r];
      const temp = denom === 0 ? 0 : N[r] / denom;
      N[r] = saved + right[r + 1] * temp;
      saved = left[j - r] * temp;
    }
    N[j] = saved;
  }
  return N;
}

export function evalBSpline(s: BSpline2, u: number): V2 {
  const n = s.poles.length - 1;
  const p = s.degree;
  u = Math.max(s.knots[p], Math.min(s.knots[n + 1], u));
  const span = findSpan(n, p, u, s.knots);
  const N = basisFuns(span, u, p, s.knots);
  let x = 0,
    y = 0;
  for (let j = 0; j <= p; j++) {
    const P = s.poles[span - p + j];
    x += N[j] * P[0];
    y += N[j] * P[1];
  }
  return [x, y];
}

/** First derivative dC/du. */
export function derivBSpline(s: BSpline2, u: number): V2 {
  const p = s.degree;
  const n = s.poles.length - 1;
  if (p === 0 || n === 0) return [0, 0];
  // Derivative curve: degree p-1, poles Q_i = p (P_{i+1}-P_i)/(u_{i+p+1}-u_{i+1})
  const Q: V2[] = [];
  for (let i = 0; i < n; i++) {
    const d = s.knots[i + p + 1] - s.knots[i + 1];
    const f = d === 0 ? 0 : p / d;
    Q.push([(s.poles[i + 1][0] - s.poles[i][0]) * f, (s.poles[i + 1][1] - s.poles[i][1]) * f]);
  }
  const dk = s.knots.slice(1, s.knots.length - 1);
  return evalBSpline({ degree: p - 1, knots: dk, poles: Q }, u);
}

function solveDense(A: number[][], b: V2[]): V2[] {
  const n = A.length;
  const M = A.map((row) => row.slice());
  const B = b.map((v) => [v[0], v[1]] as V2);
  for (let k = 0; k < n; k++) {
    let piv = k;
    for (let i = k + 1; i < n; i++) if (Math.abs(M[i][k]) > Math.abs(M[piv][k])) piv = i;
    if (Math.abs(M[piv][k]) < 1e-14) throw new Error('Singular spline system');
    if (piv !== k) {
      [M[k], M[piv]] = [M[piv], M[k]];
      [B[k], B[piv]] = [B[piv], B[k]];
    }
    for (let i = k + 1; i < n; i++) {
      const f = M[i][k] / M[k][k];
      if (f === 0) continue;
      for (let j = k; j < n; j++) M[i][j] -= f * M[k][j];
      B[i][0] -= f * B[k][0];
      B[i][1] -= f * B[k][1];
    }
  }
  const X: V2[] = new Array(n);
  for (let i = n - 1; i >= 0; i--) {
    let sx = B[i][0],
      sy = B[i][1];
    for (let j = i + 1; j < n; j++) {
      sx -= M[i][j] * X[j][0];
      sy -= M[i][j] * X[j][1];
    }
    X[i] = [sx / M[i][i], sy / M[i][i]];
  }
  return X;
}

/** Interpolating clamped B-spline through the given fit points. */
export function interpolateSpline(pts: V2[]): BSpline2 {
  const N = pts.length;
  if (N < 2) return { degree: 1, knots: [0, 0, 1, 1], poles: [pts[0] ?? [0, 0], pts[0] ?? [0, 0]] };
  if (N === 2) return { degree: 1, knots: [0, 0, 1, 1], poles: [pts[0], pts[1]] };
  const n = N - 1;
  const p = Math.min(3, n);
  // chord length parameterisation, guarded against coincident fit points
  const chords: number[] = [];
  let total = 0;
  for (let k = 1; k <= n; k++) {
    const d = Math.hypot(pts[k][0] - pts[k - 1][0], pts[k][1] - pts[k - 1][1]);
    chords.push(d);
    total += d;
  }
  const minChord = total * 1e-6 + 1e-9;
  total = 0;
  for (let k = 0; k < chords.length; k++) {
    chords[k] = Math.max(chords[k], minChord);
    total += chords[k];
  }
  const ub: number[] = [0];
  for (let k = 1; k < n; k++) ub.push(ub[k - 1] + chords[k - 1] / total);
  ub.push(1);
  const m = n + p + 1;
  const U: number[] = new Array(m + 1).fill(0);
  for (let i = m - p; i <= m; i++) U[i] = 1;
  for (let j = 1; j <= n - p; j++) {
    let s = 0;
    for (let i = j; i <= j + p - 1; i++) s += ub[i];
    U[j + p] = s / p;
  }
  const A: number[][] = [];
  for (let k = 0; k <= n; k++) {
    const row = new Array(n + 1).fill(0);
    const span = findSpan(n, p, ub[k], U);
    const Nb = basisFuns(span, ub[k], p, U);
    for (let j = 0; j <= p; j++) row[span - p + j] = Nb[j];
    A.push(row);
  }
  const poles = solveDense(A, pts);
  return { degree: p, knots: U, poles };
}

/** Unique knots and multiplicities, as expected by OCCT Geom_BSplineCurve. */
export function knotsWithMults(U: number[]): { knots: number[]; mults: number[] } {
  const knots: number[] = [];
  const mults: number[] = [];
  for (const u of U) {
    if (knots.length && Math.abs(knots[knots.length - 1] - u) < 1e-12) mults[mults.length - 1]++;
    else {
      knots.push(u);
      mults.push(1);
    }
  }
  return { knots, mults };
}

export function sampleBSpline(s: BSpline2, segments: number): V2[] {
  const out: V2[] = [];
  for (let i = 0; i <= segments; i++) out.push(evalBSpline(s, i / segments));
  return out;
}
