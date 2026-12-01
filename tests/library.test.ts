import { beforeAll, describe, expect, it } from 'vitest';
import initOC from 'replicad-opencascadejs';
import { isValidShape, setOC, volumeOf } from '../src/kernel/occ';
import { Regenerator } from '../src/kernel/regen';
import { makeAssembly, makeMove, makeJoint, newDocument } from '../src/doc/factory';
import { entries, entry, specFor, defaultVariant } from '../src/library/registry';
import { componentFromEntry } from '../src/library/insert';
import { boxSize, partsBounds } from '../src/library/geometry';
import { VERIFICATION_RANK } from '../src/library/types';

beforeAll(async () => {
  setOC(await initOC({ print: () => {}, printErr: () => {} }));
});

const r6 = (v: number) => Math.round(v * 1e6) / 1e6 + 0;

describe('catalog data', () => {
  it('every entry has provenance for every dimension and sane metadata', () => {
    const list = entries();
    expect(list.length).toBeGreaterThanOrEqual(35);
    const keys = new Set<string>();
    for (const e of list) {
      expect(keys.has(e.key), e.key).toBe(false);
      keys.add(e.key);
      const s = specFor(e);
      expect(s.name, e.key).toBeTruthy();
      expect(s.category.split('/').length, e.key).toBeGreaterThanOrEqual(2);
      expect(s.parts.length, e.key).toBeGreaterThan(0);
      expect(s.license.redistributable, e.key).toBe(true);
      const srcIds = new Set(s.sources.map((x) => x.id));
      for (const d of s.dims) {
        expect(['manufacturer', 'standard', 'estimated', 'community', 'imported']).toContain(d.status);
        // verified numbers must cite a source; estimates may be explained by a note instead
        if (d.status === 'manufacturer' || d.status === 'standard') expect(d.src && srcIds.has(d.src), `${e.key}.${d.key} needs a source`).toBe(true);
        if (d.status === 'estimated' && !d.src) expect(d.note, `${e.key}.${d.key} estimate needs a note`).toBeTruthy();
      }
      // a spec is never more verified than its weakest manufacturer/standard claim allows
      const worstDim = Math.max(...s.dims.map((d) => VERIFICATION_RANK[d.status]));
      if (s.verification === 'manufacturer') expect(worstDim, `${e.key} claims manufacturer but has weaker dims`).toBeLessThanOrEqual(VERIFICATION_RANK.manufacturer + (s.dims.some((d) => d.status === 'estimated') ? 2 : 1));
      for (const h of s.interfaces.holes ?? []) expect(h.d, `${e.key} hole ${h.id}`).toBeGreaterThan(0);
      for (const r of [...(e.family.related ?? []), ...(e.family.alternatives ?? [])]) expect(entry(`builtin:${r}`), `${e.key} -> ${r}`).toBeTruthy();
    }
  });

  it('covers the requested categories', () => {
    const cats = new Set(entries().map((e) => e.family.category));
    for (const c of ['Electronics/Microcontroller boards', 'Electronics/Single-board computers', 'Electronics/Sensors', 'Electronics/Displays', 'Electronics/Connectors', 'Electronics/Switches and relays', 'Electronics/Batteries and power', 'Motors and motion/Stepper motors', 'Motors and motion/Servos', 'Motors and motion/DC motors', 'Motors and motion/Bearings', 'Motors and motion/Linear rails', 'Motors and motion/Lead screws', 'Motors and motion/Gears, belts and pulleys', 'Mechanical hardware/Screws', 'Mechanical hardware/Nuts', 'Mechanical hardware/Washers', 'Mechanical hardware/Shafts', 'Mechanical hardware/Springs', 'Mechanical hardware/Aluminium extrusion', 'Mechanical hardware/Couplings', 'Mechanical hardware/Brackets', 'Mechanical hardware/Hinges'])
      expect(cats.has(c), c).toBe(true);
  });
});

