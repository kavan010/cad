// Dense linear algebra used by the sketch constraint solver. Matrices are
// row-major Float64Arrays. Sizes are small (sketches rarely exceed a few
// hundred unknowns) so straightforward O(n^3) kernels are appropriate.

/** Solve (A) x = b for symmetric positive definite A (n x n). Returns null if not SPD. */
export function choleskySolve(A: Float64Array, b: Float64Array, n: number): Float64Array | null {
  const L = new Float64Array(n * n);
  for (let i = 0; i < n; i++) {
    for (let j = 0; j <= i; j++) {
      let s = A[i * n + j];
      for (let k = 0; k < j; k++) s -= L[i * n + k] * L[j * n + k];
      if (i === j) {
        if (s <= 0 || !Number.isFinite(s)) return null;
        L[i * n + i] = Math.sqrt(s);
      } else {
        L[i * n + j] = s / L[j * n + j];
      }
    }
  }
  const y = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let s = b[i];
    for (let k = 0; k < i; k++) s -= L[i * n + k] * y[k];
    y[i] = s / L[i * n + i];
  }
  const x = new Float64Array(n);
  for (let i = n - 1; i >= 0; i--) {
    let s = y[i];
    for (let k = i + 1; k < n; k++) s -= L[k * n + i] * x[k];
    x[i] = s / L[i * n + i];
  }
  return x;
}

export interface RankInfo {
  rank: number;
  /** Column permutation: perm[j] = original column at pivot position j. */
  perm: Int32Array;
  /**
   * For each original column, true when the column's variable is determined
   * by the equations (zero component in every null-space vector).
   */
  determined: boolean[];
}

/**
 * Rank and null-space structure of an m x n matrix via Householder QR with
 * column pivoting. A variable is "determined" when it has no component in
 * the null space of J, i.e. it cannot move while all equations stay satisfied
 * to first order.
 */
export function analyzeRank(Jin: Float64Array, m: number, n: number, relTol = 1e-9): RankInfo {
  const R = Float64Array.from(Jin);
  const perm = new Int32Array(n);
  for (let j = 0; j < n; j++) perm[j] = j;
  const colNorm = new Float64Array(n);
  for (let j = 0; j < n; j++) {
    let s = 0;
    for (let i = 0; i < m; i++) s += R[i * n + j] * R[i * n + j];
    colNorm[j] = s;
  }
  const kmax = Math.min(m, n);
  let rank = 0;
  let firstDiag = 0;
  const v = new Float64Array(m);
  for (let k = 0; k < kmax; k++) {
    // pivot: column with the largest remaining norm
    let best = k;
    for (let j = k + 1; j < n; j++) if (colNorm[j] > colNorm[best]) best = j;
    if (best !== k) {
      for (let i = 0; i < m; i++) {
        const t = R[i * n + k];
        R[i * n + k] = R[i * n + best];
        R[i * n + best] = t;
      }
      const tn = colNorm[k];
      colNorm[k] = colNorm[best];
      colNorm[best] = tn;
      const tp = perm[k];
      perm[k] = perm[best];
      perm[best] = tp;
    }
    // Householder vector for column k, rows k..m-1
    let norm = 0;
    for (let i = k; i < m; i++) norm += R[i * n + k] * R[i * n + k];
    norm = Math.sqrt(norm);
    if (k === 0) firstDiag = norm;
    const tol = Math.max(relTol * firstDiag, 1e-12);
    if (norm <= tol) break;
    const alpha = R[k * n + k] > 0 ? -norm : norm;
    for (let i = k; i < m; i++) v[i] = R[i * n + k];
    v[k] -= alpha;
    let vnorm2 = 0;
    for (let i = k; i < m; i++) vnorm2 += v[i] * v[i];
    if (vnorm2 > 0) {
      for (let j = k; j < n; j++) {
        let s = 0;
        for (let i = k; i < m; i++) s += v[i] * R[i * n + j];
        const f = (2 * s) / vnorm2;
        if (f !== 0) for (let i = k; i < m; i++) R[i * n + j] -= f * v[i];
      }
    }
    rank++;
    // downdate remaining column norms
    for (let j = k + 1; j < n; j++) {
      const r = R[k * n + j];
      colNorm[j] = Math.max(0, colNorm[j] - r * r);
    }
  }
  // Null space: for each free pivot column f >= rank, solve R11 z = R12[:, f].
  const determined = new Array<boolean>(n).fill(true);
  for (let j = rank; j < n; j++) determined[perm[j]] = false;
  if (rank < n && rank > 0) {
    const z = new Float64Array(rank);
    for (let f = rank; f < n; f++) {
      for (let i = rank - 1; i >= 0; i--) {
        let s = R[i * n + f];
        for (let k = i + 1; k < rank; k++) s -= R[i * n + k] * z[k];
        z[i] = s / R[i * n + i];
      }
      // null vector component for pivot var i is -z[i] (free var f has 1)
      let scale = 1;
      for (let i = 0; i < rank; i++) scale = Math.max(scale, Math.abs(z[i]));
      for (let i = 0; i < rank; i++) {
        if (Math.abs(z[i]) / scale > 1e-7) determined[perm[i]] = false;
      }
    }
  }
  return { rank, perm, determined };
}
