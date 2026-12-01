import type { V3 } from '../../core/math';
import type { ComponentFamily, HoleIF, Solid } from '../types';
import { box, cbox, circ, COLORS, copies, cut, cyl, dim, ext, nearest, rect, ring, sizeDims, specOf, src, union, worst } from './helpers';

// ---------------------------------------------------------------------------
// Motion: bearings, motors, servos, linear guides, lead screws, pulleys,
// gears and aluminium extrusion.
// ---------------------------------------------------------------------------

// ---------- ISO 15 deep groove ball bearings ----------

const BEARINGS: Record<string, [number, number, number]> = {
  '623': [3, 10, 4],
  '624': [4, 13, 5],
  '625': [5, 16, 5],
  '626': [6, 19, 6],
  '608': [8, 22, 7],
  '688': [8, 16, 5],
  '6800': [10, 19, 5],
  '6801': [12, 21, 5],
  '6000': [10, 26, 8],
  '6001': [12, 28, 8],
  '6002': [15, 32, 9],
  '6003': [17, 35, 10],
  '6004': [20, 42, 12],
  '6200': [10, 30, 9],
  '6201': [12, 32, 10],
  '6202': [15, 35, 11],
  '6203': [17, 40, 12],
  '6204': [20, 47, 14],
};

const ballBearing: ComponentFamily = {
  id: 'iso15-bearing',
  name: 'Deep groove ball bearing (ISO 15)',
  category: 'Motors and motion/Bearings',
  manufacturer: 'Standard part',
  mpn: '608 / 6000 / 6200 series',
  description: 'Single-row deep groove ball bearing, boundary dimensions per ISO 15 (any brand: SKF, NSK, FAG, NTN…). Shielded (2Z/ZZ) shown.',
  tags: ['bearing', 'ball bearing', 'skate bearing', 'deep groove', 'zz', '2rs', 'radial bearing'],
  aliases: ['608ZZ', '625ZZ', '6000ZZ', 'skateboard bearing'],
  params: [{ key: 'series', label: 'Designation', options: Object.keys(BEARINGS), default: '608' }],
  popularity: 0.9,
  related: ['linear-shaft', 'gt2-pulley'],
  alternatives: ['lmuu'],
  matchVariant: (q) => {
    const m = /\b(6[0-9]{2,3})\b/.exec(q) ?? /\b(62[0-9])\b/.exec(q);
    if (m && BEARINGS[m[1]]) return { series: m[1] };
    const b = /bore\s*(\d+)/i.exec(q) ?? /\b(\d+)\s*mm\s*bore/i.exec(q);
    if (b) {
      const k = Object.entries(BEARINGS).find(([, v]) => v[0] === +b[1]);
      if (k) return { series: k[0] };
    }
    return null;
  },
  build(v) {
    const series = BEARINGS[String(v.series)] ? String(v.series) : '608';
    const [d, D, B] = BEARINGS[series];
    const t = (D - d) * 0.18;
    return specOf(this, 1, {
      name: `Ball bearing ${series}-2Z (${d}×${D}×${B})`,
      mpn: `${series}-2Z`,
      variant: { series },
      verification: 'standard',
      fidelity: 'simplified',
      dims: [dim('d', 'Bore d', d, 'mm', 'standard', 'iso15'), dim('D', 'Outside diameter D', D, 'mm', 'standard', 'iso15'), dim('B', 'Width B', B, 'mm', 'standard', 'iso15')],
      materials: ['Chrome steel (100Cr6), steel shields'],
      links: {},
      sources: [src('iso15', 'ISO 15 — Rolling bearings: radial bearings, boundary dimensions', 'standard')],
      notes: ['Ring and shield proportions are illustrative; only d, D and B are standardised.'],
      parts: [
        { name: 'Outer ring', color: COLORS.silver, material: 'steel', solid: ring(D, D - 2 * t, B) },
        { name: 'Inner ring', color: COLORS.silver, material: 'steel', solid: ring(d + 2 * t, d, B) },
        { name: 'Shields', color: COLORS.steel, material: 'steel', solid: ring(D - 2 * t, d + 2 * t, B - 0.6, 0.3) },
      ],
      interfaces: {
        holes: [{ id: 'bore', label: `Bore Ø${d}`, p: [0, 0, B], axis: [0, 0, -1], d, depth: B, kind: 'bore', status: 'standard', src: 'iso15' }],
        shafts: [{ id: 'od', label: `Housing fit Ø${D}`, p: [0, 0, 0], axis: [0, 0, 1], d: D, length: B, status: 'standard', src: 'iso15' }],
        mounts: [{ id: 'face', label: 'Side face', p: [0, 0, 0], n: [0, 0, -1], status: 'standard', src: 'iso15' }],
      },
      tags: [...this.tags, series, `${series}zz`, `${d}mm bore`],
    });
  },
};

// ---------- LMxxUU linear ball bushings ----------

const LMUU: Record<string, [number, number, number]> = {
  LM6UU: [6, 12, 19],
  LM8UU: [8, 15, 24],
  LM10UU: [10, 19, 29],
  LM12UU: [12, 21, 30],
  LM16UU: [16, 28, 37],
  LM20UU: [20, 32, 42],
};

const lmuu: ComponentFamily = {
  id: 'lmuu',
  name: 'Linear ball bushing LM-UU',
  category: 'Motors and motion/Bearings',
  manufacturer: 'Standard part (Samick / THK LM series)',
  mpn: 'LM8UU',
  description: 'Linear ball bushing for round shafts (dr × D × L as in the LM series catalogues).',
  tags: ['linear bearing', 'linear bushing', 'lm8uu', 'ball bushing', 'slide bearing'],
  aliases: ['LM8UU', 'LM10UU', 'LM12UU'],
  params: [{ key: 'model', label: 'Model', options: Object.keys(LMUU), default: 'LM8UU' }],
  popularity: 0.7,
  related: ['linear-shaft'],
  alternatives: ['hiwin-mgn'],
  matchVariant: (q) => {
    const m = /lm\s?(\d+)\s?uu/i.exec(q);
    return m && LMUU[`LM${m[1]}UU`] ? { model: `LM${m[1]}UU` } : null;
  },
  build(v) {
    const model = LMUU[String(v.model)] ? String(v.model) : 'LM8UU';
    const [d, D, L] = LMUU[model];
    return specOf(this, 1, {
      name: `Linear bushing ${model} (Ø${d})`,
      mpn: model,
      variant: { model },
      verification: 'standard',
      fidelity: 'simplified',
      dims: [dim('dr', 'Inscribed bore dr', d, 'mm', 'standard', 'lm'), dim('D', 'Outer diameter D', D, 'mm', 'standard', 'lm'), dim('L', 'Length L', L, 'mm', 'standard', 'lm')],
      links: {},
      sources: [src('lm', 'LM-UU series linear bushing boundary dimensions (Samick / THK LM catalogue, JIS series)', 'manufacturer')],
      notes: ['Retaining-ring grooves omitted.'],
      parts: [{ name: model, color: COLORS.silver, material: 'steel', solid: ring(D, d, L, -L / 2) }],
      interfaces: {
        holes: [{ id: 'bore', label: `Shaft bore Ø${d}`, p: [0, 0, L / 2], axis: [0, 0, -1], d, depth: L, kind: 'bore', status: 'standard', src: 'lm' }],
        shafts: [{ id: 'od', label: `Housing fit Ø${D}`, p: [0, 0, -L / 2], axis: [0, 0, 1], d: D, length: L, status: 'standard', src: 'lm' }],
      },
      tags: [...this.tags, model.toLowerCase()],
    });
  },
};