describe('catalog geometry', () => {
  it('every default variant regenerates into valid solids that match the published envelope', () => {
    for (const e of entries()) {
      const doc = newDocument('t');
      const f = componentFromEntry(doc, e);
      doc.features.push(f);
      const regen = new Regenerator();
      const { state, status } = regen.evaluate({ doc });
      expect(status[f.id].state, `${e.key}: ${status[f.id].message}`).not.toBe('error');
      expect(state.bodies.length, e.key).toBe(f.spec.parts.length);
      for (const b of state.bodies) {
        expect(isValidShape(b.shape), `${e.key} ${b.name} valid`).toBe(true);
        expect(volumeOf(b.shape), `${e.key} ${b.name} volume`).toBeGreaterThan(0);
        expect(b.comp, e.key).toBe(f.id);
      }
      // kernel bounds agree with the analytic recipe bounds
      const r = regen.run({ doc });
      const lo = [0, 1, 2].map((k) => Math.min(...r.bodies.map((b) => b.bbox[0][k])));
      const hi = [0, 1, 2].map((k) => Math.max(...r.bodies.map((b) => b.bbox[1][k])));
      const pb = partsBounds(f.spec.parts)!;
      for (let k = 0; k < 3; k++) {
        expect(Math.abs(lo[k] - pb[0][k]), `${e.key} min ${k}`).toBeLessThan(0.05);
        expect(Math.abs(hi[k] - pb[1][k]), `${e.key} max ${k}`).toBeLessThan(0.05);
      }
      // declared overall size matches either the main part or the whole envelope
      const first = r.bodies[0].bbox;
      const firstSize = [0, 1, 2].map((k) => first[1][k] - first[0][k]);
      const allSize = boxSize(pb);
      for (const [k, key] of ['size.x', 'size.y', 'size.z'].entries()) {
        const d = f.spec.dims.find((x) => x.key === key);
        if (!d || typeof d.value !== 'number') continue;
        const ok = Math.abs(firstSize[k] - d.value) < 0.01 || Math.abs(allSize[k] - d.value) < 0.01;
        expect(ok, `${e.key} ${key}=${d.value} vs part ${r6(firstSize[k])} / all ${r6(allSize[k])}`).toBe(true);
      }
      regen.reset();
    }
  });

  it('every variant of every parametric family builds', () => {
    let built = 0;
    for (const e of entries()) {
      for (const p of e.family.params ?? []) {
        for (const opt of p.options.slice(0, 12)) {
          const doc = newDocument('v');
          const f = componentFromEntry(doc, e, { ...defaultVariant(e.family), [p.key]: opt });
          doc.features.push(f);
          const regen = new Regenerator();
          const { state, status } = regen.evaluate({ doc });
          expect(status[f.id].state, `${e.key} ${p.key}=${opt}: ${status[f.id].message}`).not.toBe('error');
          for (const b of state.bodies) expect(volumeOf(b.shape), `${e.key} ${p.key}=${opt}`).toBeGreaterThan(0);
          regen.reset();
          built++;
        }
      }
    }
    expect(built).toBeGreaterThan(80);
  });

  it('published dimensions drive the geometry (spot checks)', () => {
    const run = (key: string, v?: Record<string, string | number>) => {
      const doc = newDocument('s');
      const f = componentFromEntry(doc, entry(key)!, v);
      doc.features.push(f);
      return { f, r: new Regenerator().run({ doc }) };
    };
    // ISO 4762 M3x12: head Ø5.5 x 3, shank 12 below the bearing face
    let { r } = run('builtin:iso4762', { size: 'M3', length: 12 });
    expect(r.bodies[0].bbox.map((p) => p.map(r6))).toEqual([[-2.75, -2.75, -12], [2.75, 2.75, 3]]);
    // 608 bearing: 8 x 22 x 7
    ({ r } = run('builtin:iso15-bearing', { series: '608' }));
    expect(r6(r.bodies[0].bbox[1][0] - r.bodies[0].bbox[0][0])).toBe(22);
    expect(r6(r.bodies[0].bbox[1][2])).toBe(7);
    // Raspberry Pi 4 PCB 85 x 56 with holes at 3.5 mm from the edges
    const pi = run('builtin:rpi-4b');
    expect(pi.r.bodies[0].bbox.map((p) => p.map(r6))).toEqual([[0, 0, 0], [85, 56, 1.6]]);
    expect(pi.f.spec.interfaces.holes!.map((h) => [h.p[0], h.p[1]])).toEqual([[3.5, 3.5], [61.5, 3.5], [3.5, 52.5], [61.5, 52.5]]);
    // MGN12H on a 300 mm rail: block 45.4 long, assembly height 13
    const mgn = run('builtin:hiwin-mgn', { size: '12', block: 'H', length: 300 });
    const blk = mgn.r.bodies[1].bbox;
    expect(r6(blk[1][0] - blk[0][0])).toBe(45.4);
    expect(r6(blk[1][2])).toBe(13);
    expect(r6(mgn.r.bodies[0].bbox[1][2])).toBe(8);
  });
});

