import { describe, expect, it } from 'vitest';
import { editDistance, relatedOf, searchComponents } from '../src/library/search';
import { entry } from '../src/library/registry';

const top = (q: string, f = {}) => searchComponents(q, f, { limit: 5 });
const first = (q: string, f = {}) => top(q, f)[0];

describe('component search', () => {
  it('finds by name, with typos', () => {
    expect(first('arduino uno').entry.family.id).toBe('arduino-uno-r3');
    expect(first('ardiuno uno').entry.family.id).toBe('arduino-uno-r3');
    expect(first('raspbery pi 4').entry.family.id).toBe('rpi-4b');
    expect(first('raspberry pi 5').entry.family.id).toBe('rpi-5');
    expect(first('nema 17').entry.family.id).toBe('nema17');
    expect(first('ultrasonic').entry.family.id).toBe('hc-sr04');
  });

  it('finds by manufacturer part number', () => {
    expect(first('A000066').entry.family.id).toBe('arduino-uno-r3');
    expect(first('a000005').entry.family.id).toBe('arduino-nano');
    expect(first('B3F-1000').entry.family.id).toBe('omron-b3f-1000');
    expect(first('NHD-0216K1Z-FL-YBW').entry.family.id).toBe('nhd-0216');
    expect(first('SRD-05VDC-SL-C').entry.family.id).toBe('songle-srd');
  });

  it('understands variants in the query', () => {
    const s = first('m3x12 socket head');
    expect(s.entry.family.id).toBe('iso4762');
    expect(s.variant).toEqual({ size: 'M3', length: 12 });
    expect(s.spec.name).toBe('Socket head cap screw M3×12');
    const n = first('m5 nut');
    expect(n.entry.family.id).toBe('iso4032');
    expect(n.variant.size).toBe('M5');
    const b = first('608 bearing');
    expect(b.entry.family.id).toBe('iso15-bearing');
    expect(b.variant.series).toBe('608');
    expect(b.spec.mpn).toBe('608-2Z');
    const g = first('mgn12h');
    expect(g.entry.family.id).toBe('hiwin-mgn');
    expect(g.variant).toMatchObject({ size: '12', block: 'H' });
    const p = first('gt2 16t pulley');
    expect(p.variant.teeth).toBe(16);
    const xh = first('jst xh 4 pin');
    expect(xh.variant.pins).toBe(4);
    expect(xh.spec.mpn).toBe('B4B-XH-A');
  });

  it('filters by category, manufacturer, verification and size', () => {
    const elec = searchComponents('', { category: 'Electronics' });
    expect(elec.length).toBeGreaterThan(10);
    expect(elec.every((h) => h.entry.family.category.startsWith('Electronics/'))).toBe(true);
    const servos = searchComponents('', { category: 'Motors and motion/Servos' }).map((h) => h.entry.family.id);
    expect(servos.sort()).toEqual(['mg996r', 'sg90']);
    expect(searchComponents('', { manufacturer: 'Raspberry Pi Ltd' }).map((h) => h.entry.family.id).sort()).toEqual(['rpi-4b', 'rpi-5', 'rpi-zero-2w']);
    const verified = searchComponents('extrusion', { verifiedOnly: true });
    expect(verified.some((h) => h.entry.family.id === 'alu-extrusion-20')).toBe(false);
    // must fit in a 30 mm cube: Pi 4 no, Nano no (43 mm), B3F yes
    const small = searchComponents('', { fitsIn: { x: 30, y: 30, z: 30 } }).map((h) => h.entry.family.id);
    expect(small).toContain('omron-b3f-1000');
    expect(small).not.toContain('rpi-4b');
    expect(small).not.toContain('arduino-nano');
  });

  it('returns nothing for nonsense and ranks quickly', () => {
    expect(searchComponents('zzqxv flux capacitor')).toEqual([]);
    const t0 = performance.now();
    for (let i = 0; i < 50; i++) searchComponents(['ard', 'm3x8', 'bear', 'pi', 'servo'][i % 5]);
    expect((performance.now() - t0) / 50).toBeLessThan(15);
  });

  it('knows related and alternative parts', () => {
    const r = relatedOf(entry('builtin:arduino-uno-r3')!);
    expect(r.alternatives.map((e) => e.family.id)).toContain('arduino-nano');
    expect(r.related.map((e) => e.family.id)).toContain('sg90');
  });

  it('edit distance', () => {
    expect(editDistance('ardiuno', 'arduino')).toBe(1);
    expect(editDistance('servo', 'servo')).toBe(0);
    expect(editDistance('bearing', 'beraing')).toBe(1);
  });
});