// ---------- stepper motors (NEMA frames) ----------

const S_NEMA = src('nema', 'NEMA ICS 16 — Motion/position control motors: frame size mounting dimensions', 'standard');

function nemaSpec(fam: ComponentFamily, frame: 17 | 23, L: number) {
  const face = frame === 17 ? 42.3 : 56.4;
  const pattern = frame === 17 ? 31 : 47.14;
  const pilotD = frame === 17 ? 22 : 38.1;
  const pilotH = frame === 17 ? 2 : 1.6;
  const shaftD = frame === 17 ? 5 : 6.35;
  const shaftL = frame === 17 ? 24 : 20.6;
  const holeD = frame === 17 ? 3 : 5.1;
  const holeKind: HoleIF['kind'] = frame === 17 ? 'threaded' : 'through';
  const hp = pattern / 2;
  const holeAt: [number, number][] = [
    [hp, hp],
    [-hp, hp],
    [-hp, -hp],
    [hp, -hp],
  ];
  const bodyDepthHoles = frame === 17 ? 4.5 : L;
  const body = cut(cbox(face, face, L, 0, 0, -L), ...holeAt.map(([x, y]) => cyl(holeD, bodyDepthHoles + 0.01, [x, y, -bodyDepthHoles])));
  return specOf(fam, 1, {
    name: `NEMA ${frame} stepper motor, ${L} mm body`,
    mpn: `NEMA ${frame} (${L} mm)`,
    variant: { length: L },
    verification: 'standard',
    fidelity: 'simplified',
    dims: [
      dim('face', 'Faceplate (square)', face, 'mm', 'standard', 'nema'),
      dim('pattern', 'Mounting hole pattern (square)', pattern, 'mm', 'standard', 'nema'),
      dim('pilot', 'Pilot diameter', pilotD, 'mm', 'standard', 'nema'),
      dim('pilotH', 'Pilot height', pilotH, 'mm', 'standard', 'nema'),
      dim('shaft', 'Shaft diameter', shaftD, 'mm', 'standard', 'nema'),
      dim('shaftL', 'Shaft length', shaftL, 'mm', 'estimated', undefined, 'Typical; varies by motor — check your motor'),
      dim('length', 'Body length', L, 'mm', 'estimated', undefined, 'Choose the length of your motor'),
      dim('holes', frame === 17 ? 'Mounting thread' : 'Mounting holes', frame === 17 ? 'M3 × 4.5 deep (typ.)' : 'Ø5.1 through (typ.)', '', 'estimated', undefined, 'Thread depth / hole size varies by manufacturer'),
    ],
    links: {},
    sources: [S_NEMA],
    notes: ['Frame interface (face, hole pattern, pilot, shaft Ø) per NEMA; body length and shaft length vary by manufacturer and model.', 'Corner bevels, connector and shaft flat not modelled.'],
    parts: [
      { name: 'Motor body', color: COLORS.black, material: 'steel', solid: body },
      { name: 'Pilot', color: COLORS.silver, material: 'aluminium', solid: cyl(pilotD, pilotH) },
      { name: 'Shaft', color: COLORS.silver, material: 'stainless', solid: cyl(shaftD, shaftL, [0, 0, pilotH]) },
    ],
    interfaces: {
      holes: holeAt.map(([x, y], i) => ({ id: `m${i + 1}`, label: `Mounting hole ${i + 1}`, p: [x, y, 0] as V3, axis: [0, 0, -1] as V3, d: holeD, depth: bodyDepthHoles, kind: holeKind, ...(frame === 17 ? { thread: 'M3' } : {}), fastener: frame === 17 ? 'M3' : 'M5', status: 'standard' as const, src: 'nema' })),
      shafts: [{ id: 'shaft', label: `Output shaft Ø${shaftD}`, p: [0, 0, pilotH], axis: [0, 0, 1], d: shaftD, length: shaftL, status: 'standard', src: 'nema' }],
      mounts: [{ id: 'face', label: 'Mounting face', p: [0, 0, 0], n: [0, 0, 1], pattern: `${pattern} mm square, ${frame === 17 ? 'M3' : 'Ø5.1'} ×4, pilot Ø${pilotD}`, status: 'standard', src: 'nema' }],
      clearances: [{ id: 'pilot', label: 'Pilot recess in mount', min: [-pilotD / 2 - 0.25, -pilotD / 2 - 0.25, 0], max: [pilotD / 2 + 0.25, pilotD / 2 + 0.25, pilotH + 0.25], reason: 'Bracket needs a pilot bore (≥ pilot Ø) or recess', status: 'standard', src: 'nema' }],
      electrical: [dim('step', 'Step angle (typ.)', 1.8, 'deg', 'estimated', undefined, 'Most hybrid steppers in this frame; check your motor') as never],
    },
    tags: [...fam.tags, `nema${frame}`, `nema ${frame}`],
  });
}

const nema17: ComponentFamily = {
  id: 'nema17',
  name: 'NEMA 17 stepper motor',
  category: 'Motors and motion/Stepper motors',
  manufacturer: 'NEMA frame (any brand)',
  mpn: 'NEMA 17 / 42 mm',
  description: '42 mm hybrid stepper: 31 mm M3 hole pattern, Ø22 pilot, Ø5 shaft (3D printers, CNC).',
  tags: ['stepper', 'stepper motor', 'nema17', 'nema 17', '42mm', 'motor', '17hs', '3d printer'],
  aliases: ['17HS4401', '17HS19-2004S1', '42 stepper'],
  params: [{ key: 'length', label: 'Body length', options: [34, 40, 48, 60], unit: 'mm', default: 40 }],
  popularity: 0.95,
  related: ['gt2-pulley', 'iso4762', 'leadscrew-tr8'],
  alternatives: ['nema23', 'byj48'],
  matchVariant: (q) => {
    const m = /(\d{2})\s*mm\s*(?:long|body|length)/i.exec(q);
    return m ? { length: nearest([34, 40, 48, 60], +m[1]) } : null;
  },
  build(v) {
    return nemaSpec(this, 17, [34, 40, 48, 60].includes(Number(v.length)) ? Number(v.length) : 40);
  },
};

const nema23: ComponentFamily = {
  id: 'nema23',
  name: 'NEMA 23 stepper motor',
  category: 'Motors and motion/Stepper motors',
  manufacturer: 'NEMA frame (any brand)',
  mpn: 'NEMA 23 / 57 mm',
  description: '57 mm hybrid stepper: 47.14 mm hole pattern, Ø38.1 pilot, Ø6.35 shaft.',
  tags: ['stepper', 'stepper motor', 'nema23', 'nema 23', '57mm', 'motor', 'cnc'],
  aliases: ['23HS22', '57 stepper'],
  params: [{ key: 'length', label: 'Body length', options: [41, 56, 76], unit: 'mm', default: 56 }],
  popularity: 0.7,
  related: ['iso4762'],
  alternatives: ['nema17'],
  build(v) {
    return nemaSpec(this, 23, [41, 56, 76].includes(Number(v.length)) ? Number(v.length) : 56);
  },
};

