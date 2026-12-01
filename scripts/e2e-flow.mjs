// Full workflow E2E in Firefox using real mouse/keyboard events.
import puppeteer from 'puppeteer-core';
const OUT = process.env.SHOTS;
const browser = await puppeteer.launch({ browser: 'firefox', executablePath: '/usr/bin/firefox', headless: true, args: ['--width=1600', '--height=1000'] });
const page = await browser.newPage();
await page.setViewport({ width: 1600, height: 1000 });
const logs = [];
page.on('console', (m) => { if (!['timeStamp', 'debug', 'info'].includes(m.type())) logs.push(`[${m.type()}] ${m.text()}`); });
page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}\n${e.stack ?? ''}`));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let shot = 0;
const snap = async (name) => page.screenshot({ path: `${OUT}/${String(++shot).padStart(2, '0')}-${name}.png` });
const state = () => page.evaluate(() => {
  const s = window.__cadgod.getState();
  return { mode: s.mode.kind, tool: s.sketch?.tool, sketchSel: s.sketch?.selection, features: s.doc?.features.map((f) => `${f.type}:${f.name}`), status: s.regen?.status, bodies: s.regen?.bodies.map((b) => ({ name: b.name, vol: b.volume, faces: b.mesh.faces.length })), dof: s.sketch?.analysis?.dof, hint: s.hint, feature: s.feature?.draft.type };
});
// world -> page pixel (viewport canvas offset included)
const toPage = (p) => page.evaluate((p) => {
  const vp = window.__cadgod.vp;
  const r = vp.canvas.getBoundingClientRect();
  const Vec = vp.cam.target.constructor;
  const q = vp.cam.project(new Vec(p[0], p[1], p[2]));
  return [r.left + q.x, r.top + q.y];
}, p);
const sketchToPage = (u, v) => page.evaluate((u, v) => {
  const vp = window.__cadgod.vp;
  const s = window.__cadgod.getState();
  const fr = s.regen?.sketches[s.sketch.id]?.frame ?? { o: [0,0,0], x: [1,0,0], y: [0,1,0], n: [0,0,1] };
  const w = [0, 1, 2].map((i) => fr.o[i] + fr.x[i] * u + fr.y[i] * v);
  const r = vp.canvas.getBoundingClientRect();
  const Vec = vp.cam.target.constructor;
  const q = vp.cam.project(new Vec(w[0], w[1], w[2]));
  return [r.left + q.x, r.top + q.y];
}, u, v);
const click = async (xy, opts = {}) => { await page.mouse.move(xy[0], xy[1], { steps: 4 }); await sleep(60); await page.mouse.click(xy[0], xy[1], opts); await sleep(120); };
const key = async (k) => { await page.keyboard.press(k); await sleep(150); };
const type = async (t) => { await page.keyboard.type(t, { delay: 30 }); await sleep(100); };

await page.goto('http://localhost:5173/?local', { waitUntil: 'load' });
await sleep(800);
await page.evaluate(() => [...document.querySelectorAll('button')].find((b) => b.textContent.includes('New design'))?.click());
await page.waitForFunction(() => window.__cadgod?.getState().kernelState === 'ready', { timeout: 60000 });
await sleep(800);
// 1. create sketch: press S, click XY plane (first quadrant square)
await page.mouse.click(800, 500); // focus canvas
await key('s');
await sleep(300);
await snap('pick-plane');
// the XY square's far corner is not overlapped by the other origin planes
const planeSize = await page.evaluate(() => Math.min(400, Math.max(30, window.__cadgod.vp.cam.sceneRadius * 0.9)));
await click(await toPage([planeSize * 0.85, planeSize * 0.85, 0]));
await sleep(900);
console.log('after plane pick', JSON.stringify(await state()));
await snap('sketch-mode');
// 2. rectangle from (0,0)-ish to (30,20)
await key('r');
await click(await sketchToPage(0, 0));
await click(await sketchToPage(30, 20));
await sleep(300);
console.log('after rect', JSON.stringify(await state()));
await snap('rectangle');
// 3. dimension bottom edge: click edge midpoint, then place below
await key('d');
await click(await sketchToPage(15, 0));
await click(await sketchToPage(15, -6));
await page.waitForSelector('.dim-editor', { timeout: 3000 }).catch(() => logs.push('NO DIM EDITOR (1)'));
await sleep(200);
await snap('dim-editor');
await type('40');
await key('Enter');
await sleep(300);
// dimension the right edge
await click(await sketchToPage(40, 10));
await click(await sketchToPage(47, 10));
await page.waitForSelector('.dim-editor', { timeout: 3000 }).catch(() => logs.push('NO DIM EDITOR (2)'));
await sleep(200);
await type('25');
await key('Enter');
await sleep(300);
await key('Escape');
console.log('after dims', JSON.stringify(await state()));
await snap('dimensioned');
// 4. finish + extrude
await page.keyboard.down('Control'); await page.keyboard.press('Enter'); await page.keyboard.up('Control');
await sleep(800);
await key('e');
await sleep(1200);
console.log('extrude session', JSON.stringify(await state()));
await snap('extrude-preview');
await type('15');
await key('Enter');
await sleep(600);
await key('Enter');
await sleep(1200);
console.log('after extrude', JSON.stringify(await state()));
await page.evaluate(() => window.__cadgod.vp.fitAll(false));
await sleep(700);
await snap('extruded');
// 5. fillet: click a vertical edge at (40,0,z mid)
await click(await toPage([40, 0, 7.5]));
await sleep(300);
console.log('selection', JSON.stringify(await page.evaluate(() => window.__cadgod.getState().selection.map((x) => x.kind + ':' + (x.name ?? '')))));
await snap('edge-selected');
await key('f');
await sleep(1200);
await type('4');
await key('Enter');
await sleep(800);
await snap('fillet-preview');
await key('Enter');
await sleep(1200);
console.log('after fillet', JSON.stringify(await state()));
await snap('filleted');
// 6. iso view
await page.evaluate(() => window.__cadgod.vp.setView('iso'));
await sleep(900);
await snap('iso');
// 7. parametric edit: double-click Sketch1 in the timeline, change 40 -> 60
const dbl = (sel, text) => page.evaluate((sel, text) => {
  const el = [...document.querySelectorAll(sel)].find((e) => e.textContent.trim().includes(text));
  if (!el) return false;
  const r = el.getBoundingClientRect();
  el.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 }));
  return true;
}, sel, text);
console.log('dbl chip', await dbl('.tl-item', 'Sketch1'));
await sleep(1200);
console.log('editing sketch', JSON.stringify(await state()));
console.log('dbl label', await dbl('.dim-label', '40'));
await page.waitForSelector('.dim-editor', { timeout: 3000 }).catch(() => logs.push('NO DIM EDITOR (edit)'));
await sleep(200);
await type('60');
await key('Enter');
await sleep(500);
await snap('sketch-edited');
await page.keyboard.down('Control'); await page.keyboard.press('Enter'); await page.keyboard.up('Control');
await sleep(1500);
const after = await state();
console.log('after parametric edit', JSON.stringify(after));
await page.evaluate(() => window.__cadgod.vp.fitAll(false));
await sleep(600);
await snap('regenerated');
// 8. undo / redo
await page.keyboard.down('Control'); await page.keyboard.press('z'); await page.keyboard.up('Control');
await sleep(1200);
console.log('after undo', JSON.stringify((await state()).bodies));
await page.keyboard.down('Control'); await page.keyboard.press('y'); await page.keyboard.up('Control');
await sleep(1200);
console.log('after redo', JSON.stringify((await state()).bodies));
console.log('LOGS:\n' + logs.join('\n'));
await browser.close();
