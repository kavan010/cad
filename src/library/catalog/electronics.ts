import type { V3 } from '../../core/math';
import type { ComponentFamily, ConnectorIF, HoleIF, Solid, Verification } from '../types';
import { boardHole, box, cbox, circ, COLORS, copies, cut, cyl, dim, ext, pinGrid, rect, sizeDims, specOf, src, union, worst } from './helpers';

// ---------------------------------------------------------------------------
// Electronics: development boards, single-board computers, modules, sensors,
// displays, connectors, switches, relays, power and regulators.
//
// Board convention: origin at the lower-left corner of the PCB outline (as in
// the manufacturers' drawings), PCB bottom at z = 0, components on +Z.
// Mounting holes and outlines are from the official drawings; connector bodies
// are positioned from the drawings and flagged where their size is estimated.
// ---------------------------------------------------------------------------

const PCB_T = 1.6;

function pcb(w: number, h: number, holes: { x: number; y: number; d: number }[], r = 0, t = PCB_T): Solid {
  return ext(rect(w, h, { r }), t, [0, 0, 0], 'z', holes.map((o) => circ(o.d, o.x, o.y)));
}

/** Connector body with a mating direction. */
function conn(id: string, label: string, type: string, min: V3, max: V3, dir: V3, status: Verification, srcId?: string, pins?: number, pitch?: number): { solid: Solid; iface: ConnectorIF } {
  const size: V3 = [max[0] - min[0], max[1] - min[1], max[2] - min[2]];
  const c: V3 = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2];
  // mating face centre: move from the box centre to the face the plug enters
  const p: V3 = [c[0] + (dir[0] * size[0]) / 2, c[1] + (dir[1] * size[1]) / 2, c[2] + (dir[2] * size[2]) / 2];
  return { solid: box(size[0], size[1], size[2], min), iface: { id, label, type, p, dir, status, ...(srcId ? { src: srcId } : {}), ...(pins ? { pins } : {}), ...(pitch ? { pitch } : {}) } };
}

/** 2.54 mm header block: plastic base + square pins, centred on (cx, cy). */
function header(cols: number, rows: number, cx: number, cy: number, z0: number, plastic: number, pinTop: number): Solid {
  const p = 2.54;
  const w = cols * p,
    h = rows * p;
  return union(cbox(w, h, plastic, cx, cy, z0), pinGrid(cols, rows, p, cx - w / 2 + p / 2, cy - h / 2 + p / 2, z0 + plastic, pinTop - z0 - plastic));
}

/** Female header strip (Arduino style). */
function femaleHeader(cols: number, cx: number, cy: number, z0: number, height: number): Solid {
  const p = 2.54;
  return cut(cbox(cols * p, p, height, cx, cy, z0), copies(box(1, 1, 3, [-0.5, -0.5, z0 + height - 2.99]), Array.from({ length: cols }, (_x, i) => [cx - (cols * p) / 2 + p / 2 + i * p, cy, 0] as V3)));
}

// ---------- Arduino UNO R3 ----------

const S_UNO = src('uno-ds', 'Arduino UNO R3 (A000066) datasheet — §5.4 Board Outline & Mounting Holes', 'manufacturer', 'https://docs.arduino.cc/resources/datasheets/A000066-datasheet.pdf', 'p. 11');
const S_UNO_STORE = src('uno-store', 'Arduino Store — UNO R3 tech specs', 'manufacturer', 'https://store.arduino.cc/products/arduino-uno-rev3', 'Tech Specs');

const unoR3: ComponentFamily = {
  id: 'arduino-uno-r3',
  name: 'Arduino UNO R3',
  category: 'Electronics/Microcontroller boards',
  manufacturer: 'Arduino',
  mpn: 'A000066',
  description: 'ATmega328P development board, 14 digital I/O, 6 analog inputs, USB-B and 2.1 mm DC jack.',
  tags: ['arduino', 'uno', 'atmega328p', 'microcontroller', 'board', 'dev board', 'avr', '5v'],
  aliases: ['Arduino Uno', 'UNO Rev3', 'ATmega328P board'],
  popularity: 1,
  related: ['sg90', 'hc-sr04', 'nhd-0216', 'iso4762', 'songle-srd'],
  alternatives: ['arduino-nano', 'arduino-mega2560', 'esp32-wroom-32e', 'rpi-4b'],
  build() {
    const W = 68.6,
      H = 53.4,
      top = PCB_T;
    // hole positions from the drawing: references are the left and top edges
    const holes = [
      { id: 'h1', x: 15.24, y: H - 2.54, st: 'manufacturer' as Verification },
      { id: 'h2', x: 13.97, y: H - 50.8, st: 'estimated' as Verification },
      { id: 'h3', x: 66.04, y: H - 17.78, st: 'manufacturer' as Verification },
      { id: 'h4', x: 66.04, y: H - 45.72, st: 'manufacturer' as Verification },
    ];
    const usb = conn('usb', 'USB-B (programming / 5 V)', 'USB-B', [-6.2, 38.2, top], [9.8, 50.2, top + 10.9], [-1, 0, 0], 'estimated');
    const dc = conn('dc', 'DC barrel jack 2.1 × 5.5 mm (7–12 V)', 'DC barrel 2.1×5.5 mm', [-1.8, 3.3, top], [12.4, 12.3, top + 10.9], [-1, 0, 0], 'estimated');
    const hdrH = 8.5;
    const headers = union(femaleHeader(10, 38.1, H - 2.54, top, hdrH), femaleHeader(8, 61.0, H - 2.54, top, hdrH), femaleHeader(8, 40.6, 2.54, top, hdrH), femaleHeader(6, 58.4, 2.54, top, hdrH));
    return specOf(this, 1, {
      verification: worst('manufacturer'),
      fidelity: 'simplified',
      dims: [
        dim('size.x', 'Board length', W, 'mm', 'manufacturer', 'uno-store'),
        dim('size.y', 'Board width', H, 'mm', 'manufacturer', 'uno-store'),
        dim('holes', 'Mounting holes', '4 × Ø3.20 (126 mil)', '', 'manufacturer', 'uno-ds'),
        dim('h1', 'Hole 1 (from left / top edge)', '15.24 / 2.54', 'mm', 'manufacturer', 'uno-ds', '600 / 100 mil'),
        dim('h2', 'Hole 2 (from left / top edge)', '13.97 / 50.80', 'mm', 'estimated', 'uno-ds', 'Vertical 2000 mil dimensioned; horizontal position scaled from the drawing (≈550 mil)'),
        dim('h34', 'Holes 3–4 (from left / top edge)', '66.04 / 17.78 and 45.72', 'mm', 'manufacturer', 'uno-ds', '2600 / 700 and 1800 mil'),
        dim('pcb', 'PCB thickness', PCB_T, 'mm', 'estimated', undefined, 'Standard 1.6 mm FR-4 assumed'),
        dim('conn', 'USB-B / DC jack bodies', 'positioned from drawing', '', 'estimated', 'uno-ds', 'Connector size and height not dimensioned'),
      ],
      mass: { value: 25, status: 'manufacturer', src: 'uno-store' },
      materials: ['FR-4 PCB'],
      links: { datasheet: 'https://docs.arduino.cc/resources/datasheets/A000066-datasheet.pdf', product: 'https://store.arduino.cc/products/arduino-uno-rev3', cad: 'https://docs.arduino.cc/hardware/uno-rev3/' },
      sources: [S_UNO, S_UNO_STORE],
      notes: ['Board outline simplified to a rectangle (the real board has a stepped/angled right edge).', 'Header strip positions approximate.'],
      parts: [
        { name: 'PCB', color: COLORS.arduino, material: 'fr4', solid: pcb(W, H, holes.map((h) => ({ x: h.x, y: h.y, d: 3.2 }))) },
        { name: 'USB-B', color: COLORS.silver, material: 'steel', solid: usb.solid },
        { name: 'DC jack', color: COLORS.black, material: 'abs', solid: dc.solid },
        { name: 'Headers', color: COLORS.black, material: 'abs', solid: headers },
      ],
      interfaces: {
        holes: holes.map((h) => boardHole(h.id, h.x, h.y, top, 3.2, 'M3', h.st, 'uno-ds')),
        connectors: [usb.iface, dc.iface, { id: 'digital', label: 'Digital I/O D0–D13 header', type: 'Female header 2.54 mm', p: [49.5, H - 2.54, top + hdrH], dir: [0, 0, 1], pins: 18, pitch: 2.54, status: 'estimated' }, { id: 'power', label: 'Power + analog A0–A5 headers', type: 'Female header 2.54 mm', p: [49.5, 2.54, top + hdrH], dir: [0, 0, 1], pins: 14, pitch: 2.54, status: 'estimated' }],
        mounts: [{ id: 'bottom', label: 'Board underside', p: [W / 2, H / 2, 0], n: [0, 0, -1], pattern: '4 × Ø3.2 holes (UNO pattern), use M3 standoffs', status: 'manufacturer', src: 'uno-ds' }],
        clearances: [{ id: 'usb-plug', label: 'USB-B plug', min: [-40, 38.2, top], max: [-6.2, 50.2, top + 10.9], reason: 'USB cable plug and strain relief', status: 'estimated' }, { id: 'dc-plug', label: 'DC plug', min: [-30, 3.3, top], max: [-1.8, 12.3, top + 10.9], reason: 'Barrel plug insertion', status: 'estimated' }],
        electrical: [
          { key: 'vop', label: 'Operating voltage', value: 5, unit: 'V', status: 'manufacturer', src: 'uno-store' },
          { key: 'vin', label: 'Input voltage (recommended)', value: '7–12', unit: 'V', status: 'manufacturer', src: 'uno-store' },
          { key: 'vinMax', label: 'Input voltage (limit)', value: '6–20', unit: 'V', status: 'manufacturer', src: 'uno-store' },
          { key: 'io', label: 'Digital I/O (PWM)', value: '14 (6)', unit: '', status: 'manufacturer', src: 'uno-store' },
          { key: 'adc', label: 'Analog inputs', value: 6, unit: '', status: 'manufacturer', src: 'uno-store' },
          { key: 'iPin', label: 'DC current per I/O pin', value: 20, unit: 'mA', status: 'manufacturer', src: 'uno-store' },
          { key: 'mcu', label: 'Microcontroller', value: 'ATmega328P @ 16 MHz', unit: '', status: 'manufacturer', src: 'uno-store' },
        ],
      },
    });
  },
};