const byj48: ComponentFamily = {
  id: 'byj48',
  name: '28BYJ-48 geared stepper motor',
  category: 'Motors and motion/Stepper motors',
  manufacturer: 'Changzhou Fulling Motor',
  mpn: '28BYJ48-12-300-01',
  description: 'Unipolar 5-wire geared stepper, 1:64 reduction, Ø28 mm.',
  tags: ['stepper', 'stepper motor', 'geared', 'unipolar', 'uln2003', 'small motor'],
  aliases: ['28BYJ-48', 'BYJ48'],
  popularity: 0.8,
  alternatives: ['nema17', 'sg90'],
  build() {
    const tabT = 1;
    const ears = ext(rect(42, 7, { c: true, r: 3.5 }), tabT, [0, 0, -tabT], 'z', [circ(4.2, 17.5, 0), circ(4.2, -17.5, 0)]);
    return specOf(this, 1, {
      verification: worst('manufacturer', 'estimated'),
      fidelity: 'simplified',
      dims: [
        dim('body', 'Body diameter', 28, 'mm', 'manufacturer', 'fulling'),
        dim('bodyL', 'Body length', 19, 'mm', 'manufacturer', 'fulling'),
        dim('holes', 'Mounting holes', '2 × Ø4.2 ±0.1 @ 35 ±0.1', '', 'manufacturer', 'fulling'),
        dim('earR', 'Ear radius', 3.5, 'mm', 'manufacturer', 'fulling'),
        dim('shaft', 'Shaft Ø / flats', 'Ø5 / 3', 'mm', 'manufacturer', 'fulling'),
        dim('shaftOff', 'Shaft offset from body centre', 8, 'mm', 'manufacturer', 'fulling'),
        dim('shaftL', 'Shaft length from face', 10, 'mm', 'manufacturer', 'fulling'),
        dim('earT', 'Ear thickness', tabT, 'mm', 'estimated', undefined, 'Not dimensioned in the datasheet'),
        dim('ratio', 'Gear reduction', '1:64', '', 'manufacturer', 'fulling'),
      ],
      mass: undefined,
      links: { datasheet: 'https://www.raspberrypi-spy.co.uk/wp-content/uploads/2012/07/Stepper-Motor-28BJY-48-Datasheet.pdf' },
      sources: [src('fulling', 'Changzhou Fulling Motor — 28BYJ48-12-300-01 datasheet (via Yooni Trading)', 'manufacturer', 'https://www.raspberrypi-spy.co.uk/wp-content/uploads/2012/07/Stepper-Motor-28BJY-48-Datasheet.pdf', 'Dimensions (mm)')],
      notes: ['Wire housing shown as a box envelope (14.5 mm wide).'],
      parts: [
        { name: 'Motor body', color: COLORS.silver, material: 'steel', solid: union(cyl(28, 19, [0, 0, -19]), ears) },
        { name: 'Wire housing', color: COLORS.blue, material: 'abs', solid: box(14.5, 3.5, 16, [-7.25, -17.5, -18]) },
        { name: 'Shaft', color: COLORS.brass, material: 'brass', solid: union(cyl(9, 1.5, [0, 8, 0]), cut(cyl(5, 10, [0, 8, 0]), box(6, 1, 6.01, [-3, 8 + 1.5, 4]), box(6, 1, 6.01, [-3, 8 - 2.5, 4]))) },
      ],
      interfaces: {
        holes: [
          { id: 'h1', label: 'Mounting hole 1', p: [17.5, 0, 0], axis: [0, 0, -1], d: 4.2, kind: 'mounting', fastener: 'M4 / M3', status: 'manufacturer', src: 'fulling' },
          { id: 'h2', label: 'Mounting hole 2', p: [-17.5, 0, 0], axis: [0, 0, -1], d: 4.2, kind: 'mounting', fastener: 'M4 / M3', status: 'manufacturer', src: 'fulling' },
        ],
        shafts: [{ id: 'shaft', label: 'Output shaft Ø5 (3 mm flats)', p: [0, 8, 1.5], axis: [0, 0, 1], d: 5, length: 8.5, flat: 3, status: 'manufacturer', src: 'fulling' }],
        mounts: [{ id: 'face', label: 'Mounting face', p: [0, 0, 0], n: [0, 0, 1], pattern: '2 × Ø4.2 @ 35 mm', status: 'manufacturer', src: 'fulling' }],
        electrical: [
          { key: 'v', label: 'Rated voltage', value: 12, unit: 'V', status: 'manufacturer', src: 'fulling' },
          { key: 'r', label: 'Resistance per phase', value: 300, unit: 'Ω', status: 'manufacturer', src: 'fulling' },
          { key: 'step', label: 'Step angle', value: '5.625° / 64', unit: '', status: 'manufacturer', src: 'fulling' },
          { key: 'torque', label: 'Pull-in torque @500 pps', value: '≥ 300', unit: 'g·cm', status: 'manufacturer', src: 'fulling' },
        ],
      },
    });
  },
};

// ---------- hobby servos ----------

const servoBody = (L: number, W: number, H: number, tabSpan: number, tabZ: number, tabT: number, towerD: number, towerX: number, top: number, splineD: number, holeD: number): Solid[] => {
  const tabs = ext(rect(tabSpan, W, { c: true }), tabT, [0, 0, tabZ], 'z', [circ(holeD, (tabSpan + L) / 4, 0), circ(holeD, -(tabSpan + L) / 4, 0)]);
  const towerTop = H + (top - H) * 0.45;
  return [union(cbox(L, W, H), tabs, cyl(towerD, towerTop - H, [towerX, 0, H])), cyl(splineD, top - towerTop, [towerX, 0, towerTop])];
};