describe('components in the model', () => {
  it('placement moves and rotates the whole component and its interfaces', () => {
    const doc = newDocument('p');
    const f = componentFromEntry(doc, entry('builtin:arduino-uno-r3')!, undefined, { pos: [100, 0, 10], rot: [0, 0, Math.PI / 2] });
    doc.features.push(f);
    const r = new Regenerator().run({ doc });
    const pcb = r.bodies[0].bbox.map((p) => p.map((v) => Math.round(v * 1000) / 1000 + 0));
    // 68.6 x 53.4 board turned 90° about Z then moved by (100, 0, 10)
    expect(pcb).toEqual([[100 - 53.4, 0, 10], [100, 68.6, 11.6]]);
    const comp = r.components.find((c) => c.id === f.id)!;
    expect(comp.bodies.length).toBe(f.spec.parts.length);
    expect(comp.xf.map((v) => Math.round(v * 1e9) / 1e9 + 0)).toEqual([0, -1, 0, 100, 1, 0, 0, 0, 0, 0, 1, 10]);
  });

  it('Move and Joint carry every body of a component (and nested components)', () => {
    const doc = newDocument('m');
    const asm = makeAssembly(doc, 'Bay');
    doc.features.push(asm);
    const board = componentFromEntry(doc, entry('builtin:arduino-uno-r3')!, undefined, undefined, asm.id);
    doc.features.push(board);
    const motor = componentFromEntry(doc, entry('builtin:nema17')!, undefined, { pos: [200, 0, 0], rot: [0, 0, 0] });
    doc.features.push(motor);
    // moving one body of the assembly's child moves the whole board
    doc.features.push(makeMove(doc, { bodies: [`${board.id}.1`], translate: [0, 0, 50] }));
    let r = new Regenerator().run({ doc });
    const boardBodies = r.bodies.filter((b) => b.comp === board.id);
    expect(boardBodies.length).toBe(board.spec.parts.length);
    for (const b of boardBodies) expect(b.bbox[0][2]).toBeGreaterThanOrEqual(50 - 1e-6);
    expect(r.components.find((c) => c.id === board.id)!.parent).toBe(asm.id);
    expect(r.components.find((c) => c.id === board.id)!.xf[11]).toBeCloseTo(50, 9);
    // a joint between two bodies of the same component is rejected
    const j = makeJoint(doc, { moving: { kind: 'face', face: { name: `${motor.id}/p0:0`, pt: [200, 0, 0] } }, fixed: { kind: 'face', face: { name: `${motor.id}/p1:0`, pt: [200, 0, 2] } } });
    doc.features.push(j);
    r = new Regenerator().run({ doc });
    expect(r.status[j.id].state).toBe('error');
  });

  it('moving a component reuses its cached geometry and stays valid after disposal', () => {
    const doc = newDocument('c');
    const f = componentFromEntry(doc, entry('builtin:rpi-4b')!);
    doc.features.push(f);
    const r1 = new Regenerator();
    const a = r1.run({ doc });
    const t0 = performance.now();
    const moved = { ...doc, features: [{ ...f, placement: { pos: [50, 0, 0] as [number, number, number], rot: [0, 0, Math.PI] as [number, number, number] } }] };
    const r2 = new Regenerator();
    const b = r2.run({ doc: moved });
    const ms = performance.now() - t0;
    r1.reset(); // disposes the first build's bodies: the second must not share shapes with them
    const { state } = r2.evaluate({ doc: moved });
    for (const body of state.bodies) expect(isValidShape(body.shape)).toBe(true);
    expect(b.bodies.map((x) => Math.round(x.volume))).toEqual(a.bodies.map((x) => Math.round(x.volume)));
    expect(b.bodies[0].bbox[1][0]).toBeCloseTo(50, 6);
    expect(ms).toBeLessThan(2000);
  });

  it('component metadata survives a document round trip', () => {
    const doc = newDocument('j');
    const f = componentFromEntry(doc, entry('builtin:hiwin-mgn')!, { size: '9', block: 'C', length: 200 });
    doc.features.push(f);
    const back = JSON.parse(JSON.stringify(doc));
    const g = back.features[0];
    expect(g.spec.mpn).toBe('MGN9C1R200Z0C');
    expect(g.origin).toEqual({ kind: 'library', provider: 'builtin', family: 'hiwin-mgn', variant: { size: '9', block: 'C', length: 200 } });
    expect(g.spec.sources[0].url).toContain('hiwin');
    expect(new Regenerator().run({ doc: back }).bodies.length).toBe(2);
  });
});