// ---------- Arduino Nano ----------

const nano: ComponentFamily = {
  id: 'arduino-nano',
  name: 'Arduino Nano',
  category: 'Electronics/Microcontroller boards',
  manufacturer: 'Arduino',
  mpn: 'A000005',
  description: 'Breadboard-friendly ATmega328 board with Mini-B USB and 2 × 15 pin headers.',
  tags: ['arduino', 'nano', 'atmega328', 'microcontroller', 'board', 'breadboard', 'avr'],
  aliases: ['Arduino Nano V3'],
  popularity: 0.85,
  related: ['sg90', 'hc-sr04'],
  alternatives: ['arduino-uno-r3', 'esp32-wroom-32e'],
  build() {
    const W = 43.2,
      H = 18;
    const hx = (W - 40.64) / 2,
      hy = (H - 15.24) / 2;
    const holes = [
      [hx, hy],
      [W - hx, hy],
      [W - hx, H - hy],
      [hx, H - hy],
    ];
    const pinsBelow = 6;
    const strip = (y: number) => union(box(15 * 2.54, 2.54, 2.5, [(W - 15 * 2.54) / 2, y - 1.27, -2.5]), pinGrid(15, 1, 2.54, (W - 15 * 2.54) / 2 + 1.27, y, -2.5 - pinsBelow, pinsBelow));
    const rowY = (H - 15.24) / 2;
    const usb = conn('usb', 'Mini-B USB', 'USB Mini-B', [W - 7.6, H / 2 - 3.85, PCB_T], [W + 1.8, H / 2 + 3.85, PCB_T + 4], [1, 0, 0], 'estimated');
    return specOf(this, 1, {
      verification: 'manufacturer',
      fidelity: 'simplified',
      dims: [
        dim('size.x', 'PCB length', W, 'mm', 'manufacturer', 'nano-ds'),
        dim('size.y', 'PCB width', H, 'mm', 'manufacturer', 'nano-ds'),
        dim('pcb', 'PCB thickness', 1.6, 'mm', 'manufacturer', 'nano-ds'),
        dim('holes', 'Mounting holes', '4 × Ø1.8 on 40.64 × 15.24', 'mm', 'manufacturer', 'nano-ds'),
        dim('rows', 'Header row spacing', 15.24, 'mm', 'manufacturer', 'nano-ds'),
        dim('pitch', 'Pin pitch', 2.54, 'mm', 'manufacturer', 'nano-ds'),
        dim('plastic', 'Header plastic', 2.5, 'mm', 'manufacturer', 'nano-ds'),
        dim('length', 'Length incl. USB', 45, 'mm', 'manufacturer', 'nano-docs'),
      ],
      mass: { value: 7, status: 'manufacturer', src: 'nano-docs' },
      links: { datasheet: 'https://docs.arduino.cc/resources/datasheets/A000005-datasheet.pdf', product: 'https://docs.arduino.cc/hardware/nano/' },
      sources: [src('nano-ds', 'Arduino Nano (A000005) datasheet — §6 Mechanical Information', 'manufacturer', 'https://docs.arduino.cc/resources/datasheets/A000005-datasheet.pdf', 'p. 11'), src('nano-docs', 'Arduino Nano documentation page', 'manufacturer', 'https://docs.arduino.cc/hardware/nano/')],
      notes: ['Hole positions assume the pattern is centred on the board (spacing dimensioned).', 'USB connector body and pin length below the plastic are approximate.'],
      parts: [
        { name: 'PCB', color: COLORS.pcbBlue, material: 'fr4', solid: pcb(W, H, holes.map(([x, y]) => ({ x, y, d: 1.8 }))) },
        { name: 'Mini-B USB', color: COLORS.silver, material: 'steel', solid: usb.solid },
        { name: 'Pin headers', color: COLORS.black, material: 'abs', solid: union(strip(rowY), strip(H - rowY)) },
      ],
      interfaces: {
        holes: holes.map(([x, y], i) => boardHole(`h${i + 1}`, x, y, PCB_T, 1.8, 'M1.6', 'manufacturer', 'nano-ds')),
        connectors: [usb.iface, { id: 'pins', label: '2 × 15 pin headers (breadboard)', type: 'Male header 2.54 mm, rows 15.24 mm', p: [W / 2, H / 2, -2.5 - pinsBelow], dir: [0, 0, -1], pins: 30, pitch: 2.54, status: 'manufacturer', src: 'nano-ds' }],
        electrical: [{ key: 'vop', label: 'Operating voltage', value: 5, unit: 'V', status: 'manufacturer', src: 'nano-ds' }, { key: 'mcu', label: 'Microcontroller', value: 'ATmega328 @ 16 MHz', unit: '', status: 'manufacturer', src: 'nano-ds' }],
      },
    });
  },
};

// ---------- Arduino Mega 2560 ----------

const mega: ComponentFamily = {
  id: 'arduino-mega2560',
  name: 'Arduino Mega 2560 Rev3',
  category: 'Electronics/Microcontroller boards',
  manufacturer: 'Arduino',
  mpn: 'A000067',
  description: 'ATmega2560 board: 54 digital I/O, 16 analog inputs, 4 UARTs.',
  tags: ['arduino', 'mega', 'atmega2560', 'microcontroller', 'board', 'avr', '3d printer', 'ramps'],
  aliases: ['Mega 2560', 'Arduino Mega'],
  popularity: 0.7,
  related: ['nema17'],
  alternatives: ['arduino-uno-r3', 'rpi-4b'],
  build() {
    const W = 99,
      H = 53;
    const holes = [
      { id: 'h1', x: 15.1, y: 50.4, d: 3 },
      { id: 'h2', x: 90.1, y: 50.4, d: 3 },
      { id: 'h3', x: 14.0, y: 2.3, d: 3 },
      { id: 'h4', x: 96.3, y: 2.3, d: 3 },
      { id: 'h5', x: 65.8, y: 35.3, d: 3 },
      { id: 'h6', x: 65.8, y: 7.2, d: 3 },
    ];
    const usb = conn('usb', 'USB-B', 'USB-B', [-6.2, 33.2, PCB_T], [9.8, 45.2, PCB_T + 10.9], [-1, 0, 0], 'estimated');
    const dc = conn('dc', 'DC jack 2.1 × 5.5 mm (7–12 V)', 'DC barrel 2.1×5.5 mm', [-1.8, 3.3, PCB_T], [12.4, 12.3, PCB_T + 10.9], [-1, 0, 0], 'estimated');
    return specOf(this, 1, {
      verification: 'estimated',
      fidelity: 'simplified',
      dims: [
        dim('size.x', 'Board outline', W, 'mm', 'manufacturer', 'mega-ds', 'As drawn in §6.1'),
        dim('size.y', 'Board width', H, 'mm', 'manufacturer', 'mega-ds'),
        dim('holes', 'Mounting holes', 'Ø3 (+ two Ø2)', '', 'manufacturer', 'mega-ds'),
        dim('h12', 'Top hole spacing', 75, 'mm', 'manufacturer', 'mega-ds'),
        dim('holePos', 'Hole coordinates', 'scaled from drawing', '', 'estimated', 'mega-ds', 'The datasheet gives hole-to-hole spacings without a common origin'),
      ],
      links: { datasheet: 'https://docs.arduino.cc/resources/datasheets/A000067-datasheet.pdf', product: 'https://docs.arduino.cc/hardware/mega-2560/' },
      sources: [src('mega-ds', 'Arduino Mega 2560 Rev3 (A000067) datasheet — §6 Mechanical Information', 'manufacturer', 'https://docs.arduino.cc/resources/datasheets/A000067-datasheet.pdf', 'pp. 13–14')],
      notes: ['Hole coordinates are measured from the datasheet drawing; verify against a board before drilling.'],
      parts: [
        { name: 'PCB', color: COLORS.arduino, material: 'fr4', solid: pcb(W, H, holes) },
        { name: 'USB-B', color: COLORS.silver, material: 'steel', solid: usb.solid },
        { name: 'DC jack', color: COLORS.black, material: 'abs', solid: dc.solid },
      ],
      interfaces: {
        holes: holes.map((h) => boardHole(h.id, h.x, h.y, PCB_T, h.d, 'M3', 'estimated', 'mega-ds')),
        connectors: [usb.iface, dc.iface],
        electrical: [
          { key: 'vin', label: 'VIN / DC jack', value: '7–12', unit: 'V', status: 'manufacturer', src: 'mega-ds' },
          { key: 'vusb', label: 'USB input', value: '4.8–5.5', unit: 'V', status: 'manufacturer', src: 'mega-ds' },
          { key: 'io', label: 'Digital I/O / analog', value: '54 / 16', unit: '', status: 'manufacturer', src: 'mega-ds' },
        ],
      },
    });
  },
};