const sg90: ComponentFamily = {
  id: 'sg90',
  name: 'SG90 micro servo',
  category: 'Motors and motion/Servos',
  manufacturer: 'Tower Pro',
  mpn: 'SG90',
  description: '9 g micro servo, ~180° travel, 4.8 V.',
  tags: ['servo', 'micro servo', '9g servo', 'rc servo', 'hobby servo', 'pwm'],
  aliases: ['9g servo', 'TowerPro SG90'],
  popularity: 0.9,
  related: ['arduino-uno-r3'],
  alternatives: ['mg996r', 'byj48'],
  build() {
    const [body, spline] = servoBody(22.2, 11.8, 22.7, 32.2, 16, 2.5, 11.8, 22.2 / 2 - 5.9, 31, 4.8, 2);
    const hx = (32.2 + 22.2) / 4;
    return specOf(this, 1, {
      verification: worst('manufacturer', 'estimated'),
      fidelity: 'simplified',
      dims: [
        dim('L', 'Body length', 22.2, 'mm', 'manufacturer', 'sg90'),
        dim('W', 'Body width', 11.8, 'mm', 'manufacturer', 'sg90'),
        dim('tabs', 'Length over mounting tabs', 32.2, 'mm', 'manufacturer', 'sg90'),
        dim('H', 'Overall height', 31, 'mm', 'manufacturer', 'sg90'),
        dim('tabZ', 'Base to mounting tab', 16, 'mm', 'manufacturer', 'sg90'),
        dim('case', 'Case height', 22.7, 'mm', 'estimated', undefined, 'Not dimensioned on the Tower Pro drawing'),
        dim('holes', 'Tab holes', `Ø2 @ ${(2 * hx).toFixed(1)}`, 'mm', 'estimated', undefined, 'Hole size/spacing not dimensioned; varies between makers'),
      ],
      mass: { value: 9, status: 'manufacturer', src: 'sg90' },
      links: { datasheet: 'https://tams.informatik.uni-hamburg.de/lehre/2023ss/vorlesung/es/doc/sg90.pdf' },
      sources: [src('sg90', 'Tower Pro SG90 datasheet', 'manufacturer', 'https://tams.informatik.uni-hamburg.de/lehre/2023ss/vorlesung/es/doc/sg90.pdf', 'Drawing + specifications')],
      notes: ['Clones vary slightly in tab position and hole size — check your servo.', 'Output tower and spline proportions are approximate.'],
      parts: [
        { name: 'Servo case', color: COLORS.servoBlue, material: 'abs', solid: body },
        { name: 'Output spline', color: COLORS.white, material: 'nylon', solid: spline },
      ],
      interfaces: {
        holes: [
          { id: 'h1', label: 'Tab hole 1', p: [hx, 0, 18.5], axis: [0, 0, -1], d: 2, kind: 'mounting', fastener: 'M2 / 2 mm self-tapping', status: 'estimated' },
          { id: 'h2', label: 'Tab hole 2', p: [-hx, 0, 18.5], axis: [0, 0, -1], d: 2, kind: 'mounting', fastener: 'M2 / 2 mm self-tapping', status: 'estimated' },
        ],
        shafts: [{ id: 'out', label: 'Output spline', p: [22.2 / 2 - 5.9, 0, 26.8], axis: [0, 0, 1], d: 4.8, length: 4.2, status: 'estimated' }],
        mounts: [{ id: 'tabs', label: 'Tab underside', p: [0, 0, 16], n: [0, 0, -1], pattern: 'Body cut-out 22.2 × 11.8 mm', status: 'manufacturer', src: 'sg90' }],
        clearances: [{ id: 'horn', label: 'Horn sweep', min: [-11, -16, 29], max: [22, 16, 33], reason: 'Single-arm horn rotation envelope (approximate)', status: 'estimated' }],
        electrical: [
          { key: 'v', label: 'Operating voltage', value: 4.8, unit: 'V', status: 'manufacturer', src: 'sg90' },
          { key: 'torque', label: 'Stall torque', value: 1.8, unit: 'kgf·cm', status: 'manufacturer', src: 'sg90' },
          { key: 'signal', label: 'Control', value: 'PWM 50 Hz, 1–2 ms', unit: '', status: 'manufacturer', src: 'sg90' },
        ],
      },
    });
  },
};

const mg996r: ComponentFamily = {
  id: 'mg996r',
  name: 'MG996R high-torque servo',
  category: 'Motors and motion/Servos',
  manufacturer: 'Tower Pro',
  mpn: 'MG996R',
  description: 'Standard-size metal-gear servo, 9.4–11 kgf·cm.',
  tags: ['servo', 'standard servo', 'metal gear', 'high torque', 'rc servo', 'pwm'],
  aliases: ['MG995', 'TowerPro MG996R'],
  popularity: 0.8,
  alternatives: ['sg90'],
  build() {
    const [body, spline] = servoBody(40.3, 20, 36.6, 53.6, 26.6, 2.5, 13, 40.3 / 2 - 10, 42.9, 6, 4.5);
    const hx = (53.6 + 40.3) / 4;
    return specOf(this, 1, {
      verification: worst('manufacturer', 'estimated'),
      fidelity: 'simplified',
      dims: [
        dim('L', 'Body length', 40.3, 'mm', 'manufacturer', 'mg996r'),
        dim('W', 'Body width', 20, 'mm', 'manufacturer', 'mg996r'),
        dim('tabs', 'Length over mounting tabs', 53.6, 'mm', 'manufacturer', 'mg996r'),
        dim('case', 'Case height', 36.6, 'mm', 'manufacturer', 'mg996r'),
        dim('tabZ', 'Base to mounting tab', 26.6, 'mm', 'manufacturer', 'mg996r'),
        dim('H', 'Overall height (no horn)', 42.9, 'mm', 'manufacturer', 'mg996r', 'Spec table: 40.7 × 19.7 × 42.9 mm approx.'),
        dim('holes', 'Tab holes', `Ø4.5 @ ${(2 * hx).toFixed(1)}`, 'mm', 'estimated', undefined, 'Not dimensioned in the datasheet'),
      ],
      mass: { value: 55, status: 'manufacturer', src: 'mg996r' },
      links: { datasheet: 'https://www.electronicoscaldas.com/datasheet/MG996R_Tower-Pro.pdf' },
      sources: [src('mg996r', 'Tower Pro MG996R datasheet', 'manufacturer', 'https://www.electronicoscaldas.com/datasheet/MG996R_Tower-Pro.pdf', 'Drawing + specifications')],
      notes: ['Output tower proportions are approximate.'],
      parts: [
        { name: 'Servo case', color: COLORS.black, material: 'abs', solid: body },
        { name: 'Output spline', color: COLORS.brass, material: 'brass', solid: spline },
      ],
      interfaces: {
        holes: [
          { id: 'h1', label: 'Tab hole 1', p: [hx, 0, 29.1], axis: [0, 0, -1], d: 4.5, kind: 'mounting', fastener: 'M4', status: 'estimated' },
          { id: 'h2', label: 'Tab hole 2', p: [-hx, 0, 29.1], axis: [0, 0, -1], d: 4.5, kind: 'mounting', fastener: 'M4', status: 'estimated' },
        ],
        shafts: [{ id: 'out', label: 'Output spline (25T)', p: [40.3 / 2 - 10, 0, 39.3], axis: [0, 0, 1], d: 6, length: 3.6, status: 'estimated' }],
        mounts: [{ id: 'tabs', label: 'Tab underside', p: [0, 0, 26.6], n: [0, 0, -1], pattern: 'Body cut-out 40.3 × 20 mm', status: 'manufacturer', src: 'mg996r' }],
        electrical: [
          { key: 'v', label: 'Operating voltage', value: '4.8–7.2', unit: 'V', status: 'manufacturer', src: 'mg996r' },
          { key: 'torque', label: 'Stall torque', value: '9.4 (4.8 V) / 11 (6 V)', unit: 'kgf·cm', status: 'manufacturer', src: 'mg996r' },
          { key: 'stall', label: 'Stall current (6 V)', value: 2.5, unit: 'A', status: 'manufacturer', src: 'mg996r' },
          { key: 'run', label: 'Running current (6 V)', value: '500–900', unit: 'mA', status: 'manufacturer', src: 'mg996r' },
        ],
      },
    });
  },
};

// ---------- DC gear motor ----------

