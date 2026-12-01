// Minimal IGES 5.3 writer for tests (fixed 80-column records).

type P = number | string;

export class IgesWriter {
  private ents: { type: number; form: number; params: P[]; transform: number; status: string }[] = [];

  constructor(private unitFlag = 2) {}

  /** Adds an entity; returns its DE pointer (odd sequence number). */
  add(type: number, params: P[], opts: { form?: number; transform?: number; dependent?: boolean } = {}): number {
    this.ents.push({ type, form: opts.form ?? 0, params, transform: opts.transform ?? 0, status: opts.dependent ? '00010000' : '00000000' });
    return this.ents.length * 2 - 1;
  }

  toString(): string {
    const pad8 = (v: string | number) => String(v).padStart(8, ' ');
    const line = (data: string, sec: string, seq: number) => data.padEnd(72, ' ').slice(0, 72) + sec + String(seq).padStart(7, ' ');
    const H = (s: string) => `${s.length}H${s}`;
    const fmt = (v: P) => (typeof v === 'string' ? H(v) : Number.isInteger(v) ? String(v) : v.toExponential(10).replace('e', 'D'));
    const S = [line('CADGOD IGES test fixture', 'S', 1)];
    const g = [H(','), H(';'), H('test'), H('test.igs'), H('CADGOD'), H('1.0'), '32', '38', '6', '308', '15', H('test'), '1.0', String(this.unitFlag), H(this.unitFlag === 1 ? 'INCH' : 'MM'), '1', '0.1', H('20261201.120000'), '1.0D-6', '1000.0', H('tester'), H('org'), '11', '0', H('20261201.120000')].join(',') + ';';
    const G: string[] = [];
    for (let i = 0; i < g.length; i += 72) G.push(line(g.slice(i, i + 72), 'G', G.length + 1));
    const D: string[] = [];
    const Pl: string[] = [];
    this.ents.forEach((e, k) => {
      const de = k * 2 + 1;
      const text = [String(e.type), ...e.params.map(fmt)].join(',') + ';';
      const start = Pl.length + 1;
      for (let i = 0; i < text.length; i += 64) Pl.push(text.slice(i, i + 64).padEnd(64, ' ') + pad8(de) + 'P' + String(Pl.length + 1).padStart(7, ' '));
      const count = Pl.length - start + 1;
      D.push(line([e.type, start, 0, 0, 0, 0, e.transform, 0].map(pad8).join('') + e.status, 'D', de));
      D.push(line([e.type, 0, 0, count, e.form, '', '', ''].map(pad8).join('') + pad8(0), 'D', de + 1));
    });
    const T = line(`S${pad8(S.length).slice(1)}G${pad8(G.length).slice(1)}D${pad8(D.length).slice(1)}P${pad8(Pl.length).slice(1)}`, 'T', 1);
    return [...S, ...G, ...D, ...Pl, T].join('\n') + '\n';
  }
}

/** Axis-aligned box made of six trimmed planes (108 + 110/102/142/144). */
export function igesBox(w: IgesWriter, x0: number, y0: number, z0: number, x1: number, y1: number, z1: number) {
  const V = (a: number, b: number, c: number) => [a ? x1 : x0, b ? y1 : y0, c ? z1 : z0];
  const faces: { n: number[]; d: number; quad: number[][] }[] = [
    { n: [0, 0, -1], d: -z0, quad: [V(0, 0, 0), V(0, 1, 0), V(1, 1, 0), V(1, 0, 0)] },
    { n: [0, 0, 1], d: z1, quad: [V(0, 0, 1), V(1, 0, 1), V(1, 1, 1), V(0, 1, 1)] },
    { n: [0, -1, 0], d: -y0, quad: [V(0, 0, 0), V(1, 0, 0), V(1, 0, 1), V(0, 0, 1)] },
    { n: [0, 1, 0], d: y1, quad: [V(0, 1, 0), V(0, 1, 1), V(1, 1, 1), V(1, 1, 0)] },
    { n: [-1, 0, 0], d: -x0, quad: [V(0, 0, 0), V(0, 0, 1), V(0, 1, 1), V(0, 1, 0)] },
    { n: [1, 0, 0], d: x1, quad: [V(1, 0, 0), V(1, 1, 0), V(1, 1, 1), V(1, 0, 1)] },
  ];
  for (const f of faces) {
    const plane = w.add(108, [f.n[0], f.n[1], f.n[2], f.d, 0, 0, 0, 0, 0], { dependent: true });
    const lines = f.quad.map((p, i) => {
      const q = f.quad[(i + 1) % 4];
      return w.add(110, [p[0], p[1], p[2], q[0], q[1], q[2]], { dependent: true });
    });
    const comp = w.add(102, [4, ...lines], { dependent: true });
    const cos = w.add(142, [1, plane, 0, comp, 2], { dependent: true });
    w.add(144, [plane, 1, 0, cos]);
  }
}

/** Cube as a manifold solid B-rep object (186/514/510/508/504/502 on 190 planes). */
export function igesSolidBox(w: IgesWriter, a: number) {
  const P = [
    [0, 0, 0],
    [a, 0, 0],
    [a, a, 0],
    [0, a, 0],
    [0, 0, a],
    [a, 0, a],
    [a, a, a],
    [0, a, a],
  ];
  const vlist = w.add(502, [8, ...P.flat()], { dependent: true });
  const E = [
    [0, 1],
    [1, 2],
    [2, 3],
    [3, 0],
    [4, 5],
    [5, 6],
    [6, 7],
    [7, 4],
    [0, 4],
    [1, 5],
    [2, 6],
    [3, 7],
  ];
  const lines = E.map(([i, j]) => w.add(110, [...P[i], ...P[j]], { dependent: true }));
  const elist = w.add(504, [12, ...E.flatMap(([i, j], k) => [lines[k], vlist, i + 1, vlist, j + 1])], { dependent: true });
  const faces: { quad: number[]; n: number[] }[] = [
    { quad: [0, 3, 2, 1], n: [0, 0, -1] },
    { quad: [4, 5, 6, 7], n: [0, 0, 1] },
    { quad: [0, 1, 5, 4], n: [0, -1, 0] },
    { quad: [2, 3, 7, 6], n: [0, 1, 0] },
    { quad: [0, 4, 7, 3], n: [-1, 0, 0] },
    { quad: [1, 2, 6, 5], n: [1, 0, 0] },
  ];
  const faceDes = faces.map((f) => {
    const loop: number[] = [];
    for (let k = 0; k < 4; k++) {
      const i = f.quad[k],
        j = f.quad[(k + 1) % 4];
      const idx = E.findIndex(([x, y]) => (x === i && y === j) || (x === j && y === i));
      loop.push(0, elist, idx + 1, E[idx][0] === i ? 1 : 0, 0);
    }
    const loopDe = w.add(508, [4, ...loop], { dependent: true });
    const c = P[f.quad[0]];
    const pt = w.add(116, c, { dependent: true });
    const dir = w.add(123, f.n, { dependent: true, form: 0 } as never);
    const plane = w.add(190, [pt, dir], { dependent: true });
    return w.add(510, [plane, 1, 1, loopDe], { dependent: true });
  });
  const shell = w.add(514, [6, ...faceDes.flatMap((d) => [d, 1])], { dependent: true });
  return w.add(186, [shell, 1, 0]);
}