// ---------- Raspberry Pi ----------

function piHoles(xs: number[], ys: number[]): { id: string; x: number; y: number }[] {
  const out: { id: string; x: number; y: number }[] = [];
  for (const y of ys) for (const x of xs) out.push({ id: `h${out.length + 1}`, x, y });
  return out;
}

function gpio(cx: number, cy: number, top: number): Solid {
  return header(20, 2, cx, cy, top, 2.5, top + 8.5);
}

const S_PI4 = src('pi4-mech', 'Raspberry Pi 4 Model B mechanical drawing (RP-008343-DS-1)', 'manufacturer', 'https://datasheets.raspberrypi.com/rpi4/raspberry-pi-4-mechanical-drawing.pdf');
const S_PI4_DS = src('pi4-ds', 'Raspberry Pi 4 Model B datasheet (Release 1.1, March 2024)', 'manufacturer', 'https://datasheets.raspberrypi.com/rpi4/raspberry-pi-4-datasheet.pdf', '§ power requirements');

const pi4: ComponentFamily = {
  id: 'rpi-4b',
  name: 'Raspberry Pi 4 Model B',
  category: 'Electronics/Single-board computers',
  manufacturer: 'Raspberry Pi Ltd',
  mpn: 'SC0194 (4 GB)',
  description: 'Quad-core Cortex-A72 single-board computer: 2 × USB 3, 2 × USB 2, Gigabit Ethernet, 2 × micro-HDMI.',
  tags: ['raspberry pi', 'pi 4', 'rpi', 'sbc', 'single board computer', 'linux', 'computer', 'arm'],
  aliases: ['Raspberry Pi 4', 'RPi 4', 'Pi4'],
  popularity: 0.95,
  related: ['iso4762', 'arduino-uno-r3'],
  alternatives: ['rpi-5', 'rpi-zero-2w', 'arduino-uno-r3'],
  build() {
    const W = 85,
      H = 56,
      t = PCB_T;
    const holes = piHoles([3.5, 61.5], [3.5, 52.5]);
    const usb1 = conn('usb-lo', 'USB stack (y = 9)', 'USB-A ×2', [70.3, 9 - 6.55, t], [87.3, 9 + 6.55, t + 16], [1, 0, 0], 'estimated', 'pi4-mech');
    const usb2 = conn('usb-hi', 'USB stack (y = 27)', 'USB-A ×2', [70.3, 27 - 6.55, t], [87.3, 27 + 6.55, t + 16], [1, 0, 0], 'estimated', 'pi4-mech');
    const eth = conn('eth', 'Gigabit Ethernet', 'RJ45', [66.7, 45.75 - 7.85, t], [87.5, 45.75 + 7.85, t + 13.5], [1, 0, 0], 'estimated', 'pi4-mech');
    const usbc = conn('usbc', 'USB-C power (5 V 3 A)', 'USB-C', [11.2 - 4.5, -1, t], [11.2 + 4.5, 6.5, t + 3.2], [0, -1, 0], 'estimated', 'pi4-mech');
    const hd0 = conn('hdmi0', 'micro-HDMI 0', 'micro-HDMI', [26 - 3.25, -1, t], [26 + 3.25, 6.5, t + 3], [0, -1, 0], 'estimated', 'pi4-mech');
    const hd1 = conn('hdmi1', 'micro-HDMI 1', 'micro-HDMI', [39.5 - 3.25, -1, t], [39.5 + 3.25, 6.5, t + 3], [0, -1, 0], 'estimated', 'pi4-mech');
    const av = conn('audio', 'Audio / composite 3.5 mm', '3.5 mm TRRS', [53.5 - 3.5, -2.5, t], [53.5 + 3.5, 12, t + 6], [0, -1, 0], 'estimated', 'pi4-mech');
    const conns = [usb1, usb2, eth, usbc, hd0, hd1, av];
    return specOf(this, 1, {
      verification: 'manufacturer',
      fidelity: 'simplified',
      dims: [
        dim('size.x', 'Board length', W, 'mm', 'manufacturer', 'pi4-mech'),
        dim('size.y', 'Board width', H, 'mm', 'manufacturer', 'pi4-mech'),
        dim('r', 'Corner radius', 3, 'mm', 'manufacturer', 'pi4-mech'),
        dim('holes', 'Mounting holes', '4 × Ø2.7, 58 × 49 pattern, 3.5 from edges', 'mm', 'manufacturer', 'pi4-mech'),
        dim('gpio', 'GPIO header centre', '32.5, 52.5 (Z 8.5)', 'mm', 'manufacturer', 'pi4-mech'),
        dim('usbZ', 'USB / Ethernet heights', '16.0 / 13.5', 'mm', 'manufacturer', 'pi4-mech'),
        dim('bottomConn', 'USB-C / HDMI centres', '11.2 / 26.0 / 39.5', 'mm', 'manufacturer', 'pi4-mech'),
        dim('connBodies', 'Connector body widths & overhang', 'scaled from drawing', '', 'estimated', 'pi4-mech'),
        dim('pcb', 'PCB thickness', PCB_T, 'mm', 'estimated', undefined, 'Not dimensioned on the drawing'),
      ],
      materials: ['FR-4 PCB'],
      links: { datasheet: 'https://datasheets.raspberrypi.com/rpi4/raspberry-pi-4-datasheet.pdf', product: 'https://www.raspberrypi.com/products/raspberry-pi-4-model-b/', cad: 'https://pip.raspberrypi.com/categories/545' },
      sources: [S_PI4, S_PI4_DS],
      notes: ['SoC, RAM and other chips not modelled.', 'Official STEP/DXF downloads are linked (CAD) — import them for exact detail.'],
      parts: [
        { name: 'PCB', color: COLORS.piGreen, material: 'fr4', solid: pcb(W, H, holes.map((h) => ({ x: h.x, y: h.y, d: 2.7 })), 3) },
        { name: 'USB / Ethernet', color: COLORS.silver, material: 'steel', solid: union(usb1.solid, usb2.solid, eth.solid) },
        { name: 'USB-C / HDMI / audio', color: COLORS.zinc, material: 'steel', solid: union(usbc.solid, hd0.solid, hd1.solid, av.solid) },
        { name: 'GPIO header', color: COLORS.black, material: 'abs', solid: gpio(32.5, 52.5, t) },
      ],
      interfaces: {
        holes: holes.map((h) => boardHole(h.id, h.x, h.y, t, 2.7, 'M2.5', 'manufacturer', 'pi4-mech')),
        connectors: [...conns.map((c) => c.iface), { id: 'gpio', label: '40-pin GPIO header', type: 'Male header 2.54 mm 2×20', p: [32.5, 52.5, t + 8.5], dir: [0, 0, 1], pins: 40, pitch: 2.54, status: 'manufacturer', src: 'pi4-mech' }],
        mounts: [{ id: 'bottom', label: 'Board underside', p: [W / 2, H / 2, 0], n: [0, 0, -1], pattern: '58 × 49 mm, M2.5 standoffs', status: 'manufacturer', src: 'pi4-mech' }],
        clearances: [{ id: 'hat', label: 'HAT envelope', min: [0, 0, t], max: [65, 56, t + 12.5], reason: 'Space for a HAT on the GPIO header', status: 'estimated' }],
        electrical: [
          { key: 'vin', label: 'Supply', value: '5 V, 3 A (USB-C)', unit: '', status: 'manufacturer', src: 'pi4-ds' },
          { key: 'vmax', label: 'VIN absolute max', value: 6, unit: 'V', status: 'manufacturer', src: 'pi4-ds' },
          { key: 'gpioV', label: 'GPIO logic', value: 3.3, unit: 'V', status: 'manufacturer', src: 'pi4-ds' },
        ],
      },
    });
  },
};