const microGear: ComponentFamily = {
  id: 'pololu-micro-metal',
  name: 'Micro metal gearmotor 75:1 HP 6V',
  category: 'Motors and motion/DC motors',
  manufacturer: 'Pololu',
  mpn: '2361',
  description: 'Brushed DC micro gearmotor (N20 form factor), 75.81:1, 410 rpm at 6 V.',
  tags: ['dc motor', 'gear motor', 'gearmotor', 'n20', 'micro metal gearmotor', 'robot', 'brushed'],
  aliases: ['N20 motor', 'micro gearmotor', 'Pololu 2361'],
  popularity: 0.6,
  alternatives: ['byj48', 'sg90'],
  build() {
    return specOf(this, 1, {
      verification: worst('manufacturer', 'estimated'),
      fidelity: 'envelope',
      dims: [
        ...sizeDims(26, 10, 12, 'manufacturer', 'pololu', 'Pololu: 10 × 12 × 25 mm; footnote gives 26 mm body length'),
        dim('shaft', 'Output shaft', 'Ø3 D-shaft, 9 mm', '', 'manufacturer', 'pololu'),
        dim('ratio', 'Gear ratio', '75.81:1', '', 'manufacturer', 'pololu'),
        dim('shaftPos', 'Shaft position on gearbox face', 'centred', '', 'estimated', undefined, 'See Pololu dimension diagram'),
      ],
      mass: { value: 9.5, status: 'manufacturer', src: 'pololu' },
      links: { product: 'https://www.pololu.com/product/2361', datasheet: 'https://www.pololu.com/product/2361/specs' },
      sources: [src('pololu', 'Pololu #2361 specifications', 'manufacturer', 'https://www.pololu.com/product/2361/specs')],
      notes: ['Motor can and gearbox shown as one envelope.'],
      parts: [
        { name: 'Gearmotor', color: COLORS.silver, material: 'steel', solid: box(26, 10, 12, [-26, -5, -6]) },
        { name: 'Output shaft', color: COLORS.zinc, material: 'steel', solid: cut(cyl(3, 9, [0, 0, 0], 'x'), box(9.01, 3, 1, [0, -1.5, 1])) },
      ],
      interfaces: {
        shafts: [{ id: 'out', label: 'Output shaft Ø3 D', p: [0, 0, 0], axis: [1, 0, 0], d: 3, length: 9, flat: 2.5, status: 'manufacturer', src: 'pololu' }],
        mounts: [{ id: 'face', label: 'Gearbox face', p: [0, 0, 0], n: [1, 0, 0], status: 'estimated' }],
        electrical: [
          { key: 'v', label: 'Nominal voltage', value: 6, unit: 'V', status: 'manufacturer', src: 'pololu' },
          { key: 'rpm', label: 'No-load speed @ 6 V', value: 410, unit: 'rpm', status: 'manufacturer', src: 'pololu' },
          { key: 'stall', label: 'Stall current @ 6 V', value: 1.6, unit: 'A', status: 'manufacturer', src: 'pololu' },
        ],
      },
    });
  },
};

// ---------- HIWIN MGN linear guides ----------

const S_HIWIN = src('hiwin', 'HIWIN MG Series Miniature Linear Guideway catalogue G99TE24-2410', 'manufacturer', 'https://s3.amazonaws.com/www.motionusa.com/hiwin/2025/MG%20Series-2025.pdf', 'MGN-C/MGN-H dimension table, p. 89');

interface MgnRow {
  H: number;
  H1: number;
  N: number;
  W: number;
  B: number;
  M: string;
  WR: number;
  HR: number;
  D: number;
  h: number;
  d: number;
  P: number;
  E: number;
  bolt: string;
  rail: number;
  C: Record<'C' | 'H', number>;
  L1: Record<'C' | 'H', number>;
  L: Record<'C' | 'H', number>;
  kg: Record<'C' | 'H', number>;
  load: Record<'C' | 'H', [number, number]>;
}

const MGN: Record<string, MgnRow> = {
  '7': { H: 8, H1: 1.5, N: 5, W: 17, B: 12, M: 'M2×2.5', WR: 7, HR: 4.8, D: 4.2, h: 2.3, d: 2.4, P: 15, E: 5, bolt: 'M2×6', rail: 0.22, C: { C: 8, H: 13 }, L1: { C: 13.5, H: 21.8 }, L: { C: 22.5, H: 30.8 }, kg: { C: 0.01, H: 0.015 }, load: { C: [0.98, 1.24], H: [1.37, 1.96] } },
  '9': { H: 10, H1: 2, N: 5.5, W: 20, B: 15, M: 'M3×3', WR: 9, HR: 6.5, D: 6, h: 3.5, d: 3.5, P: 20, E: 7.5, bolt: 'M3×8', rail: 0.38, C: { C: 10, H: 16 }, L1: { C: 18.9, H: 29.9 }, L: { C: 28.9, H: 39.9 }, kg: { C: 0.016, H: 0.026 }, load: { C: [1.86, 2.55], H: [2.55, 4.02] } },
  '12': { H: 13, H1: 3, N: 7.5, W: 27, B: 20, M: 'M3×3.5', WR: 12, HR: 8, D: 6, h: 4.5, d: 3.5, P: 25, E: 10, bolt: 'M3×8', rail: 0.65, C: { C: 15, H: 20 }, L1: { C: 21.7, H: 32.4 }, L: { C: 34.7, H: 45.4 }, kg: { C: 0.034, H: 0.054 }, load: { C: [2.84, 3.92], H: [3.72, 5.88] } },
  '15': { H: 16, H1: 4, N: 8.5, W: 32, B: 25, M: 'M3×4', WR: 15, HR: 10, D: 6, h: 4.5, d: 3.5, P: 40, E: 15, bolt: 'M3×10', rail: 1.06, C: { C: 20, H: 25 }, L1: { C: 26.7, H: 43.4 }, L: { C: 42.1, H: 58.8 }, kg: { C: 0.059, H: 0.092 }, load: { C: [4.61, 5.59], H: [6.37, 9.11] } },
};

