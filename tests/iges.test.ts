import { beforeAll, describe, expect, it } from 'vitest';
import initOC from 'replicad-opencascadejs';
import { isValidShape, setOC, volumeOf } from '../src/kernel/occ';
import { readIgesShapes } from '../src/kernel/iges';
import { parseIges, readIgesSummary, splitParams } from '../src/exchange/iges';
import { detectFormat } from '../src/exchange/detect';
import { IgesWriter, igesBox, igesSolidBox } from './helpers/igesWriter';
import { Regenerator } from '../src/kernel/regen';
import { makeComponent, newDocument } from '../src/doc/factory';
import { readImport, requestOf } from '../src/state/importer';

beforeAll(async () => {
  setOC(await initOC({ print: () => {}, printErr: () => {} }));
});

describe('IGES parsing', () => {
  it('splits free-format parameters with Hollerith strings', () => {
    expect(splitParams('110,1.,2.5D1,,4H,a;b,7;', ',', ';')).toEqual([110, 1, 25, null, ',a;b', 7]);
  });

  it('reads the global section and directory entries', () => {
    const w = new IgesWriter(1);
    igesBox(w, 0, 0, 0, 1, 1, 1);
    const text = w.toString();
    expect(detectFormat('box.dat', new TextEncoder().encode(text))).toBe('iges');
    const f = parseIges(text);
    expect(f.global.unitMm).toBe(25.4);
    expect(f.global.system).toBe('CADGOD');
    expect([...f.entities.values()].filter((e) => e.type === 144).length).toBe(6);
    const sum = readIgesSummary(text);
    expect(sum.surfaces).toBe(12);
    expect(sum.unit).toBe('inch');
  });
});

describe('IGES to B-rep', () => {
  it('trimmed planes sew into a closed solid', () => {
    const w = new IgesWriter();
    igesBox(w, 0, 0, 0, 10, 20, 30);
    const { shapes, warnings } = readIgesShapes(w.toString());
    expect(warnings).toEqual([]);
    expect(shapes.length).toBe(1);
    expect(isValidShape(shapes[0])).toBe(true);
    expect(volumeOf(shapes[0])).toBeCloseTo(6000, 3);
  });

  it('converts units to millimetres', () => {
    const w = new IgesWriter(1);
    igesBox(w, 0, 0, 0, 1, 1, 1);
    const { shapes } = readIgesShapes(w.toString());
    expect(volumeOf(shapes[0])).toBeCloseTo(25.4 ** 3, 1);
  });

  it('arcs and surfaces of revolution make a cylinder', () => {
    const w = new IgesWriter();
    const r = 5,
      h = 12;
    const disc = (z: number, n: number) => {
      const plane = w.add(108, [0, 0, n, n * z, 0, 0, 0, 0, 0], { dependent: true });
      const arc = w.add(100, [z, 0, 0, r, 0, r, 0], { dependent: true });
      const cos = w.add(142, [1, plane, 0, arc, 2], { dependent: true });
      w.add(144, [plane, 1, 0, cos]);
    };
    disc(0, -1);
    disc(h, 1);
    const axis = w.add(110, [0, 0, 0, 0, 0, 1], { dependent: true });
    const gen = w.add(110, [r, 0, 0, r, 0, h], { dependent: true });
    const rev = w.add(120, [axis, gen, 0, 2 * Math.PI], { dependent: true });
    w.add(144, [rev, 0, 0, 0]);
    const { shapes } = readIgesShapes(w.toString());
    expect(shapes.length).toBe(1);
    expect(volumeOf(shapes[0])).toBeCloseTo(Math.PI * r * r * h, 2);
  });

  it('manifold solid B-rep objects (186) with analytic planes become solids', () => {
    const w = new IgesWriter();
    igesSolidBox(w, 7);
    const { shapes, warnings } = readIgesShapes(w.toString());
    expect(warnings).toEqual([]);
    expect(shapes.length).toBe(1);
    expect(isValidShape(shapes[0])).toBe(true);
    expect(volumeOf(shapes[0])).toBeCloseTo(343, 3);
  });

  it('B-spline surfaces become faces (open patch kept as a surface)', () => {
    const w = new IgesWriter();
    // bilinear patch: degree 1x1, 2x2 control points
    w.add(128, [1, 1, 1, 1, 0, 0, 1, 0, 0, 0, 0, 1, 1, 0, 0, 1, 1, 1, 1, 1, 1, 0, 0, 0, 10, 0, 0, 0, 10, 0, 10, 10, 2, 0, 1, 0, 1]);
    const { shapes, warnings } = readIgesShapes(w.toString());
    expect(shapes.length).toBe(1);
    expect(warnings.some((x) => x.includes('not closed'))).toBe(true);
  });

  it('imports through the universal importer as a component', async () => {
    const w = new IgesWriter();
    igesBox(w, 0, 0, 0, 10, 10, 10);
    const it = await readImport('box.igs', new TextEncoder().encode(w.toString()));
    expect(it.format).toBe('iges');
    expect(it.status).toBe('ready');
    const req = requestOf(it, null)!;
    const doc = newDocument('i');
    const f = makeComponent(doc, { spec: req.spec, geometry: req.geometry, origin: req.origin });
    doc.features.push(f);
    const r = new Regenerator().run({ doc });
    expect(r.status[f.id].state).toBe('ok');
    expect(r.bodies[0].volume).toBeCloseTo(1000, 3);
    expect(r.bodies[0].mesh!.faces.length).toBe(6);
  });
});