const pi5: ComponentFamily = {
  id: 'rpi-5',
  name: 'Raspberry Pi 5',
  category: 'Electronics/Single-board computers',
  manufacturer: 'Raspberry Pi Ltd',
  mpn: 'SC1112 (8 GB)',
  description: 'Cortex-A76 single-board computer, PCIe, dual MIPI, 5 V 5 A USB-C PD.',
  tags: ['raspberry pi', 'pi 5', 'rpi', 'sbc', 'single board computer', 'linux', 'computer', 'arm'],
  aliases: ['Raspberry Pi 5', 'RPi 5', 'Pi5'],
  popularity: 0.9,
  related: ['iso4762'],
  alternatives: ['rpi-4b', 'rpi-zero-2w'],
  build() {
    const W = 85,
      H = 56,
      t = PCB_T;
    const holes = piHoles([3.5, 61.5], [3.5, 52.5]);
    const eth = conn('eth', 'Gigabit Ethernet', 'RJ45', [66.7, 10.2 - 7.85, t], [87.5, 10.2 + 7.85, t + 13.5], [1, 0, 0], 'estimated', 'pi5-mech');
    const usb1 = conn('usb-lo', 'USB stack (y = 29.1)', 'USB-A ×2', [70.3, 29.1 - 6.55, t], [87.3, 29.1 + 6.55, t + 16], [1, 0, 0], 'estimated', 'pi5-mech');
    const usb2 = conn('usb-hi', 'USB stack (y = 47)', 'USB-A ×2', [70.3, 47 - 6.55, t], [87.3, 47 + 6.55, t + 16], [1, 0, 0], 'estimated', 'pi5-mech');
    const usbc = conn('usbc', 'USB-C power (5 V 5 A PD)', 'USB-C', [11.2 - 4.5, -1, t], [11.2 + 4.5, 6.5, t + 3.2], [0, -1, 0], 'estimated', 'pi5-mech');
    const hd0 = conn('hdmi0', 'micro-HDMI 0', 'micro-HDMI', [25.8 - 3.25, -1, t], [25.8 + 3.25, 6.5, t + 3], [0, -1, 0], 'estimated', 'pi5-mech');
    const hd1 = conn('hdmi1', 'micro-HDMI 1', 'micro-HDMI', [39.2 - 3.25, -1, t], [39.2 + 3.25, 6.5, t + 3], [0, -1, 0], 'estimated', 'pi5-mech');
    const conns = [eth, usb1, usb2, usbc, hd0, hd1];
    return specOf(this, 1, {
      verification: 'manufacturer',
      fidelity: 'simplified',
      dims: [
        dim('size.x', 'Board length', W, 'mm', 'manufacturer', 'pi5-mech'),
        dim('size.y', 'Board width', H, 'mm', 'manufacturer', 'pi5-mech'),
        dim('holes', 'Mounting holes', '4 × Ø2.7, 58 × 49 pattern, 3.5 from edges', 'mm', 'manufacturer', 'pi5-mech'),
        dim('edge', 'Ethernet / USB centres (right edge)', '10.2 / 29.1 / 47', 'mm', 'manufacturer', 'pi5-mech'),
        dim('bottomConn', 'USB-C / HDMI centres', '11.2 / 25.8 / 39.2', 'mm', 'manufacturer', 'pi5-mech'),
        dim('heights', 'Connector heights', 'as Pi 4', '', 'estimated', undefined, 'Not dimensioned on the Pi 5 drawing'),
      ],
      links: { datasheet: 'https://datasheets.raspberrypi.com/rpi5/raspberry-pi-5-product-brief.pdf', product: 'https://www.raspberrypi.com/products/raspberry-pi-5/', cad: 'https://pip.raspberrypi.com/categories/892' },
      sources: [src('pi5-mech', 'Raspberry Pi 5 mechanical drawing (RP-008347-DS-1)', 'manufacturer', 'https://datasheets.raspberrypi.com/rpi5/raspberry-pi-5-mechanical-drawing.pdf'), src('pi5-brief', 'Raspberry Pi 5 product brief', 'manufacturer', 'https://datasheets.raspberrypi.com/rpi5/raspberry-pi-5-product-brief.pdf')],
      notes: ['Drawing note: dimensions approximate and for reference only.', 'Fan connector, PCIe FFC and RTC battery connector not modelled.'],
      parts: [
        { name: 'PCB', color: COLORS.piGreen, material: 'fr4', solid: pcb(W, H, holes.map((h) => ({ x: h.x, y: h.y, d: 2.7 })), 3) },
        { name: 'USB / Ethernet', color: COLORS.silver, material: 'steel', solid: union(eth.solid, usb1.solid, usb2.solid) },
        { name: 'USB-C / HDMI', color: COLORS.zinc, material: 'steel', solid: union(usbc.solid, hd0.solid, hd1.solid) },
        { name: 'GPIO header', color: COLORS.black, material: 'abs', solid: gpio(32.5, 52.5, t) },
      ],
      interfaces: {
        holes: holes.map((h) => boardHole(h.id, h.x, h.y, t, 2.7, 'M2.5', 'manufacturer', 'pi5-mech')),
        connectors: [...conns.map((c) => c.iface), { id: 'gpio', label: '40-pin GPIO header', type: 'Male header 2.54 mm 2×20', p: [32.5, 52.5, t + 8.5], dir: [0, 0, 1], pins: 40, pitch: 2.54, status: 'manufacturer', src: 'pi5-mech' }],
        mounts: [{ id: 'bottom', label: 'Board underside', p: [W / 2, H / 2, 0], n: [0, 0, -1], pattern: '58 × 49 mm, M2.5 standoffs', status: 'manufacturer', src: 'pi5-mech' }],
        electrical: [{ key: 'vin', label: 'Supply', value: '5 V, 5 A USB-C PD', unit: '', status: 'manufacturer', src: 'pi5-brief' }],
      },
    });
  },
};