const mgn: ComponentFamily = {
  id: 'hiwin-mgn',
  name: 'HIWIN MGN miniature linear guide',
  category: 'Motors and motion/Linear rails',
  manufacturer: 'HIWIN',
  mpn: 'MGN12H',
  description: 'Miniature linear guideway: rail + carriage (C = standard, H = long block).',
  tags: ['linear rail', 'linear guide', 'mgn12', 'mgn', 'carriage', 'guideway', 'slide', 'rail'],
  aliases: ['MGN12H', 'MGN9H', 'MGN15H', 'MGN12C'],
  params: [
    { key: 'size', label: 'Size', options: ['7', '9', '12', '15'], default: '12' },
    { key: 'block', label: 'Block', options: ['C', 'H'], default: 'H' },
    { key: 'length', label: 'Rail length', options: [100, 150, 200, 250, 300, 350, 400, 500, 600], unit: 'mm', default: 300 },
  ],
  popularity: 0.85,
  related: ['iso4762', 'nema17'],
  alternatives: ['lmuu'],
  matchVariant: (q) => {
    const m = /mgn\s?(7|9|12|15)\s?([ch])?/i.exec(q);
    return m ? { size: m[1], ...(m[2] ? { block: m[2].toUpperCase() } : {}) } : null;
  },
  build(v) {
    const size = MGN[String(v.size)] ? String(v.size) : '12';
    const blk = v.block === 'C' ? 'C' : 'H';
    const len = [100, 150, 200, 250, 300, 350, 400, 500, 600].includes(Number(v.length)) ? Number(v.length) : 300;
    const r = MGN[size];
    // rail along X from 0 to len, centred on Y, sitting on z = 0
    const n = Math.floor((len - 2 * r.E) / r.P + 1e-9) + 1;
    const e = (len - (n - 1) * r.P) / 2;
    const xs = Array.from({ length: n }, (_x, i) => e + i * r.P);
    const rail = cut(box(len, r.WR, r.HR, [0, -r.WR / 2, 0]), ...xs.map((x) => cyl(r.d, r.HR + 0.02, [x, 0, -0.01])), ...xs.map((x) => cyl(r.D, r.h + 0.01, [x, 0, r.HR - r.h])));
    // carriage centred on the rail mid-length
    const L = r.L[blk],
      L1 = r.L1[blk],
      C = r.C[blk];
    const cx = len / 2;
    const bh = [
      [cx - C / 2, -r.B / 2],
      [cx + C / 2, -r.B / 2],
      [cx + C / 2, r.B / 2],
      [cx - C / 2, r.B / 2],
    ];
    const thread = parseFloat(r.M.slice(1));
    const depth = parseFloat(r.M.split('×')[1]);
    const block = cut(
      union(box(L1, r.W, r.H - r.H1, [cx - L1 / 2, -r.W / 2, r.H1]), box(L, r.W * 0.84, r.H - r.H1 - 0.5, [cx - L / 2, -r.W * 0.42, r.H1 + 0.25])),
      box(L + 1, r.WR + 0.6, r.HR - r.H1 + 0.3, [cx - L / 2 - 0.5, -r.WR / 2 - 0.3, r.H1 - 0.01]),
      ...bh.map(([x, y]) => cyl(thread, depth + 0.01, [x, y, r.H - depth])),
    );
    const name = `MGN${size}${blk}`;
    return specOf(this, 1, {
      name: `HIWIN ${name} block + MGN${size}R rail ${len} mm`,
      mpn: `${name}1R${len}Z0C`,
      variant: { size, block: blk, length: len },
      verification: 'manufacturer',
      fidelity: 'simplified',
      dims: [
        dim('H', 'Assembly height H', r.H, 'mm', 'manufacturer', 'hiwin'),
        dim('W', 'Block width W', r.W, 'mm', 'manufacturer', 'hiwin'),
        dim('L', 'Block length L', L, 'mm', 'manufacturer', 'hiwin'),
        dim('B', 'Hole spacing B', r.B, 'mm', 'manufacturer', 'hiwin'),
        dim('C', 'Hole spacing C', C, 'mm', 'manufacturer', 'hiwin'),
        dim('M', 'Block thread', r.M, '', 'manufacturer', 'hiwin'),
        dim('WR', 'Rail width WR', r.WR, 'mm', 'manufacturer', 'hiwin'),
        dim('HR', 'Rail height HR', r.HR, 'mm', 'manufacturer', 'hiwin'),
        dim('P', 'Rail hole pitch P', r.P, 'mm', 'manufacturer', 'hiwin'),
        dim('E', 'Rail end distance E', r.E, 'mm', 'manufacturer', 'hiwin', 'Catalogue standard E; actual ends here are centred for the chosen length'),
        dim('railBolt', 'Rail bolt', r.bolt, '', 'manufacturer', 'hiwin'),
        dim('C0', 'Load rating C / C0', `${r.load[blk][0]} / ${r.load[blk][1]}`, 'kN', 'manufacturer', 'hiwin'),
        dim('length', 'Rail length', len, 'mm', 'manufacturer', 'hiwin', 'As ordered'),
      ],
      mass: { value: Math.round((r.kg[blk] + (r.rail * len) / 1000) * 1000), status: 'manufacturer', src: 'hiwin' },
      links: { product: 'https://www.hiwin.com/linear-guideways/', datasheet: 'https://s3.amazonaws.com/www.motionusa.com/hiwin/2025/MG%20Series-2025.pdf' },
      sources: [S_HIWIN],
      notes: ['Block end seals, grease nipple and ball recirculation not modelled.'],
      parts: [
        { name: `MGN${size}R rail`, color: COLORS.silver, material: 'stainless', solid: rail },
        { name: `${name} block`, color: COLORS.steel, material: 'stainless', solid: block },
      ],
      interfaces: {
        holes: [
          ...bh.map(([x, y], i) => ({ id: `b${i + 1}`, label: `Block thread ${i + 1}`, p: [x, y, r.H] as V3, axis: [0, 0, -1] as V3, d: thread, depth, thread: r.M.split('×')[0], kind: 'threaded' as const, status: 'manufacturer' as const, src: 'hiwin' })),
          ...xs.map((x, i) => ({ id: `r${i + 1}`, label: `Rail hole ${i + 1}`, p: [x, 0, r.HR] as V3, axis: [0, 0, -1] as V3, d: r.d, depth: r.HR, kind: 'mounting' as const, fastener: r.bolt, status: 'manufacturer' as const, src: 'hiwin' })),
        ],
        mounts: [
          { id: 'block', label: 'Carriage top', p: [cx, 0, r.H], n: [0, 0, 1], pattern: `${r.B} × ${C} mm, ${r.M.split('×')[0]} ×4`, status: 'manufacturer', src: 'hiwin' },
          { id: 'rail', label: 'Rail base', p: [len / 2, 0, 0], n: [0, 0, -1], pattern: `${r.bolt} @ ${r.P} mm pitch`, status: 'manufacturer', src: 'hiwin' },
        ],
        clearances: [{ id: 'travel', label: 'Carriage travel', min: [L / 2, -r.W / 2, r.H1], max: [len - L / 2, r.W / 2, r.H], reason: 'Keep the travel path clear', status: 'manufacturer', src: 'hiwin' }],
      },
      tags: [...this.tags, `mgn${size}`, `mgn${size}${blk.toLowerCase()}`],
    });
  },
};

// ---------- lead screw ----------