const piZero2: ComponentFamily = {
  id: 'rpi-zero-2w',
  name: 'Raspberry Pi Zero 2 W',
  category: 'Electronics/Single-board computers',
  manufacturer: 'Raspberry Pi Ltd',
  mpn: 'SC0510',
  description: 'Quad-core 64-bit Zero form factor with Wi-Fi/Bluetooth; mini-HDMI, 2 × micro-USB.',
  tags: ['raspberry pi', 'zero', 'zero 2 w', 'rpi', 'sbc', 'single board computer', 'wifi'],
  aliases: ['Pi Zero 2 W', 'RPi Zero 2W', 'Zero 2W'],
  popularity: 0.75,
  alternatives: ['rpi-4b', 'esp32-wroom-32e'],
  build() {
    const W = 65,
      H = 30,
      t = PCB_T;
    const holes = piHoles([3.5, 61.5], [3.5, 26.5]);
    const hdmi = conn('hdmi', 'mini-HDMI', 'mini-HDMI', [12.4 - 5.6, -0.5, t], [12.4 + 5.6, 7, t + 3.3], [0, -1, 0], 'estimated', 'zero2-mech');
    const usb = conn('usb', 'micro-USB (data / OTG)', 'micro-USB', [41.4 - 4, -1, t], [41.4 + 4, 4.8, t + 3], [0, -1, 0], 'estimated', 'zero2-mech');
    const pwr = conn('pwr', 'micro-USB power (5 V 2.5 A)', 'micro-USB', [54 - 4, -1, t], [54 + 4, 4.8, t + 3], [0, -1, 0], 'estimated', 'zero2-mech');
    return specOf(this, 1, {
      verification: 'manufacturer',
      fidelity: 'simplified',
      dims: [
        dim('size.x', 'Board length', W, 'mm', 'manufacturer', 'zero2-mech'),
        dim('size.y', 'Board width', H, 'mm', 'manufacturer', 'zero2-mech'),
        dim('holes', 'Mounting hole pattern', '58 × 23, 3.5 from edges', 'mm', 'manufacturer', 'zero2-mech'),
        dim('holeD', 'Hole diameter', 2.7, 'mm', 'estimated', undefined, 'Not dimensioned on the Zero 2 W drawing; same M2.5 clearance as Pi 4/5'),
        dim('conn', 'mini-HDMI / micro-USB centres', '12.4 / 41.4 / 54', 'mm', 'manufacturer', 'zero2-mech'),
        dim('r', 'Corner radius', 3, 'mm', 'estimated', undefined, 'Not dimensioned on the Zero 2 W drawing; Pi 4 drawing specifies 3.0 mm'),
      ],
      links: { datasheet: 'https://datasheets.raspberrypi.com/rpizero2/raspberry-pi-zero-2-w-product-brief.pdf', product: 'https://www.raspberrypi.com/products/raspberry-pi-zero-2-w/', cad: 'https://pip.raspberrypi.com/categories/584' },
      sources: [src('zero2-mech', 'Raspberry Pi Zero 2 W mechanical drawing (RP-008358-DS-1)', 'manufacturer', 'https://datasheets.raspberrypi.com/rpizero2/raspberry-pi-zero-2-w-mechanical-drawing.pdf'), src('zero2-brief', 'Raspberry Pi Zero 2 W product brief', 'manufacturer', 'https://datasheets.raspberrypi.com/rpizero2/raspberry-pi-zero-2-w-product-brief.pdf')],
      notes: ['GPIO header footprint is unpopulated on the Zero 2 W (shown as an interface only).'],
      parts: [
        { name: 'PCB', color: COLORS.piGreen, material: 'fr4', solid: pcb(W, H, holes.map((h) => ({ x: h.x, y: h.y, d: 2.7 })), 3) },
        { name: 'Connectors', color: COLORS.silver, material: 'steel', solid: union(hdmi.solid, usb.solid, pwr.solid) },
      ],
      interfaces: {
        holes: holes.map((h) => boardHole(h.id, h.x, h.y, t, 2.7, 'M2.5', 'manufacturer', 'zero2-mech')),
        connectors: [hdmi.iface, usb.iface, pwr.iface, { id: 'gpio', label: '40-pin GPIO footprint (unpopulated)', type: '2×20 holes, 2.54 mm', p: [32.5, 26.5, t], dir: [0, 0, 1], pins: 40, pitch: 2.54, status: 'manufacturer', src: 'zero2-mech' }],
        electrical: [{ key: 'vin', label: 'Input power', value: '5 V DC, 2.5 A', unit: '', status: 'manufacturer', src: 'zero2-brief' }],
      },
    });
  },
};

// ---------- ESP32 module ----------

const esp32: ComponentFamily = {
  id: 'esp32-wroom-32e',
  name: 'ESP32-WROOM-32E module',
  category: 'Electronics/Microcontroller boards',
  manufacturer: 'Espressif',
  mpn: 'ESP32-WROOM-32E',
  description: 'Wi-Fi + Bluetooth LE module, dual-core Xtensa LX6, PCB antenna, castellated pads (1.27 mm).',
  tags: ['esp32', 'wifi', 'bluetooth', 'module', 'microcontroller', 'iot', 'espressif', 'wroom'],
  aliases: ['ESP32', 'ESP-WROOM-32', 'ESP32 module'],
  popularity: 0.85,
  related: ['hc-sr04'],
  alternatives: ['arduino-nano', 'rpi-zero-2w'],
  build() {
    const W = 18,
      L = 25.5,
      T = 3.1,
      pcbT = 0.8;
    return specOf(this, 1, {
      verification: 'manufacturer',
      fidelity: 'simplified',
      dims: [
        ...sizeDims(W, L, T, 'manufacturer', 'esp32', '±0.15 mm'),
        dim('pitch', 'Pad pitch', 1.27, 'mm', 'manufacturer', 'esp32'),
        dim('pcb', 'Module PCB', pcbT, 'mm', 'manufacturer', 'esp32'),
        dim('antenna', 'Antenna region length', 6.19, 'mm', 'manufacturer', 'esp32'),
        dim('shield', 'Shield can', '≈ 15.8 × 17.6', 'mm', 'estimated', 'esp32', 'Read from the dimension drawing'),
      ],
      links: { datasheet: 'https://www.espressif.com/sites/default/files/documentation/esp32-wroom-32e_esp32-wroom-32ue_datasheet_en.pdf', product: 'https://www.espressif.com/en/products/modules/esp32' },
      sources: [src('esp32', 'Espressif ESP32-WROOM-32E/32UE datasheet v2.1', 'manufacturer', 'https://www.espressif.com/sites/default/files/documentation/esp32-wroom-32e_esp32-wroom-32ue_datasheet_en.pdf', '§10.1 Module Dimensions')],
      notes: ['Keep copper and metal away from the antenna end (see datasheet layout guidelines).'],
      parts: [
        { name: 'Module PCB', color: COLORS.pcbBlack, material: 'fr4', solid: box(W, L, pcbT) },
        { name: 'Shield can', color: COLORS.silver, material: 'steel', solid: box(15.8, 17.6, T - pcbT, [(W - 15.8) / 2, 0.9, pcbT]) },
      ],
      interfaces: {
        connectors: [{ id: 'pads', label: '38 castellated pads', type: 'SMD castellated, 1.27 mm', p: [W / 2, L / 2, 0], dir: [0, 0, -1], pins: 38, pitch: 1.27, status: 'manufacturer', src: 'esp32' }],
        clearances: [{ id: 'antenna', label: 'Antenna keep-out', min: [-5, L - 6.19, -2], max: [W + 5, L + 15, T + 5], reason: 'No metal / copper near the PCB antenna (datasheet layout guidance)', status: 'estimated' }],
        electrical: [{ key: 'vdd', label: 'Supply', value: '3.0–3.6', unit: 'V', status: 'manufacturer', src: 'esp32' }, { key: 'radio', label: 'Radio', value: 'Wi-Fi 802.11 b/g/n, Bluetooth v4.2 BR/EDR + LE', unit: '', status: 'manufacturer', src: 'esp32' }],
      },
    });
  },
};

// ---------- sensors ----------

const hcsr04: ComponentFamily = {
  id: 'hc-sr04',
  name: 'HC-SR04 ultrasonic ranging module',
  category: 'Electronics/Sensors',
  manufacturer: 'Elecfreaks (and clones)',
  mpn: 'HC-SR04',
  description: 'Ultrasonic distance sensor, 2 cm – 4 m, 40 kHz, 5 V.',
  tags: ['sensor', 'ultrasonic', 'distance', 'range', 'sonar', 'hc-sr04', 'proximity'],
  aliases: ['HCSR04', 'ultrasonic sensor'],
  popularity: 0.8,
  related: ['arduino-uno-r3', 'arduino-nano'],
  build() {
    const W = 45,
      H = 20;
    const tdx = 13,
      tdD = 16;
    return specOf(this, 1, {
      verification: worst('manufacturer', 'estimated'),
      fidelity: 'simplified',
      dims: [...sizeDims(W, H, 15, 'manufacturer', 'hcsr04', 'Datasheet: 45 × 20 × 15 mm'), dim('trans', 'Transducer Ø / spacing', `${tdD} / ${2 * tdx}`, 'mm', 'estimated', undefined, 'Not dimensioned in the datasheet'), dim('range', 'Range', '2 cm – 4 m', '', 'manufacturer', 'hcsr04'), dim('angle', 'Measuring angle', 15, 'deg', 'manufacturer', 'hcsr04')],
      links: { datasheet: 'https://cdn.sparkfun.com/datasheets/Sensors/Proximity/HCSR04.pdf' },
      sources: [src('hcsr04', 'HC-SR04 Ultrasonic Ranging Module datasheet (Elecfreaks)', 'manufacturer', 'https://cdn.sparkfun.com/datasheets/Sensors/Proximity/HCSR04.pdf')],
      notes: ['Clone boards differ in hole positions; holes are not modelled.'],
      parts: [
        { name: 'PCB', color: COLORS.pcbBlue, material: 'fr4', solid: box(W, H, PCB_T) },
        { name: 'Transducers', color: COLORS.silver, material: 'aluminium', solid: union(cyl(tdD, 15 - PCB_T, [W / 2 - tdx, H / 2, PCB_T]), cyl(tdD, 15 - PCB_T, [W / 2 + tdx, H / 2, PCB_T])) },
        { name: 'Header', color: COLORS.black, material: 'abs', solid: header(4, 1, W / 2, 1.5, PCB_T, 2.5, PCB_T + 8.5) },
      ],
      interfaces: {
        connectors: [{ id: 'pins', label: 'Vcc · Trig · Echo · GND', type: 'Male header 2.54 mm 1×4', p: [W / 2, 1.5, PCB_T + 8.5], dir: [0, 0, 1], pins: 4, pitch: 2.54, status: 'estimated' }],
        mounts: [{ id: 'front', label: 'Sensing face', p: [W / 2, H / 2, 15], n: [0, 0, 1], pattern: 'Two Ø16 transducers', status: 'estimated' }],
        clearances: [{ id: 'beam', label: 'Sensing cone', min: [-10, -20, 15], max: [W + 10, H + 20, 115], reason: '15° measuring angle: keep the first 100 mm clear', status: 'estimated' }],
        electrical: [
          { key: 'v', label: 'Working voltage', value: 5, unit: 'V', status: 'manufacturer', src: 'hcsr04' },
          { key: 'i', label: 'Working current', value: 15, unit: 'mA', status: 'manufacturer', src: 'hcsr04' },
          { key: 'f', label: 'Frequency', value: 40, unit: 'Hz', status: 'manufacturer', src: 'hcsr04' },
        ],
      },
    });
  },
};

// ---------- displays ----------

const lcd1602: ComponentFamily = {
  id: 'nhd-0216',
  name: '16×2 character LCD (Newhaven NHD-0216K1Z)',
  category: 'Electronics/Displays',
  manufacturer: 'Newhaven Display',
  mpn: 'NHD-0216K1Z-FL-YBW',
  description: '2 × 16 character STN LCD, ST7066U (HD44780-compatible), yellow-green backlight, 5 V.',
  tags: ['lcd', 'display', '16x2', '1602', 'character lcd', 'hd44780', 'st7066', 'screen'],
  aliases: ['1602 LCD', 'LCD1602', 'HD44780 display'],
  popularity: 0.7,
  related: ['arduino-uno-r3'],
  build() {
    const W = 80,
      H = 36;
    const holes = [
      [2.5, 2.5],
      [77.5, 2.5],
      [2.5, 33.5],
      [77.5, 33.5],
    ];
    const bezelX = 4.95,
      bezelTop = 5.7;
    const pin1x = 8;
    return specOf(this, 1, {
      verification: 'manufacturer',
      fidelity: 'simplified',
      dims: [
        dim('size.x', 'PCB length', W, 'mm', 'manufacturer', 'nhd', '±0.5'),
        dim('size.y', 'PCB width', H, 'mm', 'manufacturer', 'nhd', '±0.5'),
        dim('pcb', 'PCB thickness', 1.6, 'mm', 'manufacturer', 'nhd'),
        dim('holes', 'Mounting holes', '4 × Ø2.50 on 75.00 × 31.00', 'mm', 'manufacturer', 'nhd'),
        dim('bezel', 'Bezel', '71.20 × 25.20', 'mm', 'manufacturer', 'nhd'),
        dim('va', 'Viewing area', '66.00 × 16.00', 'mm', 'manufacturer', 'nhd'),
        dim('aa', 'Active area', '56.20 × 11.50', 'mm', 'manufacturer', 'nhd'),
        dim('thick', 'Module thickness / max', '8.60 / 13.20', 'mm', 'manufacturer', 'nhd'),
        dim('pins', 'Header', '16 × Ø1.0 PTH, 2.54 pitch, pin 1 at 8.00', 'mm', 'manufacturer', 'nhd'),
      ],
      links: { datasheet: 'https://newhavendisplay.com/content/specs/NHD-0216K1Z-FL-YBW.pdf', product: 'https://newhavendisplay.com/2x16-character-lcd-stn-yellow-green-display-with-yellow-green-backlight/' },
      sources: [src('nhd', 'Newhaven Display NHD-0216K1Z-FL-YBW product specification, mechanical drawing Rev 1A (11/09/2022)', 'manufacturer', 'https://newhavendisplay.com/content/specs/NHD-0216K1Z-FL-YBW.pdf', 'p. 4')],
      notes: ['Rear components shown as a single envelope within the 13.2 mm max thickness.'],
      parts: [
        { name: 'PCB', color: COLORS.pcbGreen, material: 'fr4', solid: pcb(W, H, holes.map(([x, y]) => ({ x, y, d: 2.5 }))) },
        { name: 'Bezel + LCD', color: COLORS.black, material: 'steel', solid: cut(box(71.2, 25.2, 8.6 - 1.6, [bezelX, H - bezelTop - 25.2, 1.6]), box(66, 16, 1, [7.55, H - 10.3 - 16, 8.6 - 0.5])) },
        { name: 'Glass', color: '#9cb44a', material: 'acrylic', solid: box(66, 16, 0.5, [7.55, H - 10.3 - 16, 8.6 - 0.99]) },
        { name: 'Rear envelope', color: COLORS.black, material: 'abs', solid: box(60, 20, 13.2 - 8.6, [10, 8, -(13.2 - 8.6)]) },
      ],
      interfaces: {
        holes: holes.map(([x, y], i) => boardHole(`h${i + 1}`, x, y, 1.6, 2.5, 'M2.5', 'manufacturer', 'nhd')),
        connectors: [{ id: 'pins', label: '16-pin parallel interface (top row)', type: '1×16 2.54 mm (Ø1.0 PTH)', p: [pin1x + 7.5 * 2.54, H - 2.5, 0], dir: [0, 0, -1], pins: 16, pitch: 2.54, status: 'manufacturer', src: 'nhd' }],
        mounts: [{ id: 'front', label: 'Display face', p: [W / 2, H / 2, 8.6], n: [0, 0, 1], pattern: 'Panel cut-out ≥ 71.2 × 25.2 (bezel) or 66 × 16 (viewing area)', status: 'manufacturer', src: 'nhd' }],
        electrical: [
          { key: 'v', label: 'Supply', value: 5, unit: 'V', status: 'manufacturer', src: 'nhd' },
          { key: 'bl', label: 'Backlight', value: '5.0 V / 130 mA', unit: '', status: 'manufacturer', src: 'nhd' },
          { key: 'if', label: 'Interface', value: '4/8-bit parallel (ST7066U)', unit: '', status: 'manufacturer', src: 'nhd' },
        ],
      },
    });
  },
};

// ---------- connectors ----------

const jstXh: ComponentFamily = {
  id: 'jst-xh',
  name: 'JST XH header (top entry)',
  category: 'Electronics/Connectors',
  manufacturer: 'JST',
  mpn: 'B2B-XH-A',
  description: '2.5 mm pitch wire-to-board shrouded header, 3 A, 250 V.',
  tags: ['connector', 'jst', 'xh', 'header', 'wire to board', '2.5mm', 'battery connector'],
  aliases: ['JST-XH', 'B2B-XH-A', 'XH connector'],
  params: [{ key: 'pins', label: 'Circuits', options: [2, 3, 4, 5, 6, 7, 8, 10, 12], default: 2 }],
  popularity: 0.6,
  matchVariant: (q) => {
    const m = /b(\d+)b-?xh/i.exec(q) ?? /(\d+)\s*(?:pin|p)\b/i.exec(q);
    return m ? { pins: Math.min(12, Math.max(2, +m[1])) } : null;
  },
  build(v) {
    const n = Math.min(12, Math.max(2, Number(v.pins) || 2));
    const A = (n - 1) * 2.5,
      B = A + 4.9;
    const housing = cut(box(B, 5.75, 7, [-B / 2, -5.75 / 2, 0]), box(B - 1.6, 5.75 - 1.6, 6.2, [-(B - 1.6) / 2, -(5.75 - 1.6) / 2, 0.81]));
    const pins = copies(box(0.64, 0.64, 7 - 0.5 + 3.4, [-0.32, -0.32, -3.4]), Array.from({ length: n }, (_x, i) => [-A / 2 + i * 2.5, 0, 0] as V3));
    return specOf(this, 1, {
      name: `JST XH header ${n}-pin`,
      mpn: `B${n}B-XH-A`,
      variant: { pins: n },
      verification: 'manufacturer',
      fidelity: 'simplified',
      dims: [dim('pitch', 'Pitch', 2.5, 'mm', 'manufacturer', 'xh'), dim('A', 'Pin span A', A, 'mm', 'manufacturer', 'xh'), dim('B', 'Housing length B', B, 'mm', 'manufacturer', 'xh'), dim('depth', 'Housing depth', 5.75, 'mm', 'manufacturer', 'xh'), dim('height', 'Height', 7, 'mm', 'manufacturer', 'xh'), dim('pin', 'Post', '□0.64, 3.4 below board', 'mm', 'manufacturer', 'xh'), dim('mated', 'Mated height', 9.8, 'mm', 'manufacturer', 'xh')],
      links: { datasheet: 'https://www.jst-mfg.com/product/pdf/eng/eXH.pdf', product: 'https://www.jst.com/products/crimp-style-connectors-wire-to-board-type/xh-connector/' },
      sources: [src('xh', 'JST XH connector datasheet (eXH)', 'manufacturer', 'https://pcb.mit.edu/labs/lab_01_KiCAD/eXH.pdf', 'Top entry type table')],
      notes: ['Polarising wall/locking ramp not modelled.'],
      parts: [
        { name: 'Housing', color: COLORS.white, material: 'nylon', solid: housing },
        { name: 'Posts', color: COLORS.gold, material: 'brass', solid: pins },
      ],
      interfaces: {
        connectors: [{ id: 'mate', label: `${n}-circuit receptacle (XHP-${n})`, type: 'JST XH 2.5 mm', p: [0, 0, 7], dir: [0, 0, 1], pins: n, pitch: 2.5, status: 'manufacturer', src: 'xh' }],
        clearances: [{ id: 'plug', label: 'Mated housing', min: [-B / 2, -5.75 / 2, 7], max: [B / 2, 5.75 / 2, 9.8 + 5], reason: 'Receptacle and wires above the header', status: 'manufacturer', src: 'xh' }],
        electrical: [{ key: 'i', label: 'Current rating', value: 3, unit: 'A', status: 'manufacturer', src: 'xh' }, { key: 'v', label: 'Voltage rating', value: 250, unit: 'V', status: 'manufacturer', src: 'xh' }],
      },
      tags: [...this.tags, `${n} pin`],
    });
  },
};