const leadscrew: ComponentFamily = {
  id: 'leadscrew-tr8',
  name: 'Trapezoidal lead screw Tr8×8 (P2, 4 starts)',
  category: 'Motors and motion/Lead screws',
  manufacturer: 'Standard part',
  mpn: 'Tr8×8(P2)',
  description: 'Ø8 mm trapezoidal lead screw, 8 mm lead (2 mm pitch, 4 starts), common on 3D printers.',
  tags: ['lead screw', 'leadscrew', 'tr8', 't8', 'acme', 'trapezoidal', 'z axis', 'threaded rod'],
  aliases: ['T8 lead screw', 'Tr8x8'],
  params: [{ key: 'length', label: 'Length', options: [100, 150, 200, 250, 300, 350, 400, 500], unit: 'mm', default: 300 }],
  popularity: 0.6,
  related: ['nema17', 'iso15-bearing'],
  build(v) {
    const L = Number(v.length) || 300;
    return specOf(this, 1, {
      name: `Lead screw Tr8×8 × ${L} mm`,
      variant: { length: L },
      verification: 'standard',
      fidelity: 'envelope',
      dims: [dim('d', 'Major diameter', 8, 'mm', 'standard', 'iso2904'), dim('P', 'Pitch', 2, 'mm', 'standard', 'iso2904'), dim('lead', 'Lead (4 starts)', 8, 'mm', 'standard', 'iso2904'), dim('length', 'Length', L, 'mm', 'standard', 'iso2904', 'As ordered')],
      links: {},
      sources: [src('iso2904', 'ISO 2904 — Metric trapezoidal screw threads (basic profile)', 'standard')],
      notes: ['Thread shown as its major-diameter envelope.'],
      parts: [{ name: 'Lead screw', color: COLORS.silver, material: 'stainless', solid: cyl(8, L) }],
      interfaces: { shafts: [{ id: 'screw', label: 'Tr8×8 thread', p: [0, 0, 0], axis: [0, 0, 1], d: 8, length: L, status: 'standard', src: 'iso2904' }] },
    });
  },
};

// ---------- GT2 pulley ----------

const gt2: ComponentFamily = {
  id: 'gt2-pulley',
  name: 'GT2 timing pulley (2 mm pitch)',
  category: 'Motors and motion/Gears, belts and pulleys',
  manufacturer: 'Generic (Gates 2GT profile)',
  mpn: 'GT2-20T-5mm',
  description: 'Timing pulley for 6 mm GT2 belt. Pitch diameter from the 2 mm pitch; hub and flanges typical.',
  tags: ['pulley', 'gt2', 'timing pulley', 'belt', '20t', '3d printer', 'gear'],
  aliases: ['GT2 20T', 'GT2 16T', '2GT pulley'],
  params: [
    { key: 'teeth', label: 'Teeth', options: [16, 20, 30, 36, 40, 60], default: 20 },
    { key: 'bore', label: 'Bore', options: [5, 6.35, 8], unit: 'mm', default: 5 },
  ],
  popularity: 0.7,
  related: ['nema17', 'iso15-bearing'],
  matchVariant: (q) => {
    const t = /(\d{2})\s*t\b/i.exec(q) ?? /(\d{2})\s*teeth/i.exec(q);
    const b = /(\d(?:\.\d+)?)\s*mm\s*bore/i.exec(q) ?? /bore\s*(\d(?:\.\d+)?)/i.exec(q);
    if (!t && !b) return null;
    return { ...(t ? { teeth: nearest([16, 20, 30, 36, 40, 60], +t[1]) } : {}), ...(b ? { bore: nearest([5, 6.35, 8], +b[1]) } : {}) };
  },
  build(v) {
    const z = [16, 20, 30, 36, 40, 60].includes(Number(v.teeth)) ? Number(v.teeth) : 20;
    const bore = [5, 6.35, 8].includes(Number(v.bore)) ? Number(v.bore) : 5;
    const pd = (z * 2) / Math.PI;
    const od = pd - 0.508;
    const flange = od + 3.5;
    const hubD = Math.max(bore + 6, Math.min(od, 16));
    const toothW = 7,
      flT = 1,
      hubL = 7;
    const solid = cut(union(cyl(hubD, hubL), cyl(flange, flT, [0, 0, hubL]), cyl(od, toothW, [0, 0, hubL + flT]), cyl(flange, flT, [0, 0, hubL + flT + toothW])), cyl(bore, 30, [0, 0, -1]), cyl(3, hubD, [0, 0, hubL / 2], 'x'));
    return specOf(this, 1, {
      name: `GT2 pulley ${z}T, Ø${bore} bore`,
      mpn: `GT2-${z}T-${bore}mm`,
      variant: { teeth: z, bore },
      verification: worst('standard', 'estimated'),
      fidelity: 'envelope',
      dims: [
        dim('teeth', 'Teeth', z, '', 'standard', 'gt2'),
        dim('pd', 'Pitch diameter', +pd.toFixed(3), 'mm', 'standard', 'gt2', 'N × 2 mm / π'),
        dim('od', 'Outside diameter', +od.toFixed(3), 'mm', 'standard', 'gt2', 'PD − 2 × 0.254 mm pitch-line offset'),
        dim('bore', 'Bore', bore, 'mm', 'estimated', undefined, 'As selected'),
        dim('hub', 'Hub / flange / tooth width', `Ø${hubD.toFixed(1)}×${hubL} / Ø${flange.toFixed(1)} / ${toothW}`, '', 'estimated', undefined, 'Typical for 6 mm belt pulleys; varies by maker'),
      ],
      links: {},
      sources: [src('gt2', 'Gates PowerGrip GT2 2 mm pitch profile (pitch diameter = N·p/π)', 'standard')],
      notes: ['Teeth shown as the outside-diameter envelope; one M3 set-screw hole.'],
      parts: [{ name: `GT2 ${z}T pulley`, color: COLORS.aluminium, material: 'aluminium', solid }],
      interfaces: {
        holes: [{ id: 'bore', label: `Bore Ø${bore}`, p: [0, 0, 0], axis: [0, 0, 1], d: bore, depth: hubL + 2 * flT + toothW, kind: 'bore', status: 'estimated' }],
        shafts: [{ id: 'belt', label: `Belt pitch circle Ø${pd.toFixed(2)}`, p: [0, 0, hubL + flT], axis: [0, 0, 1], d: pd, length: toothW, status: 'standard', src: 'gt2' }],
      },
      tags: [...this.tags, `${z}t`],
    });
  },
};

// ---------- spur gear (module, envelope) ----------

const spur: ComponentFamily = {
  id: 'spur-gear',
  name: 'Spur gear (metric module, 20°)',
  category: 'Motors and motion/Gears, belts and pulleys',
  manufacturer: 'Standard part',
  mpn: 'Module m, z teeth',
  description: 'Involute spur gear per ISO 53 basic rack; shown as tip-circle envelope with pitch data.',
  tags: ['gear', 'spur gear', 'module', 'involute', 'pinion'],
  params: [
    { key: 'module', label: 'Module', options: [0.5, 0.8, 1, 1.5, 2], unit: 'mm', default: 1 },
    { key: 'teeth', label: 'Teeth', options: [12, 15, 16, 20, 24, 30, 36, 40, 48, 60], default: 20 },
    { key: 'width', label: 'Face width', options: [3, 5, 6, 8, 10, 15, 20], unit: 'mm', default: 6 },
  ],
  popularity: 0.4,
  build(v) {
    const m = Number(v.module) || 1,
      z = Number(v.teeth) || 20,
      b = Number(v.width) || 6;
    const d = m * z,
      da = m * (z + 2),
      df = m * (z - 2.5);
    return specOf(this, 1, {
      name: `Spur gear m${m} z${z} b${b}`,
      variant: { module: m, teeth: z, width: b },
      verification: 'standard',
      fidelity: 'envelope',
      dims: [dim('d', 'Pitch diameter', d, 'mm', 'standard', 'iso53'), dim('da', 'Tip diameter', da, 'mm', 'standard', 'iso53'), dim('df', 'Root diameter', df, 'mm', 'standard', 'iso53'), dim('b', 'Face width', b, 'mm', 'estimated', undefined, 'As selected'), dim('alpha', 'Pressure angle', 20, 'deg', 'standard', 'iso53')],
      links: {},
      sources: [src('iso53', 'ISO 53 — Standard basic rack tooth profile (addendum 1 m, dedendum 1.25 m)', 'standard')],
      notes: ['Teeth not modelled: tip-circle envelope. Centre distance = m (z1 + z2) / 2.'],
      parts: [{ name: `Gear z${z}`, color: COLORS.brass, material: 'brass', solid: ring(da, Math.max(m * 3, Math.min(df * 0.4, 8)), b) }],
      interfaces: { shafts: [{ id: 'pitch', label: `Pitch circle Ø${d}`, p: [0, 0, 0], axis: [0, 0, 1], d, length: b, status: 'standard', src: 'iso53' }] },
    });
  },
};

// ---------- aluminium extrusion (estimated profile) ----------

function slotProfile(size: number, cells: number, slot: number, slotDepth: number, bore: number): Solid {
  const W = size * cells;
  const cutters: Solid[] = [];
  for (let c = 0; c < cells; c++) {
    const cx = size / 2 + c * size;
    // top & bottom slots of each cell
    cutters.push(box(slot, slotDepth + 0.01, 1e3, [cx - slot / 2, -0.01, -1]), box(slot, slotDepth + 0.01, 1e3, [cx - slot / 2, size - slotDepth, -1]));
  }
  // end slots
  cutters.push(box(slotDepth + 0.01, slot, 1e3, [-0.01, size / 2 - slot / 2, -1]), box(slotDepth + 0.01, slot, 1e3, [W - slotDepth, size / 2 - slot / 2, -1]));
  for (let c = 0; c < cells; c++) cutters.push(cyl(bore, 1e3, [size / 2 + c * size, size / 2, -1]));
  return union(box(W, size, 1), ...cutters);
}

const extrusion: ComponentFamily = {
  id: 'alu-extrusion-20',
  name: 'Aluminium T-slot extrusion 20 series',
  category: 'Mechanical hardware/Aluminium extrusion',
  manufacturer: 'Generic 20 mm series (Misumi HFS5 / V-Slot type)',
  mpn: '2020 / 2040',
  description: '20 × 20 / 20 × 40 mm slotted aluminium profile, 6 mm slots, M5 tappable bore. Profile simplified.',
  tags: ['extrusion', 'aluminium profile', 'aluminum', '2020', '2040', 't-slot', 'v-slot', 'frame', 'structural profile'],
  aliases: ['2020 profile', '2040 profile', 'HFS5-2020', 'V-slot'],
  params: [
    { key: 'profile', label: 'Profile', options: ['2020', '2040'], default: '2020' },
    { key: 'length', label: 'Length', options: [100, 150, 200, 250, 300, 400, 500, 600, 800, 1000], unit: 'mm', default: 300 },
  ],
  popularity: 0.85,
  related: ['iso4762', 'hiwin-mgn'],
  matchVariant: (q) => {
    const p = /\b(2020|2040)\b/.exec(q);
    const l = /(\d{3,4})\s*mm/.exec(q);
    if (!p && !l) return null;
    return { ...(p ? { profile: p[1] } : {}), ...(l ? { length: nearest([100, 150, 200, 250, 300, 400, 500, 600, 800, 1000], +l[1]) } : {}) };
  },
  build(v) {
    const prof = v.profile === '2040' ? '2040' : '2020';
    const L = Number(v.length) || 300;
    const cells = prof === '2040' ? 2 : 1;
    const slot = 6,
      depth = 6,
      bore = 4.2;
    // build the 2D-ish profile as cuts from a prism
    const W = 20 * cells;
    const cutters: Solid[] = [];
    for (let c = 0; c < cells; c++) {
      const cx = 10 + c * 20;
      cutters.push(box(slot, depth + 0.01, L + 2, [cx - slot / 2, -0.01, -1]), box(slot, depth + 0.01, L + 2, [cx - slot / 2, 20 - depth, -1]), cyl(bore, L + 2, [cx, 10, -1]));
    }
    cutters.push(box(depth + 0.01, slot, L + 2, [-0.01, 10 - slot / 2, -1]), box(depth + 0.01, slot, L + 2, [W - depth, 10 - slot / 2, -1]));
    void slotProfile;
    const solid = cut(box(W, 20, L), ...cutters);
    return specOf(this, 1, {
      name: `Aluminium extrusion ${prof} × ${L} mm`,
      mpn: `${prof}-${L}`,
      variant: { profile: prof, length: L },
      verification: 'estimated',
      fidelity: 'envelope',
      dims: [dim('section', 'Section', `${W} × 20`, 'mm', 'estimated', 'electrokit'), dim('slot', 'Slot width', slot, 'mm', 'estimated', 'electrokit'), dim('slotDepth', 'Slot depth', depth, 'mm', 'estimated', 'electrokit'), dim('bore', 'Centre bore (M5 tap)', bore, 'mm', 'estimated', 'electrokit', 'M5 tap drill'), dim('length', 'Length', L, 'mm', 'estimated', undefined, 'As ordered')],
      materials: ['6060 / 6063-T5 aluminium, anodised'],
      mass: undefined,
      links: { product: 'https://us.openbuilds.com/v-slot-20x20-linear-rail' },
      sources: [src('electrokit', 'Electrokit — V-slot 2020 listing (distributor data)', 'distributor', 'https://www.electrokit.com/en/product/v-slot-2020-natural-anodized-500mm/')],
      notes: ['Profile detail (T-slot undercut, V-groove, lips) is simplified to rectangular slots: verify against your supplier’s drawing before machining.', 'Manufacturer drawings (Misumi HFS5, OpenBuilds) could not be retrieved for verification.'],
      parts: [{ name: `${prof} extrusion`, color: COLORS.aluminium, material: 'aluminium', solid }],
      interfaces: {
        holes: Array.from({ length: cells }, (_x, c) => [
          { id: `end${c}a`, label: `Tapped end bore ${c + 1} (bottom)`, p: [10 + c * 20, 10, 0] as V3, axis: [0, 0, 1] as V3, d: bore, depth: 15, thread: 'M5', kind: 'threaded' as const, status: 'estimated' as const, src: 'electrokit' },
          { id: `end${c}b`, label: `Tapped end bore ${c + 1} (top)`, p: [10 + c * 20, 10, L] as V3, axis: [0, 0, -1] as V3, d: bore, depth: 15, thread: 'M5', kind: 'threaded' as const, status: 'estimated' as const, src: 'electrokit' },
        ]).flat(),
        mounts: [
          { id: 'side', label: 'Slot face', p: [W / 2, 0, L / 2], n: [0, -1, 0], pattern: '6 mm slot (M5 T-nuts)', status: 'estimated', src: 'electrokit' },
          { id: 'end', label: 'End face', p: [W / 2, 10, 0], n: [0, 0, -1], status: 'estimated' },
        ],
      },
      tags: [...this.tags, prof],
    });
  },
};

export const MOTION: ComponentFamily[] = [ballBearing, lmuu, nema17, nema23, byj48, sg90, mg996r, microGear, mgn, leadscrew, gt2, spur, extrusion];

void copies;