const pinHeader: ComponentFamily = {
  id: 'pin-header-254',
  name: 'Pin header 2.54 mm',
  category: 'Electronics/Connectors',
  manufacturer: 'Generic (0.1 in pitch)',
  mpn: '1×N / 2×N male header',
  description: 'Straight male pin header, 0.1 in (2.54 mm) pitch.',
  tags: ['header', 'pin header', 'connector', '2.54mm', '0.1 inch', 'dupont', 'breakaway'],
  aliases: ['DuPont header', 'breakaway header'],
  params: [
    { key: 'cols', label: 'Pins per row', options: [2, 3, 4, 5, 6, 8, 10, 12, 15, 20, 40], default: 8 },
    { key: 'rows', label: 'Rows', options: [1, 2], default: 1 },
  ],
  popularity: 0.5,
  matchVariant: (q) => {
    const m = /(\d)\s*[x×]\s*(\d+)/.exec(q);
    return m ? { rows: Math.min(2, +m[1]), cols: +m[2] } : null;
  },
  build(v) {
    const cols = Number(v.cols) || 8,
      rows = Number(v.rows) === 2 ? 2 : 1;
    return specOf(this, 1, {
      name: `Pin header ${rows}×${cols}, 2.54 mm`,
      variant: { cols, rows },
      verification: worst('standard', 'estimated'),
      fidelity: 'simplified',
      dims: [dim('pitch', 'Pitch', 2.54, 'mm', 'standard', 'p254'), dim('plastic', 'Insulator height', 2.5, 'mm', 'estimated', undefined, 'Typical'), dim('post', 'Post □ / mating length', '0.64 / 6', 'mm', 'estimated', undefined, 'Typical; check your part')],
      links: {},
      sources: [src('p254', '0.1 in (2.54 mm) pitch through-hole header convention', 'standard')],
      parts: [{ name: 'Header', color: COLORS.black, material: 'abs', solid: header(cols, rows, 0, 0, 0, 2.5, 8.5) }],
      interfaces: { connectors: [{ id: 'pins', label: `${rows}×${cols} pins`, type: 'Male header 2.54 mm', p: [0, 0, 8.5], dir: [0, 0, 1], pins: rows * cols, pitch: 2.54, status: 'standard', src: 'p254' }] },
    });
  },
};

// ---------- switches & relays ----------

const b3f: ComponentFamily = {
  id: 'omron-b3f-1000',
  name: 'Omron B3F tactile switch 6 × 6',
  category: 'Electronics/Switches and relays',
  manufacturer: 'Omron',
  mpn: 'B3F-1000',
  description: 'Through-hole 6 × 6 mm tactile switch, 4.3 mm height, 0.98 N.',
  tags: ['switch', 'button', 'tactile', 'tact switch', 'push button', 'momentary', '6x6'],
  aliases: ['tactile button', '6x6 button'],
  popularity: 0.6,
  build() {
    const legs = copies(box(0.7, 0.3, 3.5, [-0.35, -0.15, -3.5]), [
      [-3.25, -2.25, 0],
      [3.25, -2.25, 0],
      [-3.25, 2.25, 0],
      [3.25, 2.25, 0],
    ]);
    return specOf(this, 1, {
      verification: 'manufacturer',
      fidelity: 'simplified',
      dims: [...sizeDims(6, 6, 4.3, 'manufacturer', 'b3f', '±0.2'), dim('terminals', 'Terminal spacing', '6.5 × 4.5', 'mm', 'manufacturer', 'b3f'), dim('plunger', 'Plunger Ø', 3.5, 'mm', 'manufacturer', 'b3f'), dim('force', 'Operating force', 0.98, 'N', 'manufacturer', 'b3f')],
      mass: { value: 0.25, status: 'manufacturer', src: 'b3f' },
      links: { datasheet: 'https://omronfs.omron.com/en_US/ecb/products/pdf/en-b3f.pdf', product: 'https://components.omron.com/us-en/products/switches/B3F' },
      sources: [src('b3f', 'Omron B3F tactile switch datasheet', 'manufacturer', 'https://omronfs.omron.com/en_US/ecb/products/pdf/en-b3f.pdf', '6 × 6 mm models')],
      parts: [
        { name: 'Body', color: COLORS.black, material: 'abs', solid: union(cbox(6, 6, 3.4), cyl(3.5, 4.3 - 3.4, [0, 0, 3.4])) },
        { name: 'Terminals', color: COLORS.silver, material: 'steel', solid: legs },
      ],
      interfaces: {
        mounts: [{ id: 'actuator', label: 'Plunger', p: [0, 0, 4.3], n: [0, 0, 1], pattern: 'Panel hole ≥ Ø3.5 for the plunger', status: 'manufacturer', src: 'b3f' }],
        electrical: [{ key: 'rating', label: 'Rating', value: '50 mA at 24 VDC', unit: '', status: 'manufacturer', src: 'b3f' }],
      },
    });
  },
};

const relay: ComponentFamily = {
  id: 'songle-srd',
  name: 'Songle SRD relay (SRD-05VDC-SL-C)',
  category: 'Electronics/Switches and relays',
  manufacturer: 'Songle',
  mpn: 'SRD-05VDC-SL-C',
  description: '5 V coil SPDT power relay, 10 A contacts.',
  tags: ['relay', 'power relay', 'spdt', '5v relay', 'switch', 'songle', 'srd'],
  aliases: ['SRD-05VDC', '5V relay'],
  params: [{ key: 'coil', label: 'Coil voltage', options: ['03', '05', '06', '09', '12', '24', '48'], default: '05' }],
  popularity: 0.6,
  related: ['arduino-uno-r3'],
  build(v) {
    const coil = ['03', '05', '06', '09', '12', '24', '48'].includes(String(v.coil)) ? String(v.coil) : '05';
    const current: Record<string, number> = { '03': 150, '05': 89.3, '06': 75, '09': 50, '12': 37.5, '24': 18.7, '48': 10 };
    // pin layout from the drilling drawing: COM, coil ±6 at +2.0, NO/NC ±6 at +14.2
    const pins: V3[] = [
      [0, 0, 0],
      [2, 6, 0],
      [2, -6, 0],
      [14.2, 6, 0],
      [14.2, -6, 0],
    ];
    const x0 = -1.4;
    return specOf(this, 1, {
      name: `Songle relay SRD-${coil}VDC-SL-C`,
      mpn: `SRD-${coil}VDC-SL-C`,
      variant: { coil },
      verification: 'manufacturer',
      fidelity: 'simplified',
      dims: [...sizeDims(19.1, 15.5, 15.3, 'manufacturer', 'srd', 'Maximum'), dim('drill', 'Pin grid', 'COM; coil +2.0/±6; contacts +14.2/±6', 'mm', 'manufacturer', 'srd'), dim('pinLen', 'Pin length', 5, 'mm', 'manufacturer', 'srd')],
      links: { datasheet: 'https://www.circuitbasics.com/wp-content/uploads/2015/11/SRD-05VDC-SL-C-Datasheet.pdf' },
      sources: [src('srd', 'Songle SRD relay datasheet', 'manufacturer', 'https://www.circuitbasics.com/wp-content/uploads/2015/11/SRD-05VDC-SL-C-Datasheet.pdf', '5. Dimension / drilling')],
      parts: [
        { name: 'Relay', color: COLORS.blue, material: 'abs', solid: box(19.1, 15.5, 15.3, [x0, -15.5 / 2, 0]) },
        { name: 'Pins', color: COLORS.silver, material: 'steel', solid: copies(box(0.6, 0.6, 5, [-0.3, -0.3, -5]), pins) },
      ],
      interfaces: {
        connectors: pins.map((p, i) => ({ id: `p${i}`, label: ['COM', 'Coil +', 'Coil −', 'NO / NC', 'NC / NO'][i], type: 'PCB pin Ø0.6', p, dir: [0, 0, -1] as V3, status: 'manufacturer' as const, src: 'srd' })),
        electrical: [
          { key: 'coilV', label: 'Coil voltage', value: Number(coil), unit: 'V', status: 'manufacturer', src: 'srd' },
          { key: 'coilI', label: 'Coil current (standard)', value: current[coil], unit: 'mA', status: 'manufacturer', src: 'srd' },
          { key: 'contacts', label: 'Contact rating', value: '10 A 250 VAC / 10 A 30 VDC (UL: 10 A 125 VAC)', unit: '', status: 'manufacturer', src: 'srd' },
        ],
      },
    });
  },
};

// ---------- power ----------

const BATTERIES: Record<string, { kind: 'cyl' | 'box' | 'coin'; d?: number; h: number; w?: number; t?: number; v: number; std: string; name: string }> = {
  AA: { kind: 'cyl', d: 14.5, h: 50.5, v: 1.5, std: 'IEC 60086-2 (LR6)', name: 'AA (LR6)' },
  AAA: { kind: 'cyl', d: 10.5, h: 44.5, v: 1.5, std: 'IEC 60086-2 (LR03)', name: 'AAA (LR03)' },
  '18650': { kind: 'cyl', d: 18, h: 65, v: 3.6, std: 'IEC 61960 designation 18650', name: '18650 Li-ion' },
  '9V': { kind: 'box', w: 26.5, t: 17.5, h: 48.5, v: 9, std: 'IEC 60086-2 (6LR61)', name: '9 V (6LR61)' },
  CR2032: { kind: 'coin', d: 20, h: 3.2, v: 3, std: 'IEC 60086-2 (CR2032)', name: 'CR2032 coin cell' },
};

const battery: ComponentFamily = {
  id: 'battery-cell',
  name: 'Battery cell',
  category: 'Electronics/Batteries and power',
  manufacturer: 'Standard size',
  mpn: 'AA / AAA / 18650 / 9V / CR2032',
  description: 'Battery cells at their standard maximum envelope dimensions.',
  tags: ['battery', 'cell', 'aa', 'aaa', '18650', 'li-ion', 'lithium', '9v', 'coin cell', 'cr2032', 'power'],
  aliases: ['AA battery', '18650 cell', 'coin cell'],
  params: [{ key: 'type', label: 'Type', options: Object.keys(BATTERIES), default: '18650' }],
  popularity: 0.7,
  related: ['jst-xh'],
  matchVariant: (q) => {
    const k = Object.keys(BATTERIES).find((x) => new RegExp(`\\b${x}\\b`, 'i').test(q));
    return k ? { type: k } : null;
  },
  build(v) {
    const type = BATTERIES[String(v.type)] ? String(v.type) : '18650';
    const b = BATTERIES[type];
    const isLi = type === '18650';
    const solid: Solid = b.kind === 'box' ? box(b.w!, b.t!, b.h, [-b.w! / 2, -b.t! / 2, 0]) : b.kind === 'coin' ? cyl(b.d!, b.h) : union(cyl(b.d!, b.h - 1), cyl(b.d! * 0.35, 1, [0, 0, b.h - 1]));
    return specOf(this, 1, {
      name: `${b.name} battery`,
      mpn: type,
      variant: { type },
      verification: isLi ? 'estimated' : 'standard',
      fidelity: 'envelope',
      dims: [
        ...(b.kind === 'box' ? sizeDims(b.w!, b.t!, b.h, 'standard', 'iec') : [dim('d', 'Diameter (max)', b.d!, 'mm', isLi ? 'estimated' : 'standard', 'iec', isLi ? 'Designation size; real cells are typically 18.3–18.6 mm' : undefined), dim('h', 'Height (max)', b.h, 'mm', isLi ? 'estimated' : 'standard', 'iec', isLi ? 'Designation size; protected cells are longer' : undefined)]),
        dim('v', 'Nominal voltage', b.v, 'V', 'standard', 'iec'),
      ],
      links: {},
      sources: [src('iec', b.std, 'standard')],
      notes: ['Envelope at the standard maximum size: leave room for holders and tolerances.'],
      parts: [{ name: b.name, color: isLi ? '#3a6fb0' : type === 'CR2032' ? COLORS.silver : COLORS.darkGrey, material: 'steel', solid }],
      interfaces: { electrical: [{ key: 'v', label: 'Nominal voltage', value: b.v, unit: 'V', status: 'standard', src: 'iec' }] },
      tags: [...this.tags, type.toLowerCase()],
    });
  },
};

const lm7805: ComponentFamily = {
  id: 'lm7805-to220',
  name: 'LM7805 5 V linear regulator (TO-220)',
  category: 'Electronics/Batteries and power',
  manufacturer: 'Texas Instruments',
  mpn: 'LM7805CT/NOPB',
  description: 'Fixed 5 V, 1.5 A three-terminal regulator in TO-220 (NDE).',
  tags: ['regulator', 'voltage regulator', 'lm7805', '7805', 'linear regulator', 'to-220', '5v', 'power'],
  aliases: ['7805', 'LM340T-5.0'],
  popularity: 0.5,
  related: ['battery-cell'],
  build() {
    const W = 10.16,
      Ht = 14.986,
      T = 4.5,
      tab = 1.3;
    const body = union(box(W, T, 9.2, [-W / 2, 0, 0]), cut(box(W, tab, Ht - 9.2 + 0.01, [-W / 2, T - tab, 9.19]), cyl(3.7, tab + 1, [0, T - tab - 0.5, Ht - 2.8], 'y')));
    const legs = copies(box(0.8, 0.5, 13.5, [-0.4, T / 2 - 0.25, -13.5]), [
      [-2.54, 0, 0],
      [0, 0, 0],
      [2.54, 0, 0],
    ]);
    return specOf(this, 1, {
      verification: worst('manufacturer', 'estimated'),
      fidelity: 'simplified',
      dims: [dim('body', 'Body size (nom)', '14.986 × 10.16', 'mm', 'manufacturer', 'ti'), dim('pitch', 'Lead pitch', 2.54, 'mm', 'standard', 'jedec'), dim('t', 'Thickness / tab / hole', `${T} / ${tab} / Ø3.7`, 'mm', 'estimated', 'jedec', 'Typical TO-220 values; see the NDE package drawing')],
      links: { datasheet: 'https://www.ti.com/lit/gpn/LM340', product: 'https://www.ti.com/product/LM340' },
      sources: [src('ti', 'TI LM340/LM7805 datasheet SNOSBT0L (Rev. L)', 'manufacturer', 'https://www.ti.com/lit/gpn/LM340', 'Device information table'), src('jedec', 'JEDEC TO-220 package outline family', 'standard')],
      parts: [
        { name: 'Package', color: COLORS.black, material: 'abs', solid: body },
        { name: 'Leads', color: COLORS.silver, material: 'copper', solid: legs },
      ],
      interfaces: {
        holes: [{ id: 'tab', label: 'Heatsink tab hole', p: [0, T, Ht - 2.8], axis: [0, -1, 0], d: 3.7, kind: 'mounting', fastener: 'M3', status: 'estimated' }],
        connectors: [{ id: 'leads', label: 'IN · GND · OUT', type: 'TO-220 leads, 2.54 mm', p: [0, T / 2, -13.5], dir: [0, 0, -1], pins: 3, pitch: 2.54, status: 'manufacturer', src: 'ti' }],
        mounts: [{ id: 'tab', label: 'Thermal tab (GND)', p: [0, T, 7], n: [0, 1, 0], pattern: 'Tab is ground', status: 'manufacturer', src: 'ti' }],
        electrical: [
          { key: 'vout', label: 'Output voltage', value: 5, unit: 'V', status: 'manufacturer', src: 'ti' },
          { key: 'iout', label: 'Output current', value: 1.5, unit: 'A', status: 'manufacturer', src: 'ti' },
          { key: 'vin', label: 'DC input voltage (abs. max)', value: 35, unit: 'V', status: 'manufacturer', src: 'ti' },
          { key: 'theta', label: 'θJA / θJC (TO-220)', value: '54 / 4', unit: '', status: 'manufacturer', src: 'ti' },
        ],
      },
    });
  },
};

export const ELECTRONICS: ComponentFamily[] = [unoR3, nano, mega, pi4, pi5, piZero2, esp32, hcsr04, lcd1602, jstXh, pinHeader, b3f, relay, battery, lm7805];

/** Helper kept for future connectors. */
export type { HoleIF };
